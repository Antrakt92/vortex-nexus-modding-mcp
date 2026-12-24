import json
from pathlib import Path
import subprocess
import sys
import uuid
import unittest
from unittest.mock import patch

import test_publish as base
p = base.p


class RepairTests(unittest.TestCase):
    setUp = base.RunnerTests.setUp
    tearDown = base.RunnerTests.tearDown
    read = base.RunnerTests.read
    execute = base.RunnerTests.execute

    def test_relative_ledger_is_refused_before_any_write_or_credential_access(self):
        import os
        original = Path.cwd()
        try:
            os.chdir(self.root)
            for operation in ('dry-run', 'publish', 'reconcile'):
                with self.subTest(operation=operation), self.assertRaisesRegex(p.Blocked, 'absolute'):
                    if operation == 'reconcile':
                        p.reconcile(self.m, state=Path('relative-ledger'),
                                    credential=lambda: self.fail('key accessed'))
                    else:
                        p.execute(self.m, state=Path('relative-ledger'), publish=operation == 'publish',
                                  credential=lambda: self.fail('key accessed'))
            self.assertFalse((self.root / 'relative-ledger').exists())
        finally:
            os.chdir(original)

    def test_creation_schema_rejects_invalid_before_key_or_action(self):
        for change in [{"version": "1_2"}, {"version": "1.2+build"}, {"version": "A" * 51},
                       {"display_name": "A" * 51}, {"display_name": "Invalid: name"},
                       {"display_name": "\u0085name\u0085"}, {"category": "update"}]:
            with self.subTest(field=next(iter(change))), self.assertRaises(p.Blocked):
                p.execute({**self.m, **change}, state=self.root,
                          credential=lambda: self.fail("key accessed"), invoke=lambda *a: self.fail("action invoked"))

    def test_account_is_bound_and_non_owner_blocks(self):
        self.m["expected_user_id"] = "42"
        def wrong(route, key):
            if route == "/v1/users/validate.json": return {"user_id": 42, "key": "must-not-escape"}
            if route.startswith("/v1/games/"):
                return {"mod_id": 12, "domain_name": "examplegame", "user": {"member_id": 99}}
            return self.read(route, key)
        with self.assertRaises(p.Blocked):
            p.validate_target(self.m, "mock-secret-never-log", wrong)

    def worker(self, mode):
        return [sys.executable, "-B", str(Path(__file__).with_name("lock-worker.py")),
                str(self.root / "manifest.json"), mode, str(self.root)]

    def start_worker(self):
        (self.root / "manifest.json").write_text(json.dumps(self.m), encoding="utf-8")
        child = subprocess.Popen(self.worker("execute"), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: child.kill() if child.poll() is None else None)
        self.assertEqual(child.stdout.readline().strip(), "READY")
        return child

    def test_real_process_reconciliation_cannot_unlock_running_action(self):
        child = self.start_worker()
        try:
            result = subprocess.run(self.worker("reconcile"), capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout.strip(), "BLOCKED")
            self.assertTrue(p.target_lock_path(self.m, self.root).exists())
        finally:
            child.communicate("finish\n", timeout=10)

    def test_real_process_crash_preserves_durable_uncertainty(self):
        child = self.start_worker()
        child.kill()
        child.communicate(timeout=10)
        self.assertTrue(p.target_lock_path(self.m, self.root).exists())
        with p.operation_lock(self.m, self.root):
            pass  # OS released the dead process's lock; durable uncertainty still blocks below.
        with patch.object(p, "verify_action", return_value=("modeled-node", b"synthetic action")), self.assertRaises(p.Blocked):
            p.execute({**self.m, "version": "2.0"}, publish=True, state=self.root,
                      credential=lambda: self.fail("key accessed"), invoke=lambda *a: self.fail("action invoked"))
        result = subprocess.run(self.worker("reconcile"), capture_output=True, text=True, timeout=10)
        self.assertEqual(result.stdout.strip(), "BLOCKED")

    def test_real_process_publish_competitor_blocks_and_finished_action_reconciles(self):
        child = self.start_worker()
        try:
            competitor = subprocess.run(self.worker("execute"), capture_output=True, text=True, timeout=10)
            self.assertEqual(competitor.stdout.strip(), "BLOCKED")
        finally:
            child.communicate("finish\n", timeout=10)
        result = subprocess.run(self.worker("reconcile"), capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), "RECONCILED")
        self.assertFalse(p.target_lock_path(self.m, self.root).exists())
        self.assertTrue((self.root / "operation-locks").is_dir())

    def test_receipt_owner_comparison_preserves_changed_lock_and_receipt(self):
        self.execute({"ok": False, "version_id": "987"})
        path = p.receipt_path(self.m, self.root)
        lock = p.target_lock_path(self.m, self.root)
        original = p.load_receipt(path, self.m)
        changed = {**original, "attempt_id": uuid.uuid4().hex}
        p.write_receipt(lock, changed)
        with self.assertRaises(p.Blocked): p.unlink_owned(lock, original, self.m)
        with self.assertRaises(p.Blocked): p.update_owned(lock, original, self.m)
        with self.assertRaises(p.Blocked): p.reconcile(self.m, "mock-secret-never-log", state=self.root, read=self.read)
        self.assertEqual(p.load_receipt(lock, self.m), changed)
        self.assertEqual(p.load_receipt(path, self.m), original)

    def test_receipt_fsync_failure_preserves_absent_or_existing_final_record(self):
        target = self.root / "receipts" / "entry.json"
        with patch.object(p.os, "fsync", side_effect=OSError("synthetic flush failure")):
            with self.assertRaisesRegex(OSError, "synthetic flush failure"):
                p.write_receipt(target, {"outcome": "attempt"}, exclusive=True)
        self.assertEqual(list(target.parent.iterdir()), [])
        p.write_receipt(target, {"outcome": "attempt"}, exclusive=True)
        with patch.object(p.os, "fsync", side_effect=OSError("synthetic flush failure")):
            with self.assertRaisesRegex(OSError, "synthetic flush failure"):
                p.write_receipt(target, {"outcome": "done"})
        self.assertEqual(list(target.parent.iterdir()), [target])
        self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"outcome": "attempt"})

    def test_exclusive_receipt_publication_preserves_existing_record(self):
        target = self.root / "locks" / "entry.json"
        p.write_receipt(target, {"owner": "first"}, exclusive=True)
        with self.assertRaises(FileExistsError):
            p.write_receipt(target, {"owner": "second"}, exclusive=True)
        self.assertEqual(list(target.parent.iterdir()), [target])
        self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"owner": "first"})

    def test_pre_invoke_write_failure_clears_owned_lock_if_receipt_absent(self):
        path = p.receipt_path(self.m, self.root)
        lock = p.target_lock_path(self.m, self.root)
        write = p.write_receipt

        def fail_before_receipt(target, data, exclusive=False):
            if target == path:
                self.assertTrue(lock.is_file())
                raise PermissionError('synthetic write failure')
            write(target, data, exclusive)

        with (patch.object(p, 'write_receipt', side_effect=fail_before_receipt),
              patch.object(p, 'verify_action', return_value=('modeled-node', b'synthetic action')),
              self.assertRaisesRegex(PermissionError, 'synthetic write failure')):
            p.execute(self.m, publish=True, state=self.root, credential=lambda: 'mock-secret-never-log',
                      invoke=lambda *args: self.fail('action invoked'), read=self.read)
        self.assertFalse(path.exists())
        self.assertFalse(lock.exists())
        self.assertEqual(self.execute({'ok': True, 'version_id': '987'})['outcome'], 'done')

    def test_pre_invoke_write_failure_preserves_lock_if_receipt_present(self):
        path = p.receipt_path(self.m, self.root)
        lock = p.target_lock_path(self.m, self.root)
        write = p.write_receipt

        def fail_after_receipt(target, data, exclusive=False):
            if target == path:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('{"schema":', encoding='utf-8')
                raise PermissionError('synthetic partial receipt')
            write(target, data, exclusive)

        with (patch.object(p, 'write_receipt', side_effect=fail_after_receipt),
              patch.object(p, 'verify_action', return_value=('modeled-node', b'synthetic action')),
              self.assertRaisesRegex(PermissionError, 'synthetic partial receipt')):
            p.execute(self.m, publish=True, state=self.root, credential=lambda: 'mock-secret-never-log',
                      invoke=lambda *args: self.fail('action invoked'), read=self.read)
        self.assertEqual(path.read_text(encoding='utf-8'), '{"schema":')
        self.assertTrue(p.load_receipt(lock, self.m)['action_running'])
        with self.assertRaisesRegex(p.Blocked, 'already exists'):
            p.execute(self.m, publish=True, state=self.root, credential=lambda: self.fail('key accessed'))

    def test_receipt_schema_identity_flags_and_legacy_fail_closed(self):
        self.execute({"ok": False, "version_id": "987"})
        path = p.receipt_path(self.m, self.root)
        original = p.load_receipt(path, self.m)
        for change in [{"schema": 1}, {"schema": True}, {"expected_user_id": "99"}, {"mod_page_id": "13"},
                       {"attempt_id": "invalid"}, {"archive_bytes": True}, {"account_verified": False},
                       {"action_running": "false"}, {"metadata_verified": True}, {"uploaded": False},
                       {"artifact_verified": True}, {"unexpected": "field"}, {"time_utc": "bad"}]:
            with self.subTest(field=next(iter(change))):
                p.write_receipt(path, {**original, **change})
                with self.assertRaises(p.Blocked): p.load_receipt(path, self.m)
        p.write_receipt(path, original)
        p.target_lock_path(self.m, self.root).unlink()  # Synthetic corruption only.
        with self.assertRaises(p.Blocked): p.reconcile(self.m, "mock-secret-never-log", state=self.root, read=self.read)

    def test_reconcile_invalid_manifest_legacy_and_running_marker_never_read_key(self):
        with self.assertRaises(p.Blocked):
            p.reconcile({**self.m, "version": "bad+version"}, state=self.root,
                        credential=lambda: self.fail("key accessed"))
        self.execute({"ok": False, "version_id": "987"})
        path = p.receipt_path(self.m, self.root)
        original = p.load_receipt(path, self.m)
        for change in ({"schema": 1}, {"action_running": True}):
            p.write_receipt(path, {**original, **change})
            with self.assertRaises(p.Blocked):
                p.reconcile(self.m, state=self.root, credential=lambda: self.fail("key accessed"))
        path.write_text('{"schema":', encoding="utf-8")
        with self.assertRaises(p.Blocked):
            p.reconcile(self.m, state=self.root, credential=lambda: self.fail("key accessed"))
        path.write_text('{"schema":2,"schema":2}', encoding="utf-8")
        with self.assertRaises(p.Blocked): p.load_receipt(path, self.m)

    def test_cancellation_preserves_unknown_owner_and_releases_only_os_lock(self):
        with patch.object(p, "verify_action", return_value=("modeled-node", b"synthetic action")):
            def cancel(*args): raise KeyboardInterrupt()
            result = p.execute(self.m, publish=True, state=self.root, credential=lambda: "mock-secret-never-log",
                               invoke=cancel, read=self.read)
        self.assertEqual(result["outcome"], "unknown")
        self.assertIsNone(result["uploaded"])
        self.assertTrue(result["action_running"])
        self.assertEqual(p.load_receipt(p.target_lock_path(self.m, self.root), self.m)["attempt_id"], result["attempt_id"])
        with p.operation_lock(self.m, self.root):
            with self.assertRaises(p.Blocked):
                with p.operation_lock(self.m, self.root): self.fail("nested operation acquired")

    def test_interrupted_invoke_cannot_reconcile_while_uploader_may_still_run(self):
        child = subprocess.Popen([sys.executable, '-c', 'import sys; sys.stdin.read()'],
                                 stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)
        try:
            def interrupted(*args):
                self.assertIsNone(child.poll())
                raise KeyboardInterrupt()
            with patch.object(p, 'verify_action', return_value=('modeled-node', b'synthetic action')):
                result = p.execute(self.m, publish=True, state=self.root,
                                   credential=lambda: 'mock-secret-never-log',
                                   invoke=interrupted, read=self.read)
            self.assertIsNone(child.poll())
            with self.assertRaisesRegex(p.Blocked, 'uploader termination'):
                p.reconcile(self.m, state=self.root, version_id='987', read=self.read,
                            credential=lambda: self.fail('key accessed while uploader may run'))
            self.assertTrue(result['action_running'])
            self.assertTrue(p.target_lock_path(self.m, self.root).exists())
        finally:
            child.communicate(timeout=5)

    def test_account_wrong_identity_missing_owner_types_and_target_fail_closed(self):
        for account, owner, mod_id, domain in [(99, 42, 12, "examplegame"), (42, None, 12, "examplegame"),
                                               (True, 42, 12, "examplegame"), ("42", 42, 12, "examplegame"),
                                               (42, "42", 12, "examplegame"), (42, 42, 13, "examplegame"),
                                               (42, 42, 12, "othergame")]:
            def read(route, key):
                if route == "/v1/users/validate.json": return {"user_id": account}
                return {"mod_id": mod_id, "domain_name": domain, "user": {"member_id": owner}}
            with self.subTest(account_type=type(account).__name__, owner_type=type(owner).__name__), self.assertRaises(p.Blocked):
                p.validate_account(self.m, "mock-secret-never-log", read)

    def test_basename_fallback_and_schema_boundaries(self):
        for field, value in [("version", "A" * 50), ("display_name", "A" * 50), ("display_name", "Named _'().- version")]:
            self.assertEqual(p.preflight({**self.m, field: value})[field], value)
        invalid = self.root / "invalid+name.zip"
        invalid.write_bytes(self.archive.read_bytes())
        with self.assertRaises(p.Blocked): p.preflight({**self.m, "archive": str(invalid)})
        p.preflight({**self.m, "archive": str(invalid), "display_name": "Valid name"})

    def test_legacy_account_response_is_projected_without_key_or_personal_info(self):
        import io
        from contextlib import closing
        from types import SimpleNamespace
        account = {"user_id": 42, "key": "never-escape", "name": "private", "email": "private"}
        response = io.BytesIO(json.dumps(account).encode())
        response.status = 200
        response.headers = {"Content-Length": str(len(response.getvalue()))}
        response.geturl = lambda: "https://api.nexusmods.com/v1/users/validate.json"
        with patch("urllib.request.build_opener", return_value=SimpleNamespace(open=lambda *a, **kw: closing(response))):
            self.assertEqual(p.api_read("/v1/users/validate.json", "synthetic"), {"user_id": 42})

    def test_atomic_replace_failure_preserves_original_receipt(self):
        self.execute({"ok": False, "version_id": "987"})
        path = p.receipt_path(self.m, self.root)
        original = path.read_bytes()
        with patch.object(p.os, "replace", side_effect=OSError("modeled failure")), self.assertRaises(OSError):
            p.write_receipt(path, {"different": "data"})
        self.assertEqual(path.read_bytes(), original)

    def test_real_bundle_geometry_and_completion_errors_stop_before_finalise(self):
        for case in ("bad-geometry", "completion-error"):
            with self.subTest(case=case):
                result, report = base.RunnerTests.mocked_bundle(self, self.m, case)
                self.assertEqual(result.returncode, 1)  # 73 signals unintended storage/finalise in mock.
                self.assertFalse(report["ok"])
                self.assertIsNone(report["version_id"])

    def test_readback_interruption_preserves_discovered_version_before_reconciliation(self):
        def interrupted(route, key):
            if route.startswith("/mod-file-versions/"): raise KeyboardInterrupt()
            return self.read(route, key)
        with patch.object(p, "verify_action", return_value=("modeled-node", b"synthetic action")):
            result = p.execute(self.m, publish=True, state=self.root, credential=lambda: "mock-secret-never-log",
                               invoke=lambda *a: {"ok": True, "version_id": "987"}, read=interrupted)
        self.assertEqual(result["outcome"], "unknown")
        self.assertEqual(p.load_receipt(p.receipt_path(self.m, self.root), self.m)["version_id"], "987")
        self.assertTrue(p.target_lock_path(self.m, self.root).exists())
        reconciled = p.reconcile(self.m, "mock-secret-never-log", state=self.root, read=self.read)
        self.assertEqual(reconciled["outcome"], "done")


if __name__ == "__main__": unittest.main()
