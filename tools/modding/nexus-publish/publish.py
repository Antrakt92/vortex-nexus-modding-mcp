"""Guarded local runner for the exact official Nexus upload-action bundle (stdlib only)."""
from __future__ import annotations

import argparse
from time import perf_counter
import getpass
import hashlib
import json
import lzma
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile
import zlib
from datetime import datetime, timezone
from contextlib import contextmanager, ExitStack

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from workspace_paths import workspace_root, context_root, configured_path

PIN = "98532f7670c27cbecc78fae03fa3e278147827e2"
BUNDLE_SHA256 = "9144bb1ed9877ccdae3be52b4d57ec6813c2c300351e109aa68d023ac34e69af"
DEFAULT_ACTION = configured_path("NEXUS_UPLOAD_ACTION_ROOT", context_root() / "nexus-upload-action")
STATE = configured_path("NEXUS_STATE_DIR", workspace_root() / "local-state/nexus-publish-setup")
API = "https://api.nexusmods.com/v3"
HERE = Path(__file__).resolve().parent
MANIFEST_LIMIT = 1024 * 1024
# The 455,577-byte pinned action fits 1 MiB even with Git CRLF conversion.
ACTION_BUNDLE_LIMIT = 1024 * 1024
ID_RE = re.compile(r"(?:[1-9][0-9]{0,19}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\Z")
ACTION_FIELDS = {"description", "display_name", "category", "archive_existing_version",
                 "primary_mod_manager_download", "allow_mod_manager_download",
                 "show_requirements_pop_up", "update_mod_version", "changelog"}
BOOL_FIELDS = {"archive_existing_version", "primary_mod_manager_download",
               "allow_mod_manager_download", "show_requirements_pop_up", "update_mod_version"}
REQUIRED = {"game", "mod_page_id", "mod_id", "file_id", "existing_file", "archive", "version", "sha256", "expected_user_id"}
RECEIPT_FIELDS = {"schema", "outcome", "uploaded", "action_pin", "time_utc", "game", "mod_page_id", "mod_id",
                  "file_id", "version", "sha256", "effective_display_name", "effective_category", "archive_bytes",
                  "version_id", "metadata_verified", "artifact_verified", "action_complete", "attempt_id",
                  "expected_user_id", "account_verified", "ownership_verified", "target_relationship_verified", "action_running"}
# ECMAScript String.trim whitespace used by the pinned @actions/core getInput().
JS_WHITESPACE = "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
# CreateModFileVersionRequest.description in the official Nexus v3 API.
FILE_DESCRIPTION_LIMIT = 255
ACTION_STAGES = ("initialization", "inputs", "reservation", "storage", "completion", "finalise",
                 "processing", "version", "changelog")
ACTION_FAILURES = ("boundary", "storage-http", "completion-http", "finalise-http",
                   "version-http", "changelog-http", "transport")


class Blocked(Exception):
    """Only fixed, non-secret error messages may cross the command boundary."""


def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def bundle_sha256(data):
    # Git for Windows may check out CRLF; accept only that deterministic text checkout conversion.
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()


def valid_id(value):
    return isinstance(value, str) and bool(ID_RE.fullmatch(value))


def unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON field")
        result[key] = value
    return result


def reject_json_constant(_value):
    raise ValueError("JSON does not allow non-finite constants")


def load_manifest(path):
    try:
        with path.open("rb") as stream:
            raw = stream.read(MANIFEST_LIMIT + 1)
    except OSError:
        raise Blocked("Publication manifest could not be read.") from None
    if len(raw) > MANIFEST_LIMIT:
        raise Blocked("Publication manifest exceeds 1 MiB.")
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_json_object,
                          parse_constant=reject_json_constant)
    except (ValueError, RecursionError):
        raise Blocked("Publication manifest must be valid UTF-8 JSON with unique field names.") from None


