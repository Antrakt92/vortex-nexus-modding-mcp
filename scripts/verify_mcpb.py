"""Verify downloaded release assets. Optionally probe a configured adapter, read-only."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import subprocess
import zipfile

from build_mcpb import BUNDLE, SOURCE, build, sha


def verify(release):
    assets = build((release / SOURCE).read_bytes(), (release / (SOURCE + ".sha256")).read_bytes())
    for name, expected in assets.items():
        if (release / name).read_bytes() != expected:
            raise ValueError(f"Distribution mismatch: {name}")
    if assets["server.json"] != (Path(__file__).resolve().parents[1] / "server.json").read_bytes():
        raise ValueError("Registry metadata differs from the reviewed descriptor")
    return assets[BUNDLE]


def smoke(bundle, workspace, target):
    """Only call with the bytes returned by verify(). Never print the local health payload."""
    if os.name != "nt" or not workspace.is_absolute() or not workspace.is_dir():
        raise ValueError("A configured Windows workspace is required")
    target.mkdir()
    with zipfile.ZipFile(io.BytesIO(bundle)) as z:
        z.extractall(target)
        cfg = json.loads(z.read("manifest.json"))["server"]["mcp_config"]
    env = {k: v for k, v in os.environ.items()
           if k.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "USERPROFILE", "APPDATA",
                            "LOCALAPPDATA", "TEMP", "TMP", "PATHEXT", "COMSPEC"}}
    env.update({k: v.replace("${user_config.workspace}", str(workspace)) for k, v in cfg["env"].items()})
    args = [v.replace("${__dirname}", str(target.resolve())) for v in cfg["args"]]
    with ThreadPoolExecutor(1) as pool, subprocess.Popen(
            [cfg["command"], *args], env=env, cwd=target, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        def send(method, params, uid=None):
            data = {"jsonrpc": "2.0", "method": method, "params": params}
            if uid is not None:
                data["id"] = uid
            proc.stdin.write(json.dumps(data).encode() + b"\n")
            proc.stdin.flush()
            if uid is None:
                return
            line = pool.submit(proc.stdout.readline, 8 * 1024 * 1024).result(timeout=40)
            if not line:
                raise RuntimeError(f"No reply for {method}")
            result = json.loads(line)
            if result.get("id") != uid or "result" not in result or result["result"].get("isError"):
                raise RuntimeError(f"Bridge rejected {method}. Check the local adapter and workspace.")
            return result["result"]

        try:
            init = send("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                       "clientInfo": {"name": "vortex-mcpb-read", "version": "1.0.0"}}, 1)
            send("notifications/initialized", {})
            listing = send("tools/list", {}, 2)
            names = [tool["name"] for tool in listing["tools"]]
            expected = {"health", "inspect_session", "find_collection_downloads", "reconcile_operation"}
            if listing.get("nextCursor") or not expected.issubset(names) or len(names) != len(set(names)):
                raise RuntimeError("Unexpected or incomplete tool inventory")
            health = send("tools/call", {"name": "health", "arguments": {}}, 3)
            status = json.loads(health["content"][0]["text"])
            if not status.get("rendererAppVersion"):
                raise RuntimeError("Missing renderer version")
            result = send("tools/call", {"name": "inspect_session", "arguments": {"diagnostics": True}}, 4)
            snapshot = json.loads(result["content"][0]["text"])
            if snapshot.get("status") not in {"partial", "ok"}:
                raise RuntimeError("Unexpected inspection status")
            proc.stdin.close()
            if proc.wait(timeout=10) != 0:
                raise RuntimeError("Bridge did not close cleanly")
            return {"protocol": init["protocolVersion"], "renderer": status["rendererAppVersion"],
                    "tools": len(names), "health": "ok", "inspection": snapshot["status"]}
        finally:
            if proc.poll() is None:
                proc.kill()  # Only the probe's own stdio child.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="directory with all five downloaded assets")
    parser.add_argument("--smoke-workspace", type=Path, help="existing configured Windows adapter workspace")
    parser.add_argument("--extract-to", type=Path, help="new directory for the optional probe")
    args = parser.parse_args()
    if bool(args.smoke_workspace) != bool(args.extract_to):
        parser.error("Provide both --smoke-workspace and --extract-to, or neither")
    bundle = verify(args.release)
    print("Verified", BUNDLE, sha(bundle))
    if args.smoke_workspace:
        print(json.dumps(smoke(bundle, args.smoke_workspace, args.extract_to)))


if __name__ == "__main__":
    main()
