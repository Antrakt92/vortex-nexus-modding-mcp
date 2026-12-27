"""Package the reviewed Windows adapter and its matching public client for Nexus."""
import argparse
import io
import json
from pathlib import Path
import zipfile

import build_mcpb as release
import nexus_setup as setup

NAME = release.BASE + "-windows-kit.zip"
ADAPTER_SHA = "0ceb3001b9f541361ec6f6ac726e0a5803d9688289e87cbd243fa5343028f6c6"
INFO_SHA = "2a312910bcd25572e0cecfc2b5ca2cad0c44106c8e9e62e509025b14a28929b3"
PROVENANCE_SHA = "e86e4b55c364b29ba66cbf2edd3619915ad66868f3347e270a421cc64e1cd05f"
CLIENT_SHA = "9ab249d71908f142d7511769067f6204495efa272e8b8064b6c2c40357f714de"
NOTICES = ("LICENSE.md", "THIRD-PARTY-NOTICES.md")
SCRIPTS = Path(__file__).resolve().parent


def payload(directory, plugin):
    source = (directory / release.SOURCE).read_bytes()
    client = release.build(source, (directory / (release.SOURCE + ".sha256")).read_bytes())[release.BUNDLE]
    if (release.BUNDLE != setup.BUNDLE or release.sha(client) != CLIENT_SHA
            or (directory / release.BUNDLE).read_bytes() != client):
        raise ValueError("Client mismatch")
    expected = {"index.js", "info.json", "provenance.json", *NOTICES}
    if {entry.name for entry in plugin.iterdir()} != expected:
        raise ValueError("Unexpected adapter contents")
    adapter = {name: (plugin / name).read_bytes() for name in expected}
    meta = json.loads(adapter["provenance.json"])
    # Discard the build machine's location. Bind the real location only at setup.
    meta["maintainedSource"] = setup.AGENT
    if (release.sha(adapter["index.js"]) != ADAPTER_SHA or release.sha(adapter["info.json"]) != INFO_SHA
            or release.sha(json.dumps(meta, sort_keys=True).encode()) != PROVENANCE_SHA
            or meta["workspaceRoot"] != setup.TEMPLATE or meta["pluginSha256"] != ADAPTER_SHA):
        raise ValueError("Adapter build differs from the reviewed template")
    adapter["provenance.json"] = release.encode(meta)
    files = {setup.BUNDLE: client, **{setup.PLUGIN + "/" + key: data for key, data in adapter.items()}}
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        def read(name):
            return archive.read(release.BASE + "/" + name)

        files["LICENSE"] = read("LICENSE")
        for name in NOTICES:
            if adapter[name] != read("dependencies/vortex-mcp/" + name):
                raise ValueError("License mismatch")
        for name in set(meta["sources"]) | set(release.RUNTIME):
            data = read(release.AGENT + name)
            if name in meta["sources"] and release.sha(data) != meta["sources"][name]:
                raise ValueError("Maintained source mismatch")
            files[setup.AGENT + "/" + name] = data
    return files


def pack(files):
    launcher = (SCRIPTS / "nexus_setup.py").read_text(encoding="utf-8")
    marker = 'CONTENT_SHA = ""'
    if launcher.count(marker) != 1:
        raise ValueError("Missing setup integrity marker")
    launcher = launcher.replace(marker, 'CONTENT_SHA = "' + setup.fingerprint(files) + '"')
    guide = (SCRIPTS / "nexus_start.txt").read_text(encoding="utf-8")
    if release.DOWNLOAD + release.SOURCE not in guide or setup.BUNDLE not in guide:
        raise ValueError("Start guide requires matching source and client")
    entries = {"Setup.py": launcher.encode(), "START HERE.txt": guide.replace("\n", "\r\n").encode(),
               **{"Files/" + key: data for key, data in files.items()}}
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as target:
        for name, data in sorted(entries.items()):
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            target.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return stream.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="published source ZIP, checksum and Windows MCPB")
    parser.add_argument("plugin", type=Path, help="template build's plugin/vortex-agent directory")
    parser.add_argument("output", type=Path, help="new directory for the ZIP and its checksum")
    args = parser.parse_args()
    archive = pack(payload(args.release, args.plugin))
    checksum = f"{release.sha(archive)}  {NAME}\n"
    args.output.mkdir()
    with (args.output / NAME).open("xb") as handle:
        handle.write(archive)
    with (args.output / (NAME + ".sha256")).open("xb") as handle:
        handle.write(checksum.encode())
    print(checksum, end="")


if __name__ == "__main__":
    main()
