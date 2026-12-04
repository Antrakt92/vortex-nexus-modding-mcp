from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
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
        ready = json.dumps({'filesToCopy': [{'source':'index.prepared.js', 'destination':'index.js',
                                             'sha256':module.sha(payload)}]}).encode()
        close = b'{"allVortexProcessesExited":true,"forceUsed":false}'
        review = json.dumps({'readySHA256':module.sha(ready), 'expiresAtUTC':'2026-12-04T11:00:00Z'}).encode()
        self.now = datetime(2026, 12, 4, 10, 59, tzinfo=timezone.utc)
        for name, value in [('ROOT-CAPTURE-REVIEW.json', review), ('READY.prepared.json', ready), ('CLOSE-RESULT.json', close)]:
            (self.kit / name).write_bytes(value)
        self.review_sha = module.sha(review)
        self.close_sha = module.sha(close)
        verified = {'status':'reviewed-for-read-capture', 'activationGranted':False, 'target':str(self.target), 'copyRows':1}
        self.stopped = lambda: None
        self.addCleanup(patch.stopall)
        patch.object(module, 'utc_now', lambda: self.now, create=True).start()
        patch.object(module, 'os', SimpleNamespace(name='nt', path=module.os.path, fsync=module.os.fsync)).start()
        patch.object(module.shutil, 'which', return_value='fixture-node').start()
        patch.object(module.runpy, 'run_path',
                     return_value={'stopped':lambda: self.stopped(), 'no_reparse':lambda path: path.lstat()}).start()
        patch.object(module.subprocess, 'CREATE_NO_WINDOW', 0, create=True).start()
        patch.object(module.subprocess, 'run', return_value=SimpleNamespace(stdout=json.dumps(verified))).start()

    def apply(self):
        return module.materialize(self.kit, self.review_sha, self.close_sha)

    def test_exact_files_are_published_after_staging_once(self):
        result = self.apply()
        self.assertEqual((self.target / 'index.js').read_bytes(), b'fixture capture code')
        self.assertFalse(json.loads(result.read_bytes())['captureStarted'])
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


if __name__ == '__main__':
    unittest.main()