def preflight(manifest, *, reconcile_existing=False):
    if not isinstance(manifest, dict) or set(manifest) - REQUIRED - ACTION_FIELDS or REQUIRED - set(manifest):
        raise Blocked("Manifest has missing or unsupported fields; keys and API overrides are forbidden.")
    if manifest["existing_file"] is not True:
        raise Blocked("Only a new version of an existing Nexus file is supported.")
    if not all(valid_id(manifest[k]) for k in ("mod_id", "file_id")):
        raise Blocked("mod_id and file_id must be positive decimal strings or canonical UUIDs (v3 IDs).")
    if not isinstance(manifest["mod_page_id"], str) or not re.fullmatch(r"[1-9][0-9]{0,19}", manifest["mod_page_id"]):
        raise Blocked("mod_page_id must be the positive game-scoped ID from the mod page URL.")
    if not isinstance(manifest["game"], str) or not re.fullmatch(r"[a-z0-9]{2,64}", manifest["game"]):
        raise Blocked("Invalid Nexus game domain.")
    if (not isinstance(manifest["expected_user_id"], str)
            or not re.fullmatch(r"[1-9][0-9]{0,15}", manifest["expected_user_id"])
            or int(manifest["expected_user_id"]) > 2**53 - 1):
        raise Blocked("expected_user_id must be the approved positive decimal Nexus account ID.")
    if not isinstance(manifest["version"], str) or not re.fullmatch(r"[A-Za-z0-9.\-]{1,50}", manifest["version"]):
        raise Blocked("Version must contain 1-50 ASCII letters, digits, periods or hyphens.")
    if not isinstance(manifest["sha256"], str) or not re.fullmatch(r"[0-9a-f]{64}", manifest["sha256"]):
        raise Blocked("Expected SHA256 must be 64 lowercase hex characters.")
    if not isinstance(manifest["archive"], str):
        raise Blocked("Archive must be an absolute ZIP path.")
    for key in BOOL_FIELDS & set(manifest):
        if type(manifest[key]) is not bool:
            raise Blocked("Action boolean options must be JSON booleans.")
    for key in (ACTION_FIELDS - BOOL_FIELDS) & set(manifest):
        value = manifest[key]
        if not isinstance(value, str) or len(value) > 20000 or any(ord(c) < 32 and c not in "\r\n\t" for c in value):
            raise Blocked("Invalid action text metadata.")
        # Reconciliation reads historical receipts and never transmits descriptions or changelogs.
        if (not reconcile_existing or key not in {"description", "changelog"}) and any(
                0xD800 <= ord(c) <= 0xDFFF for c in value):
            raise Blocked("Invalid action text metadata.")
        if value != value.strip(JS_WHITESPACE):
            raise Blocked("Action text options must not contain leading/trailing ECMAScript whitespace.")
        if key == "description" and not reconcile_existing and len(value) > FILE_DESCRIPTION_LIMIT:
            raise Blocked("Nexus file description must contain at most 255 characters.")
    if manifest["archive"] != manifest["archive"].strip(JS_WHITESPACE):
        raise Blocked("Archive path must not be altered by action input trimming.")
    if (manifest.get("category") or "main") not in {"main", "optional", "miscellaneous"}:
        raise Blocked("Unsupported new-file category.")
    archive = Path(manifest["archive"])
    try:
        if not archive.is_absolute() or archive.suffix.lower() != ".zip" or not archive.is_file() or archive.is_symlink():
            raise Blocked("Archive must be an existing absolute regular ZIP file, not a symlink.")
        result = {**manifest, "archive": str(archive.resolve())}
        if not re.fullmatch(r"[A-Za-z0-9 _'().\-]{1,50}", effective_display_name(result)):
            raise Blocked("Effective display name must contain 1-50 ASCII letters, digits, spaces or _'().-.")
        expected = archive.stat()
        with archive.open("rb") as source:
            opened = os.fstat(source.fileno())
            if not os.path.samestat(expected, opened):
                raise Blocked("Archive changed during validation.")
            if opened.st_size == 0 or hashlib.file_digest(source, "sha256").hexdigest() != manifest["sha256"]:
                raise Blocked("Archive is empty or does not match expected SHA256.")
            # Validate the same opened generation whose bytes supplied the digest.
            source.seek(0)
            verify_zip_contents(source)
            finished = os.fstat(source.fileno())
            current = archive.stat()
            if (not os.path.samestat(opened, current) or archive.is_symlink()
                    or archive.resolve() != Path(result["archive"])
                    or (finished.st_size, finished.st_mtime_ns, finished.st_ctime_ns)
                    != (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns)
                    or (current.st_size, current.st_mtime_ns, current.st_ctime_ns)
                    != (expected.st_size, expected.st_mtime_ns, expected.st_ctime_ns)):
                raise Blocked("Archive changed during validation.")
    except OSError:
        raise Blocked("Archive could not be read.") from None
    return result


def verify_zip_contents(source):
    # Validate container integrity without extracting or inspecting payload source.
    try:
        with zipfile.ZipFile(source) as z:
            entries = z.infolist()
            if not any(not entry.is_dir() for entry in entries):
                raise Blocked("ZIP contains no files.")
            # Read each exact entry rather than looking it up again by name.
            for entry in entries:
                with z.open(entry) as stream:
                    while stream.read(1024 * 1024):
                        pass
    except (zipfile.BadZipFile, EOFError, RuntimeError, OSError, UnicodeError, zlib.error, lzma.LZMAError):
        raise Blocked("ZIP integrity validation failed.") from None


def effective_display_name(manifest):
    # Same getInput().trim() || path.basename(filename) semantics as the official action.
    return manifest.get("display_name", "").strip(JS_WHITESPACE) or Path(manifest["archive"]).name


