"""Offline distribution checks using a synthetic release of the reviewed client files."""
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import build_mcpb as package
import registry_check
import verify_mcpb


class DistributionTests(unittest.TestCase):
    def setUp(self):
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as z:
            for path in [*package.NOTICES, *(package.AGENT + f for f in package.RUNTIME)]:
                z.writestr(package.BASE + "/" + path, (ROOT / path).read_bytes())
            z.writestr(package.BASE + "/local-state/unreviewed.txt", b"do not export")
        self.data = archive.getvalue()
        self.pin = hashlib.sha256(self.data).hexdigest()
        self.checksum = f"{self.pin}  {package.SOURCE}\n".encode()

    def test_requires_both_pins(self):
        with patch.object(package, "SOURCE_SHA", self.pin):
            for source, checksum in [(self.data + b"!", self.checksum), (self.data, b"wrong")]:
                with self.assertRaises(ValueError):
                    package.build(source, checksum)

    def test_client_inventory_and_runtime_contract(self):
        with patch.object(package, "SOURCE_SHA", self.pin):
            assets = package.build(self.data, self.checksum)
            self.assertEqual(assets, package.build(self.data, self.checksum))
        bundle = assets[package.BUNDLE]
        with zipfile.ZipFile(io.BytesIO(bundle)) as z:
            names = set(z.namelist())
            self.assertEqual(len(names), len(z.namelist()))
            self.assertEqual(names, {*(package.AGENT + p for p in package.RUNTIME),
                                     *package.NOTICES, "README.md", "manifest.json"})
            manifest = json.loads(z.read("manifest.json"))
            server = manifest["server"]
            self.assertIn(server["entry_point"], names)
            self.assertEqual(server["mcp_config"]["args"], ["${__dirname}/" + server["entry_point"]])
            self.assertEqual(server["mcp_config"]["env"], {"NEXUS_WORKSPACE": "${user_config.workspace}"})
            self.assertTrue(manifest["user_config"]["workspace"]["required"])
            self.assertEqual(manifest["compatibility"]["platforms"], ["win32"])
            for name in package.RUNTIME:
                content = z.read(package.AGENT + name)
                self.assertEqual(content, (ROOT / package.AGENT / name).read_bytes())
                for dep in re.findall(r"""['"]\./([\w.-]+\.(?:mjs|cjs|js|json))['"]""", content.decode()):
                    self.assertIn(package.AGENT + dep, names)
        self.assertEqual(json.loads(assets["server.json"]),
                         package.descriptor(hashlib.sha256(bundle).hexdigest()))
        self.assertEqual(len(assets["SHA256SUMS"].splitlines()), 4)

    def test_checks_every_downloaded_file(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(package, "SOURCE_SHA", self.pin):
            output = Path(tmp)
            assets = package.build(self.data, self.checksum)
            files = {**assets, package.SOURCE: self.data, package.SOURCE + ".sha256": self.checksum}
            for name, data in files.items():
                (output / name).write_bytes(data)
            # The pinned descriptor shipped with the repository is independent of test input.
            with patch.object(verify_mcpb, "__file__", str(output / "scripts" / "verify_mcpb.py")):
                self.assertEqual(verify_mcpb.verify(output), assets[package.BUNDLE])
                for name, data in files.items():
                    with self.subTest(name=name):
                        (output / name).write_bytes(data + b"!")
                        with self.assertRaises(ValueError):
                            verify_mcpb.verify(output)
                        (output / name).write_bytes(data)

    def test_public_descriptor_and_readback(self):
        approved = json.loads((ROOT / "server.json").read_bytes())
        digest = approved["packages"][0]["fileSha256"]
        self.assertRegex(digest, r"^[0-9a-f]{64}$")
        self.assertEqual(approved, package.descriptor(digest))
        status = {"io.modelcontextprotocol.registry/official": {"status": "active"}}
        result = {"server": approved, "_meta": status}
        self.assertTrue(registry_check.matching(result, approved))
        self.assertFalse(registry_check.matching({"server": approved}, approved))
        for drift in ({"version": "0.0.0"}, {"packages": []}, {"name": "other"},
                      package.descriptor("0" * 64), {"remotes": [{"type": "http"}]}):
            self.assertFalse(registry_check.matching(
                {"server": {**approved, **drift}, "_meta": status}, approved))

    def test_public_guides_and_local_links(self):
        site = ROOT / "site"
        self.assertEqual({p.relative_to(site).as_posix() for p in site.rglob("*") if p.is_file()},
                         {"icon.svg", "index.html", "llms.txt", "sitemap.xml", "style.css",
                          "quickstart/index.html"})
        for page in [site / "index.html", site / "quickstart/index.html"]:
            html = page.read_text(encoding="utf-8")
            self.assertIn(package.HOME, html)
            self.assertIn('{"diagnostics": true}', html)
            for link in re.findall(r'(?:href|src)="([^"]+)"', html):
                if link.startswith("https://"):
                    continue
                path, _, fragment = link.partition("#")
                target = (page.parent / path).resolve() if path else page
                self.assertTrue(target.is_relative_to(site.resolve()))
                if target.is_dir():
                    target /= "index.html"
                self.assertTrue(target.is_file(), link)
                if fragment:
                    self.assertIn(f'id="{fragment}"', target.read_text(encoding="utf-8"))
        self.assertIn(package.DOWNLOAD + package.BUNDLE,
                      (site / "quickstart/index.html").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
