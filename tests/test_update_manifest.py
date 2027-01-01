from contextlib import chdir
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location('update_manifest', SCRIPTS / 'update_manifest.py')
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


class UpdateManifestTests(unittest.TestCase):
    def test_index_names_must_match_regular_files_on_disk(self):
        root = Path('tree')
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp), mock.patch.object(u, 'ROOT', root):
            folder = root / 'scripts'
            folder.mkdir(parents=True)
            (folder / 'script.py').write_bytes(b'code\r\n')
            oid = b'1' * 40
            blobs = oid + b' blob 5\ncode\n\n'

            def inventory(name):
                index = b'100644 ' + oid + b' 0\t' + name.encode() + b'\0'
                with mock.patch.object(u.subprocess, 'check_output', side_effect=[b'', index, blobs]):
                    return json.loads(u.content())['files']

            self.assertEqual(inventory('scripts/script.py')[0]['path'], 'scripts/script.py')
            for name in ('scripts/script.PY', 'Scripts/script.py', 'scripts/missing.py', 'scripts'):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    inventory(name)

    def test_reserved_manifest_aliases_are_rejected_before_publication(self):
        data, oid = b'{}\n', b'1' * 40
        for name in ('RECOVERY-MANIFEST.JSON', 'Recovery-Manifest.json/child.json'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                source = root / name
                source.parent.mkdir(exist_ok=True)
                source.write_bytes(data)
                index = b'100644 ' + oid + b' 0\t' + name.encode() + b'\0'
                blobs = oid + b' blob 3\n' + data + b'\n'
                with mock.patch.object(u, 'ROOT', root), \
                     mock.patch.object(u.subprocess, 'check_output', side_effect=[b'', index, blobs]):
                    with self.assertRaisesRegex(ValueError, 'Conflicting portable recovery paths'):
                        u.update(write=True)
                self.assertEqual(source.read_bytes(), data)

    def test_abbreviated_write_does_not_create_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shutil.copytree(SCRIPTS, root / 'scripts', ignore=shutil.ignore_patterns('__pycache__'))
            self.stage_sources(root)
            result = subprocess.run([sys.executable, '-B', root / 'scripts/update_manifest.py', '--wr'],
                                    cwd=root, capture_output=True)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertFalse((root / 'recovery-manifest.json').exists())

    def stage_sources(self, root):
        paths = [part.name for part in root.iterdir()]
        for args in [('init', '--quiet'), ('add', '--', *paths)]:
            subprocess.run(['git', *args], cwd=root, check=True, capture_output=True)

    def test_rust_source_and_cargo_lock_require_utf8_but_binary_is_not_normalized_as_text(self):
        for name in ['tools/native/src/main.rs', 'tools/native/Cargo.lock']:
            with self.subTest(name=name):
                with self.assertRaisesRegex(ValueError, 'not valid UTF-8'):
                    u.validate_encoding(name, b'not utf8 \xff')
                u.validate_encoding(name, '// source \u00e9\n'.encode('utf-8'))
        u.validate_encoding('tools/native/probe.exe', b'opaque binary \xff')

    def test_manifest_rejects_non_utf8_maintained_source_before_pinning_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'tools' / 'scope.cjs'
            source.parent.mkdir()
            source.write_bytes(b"const value = 'COM\xb9';\n")
            self.stage_sources(root)
            with mock.patch.object(u, 'ROOT', root):
                with self.assertRaisesRegex(ValueError, 'not valid UTF-8: tools/scope.cjs'):
                    u.content()
            self.assertEqual(source.read_bytes(), b"const value = 'COM\xb9';\n")

    def test_manifest_accepts_unicode_source_and_preserves_opaque_upstream_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            maintained = root / 'tools' / 'scope.cjs'
            upstream = root / 'dependencies' / 'pinned.cjs'
            maintained.parent.mkdir()
            upstream.parent.mkdir()
            maintained.write_bytes("const value = 'COM\u00b9';\n".encode('utf-8'))
            upstream.write_bytes(b'opaque pinned upstream \xb9\r\n')
            self.stage_sources(root)
            with mock.patch.object(u, 'ROOT', root):
                result = json.loads(u.content())
            self.assertEqual(len(result['files']), 2)
            self.assertEqual(upstream.read_bytes(), b'opaque pinned upstream \xb9\r\n')

    def test_manifest_refuses_unstaged_bytes_hidden_by_assume_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'source.txt'
            source.write_bytes(b'reviewed\n')
            for args in [('init', '--quiet'), ('add', 'source.txt'),
                         ('update-index', '--assume-unchanged', 'source.txt')]:
                subprocess.run(['git', *args], cwd=root, check=True, capture_output=True)
            source.write_bytes(b'unreviewed\n')
            with mock.patch.object(u, 'ROOT', root):
                with self.assertRaisesRegex(ValueError, 'differs from the staged source'):
                    u.content()

    def test_manifest_refuses_replacement_blobs_in_place_of_staged_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'source.txt'
            source.write_bytes(b'reviewed\n')
            self.stage_sources(root)
            indexed = subprocess.check_output(['git', 'rev-parse', ':source.txt'], cwd=root).strip().decode()
            source.write_bytes(b'unreviewed\n')
            replacement = subprocess.check_output(['git', 'hash-object', '-w', 'source.txt'], cwd=root).strip().decode()
            subprocess.run(['git', 'replace', indexed, replacement], cwd=root, check=True, capture_output=True)
            subprocess.run(['git', 'update-index', '--assume-unchanged', 'source.txt'],
                           cwd=root, check=True, capture_output=True)
            with mock.patch.object(u, 'ROOT', root):
                with self.assertRaisesRegex(ValueError, 'differs from the staged source'):
                    u.content()

    def test_manifest_refuses_inconsistent_directory_case_in_git_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = ['docs/guide/first.md', 'docs/Guide/second.md']
            for name in paths:
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b'fixture')
            subprocess.run(['git', 'init', '--quiet'], cwd=root, check=True, capture_output=True)
            oid = subprocess.check_output(['git', 'hash-object', '-w', paths[0]], cwd=root, text=True).strip()
            for name in paths:
                subprocess.run(['git', '-c', 'core.ignorecase=false', 'update-index', '--add',
                                '--cacheinfo', f'100644,{oid},{name}'], cwd=root, check=True, capture_output=True)
            staged = subprocess.check_output(['git', 'ls-files', '-z'], cwd=root)
            self.assertEqual(set(staged.decode().strip(chr(0)).split(chr(0))), set(paths))
            with mock.patch.object(u, 'ROOT', root):
                with self.assertRaisesRegex(ValueError, 'Conflicting portable recovery paths'):
                    u.content()

    def test_manifest_symlink_cannot_redirect_write_or_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); repo = root / 'repo'; (repo / 'scripts').mkdir(parents=True)
            for name in ['update_manifest.py', 'recovery.py']:
                shutil.copyfile(SCRIPTS / name, repo / 'scripts' / name)
            source = repo / 'source.txt'; source.write_bytes(b'reviewed source\n')
            subprocess.run(['git', 'init', '--quiet'], cwd=repo, check=True, capture_output=True)
            subprocess.run(['git', 'add', 'source.txt'], cwd=repo, check=True, capture_output=True)
            sentinel = root / 'outside.json'; sentinel.write_bytes(b'preserve unrelated content')
            try:
                (repo / 'recovery-manifest.json').symlink_to(sentinel)
            except OSError as error:
                self.skipTest('Symlink creation unavailable: ' + str(error))
            for args in [['--write'], []]:
                with self.subTest(args=args):
                    result = subprocess.run([sys.executable, '-B', str(repo / 'scripts/update_manifest.py'), *args],
                                            cwd=repo, capture_output=True, text=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('reparse', result.stderr)
                    self.assertEqual(sentinel.read_bytes(), b'preserve unrelated content')
                    self.assertEqual(source.read_bytes(), b'reviewed source\n')

    def test_check_and_write_agree_on_the_actual_manifest_name_and_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / u.SOURCE_MANIFEST
            alias = root / 'Recovery-Manifest.JSON'
            alias.write_bytes(b'expected\r\n')
            with mock.patch.object(u, 'ROOT', root), mock.patch.object(u, 'content', return_value=b'expected\n'):
                if target.exists():
                    with self.assertRaisesRegex(ValueError, 'Source path mismatch'):
                        u.update()
                else:
                    with self.assertRaisesRegex(SystemExit, 'Recovery manifest differs'):
                        u.update()
                self.assertEqual(alias.read_bytes(), b'expected\r\n')
                u.update(True)
                self.assertEqual(target.resolve().name, u.SOURCE_MANIFEST)
                self.assertEqual(target.read_bytes(), b'expected\n')
                u.update()
                with mock.patch.object(u.os, 'replace', return_value=None), \
                        mock.patch.object(u, 'content', return_value=b'different\n'):
                    with self.assertRaisesRegex(SystemExit, 'Recovery manifest differs'):
                        u.update(True)

    def test_atomic_write_preserves_existing_manifest_if_replace_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / 'recovery-manifest.json'; target.write_bytes(b'previous manifest')
            with mock.patch.object(u, 'ROOT', root), mock.patch.object(u, 'content', return_value=b'new manifest'):
                with mock.patch.object(u.os, 'replace', side_effect=OSError('Simulated interrupted replacement')):
                    with self.assertRaisesRegex(OSError, 'Simulated interrupted replacement'):
                        u.update(True)
                self.assertEqual(target.read_bytes(), b'previous manifest')
                self.assertEqual(list(root.glob('*.tmp')), [])
                u.update(True)
                self.assertEqual(target.read_bytes(), b'new manifest')
                u.update()
                self.assertEqual(list(root.glob('*.tmp')), [])


if __name__ == '__main__':
    unittest.main()
