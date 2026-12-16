"""Synthetic NTFS trees only. Keep partial attempts under the test sandbox."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
SPEC = importlib.util.spec_from_file_location('rehearsal', HERE / 'owner-restore-rehearsal.py')
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)
OWNER = 'Test owner 1.0'
ATTEMPT = 'offline-123'
SAMPLE = """
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {captureDetachedOwnerTree} from './capture-disk-baseline.mjs';
const [context,id,manifest]=JSON.parse(fs.readFileSync(0,'utf8'));
context.filesystemIds = Object.fromEntries(['gamePath','stagingPath','downloadPath'].map(key=>{
    const s=fs.statSync(context[key],{bigint:true});
    return [key,String(s.dev)+':'+s.ino];
}));
const sha=createHash('sha256').update(fs.readFileSync(manifest)).digest('hex');
const tree=captureDetachedOwnerTree(context,id,sha);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
console.log(JSON.stringify([context,tree,digest(context),digest(tree)]));
"""


@unittest.skipUnless(os.name == 'nt', 'Windows NTFS fixture')
class Rehearsal(unittest.TestCase):
    def setUp(self):
        sandbox = module._SCRATCH
        for parent in (sandbox, *sandbox.parents):
            self.assertFalse(parent.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        self.root = Path(tempfile.mkdtemp(dir=sandbox, prefix='owner-rehearsal-test-'))
        self.out = self.root / 'scratch'
        self.out.mkdir()
        patched = patch.object(module, '_SCRATCH', self.out)
        patched.start()
        self.addCleanup(patched.stop)
        self.keeper = self.out / ('owner-keeper-' + ATTEMPT)
        self.restored = self.out / ('owner-restored-' + ATTEMPT)
        self.game, self.stage, downloads = (self.root / p for p in ('Game', 'Mods', 'Downloads'))
        self.source = self.stage / OWNER
        for folder in (self.game, self.source / 'nested', downloads, self.stage / 'Other'):
            folder.mkdir(parents=True)
        self.src = self.source / 'nested' / 'a.bin'
        self.src.write_bytes(b'abc' * 30000)
        (self.source / 'empty.txt').write_bytes(b'')
        (self.stage / 'Other' / 'managed.txt').write_bytes(b'preserved')
        os.link(self.stage / 'Other' / 'managed.txt', self.game / 'managed.txt')
        manifest = self.game / 'vortex.deployment.json'
        manifest.write_text(json.dumps(dict(gameId='cyberpunk2077', deploymentMethod='hardlink_activator',
                                            targetPath=str(self.game), stagingPath=str(self.stage),
                                            files=[dict(relPath='managed.txt', source='Other')])), encoding='utf8')
        context = dict(gameId='cyberpunk2077', profileId='fixture', gamePath=str(self.game),
                       stagingPath=str(self.stage), downloadPath=str(downloads))
        self.context, self.tree, self.context_sha, self.tree_sha = json.loads(subprocess.check_output(
            ['node', '--input-type=module', '-e', SAMPLE], cwd=HERE, timeout=15,
            input=json.dumps([context, OWNER, str(manifest)]).encode()))

    def run_copy(self):
        return module.rehearse(self.context, OWNER, self.tree, ATTEMPT)

    def reopen(self, receipt):
        return module.verify_rehearsal(self.context, OWNER, self.tree, receipt, module._digest(receipt))

    def test_reopen_three_trees_against_js_receipt_without_copy_or_authority(self):
        receipt = self.run_copy()
        pin = subprocess.check_output(['node', '-e', """
            const r=JSON.parse(require('fs').readFileSync(0,'utf8'));
            process.stdout.write(require('crypto').createHash('sha256').update(JSON.stringify(r)).digest('hex'))
        """], timeout=15, input=json.dumps(receipt).encode()).decode()
        self.assertEqual(pin, module._digest(receipt))
        for key in ('source', 'keeper', 'restored'):
            rows = receipt['treePins'][key]
            self.assertEqual([r['relativePath'] for r in rows], ['', 'empty.txt', 'nested', 'nested/a.bin'])
            self.assertEqual([r['directory'] for r in rows], [True, False, True, False])
            self.assertTrue(all(r['changedTicks'].isdigit() and r['writtenTicks'].isdigit() for r in rows))
        with patch.object(module, '_copy', side_effect=AssertionError('unexpected copy')):
            result = module.verify_rehearsal(self.context, OWNER, self.tree, receipt, pin)
            self.assertEqual(result, self.reopen(receipt))
        self.assertTrue(result['reopenedVerified'])
        self.assertEqual((result['receiptSHA256'], result['contextSHA256'], result['treeSHA256'],
                          result['attemptId']), (pin, self.context_sha, self.tree_sha, ATTEMPT))
        for key in ('nativeRestorationVerified', 'managedWrites', 'durabilityVerified', 'removalAuthorized'):
            self.assertIs(result[key], False)

    def test_reopen_rejects_replaced_identical_files(self):
        for index, folder in enumerate((self.keeper, self.restored, self.source)):
            attempt = ATTEMPT + str(index)
            receipt = module.rehearse(self.context, OWNER, self.tree, attempt)
            target = (folder if folder == self.source else folder.with_name(folder.name + str(index))) / 'nested/a.bin'
            retained = self.root / attempt
            target.rename(retained)
            target.write_bytes(retained.read_bytes())
            with self.subTest(folder=folder), self.assertRaisesRegex(ValueError, 'REOPEN_DRIFT|GENERATION'):
                self.reopen(receipt)

    def test_reopen_refuses_nested_directory_replacement_with_original_file(self):
        receipt = self.run_copy()
        folder = self.keeper / 'nested'
        old = self.root / 'old'
        folder.rename(old)
        folder.mkdir()
        (old / 'a.bin').rename(folder / 'a.bin')
        with self.assertRaisesRegex(ValueError, 'REOPEN_DRIFT'):
            self.reopen(receipt)

    def test_reopen_in_place_same_bytes_but_generation_changed(self):
        receipt = self.run_copy()
        file = self.restored / 'nested/a.bin'
        stamp = file.stat()
        os.utime(file, ns=(stamp.st_atime_ns, stamp.st_mtime_ns - 1000000000))
        self.assertEqual(file.stat().st_ino, stamp.st_ino)
        with self.assertRaisesRegex(ValueError, 'REOPEN_DRIFT'):
            self.reopen(receipt)

    def test_reopen_never_creates_missing_output(self):
        receipt = self.run_copy()
        self.restored.rename(self.root / 'retained-copy')
        with self.assertRaises(module._tx.OwnedTransferError):
            self.reopen(receipt)
        self.assertFalse(self.restored.exists())

    def test_reopen_hash_and_link_counts_are_checked_independently(self):
        receipt = self.run_copy()
        (self.restored / 'nested/a.bin').write_bytes(b'xyz' * 30000)
        with self.assertRaisesRegex(ValueError, 'HASH'):
            self.reopen(receipt)
        os.link(self.keeper / 'empty.txt', self.root / 'alias')
        with self.assertRaisesRegex(ValueError, 'LINK_OR_SIZE'):
            self.reopen(receipt)

    def test_reopen_refuses_late_change_to_already_scanned_source(self):
        receipt = self.run_copy()
        original = module._tx._hash
        count = 0

        def inject(handle, length):
            nonlocal count
            result = original(handle, length)
            count += 1
            if count == 3 * receipt['files']:
                (self.source / 'late.txt').write_bytes(b'late')
            return result

        with patch.object(module._tx, '_hash', inject), self.assertRaisesRegex(ValueError, 'EXTRA'):
            self.reopen(receipt)
        self.assertEqual(count, 6)

    def test_reopen_checks_receipt_pin_and_observed_full_snapshot(self):
        receipt = self.run_copy()
        pin = module._digest(receipt)
        for change in (lambda r: r['treePins']['source'].pop(2),
                       lambda r: r['keeper'].update(path=str(self.source)),
                       lambda r: r.update(removalAuthorized=True),
                       lambda r: r['rootIdentities']['stagingPath'].update(fileId='1')):
            altered = copy.deepcopy(receipt)
            change(altered)
            with self.assertRaisesRegex(ValueError, 'RECEIPT'), patch.object(module, '_Reader', side_effect=AssertionError):
                module.verify_rehearsal(self.context, OWNER, self.tree, altered, pin)
            with self.assertRaisesRegex(ValueError, 'REOPEN_DRIFT'):
                self.reopen(altered)
        self.context['profileId'] = 'another'
        with patch.object(module, '_Reader', side_effect=AssertionError), self.assertRaisesRegex(ValueError, 'REOPEN_DRIFT'):
            self.reopen(receipt)

    def test_roundtrip_keeps_three_disjoint_trees_and_never_reuses_attempt(self):
        result = self.run_copy()
        self.assertEqual((result['files'], result['bytes']), (2, 90000))
        self.assertEqual(result['contextSHA256'], self.context_sha)
        self.assertEqual(result['treeSHA256'], self.tree_sha)
        self.assertTrue(result['byteRehearsalVerified'])
        for key in ('nativeRestorationVerified', 'managedWrites', 'durabilityVerified', 'removalAuthorized'):
            self.assertIs(result[key], False)
        for rel in ('empty.txt', 'nested/a.bin'):
            paths = [root / rel for root in (self.source, self.keeper, self.restored)]
            self.assertEqual(len({p.stat().st_ino for p in paths}), 3)
            self.assertEqual(len({p.read_bytes() for p in paths}), 1)
            self.assertTrue(all(p.stat().st_nlink == 1 for p in paths))
        self.assertEqual((self.game / 'managed.txt').read_bytes(), b'preserved')
        with self.assertRaisesRegex(ValueError, 'ATTEMPT_EXISTS'):
            self.run_copy()

    def test_bad_selection_or_generation_fails_before_output(self):
        for key, value in [('links', True), ('bytes', False), ('relativePath', '../escape'),
                           ('relativePath', 'aux .txt'), ('sha256', '0'*64), ('nodeId', '1:2'),
                           ('generation', 'wrong')]:
            tree = copy.deepcopy(self.tree)
            tree['files'][0][key] = value
            with self.subTest(key=key), self.assertRaises((ValueError, module._tx.OwnedTransferError)):
                module.rehearse(self.context, OWNER, tree, ATTEMPT)
        for name, attempt in [(OWNER, '../escape'), ('other', ATTEMPT), ('..', ATTEMPT)]:
            with self.assertRaises((ValueError, module._tx.OwnedTransferError)):
                module.rehearse(self.context, name, self.tree, attempt)
        self.context['filesystemIds']['stagingPath'] = '1:2'
        with self.assertRaisesRegex(ValueError, 'ROOT_ID'):
            self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_hardlink_alias_and_extra_entries_rejected(self):
        os.link(self.src, self.root / 'other')
        with self.assertRaisesRegex(ValueError, 'LINK_OR_SIZE'):
            self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_extra_empty_directory_refused(self):
        (self.source / 'unexpected').mkdir()
        with self.assertRaisesRegex(ValueError, 'EXTRA'):
            self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_capacity_for_all_three_trees_required_before_first_write(self):
        ancestry = sum(len(Path(self.context[key]).parts) for key in module._ROOTS) + len(self.out.parts)
        # Per tree: root, nested directory, empty.txt and nested/a.bin.
        with patch.object(module._tx, 'MAX_HANDLES', ancestry + 3 * 4 - 1):
            with self.assertRaisesRegex(ValueError, 'OWNER_REHEARSAL_HANDLE_LIMIT'):
                self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_synthetic_second_letter_for_same_volume_rejected_before_output(self):
        letter = 'Q:' if self.root.drive.upper() != 'Q:' else 'R:'
        original = module._Reader._root_handle

        def mapped(reader, value):
            # Never open the synthetic letter. Resolve it to the real fixture drive.
            if value.startswith(letter):
                value = self.root.drive + value[2:]
            return original(reader, value)

        with patch.object(module._Reader, '_root_handle', mapped):
            for key in module._ROOTS:
                context = copy.deepcopy(self.context)
                context[key] = letter + context[key][2:]
                with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'VOLUME_ALIAS'):
                    module.rehearse(context, OWNER, self.tree, ATTEMPT)
            with patch.object(module, '_SCRATCH', Path(letter + str(self.out)[2:])):
                with self.assertRaisesRegex(ValueError, 'VOLUME_ALIAS'):
                    self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_distinct_full_volumes_with_matching_low_dword_are_allowed(self):
        drives = {}
        module._pin_volume(drives, Path('F:/one'), '1:101')
        module._pin_volume(drives, Path('D:/two'), '4294967297:201')
        with self.assertRaisesRegex(ValueError, 'VOLUME_ALIAS'):
            module._pin_volume(drives, Path('f:/three'), '8589934593:301')

    def test_same_bytes_replacement_refused(self):
        retained = self.root / 'retained'
        self.src.rename(retained)
        self.src.write_bytes(retained.read_bytes())
        with self.assertRaisesRegex(ValueError, 'GENERATION'):
            self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_overlap_or_preexisting_restore_refused(self):
        with patch.object(module, '_SCRATCH', self.stage / 'Other'), self.assertRaisesRegex(ValueError, 'OVERLAP'):
            self.run_copy()
        self.restored.mkdir()
        with self.assertRaisesRegex(ValueError, 'ATTEMPT_EXISTS'):
            self.run_copy()
        self.assertFalse(self.keeper.exists())

    def test_ancestor_junction_refused(self):
        target = self.root / 'physical'
        self.stage.rename(target)
        subprocess.run(['node', '-e', "require('fs').symlinkSync(process.argv[1],process.argv[2],'junction')",
                        str(target), str(self.stage)], check=True, timeout=15)
        with self.assertRaises(module._tx.OwnedTransferError):
            self.run_copy()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_late_sibling_blocks_completion_and_retains_attempt(self):
        original = module._tx.OwnedFileTransfer.transfer

        def inject(lease, *args):
            result = original(lease, *args)
            if args[0] == 'empty.txt':
                (self.source / 'late.txt').write_bytes(b'new')
            return result

        with patch.object(module._tx.OwnedFileTransfer, 'transfer', inject), self.assertRaisesRegex(ValueError, 'EXTRA'):
            self.run_copy()
        self.assertTrue(self.keeper.is_dir())
        self.assertFalse(self.restored.exists())
        with self.assertRaisesRegex(ValueError, 'ATTEMPT_EXISTS'):
            self.run_copy()

    def test_post_close_copy_replacement_refused(self):
        original = module._copy

        def inject(*args):
            ids = original(*args)
            target = self.keeper / 'empty.txt'
            target.rename(self.root / 'retained')
            target.write_bytes(b'')
            return ids

        with patch.object(module, '_copy', inject), self.assertRaisesRegex(ValueError, 'COPY_ID'):
            self.run_copy()
        self.assertFalse(self.restored.exists())


if __name__ == '__main__':
    unittest.main()
