"""Internal fixed stdin/stdout worker for side-by-side file custody on NTFS."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import re
import sys

MAX_PACKET = 2 * 1024 * 1024
SHA = re.compile(r'[a-f0-9]{64}')


def emit(value):
    print(json.dumps(value, separators=(',', ':'), ensure_ascii=True), flush=True)


def read(maximum):
    data = sys.stdin.buffer.readline(maximum + 1)
    if not data or len(data) > maximum or not data.endswith(b'\n'):
        raise ValueError('frame')
    return json.loads(data)


def keys(row, expected):
    if type(row) is not dict or set(row) != set(expected.split()):
        raise ValueError('fields')


def load_transfer():
    source = Path(__file__).absolute().with_name('owned-file-transfer.py')
    for ancestor in (source, *source.parents):
        if ancestor.lstat().st_file_attributes & 0x400:
            raise ValueError('ancestry')
    spec = importlib.util.spec_from_file_location('tracked_owned_transfer', source)
    base = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(base)
    return base


def journal_once(path, value):
    with path.open('x', encoding='utf-8') as file:
        json.dump(value, file, separators=(',', ':'), ensure_ascii=True)
        file.write('\n')
        file.flush()
        os.fsync(file.fileno())


def serve():
    base = load_transfer()
    request = read(MAX_PACKET)
    keys(request, 'schema operationId requestSHA256 sourceRoot sourceIdentity destinationParent parentIdentity ownerId files')
    if (request['schema'] != 'tracked-owner-custody/1'
            or not re.fullmatch(r'op_[a-f0-9]{32}', request['operationId'])
            or not SHA.fullmatch(request['requestSHA256'])):
        raise ValueError('binding')
    # Validate all rows before creating the destination, including aggregate and aliases.
    files = request['files']
    if type(files) is not list or not 1 <= len(files) <= base.MAX_FILES:
        raise ValueError('files')
    destinations = set()
    total = 0
    for index, row in enumerate(files):
        keys(row, 'sourceRelative path bytes sha256')
        base._relative(row['path'])
        if (row['sourceRelative'] != f'member-{index:04}'
                or type(row['bytes']) is not int or not 0 <= row['bytes'] <= base.MAX_FILE_BYTES
                or not SHA.fullmatch(row['sha256']) or row['path'].lower() in destinations):
            raise ValueError('file')
        total += row['bytes']
        destinations.add(row['path'].lower())
    if total > base.MAX_TOTAL_BYTES:
        raise ValueError('size')
    for dest in destinations:
        parts = dest.split('/')
        if any('/'.join(parts[:index]) in destinations for index in range(1, len(parts))):
            raise ValueError('path collision')

    lease = base.OwnedFileTransfer(request['sourceRoot'], request['sourceIdentity'],
                                   request['destinationParent'], request['parentIdentity'], request['ownerId'])
    # Source is the separately proven private decoder output. The durable ledger is
    # intentionally outside that temporary tree and must be an admitted task root.
    root = Path(base._root(os.environ['VORTEX_TRACKED_CUSTODY_LEDGER']))
    for ancestor in (root, *root.parents):
        if ancestor.lstat().st_file_attributes & 0x400:
            raise ValueError('ledger ancestry')
    intent = root / (request['operationId'] + '.intent.json')
    journal_once(intent, request)
    close_attempted = False
    try:
        lease.acquire()
        output = [lease.transfer(row['sourceRelative'], row['path'], row['bytes'], row['sha256']) for row in files]
        held = {'phase': 'held', 'operationId': request['operationId'], 'requestSHA256': request['requestSHA256'],
                'destination': lease.destination_observation(), 'files': output}
        journal_once(root / (request['operationId'] + '.held.json'), held)
        emit(held)
        control = read(2048)
        keys(control, 'operationId requestSHA256 action registrationReceiptSHA256')
        if (control['operationId'] != request['operationId'] or control['requestSHA256'] != request['requestSHA256']
                or control['action'] != 'release' or not SHA.fullmatch(control['registrationReceiptSHA256'])):
            raise ValueError('release binding')
        if lease.destination_observation() != held['destination']:
            raise ValueError('destination generation')
        registration = root / (request['operationId'] + '.registration.json')
        stat = registration.lstat()
        if not registration.is_file() or stat.st_nlink != 1 or stat.st_file_attributes & 0x400 or stat.st_size > 8192:
            raise ValueError('registration file')
        data = registration.read_bytes()
        if hashlib.sha256(data).hexdigest() != control['registrationReceiptSHA256']:
            raise ValueError('registration digest')
        observed = json.loads(data)
        keys(observed, 'operationId requestSHA256 nativeReceiptSHA256 ownerId disabled archiveMarkerMatched')
        if (observed['operationId'] != request['operationId'] or observed['requestSHA256'] != request['requestSHA256']
                or observed['ownerId'] != request['ownerId'] or observed['disabled'] is not True
                or observed['archiveMarkerMatched'] is not True or not SHA.fullmatch(observed['nativeReceiptSHA256'])):
            raise ValueError('registration binding')
        journal_once(root / (request['operationId'] + '.release-intent.json'), control)
        close_attempted = True
        lease.close()
        terminal = {'phase': 'released', **control}
        journal_once(root / (request['operationId'] + '.released.json'), terminal)
        emit(terminal)
    finally:
        if not close_attempted:
            close_attempted = True
            lease.close()


if __name__ == '__main__':
    try:
        serve()
    except Exception as error:
        code = str(error)
        emit({'phase': 'refused', 'code': code if re.fullmatch(r'OWNED_TRANSFER_[A-Z_]{1,60}', code)
              else 'TRACKED_CUSTODY_UNRESOLVED'})
        sys.exit(1)
