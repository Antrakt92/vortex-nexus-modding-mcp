"""Publish one root-reviewed read-capture plugin after an ordinary verified close."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import stat
import subprocess
import sys
from uuid import uuid4

TOOL = Path(__file__).resolve().parent
CONTROL_LIMIT = 1024 * 1024
EFFECTIVE_LIMIT = 8 * CONTROL_LIMIT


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


def strict_json(data, reason):
    def object_pairs(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), reason)
        return value

    def bad_constant(_):
        raise RuntimeError(reason)

    try:
        return json.loads(data, object_pairs_hook=object_pairs, parse_constant=bad_constant)
    except (ValueError, RecursionError):
        raise RuntimeError(reason) from None


def utc_timestamp(value, reason):
    utc_pattern = r'[0-9]{4}(?:-[0-9]{2}){2}T[0-9]{2}(?::[0-9]{2}){2}(?:\.[0-9]{1,3})?Z'
    require(isinstance(value, str) and re.fullmatch(utc_pattern, value), reason)
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        raise RuntimeError(reason) from None


def windows_pid(value):
    # Match the Node verifier's integer-value check across JSON number spellings.
    return type(value) in (int, float) and 0 < value <= 0xffffffff and int(value) == value


def verify_close(data, close_sha, root_sha, approval, ready, now):
    reason = 'CAPTURE_HOST_CLOSE_RECEIPT_REQUIRED'
    require(sha(data) == close_sha and isinstance(approval, dict) and isinstance(ready, dict), reason)
    close = strict_json(data, reason)
    expected = approval.get('close')
    host = ready.get('host')
    require(isinstance(expected, dict) and set(expected) == {'mode', 'priorMainPid', 'priorMainCreationTime'}
            and isinstance(host, dict), reason)
    mode, pid, created = (expected[key] for key in ('mode', 'priorMainPid', 'priorMainCreationTime'))
    host_sha = host.get('sha256')
    require(mode in ('verified-manual-normal-close', 'reviewed-native-normal-close')
            and windows_pid(pid)
            and isinstance(created, str) and re.fullmatch(r'[1-9][0-9]{0,18}', created)
            and int(created) <= 0x7fffffffffffffff
            and isinstance(host_sha, str) and re.fullmatch(r'[0-9a-f]{64}', host_sha), reason)
    require(isinstance(close, dict), reason)
    observed = utc_timestamp(close.get('observedAtUTC'), reason)
    issued = utc_timestamp(approval.get('issuedAtUTC'), reason)
    deadline = utc_timestamp(approval.get('expiresAtUTC'), reason)
    contract = {'schema': 'tracked-capture-close-result/1', 'rootReviewSHA256': root_sha,
                'hostSHA256': host_sha, **expected, 'observedAtUTC': close['observedAtUTC'],
                'allVortexProcessesExited': True, 'forceUsed': False}
    require(close == contract and windows_pid(close.get('priorMainPid'))
            and close.get('allVortexProcessesExited') is True and close.get('forceUsed') is False
            and issued <= observed <= now < deadline, reason)
    return deadline


def generation(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size,
            info.st_mtime_ns, info.st_ctime_ns)


def read_ordinary(path, limit, no_reparse, reason):
    before = no_reparse(path)
    require(before is not None and stat.S_ISREG(before.st_mode)
            and before.st_nlink == 1 and before.st_size <= limit, reason)
    expected = generation(before)
    with path.open('rb') as handle:
        opened = generation(os.fstat(handle.fileno()))
        # Windows path and handle APIs can report different ctimes for the same file.
        require(opened[:-1] == expected[:-1], reason)
        data = handle.read(before.st_size + 1)
        require(len(data) == before.st_size and generation(os.fstat(handle.fileno())) == opened, reason)
    after = no_reparse(path)
    require(after is not None and generation(after) == expected, reason)
    return data, expected


def check_directory(path, original, no_reparse, reason):
    current = no_reparse(path)
    require(current is not None and stat.S_ISDIR(current.st_mode)
            and os.path.samestat(original, current), reason)
    return current


def check_package_generation(directory, original, generations, no_reparse, reason):
    current_directory = check_directory(directory, original, no_reparse, reason)
    require(generation(current_directory) == generation(original), reason)
    require({path.name for path in directory.iterdir()} == generations.keys(), reason)
    for name, stamp in generations.items():
        current = no_reparse(directory / name)
        require(current is not None and generation(current) == stamp, reason)
    after = check_directory(directory, original, no_reparse, reason)
    require(generation(current_directory) == generation(after)
            and {path.name for path in directory.iterdir()} == generations.keys(), reason)


def verify_package(directory, original, entries, no_reparse, reason):
    before = check_directory(directory, original, no_reparse, reason)
    generations = {}
    for name, (digest, size) in entries.items():
        path = directory / name
        data, stamp = read_ordinary(path, size, no_reparse, reason)
        require(len(data) == size and sha(data) == digest, reason)
        generations[name] = stamp
    check_package_generation(directory, before, generations, no_reparse, reason)
    return before, generations


def materialize(kit, review_sha, close_sha):
    require(os.name == 'nt' and kit.is_absolute(), 'WINDOWS_TRACKED_CAPTURE_HOST_REQUIRED')
    installer = runpy.run_path(str(TOOL / 'manage-install.py'))
    stopped, no_reparse = installer['stopped'], installer['no_reparse']
    no_reparse(kit)
    intent = kit / 'MATERIALIZE-INTENT.json'
    result = kit / 'MATERIALIZE-RESULT.json'
    require(not os.path.lexists(intent) and not os.path.lexists(result), 'CAPTURE_HOST_RECONCILE_ORIGINAL_ATTEMPT')
    node = shutil.which('node')
    require(node, 'CAPTURE_HOST_NODE_REQUIRED')

    def check():
        try:
            out = subprocess.run([node, str(TOOL / 'tracked-capture-host.mjs'), str(kit), review_sha],
                                 capture_output=True, timeout=30, check=True, creationflags=subprocess.CREATE_NO_WINDOW)
        except subprocess.CalledProcessError as error:
            diagnostic = (error.stderr or b'').strip()
            if re.fullmatch(rb'(?:CAPTURE_HOST|TRACKED_CAPTURE)_[A-Z0-9_]{1,100}', diagnostic):
                raise RuntimeError(diagnostic.decode('ascii')) from None
            raise RuntimeError('CAPTURE_HOST_REVIEW_REFUSED') from None
        except subprocess.TimeoutExpired:
            raise RuntimeError('CAPTURE_HOST_REVIEW_TIMED_OUT') from None
        except OSError:
            raise RuntimeError('CAPTURE_HOST_REVIEW_UNAVAILABLE') from None
        require(len(out.stdout) <= CONTROL_LIMIT, 'CAPTURE_HOST_REVIEW_REFUSED')
        result = strict_json(out.stdout, 'CAPTURE_HOST_REVIEW_REFUSED')
        require(isinstance(result, dict) and result.get('status') == 'reviewed-for-read-capture'
                and result.get('activationGranted') is False,
                'CAPTURE_HOST_REVIEW_REFUSED')
        return result

    stopped()
    admitted = check()
    target = Path(admitted['target'])
    close = kit / 'CLOSE-RESULT.json'
    close_bytes, close_stamp = read_ordinary(close, CONTROL_LIMIT, no_reparse, 'CAPTURE_HOST_CLOSE_RECEIPT_REQUIRED')
    ready = kit / 'READY.prepared.json'
    review = kit / 'ROOT-CAPTURE-REVIEW.json'
    review_bytes, review_stamp = read_ordinary(review, CONTROL_LIMIT, no_reparse, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    ready_bytes, ready_stamp = read_ordinary(ready, CONTROL_LIMIT, no_reparse, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    approval = strict_json(review_bytes, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    require(isinstance(approval, dict) and sha(review_bytes) == review_sha
            and sha(ready_bytes) == approval.get('readySHA256'), 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    ready_info = strict_json(ready_bytes, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    deadline = verify_close(close_bytes, close_sha, review_sha, approval, ready_info, utc_now())
    rows = ready_info['filesToCopy']
    require(len(rows) == admitted['copyRows'], 'CAPTURE_HOST_COPY_BYTES_CHANGED')

    parent = target.parent.parent
    parent_stamp = no_reparse(parent)
    plugins_stamp = no_reparse(target.parent)
    stage = parent / f'.tracked-capture-pending-{uuid4().hex}'
    try:
        receipt(intent, {'target': str(target), 'stage': str(stage),
                         'reviewSHA256': review_sha, 'closeSHA256': close_sha, 'readCaptureOnly': True})
    except FileExistsError as error:
        raise RuntimeError('CAPTURE_HOST_RECONCILE_ORIGINAL_ATTEMPT') from error
    check_directory(parent, parent_stamp, no_reparse, 'CAPTURE_HOST_DIRECTORY_CHANGED')
    stage.mkdir()
    stage_stamp = no_reparse(stage)
    entries = {}
    for row in rows:
        source, destination = kit / row['source'], stage / row['destination']
        require(source.parent == kit and destination.parent == stage, 'CAPTURE_HOST_COPY_PATH_REFUSED')
        limit = EFFECTIVE_LIMIT if row['source'] == 'reviewed.json' else CONTROL_LIMIT
        payload, _ = read_ordinary(source, limit, no_reparse, 'CAPTURE_HOST_COPY_BYTES_CHANGED')
        require(sha(payload) == row['sha256'], 'CAPTURE_HOST_COPY_BYTES_CHANGED')
        write_new(destination, payload)
        entries[destination.name] = (row['sha256'], len(payload))
    require(check() == admitted, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    staged_directory, staged = verify_package(stage, stage_stamp, entries, no_reparse, 'CAPTURE_HOST_STAGED_BYTES_CHANGED')
    stopped()
    for path, stamp in ((close, close_stamp), (review, review_stamp), (ready, ready_stamp)):
        current = no_reparse(path)
        require(current is not None and generation(current) == stamp, 'CAPTURE_HOST_ROOT_PINS_CHANGED')
    check_package_generation(stage, staged_directory, staged, no_reparse, 'CAPTURE_HOST_STAGED_BYTES_CHANGED')
    check_directory(parent, parent_stamp, no_reparse, 'CAPTURE_HOST_DIRECTORY_CHANGED')
    check_directory(target.parent, plugins_stamp, no_reparse, 'CAPTURE_HOST_DIRECTORY_CHANGED')
    require(utc_now() < deadline, 'CAPTURE_HOST_ROOT_REVIEW_EXPIRED')
    # Windows rename is no-replace. This never updates an existing extension.
    stage.rename(target)
    _, published = verify_package(target, stage_stamp, entries, no_reparse, 'CAPTURE_HOST_PUBLISHED_BYTES_CHANGED')
    require(published == staged, 'CAPTURE_HOST_PUBLISHED_BYTES_CHANGED')
    receipt(result, {'target': str(target), 'verifiedCopyRows': len(rows), 'materialized': True,
                     'captureStartVerified': False, 'restartPerformedByMaterializer': False, 'installApproved': False})
    return result


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('Usage: tracked-capture-materialize.py KIT ROOT_REVIEW_SHA256 CLOSE_RESULT_SHA256')
    print(materialize(Path(sys.argv[1]), *sys.argv[2:]))
