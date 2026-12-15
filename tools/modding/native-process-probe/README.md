# Native process snapshot prototype

An isolated Windows x64/MSVC experiment, not an installed Vortex extension or
guard backend. It only enumerates one process snapshot. It accepts no commands,
paths, PID controls, credentials or Vortex operations. The private Cargo package
uses an unpublished placeholder version; it is not a suite release number.

The [experiment stages](../../../docs/PROCESS-PROBE-EXPERIMENT.md) and independent
[JavaScript contract](../vortex-agent/process-probe-contract.cjs) define the scope.
`effectsAllowed:false` is constant. No successful response proves game absence,
deployment or permission to mutate anything.

## Build

Use the pinned Rust 1.99.1 toolchain and rustfmt with existing MSVC/Windows SDK.
Review [dependency admission](DEPENDENCIES.md) before explicitly fetching crates.
No installer runs at application startup and end users must not need Rust.

Use the existing project-local toolchain and crate cache in a developer shell.
Set both home paths to their actual locations before even running formatting
checks. Cargo can resolve a rustup proxy for a subcommand even when the pinned
compiler is first on PATH. Fail closed if a component is missing.

From this directory:

```powershell
$env:RUSTUP_HOME = 'F:/YourWorkspace/local-state/toolchain/rustup-home'
$env:CARGO_HOME = 'F:/YourWorkspace/local-state/toolchain/cargo-home'
$env:RUSTUP_AUTO_INSTALL = '0'
$bin = Join-Path $env:RUSTUP_HOME 'toolchains/1.99.1-x86_64-pc-windows-msvc/bin'
foreach ($name in 'cargo','cargo-fmt','rustc','rustfmt') {
    if (-not (Test-Path -LiteralPath (Join-Path $bin "$name.exe") -PathType Leaf)) { throw "Missing pinned $name" }
}
$env:PATH = "$bin;$env:PATH"
$env:CARGO_TARGET_DIR = 'F:/YourWorkspace/local-state/native-process-probe-target'
Remove-Item -LiteralPath Env:RUSTC, Env:RUSTC_WRAPPER, Env:RUSTC_WORKSPACE_WRAPPER, Env:RUSTFLAGS, Env:CARGO_ENCODED_RUSTFLAGS, Env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS -ErrorAction SilentlyContinue
cargo fetch --locked
cargo fmt --check
cargo test --locked --offline --target x86_64-pc-windows-msvc --config static-crt.toml
cargo build --release --locked --offline --target x86_64-pc-windows-msvc --config static-crt.toml
```

Choose an actual local scratch path rather than the example. The compiler,
linker and SDK paths can be supplied process-locally; do not alter system PATH
to make a runtime adapter find this prototype. A missing toolchain must be
prepared explicitly, not downloaded by a production helper.

The executable is `x86_64-pc-windows-msvc/release/vortex-native-process-probe.exe` below the chosen
target directory. Keep its raw SHA-256 separate from LF-normalized source pins.
No binary belongs in the Git source manifest. A future distribution needs its
own artifact, source/dependency notices and PE-import/clean-Windows acceptance.
The original default MSVC build imports `VCRUNTIME140.dll` and Windows CRT APIs.
The explicit static-CRT experiment removes those observed external CRT imports;
clean-machine acceptance remains unproved. Remove inherited Rust flag overrides
from the current shell before qualification. An empty override can still make
Cargo ignore the static-CRT profile. Pass the config path explicitly when building
from another directory; a manifest
path alone does not select crate-local Cargo configuration. Static CRT does not
remove Windows OS dependencies, license review or runtime servicing obligations.

## Protocol

Write one UTF-8 JSON request to stdin, then close stdin:

```json
{"version":1,"requestId":"0123456789abcdef0123456789abcdef"}
```

The response is one closed `native-process-snapshot/1` object with that ID,
backend `toolhelp32w`, `nameKind:"executable-basename"`, complete/count/names and
`effectsAllowed:false`. Toolhelp names already include any `.exe` extension;
they are neither amended nor deduplicated. Native OS handles close on return.

Limits match the independent contract: 1 KiB request, 1 MiB response, at most
65,536 names of 260 UTF-16 code units. Collection reserves 512 bytes for the
envelope and can conservatively refuse near the output limit before allocating
the complete census. It never truncates a successful list. Invalid UTF-8/UTF-16,
BOM, decoded duplicate fields, partial enumeration and extra arguments refuse.
Errors print only a fixed code to stderr and exit nonzero, without partial JSON.

The CLI waits for stdin EOF. Its launcher owns the deadline. Consume a response
only after exit zero, empty stderr and stdout EOF. A valid JSON prefix followed
by a hung process is not success. A snapshot is a past observation, not a held
file seal or an atomic guarantee against later process creation.

## Independent native verification

From the repository root, set the exact reviewed build and raw pin:

```powershell
$env:VORTEX_PROCESS_PROBE_BINARY = 'F:/YourWorkspace/local-state/native-process-probe-target/x86_64-pc-windows-msvc/release/vortex-native-process-probe.exe'
$env:VORTEX_PROCESS_PROBE_SHA256 = (Get-FileHash -LiteralPath $env:VORTEX_PROCESS_PROBE_BINARY -Algorithm SHA256).Hash.ToLower()
$env:VORTEX_PROCESS_PROBE_EXPECT_STATIC_CRT = '1'
node --test tools/modding/vortex-agent/process-probe-native.test.mjs
```

Calculate this pin only for your own reviewed build; calculating an unknown
download's hash does not authenticate it. The tests launch this read-only CLI,
check its snapshot through the independent JS parser, and reject malformed input.
Without both environment variables, native cases explicitly skip. Portable
contract tests do not establish native integration. No game starts in these tests.
The static expectation also checks the real binary with the bounded PE inspector
before launch. Its `systemImportsOnly` result concerns declared imports only;
it is neither a loader/signature validator nor a clean-Windows runtime proof.
