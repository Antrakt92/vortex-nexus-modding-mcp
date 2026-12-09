"""Synthetic installation paths only; never touches the active plugin/processes."""
import hashlib
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

MODULE = Path(__file__).with_name('manage-install.py')
spec = importlib.util.spec_from_file_location('isolated_upgrade', MODULE)
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)
ROOT = upgrade.ROOT / 'local-state/vortex-agent-build/tests'
ROOT.mkdir(parents=True, exist_ok=True)
INVENTORY = MODULE.with_name('maintained-sources.json')


def write_source_fixture(directory):
    directory.mkdir()
    raw = INVENTORY.read_bytes()
    inventory = json.loads(raw)
    for name in inventory['bundleModules'] + inventory['provenanceOnly']:
        (directory / name).write_bytes(f'Synthetic maintained source for {name}'.encode('utf-8'))
    (directory / INVENTORY.name).write_bytes(raw)


def package(directory, version, content, historical=False, maintained=None):
    directory.mkdir(parents=True)
    digest = hashlib.sha256(content).hexdigest()
    (directory / 'index.js').write_bytes(content)
    (directory / 'LICENSE.md').write_text('Synthetic fixture license', encoding='utf-8')
    (directory / 'info.json').write_text(json.dumps({'id': 'vortex-agent', 'version': version}), encoding='utf-8')
    provenance = {'protocol': 'vortex-agent/1', 'version': version,
        'pluginSha256': digest, 'sources': {}, 'maintainedSource': str(directory), 'installSupported': False,
        'workspaceRoot': str(upgrade.ROOT)}
    if not historical:
        (directory / 'THIRD-PARTY-NOTICES.md').write_text('Synthetic dependency notice', encoding='utf-8')
        provenance.update(packageSchemaVersion=2,
            licenseFileSHA256={name: upgrade.sha(directory / name) for name in ['LICENSE.md', 'THIRD-PARTY-NOTICES.md']},
            sourceOffer={'repository': 'https://github.com/Antrakt92/vortex-nexus-modding-mcp'},
            maintainedSource=str(maintained), sources={file.name: upgrade.sha(file) for file in maintained.iterdir()})
    (directory / 'provenance.json').write_text(json.dumps(provenance), encoding='utf-8')
    return digest


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT)
        self.root = Path(self.temp.name)
        self.source = self.root / 'source'
        self.plugins = self.root / 'userdata/plugins'
        self.receipts = self.root / 'receipts'
        self.receipts.mkdir()
        self.marker = self.receipts / 'unresolved.json'
        self.marker.write_bytes(b'{"requestId":"uncertain-original"}')
        self.maintained = self.root / 'maintained'
        write_source_fixture(self.maintained)
        self.old = package(self.plugins / 'vortex-agent', '1.0.3', b'synthetic old bundle', historical=True)
        self.new = package(self.source, '1.1.0', b'synthetic new bundle', maintained=self.maintained)
        other = self.plugins / 'unrelated'
        other.mkdir()
        (other / 'sentinel').write_bytes(b'untouched')
        self.patches = [patch.object(upgrade, 'SOURCE', self.source), patch.object(upgrade, 'PLUGINS', self.plugins),
                       patch.object(upgrade, 'RECEIPTS', self.receipts), patch.object(upgrade, 'UPGRADES', self.root / 'upgrades'),
                       patch.object(upgrade, 'stopped', lambda: None)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def test_upgrade_keeps_old_bundle_unresolved_marker_and_unrelated_plugin(self):
        original = self.marker.read_bytes()
        prior_identity = upgrade.directory_identity(self.plugins / 'vortex-agent')
        upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.new)
        backups = list((self.root / 'upgrades').glob('*/old-plugin/index.js'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(upgrade.sha(backups[0]), self.old)
        self.assertEqual(self.marker.read_bytes(), original)
        self.assertEqual((self.plugins / 'unrelated/sentinel').read_bytes(), b'untouched')
        receipt, = upgrade.UPGRADES.glob('*/upgrade.json')
        retired = json.loads(receipt.read_text(encoding='utf-8'))['retiredPlugin']
        retired_path = Path(retired['path'])
        self.assertEqual(retired_path, self.plugins.parent / 'temp' / ('vortex-agent-old-' + receipt.parent.name))
        self.assertEqual(retired['bundleSha256'], self.old)
        self.assertEqual(retired['directoryIdentity'], [str(value) for value in prior_identity])
        self.assertEqual(upgrade.directory_identity(retired_path), prior_identity)
        self.assertEqual(set(retired['files']), {entry.name for entry in retired_path.iterdir()})
        for name, evidence in retired['files'].items():
            file = retired_path / name
            self.assertEqual(evidence['sha256'], upgrade.sha(file))
            self.assertEqual(evidence['sha256'], upgrade.sha(backups[0].parent / name))
            self.assertEqual(evidence['size'], file.stat().st_size)
            self.assertEqual((evidence['device'], evidence['fileId']), (str(file.stat().st_dev), str(file.stat().st_ino)))

    def test_upgrade_refuses_backup_with_different_valid_plugin_metadata(self):
        copytree = upgrade.shutil.copytree

        def copy_with_different_metadata(source, destination, *args, **kwargs):
            copied = copytree(source, destination, *args, **kwargs)
            if destination.name == 'old-plugin':
                info_file = destination / 'info.json'
                info = json.loads(info_file.read_text(encoding='utf-8'))
                info['description'] = 'Different metadata with the same bundle pin'
                info_file.write_text(json.dumps(info), encoding='utf-8')
            return copied

        with patch.object(upgrade.shutil, 'copytree', side_effect=copy_with_different_metadata):
            with self.assertRaisesRegex(RuntimeError, 'Upgrade backup bytes differ'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))

    def test_wrong_prior_bundle_pin_refuses_upgrade(self):
        with self.assertRaisesRegex(RuntimeError, 'pin mismatch'):
            upgrade.install(self.new, '0' * 64)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)

    def test_upgrade_preserves_plugin_changed_during_last_process_check(self):
        target = self.plugins / 'vortex-agent'
        original_directory = upgrade.directory_identity(target)
        changed = b'independent update during the process check'
        reached_boundary = False

        def finish_process_check():
            nonlocal reached_boundary
            if list(upgrade.UPGRADES.glob('*/upgrade.json.pending')):
                reached_boundary = True
                (target / 'index.js').write_bytes(changed)

        with patch.object(upgrade, 'stopped', side_effect=finish_process_check):
            with self.assertRaisesRegex(RuntimeError, 'bundle pin mismatch'):
                upgrade.install(self.new, self.old)
        self.assertTrue(reached_boundary)
        self.assertEqual(upgrade.directory_identity(target), original_directory)
        self.assertEqual((target / 'index.js').read_bytes(), changed)
        self.assertEqual(list(upgrade.UPGRADES.glob('*/upgrade.json')), [])

    def test_upgrade_keeps_installed_plugin_when_candidate_changes_during_last_process_check(self):
        target = self.plugins / 'vortex-agent'
        original_directory = upgrade.directory_identity(target)
        changed = b'independent candidate edit'

        def finish_process_check():
            if list(upgrade.UPGRADES.glob('*/upgrade.json.pending')):
                staged, = (self.plugins.parent / 'temp').glob('vortex-agent-upgrade-*')
                (staged / 'index.js').write_bytes(changed)

        with patch.object(upgrade, 'stopped', side_effect=finish_process_check):
            with self.assertRaisesRegex(RuntimeError, 'bundle pin mismatch'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.directory_identity(target), original_directory)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.old)
        self.assertEqual(list(upgrade.UPGRADES.glob('*/upgrade.json')), [])
        self.assertFalse(list((self.plugins.parent / 'temp').glob('vortex-agent-old-*')))

    def test_upgrade_receipt_publication_failure_restores_original_and_can_retry(self):
        target = self.plugins / 'vortex-agent'
        original = {file.name: file.read_bytes() for file in target.iterdir()}
        original_identity = upgrade.directory_identity(target)
        publish = upgrade.publish_upgrade_receipt

        def fail_receipt(source, destination):
            if Path(destination).name == 'upgrade.json':
                self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
                raise OSError('synthetic receipt publication failure')
            return publish(source, destination)

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=fail_receipt):
            with self.assertRaisesRegex(OSError, 'synthetic receipt publication failure'):
                upgrade.install(self.new, self.old)
        self.assertEqual({file.name: file.read_bytes() for file in target.iterdir()}, original)
        self.assertEqual(upgrade.directory_identity(target), original_identity)
        self.assertEqual(list(upgrade.UPGRADES.glob('*/upgrade.json')), [])
        upgrade.install(self.new, self.old)
        receipt, = upgrade.UPGRADES.glob('*/upgrade.json')
        self.assertEqual(json.loads(receipt.read_text(encoding='utf-8'))['sha256'], self.new)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)

    def test_upgrade_receipt_flush_failure_refuses_before_swap(self):
        target = self.plugins / 'vortex-agent'
        original_identity = upgrade.directory_identity(target)
        fsync = upgrade.os.fsync

        def fail_receipt_flush(fd):
            if any(upgrade.UPGRADES.glob('*/upgrade.json.pending')):
                raise OSError('synthetic receipt flush failure')
            fsync(fd)

        with patch.object(upgrade.os, 'fsync', side_effect=fail_receipt_flush):
            with self.assertRaisesRegex(OSError, 'synthetic receipt flush failure'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.old)
        self.assertEqual(upgrade.directory_identity(target), original_identity)
        self.assertEqual(list(upgrade.UPGRADES.glob('*/upgrade.json')), [])
        self.assertFalse((upgrade.UPGRADES / 'install.lock').exists())

    def test_upgrade_receipt_collision_at_publication_preserves_file_and_restores_prior_plugin(self):
        target = self.plugins / 'vortex-agent'
        original = {file.name: file.read_bytes() for file in target.iterdir()}
        original_identity = upgrade.directory_identity(target)
        foreign = b'{"evidence":"independent fixture receipt"}'
        stdout = io.StringIO()
        publish = upgrade.publish_upgrade_receipt

        def publish_with_collision(pending, final):
            final.write_bytes(foreign)
            return publish(pending, final)

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=publish_with_collision), \
                contextlib.redirect_stdout(stdout):
            with self.assertRaises(FileExistsError):
                upgrade.install(self.new, self.old)
        self.assertEqual(stdout.getvalue(), '')
        receipt, = upgrade.UPGRADES.glob('*/upgrade.json')
        self.assertEqual(receipt.read_bytes(), foreign)
        self.assertTrue(receipt.with_name('upgrade.json.pending').is_file())
        self.assertEqual(upgrade.directory_identity(target), original_identity)
        self.assertEqual({file.name: file.read_bytes() for file in target.iterdir()}, original)

    def test_interrupt_after_receipt_publication_keeps_the_committed_upgrade(self):
        target = self.plugins / 'vortex-agent'
        publish = upgrade.publish_upgrade_receipt

        def interrupt_after_publish(source, destination):
            publish(source, destination)
            if Path(destination).name == 'upgrade.json':
                raise KeyboardInterrupt('synthetic interruption after receipt publication')

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=interrupt_after_publish):
            with self.assertRaisesRegex(KeyboardInterrupt, 'synthetic interruption'):
                upgrade.install(self.new, self.old)
        receipt, = upgrade.UPGRADES.glob('*/upgrade.json')
        self.assertEqual(json.loads(receipt.read_text(encoding='utf-8'))['sha256'], self.new)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
        self.assertEqual(list(upgrade.UPGRADES.glob('*/upgrade.json.pending')), [])

    def test_interruption_after_posix_receipt_link_keeps_committed_upgrade(self):
        filesystem = Mock(wraps=upgrade.os)
        filesystem.name = 'posix'
        link = upgrade.os.link
        target = self.plugins / 'vortex-agent'

        def interrupt_after_link(source, destination):
            link(source, destination)
            if destination.name == 'upgrade.json':
                raise KeyboardInterrupt('synthetic interruption after receipt link')

        filesystem.link.side_effect = interrupt_after_link
        with patch.object(upgrade, 'os', filesystem):
            with self.assertRaisesRegex(KeyboardInterrupt, 'after receipt link'):
                upgrade.install(self.new, self.old)
        receipt, = upgrade.UPGRADES.glob('*/upgrade.json')
        self.assertEqual(json.loads(receipt.read_text(encoding='utf-8'))['sha256'], self.new)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
        self.assertEqual(list(upgrade.UPGRADES.glob('*/upgrade.json.pending')), [])

    def test_receipt_publication_with_identical_foreign_file_does_not_trigger_rollback(self):
        target = self.plugins / 'vortex-agent'
        publish = upgrade.publish_upgrade_receipt
        foreign = []

        def replace_with_foreign_copy(source, destination):
            publish(source, destination)
            final = Path(destination)
            if final.name == 'upgrade.json':
                published = final.with_name('original-published-receipt.json')
                upgrade.os.replace(final, published)
                final.write_bytes(published.read_bytes())
                self.assertFalse(final.samefile(published))
                foreign.append(final)
                raise OSError('synthetic uncertain receipt publication')

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=replace_with_foreign_copy):
            with self.assertRaisesRegex(RuntimeError, 'Upgrade receipt publication uncertain'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
        receipt, = foreign
        self.assertTrue(receipt.is_file())
        self.assertEqual(upgrade.sha(receipt.parent / 'old-plugin/index.js'), self.old)

    def test_receipt_mismatch_after_successful_rename_keeps_both_and_refuses_success(self):
        target = self.plugins / 'vortex-agent'
        publish = upgrade.publish_upgrade_receipt
        stdout = io.StringIO()

        def change_receipt_after_rename(source, destination):
            publish(source, destination)
            final = Path(destination)
            if final.name == 'upgrade.json':
                final.write_bytes(b'{"synthetic":"changed receipt after rename"}')

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=change_receipt_after_rename), contextlib.redirect_stdout(stdout):
            with self.assertRaisesRegex(RuntimeError, 'Upgrade receipt publication uncertain'):
                upgrade.install(self.new, self.old)
        receipt, = upgrade.UPGRADES.glob('*/upgrade.json')
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
        self.assertEqual(upgrade.sha(receipt.parent / 'old-plugin/index.js'), self.old)
        self.assertEqual(receipt.read_bytes(), b'{"synthetic":"changed receipt after rename"}')

    def test_sibling_plan_journal_does_not_break_flat_receipt_preservation(self):
        journal = self.root / 'plan-journals' / ('a' * 64)
        journal.mkdir(parents=True)
        record = journal / 'plan.json'
        record.write_bytes(b'{"synthetic":"immutable plan"}')
        before = upgrade.receipt_pins()
        upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.receipt_pins(), before)
        self.assertEqual(record.read_bytes(), b'{"synthetic":"immutable plan"}')

    def test_native_dialog_receipt_tree_survives_upgrade_with_empty_directories(self):
        directory = self.receipts / 'native-dialog-control'
        directory.mkdir()
        (directory / 'empty').mkdir()
        (directory / 'request.attempt.json').write_bytes(b'{"synthetic":"attempt"}')
        (directory / 'request.completion.json').write_bytes(b'{"synthetic":"completion"}')
        before = upgrade.receipt_pins()
        self.assertEqual(before['.']['type'], 'directory')
        self.assertEqual(before['native-dialog-control/empty']['children'], [])
        self.assertIn('generation', before['native-dialog-control/request.attempt.json'])
        upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.receipt_pins(), before)

    def test_nested_receipt_file_change_add_remove_and_replacement_change_pins(self):
        directory = self.receipts / 'native-dialog-control'
        directory.mkdir()
        receipt = directory / 'request.json'
        receipt.write_bytes(b'original')
        before = upgrade.receipt_pins()
        receipt.write_bytes(b'changed!')
        self.assertNotEqual(upgrade.receipt_pins(), before)
        before = upgrade.receipt_pins()
        added = directory / 'new.json'
        added.write_bytes(b'new')
        self.assertNotEqual(upgrade.receipt_pins(), before)
        before = upgrade.receipt_pins()
        added.unlink()
        self.assertNotEqual(upgrade.receipt_pins(), before)
        before = upgrade.receipt_pins()
        replacement = directory / 'replacement'
        replacement.write_bytes(receipt.read_bytes())
        replacement.replace(receipt)
        self.assertNotEqual(upgrade.receipt_pins(), before)

    def test_nested_receipt_mutation_during_hash_refuses_snapshot(self):
        directory = self.receipts / 'native-dialog-control'
        directory.mkdir()
        receipt = directory / 'request.json'
        receipt.write_bytes(b'original')
        real_hash, changed = hashlib.sha256, False

        def digest():
            inner = real_hash()

            class MutatingDigest:
                def update(self, value):
                    nonlocal changed
                    inner.update(value)
                    if not changed:
                        changed = True
                        receipt.write_bytes(b'changed during snapshot')

                def hexdigest(self):
                    return inner.hexdigest()

            return MutatingDigest()

        with patch.object(upgrade.hashlib, 'sha256', digest):
            with self.assertRaisesRegex(RuntimeError, 'Receipt .*changed'):
                upgrade.receipt_pins()

    def test_receipt_child_added_after_enumeration_refuses_snapshot(self):
        real_iterdir, changed = Path.iterdir, False

        def changed_iterdir(directory):
            nonlocal changed
            children = list(real_iterdir(directory))
            if directory == self.receipts and not changed:
                changed = True
                (self.receipts / 'late.json').write_bytes(b'late')
            return iter(children)

        with patch.object(Path, 'iterdir', changed_iterdir):
            with self.assertRaisesRegex(RuntimeError, 'Receipt tree changed'):
                upgrade.receipt_pins()

    def test_receipt_hardlink_alias_refused(self):
        alias = self.receipts / 'alias.json'
        alias.hardlink_to(self.marker)
        with self.assertRaisesRegex(RuntimeError, 'Receipt .*alias|unaliased'):
            upgrade.receipt_pins()

    def test_receipt_root_file_and_excessive_depth_refused(self):
        file = self.root / 'not-a-receipt-directory'
        file.write_bytes(b'file')
        with patch.object(upgrade, 'RECEIPTS', file):
            with self.assertRaisesRegex(RuntimeError, 'Receipt root is not a directory'):
                upgrade.receipt_pins()
        directory = self.receipts
        for _ in range(33):
            directory = directory / 'd'
            directory.mkdir()
        with self.assertRaisesRegex(RuntimeError, 'Receipt tree limit exceeded'):
            upgrade.receipt_pins()

    def test_receipt_directory_symlink_refused(self):
        target = self.root / 'outside-receipts'
        target.mkdir()
        try:
            (self.receipts / 'linked').symlink_to(target, target_is_directory=True)
        except OSError as error:
            self.skipTest('Symlink creation is unavailable: ' + str(error.winerror or error.errno))
        with self.assertRaisesRegex(RuntimeError, 'Reparse'):
            upgrade.receipt_pins()

    def test_nested_receipt_added_before_swap_refuses_upgrade(self):
        directory = self.receipts / 'native-dialog-control'
        directory.mkdir()
        calls = 0

        def stopped():
            nonlocal calls
            calls += 1
            if calls == 2:
                (directory / 'new.json').write_bytes(b'new independent receipt')

        with patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'Receipt pins changed before swap'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertTrue((directory / 'new.json').exists())

    def test_nested_receipt_changed_after_swap_rolls_back_only_owned_bundle(self):
        directory = self.receipts / 'native-dialog-control'
        directory.mkdir()
        receipt = directory / 'new.json'
        receipt.write_bytes(b'original')
        real_package = upgrade.package

        def changed_package(target, expected, *args, **kwargs):
            result = real_package(target, expected, *args, **kwargs)
            if target == self.plugins / 'vortex-agent' and expected == self.new:
                receipt.write_bytes(b'independent receipt changed')
            return result

        with patch.object(upgrade, 'package', changed_package):
            with self.assertRaisesRegex(RuntimeError, 'Receipt pins changed during upgrade'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertEqual(receipt.read_bytes(), b'independent receipt changed')

    def test_candidate_changed_during_receipt_scan_is_not_committed(self):
        target = self.plugins / 'vortex-agent/index.js'
        original_pins = upgrade.receipt_pins
        changed = b'independent candidate edit after swap'

        def receipt_pins():
            pins = original_pins()
            if upgrade.sha(target) == self.new:
                target.write_bytes(changed)
            return pins

        with patch.object(upgrade, 'receipt_pins', side_effect=receipt_pins):
            with self.assertRaisesRegex(RuntimeError, 'Installed package changed before upgrade receipt publication'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(target), self.old)
        retained, = (self.plugins.parent / 'temp').glob('vortex-agent-failed-*')
        self.assertEqual((retained / 'index.js').read_bytes(), changed)
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))
        self.assertTrue(self.marker.exists())

    def test_candidate_changed_after_receipt_commit_is_retained_and_reported(self):
        target = self.plugins / 'vortex-agent/index.js'
        publish = upgrade.publish_upgrade_receipt
        changed = b'independent candidate edit after receipt publication'
        stdout = io.StringIO()

        def publish_then_change(pending, final):
            publish(pending, final)
            target.write_bytes(changed)

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=publish_then_change), \
                contextlib.redirect_stdout(stdout):
            with self.assertRaisesRegex(RuntimeError, 'Upgrade receipt committed but installed package changed'):
                upgrade.install(self.new, self.old)
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(target.read_bytes(), changed)
        retired, = (self.plugins.parent / 'temp').glob('vortex-agent-old-*')
        self.assertEqual(upgrade.sha(retired / 'index.js'), self.old)
        committed, = upgrade.UPGRADES.glob('*/upgrade.json')
        self.assertEqual(json.loads(committed.read_text(encoding='utf-8'))['sha256'], self.new)
        self.assertTrue(self.marker.exists())

    def test_wrong_runtime_workspace_refuses_before_swap_and_preserves_receipts(self):
        metadata = self.source / 'provenance.json'
        value = json.loads(metadata.read_text())
        value['workspaceRoot'] = str(self.root / 'different-workspace')
        metadata.write_text(json.dumps(value))
        before = self.marker.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'runtime workspace differs'):
            upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertEqual(self.marker.read_bytes(), before)
        self.assertFalse((self.root / 'upgrades').exists())

    def test_explicit_package_root_keeps_runtime_receipts_in_original_workspace(self):
        before = self.marker.read_bytes()
        with patch.object(upgrade, 'SOURCE', self.root / 'absent-default-source'):
            upgrade.install(self.new, self.old, str(self.source))
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.new)
        self.assertEqual(self.marker.read_bytes(), before)

    def test_relative_package_root_is_refused(self):
        with self.assertRaisesRegex(RuntimeError, 'absolute path'):
            upgrade.install(self.new, self.old, 'relative/package')
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)

    def test_upgrade_refuses_when_original_target_disappears_during_staging(self):
        target = self.plugins / 'vortex-agent'
        renamed = target.with_name('temporarily-removed')
        checks = 0

        def stopped():
            nonlocal checks
            checks += 1
            if checks == 2:
                target.rename(renamed)

        with patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'Upgrade target disappeared'):
                upgrade.install(self.new, self.old)
        self.assertFalse(target.exists())
        self.assertEqual(upgrade.sha(renamed / 'index.js'), self.old)
        self.assertEqual(list((self.root / 'upgrades').glob('*/upgrade.json')), [])

    def test_upgrade_refuses_byte_identical_target_replacement_during_staging(self):
        target = self.plugins / 'vortex-agent'
        renamed = target.with_name('retained-original')
        checks = 0

        def stopped():
            nonlocal checks
            checks += 1
            if checks == 2:
                target.rename(renamed)
                upgrade.shutil.copytree(renamed, target)

        with patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'Upgrade target changed'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(renamed / 'index.js'), self.old)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.old)

    def test_upgrade_checks_processes_again_after_validating_receipts(self):
        target = self.plugins / 'vortex-agent'
        checks = 0

        def stopped():
            nonlocal checks
            checks += 1
            if checks == 3:
                raise RuntimeError('Synthetic host launched after receipt preflight')

        with patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'host launched after receipt preflight'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.old)
        self.assertEqual(list((self.root / 'upgrades').glob('*/upgrade.json')), [])

    def test_upgrade_refuses_host_started_during_final_package_verification(self):
        target = self.plugins / 'vortex-agent'
        original_directory = upgrade.directory_identity(target)
        actual = upgrade.package
        checks = 0
        host_started = False

        def verify_package(directory, expected, *args, **kwargs):
            nonlocal host_started
            result = actual(directory, expected, *args, **kwargs)
            if directory == target and expected == self.old and checks >= 3:
                host_started = True
            return result

        def stopped():
            nonlocal checks
            checks += 1
            if host_started:
                raise RuntimeError('Synthetic host started while verifying packages')

        with patch.object(upgrade, 'package', side_effect=verify_package), patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'host started while verifying packages'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.directory_identity(target), original_directory)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.old)
        self.assertFalse(list((self.plugins.parent / 'temp').glob('vortex-agent-old-*')))
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))

    def test_upgrade_refuses_package_change_during_final_process_census(self):
        target = self.plugins / 'vortex-agent'
        original_directory = upgrade.directory_identity(target)
        checks = 0

        def stopped():
            nonlocal checks
            checks += 1
            if checks == 4:
                staged, = (self.plugins.parent / 'temp').glob('vortex-agent-upgrade-*')
                (staged / 'index.js').write_bytes(b'Synthetic late candidate change')

        with patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'Staged package changed before swap'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.directory_identity(target), original_directory)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.old)
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))

    def test_fresh_install_refuses_replaced_plugins_parent(self):
        plugins = self.root / 'fresh-plugins'
        plugins.mkdir()
        retained = plugins.with_name('retained-plugins')
        (plugins / 'sentinel').write_bytes(b'original plugins parent')
        checks = 0

        def stopped():
            nonlocal checks
            checks += 1
            if checks == 4:
                plugins.rename(retained)
                plugins.mkdir()
                (plugins / 'sentinel').write_bytes(b'replacement plugins parent')

        with patch.object(upgrade, 'PLUGINS', plugins), patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'Plugin installation parent changed'):
                upgrade.install(self.new)
        self.assertEqual((retained / 'sentinel').read_bytes(), b'original plugins parent')
        self.assertEqual((plugins / 'sentinel').read_bytes(), b'replacement plugins parent')
        self.assertFalse((plugins / 'vortex-agent').exists())
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))

    def test_failed_post_swap_validation_restores_exact_old_plugin(self):
        actual = upgrade.package
        def validate(directory, expected, version=None, **kwargs):
            if directory == self.plugins / 'vortex-agent' and expected == self.new:
                raise RuntimeError('synthetic post-swap failure')
            return actual(directory, expected, version, **kwargs)
        with patch.object(upgrade, 'package', validate):
            with self.assertRaisesRegex(RuntimeError, 'post-swap'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertTrue(self.marker.exists())

    def test_failed_post_swap_validation_preserves_packages_when_host_has_started(self):
        target = self.plugins / 'vortex-agent'
        original_directory = upgrade.directory_identity(target)
        host_started = False

        def fail_receipt(_source, _destination):
            nonlocal host_started
            host_started = True
            raise OSError('synthetic receipt publication failure')

        def stopped():
            if host_started:
                raise RuntimeError('Vortex/game still running')

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=fail_receipt), patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'rollback refused.*Vortex/game still running'):
                upgrade.install(self.new, self.old)
        saved, = (self.plugins.parent / 'temp').glob('vortex-agent-old-*')
        self.assertEqual(upgrade.directory_identity(saved), original_directory)
        self.assertEqual(upgrade.sha(saved / 'index.js'), self.old)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))
        self.assertTrue(self.marker.exists())

    def test_failed_receipt_keeps_candidate_when_prior_package_is_no_longer_in_rollback_slot(self):
        target = self.plugins / 'vortex-agent'
        retained = self.root / 'moved-prior-package'
        original_directory = upgrade.directory_identity(target)

        def fail_receipt(_source, _destination):
            saved, = (self.plugins.parent / 'temp').glob('vortex-agent-old-*')
            saved.rename(retained)
            raise OSError('synthetic receipt publication failure')

        with patch.object(upgrade, 'publish_upgrade_receipt', side_effect=fail_receipt):
            with self.assertRaisesRegex(RuntimeError, 'Saved prior plugin unavailable; rollback refused'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.directory_identity(retained), original_directory)
        self.assertEqual(upgrade.sha(retained / 'index.js'), self.old)
        self.assertEqual(upgrade.sha(target / 'index.js'), self.new)
        self.assertFalse(list((self.plugins.parent / 'temp').glob('vortex-agent-failed-*')))
        self.assertFalse(list(upgrade.UPGRADES.glob('*/upgrade.json')))

    def test_keyboard_interrupt_after_swap_restores_old_plugin(self):
        actual = upgrade.package
        def validate(directory, expected, version=None, **kwargs):
            if directory == self.plugins / 'vortex-agent' and expected == self.new:
                raise KeyboardInterrupt('synthetic interruption')
            return actual(directory, expected, version, **kwargs)
        with patch.object(upgrade, 'package', validate):
            with self.assertRaises(KeyboardInterrupt):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertTrue(self.marker.exists())

    def test_failed_swap_preserves_concurrent_foreign_target_in_place(self):
        actual = Path.rename
        target = self.plugins / 'vortex-agent'
        def rename(source, destination):
            if source.name.startswith('vortex-agent-upgrade-') and destination == target:
                target.mkdir()
                (target / 'foreign-sentinel').write_bytes(b'preserve in place')
                raise OSError('synthetic concurrent target')
            return actual(source, destination)
        with patch.object(Path, 'rename', rename):
            with self.assertRaisesRegex((RuntimeError, OSError), 'rollback refused|concurrent target'):
                upgrade.install(self.new, self.old)
        self.assertEqual((target / 'foreign-sentinel').read_bytes(), b'preserve in place')
        retained = list((self.plugins.parent / 'temp').glob('vortex-agent-old-*/index.js'))
        self.assertEqual(len(retained), 1)
        self.assertEqual(upgrade.sha(retained[0]), self.old)
        self.assertTrue(self.marker.exists())

    def test_unexpected_owned_plugin_file_is_preserved_and_refused(self):
        extra = self.plugins / 'vortex-agent/primary-added'
        extra.write_bytes(b'preserve')
        with self.assertRaisesRegex(RuntimeError, 'Unexpected plugin contents'):
            upgrade.install(self.new, self.old)
        self.assertEqual(extra.read_bytes(), b'preserve')

    def matching_target(self):
        for name in ['index.js', 'info.json', 'LICENSE.md', 'THIRD-PARTY-NOTICES.md', 'provenance.json']:
            (self.plugins / 'vortex-agent' / name).write_bytes((self.source / name).read_bytes())
        return self.plugins / 'vortex-agent/provenance.json'

    def test_current_package_requires_third_party_notices_before_any_swap(self):
        (self.source / 'THIRD-PARTY-NOTICES.md').unlink()
        with self.assertRaisesRegex(RuntimeError, 'requires pinned third-party notices'):
            upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)
        self.assertTrue(self.marker.exists())

    def test_license_bytes_are_verified_even_when_runtime_bundle_is_unchanged(self):
        (self.source / 'THIRD-PARTY-NOTICES.md').write_bytes(b'changed notice')
        with self.assertRaisesRegex(RuntimeError, 'License file pin mismatch'):
            upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)

    def test_four_file_package_is_only_accepted_as_explicit_pinned_historical_target(self):
        old = self.plugins / 'vortex-agent'
        with self.assertRaisesRegex(RuntimeError, 'requires pinned third-party notices'):
            upgrade.package(old, self.old)
        upgrade.package(old, self.old, allow_historical=True)
        metadata = old / 'provenance.json'
        value = json.loads(metadata.read_text()); value['packageSchemaVersion'] = 2
        metadata.write_text(json.dumps(value))
        with self.assertRaisesRegex(RuntimeError, 'requires pinned third-party notices'):
            upgrade.package(old, self.old, allow_historical=True)

    def test_source_repository_offer_must_match_package_source_project(self):
        metadata = self.source / 'provenance.json'
        value = json.loads(metadata.read_text())
        for repository in ['https://example.invalid/foreign',
                           'https://github.com/Antrakt92/vortex-nexus-modding-mcp-extra',
                           'https://github.com/Other/vortex-nexus-modding-mcp', None, [], {}]:
            with self.subTest(repository=repository):
                value['sourceOffer']['repository'] = repository
                metadata.write_text(json.dumps(value))
                with self.assertRaisesRegex(RuntimeError, 'source repository contract'):
                    upgrade.install(self.new, self.old)
                self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)

    def test_renamed_and_previous_repository_offers_identify_the_same_package(self):
        metadata = self.source / 'provenance.json'
        value = json.loads(metadata.read_text())
        for repository in ['https://github.com/Antrakt92/vortex-nexus-modding-mcp',
                           'https://github.com/Antrakt92/Nexus-Modding-Tools']:
            with self.subTest(repository=repository):
                value['sourceOffer']['repository'] = repository
                metadata.write_text(json.dumps(value))
                self.assertEqual(upgrade.package(self.source, self.new)['sourceOffer']['repository'], repository)

    def test_current_package_requires_complete_shared_source_pins(self):
        current = json.loads((self.source / 'provenance.json').read_bytes())
        pins = current['sources']
        extra = self.maintained / 'unexpected.cjs'
        extra.write_bytes(b'Synthetic unlisted source file')
        for invalid in ({}, {name: pin for name, pin in pins.items() if name != 'guard.cjs'},
                        {name: pin for name, pin in pins.items() if name != INVENTORY.name},
                        {**pins, extra.name: upgrade.sha(extra)}):
            with self.subTest(count=len(invalid)), self.assertRaisesRegex(RuntimeError, 'source inventory'):
                upgrade.verify_sources({**current, 'sources': invalid})
        upgrade.verify_sources(current)
        relocated = self.maintained / INVENTORY.name
        relocated.write_text(json.dumps(json.loads(relocated.read_bytes()), indent=4), encoding='utf-8')
        with self.assertRaisesRegex(RuntimeError, 'source inventory'):
            upgrade.verify_sources({**current, 'sources': {**pins, INVENTORY.name: upgrade.sha(relocated)}})

    def test_incomplete_source_inventory_stops_install_and_sync_before_staging(self):
        installed = self.matching_target()
        before = installed.read_bytes()
        metadata = self.source / 'provenance.json'
        value = json.loads(metadata.read_bytes())
        del value['sources']['extension.cjs']
        metadata.write_text(json.dumps(value), encoding='utf-8')
        fresh = self.root / 'fresh-plugins'
        fresh.mkdir()
        with patch.object(upgrade, 'PLUGINS', fresh), self.assertRaisesRegex(RuntimeError, 'source inventory'):
            upgrade.install(self.new)
        self.assertEqual(list(fresh.iterdir()), [])
        with self.assertRaisesRegex(RuntimeError, 'source inventory'):
            upgrade.sync_provenance(self.new)
        self.assertEqual(installed.read_bytes(), before)

    def test_metadata_sync_migrates_previous_repository_offer_without_bundle_change(self):
        receipt = self.matching_target()
        previous = json.loads(receipt.read_text())
        previous['sourceOffer']['repository'] = 'https://github.com/Antrakt92/Nexus-Modding-Tools'
        previous['sources'] = {}
        receipt.write_text(json.dumps(previous))
        metadata = self.source / 'provenance.json'
        current = json.loads(metadata.read_text())
        current['sourceOffer']['repository'] = 'https://github.com/Antrakt92/vortex-nexus-modding-mcp'
        metadata.write_text(json.dumps(current))
        marker = self.marker.read_bytes()
        upgrade.sync_provenance(self.new)
        self.assertEqual(json.loads(receipt.read_text())['sourceOffer'], current['sourceOffer'])
        self.assertEqual(upgrade.sha(receipt.parent / 'index.js'), self.new)
        self.assertEqual(self.marker.read_bytes(), marker)

    def test_metadata_sync_refuses_foreign_plugin_identity(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        info = self.plugins / 'vortex-agent/info.json'
        info.write_text(json.dumps({'id': 'foreign-plugin', 'version': '1.1.0'}))
        with self.assertRaisesRegex(RuntimeError, 'identity'):
            upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)

    def test_metadata_sync_preserves_valid_target_when_package_license_pins_differ(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        license = self.source / 'LICENSE.md'
        license.write_bytes(b'Synthetic revised license')
        metadata = self.source / 'provenance.json'
        value = json.loads(metadata.read_bytes())
        value['licenseFileSHA256']['LICENSE.md'] = upgrade.sha(license)
        metadata.write_text(json.dumps(value), encoding='utf-8')
        upgrade.package(self.source, self.new)
        with self.assertRaisesRegex(RuntimeError, 'Installed license files differ'):
            upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)
        upgrade.package(receipt.parent, self.new)

    def test_metadata_sync_refuses_target_replaced_after_staging(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        actual = upgrade.receipt_pins
        calls = 0

        def receipt_pins():
            nonlocal calls
            calls += 1
            if calls == 2:
                receipt.parent.rename(receipt.parent.with_name('retained'))
                package(receipt.parent, '1.1.0', b'synthetic new bundle', maintained=self.maintained)
                receipt.write_bytes(original)
            return actual()

        with patch.object(upgrade, 'receipt_pins', receipt_pins):
            with self.assertRaisesRegex(RuntimeError, 'Installed plugin changed'):
                upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)
        self.assertEqual(receipt.parent.with_name('retained').joinpath('provenance.json').read_bytes(), original)
        self.assertEqual(list((self.plugins.parent / 'temp').iterdir()), [])

    def test_snapshot_refuses_a_protected_file_changed_before_it_is_read(self):
        game = self.root / 'game'
        game.mkdir()
        protected = game / 'vortex.deployment.json'
        protected.write_bytes(b'original')
        output = self.root / 'snapshots'
        open_file = Path.open

        def mutate_on_open(path, *args, **kwargs):
            if path == protected and args == ('rb',):
                with open_file(path, 'wb') as changed:
                    changed.write(b'updated file')
            return open_file(path, *args, **kwargs)

        with patch.object(upgrade, 'STATE', output), patch.object(Path, 'open', mutate_on_open):
            with self.assertRaisesRegex(RuntimeError, 'Protected file changed'):
                upgrade.snapshot('before', [str(game)])
        self.assertFalse(output.exists())

    def test_snapshot_uses_a_stable_hardlinked_file(self):
        game = self.root / 'game'
        game.mkdir()
        content = b'protected content'
        original = self.root / 'preserved'
        original.write_bytes(content)
        protected = game / 'vortex.deployment.json'
        protected.hardlink_to(original)
        output = self.root / 'snapshots'
        with patch.object(upgrade, 'STATE', output):
            upgrade.snapshot('before', [str(game)])
        baseline = json.loads((output / 'before.snapshot.json').read_text(encoding='utf-8'))
        self.assertEqual(baseline[str(protected)], {'size': len(content), 'sha256': hashlib.sha256(content).hexdigest()})
        self.assertEqual(original.read_bytes(), content)

    def test_snapshot_flush_failure_leaves_the_label_available_for_retry(self):
        game = self.root / 'game'
        game.mkdir()
        protected = game / 'vortex.deployment.json'
        content = b'protected content'
        protected.write_bytes(content)
        output = self.root / 'snapshots'
        destination = output / 'before.snapshot.json'
        with patch.object(upgrade, 'STATE', output):
            with patch.object(upgrade.os, 'fsync', side_effect=OSError('synthetic snapshot flush failure')):
                with self.assertRaisesRegex(OSError, 'synthetic snapshot flush failure'):
                    upgrade.snapshot('before', [str(game)])
            self.assertEqual(list(output.iterdir()), [])
            upgrade.snapshot('before', [str(game)])
        self.assertEqual(list(output.iterdir()), [destination])
        self.assertEqual(json.loads(destination.read_text(encoding='utf-8'))[str(protected)],
                         {'size': len(content), 'sha256': hashlib.sha256(content).hexdigest()})

    def test_snapshot_preserves_a_competing_final_file(self):
        game = self.root / 'game'
        game.mkdir()
        output = self.root / 'snapshots'
        destination = output / 'before.snapshot.json'
        publish = upgrade.publish_upgrade_receipt

        def publish_with_collision(staged, final):
            final.write_bytes(b'other snapshot')
            return publish(staged, final)

        with patch.object(upgrade, 'STATE', output), \
                patch.object(upgrade, 'publish_upgrade_receipt', side_effect=publish_with_collision):
            with self.assertRaises(FileExistsError):
                upgrade.snapshot('before', [str(game)])
        self.assertEqual(destination.read_bytes(), b'other snapshot')
        self.assertEqual(list(output.iterdir()), [destination])

    def test_snapshot_rejects_a_new_protected_file_during_census(self):
        game = self.root / 'game'
        game.mkdir()
        baseline = game / 'vortex.deployment.json'
        baseline.write_bytes(b'baseline')
        added = game / 'vortex.deployment.extra.json'
        output = self.root / 'snapshots'
        open_file = Path.open

        def add_during_read(path, *args, **kwargs):
            if path == baseline and args == ('rb',):
                added.write_bytes(b'new deployment record')
            return open_file(path, *args, **kwargs)

        with patch.object(upgrade, 'STATE', output), patch.object(Path, 'open', add_during_read):
            with self.assertRaisesRegex(RuntimeError, 'Protected file inventory changed'):
                upgrade.snapshot('before', [str(game)])
        self.assertFalse(output.exists())

    def test_snapshot_refuses_protected_symlink_and_linked_subtree(self):
        game = self.root / 'game'
        (game / 'r6').mkdir(parents=True)
        outside = self.root / 'outside'
        outside.mkdir()
        real = outside / 'records.reds'
        real.write_bytes(b'unchanged')
        output = self.root / 'snapshots'
        for alias, target, is_directory in (
            (game / 'vortex.deployment.json', real, False),
            (game / 'r6/scripts', outside, True),
            (self.plugins / 'linked-plugin', outside, True),
        ):
            with self.subTest(alias=alias.name):
                try:
                    alias.symlink_to(target, target_is_directory=is_directory)
                except OSError as error:
                    self.skipTest('Symlink creation unavailable: ' + str(error))
                try:
                    with patch.object(upgrade, 'STATE', output):
                        with self.assertRaisesRegex(RuntimeError, 'Reparse path refused'):
                            upgrade.snapshot(alias.name, [str(game)])
                finally:
                    if is_directory:
                        alias.rmdir()
                    else:
                        alias.unlink()
                self.assertFalse(output.exists())
        self.assertEqual(real.read_bytes(), b'unchanged')

    def test_snapshot_comparison_requires_distinct_source_files(self):
        report_dir = self.root / 'snapshots'
        report_dir.mkdir()
        baseline = report_dir / 'before.snapshot.json'
        baseline.write_bytes(b'{}')
        (report_dir / 'alias.snapshot.json').hardlink_to(baseline)
        with patch.object(upgrade, 'STATE', report_dir):
            for second in ('before', 'alias'):
                with self.subTest(second=second):
                    with self.assertRaisesRegex(RuntimeError, 'two distinct snapshot files'):
                        upgrade.compare('before', second)
        self.assertFalse((report_dir / 'protected-state-comparison.json').exists())

    def test_snapshot_comparison_does_not_write_through_hardlink(self):
        report_dir = self.root / 'snapshots'
        report_dir.mkdir()
        for label in ('before', 'after'):
            (report_dir / (label + '.snapshot.json')).write_bytes(b'{}')
        sentinel = self.root / 'protected.json'
        sentinel.write_bytes(b'preserve protected bytes')
        report = report_dir / 'protected-state-comparison.json'
        report.hardlink_to(sentinel)
        with patch.object(upgrade, 'STATE', report_dir):
            upgrade.compare('before', 'after')
        self.assertEqual(sentinel.read_bytes(), b'preserve protected bytes')
        self.assertIs(json.loads(report.read_bytes())['unchanged'], True)

    def test_metadata_sync_refuses_different_runtime_workspace(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        source = self.source / 'provenance.json'
        value = json.loads(source.read_text())
        value['workspaceRoot'] = str(self.root / 'foreign-workspace')
        source.write_text(json.dumps(value))
        with self.assertRaisesRegex(RuntimeError, 'runtime workspace differs'):
            upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)

    def test_metadata_sync_refuses_source_contract_and_source_hash_drift(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        provenance = self.source / 'provenance.json'
        data = json.loads(provenance.read_text())
        data['protocol'] = 'foreign-protocol'
        provenance.write_text(json.dumps(data))
        with self.assertRaisesRegex(RuntimeError, 'contract'):
            upgrade.sync_provenance(self.new)
        data['protocol'] = 'vortex-agent/1'
        (self.maintained / 'bridge.mjs').write_bytes(b'changed source')
        provenance.write_text(json.dumps(data))
        with self.assertRaisesRegex(RuntimeError, 'source provenance'):
            upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)

    def test_metadata_sync_atomic_replace_failure_preserves_exact_old_metadata(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        source = self.source / 'provenance.json'
        data = json.loads(source.read_text())
        data['evidence'] = 'new synthetic metadata'
        source.write_text(json.dumps(data))
        with patch.object(upgrade.os, 'replace', side_effect=OSError('synthetic replace failure')):
            with self.assertRaisesRegex(OSError, 'replace failure'):
                upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)
        self.assertEqual({p.name for p in receipt.parent.iterdir()}, {'index.js', 'LICENSE.md', 'THIRD-PARTY-NOTICES.md', 'info.json', 'provenance.json'})

    def test_metadata_sync_does_not_publish_changed_staged_metadata(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        pins = upgrade.receipt_pins
        before = pins()

        def change_staged_metadata():
            for staged in (self.plugins.parent / 'temp').glob('vortex-agent-provenance-*.tmp'):
                staged.write_bytes(b'{}\n')
            return pins()

        stdout = io.StringIO()
        with patch.object(upgrade, 'receipt_pins', change_staged_metadata), contextlib.redirect_stdout(stdout):
            with self.assertRaisesRegex(RuntimeError, 'Prepared provenance changed'):
                upgrade.sync_provenance(self.new)
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(receipt.read_bytes(), original)
        self.assertEqual(pins(), before)

    def test_metadata_sync_cleanup_failure_preserves_original_replace_error(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        unlink = Path.unlink

        def fail_cleanup(file, *args, **kwargs):
            if file.name.startswith('vortex-agent-provenance-'):
                raise PermissionError('synthetic staging cleanup failure')
            return unlink(file, *args, **kwargs)

        stdout = io.StringIO()
        with patch.object(upgrade.os, 'replace', side_effect=OSError('synthetic replace failure')), \
                patch.object(Path, 'unlink', fail_cleanup), contextlib.redirect_stdout(stdout):
            with self.assertRaisesRegex(OSError, 'synthetic replace failure') as failure:
                upgrade.sync_provenance(self.new)
        self.assertEqual(failure.exception.__notes__, ['Prepared provenance cleanup failed; staging file retained'])
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(receipt.read_bytes(), original)
        staged, = (self.plugins.parent / 'temp').glob('vortex-agent-provenance-*.tmp')
        self.assertEqual(staged.read_bytes(), (self.source / 'provenance.json').read_bytes())

    def test_metadata_sync_refuses_success_after_unverified_replacement(self):
        receipt = self.matching_target()
        publish = upgrade.os.replace
        kept = self.root / 'retained-result'

        def move_replaced_metadata(source, destination):
            publish(source, destination)
            receipt.rename(kept)
            receipt.write_bytes(kept.read_bytes())
            self.assertFalse(receipt.samefile(kept))

        stdout = io.StringIO()
        pins = upgrade.receipt_pins()
        with patch.object(upgrade.os, 'replace', side_effect=move_replaced_metadata), contextlib.redirect_stdout(stdout):
            with self.assertRaisesRegex(RuntimeError, 'Provenance sync outcome uncertain'):
                upgrade.sync_provenance(self.new)
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(receipt.read_bytes(), kept.read_bytes())
        self.assertFalse(receipt.samefile(kept))
        self.assertEqual(upgrade.receipt_pins(), pins)

    def test_metadata_sync_rechecks_maintained_sources_after_staging_metadata(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        source = self.maintained / 'bridge.mjs'
        actual = upgrade.os.fsync
        def fsync(descriptor):
            actual(descriptor)
            if any((self.plugins.parent / 'temp').glob('vortex-agent-provenance-*.tmp')):
                source.write_bytes(b'changed during metadata staging')
        with patch.object(upgrade.os, 'fsync', fsync):
            with self.assertRaisesRegex(RuntimeError, 'source provenance'):
                upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), original)

    def test_metadata_sync_refuses_concurrent_installer_and_preserves_its_lock(self):
        receipt = self.matching_target()
        original = receipt.read_bytes()
        locks = self.root / 'upgrades'
        locks.mkdir()
        lock = locks / 'install.lock'
        lock.write_bytes(b'synthetic other owner')
        with self.assertRaises(FileExistsError):
            upgrade.sync_provenance(self.new)
        self.assertEqual(lock.read_bytes(), b'synthetic other owner')
        self.assertEqual(receipt.read_bytes(), original)

    def test_separate_workspaces_cannot_install_to_the_same_destination(self):
        destination_lock = self.plugins.parent / '.vortex-agent-install.lock'
        other_workspace = self.root / 'other-workspace'
        other_upgrades = other_workspace / 'upgrades'
        other_receipts = other_workspace / 'receipts'
        other_source = other_workspace / 'source'
        other_receipts.mkdir(parents=True)
        other_marker = other_receipts / 'unresolved.json'
        other_marker.write_bytes(b'{"requestId":"other-pending"}')
        target = self.plugins / 'vortex-agent'
        target_generation = upgrade.package_generation(target)
        with upgrade.install_lock():
            owner_bytes = destination_lock.read_bytes()
            with patch.object(upgrade, 'ROOT', other_workspace), \
                    patch.object(upgrade, 'SOURCE', other_source), \
                    patch.object(upgrade, 'UPGRADES', other_upgrades), \
                    patch.object(upgrade, 'RECEIPTS', other_receipts):
                other_bundle = package(other_source, '1.1.0', b'second workspace bundle',
                                       maintained=self.maintained)
                with self.assertRaises(FileExistsError):
                    upgrade.install(other_bundle, self.old)
                self.assertEqual(list(other_upgrades.iterdir()), [])
            self.assertEqual(destination_lock.read_bytes(), owner_bytes)
            self.assertEqual(upgrade.package_generation(target), target_generation)
        self.assertFalse(destination_lock.exists())
        self.assertEqual(other_marker.read_bytes(), b'{"requestId":"other-pending"}')
        with patch.object(upgrade, 'UPGRADES', other_upgrades), \
                patch.object(upgrade, 'RECEIPTS', other_receipts):
            with upgrade.install_lock():
                self.assertTrue(destination_lock.is_file())
        self.assertFalse(destination_lock.exists())
        self.assertEqual(list(other_upgrades.iterdir()), [])

    def test_metadata_sync_success_preserves_receipts_bundle_and_unrelated_files(self):
        receipt = self.matching_target()
        marker = self.marker.read_bytes()
        data = json.loads((self.source / 'provenance.json').read_text())
        data['evidence'] = 'new verified metadata'
        (self.source / 'provenance.json').write_text(json.dumps(data))
        upgrade.sync_provenance(self.new)
        self.assertEqual(receipt.read_bytes(), (self.source / 'provenance.json').read_bytes())
        self.assertEqual(upgrade.sha(receipt.parent / 'index.js'), self.new)
        self.assertEqual(self.marker.read_bytes(), marker)
        self.assertEqual((self.plugins / 'unrelated/sentinel').read_bytes(), b'untouched')
        self.assertFalse((self.root / 'upgrades/install.lock').exists())

    def test_external_metadata_sync_uses_exact_matching_bundle_and_original_runtime(self):
        target = self.matching_target()
        metadata = self.source / 'provenance.json'
        data = json.loads(metadata.read_text()); data['evidence'] = 'external verified source package'
        metadata.write_text(json.dumps(data))
        before = {str(p): p.read_bytes() for p in self.plugins.rglob('*') if p.is_file()}
        receipts = upgrade.receipt_pins()
        # The default build is a different historical bundle. It must not be
        # copied, inspected as our source or used to select a receipt workspace.
        historical = self.root / 'historical-build'
        package(historical, '1.0.4', b'different historical default bundle', historical=True)
        with patch.object(upgrade, 'SOURCE', historical), patch.object(upgrade, 'stopped', side_effect=AssertionError('metadata-only')):
            upgrade.sync_provenance(self.new, package_root=str(self.source))
        self.assertEqual(target.read_bytes(), metadata.read_bytes())
        self.assertEqual(upgrade.receipt_pins(), receipts)
        for filename, raw in before.items():
            if Path(filename) != target:
                self.assertEqual(Path(filename).read_bytes(), raw)
        self.assertEqual(upgrade.sha(target.parent / 'index.js'), self.new)
        self.assertFalse((self.root / 'upgrades/install.lock').exists())

    def test_external_metadata_sync_refuses_wrong_runtime_bundle_sources_or_reparse(self):
        target = self.matching_target(); original = target.read_bytes(); receipts = upgrade.receipt_pins()
        external = self.root / 'external'
        package(external, '1.1.0', b'synthetic new bundle', maintained=self.maintained)
        metadata = external / 'provenance.json'; valid = json.loads(metadata.read_text())
        for name in ['runtime', 'source', 'bundle', 'schema']:
            with self.subTest(name=name):
                value = json.loads(json.dumps(valid)); metadata.write_text(json.dumps(value))
                (external / 'index.js').write_bytes(b'synthetic new bundle')
                if name == 'runtime': value['workspaceRoot'] = str(self.root / 'wrong-runtime')
                elif name == 'source': value['sources']['bridge.mjs'] = '0' * 64
                elif name == 'bundle': (external / 'index.js').write_bytes(b'other bundle')
                elif name == 'schema': value['packageSchemaVersion'] = 1
                metadata.write_text(json.dumps(value))
                with self.assertRaises((RuntimeError, FileNotFoundError)):
                    upgrade.sync_provenance(self.new, package_root=str(external))
                self.assertEqual(target.read_bytes(), original); self.assertEqual(upgrade.receipt_pins(), receipts)
        metadata.write_text(json.dumps(valid)); (external / 'index.js').write_bytes(b'synthetic new bundle')
        alias = self.root / 'external-alias'; alias.symlink_to(external, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'Reparse'):
            upgrade.sync_provenance(self.new, package_root=str(alias))
        self.assertEqual(target.read_bytes(), original); self.assertEqual(upgrade.receipt_pins(), receipts)
        with self.assertRaisesRegex(RuntimeError, 'absolute path'):
            upgrade.sync_provenance(self.new, package_root='relative/package')

    def test_external_metadata_sync_still_refuses_installed_bundle_mismatch(self):
        target = self.plugins / 'vortex-agent/provenance.json'
        original = target.read_bytes(); receipts = upgrade.receipt_pins()
        with self.assertRaisesRegex(RuntimeError, 'bundle pin mismatch'):
            upgrade.sync_provenance(self.new, package_root=str(self.source))
        self.assertEqual(target.read_bytes(), original); self.assertEqual(upgrade.receipt_pins(), receipts)

    def test_metadata_sync_accepts_an_external_package_root(self):
        with patch.object(upgrade, 'sync_provenance') as sync:
            upgrade.main(['sync-provenance', '--expected-sha', self.new, '--package-root', str(self.source)])
        sync.assert_called_once_with(self.new, package_root=str(self.source))

    def test_cli_rejects_options_outside_the_selected_mode_before_dispatch(self):
        cases = [
            (['snapshot', 'one'], ('--expected-sha', '--from-sha', '--package-root'), 'snapshot'),
            (['compare', 'one', 'two'], ('--expected-sha', '--from-sha', '--package-root', '--game-root'), 'compare'),
            (['install', '--expected-sha', self.new], ('--from-sha', '--game-root'), 'install'),
            (['upgrade', '--expected-sha', self.new, '--from-sha', self.old], ('--game-root',), 'install'),
            (['sync-provenance', '--expected-sha', self.new], ('--from-sha', '--game-root'), 'sync_provenance'),
        ]
        for arguments, unsupported, handler in cases:
            for flag in unsupported:
                for value in (str(self.source), ''):
                    with self.subTest(mode=arguments[0], flag=flag, value=value), patch.object(upgrade, handler) as invoke:
                        with contextlib.redirect_stderr(io.StringIO()) as output, self.assertRaises(SystemExit) as error:
                            upgrade.main([*arguments, flag, value])
                        self.assertEqual(error.exception.code, 2)
                        self.assertIn(flag + ' is not supported for ' + arguments[0], output.getvalue())
                        invoke.assert_not_called()

    def test_installer_lock_cleanup_does_not_delete_a_replacement_owner(self):
        with self.assertRaisesRegex(RuntimeError, 'ownership changed'):
            with upgrade.install_lock():
                (self.root / 'upgrades/install.lock').write_bytes(b'synthetic replacement owner')
        self.assertEqual((self.root / 'upgrades/install.lock').read_bytes(), b'synthetic replacement owner')

    def test_failed_installer_lock_flush_leaves_no_active_lock_and_can_retry(self):
        with patch.object(upgrade.os, 'fsync', side_effect=OSError('synthetic lock flush failure')):
            with self.assertRaisesRegex(OSError, 'synthetic lock flush failure'):
                with upgrade.install_lock():
                    self.fail('Installer ran without a durably initialized lock')
        self.assertEqual(list(upgrade.UPGRADES.iterdir()), [])
        with upgrade.install_lock():
            self.assertTrue((upgrade.UPGRADES / 'install.lock').is_file())
        self.assertEqual(list(upgrade.UPGRADES.iterdir()), [])

    @unittest.skipUnless(upgrade.os.name == 'nt', 'Windows reserved-name rename')
    def test_interruption_after_windows_lock_rename_releases_exact_owned_lock(self):
        rename = Path.rename
        lock = upgrade.UPGRADES / 'install.lock'

        def interrupted_rename(file, destination):
            renamed = rename(file, destination)
            if destination == lock:
                raise KeyboardInterrupt('synthetic interrupt after lock rename')
            return renamed

        with patch.object(Path, 'rename', interrupted_rename):
            with self.assertRaisesRegex(KeyboardInterrupt, 'after lock rename'):
                with upgrade.install_lock():
                    self.fail('Installer ran after lock acquisition was interrupted')
        self.assertFalse(lock.exists())
        with upgrade.install_lock():
            self.assertTrue(lock.exists())
        self.assertEqual(list(upgrade.UPGRADES.iterdir()), [])

    @unittest.skipUnless(upgrade.os.name == 'nt', 'Windows reserved-name rename')
    def test_windows_lock_rename_cannot_admit_identical_replacement(self):
        rename = Path.rename
        lock = upgrade.UPGRADES / 'install.lock'
        for interrupt in (False, True):
            with self.subTest(interrupt=interrupt):
                formerly_owned = upgrade.UPGRADES / 'formerly-owned'
                staged_replacements = []

                def replaced_rename(file, destination):
                    renamed = rename(file, destination)
                    if destination == lock:
                        rename(lock, formerly_owned)
                        lock.write_bytes(formerly_owned.read_bytes())
                        file.write_bytes(b'ordinary independent staging output')
                        staged_replacements.append(file)
                        if interrupt:
                            raise KeyboardInterrupt('synthetic interrupt after lock rename')
                    return renamed

                expected_error = KeyboardInterrupt if interrupt else RuntimeError
                expected_message = 'after lock rename' if interrupt else 'Published installer lock could not be verified'
                with patch.object(Path, 'rename', replaced_rename):
                    with self.assertRaisesRegex(expected_error, expected_message):
                        with upgrade.install_lock():
                            self.fail('Installer ran with an unverified lock')
                self.assertEqual(lock.read_bytes(), formerly_owned.read_bytes())
                self.assertFalse(lock.samefile(formerly_owned))
                staged_replacement, = staged_replacements
                self.assertEqual(staged_replacement.read_bytes(), b'ordinary independent staging output')
                with self.assertRaises(FileExistsError):
                    with upgrade.install_lock():
                        self.fail('Installer displaced an unverified lock')
                lock.unlink()
                formerly_owned.unlink()

    def test_posix_pending_lock_cleanup_failure_releases_our_published_lock(self):
        filesystem = Mock(wraps=upgrade.os)
        filesystem.name = 'posix'
        unlink = Path.unlink
        pending = []

        def fail_pending_cleanup(file, *args, **kwargs):
            if file.name.startswith('.install-lock-'):
                lock = file.with_name('install.lock')
                self.assertTrue(lock.samefile(file))
                pending.append(file)
                raise OSError('synthetic pending lock cleanup failure')
            return unlink(file, *args, **kwargs)

        with patch.object(upgrade, 'os', filesystem), patch.object(Path, 'unlink', fail_pending_cleanup):
            with self.assertRaisesRegex(OSError, 'synthetic pending lock cleanup failure'):
                with upgrade.install_lock():
                    self.fail('Installer ran after lock initialization failed')
        filesystem.link.assert_called_once()
        self.assertFalse((upgrade.UPGRADES / 'install.lock').exists())
        self.assertEqual(list(upgrade.UPGRADES.iterdir()), pending)
        with upgrade.install_lock():
            self.assertTrue((upgrade.UPGRADES / 'install.lock').is_file())
        self.assertEqual(list(upgrade.UPGRADES.iterdir()), pending)

    def test_maintained_source_changed_during_staging_refuses_swap(self):
        source = self.maintained / 'bridge.mjs'
        calls = 0
        def stopped():
            nonlocal calls
            calls += 1
            if calls == 2:
                source.write_bytes(b'changed source')
        with patch.object(upgrade, 'stopped', stopped):
            with self.assertRaisesRegex(RuntimeError, 'source provenance'):
                upgrade.install(self.new, self.old)
        self.assertEqual(upgrade.sha(self.plugins / 'vortex-agent/index.js'), self.old)


class ProcessGuardTests(unittest.TestCase):
    def result(self, names=None):
        names = ['explorer.exe'] if names is None else names
        return upgrade.subprocess.CompletedProcess([], 0,
            json.dumps({'schema': 1, 'complete': True, 'count': len(names), 'names': names}), '')

    def invoke(self, result):
        with patch.object(upgrade.shutil, 'which', return_value=str(MODULE.with_name('node.exe'))), \
            patch.object(upgrade.subprocess, 'run', return_value=result) as run:
            upgrade.stopped()
            return run

    def test_uses_absolute_maintained_guard_in_hidden_bounded_node_process(self):
        run = self.invoke(self.result())
        args, kwargs = run.call_args
        self.assertTrue(Path(args[0][0]).is_absolute())
        self.assertEqual(args[0][-1], str(MODULE.resolve().with_name('guard.cjs')))
        self.assertIn('.processNames()', args[0][2])
        self.assertEqual(kwargs['timeout'], 15)
        self.assertEqual(kwargs['creationflags'], upgrade.subprocess.CREATE_NO_WINDOW if upgrade.os.name == 'nt' else 0)

    def test_all_protected_processes_are_refused_case_insensitively(self):
        for name in ['Vortex.exe', 'Cyberpunk2077.exe', 'REDprelauncher.exe', 'ACU.exe', 'SkyrimSE.exe',
            'SkyrimVR.exe', 'skse64_loader.exe', 'sksevr_loader.exe', 'Fallout4.exe', 'f4se_loader.exe']:
            with self.subTest(name=name), self.assertRaisesRegex(RuntimeError, 'still running'):
                self.invoke(self.result([name.swapcase()]))

    def test_process_census_receives_only_windows_runtime_environment(self):
        expected = {'SYSTEMROOT': str(Path(MODULE.anchor) / 'Windows'), 'PATH': str(MODULE.parent)}
        ambient = {'NODE_OPTIONS': 'not-a-process-option', 'NODE_PATH': 'unused-test-module-path',
                   'NEXUS_PUBLISH_KEY': 'unused-test-value'}
        with patch.dict(upgrade.os.environ, {**expected, **ambient}, clear=True):
            run = self.invoke(self.result())
        self.assertEqual(run.call_args.kwargs['env'], expected)

    def test_each_call_enumerates_fresh_instead_of_caching_absence(self):
        with patch.object(upgrade.shutil, 'which', return_value=str(MODULE.with_name('node.exe'))), \
            patch.object(upgrade.subprocess, 'run', side_effect=[self.result(), self.result(['Vortex.exe'])]) as run:
            upgrade.stopped()
            with self.assertRaisesRegex(RuntimeError, 'still running'):
                upgrade.stopped()
        self.assertEqual(run.call_count, 2)

    def test_malformed_or_incomplete_snapshot_is_never_proof_of_stopped_processes(self):
        valid = json.loads(self.result().stdout)
        snapshots = [None, [], {}, {**valid, 'schema': True}, {**valid, 'schema': 2},
            {**valid, 'complete': False}, {**valid, 'complete': 1}, {**valid, 'count': True},
            {**valid, 'count': 0}, {**valid, 'count': 2}, {**valid, 'extra': True},
            {**valid, 'names': 'explorer.exe'}, {**valid, 'names': [None]},
            {**valid, 'names': ['']}, {**valid, 'names': ['a' * 261]},
            {**valid, 'names': ['C:/Vortex.exe']}, {**valid, 'names': ['Vortex.exe\n']}]
        for value in snapshots:
            with self.subTest(snapshot=value), self.assertRaisesRegex(RuntimeError, 'Unverifiable'):
                self.invoke(upgrade.subprocess.CompletedProcess([], 0, json.dumps(value), ''))
        for value in ['', '{bad json', ' ' * (1024 * 1024 + 1)]:
            with self.subTest(output_length=len(value)), self.assertRaisesRegex(RuntimeError, 'Unverifiable'):
                self.invoke(upgrade.subprocess.CompletedProcess([], 0, value, ''))

    def test_nonzero_exit_or_stderr_refuses_even_with_plausible_snapshot(self):
        for code, stderr in [(1, ''), (0, 'warning'), (-1, 'failure')]:
            with self.subTest(code=code, stderr=stderr), self.assertRaisesRegex(RuntimeError, 'Unverifiable'):
                self.invoke(upgrade.subprocess.CompletedProcess([], code, self.result().stdout, stderr))

    def test_missing_node_or_failed_timed_out_process_refuses(self):
        with patch.object(upgrade.shutil, 'which', return_value=None), \
            patch.object(upgrade.subprocess, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'Unverifiable'):
                upgrade.stopped()
            run.assert_not_called()
        for failure in [OSError('unavailable'), upgrade.subprocess.TimeoutExpired('node', 15),
            UnicodeDecodeError('utf-8', b'\xff', 0, 1, 'invalid')]:
            with self.subTest(failure=type(failure).__name__), \
                patch.object(upgrade.shutil, 'which', return_value=str(MODULE.with_name('node.exe'))), \
                patch.object(upgrade.subprocess, 'run', side_effect=failure):
                with self.assertRaisesRegex(RuntimeError, 'Unverifiable'):
                    upgrade.stopped()


if __name__ == '__main__':
    unittest.main()
