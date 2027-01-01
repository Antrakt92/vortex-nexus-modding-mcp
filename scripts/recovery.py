"""Verify source recovery inputs and prepare local configuration without credentials."""
from __future__ import annotations
import argparse
import errno
import hashlib
import json
import ntpath
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SOURCE_MANIFEST = 'recovery-manifest.json'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def relative(value):
    if not isinstance(value, str):
        raise ValueError('Unsafe recovery path')
    parts = value.split('/')
    for part in parts:
        if (not part or part.endswith(('.', ' ')) or any(c in '\\:<>"|?*' or ord(c) < 32 for c in part)
                or (ntpath.isreserved(part) if hasattr(ntpath, 'isreserved') else PureWindowsPath(part).is_reserved())):
            raise ValueError('Unsafe recovery path')
    return PurePosixPath(*parts)


def add_portable_path(parts, files, directories, conflict):
    key = tuple(ntpath.normcase(part) for part in parts)
    parents = {key[:length]: parts[:length] for length in range(1, len(parts))}
    if (key in files or key in directories or files.intersection(parents)
            or any(parent in directories and directories[parent] != spelling
                   for parent, spelling in parents.items())):
        raise ValueError(f"{conflict}: {'/'.join(parts)}")
    files.add(key)
    directories.update(parents)


def no_links(path):
    for p in (*reversed(path.parents), path):
        # exists() follows links and hides dangling reparse points.
        try:
            info = p.lstat()
        except FileNotFoundError:
            continue
        except NotADirectoryError as error:
            raise ValueError('Recovery parent is not a directory') from error
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Recovery through reparse paths is refused')
        if p != path and not stat.S_ISDIR(info.st_mode):
            raise ValueError('Recovery parent is not a directory')


def absolute(value):
    p = Path(value).expanduser()
    if not p.is_absolute():
        raise ValueError('Choose an absolute path')
    no_links(p)
    return p.resolve()


