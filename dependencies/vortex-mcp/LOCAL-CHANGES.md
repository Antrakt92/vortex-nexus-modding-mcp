# Local dependency changes

Based on Alan Tse's GPL-3.0-only source at
`d10277b8858ad6d411765aa93131219f4a24533e`. Original source hashes and accepted
local hashes are recorded in `UPSTREAM-PROVENANCE.json`.

The guarded adapter builds from this source dependency. Its maintained entry
point remains `tools/modding/vortex-agent/extension.cjs`; the unrestricted upstream
extension is not the installed product.

- The initial runtime pins were MCP server/core 2.4.0, MCP Node transport
  2.1.2 and Zod 4.6.7. Hono 4.13.16 was a compatible transitive override that
  removed the advisories flagged against Hono 4.13.14.
- Vitest 5.0.5 and tsup 9.0.0 retain the earlier patched build/test baseline.
  The 29 October refresh uses Vite 8.3.5, TypeScript 7.0.2, oxfmt 0.75.0 and
  oxlint 1.90.0. Node declarations 24.19.2 match the build/runtime major rather
  than exposing Node 26 APIs. The Vortex API declarations remain 2.9.1, with
  Redux 4.2.1 retained to satisfy that package's exact peer requirement.
  Tinypool's override advances to 2.2.0, the formatter's own required version.
- The 16 November development refresh sets oxfmt 0.78.0, oxlint 1.93.0,
  Vite 8.3.8 and Vitest 5.1.0. Vite now uses Rolldown 1.2.19. The optional
  WASI binding and its beta dependencies are outside the Windows x64 build.
  The guarded adapter's runtime dependency pins are unchanged.
- The new `scripts/check-source.mjs` passes the reviewed inventory as explicit
  file arguments to Oxc. Newer directory traversal respects parent Git ignores,
  which otherwise skips the entire isolated build under `local-state/`.
  Source/provenance inventories remain mandatory; checks never accept zero files.
  `ARCHITECTURE.md` receives formatting only for the current formatter.
- The initial HTTP adapter update selected `@hono/node-server` 2.1.6, within MCP Node
  2.1.2's declared `^1.19.9 || ^2.1.3` range. It fixes the advisories flagged
  against 2.1.5 and retains MIT licensing, CommonJS support and a Node 20 minimum.
- The vendored upstream HTTP server now creates a separate MCP server for each
  request, alongside its transport. The patched SDK rejected the old shared
  server with `ALREADY_CONNECTED`; nine existing tests failed before this repair
  and all 144 pass afterward. No test expectations were relaxed.
- `.npmrc` contains only `auto-install-peers=false`. The Vortex API package is an
  external host interface used for declarations here; installing its unrelated
  React/UI/legacy UUID peer tree in this isolated build is unnecessary. Type
  checks, all tests and builds pass without it. The missing host-peer warnings
  remain visible. Runtime MCP/Zod/Hono dependencies are installed normally;
  the real Vortex application supplies its own API and host libraries.
- Build tools require Node 24.11 or later in the 24.x line, or Node 26+. The
  plugin's JavaScript output still targets Node 20 syntax. The current HTTP
  adapter requires Node 22.12 or newer at runtime. Host checks remain separate.
- pnpm 10.34.10 is bootstrapped locally using the official tarball and verified
  SHA-512 metadata in `PNPM-BOOTSTRAP.json`. Its files, node_modules, build outputs
  and audit logs remain ignored. Package install scripts are disabled.
- The `ci` script invokes the local check tools directly. Nested `pnpm` commands
  could otherwise select an unrelated global package manager from `PATH`.

- The 30 November refresh sets Hono 4.13.23, its Node adapter 2.1.11,
  Vortex declarations 2.11.0, Node 24 declarations 24.19.4, Oxfmt 0.80.0,
  Oxlint 1.95.0, Vite 8.4.0 and Vitest 5.1.2.

- The 15 December refresh pins MCP server/core 2.5.0, OpenTelemetry API
  1.9.1 (transitive), Hono 4.13.27, its Node adapter 2.1.13 and pnpm
  10.34.10. Vortex API declarations advance to 2.12.0, Node declarations
  to 24.19.5, Oxfmt to 0.83.0, Oxlint to 1.98.0 and Vite to 8.4.4.
  The active-game mock types the three existing fixture literals against
  the branded selector return type, preserving empty-ID tests.

- The 24 December refresh updates MCP server/core to 2.6.0 and the Node
  transport to 2.1.3, which requires server ^2.6.0. Hono 4.13.28 and its
  Node adapter 2.2.0 stay within the transport's declared ranges. Oxfmt
  0.84.0, Oxlint 1.99.0, TypeScript 7.1.2 and Vite 8.4.6 update the build.
  The Vitest config now loads as typed CommonJS under both default and
  native loaders. The conflict test fixture helper moves to module scope.

`LICENSE.md` preserves GPL-3.0-only for the upstream work. Runtime dependency
licenses are retained in `THIRD-PARTY-NOTICES.md`, including the newer MCP
packages' Apache-2.0 terms. This tree is not relicensed as MIT.
