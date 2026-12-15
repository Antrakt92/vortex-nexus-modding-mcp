import contextlib
import base64
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from workspace_paths import workspace_root, context_root


class PortablePathsTests(unittest.TestCase):
    def fixture_installer(self, root):
        spec = importlib.util.spec_from_file_location('fixture_cli_audit', HERE / 'install.py')
        installer = importlib.util.module_from_spec(spec); spec.loader.exec_module(installer)
        target = Path(root) / 'cli'
        target.mkdir()
        archive = target / f'nexusmods-{installer.VERSION}-win-x64.zip'
        with zipfile.ZipFile(archive, 'w') as zipped:
            zipped.writestr('nexusmods.exe', b'Synthetic fixture; never executed')
            zipped.writestr('support/data.txt', b'Synthetic support data')
        data = archive.read_bytes()
        installer.ROOT, installer.SIZE, installer.SHA256 = target, len(data), hashlib.sha256(data).hexdigest()
        return installer

    def directory_link(self, link, destination):
        if sys.platform == 'win32':
            result = subprocess.run(['cmd.exe', '/c', 'mklink', '/J', str(link), str(destination)],
                capture_output=True, text=True, creationflags=subprocess.CREATE_NO_WINDOW)
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            link.symlink_to(destination, target_is_directory=True)

    @contextlib.contextmanager
    def watch_reads(self, watched_file):
        open_path = Path.open
        read_calls = []

        @contextlib.contextmanager
        def observe_open(path, *args, **kwargs):
            with open_path(path, *args, **kwargs) as stream:
                if path != watched_file:
                    yield stream
                    return
                original_read = stream.read

                def observe_read(*read_args):
                    read_calls.append(read_args)
                    return original_read(*read_args)

                with patch.object(stream, 'read', side_effect=observe_read):
                    yield stream

        with patch.object(Path, 'open', observe_open):
            yield read_calls

    def test_cli_output_junctions_and_dangling_leaf_are_refused_before_extraction(self):
        for placement in ['destination', 'nested', 'dangling', 'dangling-file-leaf']:
            with self.subTest(placement=placement), tempfile.TemporaryDirectory(prefix='cli link audit ') as root:
                installer = self.fixture_installer(root)
                outside = Path(root) / 'outside'; outside.mkdir()
                destination = installer.ROOT / installer.VERSION
                link = destination
                if placement == 'nested':
                    destination.mkdir(); link = destination / 'support'
                elif placement == 'dangling-file-leaf':
                    destination.mkdir(); link = destination / 'nexusmods.exe'
                self.directory_link(link, outside)
                if placement in ['dangling', 'dangling-file-leaf']:
                    outside.rmdir()
                with patch.object(installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')):
                    with self.assertRaisesRegex(RuntimeError, 'Reparse'):
                        installer.install()
                self.assertFalse((outside / 'nexusmods.exe').exists())
                self.assertFalse((outside / 'data.txt').exists())
                self.assertFalse((installer.ROOT / 'installation.json').exists())
                if placement == 'nested':
                    self.assertFalse((destination / 'nexusmods.exe').exists())

    def test_cli_configured_workspace_junction_is_refused_before_creating_output(self):
        with tempfile.TemporaryDirectory(prefix='cli workspace alias audit ') as root:
            physical = Path(root) / 'physical'
            physical.mkdir()
            alias = Path(root) / 'workspace-alias'
            self.directory_link(alias, physical)
            spec = importlib.util.spec_from_file_location('fixture_cli_workspace_alias', HERE / 'install.py')
            installer = importlib.util.module_from_spec(spec)
            with patch.dict(os.environ, {'NEXUS_WORKSPACE': str(alias)}):
                spec.loader.exec_module(installer)
            lstat_path = Path.lstat

            def no_descendant_lstat(path, *args, **kwargs):
                if path != alias and path.is_relative_to(alias):
                    self.fail('Installer probed below the workspace junction before refusal')
                return lstat_path(path, *args, **kwargs)

            with patch.object(Path, 'lstat', no_descendant_lstat), patch.object(
                installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')
            ):
                with self.assertRaisesRegex(RuntimeError, 'Reparse'):
                    installer.install()
            self.assertEqual(list(physical.iterdir()), [])

    def test_late_existing_file_mismatch_refuses_before_creating_earlier_missing_files(self):
        with tempfile.TemporaryDirectory(prefix='cli preflight audit ') as root:
            installer = self.fixture_installer(root)
            destination = installer.ROOT / installer.VERSION
            support = destination / 'support/data.txt'
            support.parent.mkdir(parents=True)
            support.write_bytes(b'Unrelated existing content')
            with patch.object(installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')):
                with self.assertRaisesRegex(RuntimeError, 'refusing overwrite'):
                    installer.install()
            self.assertEqual(support.read_bytes(), b'Unrelated existing content')
            self.assertFalse((destination / 'nexusmods.exe').exists())
            self.assertFalse((installer.ROOT / 'installation.json').exists())

    def test_existing_receipt_mismatch_refuses_before_creating_any_installed_files(self):
        with tempfile.TemporaryDirectory(prefix='cli receipt audit ') as root:
            installer = self.fixture_installer(root)
            receipt = installer.ROOT / 'installation.json'
            receipt.write_text('{"other":"installation"}', encoding='utf-8')
            with patch.object(installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')):
                with self.assertRaisesRegex(RuntimeError, 'receipt differs'):
                    installer.install()
            self.assertEqual(receipt.read_text(), '{"other":"installation"}')
            self.assertFalse((installer.ROOT / installer.VERSION).exists())

    def test_earlier_runtime_file_changes_before_receipt_publication(self):
        for phase in ('later runtime publication', 'receipt flush'):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory(prefix='cli final receipt audit ') as root:
                installer = self.fixture_installer(root)
                executable = installer.ROOT / installer.VERSION / 'nexusmods.exe'
                changed = b'Changed synthetic executable; never executed'
                publish = installer.publish_new_file
                flush = os.fsync
                flushes = 0

                def publish_with_drift(path, data, **options):
                    publish(path, data, **options)
                    if phase == 'later runtime publication' and path.name == 'data.txt':
                        executable.write_bytes(changed)

                def flush_with_drift(descriptor):
                    nonlocal flushes
                    flush(descriptor)
                    flushes += 1
                    if phase == 'receipt flush' and flushes == 3:
                        executable.write_bytes(changed)

                with (
                    patch.object(installer, 'publish_new_file', side_effect=publish_with_drift),
                    patch.object(installer.os, 'fsync', side_effect=flush_with_drift),
                    patch.object(installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')),
                    contextlib.redirect_stdout(io.StringIO()) as stdout,
                ):
                    with self.assertRaisesRegex(RuntimeError, 'Existing installation differs'):
                        installer.install()
                self.assertEqual(stdout.getvalue(), '')
                self.assertEqual(executable.read_bytes(), changed)
                self.assertFalse((installer.ROOT / 'installation.json').exists())
                self.assertEqual(list(installer.ROOT.rglob('.nexus-cli-install-*')), [])

    def test_reuse_refuses_a_receipt_moved_during_final_runtime_verification(self):
        with tempfile.TemporaryDirectory(prefix='cli retained receipt audit ') as root:
            installer = self.fixture_installer(root)
            receipt = installer.ROOT / 'installation.json'
            retained = receipt.with_name('retained-installation.json')
            executable = installer.ROOT / installer.VERSION / 'nexusmods.exe'
            with patch.object(installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')):
                with contextlib.redirect_stdout(io.StringIO()):
                    installer.install()
                reformatted = json.dumps(json.loads(receipt.read_bytes()), indent=4).replace('\n', '\r\n').encode()
                receipt.write_bytes(reformatted)
                with contextlib.redirect_stdout(io.StringIO()):
                    installer.install()
                self.assertEqual(receipt.read_bytes(), reformatted)

                verify = installer.verify_existing_file
                executable_reads = 0

                def move_after_final_runtime_read(path, expected):
                    proof = verify(path, expected)
                    if path == executable:
                        nonlocal executable_reads
                        executable_reads += 1
                        # The three executable checks are preflight, reuse and final verification.
                        if executable_reads == 3:
                            receipt.rename(retained)
                    return proof

                with patch.object(installer, 'verify_existing_file', side_effect=move_after_final_runtime_read), \
                        contextlib.redirect_stdout(io.StringIO()) as stdout:
                    with self.assertRaisesRegex(RuntimeError, 'Existing installation receipt changed'):
                        installer.install()
                self.assertEqual(stdout.getvalue(), '')
                self.assertFalse(receipt.exists())
                self.assertEqual(retained.read_bytes(), reformatted)

    def test_refuses_success_if_published_receipt_or_runtime_changes(self):
        for changed_name in ('nexusmods.exe', 'installation.json'):
            with self.subTest(changed_file=changed_name), tempfile.TemporaryDirectory(prefix='cli receipt readback ') as root:
                installer = self.fixture_installer(root)
                receipt = installer.ROOT / 'installation.json'
                target = receipt if changed_name == receipt.name else installer.ROOT / installer.VERSION / changed_name
                changed = b'Independent change after receipt publication'
                publish = installer.publish_new_file

                def publish_then_change(path, data, **options):
                    publish(path, data, **options)
                    if path == receipt:
                        target.write_bytes(changed)

                with (
                    patch.object(installer, 'publish_new_file', side_effect=publish_then_change),
                    patch.object(installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')),
                    contextlib.redirect_stdout(io.StringIO()) as stdout,
                ):
                    with self.assertRaisesRegex(RuntimeError, 'Installation changed after receipt publication'):
                        installer.install()
                self.assertEqual(stdout.getvalue(), '')
                self.assertEqual(target.read_bytes(), changed)
                self.assertTrue(receipt.exists())

    def test_interrupted_file_write_leaves_retryable_installation(self):
        for interrupted_file in ('archive', 'runtime', 'receipt'):
            with self.subTest(file=interrupted_file), tempfile.TemporaryDirectory(prefix='cli interrupted write ') as root:
                installer = self.fixture_installer(root)
                archive = installer.ROOT / f'nexusmods-{installer.VERSION}-win-x64.zip'
                archive_bytes = archive.read_bytes()
                executable = installer.ROOT / installer.VERSION / 'nexusmods.exe'
                receipt = installer.ROOT / 'installation.json'
                interrupted_target = {'archive': archive, 'runtime': executable, 'receipt': receipt}[interrupted_file]
                if interrupted_file == 'archive':
                    archive.unlink()
                flush = os.fsync
                writes_before_interruption = 2 if interrupted_file == 'receipt' else 0

                with (
                    patch.object(installer.urllib.request, 'urlopen', side_effect=lambda request, timeout: io.BytesIO(archive_bytes)),
                    contextlib.redirect_stdout(io.StringIO()),
                ):
                    flush_steps = [None] * writes_before_interruption + [OSError('interrupted before publication')]

                    def fail_selected_flush(descriptor):
                        error = flush_steps.pop(0)
                        if error is not None:
                            raise error
                        flush(descriptor)

                    with patch.object(installer.os, 'fsync', side_effect=fail_selected_flush):
                        with self.assertRaisesRegex(OSError, 'interrupted before publication'):
                            installer.install()
                    self.assertFalse(interrupted_target.exists())
                    self.assertEqual(list(installer.ROOT.rglob('.nexus-cli-install-*')), [])
                    installer.install()
                    installer.install()

                self.assertEqual(archive.read_bytes(), archive_bytes)
                self.assertEqual(executable.read_bytes(), b'Synthetic fixture; never executed')
                self.assertEqual(json.loads(receipt.read_text(encoding='utf-8'))['executable'], str(executable))

    def test_oversized_cached_archive_is_read_only_up_to_the_pinned_limit(self):
        with tempfile.TemporaryDirectory(prefix='cli oversized cache audit ') as root:
            installer = self.fixture_installer(root)
            archive = installer.ROOT / f'nexusmods-{installer.VERSION}-win-x64.zip'
            corrupted = archive.read_bytes() + b'extra cached bytes' * 100
            archive.write_bytes(corrupted)
            with self.watch_reads(archive) as read_calls, patch.object(
                installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')
            ):
                with self.assertRaisesRegex(RuntimeError, 'Cached release size/SHA256 mismatch'):
                    installer.install()
            self.assertEqual(read_calls, [(installer.SIZE + 1,)])
            self.assertEqual(archive.read_bytes(), corrupted)
            self.assertFalse((installer.ROOT / installer.VERSION).exists())
            self.assertFalse((installer.ROOT / 'installation.json').exists())

    def test_oversized_installed_support_file_is_read_only_up_to_the_expected_limit(self):
        with tempfile.TemporaryDirectory(prefix='cli oversized support audit ') as root:
            installer = self.fixture_installer(root)
            destination = installer.ROOT / installer.VERSION
            support = destination / 'support/data.txt'
            support.parent.mkdir(parents=True)
            expected = b'Synthetic support data'
            changed = expected + b'extra support bytes' * 100
            support.write_bytes(changed)
            with self.watch_reads(support) as read_calls, patch.object(
                installer.urllib.request, 'urlopen', side_effect=AssertionError('No download allowed')
            ):
                with self.assertRaisesRegex(RuntimeError, 'Existing installation differs'):
                    installer.install()
            self.assertEqual(read_calls, [(len(expected) + 1,)])
            self.assertEqual(support.read_bytes(), changed)
            self.assertFalse((destination / 'nexusmods.exe').exists())
            self.assertFalse((installer.ROOT / 'installation.json').exists())

    def test_defaults_follow_source_and_overrides_preserve_spaces_without_creation(self):
        with tempfile.TemporaryDirectory(prefix="portable nexus ") as root:
            alternate = Path(root) / "another workspace with spaces"
            context = Path(root) / "read only context"
            with patch.dict(os.environ, {"NEXUS_WORKSPACE": str(alternate), "NEXUS_CONTEXT_ROOT": str(context)}):
                self.assertEqual(workspace_root(), alternate.resolve())
                self.assertEqual(context_root(), context.resolve())
                self.assertFalse(alternate.exists())
                self.assertFalse(context.exists())
            with patch.dict(os.environ, {"NEXUS_WORKSPACE": "", "NEXUS_CONTEXT_ROOT": ""}):
                self.assertEqual(workspace_root(), HERE.parents[2])
                self.assertEqual(context_root(), HERE.parents[2] / "local-state/upstream-sources")
            with patch.dict(os.environ, {"NEXUS_WORKSPACE": "relative"}):
                with self.assertRaisesRegex(ValueError, "absolute"):
                    workspace_root()

    def test_cli_and_publisher_imports_use_alternate_workspace_from_another_cwd(self):
        with tempfile.TemporaryDirectory(prefix="nexus alternate workspace ") as root:
            alternate = Path(root) / "runtime files"
            action = Path(root) / "verified action checkout"
            script = """
import importlib.util,json,sys
from pathlib import Path
def load(filename):
    spec=importlib.util.spec_from_file_location('fixture_'+Path(filename).stem,filename)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
cli=load(sys.argv[1]);publisher=load(sys.argv[2])
print(json.dumps({'cli':str(cli.ROOT),'action':str(publisher.DEFAULT_ACTION),'state':str(publisher.STATE)}))
"""
            env = {**os.environ, "NEXUS_WORKSPACE": str(alternate), "NEXUS_CONTEXT_ROOT": "",
                   "NEXUS_UPLOAD_ACTION_ROOT": str(action), "NEXUS_STATE_DIR": ""}
            result = subprocess.run([sys.executable, "-B", "-c", script, str(HERE / "install.py"),
                str(HERE.parent / "nexus-publish/publish.py")], cwd=root, env=env, capture_output=True, text=True, check=True)
            values = json.loads(result.stdout)
            self.assertEqual(Path(values["cli"]), alternate / "local-state/nexus-cli")
            self.assertEqual(Path(values["state"]), alternate / "local-state/nexus-publish-setup")
            self.assertEqual(Path(values["action"]), action)
            self.assertFalse(alternate.exists())
            self.assertFalse(action.exists())

    def test_pinned_cli_reuse_never_overwrites_a_changed_binary_or_receipt(self):
        spec = importlib.util.spec_from_file_location("fixture_cli_install", HERE / "install.py")
        installer = importlib.util.module_from_spec(spec); spec.loader.exec_module(installer)
        with tempfile.TemporaryDirectory(prefix="nexus install fixture ") as root:
            target = Path(root) / "workspace with spaces/local-state/nexus-cli"
            target.mkdir(parents=True)
            archive = target / f"nexusmods-{installer.VERSION}-win-x64.zip"
            with zipfile.ZipFile(archive, "w") as zipped:
                zipped.writestr("nexusmods.exe", b"Synthetic CLI fixture, never executed")
            data = archive.read_bytes()
            with patch.object(installer, "ROOT", target), patch.object(installer, "SIZE", len(data)), \
                 patch.object(installer, "SHA256", hashlib.sha256(data).hexdigest()), \
                 patch.object(installer.urllib.request, "urlopen", side_effect=AssertionError("No download allowed")), \
                 contextlib.redirect_stdout(io.StringIO()):
                installer.install()
                receipt = target / "installation.json"
                original_receipt, original_mtime = receipt.read_bytes(), receipt.stat().st_mtime_ns
                installer.install()
                self.assertEqual(receipt.read_bytes(), original_receipt)
                self.assertEqual(receipt.stat().st_mtime_ns, original_mtime)
                binary = target / installer.VERSION / "nexusmods.exe"
                binary.write_bytes(b"unrelated changed installation")
                with self.assertRaisesRegex(RuntimeError, "refusing overwrite"):
                    installer.install()
                self.assertEqual(binary.read_bytes(), b"unrelated changed installation")
                self.assertEqual(receipt.read_bytes(), original_receipt)
                binary.write_bytes(b"Synthetic CLI fixture, never executed")
                receipt.write_text('{"other":"installation"}', encoding="utf-8")
                with self.assertRaisesRegex(RuntimeError, "receipt differs"):
                    installer.install()
                self.assertEqual(receipt.read_text(encoding="utf-8"), '{"other":"installation"}')

    @unittest.skipUnless(sys.platform == "win32", "Windows PowerShell wrapper")
    def test_powershell_wrapper_refuses_an_unpinned_executable(self):
        with tempfile.TemporaryDirectory() as root:
            exe = Path(root) / "local-state/nexus-cli/1.1.1/nexusmods.exe"
            exe.parent.mkdir(parents=True)
            exe.write_bytes(b"not the pinned executable")
            executable = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
            result = subprocess.run([str(executable), "-NoProfile", "-NonInteractive", "-File",
                str(HERE / "nexusmods.ps1"), "--version"], cwd=root,
                env={**os.environ, "NEXUS_WORKSPACE": root}, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Nexus CLI runtime differs", result.stderr)

    @unittest.skipUnless(sys.platform == "win32", "Windows PowerShell wrapper")
    def test_powershell_wrapper_resolves_workspace_with_spaces_from_any_cwd(self):
        script = """
function Test-Path {
  param([string]$LiteralPath, [string]$PathType)
  [Console]::WriteLine('EXE=' + [IO.Path]::GetFullPath($LiteralPath))
  return $false
}
& $env:NEXUS_TEST_WRAPPER
"""
        with tempfile.TemporaryDirectory(prefix="nexus wrapper cwd ") as root:
            for override, expected in [(str(Path(root) / "alternate workspace with spaces"), Path(root) / "alternate workspace with spaces"),
                                       ("", HERE.parents[2])]:
                env = {**os.environ, "NEXUS_TEST_WRAPPER": str(HERE / "nexusmods.ps1"), "NEXUS_WORKSPACE": override}
                executable = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
                result = subprocess.run([str(executable), "-NoProfile", "-NonInteractive", "-EncodedCommand",
                    base64.b64encode(script.encode("utf-16le")).decode("ascii")], cwd=root, env=env, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)  # Test-Path refuses before any executable invocation.
                observed = next(line[4:] for line in result.stdout.splitlines() if line.startswith("EXE="))
                self.assertEqual(Path(observed), expected / "local-state/nexus-cli/1.1.1/nexusmods.exe")

    @unittest.skipUnless(sys.platform == "win32", "Windows PowerShell wrapper")
    def test_powershell_wrapper_preserves_exact_native_arguments_and_exit_code(self):
        script = """
$ProgressPreference = 'SilentlyContinue'
if (Get-Variable PSNativeCommandArgumentPassing -ErrorAction SilentlyContinue) {
    $PSNativeCommandArgumentPassing = 'Legacy'
}
$hasNativeErrorPreference = $null -ne (Get-Variable PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue)
if ($hasNativeErrorPreference) {
    $PSNativeCommandUseErrorActionPreference = $true
}
$arguments = ConvertFrom-Json $env:NEXUS_TEST_ARGUMENTS
& $env:NEXUS_TEST_WRAPPER -B -S -c 'import json,sys; print(json.dumps(sys.argv[1:])); sys.exit(17)' @arguments |
    ForEach-Object { $_ }
$nativeExit = $LASTEXITCODE
if ($hasNativeErrorPreference -and -not $PSNativeCommandUseErrorActionPreference) {
    throw 'Wrapper changed caller native error preference.'
}
exit $nativeExit
"""
        argv = ['search', '--game', 'cyberpunk2077', '--query', 'foo "inside space"', '--version',
                'C:\\folder with spaces\\', r'backslash\"quote', 'line\nnext', 'tab\tnext',
                'mod ""', 'мод', '& | ; %SystemRoot%', '']
        with tempfile.TemporaryDirectory(prefix="nexus wrapper argv ") as directory:
            root = Path(directory)
            exe = root / "local-state/nexus-cli/1.1.1/nexusmods.exe"
            exe.parent.mkdir(parents=True)
            # Use the existing Python executable as an inert argv recorder. The
            # only modified bytes in the fixture wrapper are the runtime pins.
            interpreter = Path(getattr(sys, '_base_executable', None) or sys.executable)
            shutil.copyfile(interpreter, exe)
            pin = hashlib.sha256(exe.read_bytes()).hexdigest()
            source = (HERE / "nexusmods.ps1").read_text(encoding="utf-8")
            start = source.index("$runtimePins = [ordered]@{")
            end = source.index("\n$runtimeRoot = ", start)
            wrapper = root / "nexusmods.ps1"
            support = exe.parent / "de" / "resources.dll"
            support.parent.mkdir()
            support.write_bytes(b"fixture")
            resource_pin = hashlib.sha256(support.read_bytes()).hexdigest()
            wrapper.write_text(source[:start] + f"$runtimePins = [ordered]@{{ 'nexusmods.exe' = '{pin}'; "
                               f"'de/resources.dll' = '{resource_pin}' }}" + source[end:],
                               encoding="utf-8")
            env = {**os.environ, "NEXUS_TEST_WRAPPER": str(wrapper), "NEXUS_WORKSPACE": str(root),
                   "PYTHONHOME": sys.base_prefix,
                   "PATH": str(interpreter.parent) + os.pathsep + os.environ.get("PATH", "")}
            ps51 = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
            for executable in filter(None, [ps51, shutil.which("pwsh.exe")]):
                command = [str(executable), "-NoProfile", "-NonInteractive", "-EncodedCommand",
                           base64.b64encode(script.encode("utf-16le")).decode("ascii")]
                for arguments in (argv, [*argv[:-1], '--%', '%SystemRoot%', '']):
                    with self.subTest(executable=executable, arguments=arguments):
                        result = subprocess.run(command, cwd=root, env={**env, "NEXUS_TEST_ARGUMENTS": json.dumps(arguments)},
                                                capture_output=True, text=True, timeout=15)
                        self.assertEqual(result.returncode, 17, result.stderr)
                        self.assertEqual(json.loads(result.stdout), arguments)
                invalid = subprocess.run(command, cwd=root, env={**env, "NEXUS_TEST_ARGUMENTS": json.dumps(['bad\0value'])},
                                         capture_output=True, text=True, timeout=15)
                self.assertNotEqual(invalid.returncode, 17)
                self.assertEqual(invalid.stdout, '')
                self.assertIn('Nexus CLI arguments cannot contain NUL', invalid.stderr)
                # Revalidate the last pin on every call, even for equal-length changes.
                for state in ("changed", "missing", "directory"):
                    with self.subTest(executable=executable, support=state):
                        if state == "changed":
                            support.write_bytes(b"changed")
                        elif state == "missing":
                            support.unlink()
                        else:
                            support.mkdir()
                        refused = subprocess.run(command, cwd=root, env={**env, "NEXUS_TEST_ARGUMENTS": "[]"},
                                                 capture_output=True, text=True, timeout=15)
                        self.assertNotEqual(refused.returncode, 17)
                        self.assertEqual(refused.stdout, "")
                        self.assertIn("Nexus CLI runtime differs", refused.stderr)
                support.rmdir()
                support.write_bytes(b"fixture")


if __name__ == "__main__":
    unittest.main()
