# Vortex Nexus Modding MCP

This project contains Windows tooling for Nexus research, publication, guarded
Vortex automation and source recovery. Mod collections and account backups stay
outside the repository.

## Session Start

Read the [README](README.md), [restore guide](docs/RESTORE.md) and
[licenses](docs/LICENSES.md) before release work. For tool development,
recovery or agent-client work, first read the [agent workflow](docs/AGENT-WORKFLOW.md).
Use the [tool routes](tools/modding/AGENT-TOOLS.md) for entry points and limits.
Audits and inspections stay read-only unless the user also requests repairs.

- Inspect the branch, status and staged and unstaged diffs before edits and
  publication. Preserve unrelated work. Use an isolated checkout if another
  change would enter the same index. Run checks locally. Hosted CI requires a request.
- Resolve the selected source revision, actual bridge or CLI target and
  [runtime workspace](docs/CONFIGURATION.md) separately. A wrapper can load
  a different release. Keep existing credentials, journals and receipts in
  their owning workspace. A source change alone cannot update a running client.
- Never commit keys, cookies, DPAPI blobs, account/config exports, Vortex databases,
  game/mod archives, crash dumps, runtime receipts or node_modules. Configuration
  examples contain placeholders only. Review the complete staged tree before push.
- The adapted Vortex component is GPL-3.0-only. Preserve upstream licenses and
  exact source and dependency pins. Do not describe the complete project as MIT.
- Never launch games, force-close Vortex or alter game/staging files directly.
  Use the configured MCP, authenticated bridge or session CLI and reviewed
  native helpers. Missing operations do not authorize a browser or UI fallback.
  For an authorized host restart or completed-helper retirement, read
  [the restart procedure](docs/AUTHORIZED-RESTART.md) before asking the user to
  close it. Hidden windows, several owned windows or a missing MCP shutdown
  endpoint do not rule out the reviewed native close route. Pin the exact
  process and verify full exit.
  Reuse the running host for reads, download-only requests, enable and deploy.
  General native installation is unsupported. New own-local Cyberpunk ZIPs use the
  [scoped installation route](docs/STOCK-LOCAL-INSTALL.md). Check readiness, retain
  exact archive/context pins and reconcile uncertain effects before any retry.
  Do not add generic dispatch, arbitrary task code or unsafe install APIs.
- Keep credentials local to the operating-system credential store. A restored
  computer must initialize its own local bearer and Nexus authentication.
- Check dependencies before changes. Prefer pinned verified upstream inputs.
- After verified releases and completed tasks, apply [local cleanup](docs/LOCAL-CLEANUP.md)
  to confirmed scratch output. Preserve required paths, tracked files and fixtures.
  Equal hashes alone never authorize source-file deduplication.
  Keep public output portable and defaults dry-run/offline. Restoration must not
  overwrite unrelated existing files or configure clients without an explicit flag.
- Match runtime verification to the affected layer. Unit tests do not prove live
  Vortex installation or game behavior. Keep pending live checks explicit.

## Verification

Run focused local tests for changed behavior and the broader affected suites from
the relevant tool README. Do not install dependencies merely to read or lint.

For changes to tracked source, including documentation and these instructions,
run the inventory checks from the repository root.

1. Stage only reviewed source paths. Inspect `git diff --cached --stat` and
   `git diff`. The generator reads the entire index and checks the working files.
2. Run `python -B scripts/update_manifest.py --write`. Review the generated diff
   and explicitly stage it with `git add -- recovery-manifest.json`.
3. Run `python -B scripts/recovery.py verify` and
   `python -B scripts/update_manifest.py`. Repeat the sequence after source edits.
4. Check `git diff --cached --check`, the complete staged diff and
   `git status --short --branch`. Confirm that no unrelated changes entered the index.

Report source integrity, native loading, disk deployment and gameplay acceptance
separately.
