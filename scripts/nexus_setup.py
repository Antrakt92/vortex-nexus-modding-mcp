"""Offline setup for the first installation of the Windows Vortex adapter."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

# The builder binds Setup.py to exactly one set of files. Verify the outer
# download's checksum independently before executing this script.
CONTENT_SHA = ""
TEMPLATE = r"C:\VortexNexusMCP-Workspace-Template-v1"
AGENT = "tools/modding/vortex-agent"
PLUGIN = "adapter"
BUNDLE = "vortex-nexus-modding-mcp-0.33.0-win32.mcpb"
TITLE = "Vortex Nexus Modding MCP 0.33.0"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(files):
    return sha(json.dumps({key: sha(data) for key, data in files.items()}, sort_keys=True).encode())


def regular(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise RuntimeError("Extract the kit to an ordinary local folder without links.")
    return info


def read_files(root):
    for parent in reversed(root.parents):
        regular(parent)
    regular(root)
    files = {}
    pending = [root]
    while pending:
        for path in pending.pop().iterdir():
            info = regular(path)
            if stat.S_ISDIR(info.st_mode):
                pending.append(path)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                files[path.relative_to(root).as_posix()] = path.read_bytes()
            else:
                raise RuntimeError("Unexpected entry in Files.")
    if not CONTENT_SHA or fingerprint(files) != CONTENT_SHA:
        raise RuntimeError("Kit files differ. Extract a verified ZIP into a new empty folder.")
    return files


def bind(files, workspace):
    """Replace only the JSON string emitted by the pinned adapter build."""
    name = PLUGIN + "/index.js"
    meta = PLUGIN + "/provenance.json"
    provenance = json.loads(files[meta])
    marker = json.dumps(TEMPLATE).encode()
    if (files[name].count(marker) != 1 or provenance["workspaceRoot"] != TEMPLATE
            or provenance["maintainedSource"] != AGENT or provenance["pluginSha256"] != sha(files[name])):
        raise RuntimeError("Adapter template mismatch.")
    bundle = files[name].replace(marker, json.dumps(str(workspace)).encode())
    provenance.update(workspaceRoot=str(workspace), maintainedSource=str(workspace / AGENT),
                      pluginSha256=sha(bundle))
    return {**files, name: bundle, meta: json.dumps(provenance, indent=2).encode()}, sha(bundle)


def load_manager(directory):
    spec = importlib.util.spec_from_file_location("kit_manager", directory / "manage-install.py")
    manager = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(manager)
    return manager


def check_target(manager, roots):
    for path in [manager.ROOT, manager.PLUGINS / "vortex-agent"]:
        if manager.no_reparse(path) is not None:
            raise RuntimeError("Existing workspace or adapter. Keep it intact and use the upgrade guide.")
    manager.no_reparse(manager.PLUGINS)
    if not manager.PLUGINS.is_dir():
        raise RuntimeError("Start Vortex once with the default user data location, then close it.")
    games = manager.game_roots(roots)
    for game in games:
        manager.no_reparse(game)
        for target in [manager.ROOT, manager.PLUGINS]:
            if target.is_relative_to(game) or game.is_relative_to(target):
                raise RuntimeError("Select the game installation folder, separate from Vortex and setup.")
    manager.stopped()
    # Refuse unreadable or linked protected folders before reserving a workspace.
    manager.protected_inventory(games)


def initialize(node, agent):
    result = subprocess.run([node, str(agent / "credential.cjs"), "--initialize"],
                            capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError("Local credential setup failed. Preserve the workspace for inspection.")


def install(manager, files, node, roots):
    check_target(manager, roots)
    workspace = manager.ROOT
    payload, digest = bind(files, workspace)
    workspace.mkdir()
    for name, data in payload.items():
        dest = workspace / name
        manager.no_reparse(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as handle:
            handle.write(data)
        if manager.sha(dest) != sha(data):
            raise RuntimeError("Workspace copy failed verification.")
    adapter = workspace / PLUGIN
    agent = workspace / AGENT
    provenance = manager.package(adapter, digest, "1.1.0")
    manager.verify_runtime_workspace(provenance)
    manager.verify_sources(provenance)
    manager.snapshot("before", roots)
    initialize(node, agent)
    manager.install(digest, package_root=str(adapter))
    manager.snapshot("after", roots)
    manager.compare("before", "after")
    config = {"mcpServers": {"vortex": {"command": node, "args": [str(agent / "bridge.mjs")],
                                      "env": {"NEXUS_WORKSPACE": str(workspace)}}}}
    with (workspace / "client-example.json").open("x", encoding="utf-8") as handle:
        json.dump(config, handle, indent=2)


def environment():
    if os.name != "nt" or sys.version_info < (3, 11) or not sys.flags.isolated:
        raise RuntimeError("Use Python 3.11+ on Windows. Run py -3 -I -B Setup.py")
    if any(os.getenv(key) for key in ("NEXUS_WORKSPACE", "NEXUS_CONTEXT_ROOT", "NEXUS_RUNTIME_WORKSPACE",
                                      "NODE_OPTIONS", "NODE_PATH")):
        raise RuntimeError("Custom Node or Nexus environment detected. Use the manual setup guide.")
    local = Path(os.environ["LOCALAPPDATA"])
    if not local.is_absolute() or not local.is_dir() or not Path(os.environ["APPDATA"]).is_absolute():
        raise RuntimeError("A local Windows user profile is required.")
    os.environ["NoDefaultCurrentDirectoryInExePath"] = "1"
    os.chdir(local)
    node = shutil.which("node.exe")
    if not node or not Path(node).is_absolute():
        raise RuntimeError("Install Node.js 24 and open a new terminal.")
    version = subprocess.check_output([node, "--version"], text=True, timeout=10).strip()
    match = re.fullmatch(r"v24\.(\d+)\.\d+", version)
    if not match or int(match[1]) < 11:
        raise RuntimeError("Use Node.js 24.11 or later in the 24.x line.")
    workspace = local / "VortexNexusMCP"
    os.environ["NEXUS_WORKSPACE"] = str(workspace)
    return workspace, node


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="verify the extracted kit only")
    mode.add_argument("--install", action="store_true", help="explicit first installation")
    parser.add_argument("--game-root", action="append", help="absolute game folder for protected snapshots")
    args = parser.parse_args()
    if bool(args.game_root) != args.install:
        parser.error("Use --install with at least one --game-root.")
    source = Path(__file__).absolute().parent / "Files"
    files = read_files(source)
    if args.check:
        print(TITLE + " kit verified. No changes made.")
        return
    sys.dont_write_bytecode = True
    workspace, node = environment()
    manager = load_manager(source / AGENT)
    roots = args.game_root
    if not args.install:
        from tkinter import Tk, filedialog, messagebox
        window = Tk()
        window.withdraw()
        if not messagebox.askokcancel(TITLE, "First installation only. Close Vortex and games.\n\n"
                "Choose your game folder for a before/after check. Setup writes the extension under "
                "Vortex plugins and creates a private Windows credential and workspace here:\n\n"
                + str(workspace) + "\n\nYour MCP client will stay unchanged."):
            return
        selected = filedialog.askdirectory(title="Choose the game installation folder", mustexist=True)
        if not selected:
            return
        roots = [selected]
        if not messagebox.askyesno(TITLE, "Check this game folder and install the adapter?\n\n" + selected):
            return
    try:
        install(manager, files, node, roots)
    except Exception as error:
        if not args.install:
            messagebox.showerror(TITLE, str(error) + "\n\nKeep any existing files for inspection.")
        raise
    steps = ("Start Vortex. In your MCP client import the .mcpb or use client-example.json from:\n\n"
             + str(workspace) + "\n\nChoose this same folder as the workspace. Try health first.")
    print(steps)
    if not args.install:
        messagebox.showinfo(TITLE, steps)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError, KeyError, ValueError, ImportError) as error:
        sys.exit("Setup stopped. " + str(error))