def runtime_environment():
    return {k: v for k, v in os.environ.items()
            if k.upper() in {"SYSTEMROOT", "WINDIR", "PATH", "TEMP", "TMP", "HOME", "USERPROFILE"}}


def verify_action(action):
    # The workflow credential may still be in the parent environment while
    # these local version checks run. None of the probes needs action inputs.
    probe_options = dict(env=runtime_environment(), timeout=15, capture_output=True, check=True, text=True)
    try:
        head = subprocess.run(["git", "-C", str(action), "rev-parse", "HEAD"], **probe_options).stdout.strip()
        node = shutil.which("node")
        version = subprocess.run([node or "node", "--version"], **probe_options).stdout.strip()
        undici = subprocess.run([node or "node", "-p", "process.versions.undici"], **probe_options).stdout.strip()
        with (action / "dist/index.js").open("rb") as entry:
            bundle = entry.read(ACTION_BUNDLE_LIMIT + 1)
        if head != PIN or len(bundle) > ACTION_BUNDLE_LIMIT or bundle_sha256(bundle) != BUNDLE_SHA256:
            raise Blocked("Official action pin or bundle hash mismatch.")
        if int(version.lstrip("v").split(".")[0]) != 24:
            raise Blocked("Use Node 24 for this pinned action.")
        transport = tuple(int(part) for part in undici.split("."))
        if len(transport) != 3 or transport[0] != 7 or transport < (7, 18, 2):
            raise Blocked("Use reviewed Node 24 with built-in Undici 7.18.2 or later in the 7.x line.")
    except (OSError, subprocess.SubprocessError, ValueError):
        raise Blocked("Pinned action checkout and Node 24 are required.") from None
    return node, bundle


@contextmanager
def stage_action(bundle):
    # The reviewed bundle imports only Node built-ins. Preserve its documented
    # ESM package type, basename and dist layout without using the mutable checkout.
    temporary = tempfile.TemporaryDirectory(prefix="nexus-reviewed-action-")
    root = Path(temporary.name)

    def cleanup():
        try:
            temporary.cleanup()
        except OSError:
            print(f"Warning: verified uploader staging cleanup incomplete ({root.name}).", file=sys.stderr)

    with ExitStack() as locks:
        locks.callback(cleanup)
        entry = root / "dist/index.js"
        entry.parent.mkdir()
        for path, expected in ((root / "package.json", b'{"type":"module"}\n'), (entry, bundle)):
            with path.open("xb") as stream:
                stream.write(expected)
                stream.flush()
                os.fsync(stream.fileno())
            if os.name == "nt":
                locks.enter_context(frozen_archive(path))
            with path.open("rb") as stream:
                if stream.read(len(expected) + 1) != expected:
                    raise Blocked("Staged official action bytes differ.")
        yield root


def child_environment(manifest, key):
    # Do not inherit NODE_OPTIONS, API overrides, debug flags, GITHUB_OUTPUT or unrelated secrets.
    env = runtime_environment()
    inputs = {k: manifest[k] for k in ACTION_FIELDS if k in manifest}
    inputs.update(file_id=manifest["file_id"], mod_id=manifest["mod_id"],
                  filename=manifest["archive"], version=manifest["version"], api_key=key)
    inputs.setdefault("archive_existing_version", False)
    inputs.setdefault("update_mod_version", False)
    for name, value in inputs.items():
        env["INPUT_" + name.upper()] = str(value).lower() if type(value) is bool else value
    env["NEXUS_ARCHIVE_BYTES"] = str(Path(manifest["archive"]).stat().st_size)
    env["NEXUS_PYTHON"] = sys.executable
    return env


def action_diagnostics(report):
    return {name: report[name] for name, allowed in (("stage", ACTION_STAGES), ("failure", ACTION_FAILURES))
            if report.get(name) in allowed}


def invoke_action(manifest, key, action, node):
    try:
        result = subprocess.run([node, str(HERE / "safe-action.mjs"), str(action / "dist/index.js")],
                                env=child_environment(manifest, key), capture_output=True,
                                timeout=2400, check=False)
        # Child stdout is a fixed-schema projection; never relay stdout/stderr or error text.
        if len(result.stdout) > 4096:
            return {"ok": False, "version_id": None}
        report = json.loads(result.stdout, object_pairs_hook=unique_json_object,
                            parse_constant=reject_json_constant)
        version_id = report.get("version_id")
        return {"ok": result.returncode == 0 and report.get("ok") is True and valid_id(version_id),
                "version_id": version_id if valid_id(version_id) else None,
                **action_diagnostics(report)}
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, AttributeError, RecursionError):
        return {"ok": False, "version_id": None}


