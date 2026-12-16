"""Rehearse file bytes only. No CLI, managed destination, deletion or native install.

The caller supplies a trusted, explicitly selected disabled owner and pins from
captureDetachedOwnerTree. This module cannot establish profile state or grant removal.
Retain all output (including partial output) and never reuse an attempt.
"""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re

_HERE = Path(__file__).absolute().parent
_SCRATCH = _HERE.parents[2] / 'local-state'
_SPEC = importlib.util.spec_from_file_location('owned_transfer', _HERE / 'owned-file-transfer.py')
_tx = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_tx)
_ROOTS = ('gamePath', 'stagingPath', 'downloadPath')
_EPOCH = 116444736000000000  # Windows FILETIME ticks before 1970.


def _need(condition, reason):
    if not condition:
        raise ValueError('OWNER_REHEARSAL_' + reason)


def _digest(value):
    # Match JSON.stringify on the admitted ASCII records in their original key order.
    return hashlib.sha256(json.dumps(value, separators=(',', ':'), allow_nan=False).encode('ascii')).hexdigest()


def _node(identity):
    # Node's Windows stat uses the legacy volume DWORD. Never use this
    # reduced identity as the root pin for OwnedFileTransfer.
    volume, inode = identity.split(':')
    return f'{int(volume) & 0xffffffff}:{inode}'


def _generation(snapshot):
    identity, size, links, modified, changed, _ = snapshot
    return f'{_node(identity)}:{size}:{links}:{(modified-_EPOCH)*100}:{(changed-_EPOCH)*100}'


def _pin_volume(drives, folder, identity):
    # Lexical ancestry checks only apply if letters and volumes are one-to-one.
    # The low DWORD used by Node cannot establish that relationship.
    drive, serial = folder.drive.upper(), identity.split(':', 1)[0]
    _need(drives.setdefault(drive, serial) == serial
          and len(set(drives.values())) == len(drives), 'VOLUME_ALIAS')


def _component(value):
    _tx._component(value)
    _need(value == value.strip() and not re.match(
        r'^(?:con|prn|aux|nul|conin\$|conout\$|com\d|lpt\d) *(?:\.|$)', value, re.I), 'NAME')


def _selection(context, mod_id, tree, attempt_id):
    _need(type(attempt_id) is str and re.fullmatch('[a-zA-Z0-9_-]{8,80}', attempt_id), 'ATTEMPT')
    _component(mod_id)
    _need(len(mod_id) <= 200 and not mod_id.lower().endswith('.installing'), 'OWNER')
    _need(type(context) is dict and set(context) == {*_ROOTS, 'gameId', 'profileId', 'filesystemIds'}
          and context['gameId'] == 'cyberpunk2077' and type(context['profileId']) is str
          and re.fullmatch('[a-zA-Z0-9_-]{1,200}', context['profileId'])
          and type(context['filesystemIds']) is dict and set(context['filesystemIds']) == set(_ROOTS), 'CONTEXT')
    roots = {}
    for key in _ROOTS:
        value = _tx._root(context[key])
        _need(3 < len(value) <= 200, 'ROOT')
        for part in value[3:].split('\\'):
            _component(part)
        roots[key] = Path(value)
    paths = [*roots.values(), _SCRATCH]
    for i, folder in enumerate(paths):
        for other in paths[:i]:
            _need(not folder.is_relative_to(other) and not other.is_relative_to(folder), 'OVERLAP')
    _need(type(tree) is dict and set(tree) == {'directory', 'nodeId', 'files'}
          and tree['directory'] == mod_id and type(tree['files']) is list
          and 0 < len(tree['files']) <= _tx.MAX_FILES, 'TREE')
    files, children, names, total = {}, {'': set()}, {}, 0
    for row in tree['files']:
        _need(type(row) is dict and set(row) == {'relativePath', 'bytes', 'sha256', 'nodeId', 'generation', 'links'}
              and type(row['links']) is int and row['links'] == 1
              and type(row['bytes']) is int and row['bytes'] >= 0
              and type(row['sha256']) is str and re.fullmatch('[0-9a-f]{64}', row['sha256']), 'FILE')
        total += row['bytes']
        _need(total <= _tx.MAX_TOTAL_BYTES, 'LIMIT')
        rel = row['relativePath']
        parent = ''
        for part in _tx._relative(rel):
            _component(part)
            child = f'{parent}/{part}' if parent else part
            _need(names.setdefault(child.lower(), child) == child and child not in files, 'ALIAS')
            _need(len(names) < _tx.MAX_HANDLES, 'LIMIT')
            children.setdefault(parent, set()).add(part)
            parent = child
        _need(rel not in children, 'ALIAS')
        files[rel] = row
    return roots, files, children, total


