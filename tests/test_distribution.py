"""Offline distribution checks using a synthetic release of the reviewed client files."""
from contextlib import chdir
import hashlib
from html import unescape
import io
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import build_mcpb as package
import build_site
import recovery
import registry_check
import verify_mcpb


class DistributionTests(unittest.TestCase):
    def test_inventory_tools_support_direct_isolated_and_module_invocation(self):
        for script in ("build_mcpb", "update_manifest", "recovery"):
            path = f"scripts/{script}.py"
            in_process = "import runpy,sys; old=sys.path[:]; runpy.run_path(sys.argv[1]); assert sys.path==old"
            for args in ([path], ["-I", path], ["-m", f"scripts.{script}"], ["-c", in_process, path]):
                with self.subTest(args=args):
                    result = subprocess.run([sys.executable, "-B", *args, "--help"], cwd=ROOT, capture_output=True)
                    self.assertEqual(result.returncode, 0, result.stderr)

    def test_release_zip_preserves_order_metadata_and_payloads(self):
        entries = [("z.txt", b"sample" * 100), ("a/empty", b"")]
        for deflate, method in ((False, zipfile.ZIP_STORED), (True, zipfile.ZIP_DEFLATED)):
            with self.subTest(deflate=deflate):
                data = package.release_zip(iter(entries), deflate=deflate)
                self.assertEqual(data, package.release_zip(entries, deflate=deflate))
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    self.assertEqual([(i.filename, archive.read(i)) for i in archive.infolist()], entries)
                    for entry in archive.infolist():
                        self.assertEqual(entry.compress_type, method)
                        self.assertEqual(entry.date_time, (1980, 1, 1, 0, 0, 0))
                        self.assertEqual((entry.create_system, entry.external_attr), (3, 0o100644 << 16))

    def setUp(self):
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as z:
            for path in [*package.NOTICES, *(package.AGENT + f for f in package.RUNTIME)]:
                z.writestr(package.BASE + "/" + path, (ROOT / path).read_bytes())
            z.writestr(package.BASE + "/local-state/unreviewed.txt", b"do not export")
        self.data = archive.getvalue()
        self.pin = hashlib.sha256(self.data).hexdigest()
        self.checksum = f"{self.pin}  {package.SOURCE}\n".encode()

    def test_source_from_reviewed_inventory(self):
        source = package.source_archive()
        with zipfile.ZipFile(io.BytesIO(source)) as archive:
            rows = json.loads((ROOT / "recovery-manifest.json").read_bytes())["files"]
            self.assertEqual(sorted(archive.namelist()), sorted(package.BASE + "/" + name
                             for name in ["recovery-manifest.json", *(row["path"] for row in rows)]))
        altered = source + b"!"
        with self.assertRaises(ValueError):
            package.build(altered, f"{package.sha(altered)}  {package.SOURCE}\n".encode())

    def test_source_archive_and_recovery_reject_the_same_bad_inventories(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(package, "ROOT", Path(tmp)):
            root = Path(tmp)
            data = b"fixture"
            (root / "VERSION").write_bytes(data)
            row = {"path": "VERSION", "sha256_lf": hashlib.sha256(data).hexdigest()}
            valid = {"schema": 1, "digest": "SHA-256 after CRLF-to-LF normalization", "files": [row]}
            cases = {
                "schema": json.dumps({**valid, "schema": 2}),
                "empty": json.dumps({**valid, "files": []}),
                "extra field": json.dumps({**valid, "files": [{**row, "extra": 0}]}),
                "duplicate key": json.dumps(valid).replace('"path":', '"path": null, "path":'),
                "duplicate file": json.dumps({**valid, "files": [row, row]}),
                "drift": json.dumps({**valid, "files": [{**row, "sha256_lf": "0" * 64}]}),
            }
            for label, document in cases.items():
                with self.subTest(case=label):
                    (root / "recovery-manifest.json").write_bytes(document.encode())
                    with self.assertRaises(ValueError):
                        recovery.verify(root)
                    with self.assertRaises(ValueError):
                        package.source_archive()

    def test_recovery_and_packaging_require_exact_regular_source_names(self):
        root = Path("tree")
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp), patch.object(package, "ROOT", root):
            folder = root / "scripts"
            folder.mkdir(parents=True)
            (folder / "script.py").write_bytes(b"fixture\r\n")
            row = {"path": "scripts/script.py", "sha256_lf": hashlib.sha256(b"fixture\n").hexdigest()}
            manifest = {"schema": 1, "digest": "SHA-256 after CRLF-to-LF normalization", "files": [row]}
            target = root / "recovery-manifest.json"
            target.write_bytes(json.dumps(manifest).encode())
            self.assertEqual(recovery.verify(root)["verified_files"], 1)
            with zipfile.ZipFile(io.BytesIO(package.source_archive())) as archive:
                self.assertEqual(archive.read(f"{package.BASE}/scripts/script.py"), b"fixture\r\n")
            for name in ("scripts/script.PY", "Scripts/script.py", "scripts/missing.py", "scripts"):
                row["path"] = name
                target.write_bytes(json.dumps(manifest).encode())
                for check in (lambda: recovery.verify(root), package.source_archive):
                    with self.subTest(path=name, check=check.__name__), self.assertRaises(ValueError):
                        check()

    def test_source_archive_preserves_raw_bytes_except_historical_text(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(package, "ROOT", Path(tmp)):
            root = Path(tmp)
            historical = "recovery/initial-import-manifest.json"
            originals = {historical: b"{}\r\n", "VERSION": b"sample\r\n"}
            rows = []
            for name, data in originals.items():
                path = root / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(data)
                rows.append({"path": name, "sha256_lf": hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()})
            manifest = {"schema": 1, "digest": "SHA-256 after CRLF-to-LF normalization", "files": rows}
            raw = (json.dumps(manifest, indent=2) + "\n").replace("\n", "\r\n").encode()
            (root / "recovery-manifest.json").write_bytes(raw)
            self.assertEqual(recovery.verify(root)["verified_files"], 2)
            expected = {**originals, historical: b"{}\n", "recovery-manifest.json": raw}
            with zipfile.ZipFile(io.BytesIO(package.source_archive())) as archive:
                self.assertEqual([(i.filename, archive.read(i)) for i in archive.infolist()],
                                 [(f"{package.BASE}/{name}", data) for name, data in sorted(expected.items())])

            # A literal CR before CRLF is valid JSON whitespace. A second
            # normalization during recovery must not change its reviewed pin.
            (root / historical).write_bytes(b"{}\r\r\n")
            rows[0]["sha256_lf"] = hashlib.sha256(b"{}\r\n").hexdigest()
            (root / "recovery-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with zipfile.ZipFile(io.BytesIO(package.source_archive())) as archive:
                archive.extractall(root / "extracted")
            self.assertEqual(recovery.verify(root / "extracted" / package.BASE)["verified_files"], 2)

    def test_requires_both_pins(self):
        with patch.object(package, "source_archive", return_value=self.data):
            for source, checksum in [(self.data + b"!", self.checksum), (self.data, b"wrong")]:
                with self.assertRaises(ValueError):
                    package.build(source, checksum)

    def test_client_inventory_and_runtime_contract(self):
        with patch.object(package, "source_archive", return_value=self.data):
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
        with tempfile.TemporaryDirectory() as tmp, patch.object(package, "source_archive", return_value=self.data):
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

    def test_catalog_escapes_text_and_rejects_bad_rows(self):
        tool = json.loads(build_site.CATALOG.read_bytes())["tools"][0]
        template = (ROOT / "site/tools/index.html").read_text(encoding="utf-8")
        row = dict(tool, purpose="Test <markup>", topic='A "quoted" task')
        html = build_site.render(template, [row], "1.0")
        self.assertIn("Test &lt;markup&gt;", html)
        self.assertIn('data-topic="A &quot;quoted&quot; task"', html)
        for rows in ([], [tool, tool], [dict(tool, name="bad name")], [dict(tool, guide="../bad")]):
            with self.assertRaises(ValueError):
                build_site.render(template, rows, "1.0")

    def test_public_guides_and_local_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp) / "rendered"
            build_site.build(site)
            with self.assertRaises(FileExistsError):
                build_site.build(site)
            self.check_guides(site)

    def check_guides(self, site):
        paths = {"", "quickstart/", "tools/", "compare/", "guides/", "guides/mod-conflicts/",
                 "guides/collection-downloads/", "guides/operation-timeout/", "guides/deployment-pending/",
                 "guides/tracked-zip/", "guides/mod-updates/"}
        pages = {path + "index.html" for path in paths}
        self.assertEqual({p.relative_to(site).as_posix() for p in site.rglob("*") if p.is_file()},
                         pages | {"icon.svg", "llms.txt", "sitemap.xml", "style.css", "site.js",
                                  "tools/search.js", "preview.png", "landscape.png", "planes.png",
                                  "valley.js", "flight.js"})
        sitemap = ElementTree.parse(site / "sitemap.xml")
        urls = [e.text for e in sitemap.findall(".//{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
        self.assertCountEqual(urls, [package.HOME + path for path in paths])
        for path in paths - {""}:
            self.assertIn(package.HOME + path + ")", (site / "llms.txt").read_text(encoding="utf-8"))
        self.check_png(site / "landscape.png", 820, 340)
        self.check_png(site / "preview.png", 1200, 630)
        strips = self.check_png(site / "planes.png", 570, 7 * 340, alpha=True)
        # Each unfiltered scanline starts with a filter byte, followed by RGBA.
        stride = 1 + 4 * 570
        for i in range(7):
            rows = strips[i * 340 * stride:(i + 1) * 340 * stride]
            self.assertTrue(any(255 in rows[y * stride + 4:(y + 1) * stride:4] for y in range(340)))
        catalog = (site / "tools/index.html").read_text(encoding="utf-8")
        tools = json.loads(build_site.CATALOG.read_bytes())["tools"]
        self.assertEqual(catalog.count("<details "), len(tools))
        self.assertEqual(re.findall(r'class="tool-dot (\w+)"', catalog),
                         ["lime" if tool["annotations"]["readOnlyHint"] else "amber" for tool in tools])
        self.assertLess(catalog.index('id="query"'), catalog.index('data-scene="tools"'))
        for tool in tools:
            mode = "read" if tool["annotations"]["readOnlyHint"] else "effect"
            self.assertIn(f'id="{tool["name"]}" data-mode="{mode}"', catalog)
            self.assertTrue((ROOT / tool["guide"]).is_file())
        titles, descriptions, linked = set(), set(), set()
        reads = {tool["name"] for tool in tools if tool["annotations"]["readOnlyHint"]}
        for filename in sorted(pages):
            page = site / filename
            html = page.read_text(encoding="utf-8")
            self.assertNotIn("%%", html)
            scenes = re.findall(r'<svg class="signal" data-scene="(.*?)"', html)
            if filename in {"index.html", "guides/index.html"}:
                guides = [p.split("/")[1] for p in paths if p.count("/") == 2]
                self.assertCountEqual(re.findall(r'data-guide="(.*?)"', html), guides)
                self.assertCountEqual(scenes, guides + (["collection-downloads", "review"]
                                                        if filename == "index.html" else []))
            else:
                self.assertEqual(scenes, [page.parent.name])
            if filename != "tools/index.html":
                self.assertEqual(html.count('role="img" aria-label="Example.'), len(scenes))
                self.assertEqual(html.count('>DEMO</text>'), len(scenes))
            if filename != "index.html":
                self.assertIn('aria-label="Pause illustration"', html)
            self.assertEqual(len(re.findall(r"<h1\b", html)), 1, filename)
            self.assertIn('<html lang="en">', html)
            self.assertNotIn("noindex", html.lower())
            canonical = package.HOME + filename.removesuffix("index.html")
            self.assertEqual(re.findall(r'<link rel="canonical" href="(.*?)">', html), [canonical])
            self.assertIn(f'<meta property="og:url" content="{canonical}">', html)
            self.assertIn(f'<meta property="og:image" content="{package.HOME}preview.png">', html)
            title, = re.findall(r"<title>(.*?)</title>", html)
            description, = re.findall(r'<meta name="description" content="(.+?)">', html)
            self.assertTrue(title and description)
            titles.add(title)
            descriptions.add(description)
            self.assertIn(f'<meta property="og:title" content="{title}">', html)
            self.assertIn(f'<meta name="twitter:description" content="{description}">', html)
            raw, = re.findall(r'<script type="application/ld\+json">(.+?)</script>', html)
            graph = json.loads(raw)["@graph"]
            self.assertEqual(graph[1]["url"], canonical)
            self.assertEqual(graph[1]["name"], unescape(title))
            self.assertEqual(graph[1]["description"], unescape(description))
            self.assertEqual(html.count('src="valley.js"'), int(filename == "index.html"))
            self.assertEqual(html.count('src="flight.js"'), int(filename == "index.html"))
            if filename == "index.html":
                self.assertLess(html.index('src="flight.js"'), html.index('src="valley.js"'))
                self.assertIn('<div class="flight" hidden>', html)
                self.assertIn('<img src="landscape.png"', html)
                self.assertIn('<canvas width="820" height="340" hidden>', html)
                self.assertIn('role="group" aria-label="Landscape" hidden', html)
                self.assertEqual(graph[1]["mainEntity"]["codeRepository"], package.URL)
                self.assertEqual(graph[1]["mainEntity"]["version"], package.VERSION)
                self.assertIn(f"Explore {len(tools)} tools", html)
            else:
                trail = graph[2]["itemListElement"]
                expected = [package.HOME]
                if filename.count("/") == 2:
                    expected.append(package.HOME + "guides/")
                self.assertEqual([row["item"] for row in trail], expected + [canonical])
                self.assertEqual([row["position"] for row in trail], list(range(1, len(trail) + 1)))
            if filename in {"index.html", "quickstart/index.html"}:
                self.assertIn('{"diagnostics": true}', html)
            ids = re.findall(r'\bid="([^"]+)"', html)
            self.assertEqual(len(ids), len(set(ids)), filename)
            for ref in re.findall(r'aria-(?:controls|labelledby)="([^"]+)"', html):
                self.assertIn(ref, ids)
            for name in re.findall(r'href="[^"]*tools/#([a-z0-9_]+)"', html):
                self.assertIn(name, reads, filename)
            if filename.count("/") == 2:
                prompt, = re.findall(r"<blockquote>(.+?)</blockquote>", html)
                mentioned = set(re.findall(r"\b[a-z]+_[a-z_]+\b", prompt))
                self.assertTrue(mentioned)
                self.assertTrue(mentioned <= reads, mentioned - reads)
            for link in re.findall(r'(?:href|src)="([^"]+)"', html):
                if link.startswith("https://"):
                    continue
                path, _, fragment = link.partition("#")
                target = (page.parent / path).resolve() if path else page
                self.assertTrue(target.is_relative_to(site.resolve()))
                if target.is_dir():
                    target /= "index.html"
                self.assertTrue(target.is_file(), link)
                if target != page.resolve():
                    linked.add(target.relative_to(site.resolve()).as_posix())
                if fragment:
                    self.assertIn(f'id="{fragment}"', target.read_text(encoding="utf-8"))
        self.assertTrue(pages <= linked, pages - linked)
        self.assertEqual(len(titles), len(pages))
        self.assertEqual(len(descriptions), len(pages))
        self.assertIn(package.DOWNLOAD + package.BUNDLE,
                      (site / "quickstart/index.html").read_text(encoding="utf-8"))

    def check_png(self, path, width, height, *, alpha=False):
        data = path.read_bytes()
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertLess(len(data), 160_000)
        self.assertEqual(struct.unpack_from(">IIBB", data, 16), (width, height, 8, 6 if alpha else 2))
        cursor, blocks = 8, []
        while cursor < len(data):
            size, tag = struct.unpack_from(">I4s", data, cursor)
            end = cursor + 8 + size
            self.assertEqual(zlib.crc32(data[cursor + 4:end]), struct.unpack_from(">I", data, end)[0])
            if tag == b"IDAT":
                blocks.append(data[cursor + 8:end])
            cursor = end + 4
        self.assertEqual(tag, b"IEND")
        strips = zlib.decompress(b"".join(blocks))
        self.assertEqual(len(strips), height * (1 + width * (4 if alpha else 3)))
        return strips


if __name__ == "__main__":
    unittest.main()