def readback_length(headers):
    # This runner also ships without nexus-cli. Match HTTPResponse's single
    # chunked coding and require every length declaration to agree.
    # HTTPMessage can omit malformed fields and report only a parser defect.
    if getattr(headers, "defects", ()):
        raise Blocked("Malformed API readback headers.")
    expected = None
    chunked = False
    for name, value in headers.items():
        name = name.lower()
        if name == "content-range":
            raise Blocked("Partial API readback refused.")
        if name == "transfer-encoding":
            if chunked or value.lower() != "chunked":
                raise Blocked("Unsupported readback transfer encoding.")
            chunked = True
        elif name == "content-length":
            for item in value.split(","):
                length = item.strip(" \t")
                if not length.isascii() or not length.isdigit():
                    raise Blocked("Invalid readback length.")
                length = length.lstrip("0") or "0"
                if expected is not None and length != expected:
                    raise Blocked("Conflicting readback lengths.")
                expected = length
    if chunked and expected is not None:
        raise Blocked("Ambiguous readback framing.")
    return expected


def api_read(route, key):
    # Keep HTTP, TLS and email imports off the default offline path.
    from urllib.request import Request, build_opener, HTTPRedirectHandler

    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            raise Blocked("Readback redirect refused.")

    # Only GET readback; upload protocol is exclusively owned by the official action.
    try:
        legacy_account = route == "/v1/users/validate.json"
        legacy_mod = bool(re.fullmatch(r"/v1/games/[a-z0-9]{2,64}/mods/[1-9][0-9]{0,19}\.json", route))
        if route.startswith("/v1/") and not (legacy_account or legacy_mod):
            raise Blocked("Unsupported account or ownership read route.")
        url = "https://api.nexusmods.com" + route if legacy_account or legacy_mod else API + route
        request = Request(url, headers={"apikey": key, "User-Agent": "nexus-publish-preflight",
                                               "Accept": "application/json",
                                               "Application-Name": "Nexus-Agent-Publication",
                                               "Application-Version": "1.0"})
        with build_opener(NoRedirect()).open(request, timeout=30) as response:
            if response.status != 200 or response.geturl() != url:
                raise Blocked("Expected a complete readback from the official API endpoint.")
            expected = readback_length(response.headers)
            # A bounded read can return a valid JSON prefix on an early EOF.
            raw = response.read(2_000_001)
            if expected is not None and expected != str(len(raw)):
                raise Blocked("Expected a complete readback from the official API endpoint.")
        if len(raw) > 2_000_000:
            raise Blocked("Readback response exceeded limit.")
        parsed = json.loads(raw, object_pairs_hook=unique_json_object, parse_constant=reject_json_constant)
        if legacy_account:
            # Validation responses include a key and personal information. Project ONLY this field.
            return {"user_id": parsed["user_id"]}
        if legacy_mod:
            return {"mod_id": parsed["mod_id"], "domain_name": parsed["domain_name"],
                    "user": {"member_id": parsed["user"]["member_id"]}}
        data = parsed["data"]
        if not isinstance(data, dict):
            raise Blocked("Invalid readback schema.")
        return data
    except Blocked:
        raise
    except Exception:
        # HTTP errors include server bodies/URLs; deliberately never expose their text.
        raise Blocked("Official API readback unavailable or malformed.") from None


def validate_relationship(manifest, key, read=api_read):
    try:
        # Mod-file GET returns aggregates, NOT an owning mod. Resolve the page's global v3 mod ID,
        # then prove membership via that mod's file list instead of inventing a response field.
        mod = read("/games/" + manifest["game"] + "/mods/" + manifest["mod_page_id"], key)
        files = read("/mods/" + manifest["mod_id"] + "/files", key)["mod_files"]
        target = read("/mod-files/" + manifest["file_id"], key)
        if (mod["id"] != manifest["mod_id"] or mod["game_scoped_id"] != manifest["mod_page_id"]
                or target["id"] != manifest["file_id"] or not isinstance(files, list)):
            raise Blocked("Existing file / mod / game relationship could not be verified.")
        file_ids = [entry["id"] for entry in files]
        if (not all(valid_id(value) for value in file_ids) or len(set(file_ids)) != len(file_ids)
                or manifest["file_id"] not in file_ids):
            raise Blocked("Existing file / mod / game relationship could not be verified.")
        # Both endpoints return ModFileWithAggregates. A changing count means
        # the two reads cannot establish a single, complete upload chain.
        count = target["versions_count"]
        listed = files[file_ids.index(manifest["file_id"])]["versions_count"]
        if type(count) is not int or count < 1 or type(listed) is not int or count != listed:
            raise Blocked("Existing file version counts unavailable or inconsistent.")
        return count
    except (KeyError, TypeError):
        raise Blocked("Invalid target relationship schema.") from None


