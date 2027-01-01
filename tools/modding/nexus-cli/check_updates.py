"""Plan or explicitly read public Cyberpunk Nexus file metadata. No installation."""
import argparse
from array import array
from heapq import merge
from time import perf_counter
from http.client import HTTPException
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import unicodedata
import urllib.error
import urllib.request


URL = "https://api.nexusmods.com/v2/graphql"
FIELDS = "modId fileId name version date category groupId sizeInBytes"
FILE_FIELDS = frozenset(FIELDS.split())
# Bound diagnostics to known Nexus values. Never infer publication from a file category.
MOD_STATUSES = frozenset({"published", "under_moderation", "not_published", "publish_with_game",
                          "removed", "wastebinned", "hidden"})
BATCH = 8
MAX_UPLOAD_SECOND = 253402300799  # 9999-12-31T23:59:59Z. Never guess a conversion from milliseconds.
MAX_RESPONSE = 4 * 1024 * 1024
# Reserve 256 KiB for envelope and bounded diagnostics (at most 500 pairs).
MAX_RESULTS = 8 * 1024 * 1024 - 256 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def unique_object(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError("duplicate key")
    return result


def reject_non_json_number(_):
    raise ValueError("invalid numeric literal")


def decode(data):
    return json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_object,
                      parse_constant=reject_non_json_number)


def valid_id(value):
    return type(value) is int and 0 < value < 2**53


def pairs_from(request):
    if (not isinstance(request, dict) or set(request) != {"gameId", "files"}
            or request["gameId"] != "cyberpunk2077" or not isinstance(request["files"], list)
            or not 1 <= len(request["files"]) <= 500):
        raise ValueError("invalid request")
    pairs = {}
    for item in request["files"]:
        if (not isinstance(item, dict) or set(item) != {"nexusModId", "nexusFileId"}
                or not all(map(valid_id, item.values()))):
            raise ValueError("invalid pair")
        pairs[item["nexusModId"], item["nexusFileId"]] = None
    return list(pairs)


def check_response_size(headers, size):
    # HTTPResponse.read(limit) can return a short body without raising on EOF.
    # Check every declaration, including repeated or comma-joined field values.
    if getattr(headers, "defects", ()):
        raise ValueError("malformed response headers")
    has_length = has_transfer_encoding = False
    for name, value in headers.items():
        name = name.lower()
        if name == "content-range":
            raise ValueError("partial response")
        if name == "transfer-encoding":
            # http.client decodes a single chunked value only.
            if has_transfer_encoding or value.lower() != "chunked":
                raise ValueError("ambiguous response encoding")
            has_transfer_encoding = True
        if name == "content-length":
            has_length = True
            for item in value.split(","):
                length = item.strip(" \t")
                if (not length.isascii() or not length.isdigit()
                        or (length.lstrip("0") or "0") != str(size)):
                    raise ValueError("invalid response length")
    if has_length and has_transfer_encoding:
        raise ValueError("ambiguous response length")


