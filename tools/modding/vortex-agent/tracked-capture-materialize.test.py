from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('materialize', Path(__file__).with_name('tracked-capture-materialize.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Materialization(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.kit = root / 'kit'
        self.kit.mkdir()
        plugins = root / 'plugins'
        plugins.mkdir()
        self.target = plugins / 'tracked-capture-model'
        payload = b'fixture capture code'
        (self.kit / 'index.prepared.js').write_bytes(payload)
        host_sha = '1' * 64
        ready = json.dumps({'host': {'sha256': host_sha}, 'filesToCopy': [
            {'source':'index.prepared.js', 'destination':'index.js', 'sha256':module.sha(payload)}]}).encode()
        close_binding = {'mode':'verified-manual-normal-close', 'priorMainPid':1234,
                         'priorMainCreationTime':'134000000000000000'}
        review = json.dumps({'readySHA256':module.sha(ready), 'issuedAtUTC':'2026-12-04T10:00:00Z',
                             'expiresAtUTC':'2026-12-04T11:00:00Z', 'close':close_binding}).encode()
        self.close_info = {'schema':'tracked-capture-close-result/1', 'rootReviewSHA256':module.sha(review),
                           'hostSHA256': host_sha, **close_binding, 'observedAtUTC':'2026-12-04T10:50:00Z',
                           'allVortexProcessesExited':True, 'forceUsed':False}
        close = json.dumps(self.close_info).encode()
        self.now = datetime(2026, 12, 4, 10, 59, tzinfo=timezone.utc)
        for name, value in [('ROOT-CAPTURE-REVIEW.json', review), ('READY.prepared.json', ready), ('CLOSE-RESULT.json', close)]:
            (self.kit / name).write_bytes(value)
        self.review_sha = module.sha(review)
        self.close_sha = module.sha(close)
        verified = {'status':'reviewed-for-read-capture', 'activationGranted':False, 'target':str(self.target), 'copyRows':1}
        self.stopped = lambda: None
        self.addCleanup(patch.stopall)
        patch.object(module, 'utc_now', lambda: self.now, create=True).start()
        patch.object(module, 'os', SimpleNamespace(name='nt', path=module.os.path, fsync=module.os.fsync,
                                                   fstat=module.os.fstat)).start()
        patch.object(module.shutil, 'which', return_value='fixture-node').start()
        patch.object(module.runpy, 'run_path',
                     return_value={'stopped':lambda: self.stopped(), 'no_reparse':lambda path: path.lstat()}).start()
        patch.object(module.subprocess, 'CREATE_NO_WINDOW', 0, create=True).start()
        self.verify = patch.object(module.subprocess, 'run',
                                   return_value=SimpleNamespace(stdout=json.dumps(verified))).start()

    def apply(self):
        return module.materialize(self.kit, self.review_sha, self.close_sha)

    def replace_close(self, data):
        (self.kit / 'CLOSE-RESULT.json').write_bytes(data)
        self.close_sha = module.sha(data)

    def stage_if_allocated(self):
        intent = self.kit / 'MATERIALIZE-INTENT.json'
        return Path(json.loads(intent.read_bytes())['stage']) if intent.exists() else None

    def test_exact_files_are_published_after_staging_once(self):
        result = self.apply()
        self.assertEqual((self.target / 'index.js').read_bytes(), b'fixture capture code')
        completed = json.loads(result.read_bytes())
        self.assertFalse(completed['captureStartVerified'])
        self.assertFalse(completed['restartPerformedByMaterializer'])
        self.assertTrue(completed['materialized'])
        with self.assertRaisesRegex(RuntimeError,'RECONCILE_ORIGINAL_ATTEMPT'):
            self.apply()

    def test_changed_source_refuses_before_publish(self):
        (self.kit / 'index.prepared.js').write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError,'COPY_BYTES_CHANGED'):
            self.apply()
        self.assertFalse(self.target.exists())
        self.assertTrue((self.kit / 'MATERIALIZE-INTENT.json').exists())

    def test_expiry_during_final_stopped_check_refuses_publication(self):
        def stopped():
            if (self.kit / 'MATERIALIZE-INTENT.json').exists():
                self.now = datetime(2026, 12, 4, 11, 0, tzinfo=timezone.utc)
        self.stopped = stopped
        with self.assertRaisesRegex(RuntimeError,'ROOT_REVIEW_EXPIRED'):
            self.apply()
        self.assertFalse(self.target.exists())
        self.assertFalse((self.kit / 'MATERIALIZE-RESULT.json').exists())

    def test_competing_host_at_final_stop_check_refuses_publish(self):
        checks = iter([None, RuntimeError('VORTEX_REAPPEARED')])
        def stopped():
            outcome = next(checks)
            if outcome:
                raise outcome
        self.stopped = stopped
        with self.assertRaisesRegex(RuntimeError,'VORTEX_REAPPEARED'):
            self.apply()
        self.assertFalse(self.target.exists())

    def test_existing_attempt_takes_priority_over_verifier_refusal(self):
        self.apply()
        self.verify.side_effect = AssertionError('must reconcile the recorded attempt first')
        with self.assertRaisesRegex(RuntimeError,'RECONCILE_ORIGINAL_ATTEMPT'):
            self.apply()

    def assert_late_stage_refusal(self, name):
        def stopped():
            stage = self.stage_if_allocated()
            if stage:
                (stage / name).write_bytes(b'changed after the review')
        self.stopped = stopped
        with self.assertRaisesRegex(RuntimeError,'STAGED_BYTES_CHANGED'):
            self.apply()
        self.assertFalse(self.target.exists())
        self.assertFalse((self.kit / 'MATERIALIZE-RESULT.json').exists())

    def test_late_staged_file_drift_refuses_before_publish(self):
        self.assert_late_stage_refusal('index.js')

    def test_late_extra_staged_file_refuses_before_publish(self):
        self.assert_late_stage_refusal('unexpected.tmp')

    def test_after_rename_unexpected_entry_forces_reconciliation(self):
        rename = Path.rename

        def finish_with_extra(stage, target):
            published = rename(stage, target)
            (published / 'unexpected.tmp').write_bytes(b'late file')
            return published

        with patch.object(Path, 'rename', finish_with_extra):
            with self.assertRaisesRegex(RuntimeError,'PUBLISHED_BYTES_CHANGED'):
                self.apply()
        self.assertTrue((self.kit / 'MATERIALIZE-INTENT.json').exists())
        self.assertFalse((self.kit / 'MATERIALIZE-RESULT.json').exists())

    def test_expiry_during_exact_package_check_refuses_publication(self):
        verify_package = module.verify_package

        def verify_then_expire(*args):
            verified = verify_package(*args)
            self.now = datetime(2026, 12, 4, 11, 0, tzinfo=timezone.utc)
            return verified

        with patch.object(module, 'verify_package', verify_then_expire):
            with self.assertRaisesRegex(RuntimeError,'ROOT_REVIEW_EXPIRED'):
                self.apply()
        self.assertFalse(self.target.exists())

    def test_intent_precedes_stage_allocation(self):
        mkdir = Path.mkdir

        def fail_stage(path, *args, **kwargs):
            if path.name.startswith('.tracked-capture-pending-'):
                self.assertEqual(self.stage_if_allocated(), path)
                raise OSError('fixture staging failure')
            return mkdir(path, *args, **kwargs)

        with patch.object(Path, 'mkdir', fail_stage):
            with self.assertRaisesRegex(OSError,'fixture staging failure'):
                self.apply()
        self.assertFalse(self.target.exists())
        self.assertFalse(self.stage_if_allocated().exists())

    def test_refuses_stale_or_different_close_proof_without_creating_intent(self):
        for field, altered in [('rootReviewSHA256', '2' * 64), ('hostSHA256', '3' * 64),
                               ('mode', 'reviewed-native-normal-close'), ('priorMainPid', 1235), ('priorMainPid', 1234.5),
                               ('priorMainCreationTime', '134000000000000001'),
                               ('observedAtUTC', '2026-12-04T09:59:59Z'), ('observedAtUTC', '2026-12-04T10:59:01Z'),
                               ('forceUsed', 0), ('allVortexProcessesExited', 1), ('unexpected', None)]:
            with self.subTest(field=field, altered=altered):
                self.replace_close(json.dumps({**self.close_info, field: altered}).encode())
                with self.assertRaisesRegex(RuntimeError,'CLOSE_RECEIPT_REQUIRED'):
                    self.apply()
                self.assertIsNone(self.stage_if_allocated())
                self.assertFalse(self.target.exists())

    def test_duplicate_close_keys_are_refused(self):
        data = json.dumps(self.close_info).encode()
        self.replace_close(b'{"forceUsed": false, ' + data[1:])
        with self.assertRaisesRegex(RuntimeError,'CLOSE_RECEIPT_REQUIRED'):
            self.apply()
        self.assertIsNone(self.stage_if_allocated())

    def test_numeric_process_id_matches_node_integer_value_semantics(self):
        data = json.dumps(self.close_info).replace('"priorMainPid": 1234', '"priorMainPid": 1.234e3').encode()
        self.replace_close(data)
        self.assertTrue(json.loads(self.apply().read_bytes())['materialized'])

    def test_known_controller_refusal_returns_only_code(self):
        self.verify.side_effect = subprocess.CalledProcessError(1, ['private-path'], stderr=b'CAPTURE_HOST_ROOT_REVIEW_EXPIRED\n')
        with self.assertRaisesRegex(RuntimeError,r'^CAPTURE_HOST_ROOT_REVIEW_EXPIRED$') as error:
            self.apply()
        self.assertIsNone(error.exception.__cause__)
        self.assertTrue(error.exception.__suppress_context__)

    def test_unknown_controller_failure_omits_raw_output(self):
        self.verify.side_effect = subprocess.CalledProcessError(1, ['private-path'], stderr=b'private-path content')
        with self.assertRaisesRegex(RuntimeError,r'^CAPTURE_HOST_REVIEW_REFUSED$'):
            self.apply()


if __name__ == '__main__':
    unittest.main()