def validate_account(manifest, key, read=api_read):
    # Official node-nexus-api da9b8eda... src/types.ts: IValidateKeyResponse and IModInfo/IUser.
    try:
        account = read("/v1/users/validate.json", key)["user_id"]
        mod = read("/v1/games/" + manifest["game"] + "/mods/" + manifest["mod_page_id"] + ".json", key)
        owner = mod["user"]["member_id"]
        if any(type(value) is not int or not 0 < value <= 2**53 - 1 for value in (account, owner, mod["mod_id"])):
            raise Blocked("Account/ownership identity schema unavailable.")
        if str(account) != manifest["expected_user_id"]:
            raise Blocked("Credential does not belong to the approved publishing account.")
        if str(mod["mod_id"]) != manifest["mod_page_id"] or mod["domain_name"] != manifest["game"]:
            raise Blocked("Ownership response identifies another target.")
        if owner != account:
            raise Blocked("Approved account is not the target uploader. Use the uploader's credential; team permission requires separately reviewed official permission evidence.")
    except (KeyError, TypeError):
        raise Blocked("Account/ownership identity schema unavailable; obtain exact uploader evidence before publication.") from None


def validate_target(manifest, key, read=api_read):
    validate_account(manifest, key, read)
    count = validate_relationship(manifest, key, read)
    try:
        versions = read("/mod-files/" + manifest["file_id"] + "/versions", key)["versions"]
        if not isinstance(versions, list) or len(versions) != count:
            raise Blocked("Incomplete target version list.")
        seen = set()
        for entry in versions:
            identifier, label = entry["id"], entry["version"]
            if (not valid_id(identifier) or identifier in seen or entry["file"]["id"] != manifest["file_id"]
                    or not isinstance(label, str) or not label.strip()):
                raise Blocked("Invalid target or version-list schema.")
            if label == manifest["version"]:
                raise Blocked("This version already exists; reconcile instead of uploading again.")
            seen.add(identifier)
    except (KeyError, TypeError):
        raise Blocked("Invalid target or version-list schema.") from None


def readback(manifest, version_id, key, read=api_read):
    version = read("/mod-file-versions/" + version_id, key)
    try:
        return (version["id"] == version_id and version["file"]["id"] == manifest["file_id"]
                and version["version"] == manifest["version"]
                and version["name"] == effective_display_name(manifest)
                and version["category"] == (manifest.get("category") or "main"))
    except (KeyError, TypeError):
        return False


def receipt_path(manifest, state):
    # Key excludes archive/hash so changing bytes cannot bypass uncertain publication state.
    identity = json.dumps([manifest["game"], manifest["mod_id"], manifest["file_id"], manifest["version"]])
    return state / "receipts" / (hashlib.sha256(identity.encode()).hexdigest() + ".json")


def ledger_root(state):
    state = Path(state)
    if not state.is_absolute():
        raise Blocked("Publication ledger requires an absolute persistent path; relative paths depend on the working directory.")
    return state


def target_lock_path(manifest, state):
    identity = json.dumps([manifest["game"], manifest["mod_id"], manifest["file_id"]])
    return state / "locks" / (hashlib.sha256(identity.encode()).hexdigest() + ".json")


def record(manifest, outcome):
    return {"schema": 2, "outcome": outcome, "uploaded": False if outcome == "dry-run" else None, "action_pin": PIN,
            "time_utc": datetime.now(timezone.utc).isoformat(),
            "game": manifest["game"], "mod_page_id": manifest["mod_page_id"],
            "mod_id": manifest["mod_id"], "file_id": manifest["file_id"],
            "version": manifest["version"], "sha256": manifest["sha256"],
            "effective_display_name": effective_display_name(manifest),
            "effective_category": manifest.get("category") or "main",
            "archive_bytes": Path(manifest["archive"]).stat().st_size,
            "version_id": None, "metadata_verified": False, "artifact_verified": False,
            "action_complete": False, "attempt_id": None if outcome == "dry-run" else uuid.uuid4().hex,
            "expected_user_id": manifest["expected_user_id"], "account_verified": False,
            "ownership_verified": False, "target_relationship_verified": False, "action_running": False}