def fetch(batch):
    query = "{ " + " ".join(
        f'p{i}:mod(modId:"{i}",gameId:"3333"){{modId status}} '
        f'm{i}:modFiles(modId:"{i}",gameId:"3333"){{{FIELDS}}}' for i in batch
    ) + " }"
    request = urllib.request.Request(URL, data=json.dumps({"query": query}).encode(),
                                     headers={"Content-Type": "application/json",
                                              "User-Agent": "Nexus-Modding-Tools-update-check"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=18) as response:
        if response.status != 200 or response.geturl() != URL:
            raise ValueError("unexpected response")
        raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError("response too large")
        check_response_size(response.headers, len(raw))
    return decode(raw)


def valid_size(size):
    # Some public file listings lack a size. Never convert unknown to zero.
    return size is None or (isinstance(size, str) and 1 <= len(size) <= 20
                            and size.isascii() and size.isdigit())


def same_mod(identity, mod):
    return (valid_id(identity) and identity == mod) or identity == str(mod)


def mod_status(page, mod):
    if not isinstance(page, dict) or set(page) != {"modId", "status"}:
        return "unknown"
    identity, status = page["modId"], page["status"]
    if not same_mod(identity, mod):
        return "unknown"
    return status if isinstance(status, str) and status in MOD_STATUSES else "unknown"


def valid_label(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 512 or "\x00" in value:
        return False
    if value.isascii() and value.isprintable():
        return bool(value.strip())
    # JSON escape sequences may decode to unpaired UTF-16 surrogates.
    # Preserve legitimate joiners in visible text such as emoji sequences.
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    # Joiners and combining marks alone do not identify an upload.
    return any(unicodedata.category(char)[0] in "LNPS" for char in value)


def index_files(rows, mod):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 5000:
        return None
    files = {}
    for row in rows:
        if (not isinstance(row, dict) or row.keys() != FILE_FIELDS
                or not same_mod(row["modId"], mod)
                or not valid_id(row["fileId"]) or row["fileId"] in files
                or type(row["date"]) is not int or not 0 < row["date"] <= MAX_UPLOAD_SECOND
                or (row["groupId"] is not None and not valid_id(row["groupId"]))
                or not all(valid_label(row[k]) for k in ("name", "version", "category"))
                or not valid_size(row["sizeInBytes"])):
            return None
        files[row["fileId"]] = {k: v for k, v in row.items() if k != "modId"}
    return files


def conflicting_projects(listings):
    """A download version belongs to one project within the queried game."""
    def tagged(mod, file_ids):
        for file_id in file_ids:
            yield file_id, mod

    conflicts = set()
    previous_file = previous_mod = None
    for file_id, mod in merge(*(tagged(mod, files) for mod, files in listings.items())):
        if file_id == previous_file and mod != previous_mod:
            conflicts.update((previous_mod, mod))
        previous_file, previous_mod = file_id, mod
    return conflicts


def failed_projects(envelope, batch):
    """Trust partial data only when every error maps to a field we queried."""
    aliases = {f"{prefix}{i}": i for i in batch for prefix in ("p", "m")}
    # This query consumes one complete response, never a streamed fragment.
    if (not isinstance(envelope, dict) or not isinstance(envelope.get("data"), dict)
            or envelope.get("hasNext", False) is not False
            or any(envelope.get(field, []) != [] for field in ("pending", "incremental", "completed"))
            or set(envelope["data"]) - aliases.keys() or not isinstance(envelope.get("errors", []), list)):
        return batch
    failed = set()
    for error in envelope.get("errors", []):
        path = error.get("path") if isinstance(error, dict) else None
        if (not isinstance(path, list) or not path or not isinstance(path[0], str)
                or path[0] not in aliases or not isinstance(error.get("message"), str)
                or not error["message"].strip()):
            return batch
        alias, *tail = path
        if tail:
            if alias.startswith("p"):
                if len(tail) != 1 or tail[0] not in ("modId", "status"):
                    return batch
            elif (len(tail) > 2 or type(tail[0]) is not int or tail[0] < 0
                  or (len(tail) == 2 and (not isinstance(tail[1], str) or tail[1] not in FILE_FIELDS))):
                return batch
        failed.add(aliases[alias])
    return [mod for mod in batch if mod in failed]


def check(request, *, apply_read=False):
    pairs = pairs_from(request)
    ids = list(dict.fromkeys(mod for mod, _ in pairs))
    batches = [ids[i:i+BATCH] for i in range(0, len(ids), BATCH)]
    report = dict(status="planned", requestedCount=len(request["files"]), uniqueCount=len(pairs),
                  modCount=len(ids), batchCount=len(batches), requestsMade=0)
    if not apply_read:
        return report
    results, issues = [], []
    listings = {}
    byte_budget = MAX_RESULTS
    requested = {}
    for mod, file_id in pairs:
        requested.setdefault(mod, []).append(file_id)
    report.update(startedAtUTC=datetime.now(timezone.utc).isoformat(), results=results, issues=issues)
    for batch in batches:
        if not byte_budget:
            issues.append(dict(modIds=ids[report["requestsMade"] * BATCH:], reason="not_requested"))
            break
        report["requestsMade"] += 1
        try:
            envelope = fetch(batch)
        except urllib.error.HTTPError as error:
            error.close()
            issues.append(dict(modIds=batch, reason="http", status=error.code))
            if error.code in (401, 403, 429):
                remaining = ids[report["requestsMade"] * BATCH:]
                if remaining:
                    issues.append(dict(modIds=remaining, reason="not_requested"))
                break
            continue
        except (ValueError, RecursionError, OSError, HTTPException):
            issues.append(dict(modIds=batch, reason="invalid_response_or_transport"))
            continue
        failed = failed_projects(envelope, batch)
        if failed:
            issues.append(dict(modIds=failed, reason="graphql_or_unexpected_response"))
        for mod in batch:
            if mod in failed:
                continue
            status = mod_status(envelope["data"].get(f"p{mod}"), mod)
            files = index_files(envelope["data"].get(f"m{mod}"), mod)
            # Anonymous metadata cannot establish permission to download a specific file.
            evidence = dict(modStatus=status, hasValidatedListing=bool(files), downloadAvailability="unknown")
            if status != "published":
                reason = "mod_status_unverified" if status == "unknown" else "mod_not_published"
                issues.append(dict(modIds=[mod], reason=reason, **evidence))
                continue
            if not files:
                issues.append(dict(modIds=[mod], reason="missing_or_invalid_files"))
                continue
            # Compare across batches without retaining every row or a 2.5-million-key dictionary.
            listings[mod] = array("Q", sorted(files))
            for file_id in requested[mod]:
                current = files.get(file_id)
                if not current:
                    issues.append(dict(modIds=[mod], fileId=file_id, reason="current_file_missing"))
                    continue
                if not byte_budget:
                    issues.append(dict(modIds=[mod], fileId=file_id, reason="result_limit"))
                    continue
                newer = [row for row in files.values() if row["date"] > current["date"]]
                item = dict(nexusModId=mod, current=current, newerUploads=newer, **evidence)
                # Same ASCII serialization as stdout. Include the array delimiter.
                size = len(json.dumps(item, separators=(",", ":"))) + 1
                if size <= byte_budget:
                    byte_budget -= size
                    results.append(item)
                    continue
                byte_budget = 0
                issues.append(dict(modIds=[mod], fileId=file_id, reason="result_limit"))
    conflicts = conflicting_projects(listings)
    if conflicts:
        issues.append(dict(modIds=[mod for mod in ids if mod in conflicts], reason="conflicting_file_ids"))
        report["results"] = [row for row in results if row["nexusModId"] not in conflicts]
    report["status"] = "partial" if issues else "complete"
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("request", type=Path)
    parser.add_argument("--apply-read", action="store_true", help="send only public mod IDs to Nexus")
    parser.add_argument("--report", action="store_true", help="Include elapsed milliseconds in stdout only")
    args = parser.parse_args()
    started = perf_counter()
    try:
        with args.request.open("rb") as stream:
            raw = stream.read(131073)
        if len(raw) > 131072:
            raise ValueError("request too large")
        report = check(decode(raw), apply_read=args.apply_read)
    except (ValueError, RecursionError, OSError):
        parser.error("Expected a bounded Cyberpunk request with 1-500 exact positive Nexus ID pairs.")
    if args.report:
        report["report"] = {"elapsedMs": round((perf_counter() - started) * 1000)}
    print(json.dumps(report, separators=(",", ":")))
    return 2 if report["status"] == "partial" else 0


if __name__ == "__main__":
    sys.exit(main())
