import importlib.util
import io
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('recovery', Path(__file__).resolve().parents[1] / 'scripts/recovery.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


def source_rows(data):
    return [{'name': name, 'bundle': name + '.bundle', 'bytes': len(data),
             'commit': 'a' * 40, 'sha256': r.digest(data),
             'url': 'https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/download/test/' + name}
            for name in ('first', 'second')]


class RecoveryTests(unittest.TestCase):
    def test_unusable_skill_inventory_cannot_report_successful_empty_restore(self):
        with tempfile.TemporaryDirectory() as tmp:
            snapshot = Path(tmp)
            dest = snapshot / 'destination'
            for data in [None, {}, {'skills': {}}, {'skills': ''}, {'skills': None},
                         {'skills': [None]}, {'skills': [{}]}, {'skills': [{'path': 'skills/example/file'}]}]:
                (snapshot / 'manifest.json').write_text(json.dumps(data))
                for apply in (False, True):
                    with self.subTest(data=data, apply=apply), self.assertRaisesRegex(ValueError, 'skill snapshot'):
                        r.restore_skills(snapshot, dest, apply)
                    self.assertFalse(dest.exists())

    def test_interrupted_recovery_write_can_be_retried(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'template.json'
            with mock.patch('os.fsync', side_effect=OSError('interrupted write')):
                with self.assertRaisesRegex(OSError, 'interrupted write'):
                    r.write_matching(target, b'complete content', True)
            self.assertEqual(list(Path(tmp).iterdir()), [])
            self.assertEqual(r.write_matching(target, b'complete content', True), 'created')
            self.assertEqual(target.read_bytes(), b'complete content')

    def test_recovery_preserves_a_destination_created_before_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'template.json'
            owner, method = (Path, 'rename') if os.name == 'nt' else (os, 'link')
            publish = getattr(owner, method)

            def concurrent_create(source, destination):
                destination.write_bytes(b'concurrent content')
                return publish(source, destination)

            with mock.patch.object(owner, method, new=concurrent_create):
                with self.assertRaises(FileExistsError):
                    r.write_matching(target, b'recovery content', True)
            self.assertEqual(target.read_bytes(), b'concurrent content')
            self.assertEqual(list(Path(tmp).iterdir()), [target])

    def test_configuration_check_reads_at_most_the_expected_bytes_plus_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'template.json'
            path.write_bytes(b'known' + b'extra' * 10000)
            stream = mock.Mock(wraps=io.BytesIO(path.read_bytes()))
            stream.__enter__ = mock.Mock(return_value=stream)
            stream.__exit__ = mock.Mock(return_value=False)
            with mock.patch.object(Path, 'open', return_value=stream):
                with self.assertRaisesRegex(ValueError, 'Existing file differs'):
                    r.write_matching(path, b'known', False)
            stream.read.assert_called_once_with(6)

    def test_recovery_downloads_accept_renamed_and_previous_release_origins(self):
        for repository in ['vortex-nexus-modding-mcp', 'Nexus-Modding-Tools']:
            with self.subTest(repository=repository), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp); source = root / 'source'; source.mkdir()
                data = b'synthetic pinned bundle'; commit = 'a' * 40
                url = f'https://github.com/Antrakt92/{repository}/releases/download/test/source.bundle'
                row = {'name': 'fixture', 'bundle': 'source.bundle', 'bytes': len(data),
                       'sha256': r.digest(data), 'commit': commit, 'url': url}
                (source / 'source-lock.json').write_text(json.dumps({'upstreams': [row]}))
                with mock.patch.object(r, 'ROOT', source), \
                     mock.patch.object(r.urllib.request, 'urlopen', return_value=io.BytesIO(data)) as fetch, \
                     mock.patch.object(r, 'run_git', side_effect=lambda args, cwd: '' if 'status' in args else commit):
                    result = r.fetch_sources(root / 'workspace', apply=True)
                self.assertEqual(result['sources'][0]['state'], 'restored')
                fetch.assert_called_once_with(url, timeout=90)

    def test_recovery_repository_lookalikes_fail_before_network(self):
        for prefix in ['https://github.com/Antrakt92/vortex-nexus-modding-mcp-extra/',
                       'https://github.com/Other/vortex-nexus-modding-mcp/',
                       'https://github.com.evil.invalid/Antrakt92/vortex-nexus-modding-mcp/']:
            with self.subTest(prefix=prefix), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp); source = root / 'source'; source.mkdir()
                row = {'name': 'fixture', 'bundle': 'source.bundle', 'bytes': 1,
                       'sha256': 'a' * 64, 'commit': 'b' * 40,
                       'url': prefix + 'releases/download/test/source.bundle'}
                (source / 'source-lock.json').write_text(json.dumps({'upstreams': [row]}))
                with mock.patch.object(r, 'ROOT', source), \
                     mock.patch.object(r.urllib.request, 'urlopen') as fetch:
                    with self.assertRaisesRegex(ValueError, 'download origin'):
                        r.fetch_sources(root / 'workspace', apply=True)
                fetch.assert_not_called()

    def test_explicit_bundles_are_preflighted_without_writes_or_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive, workspace = root / 'bundles', root / 'workspace'
            archive.mkdir()
            data = b'pinned bundle'
            rows = source_rows(data)
            (root / 'source-lock.json').write_text(json.dumps({'upstreams': rows}))
            (archive / 'first.bundle').write_bytes(data)
            second = archive / 'second.bundle'
            with mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'run_git') as git, \
                 mock.patch.object(r.urllib.request, 'urlopen') as fetch:
                for apply in (False, True):
                    with self.assertRaisesRegex(ValueError, 'Missing supplied recovery bundle: second.bundle'):
                        r.fetch_sources(workspace, archive, apply=apply)
                    self.assertFalse(workspace.exists(), 'first bundle must not be restored before preflight completes')
                for invalid in (data[:-1], b'x' * len(data)):
                    second.write_bytes(invalid)
                    with self.assertRaisesRegex(ValueError, 'Recovery bundle changed: second.bundle'):
                        r.fetch_sources(workspace, archive)
                second.write_bytes(data)
                supplied = r.fetch_sources(workspace, archive)
                self.assertEqual([row['bundle_verification'] for row in supplied['sources']], ['size_and_sha256'] * 2)
                self.assertEqual([row['state'] for row in supplied['sources']], ['would_restore'] * 2)
                ordinary = r.fetch_sources(workspace)
                self.assertTrue(all('bundle_verification' not in row for row in ordinary['sources']))
                git.assert_not_called()
                fetch.assert_not_called()
            self.assertFalse(workspace.exists())

    def test_default_cache_is_checked_as_a_batch_before_downloading_or_restoring(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            workspace = root / 'workspace'
            cache = workspace / 'local-state/recovery-downloads'
            cache.mkdir(parents=True)
            data = b'fixture'
            rows = source_rows(data)
            (root / 'source-lock.json').write_text(json.dumps({'upstreams': rows}))
            second = cache / 'second.bundle'
            second.write_bytes(b'changed')
            with mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'run_git', return_value='a' * 40) as git, \
                 mock.patch.object(r.urllib.request, 'urlopen', return_value=io.BytesIO(data)) as fetch:
                for apply in (True, False):
                    with self.assertRaisesRegex(ValueError, 'Recovery bundle changed: second.bundle'):
                        r.fetch_sources(workspace, apply=apply)
                    fetch.assert_not_called()
                    git.assert_not_called()
                second.write_bytes(data)
                result = r.fetch_sources(workspace)
                self.assertNotIn('bundle_verification', result['sources'][0])
                self.assertEqual(result['sources'][1]['bundle_verification'], 'size_and_sha256')
                self.assertEqual(list(cache.iterdir()), [second])
                self.assertFalse((workspace / 'local-state/upstream-sources').exists())

    def test_ambiguous_source_lock_rejected_before_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = b'source'
            first = {'name': 'one', 'bundle': 'one.bundle', 'commit': 'a' * 40,
                     'bytes': len(data), 'sha256': r.digest(data)}
            for key, alias in [('name', 'ONE'), ('bundle', 'ONE.bundle')]:
                second = {**first, 'name': 'two', 'bundle': 'two.bundle', key: alias}
                (root / 'source-lock.json').write_text(json.dumps({'upstreams': [first, second]}))
                for row in [first, second]:
                    (root / row['bundle']).write_bytes(data)
                with self.subTest(key=key), mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'run_git') as git:
                    for apply in (False, True):
                        with self.assertRaisesRegex(ValueError, 'Conflicting recovery'):
                            r.fetch_sources(root / 'workspace', root, apply)
                    git.assert_not_called()
                    self.assertFalse((root / 'workspace').exists())

    def test_missing_cache_after_preflight_does_not_trigger_a_download(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bundle = root / 'local-state/recovery-downloads/source.bundle'
            bundle.parent.mkdir(parents=True)
            data = b'fixture'
            bundle.write_bytes(data)
            row = {'name': 'fixture', 'bundle': bundle.name, 'bytes': len(data),
                   'commit': 'a' * 40, 'sha256': r.digest(data)}
            (root / 'source-lock.json').write_text(json.dumps({'upstreams': [row]}))
            verify = r.verify_bundle

            def disappear(path, pin):
                verified = verify(path, pin)
                path.rename(root / 'displaced.bundle')
                return verified

            with mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'verify_bundle', side_effect=disappear), \
                 mock.patch.object(r.urllib.request, 'urlopen') as fetch:
                with self.assertRaisesRegex(ValueError, 'Missing supplied recovery bundle'):
                    r.fetch_sources(root, apply=True)
                fetch.assert_not_called()

    def test_unusable_later_download_pin_stops_before_the_first_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = b'source'
            first, second = source_rows(data)
            for key, invalid in [('bytes', False), ('sha256', 'missing'), ('commit', ''), ('url', None)]:
                (root / 'source-lock.json').write_text(json.dumps({'upstreams': [first, {**second, key: invalid}]}))
                with self.subTest(key=key), mock.patch.object(r, 'ROOT', root), \
                     mock.patch.object(r.urllib.request, 'urlopen', return_value=io.BytesIO(data)) as fetch, \
                     mock.patch.object(r, 'run_git', return_value=first['commit']) as git:
                    with self.assertRaises(ValueError):
                        r.fetch_sources(root / key, apply=True)
                    fetch.assert_not_called()
                    git.assert_not_called()
                    self.assertFalse((root / key).exists())

    def test_later_release_url_requires_a_tag_and_asset_before_any_effect(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = b'source'
            first, second = source_rows(data)
            prefix = first['url'].rsplit('/', 2)[0] + '/'
            for suffix in ['', 'tag', '/asset', 'tag/', 'tag/extra/asset', 'tag/a b', 't\rag/asset',
                           'tag/asset\n', 'tag/asset\x7f', 'tag/../asset', 'tag/asset?query']:
                invalid = {**second, 'url': prefix + suffix}
                (root / 'source-lock.json').write_text(json.dumps({'upstreams': [first, invalid]}))
                with self.subTest(suffix=suffix), mock.patch.object(r, 'ROOT', root), \
                     mock.patch.object(r.urllib.request, 'urlopen') as fetch, mock.patch.object(r, 'run_git') as git:
                    for apply in (False, True):
                        with self.assertRaisesRegex(ValueError, 'download origin'):
                            r.fetch_sources(root / 'workspace', apply=apply)
                    fetch.assert_not_called()
                    git.assert_not_called()
                    self.assertFalse((root / 'workspace').exists())

    def test_recovery_documents_reject_duplicate_keys_at_every_level(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = b'code'
            (root / 'code.py').write_bytes(data)
            manifest = {'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization',
                        'files': [{'path': 'code.py', 'sha256_lf': r.digest(data)}]}
            for key in ['files', 'sha256_lf']:
                duplicate = json.dumps(manifest).replace(f'"{key}":', f'"{key}": null, "{key}":')
                (root / 'recovery-manifest.json').write_text(duplicate)
                with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Duplicate'):
                    r.verify(root)
            lock = json.dumps({'upstreams': source_rows(data)}).replace('"commit":', '"commit": "", "commit":')
            (root / 'source-lock.json').write_text(lock)
            with mock.patch.object(r, 'ROOT', root), self.assertRaisesRegex(ValueError, 'Duplicate'):
                r.fetch_sources(root / 'workspace')
            (root / 'manifest.json').write_text('{"skills": null, "skills": []}')
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                r.restore_skills(root, root / 'output', True)
            self.assertFalse((root / 'output').exists())

    def test_apply_requires_the_full_cli_option(self):
        with mock.patch.object(sys, 'argv', ['recovery.py', 'configure', '--ap']), \
             mock.patch.object(sys, 'stderr', new_callable=io.StringIO), \
             mock.patch.object(r, 'configure', return_value={}) as configure:
            with self.assertRaises(SystemExit) as result:
                r.main()
            self.assertEqual(result.exception.code, 2)
            configure.assert_not_called()

    def test_unused_cli_options_refuse_before_any_operation(self):
        for arguments in (['verify', '--workspace', 'elsewhere'], ['verify', '--apply'],
                          ['configure', '--archive-dir', 'bundles'], ['sources', '--snapshot', 'snapshot'],
                          ['skills', '--workspace', 'elsewhere', '--snapshot', 'snapshot', '--skills-home', 'skills']):
            with self.subTest(arguments=arguments), mock.patch.object(sys, 'argv', ['recovery.py', *arguments]), \
                 mock.patch.object(sys, 'stderr', new_callable=io.StringIO) as errors, \
                 mock.patch.multiple(r, verify=mock.DEFAULT, configure=mock.DEFAULT, fetch_sources=mock.DEFAULT,
                                     restore_skills=mock.DEFAULT) as operations:
                with self.assertRaises(SystemExit) as result:
                    r.main()
                self.assertEqual(result.exception.code, 2)
                self.assertIn('is not supported for ' + arguments[0], errors.getvalue())
                for operation in operations.values():
                    operation.assert_not_called()

    def make_symlink(self, link, target, directory=False):
        try:
            link.symlink_to(target, target_is_directory=directory)
        except OSError as error:
            self.skipTest('Symlink creation unavailable: ' + str(error))

    def test_dangling_output_symlink_does_not_create_outside_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outside = root / 'outside.txt'
            link = root / 'output.txt'
            self.make_symlink(link, outside)
            with self.assertRaisesRegex(ValueError, 'reparse'):
                r.write_matching(link, b'private skill content', True)
            self.assertFalse(outside.exists())

    def test_dangling_workspace_symlink_is_not_resolved_for_configuration(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outside = root / 'outside-workspace'
            link = root / 'workspace'
            self.make_symlink(link, outside, directory=True)
            with self.assertRaisesRegex(ValueError, 'reparse'):
                r.configure(link, True)
            self.assertFalse(outside.exists())

    def test_plan_creates_nothing_then_apply_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'workspace with spaces'
            self.assertEqual(r.configure(target)['mode'], 'plan')
            self.assertFalse(target.exists())
            self.assertEqual(r.configure(target, True)['configuration'], 'created')
            self.assertEqual(r.configure(target, True)['configuration'], 'unchanged')

    def test_changed_config_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp)
            result = r.configure(target, True)
            path = Path(result['path'])
            path.write_text('unrelated existing content')
            with self.assertRaises(ValueError):
                r.configure(target, True)
            self.assertEqual(path.read_text(), 'unrelated existing content')

    def test_manifest_verifies_lf_or_crlf_and_rejects_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'code.py').write_bytes(b'first\r\nsecond\r\n')
            manifest = {'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization',
                        'files': [{'path': 'code.py', 'sha256_lf': hashlib.sha256(b'first\nsecond\n').hexdigest()}]}
            (root / 'recovery-manifest.json').write_text(json.dumps(manifest))
            self.assertEqual(r.verify(root)['verified_files'], 1)
            (root / 'code.py').write_text('modified')
            with self.assertRaises(ValueError):
                r.verify(root)

    def test_manifest_requires_supported_schema_and_nonempty_file_inventory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            valid = {'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization',
                     'files': [{'path': 'code.py', 'sha256_lf': r.digest(b'code')}]}
            (root / 'code.py').write_bytes(b'code')
            variants = [None, [], {}, {'files': []}, {**valid, 'schema': True},
                        {**valid, 'schema': 2}, {**valid, 'digest': 'different algorithm'},
                        {**valid, 'files': []}, {**valid, 'files': {}},
                        {**valid, 'unexpected': True}]
            for manifest in variants:
                with self.subTest(manifest=manifest):
                    (root / 'recovery-manifest.json').write_text(json.dumps(manifest))
                    with self.assertRaisesRegex(ValueError, 'manifest'):
                        r.verify(root)

    def test_manifest_rows_have_exact_fields_and_lowercase_sha256_pins(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'code.py').write_bytes(b'code')
            good = {'path': 'code.py', 'sha256_lf': r.digest(b'code')}
            rows = [None, [], {}, {**good, 'extra': 1},
                    {**good, 'path': 1}, {**good, 'sha256_lf': None},
                    {**good, 'sha256_lf': 'a' * 63},
                    {**good, 'sha256_lf': good['sha256_lf'].upper()}]
            for row in rows:
                with self.subTest(row=row):
                    manifest = {'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization', 'files': [row]}
                    (root / 'recovery-manifest.json').write_text(json.dumps(manifest))
                    with self.assertRaisesRegex(ValueError, 'manifest'):
                        r.verify(root)

    def test_source_inventory_reserves_the_manifest_name_and_its_windows_aliases(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ['recovery-manifest.json', 'RECOVERY-MANIFEST.JSON', 'Recovery-Manifest.json/code.py']:
                with self.subTest(name=name):
                    manifest = {'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization',
                                'files': [{'path': name, 'sha256_lf': '0' * 64}]}
                    (root / 'recovery-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
                    with self.assertRaisesRegex(ValueError, 'Conflicting recovery input paths'):
                        r.verify(root)

    def test_path_escape_rejected(self):
        for value in ['../outside', '/absolute', 'C:/absolute', 'a\\b', 'a/../b', 'a//b', 'a:stream',
                      'a/CON.txt', 'a/COM1.log', 'a/trailing.', 'a/trailing ', 'a/?', 'a/.. ']:
            with self.assertRaises(ValueError):
                r.relative(value)

    def test_source_bundle_name_cannot_escape_the_supplied_archive_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = root / 'archives'; archive.mkdir()
            outside = root / 'outside.bundle'; outside.write_bytes(b'fixture')
            lock = {'upstreams': [{'name': 'fixture', 'bundle': '../outside.bundle',
                                  'bytes': 7, 'sha256': r.digest(b'fixture'), 'commit': 'fixture'}]}
            (root / 'source-lock.json').write_text(json.dumps(lock))
            workspace = root / 'workspace'
            with mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'run_git') as git:
                with self.assertRaisesRegex(ValueError, 'recovery path'):
                    r.fetch_sources(workspace, archive, True)
                git.assert_not_called()
            self.assertFalse(workspace.exists())

    def test_git_fetch_consumes_the_verified_bytes_after_archive_path_changes(self):
        commit = 'a' * 40
        cases = [(commit, '', None), ('b' * 40, '', 'Recovered upstream commit mismatch'),
                 (commit, ' M code.py', 'Recovered upstream checkout differs')]
        for head, changes, error in cases:
            with self.subTest(head=head, changes=changes), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                archive = root / 'archives'
                archive.mkdir()
                bundle = archive / 'source.bundle'
                original, newer = b'original own bundle', b'newer own bundle'
                bundle.write_bytes(original)
                (root / 'source-lock.json').write_text(json.dumps({'upstreams': [{
                    'name': 'fixture', 'bundle': bundle.name, 'commit': commit,
                    'bytes': len(original), 'sha256': r.digest(original)}]}))
                workspace = root / 'workspace'
                fetched = []

                def git(args, cwd=None):
                    if 'status' in args:
                        return changes
                    if args[0] == 'init':
                        bundle.write_bytes(newer)
                    if args[0] == 'fetch':
                        path = Path(args[-2])
                        fetched.append((path, path.read_bytes()))
                    return head

                with mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'run_git', side_effect=git), \
                        mock.patch.object(r.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')):
                    if error is None:
                        self.assertEqual(r.fetch_sources(workspace, archive, True)['sources'][0]['state'], 'restored')
                    else:
                        with self.assertRaisesRegex(ValueError, error):
                            r.fetch_sources(workspace, archive, True)
                self.assertEqual(len(fetched), 1)
                copied, consumed = fetched[0]
                self.assertEqual(consumed, original)
                self.assertTrue(copied.is_relative_to(workspace))
                self.assertFalse(copied.exists(), 'private bundle snapshot must be retired with its temporary root')
                self.assertEqual(bundle.read_bytes(), newer)
                self.assertEqual((workspace / 'local-state/upstream-sources/fixture').exists(), error is None)

    def test_source_bundle_roundtrip_is_idempotent_and_preserves_modified_checkout(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); source = root / 'source'; source.mkdir()
            archive = root / 'archives'; archive.mkdir()
            hooks = root / 'empty-hooks'; hooks.mkdir()
            r.run_git(['init', '--quiet'], source)
            (source / 'code.py').write_text('original source\n')
            r.run_git(['add', 'code.py'], source)
            r.run_git(['-c', 'user.name=Recovery Test', '-c', 'user.email=recovery@example.invalid',
                       '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + str(hooks),
                       'commit', '--quiet', '-m', 'Fixture source'], source)
            commit = r.run_git(['rev-parse', 'HEAD'], source)
            bundle = archive / 'source.bundle'
            r.run_git(['bundle', 'create', bundle, 'HEAD'], source)
            data = bundle.read_bytes()
            (root / 'source-lock.json').write_text(json.dumps({'upstreams': [{
                'name': 'fixture', 'bundle': bundle.name, 'commit': commit,
                'bytes': len(data), 'sha256': r.digest(data)}]}))
            workspace = root / 'workspace with spaces Юникод'
            with mock.patch.object(r, 'ROOT', root):
                empty_nested = source / 'local-state/upstream-sources/fixture'
                empty_nested.mkdir(parents=True)
                with self.assertRaisesRegex(ValueError, 'checkout root differs'):
                    r.fetch_sources(source, archive, True)
                self.assertEqual(list(empty_nested.iterdir()), [])
                self.assertEqual(r.fetch_sources(workspace, archive)['sources'][0]['state'], 'would_restore')
                self.assertFalse(workspace.exists())
                real_git = r.run_git
                target = workspace / 'local-state/upstream-sources/fixture'
                for failing_command in ['fetch', 'checkout']:
                    def fail_recovery(args, cwd=None):
                        if args[0] == failing_command:
                            raise RuntimeError('Simulated Git failure')
                        return real_git(args, cwd)
                    with self.subTest(command=failing_command), mock.patch.object(r, 'run_git', side_effect=fail_recovery):
                        with self.assertRaisesRegex(RuntimeError, 'Simulated Git failure'):
                            r.fetch_sources(workspace, archive, True)
                    self.assertFalse(target.exists(), 'failed recovery must not occupy the final checkout path')
                    self.assertEqual(list(target.parent.iterdir()), [], 'temporary checkout must be cleaned')

                cleanup_workspace = workspace.with_name('cleanup-failure')
                cleanup_target = cleanup_workspace / 'local-state/upstream-sources/fixture'
                with mock.patch.object(r, 'run_git', side_effect=fail_recovery), \
                        mock.patch.object(r.shutil, 'rmtree', side_effect=ValueError('cleanup identity changed')):
                    with self.assertRaisesRegex(RuntimeError, 'Simulated Git failure') as failure:
                        r.fetch_sources(cleanup_workspace, archive, True)
                self.assertIn('cleanup identity changed', failure.exception.__notes__[0])
                self.assertFalse(cleanup_target.exists())
                retained, = cleanup_target.parent.iterdir()
                self.assertTrue(retained.name.startswith('source-restore-'))

                publish = r.publish_checkout
                identities = []
                def competing_checkout(candidate, destination):
                    self.assertEqual(destination, target)
                    destination.mkdir()
                    identities.append(destination.stat().st_ino)
                    return publish(candidate, destination)
                with mock.patch.object(r, 'publish_checkout', side_effect=competing_checkout):
                    with self.assertRaises(FileExistsError):
                        r.fetch_sources(workspace, archive, True)
                self.assertEqual(list(target.parent.iterdir()), [target])
                self.assertEqual(list(target.iterdir()), [])
                self.assertEqual(target.stat().st_ino, identities[0])
                target.rmdir()

                identity = r.directory_identity
                detached = target.parent / 'displaced-staging'

                def displace_after_publication(directory):
                    observed = identity(directory)
                    if directory == target and not detached.exists():
                        staging, = target.parent.glob('source-restore-*')
                        staging.rename(detached)
                    return observed

                try:
                    raise RuntimeError('unrelated caller error')
                except RuntimeError as caller_error:
                    with mock.patch.object(r, 'directory_identity', side_effect=displace_after_publication):
                        with self.assertRaisesRegex(RuntimeError, 'Source recovery cleanup uncertain'):
                            r.fetch_sources(workspace, archive, True)
                    self.assertFalse(hasattr(caller_error, '__notes__'))
                self.assertEqual((detached / 'verified.bundle').read_bytes(), data)
                self.assertEqual((target / 'code.py').read_bytes().replace(b'\r\n', b'\n'), b'original source\n')
                self.assertEqual(r.fetch_sources(workspace, archive, True)['sources'][0]['state'], 'already_verified')
                self.assertEqual(r.fetch_sources(workspace, archive / 'unused')['sources'][0],
                                 {'name': 'fixture', 'state': 'already_verified'})
                checkout_file = target / 'code.py'
                info = checkout_file.stat()
                os.utime(checkout_file, ns=(info.st_atime_ns, info.st_mtime_ns - 2_000_000_000))
                index = target / '.git/index'
                original_index = index.read_bytes()
                self.assertEqual(r.fetch_sources(workspace, archive)['sources'][0]['state'], 'already_verified')
                self.assertEqual(index.read_bytes(), original_index, 'planning must not refresh the checkout index')
                self.assertEqual(r.run_git(['rev-parse', 'HEAD'], target), commit)
                (target / 'code.py').write_text('keep my modification\n')
                with self.assertRaisesRegex(ValueError, 'Existing upstream checkout differs'):
                    r.fetch_sources(workspace, archive, True)
                self.assertEqual((target / 'code.py').read_text(), 'keep my modification\n')

    def test_posix_checkout_publication_requires_native_no_replace(self):
        source, target = Path('/fixture/prepared'), Path('/fixture/final')
        platform_calls = [
            ('linux', 'renameat2', (-100, os.fsencode(source), -100, os.fsencode(target), 1)),
            ('darwin', 'renamex_np', (os.fsencode(source), os.fsencode(target), 4)),
        ]
        for platform, function, arguments in platform_calls:
            filesystem = mock.Mock(wraps=os)
            filesystem.name = 'posix'
            rename = mock.Mock(return_value=-1)
            libc = type('Library', (), {})()
            setattr(libc, function, rename)
            with self.subTest(platform=platform), mock.patch.object(r, 'os', filesystem), \
                    mock.patch.object(r.sys, 'platform', platform), mock.patch.object(ctypes, 'CDLL', return_value=libc):
                with mock.patch.object(ctypes, 'get_errno', return_value=errno.EEXIST):
                    with self.assertRaises(FileExistsError):
                        r.publish_checkout(source, target)
                rename.assert_called_once_with(*arguments)
                with mock.patch.object(ctypes, 'get_errno', return_value=errno.EINVAL):
                    with self.assertRaisesRegex(OSError, 'does not support atomic no-replace'):
                        r.publish_checkout(source, target)
                filesystem.rename.assert_not_called()

    def test_source_recovery_retains_displaced_staging_if_parent_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = root / 'archives'
            archive.mkdir()
            bundle = archive / 'source.bundle'
            data, commit = b'verified bundle fixture', 'a' * 40
            bundle.write_bytes(data)
            (root / 'source-lock.json').write_text(json.dumps({'upstreams': [{
                'name': 'fixture', 'bundle': bundle.name, 'commit': commit,
                'bytes': len(data), 'sha256': r.digest(data)}]}))
            workspace = root / 'workspace'
            parent = workspace / 'local-state/upstream-sources'
            displaced = parent.with_name('displaced-sources')

            def git(args, cwd=None):
                if args == ['rev-parse', 'HEAD']:
                    parent.rename(displaced)
                    parent.mkdir()
                return commit

            with mock.patch.object(r, 'ROOT', root), mock.patch.object(r, 'run_git', side_effect=git):
                with self.assertRaisesRegex(ValueError, 'Recovery publication parent changed'):
                    r.fetch_sources(workspace, archive, True)
            self.assertEqual(list(parent.iterdir()), [])
            retained, = displaced.iterdir()
            self.assertEqual((retained / 'verified.bundle').read_bytes(), data)
            self.assertTrue((retained / 'checkout').is_dir())

    @unittest.skipUnless(os.name == 'nt', 'Git for Windows long-path behavior')
    def test_source_bundle_restores_long_windows_paths_without_changing_git_configs(self):
        with tempfile.TemporaryDirectory(prefix='recovery-longpaths-') as tmp:
            root = Path(tmp)
            global_config = root / 'empty.gitconfig'
            global_config.write_bytes(b'')
            env = {key: value for key, value in os.environ.items() if not key.upper().startswith('GIT_')}
            env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=str(global_config), GIT_ALLOW_PROTOCOL='file',
                       GIT_CONFIG_COUNT='2', GIT_CONFIG_KEY_0='core.longpaths', GIT_CONFIG_VALUE_0='false',
                       GIT_CONFIG_KEY_1='fetch.unpackLimit', GIT_CONFIG_VALUE_1='1')
            source, archive = root / 'source', root / 'archives'
            source.mkdir()
            archive.mkdir()
            hooks = root / 'empty-hooks'
            hooks.mkdir()
            member = 'source-' + 'a' * 120 + '.txt'
            workspace = root / 'workspace with spaces' / ('deep-' + 'x' * max(1, 130 - len(str(root))))
            target = workspace / 'local-state/upstream-sources/fixture'
            self.assertGreater(len(str(target / member)), 260)
            check_output = r.subprocess.check_output

            def isolated_git(*args, **kwargs):
                return check_output(*args, **kwargs, env=env)

            with mock.patch.object(r.subprocess, 'check_output', new=isolated_git), mock.patch.object(r, 'ROOT', root):
                r.run_git(['init', '--quiet'], source)
                (source / member).write_bytes(b'known fixture bytes\n')
                r.run_git(['add', member], source)
                r.run_git(['-c', 'user.name=Recovery Test', '-c', 'user.email=recovery@example.invalid',
                           '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + str(hooks),
                           'commit', '--quiet', '-m', 'Fixture source'], source)
                commit = r.run_git(['rev-parse', 'HEAD'], source)
                bundle = archive / 'source.bundle'
                r.run_git(['bundle', 'create', bundle, 'HEAD'], source)
                data = bundle.read_bytes()
                (root / 'source-lock.json').write_text(json.dumps({'upstreams': [{
                    'name': 'fixture', 'bundle': bundle.name, 'commit': commit,
                    'bytes': len(data), 'sha256': r.digest(data)}]}))
                self.assertEqual(r.fetch_sources(workspace, archive, True)['sources'][0]['state'], 'restored')
                self.assertEqual((target / member).read_bytes(), b'known fixture bytes\n')
                self.assertEqual(r.fetch_sources(workspace, archive, True)['sources'][0]['state'], 'already_verified')
                self.assertNotIn('core.longpaths', r.run_git(['config', '--local', '--list'], target))
                self.assertEqual(global_config.read_bytes(), b'')

    def test_skill_conflict_preflight_preserves_everything(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); snapshot = root / 'snapshot'; dest = root / 'skills'
            (snapshot / 'skills/example').mkdir(parents=True)
            rows = []
            for name in ['first.md', 'second.md']:
                data = name.encode(); p = snapshot / 'skills/example' / name; p.write_bytes(data)
                rows.append({'path': p.relative_to(snapshot).as_posix(), 'sha256': hashlib.sha256(data).hexdigest()})
            (snapshot / 'manifest.json').write_text(json.dumps({'skills': rows}))
            (dest / 'example').mkdir(parents=True); (dest / 'example/second.md').write_text('existing')
            with self.assertRaises(ValueError):
                r.restore_skills(snapshot, dest, True)
            self.assertFalse((dest / 'example/first.md').exists())
            self.assertEqual((dest / 'example/second.md').read_text(), 'existing')

    def test_skill_restore_refuses_case_aliases_before_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            snapshot, destination = root / 'snapshot', root / 'destination'
            (snapshot / 'skills/example').mkdir(parents=True)
            data = b'example skill'
            (snapshot / 'skills/example/guide.md').write_bytes(data)
            rows = [{'path': f'skills/example/{name}', 'sha256': r.digest(data)}
                    for name in ('guide.md', 'GUIDE.MD')]
            (snapshot / 'manifest.json').write_text(json.dumps({'skills': rows}))
            with self.assertRaisesRegex(ValueError, 'Conflicting skill snapshot paths'):
                r.restore_skills(snapshot, destination, apply=True)
            self.assertFalse(destination.exists())

    def test_source_verify_accepts_normal_parent_traversal_in_caller_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'scripts').mkdir()
            (root / 'example.md').write_bytes(b'checked')
            (root / r.SOURCE_MANIFEST).write_text(json.dumps({
                'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization',
                'files': [{'path': 'example.md', 'sha256_lf': r.digest(b'checked')}]}))
            self.assertEqual(r.verify(root / 'scripts' / '..'), r.verify(root))

    def test_source_verify_refuses_case_aliases_in_shared_parent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = ['docs/guide/first.md', 'docs/Guide/second.md']
            data = b'fixture'
            for name in paths:
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            manifest = {
                'schema': 1, 'digest': 'SHA-256 after CRLF-to-LF normalization',
                'files': [{'path': name, 'sha256_lf': r.digest(data)} for name in paths],
            }
            (root / 'recovery-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Conflicting recovery input paths'):
                r.verify(root)

    def test_skill_restore_refuses_case_aliases_in_shared_parent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            snapshot, destination = root / 'snapshot', root / 'restore'
            data = b'fixture content'
            paths = ['skills/example/templates/first.md', 'skills/example/Templates/second.md']
            for name in paths:
                source = snapshot / name
                source.parent.mkdir(parents=True, exist_ok=True)
                source.write_bytes(data)
            (snapshot / 'manifest.json').write_text(json.dumps({'skills': [
                {'path': name, 'sha256': r.digest(data)} for name in paths]}))
            with self.assertRaisesRegex(ValueError, 'Conflicting skill snapshot paths'):
                r.restore_skills(snapshot, destination, apply=True)
            self.assertFalse(destination.exists())

    def test_skill_parent_file_conflict_is_rejected_before_any_restore(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); snapshot = root / 'snapshot'; dest = root / 'skills'
            (snapshot / 'skills/example/nested').mkdir(parents=True)
            rows = []
            for rel in ['skills/example/first.md', 'skills/example/nested/second.md']:
                data = rel.encode(); (snapshot / rel).write_bytes(data)
                rows.append({'path': rel, 'sha256': r.digest(data)})
            (snapshot / 'manifest.json').write_text(json.dumps({'skills': rows}))
            (dest / 'example').mkdir(parents=True)
            (dest / 'example/nested').write_text('preserve this file')
            with self.assertRaisesRegex(ValueError, 'parent is not a directory'):
                r.restore_skills(snapshot, dest, True)
            self.assertFalse((dest / 'example/first.md').exists())
            self.assertEqual((dest / 'example/nested').read_text(), 'preserve this file')

    def test_skill_manifest_reparse_is_rejected_before_any_restore(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); snapshot = root / 'snapshot'; dest = root / 'skills'
            (snapshot / 'skills/example').mkdir(parents=True)
            data = b'example skill'
            (snapshot / 'skills/example/SKILL.md').write_bytes(data)
            outside_manifest = root / 'outside-manifest.json'
            outside_manifest.write_text(json.dumps({'skills': [
                {'path': 'skills/example/SKILL.md', 'sha256': r.digest(data)}]}))
            self.make_symlink(snapshot / 'manifest.json', outside_manifest)
            with self.assertRaisesRegex(ValueError, 'reparse'):
                r.restore_skills(snapshot, dest, True)
            self.assertFalse(dest.exists())


if __name__ == '__main__':
    unittest.main()
