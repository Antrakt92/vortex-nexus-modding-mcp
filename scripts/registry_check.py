"""Verify the explicit public MCP Registry entry and its latest alias."""
import argparse
import json
from pathlib import Path
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import urlopen

from build_mcpb import REPO, VERSION

BASE = "https://registry.modelcontextprotocol.io/v0.1/servers/io.github." + quote(REPO, safe="") + "/versions/"


def matching(result, expected):
    record = result["server"]
    status = result.get("_meta", {}).get("io.modelcontextprotocol.registry/official", {})
    return (all(record.get(key) == expected[key] for key in
                ("name", "version", "title", "description", "websiteUrl", "packages"))
            and record.get("repository", {}).get("url") == expected["repository"]["url"]
            and not record.get("remotes") and status.get("status") == "active")


def lookup(version, expected):
    try:
        with urlopen(BASE + version, timeout=15) as result:
            entry = json.load(result)
    except HTTPError as exc:
        if exc.code == 404:
            return False
        raise
    if not matching(entry, expected):
        if version == "latest" and entry["server"].get("version") != VERSION:
            return False
        raise ValueError(f"Different or inactive registry entry for {version}")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--before", action="store_true", help="probe the exact version before publication")
    modes.add_argument("--wait", action="store_true", help="allow for public read propagation")
    args = parser.parse_args()
    expected = json.loads((Path(__file__).resolve().parents[1] / "server.json").read_bytes())
    if expected["name"] != "io.github." + REPO or expected["version"] != VERSION:
        raise ValueError("Wrong Registry namespace or version")
    if args.before:
        print("present" if lookup(VERSION, expected) else "missing")
        return
    attempts = 12 if args.wait else 1
    for attempt in range(attempts):
        try:
            if lookup(VERSION, expected) and lookup("latest", expected):
                print("Verified", BASE + VERSION, "and latest")
                return
        except URLError:
            if attempt == attempts - 1:
                raise
        if attempt + 1 < attempts:
            time.sleep(5)
    raise SystemExit("Registry has not confirmed both entries. Reconcile before publishing again.")


if __name__ == "__main__":
    main()