def _read_inventory(path):
    def unique_keys(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError('Duplicate JSON key in ' + path.name)
        return obj

    no_links(path)
    data = path.read_bytes()
    return data, json.loads(data.decode('utf-8'), object_pairs_hook=unique_keys)


def read_inventory(path):
    return _read_inventory(path)[1]


def source_file(root, name):
    """Match a reviewed relative name against an ordinary file under the resolved root."""
    path = root / name
    no_links(path)
    if not path.is_file():
        raise ValueError('Expected ordinary source file: ' + name)
    resolved = path.resolve(strict=True)
    # Windows Path equality ignores case. Compare the actual spelling of every component.
    if not resolved.is_relative_to(root) or resolved.relative_to(root).as_posix() != name:
        raise ValueError('Source path mismatch: ' + name)
    return resolved


def verified_sources(root):
    """Yield the checked source bytes and the exact manifest that pinned them in ZIP order."""
    root = absolute(root.absolute())
    raw_manifest, manifest = _read_inventory(root / SOURCE_MANIFEST)
    if (not isinstance(manifest, dict) or set(manifest) != {'schema', 'digest', 'files'}
            or type(manifest['schema']) is not int or manifest['schema'] != 1
            or manifest['digest'] != 'SHA-256 after CRLF-to-LF normalization'
            or not isinstance(manifest['files'], list) or not manifest['files']):
        raise ValueError('Invalid or unsupported recovery manifest')
    files, directories = set(), {}
    add_portable_path((SOURCE_MANIFEST,), files, directories, 'Conflicting recovery input paths')
    entries = {SOURCE_MANIFEST: None}
    for row in manifest['files']:
        if (not isinstance(row, dict) or set(row) != {'path', 'sha256_lf'}
                or not isinstance(row['path'], str)
                or not isinstance(row['sha256_lf'], str)
                or not re.fullmatch(r'[a-f0-9]{64}', row['sha256_lf'])):
            raise ValueError('Invalid recovery manifest file entry')
        rel = relative(row['path'])
        add_portable_path(rel.parts, files, directories, 'Conflicting recovery input paths')
        entries[rel.as_posix()] = row['sha256_lf']

    for name, pin in sorted(entries.items()):
        p = source_file(root, name)
        if name == SOURCE_MANIFEST:
            yield name, raw_manifest
            continue
        data = p.read_bytes()
        if digest(data.replace(b'\r\n', b'\n')) != pin:
            raise ValueError('Recovery source differs: ' + name)
        yield name, data


def verify(root=ROOT):
    count = sum(1 for name, _ in verified_sources(root) if name != SOURCE_MANIFEST)
    return {'verified_files': count, 'integrity_verified': True}


def file_matches(path, expected):
    if not path.is_file():
        return False
    with path.open('rb') as existing:
        return existing.read(len(expected) + 1) == expected


def write_matching(path, data, apply):
    no_links(path)
    if path.exists():
        if not file_matches(path, data):
            raise ValueError('Existing file differs; refusing overwrite: ' + str(path))
        return 'unchanged'
    if apply:
        path.parent.mkdir(parents=True, exist_ok=True)
        no_links(path)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(prefix='.recovery-', dir=path.parent, delete=False) as out:
                temporary = Path(out.name)
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            no_links(path)
            # Both publication paths refuse to replace a newly created destination.
            if os.name == 'nt':
                temporary.rename(path)
            else:
                os.link(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    return 'created' if apply else 'would_create'


def configure(workspace, apply=False, source=ROOT):
    workspace = absolute(workspace)
    # Client-local environment only. No global environment, bearer or API key.
    value = {'mcpServers': {'vortex': {'command': 'node',
             'args': [str(source / 'tools/modding/vortex-agent/bridge.mjs')],
             'env': {'NEXUS_WORKSPACE': str(workspace),
                     'NEXUS_CONTEXT_ROOT': str(workspace / 'local-state/upstream-sources')}}}}
    data = (json.dumps(value, indent=2) + '\n').encode()
    target = workspace / 'local-state/nexus-tools-recovery/client-template.json'
    status = write_matching(target, data, apply)
    return {'mode': 'apply' if apply else 'plan', 'configuration': status, 'path': str(target),
            'client_configuration_modified': False, 'credentials_created': False}


def restore_skills(snapshot, destination, apply=False):
    snapshot, destination = absolute(snapshot), absolute(destination)
    manifest = read_inventory(snapshot / 'manifest.json')
    if not isinstance(manifest, dict) or not isinstance(manifest.get('skills'), list):
        raise ValueError('Invalid skill snapshot inventory')
    plan = []
    files, directories = set(), {}
    for row in manifest['skills']:
        if not isinstance(row, dict) or not isinstance(row.get('path'), str) or not isinstance(row.get('sha256'), str):
            raise ValueError('Invalid skill snapshot entry')
        rel = relative(row['path'])
        if rel.parts[0] != 'skills' or len(rel.parts) < 3:
            raise ValueError('Unexpected skill snapshot scope')
        add_portable_path(rel.parts[1:], files, directories, 'Conflicting skill snapshot paths')
        src = snapshot / rel
        no_links(src)
        data = src.read_bytes()
        if digest(data) != row['sha256']:
            raise ValueError('Private skill snapshot changed')
        target = destination.joinpath(*rel.parts[1:])
        no_links(target)
        # Validate every destination before creating even one file.
        write_matching(target, data, False)
        plan.append((target, data))
    for target, data in plan:
        write_matching(target, data, apply)
    return {'mode': 'apply' if apply else 'plan', 'skills_files': len(plan),
            'unrelated_files_preserved': True}


def run_git(args, cwd=None):
    command = ['git', '-c', 'core.longpaths=true'] if os.name == 'nt' else ['git']
    return subprocess.check_output([*command, *map(str, args)], cwd=cwd, stderr=subprocess.PIPE,
                                   encoding='utf-8', timeout=120).strip()


def tracked_changes(checkout):
    return run_git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'], checkout)


def bundle_size(row):
    size = row.get('bytes')
    if type(size) is not int or not 0 < size < sys.maxsize:
        raise ValueError('Invalid recovery bundle size pin')
    return size


def verify_bundle(bundle, row):
    size = bundle_size(row)
    no_links(bundle)
    if not bundle.is_file():
        raise ValueError('Missing supplied recovery bundle: ' + bundle.name)
    if bundle.stat().st_size != size:
        raise ValueError('Recovery bundle changed: ' + bundle.name)
    with bundle.open('rb') as stream:
        data = stream.read(size + 1)
    if len(data) != size or digest(data) != row['sha256']:
        raise ValueError('Recovery bundle changed: ' + bundle.name)
    return data


def directory_identity(path):
    no_links(path)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or not info.st_ino:
        raise ValueError('Recovery directory identity unavailable')
    return info.st_dev, info.st_ino, getattr(info, 'st_birthtime_ns', None)


def publish_checkout(source, target):
    if os.name == 'nt':
        source.rename(target)
        return
    import ctypes

    libc = ctypes.CDLL(None, use_errno=True)
    # POSIX rename can replace a competing empty directory. Require a native
    # no-replace operation so the verified checkout is still published atomically.
    if sys.platform.startswith('linux') and hasattr(libc, 'renameat2'):
        rename = libc.renameat2
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        args = (-100, os.fsencode(source), -100, os.fsencode(target), 1)  # AT_FDCWD, RENAME_NOREPLACE
    elif sys.platform == 'darwin' and hasattr(libc, 'renamex_np'):
        rename = libc.renamex_np
        rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        args = (os.fsencode(source), os.fsencode(target), 4)  # RENAME_EXCL
    else:
        raise OSError(errno.ENOTSUP, 'Atomic no-replace recovery publication is unavailable', target)
    rename.restype = ctypes.c_int
    if rename(*args) != 0:
        code = ctypes.get_errno()
        if code in {errno.ENOSYS, errno.ENOTSUP, errno.EINVAL}:
            raise OSError(errno.ENOTSUP, 'Filesystem does not support atomic no-replace recovery publication', target)
        raise OSError(code, os.strerror(code), target)


def fetch_sources(workspace, archive_dir=None, apply=False):
    workspace = absolute(workspace)
    lock = read_inventory(ROOT / 'source-lock.json')
    if not isinstance(lock, dict) or not isinstance(lock.get('upstreams'), list) or not lock['upstreams']:
        raise ValueError('Invalid source recovery inventory')
    results, pending = [], []
    archive_root = None
    checkout_names, bundle_names = set(), set()
    for row in lock['upstreams']:
        if not isinstance(row, dict):
            raise ValueError('Invalid source recovery entry')
        name = relative(row.get('name')).as_posix()
        if '/' in name:
            raise ValueError('Invalid upstream name')
        bundle_name = relative(row.get('bundle')).as_posix()
        if '/' in bundle_name:
            raise ValueError('Invalid recovery bundle name')
        # Plan for case-insensitive destinations even on a case-sensitive host.
        for value, seen in ((name, checkout_names), (bundle_name, bundle_names)):
            key = ntpath.normcase(value)
            if key in seen:
                raise ValueError('Conflicting recovery destinations: ' + value)
            seen.add(key)
        if not isinstance(row.get('commit'), str) or not re.fullmatch(r'[a-f0-9]{40}', row['commit']):
            raise ValueError('Invalid upstream commit pin')
        target = workspace / 'local-state/upstream-sources' / name
        no_links(target)
        if target.exists():
            if Path(run_git(['rev-parse', '--show-toplevel'], target)).resolve() != target.resolve():
                raise ValueError('Existing upstream checkout root differs: ' + name)
            if run_git(['rev-parse', 'HEAD'], target) != row['commit'] or tracked_changes(target):
                raise ValueError('Existing upstream checkout differs: ' + name)
            results.append({'name': name, 'state': 'already_verified'})
            continue
        result = {'name': name, 'state': 'would_restore'}
        results.append(result)
        size = bundle_size(row)
        if not isinstance(row.get('sha256'), str) or not re.fullmatch(r'[a-f0-9]{64}', row['sha256']):
            raise ValueError('Invalid recovery bundle hash pin')
        if archive_dir is not None:
            if archive_root is None:
                archive_root = absolute(archive_dir)
            bundle = archive_root / bundle_name
        else:
            bundle = workspace / 'local-state/recovery-downloads' / bundle_name
            no_links(bundle)
        url = None
        if archive_dir is not None or bundle.exists():
            verify_bundle(bundle, row)
            result['bundle_verification'] = 'size_and_sha256'
        else:
            url = row.get('url')
            if not isinstance(url, str) or not re.fullmatch(
                    r'https://github\.com/Antrakt92/(?:vortex-nexus-modding-mcp|Nexus-Modding-Tools)'
                    r'/releases/download/(?!\.{1,2}/)[A-Za-z0-9._+@~-]+/(?!\.{1,2}$)[A-Za-z0-9._+@~-]+', url):
                raise ValueError('Unexpected recovery download origin')
        pending.append((row, target, bundle, result, url, size))

    report = {'mode': 'apply' if apply else 'plan', 'sources': results,
              'vortex_restarted': False, 'credentials_included': False}
    if not apply:
        return report

    # Recheck the reviewed inputs at use. Losing a reviewed cache file
    # must not silently turn an offline restore into a download.
    for row, target, bundle, result, url, size in pending:
        no_links(bundle)
        if url is not None and not bundle.exists():
            bundle.parent.mkdir(parents=True, exist_ok=True)
            with urllib.request.urlopen(url, timeout=90) as response:
                data = response.read(size + 1)
            if len(data) != size or digest(data) != row['sha256']:
                raise ValueError('Recovery download failed size/hash verification')
            write_matching(bundle, data, True)
            del data
        verified = verify_bundle(bundle, row)
        # Publish a checkout only after verification, so failed Git operations
        # cannot strand an incomplete repository at the final recovery path.
        no_links(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        parent_pin = directory_identity(target.parent)
        private = Path(tempfile.mkdtemp(prefix='source-restore-', dir=target.parent))
        private_pin = directory_identity(private)

        def verify_parents():
            if directory_identity(target.parent) != parent_pin or directory_identity(private) != private_pin:
                raise ValueError('Recovery publication parent changed')

        def retry_readonly(remove, name, error):
            if os.name != 'nt' or remove is not os.unlink or not isinstance(error[1], PermissionError):
                raise error[1]
            leaf = Path(name)
            verify_parents()
            no_links(leaf)
            info = leaf.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & stat.S_IWRITE:
                raise error[1]
            leaf.chmod(info.st_mode | stat.S_IWRITE)
            remove(leaf)

        action_error = None
        try:
            verify_parents()
            frozen = private / 'verified.bundle'
            if write_matching(frozen, verified, True) != 'created':
                raise ValueError('Private recovery bundle already exists')
            candidate = private / 'checkout'
            candidate.mkdir()
            candidate_pin = directory_identity(candidate)
            run_git(['init', '--quiet'], candidate)
            no_links(frozen)
            if not file_matches(frozen, verified):
                raise ValueError('Private recovery bundle changed before fetch')
            del verified
            run_git(['fetch', '--quiet', '--no-tags', frozen, 'HEAD'], candidate)
            run_git(['checkout', '--quiet', '--detach', row['commit']], candidate)
            if run_git(['rev-parse', 'HEAD'], candidate) != row['commit']:
                raise ValueError('Recovered upstream commit mismatch')
            verify_parents()
            if tracked_changes(candidate):
                raise ValueError('Recovered upstream checkout differs: ' + row['name'])
            verify_parents()
            no_links(target)
            if directory_identity(candidate) != candidate_pin:
                raise ValueError('Prepared recovery checkout changed')
            publish_checkout(candidate, target)
            verify_parents()
            if directory_identity(target) != candidate_pin:
                raise ValueError('Recovered checkout publication could not be verified')
        except BaseException as error:
            action_error = error
            raise
        finally:
            try:
                # Leave a changed or displaced staging directory untouched.
                verify_parents()
                shutil.rmtree(private, onerror=retry_readonly)
            except (OSError, ValueError) as cleanup_error:
                if action_error is None:
                    raise RuntimeError('Source recovery cleanup uncertain; inspect the published checkout and staging') from cleanup_error
                action_error.add_note('Private source recovery cleanup failed: ' + str(cleanup_error))
        if directory_identity(target.parent) != parent_pin or directory_identity(target) != candidate_pin:
            raise ValueError('Recovered checkout publication could not be verified')
        result['state'] = 'restored'
    return report


def main():
    options = {'verify': set(), 'configure': {'workspace', 'apply'},
               'sources': {'workspace', 'apply', 'archive_dir'}, 'skills': {'snapshot', 'skills_home', 'apply'}}
    p = argparse.ArgumentParser(description=__doc__, argument_default=argparse.SUPPRESS, allow_abbrev=False)
    p.add_argument('command', choices=options)
    p.add_argument('--workspace')
    p.add_argument('--apply', action='store_true')
    p.add_argument('--archive-dir')
    p.add_argument('--snapshot')
    p.add_argument('--skills-home')
    args = p.parse_args()
    for option in sorted(vars(args).keys() - {'command'} - options[args.command]):
        p.error('--' + option.replace('_', '-') + ' is not supported for ' + args.command)
    apply = getattr(args, 'apply', False)
    workspace = getattr(args, 'workspace', os.environ.get('NEXUS_WORKSPACE', str(ROOT)))
    if args.command == 'verify':
        result = verify()
    elif args.command == 'configure':
        result = configure(workspace, apply)
    elif args.command == 'sources':
        result = fetch_sources(workspace, getattr(args, 'archive_dir', None), apply)
    else:
        if not getattr(args, 'snapshot', None) or not getattr(args, 'skills_home', None):
            p.error('skills requires --snapshot and --skills-home')
        result = restore_skills(args.snapshot, args.skills_home, apply)
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