@contextmanager
def operation_lock(manifest, state):
    # Never unlink this inode: unlinking an OS-held lock lets other processes lock a different inode.
    path = state / "operation-locks" / target_lock_path(manifest, state).with_suffix(".lck").name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as stream:
        if stream.seek(0, os.SEEK_END) == 0:
            stream.write(b"\0")
            stream.flush()
            os.fsync(stream.fileno())
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Blocked("Another publication or reconciliation is running for this target.") from None
        try:
            yield
        finally:
            stream.seek(0)
            if os.name == "nt":
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def load_receipt(path, manifest):
    try:
        with path.open("rb") as stream:
            raw = stream.read(65537)
        if len(raw) > 65536:
            raise Blocked("Receipt exceeded its schema limit.")
        data = json.loads(raw, object_pairs_hook=unique_json_object, parse_constant=reject_json_constant)
        if not isinstance(data, dict):
            raise Blocked("Receipt schema unavailable; blind retry remains forbidden.")
        if data.get("schema") == 1:
            raise Blocked("Legacy receipt: automatic migration/lock clearing refused. Independently review stopped uploader, intended account and original artifact evidence before a deliberate ledger migration.")
        if type(data.get("schema")) is not int or data["schema"] != 2 or set(data) != RECEIPT_FIELDS:
            raise Blocked("Receipt schema unavailable; blind retry remains forbidden.")
        for field in ("game", "mod_page_id", "mod_id", "file_id", "version", "sha256", "expected_user_id"):
            if data[field] != manifest[field]:
                raise Blocked("Receipt identity does not match this manifest.")
        if (data["effective_display_name"] != effective_display_name(manifest)
                or data["effective_category"] != (manifest.get("category") or "main")):
            raise Blocked("Receipt effective metadata does not match this manifest.")
        if (data["action_pin"] != PIN or type(data["archive_bytes"]) is not int
                or data["archive_bytes"] != Path(manifest["archive"]).stat().st_size
                or not isinstance(data["attempt_id"], str) or not re.fullmatch(r"[0-9a-f]{32}", data["attempt_id"])):
            raise Blocked("Receipt artifact/pin/attempt identity mismatch.")
        if not isinstance(data["time_utc"], str) or datetime.fromisoformat(data["time_utc"]).utcoffset() is None:
            raise Blocked("Receipt timestamp unavailable.")
        if data["outcome"] not in {"attempt", "unknown", "done"} or data["version_id"] is not None and not valid_id(data["version_id"]):
            raise Blocked("Receipt outcome unavailable.")
        for field in ("metadata_verified", "artifact_verified", "action_complete", "account_verified", "ownership_verified", "target_relationship_verified", "action_running"):
            if type(data[field]) is not bool:
                raise Blocked("Receipt flags malformed.")
        if not all(data[field] for field in ("account_verified", "ownership_verified", "target_relationship_verified")) or data["artifact_verified"]:
            raise Blocked("Receipt verification evidence malformed.")
        done = data["outcome"] == "done"
        if (data["uploaded"] is not (True if done else None) or data["metadata_verified"] is not done
                or data["outcome"] == "attempt" and not data["action_running"]
                or data["action_running"] and (data["action_complete"] or data["version_id"] is not None)
                or done and (data["action_running"] or not valid_id(data["version_id"]))):
            raise Blocked("Receipt outcome/verification flags inconsistent.")
        return data
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        raise Blocked("Receipt unavailable or malformed; blind retry remains forbidden.") from None


def update_owned(path, data, manifest):
    if load_receipt(path, manifest)["attempt_id"] != data["attempt_id"]:
        raise Blocked("Attempt ownership changed; ledger mutation refused.")
    write_receipt(path, data)


def check_attempt_snapshots(manifest, path, lock, receipt, marker):
    # A slow action, prompt or GET can outlast an external change to either
    # record, including conflicting evidence with the same attempt ID.
    if (load_receipt(path, manifest) != receipt or lock.exists() != (marker is not None)
            or marker is not None and load_receipt(lock, manifest) != marker):
        raise Blocked("Publication evidence changed during verification.")


def unlink_owned(path, data, manifest):
    if load_receipt(path, manifest) != data:
        raise Blocked("Attempt evidence changed; lock clearing refused.")
    path.unlink()


