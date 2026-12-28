"""Offline distribution and first-install checks. Never touch a real Vortex profile."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import build_nexus_kit as kit
import nexus_setup as setup


def fixture():
    # Keep the actual maintained-source contract and installer. Only the compiled
    # adapter and MCPB are synthetic in this source-only suite.
    agent = ROOT / setup.AGENT
    inventory = json.loads((agent / "maintained-sources.json").read_bytes())
    names = [*inventory["bundleModules"], *inventory["provenanceOnly"], "maintained-sources.json"]
    files = {setup.AGENT + "/" + key: (agent / key).read_bytes() for key in names}
    bundle = b"const workspace = " + json.dumps(setup.TEMPLATE).encode()
    notices = {key: key.encode() for key in kit.NOTICES}
    info = {"id": "vortex-agent", "version": "1.1.0"}
    meta = {"maintainedSource": setup.AGENT, "workspaceRoot": setup.TEMPLATE,
            "pluginSha256": setup.sha(bundle), "version": info["version"],
            "protocol": "vortex-agent/1", "installSupported": False, "packageSchemaVersion": 2,
            "sourceOffer": {"repository": kit.release.URL},
            "licenseFileSHA256": {name: setup.sha(data) for name, data in notices.items()},
            "sources": {name: setup.sha(files[setup.AGENT + "/" + name]) for name in names}}
    plugin = {**notices, "index.js": bundle, "info.json": json.dumps(info).encode(),
              "provenance.json": json.dumps(meta).encode()}
    return {**files, **{"adapter/" + key: value for key, value in plugin.items()}, setup.BUNDLE: b"mock"}


class WindowsKitTests(unittest.TestCase):
    def test_require_full_install_flag_before_reading_kit(self):
        with patch.object(sys, "argv", ["setup", "--inst", "--game-root", "fixture"]), \
                patch.object(setup, "read_files", side_effect=AssertionError("setup started")), \
                patch.object(sys, "stderr", io.StringIO()), self.assertRaises(SystemExit) as failure:
            setup.main()
        self.assertEqual(failure.exception.code, 2)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.workspace = self.base / "Local" / "My Mods 你好"
        self.workspace.parent.mkdir()
        self.game = self.base / "Game"
        self.game.mkdir()
        self.roots = [str(self.game)]
        self.files = fixture()
        # Keep the process environment intact, including empty values used by Git on Windows.
        with patch.object(os, "environ", {**os.environ, "NEXUS_WORKSPACE": str(self.workspace),
                                          "APPDATA": str(self.base)}):
            self.manager = setup.load_manager(ROOT / setup.AGENT)
        self.assertEqual(self.manager.PLUGINS, self.base / "Vortex/plugins")
        self.assertEqual(self.manager.ROOT, self.workspace)
        self.manager.PLUGINS.mkdir(parents=True)
        self.target = self.manager.PLUGINS / "vortex-agent"

    def test_extract_and_check_before_execution(self):
        archive = kit.pack(self.files)
        self.assertEqual(archive, kit.pack(dict(reversed(list(self.files.items())))))
        with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
            self.assertEqual(set(zipped.namelist()), {"Setup.py", "START HERE.txt",
                                                     *("Files/" + key for key in self.files)})
            zipped.extractall(self.base)
        with patch.object(setup, "CONTENT_SHA", setup.fingerprint(self.files)):
            root = self.base / "Files"
            self.assertEqual(setup.read_files(root), self.files)
            for name in ("extra.js", "adapter/index.js", setup.BUNDLE):
                path = root / name
                original = self.files.get(name)
                path.write_bytes(b"modified")
                with self.assertRaisesRegex(RuntimeError, "Kit files differ"):
                    setup.read_files(root)
                path.unlink()
                if original is not None:
                    with self.assertRaisesRegex(RuntimeError, "Kit files differ"):
                        setup.read_files(root)
                    path.write_bytes(original)

    def test_workspace_binding_is_unique_and_escaped(self):
        payload, digest = setup.bind(self.files, self.workspace)
        bundle = payload["adapter/index.js"]
        self.assertEqual(json.loads(bundle.partition(b" = ")[2]), str(self.workspace))
        self.assertEqual(digest, setup.sha(bundle))
        for value in (b"no marker", self.files["adapter/index.js"] * 2):
            with self.assertRaisesRegex(RuntimeError, "template mismatch"):
                setup.bind({**self.files, "adapter/index.js": value}, self.workspace)

    def test_first_install_and_repeat_refusal(self):
        protected = self.game / "vortex.deployment.json"
        protected.write_bytes(b"unchanged")
        with patch.object(self.manager, "stopped") as check, patch.object(setup, "initialize") as credential, \
                redirect_stdout(io.StringIO()):
            setup.install(self.manager, self.files, "node.exe", self.roots)
            self.assertGreaterEqual(check.call_count, 3)
            credential.assert_called_once_with("node.exe", self.workspace / setup.AGENT)
            with self.assertRaisesRegex(RuntimeError, "Existing"):
                setup.install(self.manager, self.files, "node.exe", self.roots)
            credential.assert_called_once()
        self.assertEqual(protected.read_bytes(), b"unchanged")
        report = json.loads((self.manager.STATE / "protected-state-comparison.json").read_bytes())
        self.assertTrue(report["unchanged"])
        self.assertEqual(report["before_count"], 1)
        provenance = json.loads((self.target / "provenance.json").read_bytes())
        self.manager.verify_sources(provenance)
        self.assertEqual(provenance["workspaceRoot"], str(self.workspace))
        self.assertEqual(provenance["pluginSha256"], setup.sha((self.target / "index.js").read_bytes()))
        config = json.loads((self.workspace / "client-example.json").read_bytes())["mcpServers"]["vortex"]
        self.assertEqual(config["env"], {"NEXUS_WORKSPACE": str(self.workspace)})
        self.assertEqual(config["args"], [str(self.workspace / setup.AGENT / "bridge.mjs")])

    def test_no_writes_before_process_and_location_checks(self):
        with patch.object(self.manager, "stopped", side_effect=RuntimeError("busy")), \
                patch.object(setup, "initialize") as credential:
            with self.assertRaisesRegex(RuntimeError, "busy"):
                setup.install(self.manager, self.files, "node.exe", self.roots)
            with self.assertRaisesRegex(RuntimeError, "separate"):
                setup.install(self.manager, self.files, "node.exe", [str(self.base)])
            self.target.mkdir()
            with self.assertRaisesRegex(RuntimeError, "Existing"):
                setup.install(self.manager, self.files, "node.exe", self.roots)
            self.assertFalse(self.workspace.exists())
            self.assertEqual(list(self.target.iterdir()), [])
            credential.assert_not_called()

    def test_initialization_failure_keeps_evidence_and_no_plugin(self):
        with patch.object(self.manager, "stopped"), redirect_stdout(io.StringIO()), \
                patch.object(setup, "initialize", side_effect=RuntimeError("credential failed")):
            with self.assertRaisesRegex(RuntimeError, "credential failed"):
                setup.install(self.manager, self.files, "node.exe", self.roots)
        self.assertTrue((self.manager.STATE / "before.snapshot.json").exists())
        self.assertFalse(self.target.exists())
        self.assertFalse((self.workspace / "client-example.json").exists())
