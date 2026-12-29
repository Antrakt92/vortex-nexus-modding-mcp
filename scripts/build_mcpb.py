"""Build the client-only Windows MCPB from a verified public source release."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import zipfile

REPO = "Antrakt92/vortex-nexus-modding-mcp"
URL = f"https://github.com/{REPO}"
HOME = "https://antrakt92.github.io/vortex-nexus-modding-mcp/"
NAME = "vortex-nexus-modding-mcp"
VERSION = "0.33.0"
BASE = f"{NAME}-{VERSION}"
SOURCE = f"{BASE}-source.zip"
ROOT = Path(__file__).resolve().parents[1]
BUNDLE = f"{BASE}-win32.mcpb"
DOWNLOAD = f"{URL}/releases/download/v{VERSION}/"
TITLE = "Vortex Nexus Modding MCP"
DESCRIPTION = "Inspect mods, downloads and conflicts with a running Vortex adapter on Windows."
AGENT = "tools/modding/vortex-agent/"
ENTRY = AGENT + "bridge.mjs"

# Review imports when updating the source pin. No directory copy, local configuration,
# native executables, install scripts, test fixtures or client credentials.
RUNTIME = """
agent-queue.mjs bridge.mjs collection-downloads.mjs collection-wizard-runner.mjs credential.cjs
download-identity.cjs immutable-records.mjs install-diagnostics.cjs
installed-candidate-assessment.cjs local-archive-policy.cjs official-vortex-hosts.cjs
own-zip.cjs owner-switch.cjs paths-core.cjs paths.cjs plan-contract.mjs plan-group.mjs plan-journal.mjs
plan-tool.mjs receipt-observation.mjs receipts.cjs serialization.cjs session.mjs settle-review-reads.mjs strict-json.cjs tracked-batch.cjs
tracked-jinguji.cjs tracked-native-payload.mjs tracked-rar5.cjs
stock-vortex-2.9.1-admission.json stock-vortex-2.10.1-admission.json
stock-vortex-2.11.0-admission.json stock-vortex-2.12.0-admission.json
""".split()
NOTICES = ("LICENSE", "dependencies/vortex-mcp/LICENSE.md",
           "dependencies/vortex-mcp/THIRD-PARTY-NOTICES.md")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode()


def manifest():
    return {
        "manifest_version": "0.3", "name": NAME, "display_name": TITLE,
        "version": VERSION, "description": DESCRIPTION,
        "long_description": (
            "Local stdio bridge only. Install the matching Vortex extension separately, "
            "initialize its workspace and start Vortex before connecting. Requires Windows "
            "and Node.js 24. The tool list includes guarded writes. Review permissions "
            "and begin with health. Never share credentials or private diagnostics."
        ),
        "author": {"name": "Antrakt92", "url": URL},
        "repository": {"type": "git", "url": URL + ".git"},
        "homepage": HOME, "documentation": HOME + "quickstart/",
        "license": "GPL-3.0-only", "tools_generated": True,
        "compatibility": {"platforms": ["win32"], "runtimes": {"node": ">=24 <25"}},
        "server": {"type": "node", "entry_point": ENTRY, "mcp_config": {
            "command": "node", "args": ["${__dirname}/" + ENTRY],
            "env": {"NEXUS_WORKSPACE": "${user_config.workspace}"},
        }},
        "user_config": {"workspace": {
            "type": "directory", "title": "Existing Vortex MCP workspace",
            "description": "Choose the adapter workspace containing local-state. "
                           "Do not select the game, staging or downloads directory.",
            "required": True,
        }},
    }


def descriptor(digest):
    return {
        "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
        "name": f"io.github.{REPO}", "title": TITLE, "description": DESCRIPTION,
        "repository": {"url": URL, "source": "github"}, "version": VERSION, "websiteUrl": HOME,
        "packages": [{"registryType": "mcpb", "identifier": DOWNLOAD + BUNDLE,
                      "fileSha256": digest, "transport": {"type": "stdio"}}],
    }


def release_zip(entries, *, deflate=False):
    """Write ordered (path, bytes) pairs with identical metadata on every builder."""
    stream = io.BytesIO()
    compression = zipfile.ZIP_DEFLATED if deflate else zipfile.ZIP_STORED
    with zipfile.ZipFile(stream, "w") as target:
        for name, data in entries:
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            target.writestr(info, data, compress_type=compression, compresslevel=9 if deflate else None)
    return stream.getvalue()


def source_archive():
    """Reconstruct the exact release from a trusted checkout, independently of downloads."""
    inventory = (ROOT / "recovery-manifest.json").read_bytes()
    rows = json.loads(inventory)["files"]
    names = {row["path"]: row["sha256_lf"] for row in rows}
    if len(names) != len(rows) or "recovery-manifest.json" in names:
        raise ValueError("Duplicate source entry")
    names["recovery-manifest.json"] = sha(inventory)

    def verified_entries():
        for name, expected in sorted(names.items()):
            file = ROOT / name
            if (not file.resolve().is_relative_to(ROOT) or file.resolve() != file
                    or file.relative_to(ROOT).as_posix() != name):
                raise ValueError("Source path mismatch")
            data = file.read_bytes()
            # This historical text inventory can still be checked out with CRLF.
            if name == "recovery/initial-import-manifest.json":
                data = data.replace(b"\r\n", b"\n")
            if sha(data.replace(b"\r\n", b"\n")) != expected:
                raise ValueError(f"Unverified release source: {name}")
            yield f"{BASE}/{name}", data

    return release_zip(verified_entries())


def build(source, checksum):
    expected = sha(source_archive())
    if sha(source) != expected or checksum != f"{expected}  {SOURCE}\n".encode():
        raise ValueError("Source release or checksum mismatch")
    with zipfile.ZipFile(io.BytesIO(source)) as z:
        names = [AGENT + name for name in RUNTIME] + list(NOTICES)
        files = {name: z.read(f"{BASE}/{name}") for name in names}
    files["manifest.json"] = encode(manifest())
    files["README.md"] = (
        f"# {TITLE} {VERSION}\n\nWindows stdio client for the separately installed "
        f"adapter. Follow the [setup guide]({HOME}quickstart/) before connecting.\n\n"
        f"[Complete corresponding source]({DOWNLOAD}{SOURCE}) "
        f"([SHA-256]({DOWNLOAD}{SOURCE}.sha256)) · "
        f"[Provenance and licenses]({URL}/blob/v{VERSION}/docs/LICENSES.md)\n"
    ).encode()
    bundle = release_zip(sorted(files.items()))
    assets = {BUNDLE: bundle, "server.json": encode(descriptor(sha(bundle)))}
    all_assets = {SOURCE: source, SOURCE + ".sha256": checksum, **assets}
    assets["SHA256SUMS"] = "".join(
        f"{sha(data)}  {name}\n" for name, data in sorted(all_assets.items())
    ).encode()
    return assets


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="directory with the original ZIP and .sha256")
    parser.add_argument("output", type=Path, help="new directory for the three additional assets")
    args = parser.parse_args()
    assets = build((args.release / SOURCE).read_bytes(),
                   (args.release / (SOURCE + ".sha256")).read_bytes())
    args.output.mkdir()
    for name, data in assets.items():
        with (args.output / name).open("xb") as handle:
            handle.write(data)
        print(sha(data), name)


if __name__ == "__main__":
    main()