class _Reader(_tx._HandleCustody):
    """Use the same NTFS, no-reparse, root-relative opens as the copier."""

    def __init__(self):
        self._closed = self._poisoned = False
        self._init_custody()
        self.seen = set()
        self.pins = []
        self.listings = []

    def status(self):
        return {'closed': self._closed, 'retainedHandles': len(self._handles)}

    def remember(self, handle, directory, snapshot):
        _need(snapshot[0] not in self.seen, 'ALIAS')
        self.seen.add(snapshot[0])
        self.pins.append((handle, directory, snapshot))

    def verify(self):
        for folder, expected in self.listings:
            with os.scandir(folder) as listing:
                remaining = set(expected)
                for entry in listing:
                    _need(entry.name in remaining, 'EXTRA')
                    remaining.remove(entry.name)
                _need(not remaining, 'MISSING')
        for handle, directory, before in self.pins:
            _need(_tx._snapshot(handle, directory) == before, 'DRIFT')

    def scan(self, folder, parent_handle, files, children, expected, original=False):
        root, snapshot = self._open(parent_handle, folder.name, True)
        _need((_node(snapshot[0]) if original else snapshot[0]) == expected[''], 'DIRECTORY')
        self.remember(root, True, snapshot)
        ids = {'': snapshot[0]}

        def walk(directory, relative):
            names = children[relative]
            self.listings.append((folder / relative, names))
            for part in sorted(names):
                key = f'{relative}/{part}' if relative else part
                is_dir = key in children
                handle, observed = self._open(directory, part, is_dir)
                self.remember(handle, is_dir, observed)
                if is_dir:
                    walk(handle, key)
                    continue
                row = files[key]
                ids[key] = observed[0]
                _need(observed[1] == row['bytes'] and observed[2] == 1, 'LINK_OR_SIZE')
                if original:
                    _need(_node(observed[0]) == row['nodeId'] and _generation(observed) == row['generation'], 'GENERATION')
                else:
                    _need(observed[0] == expected[key], 'COPY_ID')
                _need(_tx._hash(handle, row['bytes']) == row['sha256'], 'HASH')

        walk(root, '')
        self.verify()
        return ids


def _copy(reader, source, source_ids, parent_id, leaf, files):
    lease = _tx.OwnedFileTransfer(str(source), _tx._label(source_ids['']),
                                  str(_SCRATCH), _tx._label(parent_id), leaf)
    try:
        lease.acquire()
        ids = {'': _tx._identity(lease.destination_observation()['directoryIdentity'])}
        for name, row in files.items():
            result = lease.transfer(name, name, row['bytes'], row['sha256'])
            _need(_tx._identity(result['sourceIdentity']) == source_ids[name], 'SOURCE_ID')
            ids[name] = _tx._identity(result['destinationIdentity'])
        reader.verify()
        return ids
    finally:
        _need(lease.close()['closed'], 'CLOSE')


def rehearse(context, mod_id, tree, attempt_id):
    """Copy one selected tree into new scratch keeper and rehearsal directories.

    Caller must independently authorize source reads. No retry on failure.
    This checks ordinary file contents, not ACLs, streams, options or database state.
    """
    _need(os.name == 'nt' and _tx._abi(), 'PLATFORM')
    context, tree = copy.deepcopy((context, tree))
    roots, files, children, total = _selection(context, mod_id, tree, attempt_id)
    reader = _Reader()
    try:
        handles, drives = {}, {}
        for key, folder in roots.items():
            handle = reader._root_handle(str(folder))
            snapshot = _tx._snapshot(handle, True)
            _pin_volume(drives, folder, snapshot[0])
            _need(_node(snapshot[0]) == context['filesystemIds'][key], 'ROOT_ID')
            reader.remember(handle, True, snapshot)
            handles[key] = handle
        scratch = reader._root_handle(_tx._root(str(_SCRATCH)))
        # Source, keeper and restored copy retain every directory (including
        # the root of each tree) and every file until the final comparison.
        _need(reader._remaining_handles() >= 3 * (len(files) + len(children)), 'HANDLE_LIMIT')
        parent_id = _tx._snapshot(scratch, True)[0]
        _pin_volume(drives, _SCRATCH, parent_id)
        _need(parent_id not in reader.seen, 'OVERLAP')
        reader.seen.add(parent_id)
        source = roots['stagingPath'] / mod_id
        copies = [_SCRATCH / (prefix + attempt_id) for prefix in ('owner-keeper-', 'owner-restored-')]
        for folder in copies:
            _need(not os.path.lexists(folder), 'ATTEMPT_EXISTS')
        ids = reader.scan(source, handles['stagingPath'], files, children, {'': tree['nodeId']}, original=True)
        proof = []
        for folder in copies:
            created = _copy(reader, source, ids, parent_id, folder.name, files)
            ids = reader.scan(folder, scratch, files, children, created)
            proof.append({'path': str(folder), 'identity': _tx._label(ids[''])})
            source = folder
        reader.verify()
        return {'schema': 'owner-restore-rehearsal/1', 'attemptId': attempt_id, 'modId': mod_id,
                'contextSHA256': _digest(context), 'treeSHA256': _digest(tree),
                'files': len(files), 'bytes': total, 'keeper': proof[0], 'restored': proof[1],
                'byteRehearsalVerified': True, 'nativeRestorationVerified': False,
                'durabilityVerified': False, 'removalAuthorized': False, 'managedWrites': False}
    finally:
        _need(reader.close()['closed'], 'CLOSE')
