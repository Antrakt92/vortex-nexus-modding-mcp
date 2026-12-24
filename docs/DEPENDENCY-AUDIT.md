# Dependency audit — 25 October 2026

The dated baseline below is retained as evidence. The
[29 October toolchain refresh](#29-october-toolchain-refresh) records the newer
accepted development pins; it does not upgrade the installed Vortex application.

This audit covers the source dependency used to build the guarded Vortex adapter.
It does not establish that every dependency in the installed Vortex application
is patched, or that the new adapter has passed native host acceptance.

## Source and changes

`dependencies/vortex-mcp` contains the tracked text source from Alan Tse's
GPL-3.0-only commit `d10277b8858ad6d411765aa93131219f4a24533e`, obtained with
`git archive`. It contains no upstream Git database, node_modules or generated
bundle. `UPSTREAM-PROVENANCE.json` records original and accepted current files.

| Component               | Previous lock                          | Current lock |
| ----------------------- | -------------------------------------- | ------------ |
| MCP server/core         | 2.0.0                                  | 2.4.0        |
| MCP Node transport      | 2.0.0                                  | 2.1.2        |
| Zod                     | 4.5.4                                  | 4.6.7        |
| Hono                    | 4.13.5                                 | 4.13.13      |
| Vortex API declarations | 2.6.2                                  | 2.9.0        |
| Vitest                  | 3.2.6                                  | 5.0.5        |
| Vite                    | 7.3.6                                  | 7.3.7        |
| tsup                    | 8.5.1                                  | 9.0.0        |
| Tinypool                | 2.1.0 in formatter, plus old test tree | 2.1.2        |

Official registry metadata and package identities/licenses were checked before
installation. The original MCP packages were MIT; the updated packages are
Apache-2.0. Their notices are retained separately from the upstream GPL license.
No global package install, global PATH change or install script was used.

The initial SDK upgrade exposed the upstream shared-server lifetime defect:
nine HTTP tests failed with `ALREADY_CONNECTED`. Giving each request its own
server and transport repaired the defect; the same 144 tests then passed.

The build's Vortex API package only supplies declarations. Automatic installation
of that package's UI/legacy UUID peer tree is disabled locally. This does not
replace Vortex's real runtime dependencies or suppress peer warnings. Typecheck,
tests and builds pass with the declared runtime packages and development tools;
the existing `skipLibCheck` setting was not weakened or changed.

## Verification

The following commands record the 25 October baseline. Use the pinned bootstrap
in [current setup instructions](RESTORE.md#3-prepare-the-adapter-build) for a new build.
The baseline ran from `dependencies/vortex-mcp` using Node 24.20.0 and pnpm 9.15.0.

```powershell
node .tooling/pnpm-9.15.0/bin/pnpm.cjs install --ignore-scripts --frozen-lockfile --store-dir .tooling/pnpm-store
node .tooling/pnpm-9.15.0/bin/pnpm.cjs run typecheck
node .tooling/pnpm-9.15.0/bin/pnpm.cjs run test
node .tooling/pnpm-9.15.0/bin/pnpm.cjs run lint
node .tooling/pnpm-9.15.0/bin/pnpm.cjs run format:check
node .tooling/pnpm-9.15.0/bin/pnpm.cjs run build
node .tooling/pnpm-9.15.0/bin/pnpm.cjs audit --prod --json
node .tooling/pnpm-9.15.0/bin/pnpm.cjs audit --json
```

The final production audit reports **zero findings** across seven dependency
entries. The full audit reports **zero findings** across 168 entries. These are
point-in-time registry results, not a guarantee against unknown vulnerabilities.
Raw JSON and command logs remain local under the ignored `.tooling/` directory.
All 144 upstream tests, typecheck, lint, formatting and build must remain green.
The maintained guarded adapter's own tests and native fixture are separate gates.

The optional upstream `docs:tools:check` generator is blocked by the existing
guarded adapter's HTTP 401 response. That generator expects the unrestricted
upstream server in unauthenticated mode. Authentication was not disabled and no
live adapter configuration was changed to satisfy that unrelated documentation
generator. It is not part of the upstream five-command `ci` script.

The installed Vortex 2.9.0 application manifest records Electron 44.2.0; the
official Electron release maps that to Node 24.20.0. This satisfies the SDK's
Node 20+ minimum. Native execution must still confirm the actual host behavior.
[Electron 44.2.0 release](https://releases.electronjs.org/release/v44.2.0)

## Advisory provenance

- [MCP server connection isolation](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-jm63-cq47-j5jp)
- [MCP validation memory exhaustion](https://github.com/advisories/GHSA-46jr-4wx8-v453)
- [MCP bearer audience handling](https://github.com/advisories/GHSA-rvq5-wwqv-78pq)
- [Zod oversized constrained collections](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
- [Tinypool worker options](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3)
- [Tinypool run options](https://github.com/advisories/GHSA-85c8-ppgw-ccpr)

The prior adapter already had local authentication, ingress bounds and per-request
server ownership. Dependency matches alone did not prove those specific attacks
were reachable. Updating the dependencies removes the known vulnerable versions
without replacing those independent safety controls.

## 29 October toolchain refresh

Official npm metadata and upstream release/migration guidance were checked for
every direct dependency and override. Accepted updates:

| Package | Previous resolved version | Accepted version |
| --- | --- | --- |
| TypeScript | 5.9.3 | 7.0.2 |
| Vite | 7.3.7 | 8.3.5 |
| oxfmt | 0.65.0 | 0.75.0 |
| oxlint | 1.80.0 | 1.90.0 |
| Node declarations | 22.20.1 | 24.19.2 |
| Tinypool override | 2.1.2 | 2.2.0 |

Vite 8 changes its transform/bundler toolchain to Oxc/Rolldown. This project
uses it through Vitest; Vitest 5.0.5 explicitly supports Vite 8. TypeScript 7.0.2
is the stable native compiler, not the 7.1 beta. Both typechecking and tsup's
CommonJS build are verified rather than assumed compatible.
Sources: [Vite migration](https://vite.dev/guide/migration),
[TypeScript releases](https://github.com/microsoft/TypeScript/releases/tag/v7.0.2).

Redux remains 4.2.1 because `@nexusmods/vortex-api@2.9.1` declares that exact peer.
Node 24 declarations match the selected Node 24.20.0 build/runtime major; the
available Node 26 declaration major is not adopted. MCP server 2.4.0, Node
transport 2.1.2, Zod 4.6.7, Hono 4.13.14, Node HTTP adapter 2.1.5, tsup 9.0.0,
Vitest 5.0.5 and Vortex declarations 2.9.1 were already current in this check.

The lockfile's larger development tree includes platform-specific native compiler,
formatter and Rolldown packages. Production remains seven dependency entries.
Package scripts were disabled during installation. Missing Vortex host UI peers
remain visible; `auto-install-peers=false` is unchanged. No global tool update,
game launch, live plugin replacement or Vortex restart is included.

New Oxc versions honor ancestor Git ignores during directory traversal. Since
our isolated build is below ignored `local-state/`, the package's lint/format
scripts now invoke `scripts/check-source.mjs`, which passes the reviewed public
inventory as explicit file arguments. A zero-file inventory fails. The formatter
checks 28 supported text files and the linter checks 12 code files, including the
new runner. The only formatting-only source change is in `ARCHITECTURE.md`.
See [Oxc ignore behavior](https://oxc.rs/docs/guide/usage/formatter/ignore-files.html).

The initial isolated candidate passed 144 upstream tests, typecheck, lint,
formatting and build. Lint reports one existing test-helper scoping warning;
Vite reports a future native-config-loader warning for the existing CommonJS
package/ESM-style config. Neither warning is suppressed. Registry audits report
zero known advisories across 7 production / 219 total entries at this checkpoint.
The final isolated frozen-lockfile install passed. The 252-test maintained suite
passed, including actual compiled-artifact wire and package/provenance checks;
16 recovery/bootstrap and 28 synthetic installer tests also passed. The isolated
upstream suite plus the two guarded safety regressions passed all 146 tests.
After copying the optional `regression.test.ts` fixture with `build.mjs --regression`,
set `ADAPTED_REGRESSION=1` for that test run: its default mode intentionally
demonstrates defects in the unrestricted upstream implementation. This does not
change the ordinary 144 upstream tests or relax their assertions.

Negative probes in the ignored candidate directory confirmed that both new
source-check commands reject deliberately invalid source/formatting; the probe
inputs were restored before final checks. The resolved production lock closure
is byte-for-byte equivalent as parsed snapshot/package records. Native host
acceptance remains separate; the generated package is bound to the isolated
verification workspace and is not an installation candidate for the live session.
Detailed logs and audit JSON are retained under ignored
`local-state/dependency-refresh-20261029/`.

## 30 October build-tool and source audit

The local pnpm bootstrap advances from 9.15.0 to **10.34.9**. The 9.x branch is
unsupported; its 9.15.9 update still falls within published affected ranges.
The 10.x branch receives security support through 30 April 2027 and retains our
current lockfile format. Moving to 12.x is a separate migration.
Sources: [pnpm support policy](https://github.com/pnpm/pnpm/security),
[10.34.9 release](https://github.com/pnpm/pnpm/releases/tag/v10.34.9),
[alias traversal advisory](https://github.com/pnpm/pnpm/security/advisories/GHSA-hwx4-2j3j-g496).

Official npm identity, MIT license, repository, Node requirements, registry
signature and SHA-512 archive integrity were checked before unpacking. The
archive contains 1,065 files / 19,969,472 unpacked bytes. No global package or
package install script ran. Bootstrap now requires agreement between the
package-manager version, official registry URLs and ignored output directory.

The frozen lockfile remains byte-identical. Production and full registry audits
report zero known advisories across 7 and 219 dependency entries; the separate
registry advisory lookup for pnpm 10.34.9 is empty at this checkpoint. These are
version-match checks, not proof against unknown vulnerabilities.

The isolated build passed typecheck, lint, formatting, all 144 upstream tests,
the upstream build and the adapted bundle build/package checks. The `ci` script
now invokes the local tools directly: nested `pnpm` commands previously selected
an unrelated global executable from PATH during verification. One existing lint
warning and the existing Vite configuration warning remain visible.

See the [source and performance audit](TOOLING-AUDIT-20261030.md) for the maintained
adapter, recovery and helper checks. No live Vortex upgrade is included.

## 30 October standalone redscript CLI

The optional authoring/decompiler CLI was updated from **0.5.31 to 0.5.32** in a
versioned local tool directory. After checking active consumers, the old executable
was moved to the Windows Recycle Bin; its provenance and failed-run evidence were
preserved. This does
not replace installed SCC or change Vortex, game files, PATH or the JavaScript
dependency lockfile. The update is needed for
[Cyberpunk 2.5 bundle parsing](https://github.com/jac3km4/redscript/releases/tag/v0.5.32).

The official Windows `redscript-cli.exe` asset is 1,859,584 bytes, SHA-256
`c8665c40199fb784a78b980db3a304a7f0b14a9494b3b59a125ff5618bf13f6c`.
Downloaded bytes matched the
[release API](https://api.github.com/repos/jac3km4/redscript/releases/tags/v0.5.32).
Source commit is `f73003ac55fe41c10a9eecd61352343a3741ddd5`, under MIT. The tag and
executable are unsigned. Static PE imports include Windows/UCRT/VCRUNTIME140;
main/decompile help and the actual isolated decompile ran successfully here.
The binary does not support `--version`; identify it by release and digest.

This is a broader dependency refresh as well as a parser fix. The
[tag comparison](https://api.github.com/repos/jac3km4/redscript/compare/v0.5.31...v0.5.32)
has 235 Cargo lock entries instead of 246; version sets changed for 117 external
crate names. Three names were added and seven removed. The CLI closure includes
0.x updates to hashbrown, itertools, strum, enum-as-inner and modular-bitfield.
No Cargo build or global Rust install was performed.

A timestamped OSV batch lookup of 226 registry entries found the unchanged
[glib advisory](https://rustsec.org/advisories/RUSTSEC-2024-0429.html) and
[proc-macro-error notice](https://rustsec.org/advisories/RUSTSEC-2024-0370.html).
Neither appears in the conservative 104-entry standalone CLI dependency closure;
they belong to the separate optional GTK/SCC branch. No other registry match
was returned at this checkpoint. Git dependencies, disabled/platform branches,
unknown vulnerabilities and unsigned-binary provenance remain coverage limits;
this is not a whole-project security clearance.

The exact Steam-matched input, output/receipt validation and preserved failure
evidence are described in the [API cache record](PRISTINE-API-CACHE.md).
Detailed provenance and dependency reports remain private under ignored
`local-state/pristine-api-refresh-20261030/`; no CDPR source or tool binary is
included in this public repository.

## 16 November 2026 Hono patch updates

The registry audit reported six moderate advisories and one low advisory for
the locked Hono packages. The overrides now select
[`hono` 4.13.16](https://registry.npmjs.org/hono/4.13.16) and
[`@hono/node-server` 2.1.6](https://registry.npmjs.org/@hono%2fnode-server/2.1.6).
The updates address the reported ranges, including Hono's
[mount middleware bypass](https://github.com/advisories/GHSA-4m76-xfj5-7975)
and the Node adapter's
[WebSocket upgrade error](https://github.com/advisories/GHSA-qv5m-9pm6-hqp3).
This records the dependency exposure. Whether each path is reachable through
the guarded Vortex endpoint has not been established.

Only these two runtime package versions and their lockfile pins changed.
Both installed package licenses match the retained MIT notices. An isolated
frozen install used pnpm 10.34.9 with lifecycle scripts disabled. Production
and full registry audits then reported zero findings across 7 and 219 graph
entries, respectively.

## 16 November 2026 development toolchain refresh

The development lock uses [oxfmt 0.78.0](https://github.com/oxc-project/oxc/releases/tag/oxfmt_v0.78.0),
[oxlint 1.93.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.93.0),
[Vite 8.3.8](https://github.com/vitejs/vite/releases/tag/v8.3.8) and
[Vitest 5.1.0](https://github.com/vitest-dev/vitest/releases/tag/v5.1.0).
The lock was regenerated from the maintained baseline and retains unrelated
package versions. It updates the Oxc and Rolldown platform bindings and the
Vitest mock and spy packages. [Rolldown 1.2.19](https://github.com/rolldown/rolldown/releases/tag/v1.2.19)
adds an optional WASI binding with beta transitive dependencies. The
Windows x64 install selected the native binding and omitted that WASI graph.

Registry metadata matched every added lockfile integrity pin. The changed
packages report MIT or 0BSD licensing and declare no install hooks. The four
direct tool packages publish npm provenance attestations. Vortex declarations
remain on 2.9.1 and Node declarations remain on 24.19.2.

The frozen install with scripts disabled passed on Node 24.20.0 and pnpm
10.34.9. Typecheck, lint, formatting, 144 upstream tests, two guarded-adapter
regressions and both builds passed. The guarded bundle matched the v0.9.0
bundle byte for byte when built for the same runtime workspace. Vite still
reports the upstream configuration's future native-loader compatibility
warning. Registry audits returned zero advisories across 7 production and 226
total entries.

## 30 November 2026 release refresh

Hono advances to 4.13.23 and its Node HTTP adapter to 2.1.11. The development
lock now uses Vortex API declarations 2.11.0, Node 24 declarations 24.19.4,
Oxfmt 0.80.0, Oxlint 1.95.0, Vite 8.4.0 and Vitest 5.1.2. The Vortex declaration
package still requires Redux 4.2.1. Node declarations stay on the supported
runtime major and the pnpm bootstrap stays on the supported 10.x branch.

Registry integrity matched all 71 new or changed package pins. The frozen
install ran with lifecycle scripts disabled. The registry audit returned zero
known advisories across seven production entries and 222 total entries.
Typecheck, lint, formatting, all 144 upstream tests and the upstream build
passed. The existing lint and Vite configuration warnings remain visible.

## 10 December 2026 development toolchain refresh

[Dependabot #298](https://github.com/Antrakt92/vortex-nexus-modding-mcp/pull/298)
updates Vite to 8.4.1, Oxfmt to 0.81.0 and Oxlint to 1.96.0. The dependency
changes are in the development toolchain, including optional Oxc platform
bindings and Vite's resolved helpers. The seven production entries are unchanged.

Registry SHA-512 matched all 42 added or changed package pins. A frozen install
with lifecycle scripts disabled passed typecheck, lint, formatting, all 144
upstream tests and the upstream build. The production and full registry audits
returned zero known advisories across seven and 222 entries respectively. The
existing lint and Vite configuration warnings remained visible.

## 15 December 2026 adapter refresh

The adapter now uses MCP server/core 2.5.0, Hono 4.13.27 and its Node adapter
2.1.13. The server adds OpenTelemetry API 1.9.1. The runtime notices include
its Apache-2.0 terms. Vortex API declarations advance to 2.12.0, Node 24
declarations to 24.19.5, Oxfmt to 0.83.0, Oxlint to 1.98.0, Vite to 8.4.4
and the project-local pnpm bootstrap to 10.34.10.

The [MCP Node transport](https://registry.npmjs.org/@modelcontextprotocol%2fnode/2.1.2)
requires Hono ^4.11.4. [Vortex API 2.12.0](https://registry.npmjs.org/@nexusmods%2fvortex-api/2.12.0)
requires Redux 4.2.1. Keep both constraints. Node types follow runtime major
24 and pnpm stays on the supported 10.x build line. The selector now returns
a branded game ID. Typecheck caught 48 incompatible test calls. A fixture
helper types the three existing literals at the mock boundary and retains
the empty-string cases. Production TypeScript and compiler checks are unchanged.

All 67 added or changed lock entries matched npm registry SHA-512 metadata.
The registry returned signature metadata for all 67 and attestation links
for 66. These counts describe metadata availability only. No changed package
declares install hooks. The frozen install with scripts disabled on Node
24.22.3 passed typecheck, lint, formatting, 144 upstream tests and the build.
The existing lint and Vite config warnings remain visible. Production and
full pnpm audits reported zero advisories across 8 and 223 entries respectively.
The guarded adapter compiled and packaged with the updated runtime. Checks
of the installed Vortex host remain separate.

## 24 December 2026 dependency and build review

[Dependabot #299](https://github.com/Antrakt92/vortex-nexus-modding-mcp/pull/299)
updates MCP Node to 2.1.3, server/core to 2.6.0 and TypeScript to 7.1.2.
The reviewed lock also includes Hono 4.13.28, its Node adapter 2.2.0,
Oxfmt 0.84.0, Oxlint 1.99.0 and Vite 8.4.6. Dependabot now follows the
current Node major and Vortex minor line for declaration updates, so
changing the supported host no longer leaves a stale numeric ceiling.

The [MCP transport](https://registry.npmjs.org/@modelcontextprotocol%2fnode/2.1.3)
requires Hono ^4.11.4 and server ^2.6.0. The
[server](https://registry.npmjs.org/@modelcontextprotocol%2fserver/2.6.0)
requires OpenTelemetry API ~1.9.0. The
[HTTP adapter](https://registry.npmjs.org/@hono%2fnode-server/2.2.0)
requires Node 22.12 or newer. Vortex 2.12.0 pins
[Electron 45.4.1](https://releases.electronjs.org/release/v45.4.1), which
ships Node 24.22.3. Node types stay on 24.19.5, pnpm on the supported
10.34.10 bootstrap and Redux on the
[Vortex API's exact 4.2.1 peer](https://registry.npmjs.org/@nexusmods%2fvortex-api/2.12.0).

All 222 package integrity values matched npm registry SHA-512 metadata.
Of those, 123 changed. All 123 carried signature metadata, 97 had
attestation links and none declared install hooks. The frozen Windows
install ran with lifecycle scripts disabled. The production and full audits
reported zero known advisories across 8 and 223 entries respectively.
The 13 registry crates in the Windows process probe matched crates.io
checksums and had no advisories in the OSV batch query.

Typecheck, lint, formatting, 144 upstream tests and both builds passed.
The native Vite loader previously failed to read the test config as CommonJS.
The same 144 tests now pass with both the default and native loaders.
Two adapter regressions and 28 package and wire checks passed, including
the interrupted local Git fallback and stale dependency snapshot cases.
The guarded adapter was built and tested in isolation. No host upgrade
or live deployment was part of this review.
