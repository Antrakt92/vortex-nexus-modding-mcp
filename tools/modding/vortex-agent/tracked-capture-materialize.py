"""Publish one root-reviewed read-capture plugin after an ordinary verified close."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile

TOOL = Path(__file__).resolve().parent


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def utc_now():
    return datetime.now(timezone.utc)


def sha(payload):
    return hashlib.sha256(payload).hexdigest()


def write_new(path, payload):
    with path.open('xb') as f:
        f.write(payload)
        f.flush()
        os.fsync(f.fileno())


def receipt(path, content):
    write_new(path, json.dumps(content, sort_keys=True).encode('utf-8') + b'\n')


def materialize(kit, review_sha, close_sha):
    require(os.name == 'nt' and kit.is_absolute(), 'WINDOWS_TRACKED_CAPTURE_HOST_REQUIRED')
    installer = runpy.run_path(str(TOOL / 'manage-install.py'))
    stopped, no_reparse = installer['stopped'], installer['no_reparse']
    node = shutil.which('node')
    require(node, 'CAPTURE_HOST_NODE_REQUIRED')

    def check():
        out = subprocess.run([node, str(TOOL / 'tracked-capture-host.mjs'), str(kit), review_sha],
                             capture_output=True, timeout=30, check=True, creationflags=subprocess.CREATE_NO_WINDOW)
        result = json.loads(out.stdout)
        require(result['status'] == 'reviewed-for-read-capture' and not result['activationGranted'],
                'CAPTURE_HOST_REVIEW_REFUSED')
        return result

    stopped()
    admitted = check()
    target = Path(admitted['target'])
    close = kit / 'CLOSE-RESULT.json'
    no_reparse(close)
    close_bytes = close.read_bytes()
    close_info = json.loads(close_bytes)
    require(sha(close_bytes) == close_sha and close_info.get('allVortexProcessesExited') is True
            and close_info.get('forceUsed') is False, 'CAPTURE_HOST_CLOSE_RECEIPT_REQUIRED')
    ready = kit / 'READY.prepared.json'
    no_reparse(ready)
    review = kit / 'ROOT-CAPTURE-REVIEW.json'
    no_reparse(review)
    review_bytes = review.read_bytes()
    ready_bytes = ready.read_bytes()
    approval = json.loads(review_bytes)
    require(sha(review_bytes) == review_sha
            and sha(ready_bytes) == approval['readySHA256'], 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    deadline = datetime.fromisoformat(approval['expiresAtUTC'])
    rows = json.loads(ready_bytes)['filesToCopy']
    require(len(rows) == admitted['copyRows'], 'CAPTURE_HOST_COPY_BYTES_CHANGED')

    intent = kit / 'MATERIALIZE-INTENT.json'
    result = kit / 'MATERIALIZE-RESULT.json'
    require(not intent.exists() and not result.exists(), 'CAPTURE_HOST_RECONCILE_ORIGINAL_ATTEMPT')
    parent = target.parent.parent
    parent_stamp = no_reparse(parent)
    plugins_stamp = no_reparse(target.parent)
    stage = Path(tempfile.mkdtemp(prefix='.tracked-capture-pending-', dir=parent))
    stage_stamp = no_reparse(stage)
    receipt(intent, {'target': str(target), 'stage': str(stage),
                     'reviewSHA256': review_sha, 'closeSHA256': close_sha, 'readCaptureOnly': True})
    for row in rows:
        source, destination = kit / row['source'], stage / row['destination']
        require(source.parent == kit and destination.parent == stage, 'CAPTURE_HOST_COPY_PATH_REFUSED')
        no_reparse(source)
        payload = source.read_bytes()
        require(sha(payload) == row['sha256'], 'CAPTURE_HOST_COPY_BYTES_CHANGED')
        write_new(destination, payload)
    require(check() == admitted and sha(close.read_bytes()) == close_sha, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    require(all(os.path.samestat(saved, no_reparse(current))
                for saved, current in [(parent_stamp, parent), (plugins_stamp, target.parent), (stage_stamp, stage)]),
            'CAPTURE_HOST_DIRECTORY_CHANGED')
    stopped()
    require(utc_now() < deadline, 'CAPTURE_HOST_ROOT_REVIEW_EXPIRED')
    # Windows rename is no-replace. This never updates an existing extension.
    stage.rename(target)
    for row in rows:
        deployed = target / row['destination']
        no_reparse(deployed)
        require(sha(deployed.read_bytes()) == row['sha256'], 'CAPTURE_HOST_PUBLISHED_BYTES_CHANGED')
    receipt(result, {'target': str(target), 'verifiedCopyRows': len(rows), 'materialized': True,
                     'captureStarted': False, 'restartPerformed': False, 'installApproved': False})
    return result


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('Usage: tracked-capture-materialize.py KIT ROOT_REVIEW_SHA256 CLOSE_RESULT_SHA256')
    print(materialize(Path(sys.argv[1]), *sys.argv[2:]))