def write_receipt(path, data, exclusive=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    stream = temp.open("x", encoding="utf-8")
    try:
        with stream:
            json.dump(data, stream, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        if not exclusive:
            os.replace(temp, path)
            temp = None
        elif os.name == "nt":
            # Windows rename publishes complete bytes and refuses to overwrite.
            temp.rename(path)
            temp = None
        else:
            os.link(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


@contextmanager
def frozen_archive(path):
    if os.name != "nt":
        raise Blocked("Publication runner requires Windows archive sharing locks.")
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    close = kernel.CloseHandle
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL
    # Share reads only: action can open the file, but concurrent writes/deletes are refused.
    handle = create(str(path), 0x80000000, 1, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        raise Blocked("Cannot acquire a read-only archive lock; freeze other writers first.")
    try:
        yield
    finally:
        close(handle)


def execute(manifest, *, publish=False, state=STATE, action=DEFAULT_ACTION,
            credential=None, invoke=invoke_action, read=api_read):
    state = ledger_root(state)
    manifest = preflight(manifest)
    path = receipt_path(manifest, state)
    if not publish:
        data = record(manifest, "dry-run")
        data["target_relationship_verified"] = False
        dry = state / "dry-runs" / (uuid.uuid4().hex + ".json")
        write_receipt(dry, data, exclusive=True)
        return data
    with operation_lock(manifest, state):
        return execute_locked(manifest, path, state, action, credential, invoke, read)


def execute_locked(manifest, path, state, action, credential, invoke, read):
    if path.exists():
        raise Blocked("An attempt/done/unknown receipt already exists. Blind retry refused; reconcile read-only.")
    lock = target_lock_path(manifest, state)
    if lock.exists():
        raise Blocked("This target has an unresolved or concurrent attempt, including another version. Reconcile first.")
    node, bundle = verify_action(action)
    if credential is None:
        raise Blocked("No approved credential source configured.")
    key = credential()
    if (not isinstance(key, str) or not key or key != key.strip(JS_WHITESPACE)
            or any(ord(c) < 32 for c in key)):
        raise Blocked("Credential unavailable or invalid.")
    validate_target(manifest, key, read)
    with frozen_archive(manifest["archive"]), stage_action(bundle) as staged:
        if sha256(manifest["archive"]) != manifest["sha256"]:
            raise Blocked("Archive changed since preflight.")
        data = record(manifest, "attempt")
        data.update(account_verified=True, ownership_verified=True, target_relationship_verified=True,
                    action_running=True)
        try:
            write_receipt(lock, data, exclusive=True)
        except FileExistsError:
            raise Blocked("Concurrent attempt detected; retry refused.") from None
        try:
            write_receipt(path, data, exclusive=True)
        except FileExistsError:
            raise Blocked("Concurrent attempt detected; retry refused.") from None
        except (Exception, KeyboardInterrupt):
            # Nothing was invoked. Clear only our lock, and only if the receipt
            # write left no entry (including a partial file or broken symlink).
            try:
                path.lstat()
            except FileNotFoundError:
                unlink_owned(lock, data, manifest)
            raise
        primary = marker = data.copy()
        try:
            report = invoke(manifest, key, staged, node)
            data["action_running"] = False
            data["version_id"] = report.get("version_id") if valid_id(report.get("version_id")) else None
            data["action_complete"] = report.get("ok") is True and data["version_id"] is not None
            data["outcome"] = "unknown"
            # Keep a discovered ID durable BEFORE readback can fail or the process can be interrupted.
            check_attempt_snapshots(manifest, path, lock, primary, marker)
            update_owned(path, data, manifest)
            primary = data.copy()
            update_owned(lock, data, manifest)
            marker = primary
            if not data["action_complete"]:
                diagnostic = action_diagnostics(report)
                if diagnostic:
                    print("Nexus action stopped. " + " ".join(f"{k}={v}" for k, v in diagnostic.items()),
                          file=sys.stderr)
            if data["action_complete"] and readback(manifest, data["version_id"], key, read):
                data.update(outcome="done", uploaded=True, metadata_verified=True)
        except (Exception, KeyboardInterrupt):
            data.update(outcome="unknown", uploaded=None, metadata_verified=False)
        finally:
            key = None
            # Only a returned invocation establishes termination. An interrupted
            # invocation can leave its child alive after the parent releases the OS lock.
            check_attempt_snapshots(manifest, path, lock, primary, marker)
            if primary != data:
                update_owned(path, data, manifest)
            if marker != data:
                update_owned(lock, data, manifest)
            if data["outcome"] == "done":
                unlink_owned(lock, data, manifest)
    return data


def reconcile(manifest, key=None, *, state=STATE, version_id=None, read=api_read, credential=None):
    state = ledger_root(state)
    # A GET-only reconciliation must still accept receipts from before this
    # description limit was checked. All other manifest checks stay in force.
    manifest = preflight(manifest, reconcile_existing=True)
    with operation_lock(manifest, state):
        return reconcile_locked(manifest, key, state, version_id, read, credential)


def reconcile_locked(manifest, key, state, version_id, read, credential):
    path = receipt_path(manifest, state)
    try:
        data = load_receipt(path, manifest)
        lock = target_lock_path(manifest, state)
        recorded_id = data["version_id"]
        locked = None
        if data["action_running"]:
            raise Blocked("Interrupted running attempt: independently establish uploader termination before deliberate ledger recovery; automatic lock clearing refused.")
        if lock.exists():
            locked = load_receipt(lock, manifest)
            if locked["attempt_id"] != data["attempt_id"]:
                raise Blocked("Attempt ownership changed; reconciliation refused.")
            if locked["action_running"]:
                # The primary receipt is updated first after invoke returns. A
                # crash at that boundary can leave the exact initial marker.
                initial = {**data, "outcome": "attempt", "uploaded": None, "version_id": None,
                           "metadata_verified": False, "action_complete": False, "action_running": True}
                if data["outcome"] not in {"unknown", "done"} or not valid_id(recorded_id) or locked != initial:
                    raise Blocked("Interrupted running attempt: automatic lock clearing refused.")
            elif (locked["time_utc"] != data["time_utc"] or locked["action_complete"] != data["action_complete"]
                  or locked["outcome"] == "done" and data["outcome"] != "done"):
                # The primary receipt is always written first. Only the marker
                # can lag behind, and reconciliation never changes action success.
                raise Blocked("Receipt and lock disagree about the returned action.")
            locked_id = locked["version_id"]
            if recorded_id is not None and locked_id is not None and recorded_id != locked_id:
                raise Blocked("The version ID conflicts between the durable receipt and lock.")
            recorded_id = recorded_id or locked_id
        elif data["outcome"] != "done":
            raise Blocked("Unresolved receipt has no matching durable lock; investigate ledger integrity.")
        # A supplied ID can confirm metadata, but cannot prove the action returned an ID.
        if data["action_complete"] and recorded_id is None:
            raise Blocked("Completed action has no recorded version ID. Inspect the receipt and lock.")
        if version_id is not None and recorded_id is not None and version_id != recorded_id:
            raise Blocked("The supplied version ID conflicts with the durable attempt.")
        identifier = version_id if version_id is not None else recorded_id
        if not valid_id(identifier):
            raise Blocked("Supply an independently identified v3 version ID; no upload retry is available.")
        if key is None:
            if credential is None:
                raise Blocked("Reconciliation requires an approved credential source.")
            key = credential()
        if (not isinstance(key, str) or not key or key != key.strip(JS_WHITESPACE)
                or any(ord(c) < 32 for c in key)):
            raise Blocked("Credential unavailable or invalid.")
        validate_account(manifest, key, read)
        validate_relationship(manifest, key, read)
        if not readback(manifest, identifier, key, read):
            raise Blocked("Reconciliation metadata mismatch.")
        check_attempt_snapshots(manifest, path, lock, data, locked)
        data.update(version_id=identifier, outcome="done", uploaded=True, metadata_verified=True,
                    effective_display_name=effective_display_name(manifest), effective_category=manifest.get("category") or "main")
        # Reconciliation proves publication metadata, not a failed optional changelog or remote bytes.
        update_owned(path, data, manifest)
        if locked is not None:
            update_owned(lock, data, manifest)
            unlink_owned(lock, data, manifest)
        return data
    except (OSError, ValueError, KeyError, TypeError):
        raise Blocked("Receipt unavailable or malformed; blind retry remains forbidden.") from None


def hidden_prompt():
    if not sys.stdin.isatty():
        raise Blocked("Key prompt requires an interactive terminal; no plaintext/stdin fallback.")
    return getpass.getpass("Nexus API key (memory only): ")


def shared_windows_credential():
    import importlib.util
    spec = importlib.util.spec_from_file_location("nexus_shared_credential", HERE / "windows-credential.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    try:
        return module.load()
    except module.CredentialUnavailable:
        raise Blocked("Shared skill-nexus credential unavailable or invalid; configure via nexusmods auth set or use --credential prompt.") from None


def workflow_secret():
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise Blocked("GitHub secret source is only available in an explicitly configured workflow.")
    key = os.environ.pop("NEXUS_PUBLISH_KEY", None)
    if not key:
        raise Blocked("Workflow Nexus API secret is unavailable.")
    return key


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("manifest", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--publish", action="store_true", help="External effect; future explicit publication only")
    mode.add_argument("--reconcile", action="store_true", help="GET-only verification of an existing attempt")
    parser.add_argument("--version-id", help="Independently identified v3 ID for GET-only reconciliation")
    parser.add_argument("--credential", choices=["prompt", "windows-cli", "github-secret"], help="Memory-only credential source")
    parser.add_argument("--action-dir", type=Path, default=DEFAULT_ACTION)
    parser.add_argument("--state-dir", type=Path, default=STATE, help="Persistent ledger; do not change to bypass a receipt")
    parser.add_argument("--report", action="store_true", help="Include elapsed milliseconds in stdout only")
    args = parser.parse_args()
    started = perf_counter()
    if args.version_id is not None and not args.reconcile:
        parser.error("--version-id requires --reconcile")
    try:
        manifest = load_manifest(args.manifest)
        credential = {"prompt": hidden_prompt, "windows-cli": shared_windows_credential, "github-secret": workflow_secret}.get(args.credential)
        if args.reconcile:
            if credential is None:
                raise Blocked("Reconciliation requires an approved credential source.")
            result = reconcile(manifest, credential=credential, state=args.state_dir, version_id=args.version_id)
        else:
            result = execute(manifest, publish=args.publish, action=args.action_dir, state=args.state_dir,
                             credential=credential)
        if args.report:
            result = {**result, "report": {"elapsedMs": round((perf_counter() - started) * 1000)}}
        print(json.dumps(result, indent=2))
        return 2 if result["outcome"] == "unknown" else 0
    except Blocked as error:
        print(str(error), file=sys.stderr)
        return 2
    except (Exception, KeyboardInterrupt):
        print("Runner stopped; inspect the receipt. Raw exception details suppressed.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
