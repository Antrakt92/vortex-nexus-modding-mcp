# Changelog

This changelog covers the source releases of [Vortex Nexus Modding MCP](https://github.com/Antrakt92/vortex-nexus-modding-mcp).
Select a **version** to open its GitHub release or a **summary** to jump to
its full notes. Dates are the original publication dates in UTC.

Search for an MCP tool name to find its earliest release below. The
[first release](#010--2026-10-29) lists the original tools. Each entry
describes what the matching bridge and adapter supported at that time.
Use `tools/list` to check a running installation. The suite version and
the embedded Vortex adapter's compatibility label are separate. See
[Downloads and upgrades](#downloads-and-upgrades) for checksums and setup.
See [Unreleased](#unreleased) for changes since the last published version.

| Version | Published | Summary |
| --- | --- | --- |
| [0.36.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.36.0) | 2027-01-01 | [Continue interrupted updates and verify installed versions](#0360--2027-01-01) |
| [0.35.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.35.0) | 2026-12-30 | [Resume interrupted reviews and handle more tracked ZIPs](#0350--2026-12-30) |
| [0.34.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.34.0) | 2026-12-30 | [Verify a late restart and inspect metadata changes](#0340--2026-12-30) |
| [0.33.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.33.0) | 2026-12-29 | [Finish blank revisions and repair three ordering rules](#0330--2026-12-29) |
| [0.32.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.32.1) | 2026-12-29 | [Align the tool catalog with live collection previews](#0321--2026-12-29) |
| [0.32.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.32.0) | 2026-12-29 | [Preview collection choices and protect rollback versions](#0320--2026-12-29) |
| [0.31.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.31.0) | 2026-12-29 | [Verify large libraries and review collection variants before installation](#0310--2026-12-29) |
| [0.30.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.30.0) | 2026-12-28 | [Coordinate agents, review overlapping changes and verify cleanup plans](#0300--2026-12-28) |
| [0.29.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.29.0) | 2026-12-27 | [Review cleanup batches, preserve local ZIPs and verify every group before removal](#0290--2026-12-27) |
| [0.28.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.28.0) | 2026-12-26 | [Review large download catalogs, recover interrupted updates and detect changes during collection checks](#0280--2026-12-26) |
| [0.27.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.27.0) | 2026-12-25 | [Install Nexus ZIPs and RAR5 files from Downloads, switch versions and recover interrupted batches](#0270--2026-12-25) |
| [0.26.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.26.0) | 2026-12-16 | [Inspect large catalogs, review replacements and diagnose missing downloads](#0260--2026-12-16) |
| [0.25.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.25.0) | 2026-12-16 | [Review and transfer one ordering rule to a disabled local ZIP replacement](#0250--2026-12-16) |
| [0.24.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.24.0) | 2026-12-15 | [Resumable collection updates, faster patch preparation and stricter publication checks](#0240--2026-12-15) |
| [0.23.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.23.0) | 2026-12-15 | [Tracked ZIP checks and side-by-side installation on Vortex 2.12, faster verification and recovery for large catalogs](#0230--2026-12-15) |
| [0.22.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.22.0) | 2026-12-11 | [Official Vortex 2.12.0 support and reliable early collection pauses](#0220--2026-12-11) |
| [0.21.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.21.1) | 2026-12-10 | [More reliable Vortex startup, private collection checks, and Nexus CLI installation verification](#0211--2026-12-10) |
| [0.21.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.21.0) | 2026-12-09 | [Guarded side-by-side installation, private collection recovery, and stronger runtime checks](#0210--2026-12-09) |
| [0.20.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.20.0) | 2026-12-08 | [Verify exact tracked Nexus originals and qualify disabled side-by-side installation in isolation](#0200--2026-12-08) |
| [0.19.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.19.0) | 2026-12-05 | [Recycle finished downloads, verify collection install specifications, and repair exact ordering rules](#0190--2026-12-05) |
| [0.18.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.18.0) | 2026-12-04 | [Profile cloning, reviewed variant migration, and clearer collection recovery](#0180--2026-12-04) |
| [0.17.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.17.0) | 2026-12-04 | [Resumable private collection installs, early patch checks, and native pause and retirement](#0170--2026-12-04) |
| [0.16.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.16.0) | 2026-12-04 | [Read-only host activity, stronger Vortex receipts, and safer recovery](#0160--2026-12-04) |
| [0.15.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.15.0) | 2026-12-03 | [Live mod-plan preflight and stalled collection diagnosis](#0150--2026-12-03) |
| [0.14.2](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.14.2) | 2026-12-02 | [Reliable collection completion, bounded diagnostics, and safer Windows adapter upgrades](#0142--2026-12-02) |
| [0.14.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.14.1) | 2026-12-02 | [More reliable MCP disconnect handling, collection recovery, and adapter builds](#0141--2026-12-02) |
| [0.14.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.14.0) | 2026-12-01 | [Verified private collection installation, deployment checkpoints, and safer recovery](#0140--2026-12-01) |
| [0.13.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.13.0) | 2026-11-30 | [Background collection wizard, private collection workflow, and refreshed dependencies](#0130--2026-11-30) |
| [0.12.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.12.0) | 2026-11-28 | [Scoped Vortex 2.11 collection wizard, stronger update and patch verification, and operation recovery fixes](#0120--2026-11-28) |
| [0.11.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.11.0) | 2026-11-25 | [Official Vortex 2.11.0 for scoped ZIP installation and native dialogs, with safer operation and recovery checks](#0110--2026-11-25) |
| [0.10.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.10.1) | 2026-11-18 | [Vortex operation receipts, MCP error handling and ZIP validation fixes](#0101--2026-11-18) |
| [0.10.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.10.0) | 2026-11-16 | [Official Vortex 2.10.1, local collection assessment and queued installation questions](#0100--2026-11-16) |
| [0.9.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.9.0) | 2026-11-16 | [Native installation prompts, mod fingerprints and safer installation and recovery](#090--2026-11-16) |
| [0.8.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.8.1) | 2026-11-04 | [Fix bounded parsing of large immutable capture records](#081--2026-11-04) |
| [0.8.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.8.0) | 2026-11-03 | [Guarded collection prompts, explicit capture profiles and settings comparison fixes](#080--2026-11-03) |
| [0.7.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.7.0) | 2026-11-03 | [Own-ZIP installation plans, installed-candidate assessment and bounded install diagnostics](#070--2026-11-03) |
| [0.6.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.6.0) | 2026-11-03 | [New own-local ZIP installation through official Vortex, source readiness and recovery checks](#060--2026-11-03) |
| [0.5.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.5.0) | 2026-10-31 | [Process-check benchmarks, experimental Rust CLI and native install contracts](#050--2026-10-31) |
| [0.4.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.4.0) | 2026-10-30 | [Interrupted-plan status, local helper binding, file proofs and API-cache checks](#040--2026-10-30) |
| [0.3.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.3.0) | 2026-10-29 | [Tracked Nexus batch helpers, inventory repair, payload checks and setup guides](#030--2026-10-29) |
| [0.2.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.2.0) | 2026-10-29 | [Offline helper preparation, installation diagnostics and development dependencies](#020--2026-10-29) |
| [0.1.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/v0.1.0) | 2026-10-29 | [Combined inspection, collection download reuse and coordinated plans](#010--2026-10-29) |
| [Recovery sources](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/tag/recovery-sources-20261025) | 2026-10-25 | [Pinned upstream Git bundles for source recovery](#recovery-sources--2026-10-25) |

## Unreleased

[Compare the current source with 0.36.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.36.0...main).

## 0.36.0 — 2027-01-01

Interrupted mod updates can now continue with a separately reviewed plan for just the remaining archives. The client checks the original receipts and current owners before it sends another command.

- Verify installed versions and archive identities before activation and deployment. A rollback checks both sides of each version pair, including the version that should stay disabled.
- Resume a reviewed ZIP and RAR5 batch after a client interruption. A change to the completed steps or a different remaining request stops the plan.
- Check every cleanup result against the requested order. Missing, contradictory or misplaced confirmations stop the batch.
- Recognize localized collection headings with extra whitespace. Done requires the original number of required mods and a complete issue report.
- Diagnose a first metadata lookup after a restart with the [read-only source helper](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.36.0/docs/NO-RESTART-WORKFLOW.md#diagnose-a-first-metadata-lookup-after-a-restart). It verifies local archives and installed files while keeping any existing hold in place. Comparing cache changes now takes fewer full inventory scans.
- Preserve other update results when Nexus returns a malformed error path. Stop publication recovery when a completion record lacks its version ID.
- Verify exact filename casing during source recovery and packaging. The isolated Windows test runner also checks the identity of both processes across a restart.

**Upgrade both components.** Install the Windows client and [matching adapter](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.36.0/docs/GETTING-STARTED.md#install-the-adapter). Keep the existing workspace for profiles, receipts and pending operations.

[Compare 0.35.0 with 0.36.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.35.0...v0.36.0).

## 0.35.0 — 2026-12-30

A stopped update now has a clearer recovery path. You can check what Vortex already did before deciding how to continue.

- Compare initial cache changes on both sides of a return to stock Vortex. The [source helper](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.35.0/docs/TRACKED-UPDATE-PLAN.md) preserves the original refusal and requires approval before archiving the locks. A cache review cannot replace a strict completion receipt.
- Continue a private collection with a fresh request after an interrupted Start. The queue still blocks replaying Start. In a mixed cleanup, only the exact archive batch that reached dispatch can resume its own checks.
- Cancel a collection wizard while it prepares Install Now or Done. If the command already went out, the client checks its receipt.
- Install eligible tracked ZIPs with empty Deflate directory records. The adapter verifies the stream and ignores directory markers when counting files.
- Get partial diagnostics when Vortex returns malformed dialog, external change or conflict rows. Use `node session.mjs --help` for offline command help.

**Upgrade both components.** The Windows MCPB contains the client. Rebuild and install the matching [Vortex adapter](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.35.0/docs/GETTING-STARTED.md#install-the-adapter) to get the ZIP fix. Existing profiles and archives stay in your workspace.

[Compare 0.34.0 with 0.35.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.34.0...v0.35.0).

## 0.34.0 — 2026-12-30

If Vortex has already restarted but the first process check timed out, you can now verify the running instance without launching it again.

- The tracked installer retries brief gaps in Windows process reporting. For fully released batches on Vortex 2.12, `--observe-stock-late` checks the original launch against the running process and saves separate evidence. Counts and switch review can use that evidence after settlement. The original observation stays untouched.
- Use `tracked-metadata-cli.mjs` before and after an update to see which mod or local download fields changed without printing their values. Capture the baseline first. A difference still requires review and never clears a hold automatically.

These changes ship in the [source tools](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.34.0/docs/TRACKED-NEXUS-HELPER-REVIEW.md). The Windows adapter is unchanged from 0.33.0.

[Compare 0.33.0 with 0.34.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.33.0...v0.34.0).

## 0.33.0 — 2026-12-29

Private collection installs can now finish when Vortex leaves the revision number blank.

- Start, Done and Pause compare the revision label as Vortex displays it. An empty revision stays distinct from revision 0. Done was verified on Vortex 2.12.0 with all 246 required mods installed.
- `rebind_private_collection_ordering` can repair two or three stale `after` rules on one owner in a single request. Supply every affected index in ascending order and the matching historical IDs. The completion receipt must match the number of approved replacements.

If Vortex applies the rules and then reports `COLLECTION_ORDER_REBIND_SETTINGS_CHANGED`, stop and reconcile the original request before taking further action. Do not repeat the repair.

Update the Windows adapter as well as the client to use these changes.

[Compare 0.32.1 with 0.33.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.32.1...v0.33.0).

## 0.32.1 — 2026-12-29

The offline tool catalog now recognizes the two optional collection preview inputs added in 0.32.0.

- The catalog and local routing checks accept `selectionFileIds` and `checkDependencies` for `read_private_collection_patch_readiness`. The bridge and adapter already accepted them. No permissions changed.
- The site catalog test now checks the registration contract before validating search behavior.

Use the 0.32.1 source for offline checks. The Vortex adapter binary is identical to 0.32.0 for the same workspace. Existing 0.32.0 installations can keep that adapter.

[Compare 0.32.0 with 0.32.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.32.0...v0.32.1).

## 0.32.0 — 2026-12-29

Check which Nexus download Vortex would choose and which older collections could be affected before you start a private collection install.

### Preview the install

- Pass up to 16 Nexus file IDs in `selectionFileIds` to `read_private_collection_patch_readiness`. Compare the expected download with Vortex's choice and see whether it would reuse an installed owner.
- On Vortex 2.12.0, add `checkDependencies: true` to see which rules may trigger a warning, including rules on disabled collections. Possible matches can change during installation. Choosing Ignore can change shared rules across profiles.

### Keep a working rollback

- Use `planRetainedVariants` with a new review to retain working replacements in a common rollback profile. Existing staged reviews keep their original requirements.
- Start blocks replacement when a separate original owner lacks protection in another profile. It rechecks file trees and rollback selections before installation.
- Review up to nine variant groups together, including members defined by file lists without patches. The combined limits remain 20 owners and 4,096 files.

### Upgrade

The source ZIP replaces personal paths in two historical recovery scripts with environment variables. The original provenance hashes remain available.

Install the matching adapter from the source ZIP and reconnect the Windows client. Keep your existing workspace and receipts. See the [setup guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.32.0/docs/GETTING-STARTED.md) and verify downloads against `SHA256SUMS`.

[Compare 0.31.0 with 0.32.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.31.0...v0.32.0).

## 0.31.0 — 2026-12-29

Inspect large mod libraries without losing entries at the 500-row boundary. Check for collection variants that already share an archive before starting an installation. The Windows client still exposes 76 tools.

### Large libraries and cleanup

- Use `inspect_session` for the full inventory. The client and test harness now share page validation and check the total, generation and returned rows. The descriptions of `list_mods` and `list_downloads` explain their sample limits.
- Cleanup checks compare the complete profile, paths, filesystem identities and deployment manifest across reviewed development builds.
- A [first lookup review](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.31.0/docs/TRACKED-UPDATE-PLAN.md#first-negative-lookup) can distinguish a new negative Nexus metadata cache entry from an unrelated change to a local ZIP. It requires the original receipts and checks on both sides of the restart. Keep the original refusal and avoid repeating the installation.

### Collections and archive checks

- The [offline variant check](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.31.0/docs/PRIVATE-VARIANT-PREFLIGHT.md) identifies owners of the same archive across profiles. It never authorizes switching a disabled owner.
- SDK callers can set `stopAfterStage: true` to stop after the disabled collection is staged. Further installation requires a separate call. Private collection diagnostics now point to the correct session and dialog checks.
- Parallel reviews preserve errors in request order even when Vortex 2.12 returns nonstandard promise results. A failed second archive stops the batch. Receipt checks distinguish missing steps, context changes and out-of-order results.
- The native test harness waits for the correct collection control, checks for unexpected Start attempts and stops on uncertain wizard outcomes.

### Upgrade

Install the matching adapter from the source ZIP and reconnect the Windows client. Keep your existing workspace and receipts. See the [setup guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.31.0/docs/GETTING-STARTED.md) and verify downloads against `SHA256SUMS`.

[Compare 0.30.0 with 0.31.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.30.0...v0.31.0).

## 0.30.0 — 2026-12-28

Coordinate changes from multiple MCP clients sharing a Windows workspace. Read operations can continue while another client is working. Update the Vortex adapter and reconnect each client to use the full set of 76 tools.

### Multiple agents

- Use `inspect_agent_queue` to see active and recent requests, wait times and interrupted work. Clients using the same workspace share a local SQLite queue. The adapter still serializes writes.
- Independent writes wait their turn. Overlapping owners, rules and downloads require review. Cancelling a direct write before dispatch preserves independent waiting requests. A lost response after dispatch still requires reconciliation.
- Supply `additionalPlans` to review or run up to ten compatible plans together with one agreed deployment. The client preserves individual results. It does not silently combine requests from separate chats or replay interrupted writes.

### Cleanup and collections

- Check all reviewed development builds and archive receipts before the first removal. Reject incomplete completion evidence before advancing to the next group and require a final deployment manifest check.
- Stop on gaps in collection download journals and reject Done receipts that precede completion of Start. Share receipt checks across workflows and retain the original evidence for recovery.

### Setup, diagnostics and guides

- Reject malformed MCP calls before queue admission. Require full action flags for installation, recovery and maintenance. Check cached source bundles, destination names and release links before restoring.
- Report incomplete Nexus listings when labels are missing or invalid. Reject malformed JSON numbers. Preserve valid results from other projects where possible.
- Keep the selected guide example on reload and avoid false matches across adjacent tool labels. Restore exact offline checks for the reviewed Vortex 2.12 renderer variants.

### Windows downloads

The MCPB contains the stdio client. The source ZIP includes the adapter build instructions and notices. Follow the [setup guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.30.0/docs/GETTING-STARTED.md) and verify the downloads against `SHA256SUMS`. Keep the existing adapter workspace and its operation history.

[Compare 0.29.0 with 0.30.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.29.0...v0.30.0).

## 0.29.0 — 2026-12-27

Review obsolete development builds and unused downloads together on Windows with Vortex 2.12.0. Keep active versions, rollback inputs and files still needed by other profiles. Upgrade the adapter as well as the client to use the new commands.

### Cleanup

- `read_cleanup_inventory` lists profile usage, archive sizes, dependencies and duplicate hints. A disabled flag or a matching hash alone never selects a removal.
- `retire_local_dev` removes up to eight explicitly reviewed local development installations per group. Vortex permanently removes unpacked files and retains each verified ZIP in Downloads. Automatic deployment must be off.
- `read_cleanup_batch` and `apply_cleanup_batch` review and recycle up to 32 unclaimed Nexus downloads. Check external build inputs and rollback archives before approval.
- The [mixed cleanup helper](docs/NO-RESTART-WORKFLOW.md#retire-an-obsolete-local-dev-installation) checks every DEV group before recycling any archive. A stale record, changed ZIP or edited staging tree stops the review. Each group is checked again before removal. If a batch stops partway through, inspect the original receipts and files before continuing. Never replay a removal.
- Startup diagnostics distinguish a matching local metadata cache update from changes to protected fields. Newly populated caches need separate archive, installation and lookup evidence.

### Updates and setup

- Tracked updates can retain reviewed AudioXL and framework companion files unchanged. The update checks account for specific Nexus metadata additions to newly registered owners and reject unrelated changes.
- Fixed direct startup and close-readiness commands that could exit before completing their checks.
- Added a searchable tool catalog, mobile guides and visual examples. The Windows first-install kit builder pairs a pinned client with an adapter template. The standalone MCPB still contains only the client.
- Release checks now reconstruct the source ZIP from the reviewed checkout and compare its bytes and checksum before building the Windows client.

[Compare 0.28.0 with 0.29.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.28.0...v0.29.0).

## 0.28.0 — 2026-12-26

You can now review a tracked update across as many as 10,000 downloads
for one game. Vortex MCP checks that every page belongs to the same
catalog and stops if the approved files change during collection checks.

Rebuild and [upgrade the adapter](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.28.0/docs/RESTORE.md#4-initialize-local-credentials-and-review-installation)
in the existing runtime workspace, then restart Vortex and reconnect the
MCP client. The embedded adapter still reports compatibility label 1.1.0.
Use a new `tracked-single-window/2` review for the larger catalog. Keep
the original review and request IDs for any update already in progress.

### Collection checks and release records

- [Collection preflight](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.28.0/docs/COLLECTION-RELEASES.md) now checks the
  expected deployment before querying Vortex. It rechecks the approved
  review, baseline, disk inventory and expected deployment after the last
  response. If one changes, the workflow stops before reporting readiness
  or submitting a new download or dialog answer.
- Before each new installation step, the controller checks the baseline
  and any approved deployment again. Before refreshing conflicts it also
  checks the deployed snapshot, manifest and actual files.
- A change to the candidate archive or disk evidence during a Vortex
  query could leave a release record with an outdated checksum. Capture
  now checks the archive, disk inputs and manifest after the last query.
  Finalization rechecks both snapshots and their disk inventories after
  reading the operation receipts. Keep the original request IDs when
  investigating a refusal. A failed check does not undo earlier steps.

### Large collections and downloads

- Release captures now account separately for the fixed fields in every
  download record. A large catalog can fit even when the complete JSON
  exceeds 2 MiB. The 2 MiB limit on variable data and the 12,000-row limit
  still apply. The session reader accepts longer lists of record keys.
  When indentation alone would exceed the 8 MiB receipt limit, the capture
  tool saves compact JSON and verifies those same bytes during recovery.
- A tracked update now checks the selected downloads across all planned
  windows before reading the first operation receipt. An incomplete page,
  a changed catalog, a duplicate Nexus file or a download already in use
  stops the review. The paged inventory covers up to 10,000 downloads for
  the selected game. Older adapters must show every selected download.
- [Single-window update reviews](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.28.0/docs/TRACKED-UPDATE-PLAN.md#one-registration-window)
  support `tracked-single-window/2` for the larger catalog. The review
  includes the space needed by the new owners and download markers.
  Existing `/1` reviews retain the original renderer and size limit. Prepare
  a fresh review to change versions. An interrupted update keeps its
  original format when preparing the remaining downloads.
- Offline owner and switch reviews now count the data in each named
  snapshot separately. A recovery check can compare large before and
  after catalogs without dropping rows. The [recovery instructions](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.28.0/docs/TRACKED-UPDATE-PLAN.md#review-a-recovered-batch)
  explain how to supply both captures within the 48 MiB input limit.

### Profiles and file conflicts

- `set_mods_enabled` takes a copy of the request before waiting. The
  operation and receipts keep the original mod IDs even if the caller
  changes its list. Ordinary calls without `switchGuard` recheck the
  selected mod records and all profiles before and after the change.
  Vortex 2.12.0 must record the matching enable or disable time for each
  changed flag. If the system clock jumps, the check uses elapsed time
  to reject timestamps in the gap.
- `list_file_conflicts` also finds overlapping paths that differ in Unicode
  normalization or case. A mod counts only once per path. If multiple
  spellings cannot be grouped consistently, the scan stops with
  `CONFLICT_SCAN_AMBIGUOUS_ALIASES`. The scan does not select a winner.

### Verification and limits

- **Rolling back to 0.27.0 restores its catalog limit.** In an isolated
  Windows installer test, both versions returned the same eight-download
  snapshot. Only 0.28.0 read the 9,817-download snapshot.
  The 0.27.0 build returned `COLLECTION_RELEASE_STATE_LIMIT` before the
  upgrade and again after rollback. The operation receipts and a separate
  extension stayed intact. This test simulated the host API and process list.
- An isolated Vortex 2.12.0 test with three profiles found eight selected
  archives across pages four and five of a 9,817-download catalog. The
  reviewed renderer registered four ZIP and four RAR5 downloads, two with
  patches. All eight were disabled when the stock host reopened.
- Switching to the new versions deployed 16 hard links. Rolling back
  restored the eight original links and kept the new versions disabled.
  The catalog, original rules and other profiles matched after reopening.
  The raw settings and inventory hash differed at the renderer handoff.
  The recorded projections matched, but they do not cover every setting.
  This test used synthetic data and did not launch the game.
- A separate test with 9,817 downloads simulated a lost acknowledgment
  after the fourth registration. Stock Vortex confirmed the first four,
  so the next review covered only the remaining four. After recovery,
  all eight new versions were disabled. The profiles and deployment
  manifest were unchanged.
- At the first restart in that recovery test, the order of the mod and
  download records changed. Comparing records by key confirmed the same
  values. Restoring their original order in memory reproduced the prior
  hash.
- Tests now distinguish an import timeout from an installation timeout.
  Both cases check that a second request cannot repeat the operation.
  Archive path and keeper tests also run with temporary files inside the
  project workspace or on a separate drive.

[Changes since 0.27.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.27.0...v0.28.0).

## 0.27.0 — 2026-12-25

On stock Vortex 2.12.0, you can now install a new Cyberpunk 2077 mod
directly from its existing Nexus download. You can also review a batch
of new mods or switch between versions that are already installed.
Each workflow keeps deployment separate.

### Install from Downloads

| Task | Review | Apply after approval |
| --- | --- | --- |
| One ZIP | `read_tracked_nexus_zip_plan` | `install_tracked_nexus_zip` |
| One RAR5 | `read_tracked_nexus_rar5_plan` | `install_tracked_nexus_rar5` |
| 2–8 new mods, including mixed formats | `read_tracked_nexus_batch_plan` and `preflight_mod_plan` | `run_mod_plan` with the reviewed version 2 plan |

- Close the game and start from an idle Vortex session with no pending
  deployment. Review the finished `downloadId` against fresh `health`
  data, the Nexus mod and file IDs, size and SHA-256. For one archive,
  submit the returned `modId` and `reviewSHA256` with the original inputs
  and a fresh `requestId`. The MCP adapter uses the existing download
  without importing it again, verifies the staged files and leaves the
  new mod disabled.
- For an ownership check before installation, call
  `read_tracked_nexus_original` with `requireUnclaimed: true`. It refuses
  an archive ID or MD5 already in use by a mod in any game.
  `list_downloads` now includes `redirect` in its default states.
- Confirm the original request with `reconcile_operation` before activation.
  Check the archive, installed owner and staged bytes. With automatic
  deployment off, use separate requests for `set_mods_enabled` and
  `deploy_mods` when authorized.
- The [archive review](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/TRACKED-NEXUS-HELPER-REVIEW.md#what-the-review-checks)
  accepts common FAT ZIP flags and 0644 permissions. Up to eight supported
  root documents such as `ReadMe.txt` stay in the archive. RAR5 support
  covers single-volume, non-solid archives with verified member CRCs.
  Interactive installers, native binaries and encrypted archives remain
  outside this workflow.
- Existing versions from the same Nexus page, archive use in another
  game and paths claimed by other mods can block installation. The
  [batch review](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads)
  also checks for collisions between new mods. The compressed size limits
  are 64 MiB per archive and 256 MiB per batch.

### Switch versions and recover interrupted work

- [Review 1–10 installed pairs](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions)
  with `read_installed_switch_plan`. With automatic deployment off, the
  approved plan disables the previous versions, checks the receipt and
  files, then enables the replacements. These are two separate writes.
  Rollback checks both receipts and whether deployment has already run.
- After a disconnect, inspect the original plan and reconcile uncertain
  requests by ID. For a stopped batch, `inspect_mod_plan` with
  `reviewRemaining: true` or `session.mjs plan-remaining` can propose
  [only the untouched steps](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/NO-RESTART-WORKFLOW.md#review-the-untouched-part-of-a-stopped-batch).
  Completed installs stay in place. The new proposal needs its own review.
- A [separate update workflow](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/TRACKED-UPDATE-PLAN.md#one-registration-window)
  can register up to eight compatible originals and patched variants in
  one reviewed renderer session. If confirmation is lost, compare the
  retained files and receipts before and after the return to stock Vortex.
  [Review the recovered batch](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/TRACKED-UPDATE-PLAN.md#review-a-recovered-batch)
  together with the remaining registrations before switching. An unresolved
  write blocks a retry.
- The two installation routes have different archive requirements. The
  stock installer for **new mods** can leave supported root documents
  in the archive. The reviewed renderer for **side-by-side updates**
  requires complete, non-overlapping runtime files. It refuses root
  documents, generated caches and installer instructions.
- To investigate changed local ZIP records, select `localDownloadIds`
  before the update. The offline metadata review compares field hashes,
  lookup events, archive proofs and original installation receipts. It can
  identify an isolated lookup cache expiry change and keeps the original
  refusal on record.
- `add_reviewed_after_rule` now waits briefly for the conflict scan caused
  by the new rule and repeats the checks without adding the rule twice.
- Deploy rechecks enabled mods after recording the request. An overlapping
  deployment from another profile of the same game leaves the result
  unverified even if the original profile is active again.

### Collections and Nexus publishing

- Check the collection baseline before a new download and verify the same
  installed root at deployment and final review. Independent disk checks
  can run in parallel. Compare captures from the same adapter version
  because downloads can now include `installedForOtherGame`.
- `check_updates.py` retains valid projects when a GraphQL error identifies
  the affected project. Ambiguous errors or incomplete responses still
  block the batch. Exit code 2 means the result is partial.
- The Nexus uploader verifies the project, file and complete version
  history before uploading. It checks the reserved upload ID through
  finalization and polling, then verifies the created version before
  appending its changelog. A dry run performs offline checks only.

### Dependencies

- **MCP runtime** — `@modelcontextprotocol/node` 2.1.2 → 2.1.3 and
  `@modelcontextprotocol/server` 2.5.0 → 2.6.0.
- **HTTP overrides** — `hono` 4.13.27 → 4.13.28 and
  `@hono/node-server` 2.1.13 → 2.2.0.
- **Build and checks** — TypeScript 7.0.2 → 7.1.2, Vite 8.4.4 → 8.4.6,
  Oxfmt 0.83.0 → 0.84.0 and Oxlint 1.98.0 → 1.99.0.

### Upgrade and verification

[Rebuild and upgrade the adapter](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.27.0/docs/RESTORE.md)
using the existing runtime workspace. Restart Vortex and reconnect MCP
clients. Check `tools/list` for the commands above. The embedded adapter
still reports compatibility label 1.1.0. Older adapters may lack
`requireUnclaimed` or the new install commands. The legacy
`health.installSupported` flag describes the generic `install_download`
route, which remains disabled.

In an isolated eight-mod update, Vortex registered four versions before
the controller lost the fourth reply. Recovery verified those registrations
and submitted only the remaining four. Stock Vortex then showed eight
new disabled versions. All three profiles, eight original dependency
rules and eight deployed links were preserved.

A separate four-mod test switched versions, deployed eight links and
restored the four original links on rollback. These tests used synthetic
downloads. They did not exercise a switch immediately after interruption
or verify gameplay.

[Changes since 0.26.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.26.0...v0.27.0).

## 0.26.0 — 2026-12-16

Inspect large Vortex catalogs, compare replacement versions before changing
a profile and check what actually finished after an interrupted operation.

### Inventory and download checks

- The client checks that all `read_inventory_page` responses belong to the
  same catalog. Compatible adapters can return up to 2,000 entries per
  page and fall back to 500 to fit the reply. Older adapters can still
  report partial results at 500 entries.
- `check_updates.py` distinguishes a project's visibility from its file
  listing. A hidden page can still list a MAIN file. The scanner reports
  unverified projects and checks that every file belongs to its project.
- The offline `missing-download` review compares two catalog and disk
  captures. `missing-download-defender` can correlate the missing archive
  with independently supplied quarantine evidence. Neither command
  downloads or restores files.

### Version changes and recovery

- [Review installed versions offline](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.26.0/docs/NO-RESTART-WORKFLOW.md#review-owner-changes-offline)
  against both staging trees, current and proposed file winners, disabled
  variants sharing an archive and other profiles. Check cancellation
  between flag changes separately from rollback after deployment.
- Compare each interrupted registration with its download marker, receipts,
  archive and staged files. A separate proposal can cover untouched ZIPs
  once the earlier work has been verified. A matching folder alone cannot
  establish that registration finished.
- If an `install_local_archive` reply is lost, the bridge can spend up to
  five seconds of the remaining timeout checking the same request. It
  accepts a verified terminal result without submitting a second install.
  Otherwise use `reconcile_operation` with the original ID.
- `read_deployment_automation.pendingDeployment` reports changes waiting
  for deployment. `read_native_host_activity.activity.deploymentPending`
  reports session activity. An idle session can still have changes to deploy.

### Collections and compatibility

- Run independent collection checks in parallel, reuse rule lookups within
  a scan and wait for outstanding checks to finish on cancellation.
  Verify publication evidence against the selected revision.
- The RAR5 readiness check on Vortex 2.12.0 covers only the reviewed
  Jinguji archive. General RAR installation and live removal of installed
  mods remain unavailable. File restoration and removal checks ran in
  isolation.
- [Update the adapter and reconnect clients](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.26.0/docs/RESTORE.md)
  to use the new inventory capability. The adapter compatibility label
  remains 1.1.0.

[Changes since 0.25.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.25.0...v0.26.0).

## 0.25.0 — 2026-12-16

### Added

- Use `read_reviewed_after_rule` to check whether a disabled replacement installed
  from your own local ZIP can inherit one ordering rule from the deployed version.
- Use `add_reviewed_after_rule` to apply the reviewed rule to that replacement.
  The previous version stays enabled and its rules stay intact. Switching versions
  and deploying remain separate steps.

### Compatibility

- Close the game and turn automatic deployment off before using the
  [ordering workflow](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.25.0/docs/STOCK-LOCAL-INSTALL.md#inherit-one-ordering-rule).
- This source release targets Vortex 2.12.0. The suite version is 0.25.0.
  The embedded adapter retains its 1.1.0 compatibility label.

Follow the [build and upgrade instructions](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.25.0/docs/RESTORE.md) to update an installed adapter.

[Changes since 0.24.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.24.0...v0.25.0).

## 0.24.0 — 2026-12-15

### Added

- Register and run a reviewed collection update in one command with
  `--execute-plan`. Inspect the saved workflow before resuming an interrupted
  operation. Missing dialog records now stop the workflow for reconciliation.
- Compare two reviews with `--changes`, inspect affected dependencies and
  request timing reports with `--report` without changing operation receipts.

### Improved

- Batch Nexus update checks and run independent patch jobs in pairs when
  their inputs fit the memory limit. Reuse verified results within a run
  while rechecking files before accepting them.
- Wait briefly for a verified Install Now button to become available. An
  unavailable source now has its own diagnostic instead of a restart prompt.

### Fixed

- Reject ambiguous or partial API responses during publication checks.
  Spell out `--publish` and `--from-clipboard` in scripts.
- Respect disabled parent controls, reject malformed BSDIFF40 headers and
  check the saved patch replay receipt against the actual result.

### Compatibility

- This source release targets Vortex 2.12.0. The suite version is 0.24.0.
  The embedded adapter retains its 1.1.0 compatibility label.

Follow the [build and upgrade instructions](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.24.0/docs/RESTORE.md) to update an installed adapter.

[Changes since 0.23.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.23.0...v0.24.0).

## 0.23.0 — 2026-12-15

### Added

- Check a tracked Cyberpunk 2077 Nexus ZIP before installation with
  `read_tracked_nexus_install_readiness`. The result includes archive checks,
  counts of potential previous versions and other profiles using them.
- Use the reviewed side-by-side installer on Vortex 2.12.0 to register
  supported ZIPs disabled while preserving existing versions. Separate
  checks cover Input Loader 0.2.7 and the reviewed patches for Draw
  Distance Reimagined 1.0.2 and New Game Plus 1.5.0.
  The release includes the [2.12.0 source patches](https://github.com/Antrakt92/vortex-nexus-modding-mcp/tree/v0.23.0/tools/modding/vortex-agent/native-patches/vortex-2.12.0).
  Vortex itself is a separate installation.

### Fixed

- Wait for the staging refresh before registering a new version. Stop
  repeated start attempts when a previous return to stock was interrupted.
- Verify selected downloads in catalogs larger than 500 using the original
  download receipts, full inventory and visible installation markers.
  Missing markers still require review.
- Report which downloads changed during recovery. Check the exact reviewed
  executable and renderer pair on Vortex 2.11.0.

### Performance and dependencies

- Reduce repeated hashing when collecting release state and check Windows
  file identities in batches before and after staging verification.
- **MCP runtime** — `@modelcontextprotocol/server` 2.4.0 → 2.5.0.
  The HTTP overrides move from 4.13.23 to 4.13.27 for `hono` and from
  2.1.11 to 2.1.13 for `@hono/node-server`.
- **Build and checks** — pnpm 10.34.9 → 10.34.10,
  `@nexusmods/vortex-api` 2.11.0 → 2.12.0, `@types/node` 24.19.4 → 24.19.5,
  Oxfmt 0.81.0 → 0.83.0, Oxlint 1.96.0 → 1.98.0 and Vite 8.4.1 → 8.4.4.
- **Optional Rust process probe** — `serde` 1.0.229 → 1.0.230,
  `serde_json` 1.0.154 → 1.0.157 and `windows-sys` 0.61.2 → 0.101.0.

### Compatibility

- The readiness tool is read-only. Installation still requires a reviewed
  native helper. General archive installation remains disabled.
- The suite version is 0.23.0. The embedded adapter retains its 1.1.0
  compatibility label.

[Changes since 0.22.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.22.0...v0.23.0).

## 0.22.0 — 2026-12-11

### Added

- Use the reviewed Cyberpunk 2077 workflows on official Vortex 2.12.0 for
  local ZIP installs, private collections, native dialogs, profile cloning,
  deployment controls, conflict checks and download retirement.
- Create and replay collection patches with the verified Vortex 2.12.0 codec.
  Each report identifies the exact Vortex package used.

### Fixed

- When required mods are still missing, Vortex 2.12.0 defers postprocessing
  until installation resumes. Early Pause now verifies that the deployment
  stayed unchanged and records the deferred work in its receipt.
- Remove event listeners after successful and failed pauses so later
  collection operations do not inherit them.

### Compatibility

- Vortex 2.11.0 remains supported. Its custom side-by-side installer and
  profile-aware renderer are specific to that version. On stock 2.12.0,
  automatic version selection still requires a verified target profile.

[Changes since 0.21.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.21.1...v0.22.0).

## 0.21.1 — 2026-12-10

### Fixed

- Retry a transient Windows process census change within the approved Vortex
  startup deadline. Fail immediately on invalid data or a competing host.
- Check private collection recipe metadata and native host activity before
  starting each import or installation effect.
- Hold incomplete collection dismissal for reconciliation if the settlement
  deadline passes while verifying the final state.
- Recheck the installed files and receipt after Nexus CLI installation before
  reporting success.

### Maintenance

- Update Vite 8.4.0 → 8.4.1, Oxfmt 0.80.0 → 0.81.0 and Oxlint 1.95.0 → 1.96.0.
  Production dependency versions are unchanged.

[Changes since 0.21.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.21.0...v0.21.1).

## 0.21.0 — 2026-12-09

### Added

- Add a reviewed Vortex 2.11.0 workflow to install exact tracked Nexus
  originals and reviewed patched variants as separate, disabled owners. The
  workflow checks the archive and staged files, preserves existing owners and
  dependency rules, and verifies registration after a normal restart. It uses
  a separate source-pinned Vortex renderer and a scoped controller.
- Allow an explicitly reviewed early pause of the current private collection
  after native installation questions have been cancelled. The receipt records
  stock postprocessing and whether deployment changed.
- Use `dismiss_incomplete_private_collection` to close an incomplete private
  collection session once it has stopped. The failed outcome and member
  history stay on record.

### Fixed

- Reject a wrong tracked archive filename during preflight, before opening the
  installation window. Reject colliding owner names and stale host activity
  observations at the same stage.
- Check patched payload sizes against the native patch and file-list limits
  before handing files to the Vortex installer.
- Refuse conflict refresh while unrelated Vortex activity is running and
  invalidate its proof if competing activity starts mid-scan.
- Decline Deploy before dispatch when the native deployment listener is absent.
- Verify the private collection recipe's tracked sources and archive sizes
  before Vortex imports the candidate.
- Recheck the installed adapter's physical generation around publication of the
  local upgrade receipt and report drift for reconciliation.

[Changes since 0.20.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.20.0...v0.21.0).

## 0.20.0 — 2026-12-08

### Added

- Read the exact identity and bytes of a finished Nexus download with
  `read_tracked_nexus_original`. Check the expected Nexus mod and file IDs,
  archive size and SHA-256, native MD5 when present, and archive format.
- Add offline payload verification for ZIP, 7z, RAR4 and RAR5. The isolated
  Vortex 2.11 fixture verified eight exact Nexus originals and all 158 staged
  files, including disabled registration and readback after a normal restart.

### Fixed

- Refuse mixed mod and collection metadata, conflicting file IDs and changed
  archive identities during tracked-original verification.
- Accept regular FAT ZIP entries that carry only file permissions.
- Preserve existing dependency selections in the prepared renderer patch,
  including when Vortex prioritizes an ID, MD5 or collection tag.

The resident adapter exposes the read-only original check. Side-by-side
installation is qualified in the isolated fixture and requires a separate
executor before it can be called through MCP.

[Changes since 0.19.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.19.0...v0.20.0).

## 0.19.0 — 2026-12-05

### Added

- Use `read_download_retirement_readiness` to check a finished Nexus download
  for consumers. On supported Vortex 2.11.0 hosts, `retire_download` moves the
  exact archive to the Windows Recycle Bin. Reconcile interrupted requests
  with the original receipt and archive identity.
- Use `read_private_collection_install_specs` to see which installed mods
  Vortex selects for the reviewed collection's installation instructions.
- Use `rebind_private_collection_ordering` to replace stale ordering references
  with the verified enabled variants. The operation compares the original
  and resulting rules and reports which check failed.

### Fixed

- Propagate cancellation for observational MCP requests and preserve the
  outcome of recycle operations that already took effect.
- Bind Done to the original Start generation and allow Pause before a profile
  has created its first deployment manifest.
- Improve install result and download identity readback, dialog settlement,
  and reconciliation when current state differs from the original request.
- Serialize adapter upgrades across workspaces that target the same Vortex
  installation.

[Changes since 0.18.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.18.0...v0.19.0).

## 0.18.0 — 2026-12-04

**Archive note.** The published ZIP and tag both contain `0.17.0` in
`VERSION`. Use the `v0.18.0` tag, the dated changelog entry and the
release checksum to identify this build.

### Added

- Check `read_profile_clone_readiness` and use `clone_active_cyberpunk_profile`
  to copy the active profile without switching profiles or deploying. The
  tool verifies the copied mod flags before returning success.
- Use `read_deployment_automation` and `set_deployment_automation` to inspect
  and change Vortex's global automatic deployment setting. The request
  checks the active profile and reads the new setting back.
- Review exact same-archive variants before installing a private collection.
  Bind the old variants to a rollback profile and keep that profile intact.
- Add profile-bound answers for Update current profile on the independently
  reviewed Vortex 2.11.0 renderer. This capability requires an opt-in host with
  the exact admitted ASAR hash. The release includes the renderer source patch.

### Fixed

- Refuse unreviewed same-archive collisions before Start when a patched member
  needs a new variant. Before accepting Done for a migration, verify that the
  old variants are disabled in the target profile and auto-deploy is still off.
- Distinguish required members needing review and stalled installs from ordinary
  installation progress. Report when Vortex is still preparing Done.
- Report the exact unresolved conflict count after a verified refresh. Resuming
  a workflow can read the original result without repeating that refresh.
- Record the previous adapter's exact retired path and file identities in the
  upgrade receipt. Verify the separate rollback copy before replacing it.

[Changes since 0.17.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.17.0...v0.18.0).

## 0.17.0 — 2026-12-04

### Added

- Register a reviewed private collection workflow once and resume it by ID. The
  workflow keeps the original operation receipts, reconciles lost replies, and
  can use the same-renderer Install Now control when the stock binding is verified.
- Check the completed Stage request with `read_private_collection_start`.
  A `restart_required` result means the running renderer cannot verify the
  Install Now control. The check leaves the collection untouched.
- Inspect a previous-version question with `read_private_collection_dialog`.
  Only a question tied to the exact Start, member, download, old mod and
  target profile can use `respond_private_collection_dialog`. It selects
  Update current profile once, with Remember off. The receipt confirms
  dismissal. Installation still needs a separate check.
- Use `read_private_collection_patch_readiness` to check the SHA-256 of
  reused members' patched files before Start or a proposed restart.
  The report identifies the blocking owner, file and original archive.
- In this version, `pause_collection_install` on stock Vortex 2.11.0
  requires every member to be installed and enabled, with Done available.
- Use `retire_reviewed_collection` to remove an obsolete private root and
  its linked archive, if present. First disable the root across profiles
  and verify a separate backup. Member mods and their downloads stay in place.
- Create and replay collection binary deltas offline with the stock 2.11.0 codec.
  Verify the original CRC, expected output SHA-256, and patch size limit.

### Fixed

- Report archive-owner mismatches for the active collection session. Allow a
  separately reviewed, verified reused owner to satisfy Done without replaying Start.
- Keep private Update current profile questions pending when stock Vortex cannot
  prove the affected profile. Document the source and isolated-runtime checks.
- Avoid repeatedly hashing patched files while waiting for the Start control.

[Changes since 0.16.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.16.0...v0.17.0).

## 0.16.0 — 2026-12-04

### Added

- `read_native_host_activity` reports tracked tools, mod activity and deployment
  state for the requested profile, plus the observed native temp directory.
  An empty result can omit work waiting for a native lock. The tool grants no
  shutdown permission.
- Prepare an inactive tracked Nexus read-capture helper for official Vortex
  2.11.0. It records the attempt before metadata lookup and hashes the result
  evidence for reconciliation. The reviewed close receipt and deadline bind
  materialization; tracked Nexus installation still needs separate approval
  and native verification.

### Fixed

- Recheck original and imported ZIP file generations at receipt publication.
  Publish completed receipts in the same renderer turn as the final check.
- Preserve collection activity cursors, diagnostic IDs and next-read names
  when they overlap a public display name. Credential protection still applies.
- Read mod inventory and installation states from one snapshot. Count both
  supported game-domain forms when projecting collection downloads.
- Match the native previous-version dependency check's handling of ignored
  rules. Refuse an expired or interrupted capture before repeating native reads.
- Publish bootstrap directories and recovery snapshots without replacing an
  existing destination. A failed snapshot write leaves the same label available.

[Changes since 0.15.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.15.0...v0.16.0).

## 0.15.0 — 2026-12-03

### Added

- Use `preflight_mod_plan` to check a reviewed plan against live Vortex. It
  checks profile and filesystem identities, request IDs, the local journal,
  and host readiness for own-local ZIP installs. Applying the plan is separate.
- Use `diagnose_collection_install` to identify unresolved collection members,
  disabled required mods, and the front installation dialog from Vortex metadata.
  The result points to the next read and distinguishes idle or unavailable state
  from verified completion.

### Fixed

- Bind collection recovery to the original request evidence and reviewed
  baseline. Report event and deployment outcomes only when the corresponding
  native transitions and recorded state support them.
- Keep conflict scanning and collection observation bounded. Reject inconsistent
  file-proof counters and enforce wizard and native-dialog operation deadlines.
- Keep a verified archive open through Nexus publication validation. Publish
  recovered source checkouts without replacing another writer's destination,
  and verify source and package hashes through adapter build and replacement.

### Upgrade

Build the adapter from the new source, update the local extension, and reconnect
the MCP client using the [restoration guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.15.0/docs/RESTORE.md). The adapter
compatibility label remains 1.1.0.

[Changes since 0.14.2](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.14.2...v0.15.0).

## 0.14.2 — 2026-12-02

### Fixed

- Enforce elapsed-time limits during private collection import, Start, Done,
  and conflict recalculation. Keep native observations active until the
  terminal receipt is recorded. Preserve the receipt and operation hold
  when final cleanup fails.
- Verify the original wizard receipt before advancing. Reject inventory
  responses above the inspection limit and mark an exact-limit result partial.
- Recheck package, process, and directory identities before replacing the
  Windows adapter. Keep the installed package if verified rollback inputs
  become unavailable.

### Upgrade

Build the adapter from the new source and reconnect the MCP client using the
[restoration guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.14.2/docs/RESTORE.md). The adapter compatibility label remains
1.1.0.

[Changes since 0.14.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.14.1...v0.14.2).

## 0.14.1 — 2026-12-02

### Fixed

- Stop the bridge when the connection fails during initialization or while
  it waits for output. Drain pending replies on a normal end of input.
- Pass the reviewed download proof to Install Now for tracked collections.
  Wait for profile transitions and a confirmed empty dialog queue before
  continuing the relevant release steps. Resume deploy with the original ID,
  and accept verified zero-byte files in deployment checkpoints.
- Check private import identity before installation and stop on terminal
  transfer failures. Use elapsed time for install settlement and enforce the
  deadline through the final receipt.
- Recheck package files before replacing the adapter, verify the generated
  entrypoint, and preserve literal dollar signs in workspace paths.
- Validate Nexus publication metadata before reading the release ZIP.
  Reject inconsistent directory casing when generating, verifying, or
  restoring portable recovery inventories.

### Upgrade

Build the adapter from the new source and reconnect the MCP client using the
[restoration guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.14.1/docs/RESTORE.md). The adapter compatibility label remains
1.1.0.

[Changes since 0.14.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.14.0...v0.14.1).

## 0.14.0 — 2026-12-01

### Added

- Use `read_collection_release_state` to capture the current collection on
  stock Vortex 2.11.0. Run a reviewed private collection installation through
  deployment and conflict refresh. Resume evidence capture with the
  original request IDs after a disconnect.
- Save deployment checkpoints automatically and verify the current game and
  staging hardlinks before refreshing conflicts.

### Fixed

- Stop background wizard and plan preflight work when the MCP connection closes.
  Let already-started operations settle and reconcile their original receipts.
- Preserve existing profile records during scoped collection staging and
  own-local ZIP installation. Refuse staging while another install or transfer
  is in progress.
- Detect changing files during installer snapshots. Reject invalid Nexus file
  descriptions and malformed Unicode before invoking the uploader.

### Upgrade

Build the adapter from the new source and reload the MCP client using the
[restoration guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.14.0/docs/RESTORE.md). The adapter compatibility label remains
1.1.0.

[Changes since 0.13.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.13.0...v0.14.0).

## 0.13.0 — 2026-11-30

### Added

- Follow Vortex collection progress, stalls, native questions and renderer
  prompts with the cancellable `wait_for_collection_activity` tool. Use
  `run_collection_wizard` to complete Install Now and Done for an exact
  collection and profile, and resume with the original request IDs after
  an interrupted response.
- On Vortex 2.11.0, use `stage_reviewed_collection`,
  `start_reviewed_private_collection` and `finish_reviewed_private_collection`
  for a reviewed private collection. Use `refresh_private_collection_conflicts`
  to refresh conflicts and verify the resulting receipt.
- Handle the stock Download Update prompt and reviewed exact tracked Nexus
  recipes. Download-request, installation and deployment evidence remain
  separate.
- Accept reviewed direct Input Loader XML in own-local Cyberpunk ZIPs.

### Dependencies

- **HTTP overrides** — `hono` 4.13.16 → 4.13.23 and
  `@hono/node-server` 2.1.6 → 2.1.11.
- **Build and checks** — `@nexusmods/vortex-api` 2.9.1 → 2.11.0,
  `@types/node` 24.19.2 → 24.19.4, Oxfmt 0.78.0 → 0.80.0,
  Oxlint 1.93.0 → 1.95.0, Vite 8.3.8 → 8.4.0 and Vitest 5.1.0 → 5.1.2.

### Upgrade

Build the adapter and reload the MCP client from the new source using the
[restoration guide](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.13.0/docs/RESTORE.md). The embedded adapter compatibility label
remains 1.1.0.

[Changes since 0.12.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.12.0...v0.13.0).

## 0.12.0 — 2026-11-28

### Added

- Run the stock Vortex 2.11.0 collection wizard for one or two required bundled
  ZIPs. An explicit No Thanks action can skip one missing bundled optional
  member. The adapter verifies the exact native session and completion history.
- Verify owned binary patches and a separately selected optional member in
  isolated stock Vortex fixtures. Disk verification checks hashes, manifest
  ownership and hardlinks. A CRC mismatch fixture confirms that Done can leave
  a file unpatched.

### Fixed

- Correlate Download Update dismissal with the stock download request for the
  exact collection revision. Report an invisible bound modal separately. The
  Vortex 2.11.0 update prompt and full Nexus collection updates still require
  guarded native acceptance.
- Improve cancellation and operation reporting, validate reconciled operation
  history, correct collection-related reads and retain legacy build inputs for
  recovery.
- Refuse long physical paths in the binary patch fixture after confirming the
  installed Windows WASI path limit.

### Upgrade

Build the adapter from this source release and follow the pinned upgrade in
[Restoration](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.12.0/docs/RESTORE.md#4-initialize-local-credentials-and-review-installation).
The embedded adapter compatibility label remains 1.1.0.

[Changes since 0.11.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.11.0...v0.12.0).

## 0.11.0 — 2026-11-25

Add scoped support for official Vortex 2.11.0 and strengthen operation, adapter
upgrade and source recovery checks. Changes since
[0.10.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.10.1...v0.11.0).

### Added

- Admit the reviewed official Vortex 2.11.0 executable, application package and
  extension set for new own-local Cyberpunk ZIPs and supported native
  installation questions. Verified ZIPs may have the exact native installation
  association and Vortex metadata written by this host.
- Accept a stable UTF-8 argument file for bridge CLI tool calls and show known
  blockers in collection update readiness.

### Fixed

- Require exact native transition evidence for install, deploy and dialog
  completion. Check the settled active profile on conflict reads and exact
  collection members on a supported wizard's Done transition.
- Preserve opaque download IDs, failed or interrupted operation evidence and
  reconciled receipts. Cancel pending plans promptly before effects, verify lock
  ownership before release and publish adapter upgrade receipts without
  replacing existing evidence.
- Bound request fragmentation, conflict details, archive observation and
  polling. Keep JSON-RPC IDs reserved until the response is written and list
  bridge-provided tools once during paginated discovery.
- Verify the complete adapter source inventory and exact provenance before
  installation or metadata synchronization. Isolate process probes and
  credential-related subprocesses and use the absolute system PowerShell for
  Windows DPAPI.
- Restore verified Git bundles under long Windows paths. Check supplied pnpm
  archives during planning. Preserve Nexus CLI arguments and exit status, verify
  its retained installation and run the exact staged Nexus uploader bytes with
  credentials scoped to the upload.
- Retire the obsolete live smoke script and clean up owned test fixtures once
  their checks have finished.

### Upgrading and verification

- The suite version is 0.11.0. The embedded adapter keeps compatibility label
  1.1.0. Rebuild and upgrade the installed extension using
  [Restore and build](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.11.0/docs/RESTORE.md).
- Isolated official Vortex 2.11.0 checks cover two ZIPs in a single plan, one
  deployment, restoration, duplicate refusal, supported test dialogs and clean
  shutdown. The full native collection wizard on stock Vortex 2.11.0 still
  needs separate admission and end-to-end verification.

## 0.10.1 — 2026-11-18

Fix operation reporting and recovery across Vortex, the MCP bridge and Nexus
publishing. Changes since [0.10.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.10.0...v0.10.1).

### Fixed

- Recheck install, enable, deploy and download state before publishing successful
  Vortex receipts. Report failed or paused ZIP imports promptly and preserve
  ambiguous installation and dialog attempts for reconciliation.
- Reject invalid MCP arguments before contacting Vortex, handle malformed tool
  replies and accept valid case variations in SSE content types. Improve
  timeout and failure reporting for guarded installs.
- Reject empty or damaged upload ZIPs before reading credentials. Tighten
  upload transport checks and receipt reconciliation.
- Validate existing package directories before overwriting or saving them as
  rollback copies. Bound reads of existing recovery files and pinned build-tool
  archives. Keep the Nexus CLI wrapper usable from a relocated checkout.

### Verification

- Repeated the cross-audit, added regressions for the affected workflows and
  made the deferred-admission timeout and abort test deterministic.

This is a source release. Rebuild and upgrade the installed Vortex adapter to
use the runtime fixes. The adapter's compatibility label remains `1.1.0`.

## 0.10.0 — 2026-11-16

Support the reviewed official Vortex 2.10.1 host, assess local collections and
continue answering installation questions when Vortex inserts the next prompt.
Changes since [0.9.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.9.0...v0.10.0).

### Added

- Admit the pinned official Vortex 2.10.1 executable and ASAR for own-local ZIP
  installation, collection wizard transitions and native installation questions.
  Verify the reviewed closure of 122 bundled extensions and Cyberpunk Support
  0.13.3. Vortex 2.9.1 keeps its separate admission checks.
- Assess installed variants for local collection records without Nexus collection
  or revision IDs. Preserve exact component and installer-specification matching,
  and reject partially populated or malformed collection identities.
- Carry reviewed game-extension identities forward across supported host versions
  without admitting changed or unknown extension sources.
- Capture a read-only disk baseline for an explicitly pinned Cyberpunk profile.
  Preserve that profile and its full input context in the plan and ledger,
  replacing the historical fixed DEV-profile restriction.

### Fixed

- Accept newly queued installation questions after a response when the older
  questions retain their relative order. Continue refusing disappeared or
  reordered retained questions and uncertain responses.
- Verify isolated stock-host installation while ordinary Vortex is stopped,
  preserving its profile, deployment and operation records. Handle proven changes
  within the fixture process family during process checks.
- Isolate historical executor fixtures from parallel writes outside the owned
  source tree while retaining source and physical-identity checks.
- Correct the setup guide's checksum filename, list the supported official
  hosts and repair the local-install request-ID description.
- Keep the upstream architecture document compatible with the updated formatter.

### Development dependencies

- Update oxfmt 0.75.0 → 0.78.0, oxlint 1.90.0 → 1.93.0,
  Vite 8.3.5 → 8.3.8 and Vitest 5.0.5 → 5.1.0.
- Keep weekly Dependabot proposals enabled. Limit Node declarations to the
  supported host line and Vortex API declarations to 2.9.1.

### Upgrading and verification

- This source release retains the adapter's 1.1.0 compatibility label. Follow
  [Restore and build](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.10.0/docs/RESTORE.md)
  to update an installed extension while preserving its credentials and receipts.
- Official Vortex 2.10.1 isolated checks cover disabled ZIP installation,
  duplicate refusal, enable/deploy, a two-ZIP plan, restoration and clean shutdown.
  See [the verification record](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.10.0/docs/STOCK-LOCAL-INSTALL.md#verify-official-vortex-2101).
- General Nexus-mod installation and replacement use the separately reviewed
  native workflow. Gameplay acceptance remains specific to each mod setup.

## 0.9.0 — 2026-11-16

Control supported Vortex installation prompts from MCP and inspect installed mod
records without reading raw attributes. Changes since
[0.8.1](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.8.1...v0.9.0).

### Added

- Read the current native installation question, respond to a supported prompt
  and check its outcome with `read_native_dialog`, `respond_native_dialog` and
  `read_native_dialog_operation`. Supports Cancel, Ignore dependencies and
  Update current profile through the reviewed Vortex 2.9.1 adapter. Observations
  survive separate HTTP requests. A dismissed prompt confirms only the response.
- Read mod record fingerprints with `read_mod_record_fingerprints`, including
  records with native Date install timestamps. Compare records without returning
  raw mod attributes.
- Inspect bounded extension state and loaded effective IDs, including queued
  removals, with `read_native_preflight`. Missing or changing inputs are marked
  incomplete.

### Fixed

- Reconcile a lost or unusable ZIP installation response by the original request
  ID. Reject Windows request ID aliases and unsafe receipt files. Parse SSE
  consistently across packet boundaries and stop accepting stdio requests when
  the output pipe closes.
- Keep nested operation receipts during an adapter upgrade. Refuse the swap
  when the installed adapter has disappeared or changed, and check that Vortex
  is stopped immediately before swapping. Validate build inputs before writing
  the package and generate recovery pins from the staged Git blobs.
- Preserve tracked-download failure vetoes through settlement. Bound archive
  reads and reuse the application-source hash within the same renderer when
  reading and answering a native dialog.
- Bind Nexus upload finalisation, version creation and changelog submission
  to the reviewed request and prevent repeat dispatch. Reject unsafe local CLI
  paths and identify the exact failing pristine API cache in errors.

### Compatibility and dependencies

- Admit Cyberpunk Support 0.13.2 alongside 0.13.1 for the reviewed Vortex 2.9.1
  local ZIP route. Refresh the reviewed Far Cry 6 extension pin to 1.2.3.
- Update runtime dependencies `hono` 4.13.14 → 4.13.16 and
  `@hono/node-server` 2.1.5 → 2.1.6 to address registry advisories.

### Upgrading

- This is a source release. Follow [Restore and build](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.9.0/docs/RESTORE.md)
  to rebuild and load the resident adapter. The embedded compatibility label
  remains 1.1.0. Refresh tool discovery after updating a running MCP client.
- See the [tooling audit](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.9.0/docs/TOOLING-AUDIT-20261116.md)
  for the source, package and isolated process checks and their limits.

## 0.8.1 — 2026-11-04

Fix reading and publishing large immutable capture records. Changes since
[0.8.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.8.0...v0.8.1).

### Fixed

- Allow immutable-record callers to specify token and nesting limits within the
  strict JSON parser's existing hard caps. Large captures can otherwise be
  rejected even when they fit the byte limit. Publication and exact readback use
  the same limits.
- Preserve default limits, duplicate-key rejection, physical file identity checks
  and guarded publication. Invalid limit options are rejected at construction.

### Upgrading and verification

- Update the source checkout used by capture helpers. The resident Vortex adapter
  and dependencies are unchanged; this fix does not require a Vortex restart.
- Regression coverage includes a real 4,386,417-byte capture, a larger modeled
  file baseline, malformed inputs and unchanged default-limit behavior.
- This release adds no installation or collection-prompt capabilities. Live
  acceptance limits recorded for 0.8.0 still apply.

## 0.8.0 — 2026-11-03

Add named MCP commands for stock collection prompts on official Vortex 2.9.1.
Changes since [0.7.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.7.0...v0.8.0).

### Added

- Add `read_collection_wizard` and `advance_collection_wizard` for Install Now
  and Done in a newly observed collection session. Use fixed renderer controls,
  exact collection/profile/archive bindings and durable operation receipts.
  No desktop input, debugging port or Vortex application patch is used.
- Add `read_collection_update_prompt` and `advance_collection_update_prompt`
  for the stock Download Update prelude observed from its original update event.
- Add `read_collection_dialog` and `respond_collection_dialog` for the stock
  previous-version question in the retained collection session. Only Update
  current profile is supported, with remembered choices off. A successful reply
  proves dialog dismissal, not completed installation or deployed bytes.
- Allow tracked-Nexus read-capture preparation for an explicit current profile
  with `--profile-id`. Existing kits retain their original profile restriction;
  preparation never switches profiles or authorizes installation.

### Fixed

- Allow another version question to append while the current answer is being
  prepared, while preserving the original queue prefix and selected records.
  Known failures before any answer release only that preparation slot; uncertain
  or consumed operations remain blocked and cannot be replayed.
- Use the maintained preference, scope and settlement policies directly when
  preparing tracked-Nexus helpers, rather than requiring replaced legacy copies.
- Compare an own `hidden: undefined` discovery property as absent only at eight
  source-reviewed tool paths. Explicit visibility values, unrelated undefined
  fields and all other settings remain strict; native settings are not modified.
- Admit source-reviewed temporary helpers for collection inspection without
  weakening the separate admission rules for ordinary local ZIP installation.

### Upgrading and verification

- Rebuild and upgrade the adapter, then refresh the MCP bridge/client to discover
  the named commands. The embedded compatibility label remains 1.1.0; identify
  the actual code by its bundle hash. Dependencies are unchanged.
- Install Now passed a real authorized collection test. Download Update,
  previous-version responses and Done through MCP still require live acceptance.
  Separate Windows UI Automation used to finish that test does not prove those
  MCP actions. See [the scope and acceptance record](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.8.0/docs/BACKGROUND-COLLECTION-WIZARD.md).
- Source/model tests cover binding drift, appended questions, ambiguous records,
  source admission, receipts and uncertain outcomes. The updated adapter was
  loaded locally; ordinary ZIP readiness and collection inspection passed.
- Resume, arbitrary dialogs, general Nexus installation/replacement and managed
  removal are outside these new commands. Existing sessions with missed lifecycle
  events are not adopted. Verify staged/deployed files and preserved profiles
  separately; a native transition is not installation or gameplay proof.

## 0.7.0 — 2026-11-03

Install several new own-local Cyberpunk ZIPs in one reviewed plan, then explicitly
enable them and deploy once. Changes since
[0.6.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.6.0...v0.7.0).

### Added

- Add `install_local_archive` steps to `run_mod_plan` and the session CLI. Check
  readiness before any plan effect, install disabled before activation, and
  verify each acknowledgement against its original durable receipt. A lost
  response stops later steps and deployment without replaying completed work.
  Reject request IDs that alias by case in plans containing installation.
- Add `assess_installed_candidates` for exact installed old/candidate pairs and
  collection requirements. Compare native file identity and installation choices,
  account for other profiles and ignored rules, and retain explicit conflict or
  insufficient-evidence results. This read does not authorize migration or prove
  staged payload compatibility. See [candidate assessment](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.7.0/docs/INSTALLED-CANDIDATES.md).
- Report installation phases, elapsed checks and waiting reasons through live
  reconciliation and retained diagnostics. Bound host, metadata and callback waits
  by the shared work budget; a timeout does not cancel native work or permit retry.
  Durable receipt finalization remains observed through completion.

### Improved

- Reduce fresh process probes in own-local installation from fourteen to six,
  keeping probes at native-effect and completion boundaries. Intermediate checks
  still verify context, paths, physical identities and running tools; process
  absence is not cached. Other operations retain their existing check policy.
- In six alternating isolated-host runs with the same 219-byte ZIP, median request
  time changed from 6,233 to 3,755 ms. This includes observation and receipt work;
  it is a small fixture result, not a collection-throughput guarantee.
- Replace the native fixture's intermittent WMI inventory with bounded native
  process and generation checks. Wait for specific profile-setup completions
  instead of allowing background setup to overlap the test baseline.

### Upgrading and verification

- Rebuild and upgrade the installed adapter for diagnostics and candidate reads;
  refresh the MCP bridge for the new client plan schema. The embedded adapter
  keeps its 1.1.0 compatibility label; use bundle hashes to identify its code.
- The two-ZIP plan passed isolated official Vortex 2.9.1 acceptance, including
  disabled-install checkpoints, eleven durable completions, deployment owners
  and hardlinks, restoration and preservation of a second profile's existing mod.
  The ordinary adapter was activated and its context/inventory/manifest preserved.
- Scope remains new own-local noninteractive Cyberpunk ZIPs, up to 64 MiB each.
  General Nexus installation, replacement, FOMOD and automatic provider migration
  remain unsupported. No custom Vortex build is required. Dependencies are unchanged.

## 0.6.0 — 2026-11-03

Install new own-local Cyberpunk ZIPs through the running official Vortex 2.9.1
without generating a temporary extension for each mod. Installation leaves the
mod disabled; enablement and deployment remain separate reviewed operations.
Changes since [0.5.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.5.0...v0.6.0).

### Local installation

- Use `read_native_preflight` to inspect the Vortex version, updater state,
  deployment targets and staging tag before installation. A staging tag
  alone cannot establish readiness.
- Add `read_local_install_readiness` to check the actual official application
  package and loaded extensions against reviewed source pins before installation.
- Add `install_local_archive` for new own-local, noninteractive Cyberpunk ZIPs.
  The ZIP filename without its extension becomes the expected mod ID.
  The limits are 64 MiB compressed, 256 MiB unpacked and 4,096 entries.
  Check ZIP CRCs, bounded paths/sizes and exact archive hashes; import once,
  install disabled, verify staged payload hashes and preserve existing mods
  and profile flags. Refuse existing owners/downloads, metadata matches and
  native replacement attempts. See [scope and usage](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.6.0/docs/STOCK-LOCAL-INSTALL.md).
- Retain one durable operation intent across import and installation. A timeout
  or uncertain result blocks further writes and cannot be retried automatically.
  Reconciliation reports matching downloads and the expected installed record.
- Cache source hashes only while physical file generations remain unchanged.
  Host or extension changes require renewed source review.
- Share the existing ZIP validator between resident installation and offline
  helper preparation instead of maintaining a second parser.

### Verification and limits

- The bundled MCP tool passed an isolated official-Vortex install, enable,
  deploy, disable and restore cycle with byte, owner and hardlink checks.
  A nonempty fixture preserved its existing mod and profile flags; a duplicate
  archive was refused before effects. The ordinary Vortex session stayed unchanged.
- Regression tests cover source/input drift, metadata arriving after admission,
  context changes, collision aliases, native failures and lost callbacks.
- This is not a general Nexus/update/FOMOD installer. The legacy
  `install_download` remains disabled. No Vortex application patch or custom
  Vortex build is installed by this feature.
- Direct runtime/build dependencies are unchanged from 0.5.0. The resident
  adapter keeps its 1.1.0 compatibility label; bundle hashes identify its code.

### Other changes since 0.5.0

- Add resident native version, updater, deployment-target and staging-tag
  observations; report missing staging initialization explicitly.
- Detect missing native helper inputs before preparation and preserve exact
  request IDs and journal identities across retries/readback.
- Retain the internal extraction, persistence and application-source experiments
  below as development sources. They are not required by the stock installer,
  are not an installed Vortex update, and are not its public installation API.

### Inactive application-source development

The following entries describe the separate experimental path. References here
to unavailable installation apply to that path, not `install_local_archive`.

- Keep failed startup cleanup from discarding an incomplete mod record. The
  prepared Vortex patch preserves synchronous startup ordering, stops later
  removals on failure and retains shared ownership. It is not installed and
  grants no physical cleanup or native installation permission.

- Assemble the reviewed Vortex source patches through one pinned six-file,
  20-patch graph. Reject changed inputs and packet drift; return detached output
  bytes and a receipt that keeps compilation and native admission unverified.
  Full renderer qualification found and repaired two Bluebird type mismatches
  and an unknown rejection passed to an Error callback. The complete series
  passes the original renderer typecheck and webpack build in isolation; it is
  not an installed Vortex update.

- Prepare shared deployment queue/writer, purge and refresh ownership. Join
  cancellation and manifest recovery, preserve primary failures and prevent
  swallowed errors from becoming successful completion. These patches are not
  installed in Vortex; native registration and installation remain unavailable.

- Prepare shared ownership for native remove/create handlers. Join removal branches
  and cancellation, report partial failures, publish successful sibling records
  and preserve the first error without repeating callbacks or uncertain batches.
  These source patches are not installed in Vortex.

- Prepare shared install-manager exclusion covering queued installs, simulation,
  dependencies and their completion tails. Native dispatch and registration
  remain disabled; this source patch is not an installed application update.

- Add an internal background ZIP worker with original-handle handoff, bounded
  control delivery and immutable operation/job bindings. This runs in own scratch;
  Vortex registration and the public installation endpoint remain unavailable.
- Reject ancestor replacement during final journal readback, bound source-file
  hashing and create worker scratch through retained native parent handles.
- Add an internal ZIP backend that creates outputs exclusively and keeps their
  original handles through transfer. Unsupported archives and existing outputs
  refuse without an overwrite or extractor fallback; MCP installation stays disabled.
- Add an internal fixed extractor process owner with shared handle custody,
  sticky cancellation, bounded pipe polling and terminal-gated handoff. It is
  not connected to the MCP installation operation.
- Exercise controlled guardian loss with suspended and active extractor fixtures
  and a real intent journal. Owner loss requires reconciliation regardless of
  process exit code; source drift and replay remain refused in the fixture.
- Add opt-in Windows custody tests with a separate surviving custodian and a
  controlled caller crash. Document the observed early-release gap in child-only
  handle inheritance; SDK/Vortex integration and general recovery remain unproved.
- Add internal archive/temp custody and handoff through the original held
  directory handle. Windows tests and an actual 7z fixture cover the normal path;
  crash custody, no-clobber extraction and Vortex installation remain unproved.
- Prepare explicit job-owned extraction with a fixed archive/destination tuple,
  bounded launches and cancellation that blocks later attempts. Ownership stays
  attached to the instance across asynchronous callbacks. This is an uninstalled
  source integration; it does not enable native installation through MCP.
- Add an internal passive child-resource observer with status independent of
  caller promises. It waits for consistent child and pipe close observations;
  cancellation or a timeout cannot manufacture completion. Native installation
  and cleanup permissions remain unavailable.
- Prepare an extractor error-settlement patch that retains the first failure
  and waits for the exact child to close before rejecting, including stream
  errors and asynchronous cancel failures. Failed kill requests cannot report
  termination. The patch is uninstalled; cancellation classification and complete
  native installation acceptance remain separate gates.
- Add an internal Windows handle-owned transfer library: exclusive new targets,
  bounded hash-verified copying and retained partial output on failure. Native
  tests cover aliases, junctions and interrupted handle lifetimes. It is not
  connected to Vortex installation and grants no installation permission.
- Bound HTTP audit-server startup and preserve bind failures instead of waiting
  indefinitely for `listening`. Test-only cleanup closes the exact owned server;
  regression coverage includes occupied ports, deadlines and unfinished uploads.
- Prepare a Vortex transfer-worker join patch: after failure, stop new callbacks
  and wait for started mkdir/copy callbacks before returning the first error to
  cleanup. It preserves normal concurrency and leaves global dependency helpers
  unchanged; native termination and safe cleanup remain separate gates.
- Prepare a Vortex transfer patch that propagates failed copy fallbacks instead
  of reporting success. Source-derived tests preserve the self-copy exception
  and verify that rejection does not prove other transfers have stopped. The
  patch remains uninstalled; no-clobber and safe cleanup are separate gates.
- Prepare a private new-disabled Vortex selection patch that rejects provider,
  owner/path and all-profile conflicts before legacy replacement branches. Public
  installation remains unavailable; the patch is uninstalled and does not prove
  physical ownership, safe cleanup or complete native acceptance.
- Add an immutable full-request install-intent journal with exact digest-bound
  readback and process-exit/failure tests. It grants no native effects or replay;
  power-loss persistence and the durable executor remain unproved.
- Fix plan-journal root replacement races during reservation and reading. A
  moved operation directory cannot make a replacement root authoritative. Share
  the immutable record I/O between both journal schemas.
- Add an offline native-dispatch request model with complete-plan binding and a
  synchronous 1,024-operation consumed-ID registry. Both operation and job IDs
  prevent replay within the modeled lifetime; native dispatch, durable intents
  and installation permission remain unavailable.

## 0.5.0 — 2026-10-31

Adds process-check benchmarks, an isolated Rust CLI and source-tested native
installation contracts. This is a source release: the resident Vortex guard
still uses its existing backend. No Rust executable or Vortex application
update is included, and native archive installation through MCP remains unavailable.
Changes since [0.4.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.4.0...v0.5.0).

### Process diagnostics

- Add `process-probe-benchmark.mjs` and `process-probe-compare.mjs`. Both default
  to plan-only; explicit `--run` starts bounded read-only measurements. Reports
  retain initial observations and separate subprocess wall time, full-call
  validation and executable admission. Alternating comparisons omit raw process
  lists.
- Add a process-only Rust Toolhelp CLI with a closed request/reply format,
  exact request IDs and bounded UTF-8/UTF-16 validation. Partial enumeration,
  malformed output and unexpected arguments refuse.
- Add an explicit static-CRT build recipe and bounded AMD64 PE import inspection.
  Native tests can require the reviewed declared OS imports before launching
  the exact compiled artifact. Clean-Windows and distribution acceptance remain
  separate checks.
- In one local sequential 40-pair run, median full-call time was 296.86 ms for
  PowerShell and 49.96 ms for the static prototype. This measures one component,
  not complete installation or renderer responsiveness. See the
  [method and results](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.5.0/docs/PROCESS-PROBE-EXPERIMENT.md).

### Native installation preparation

- Add a pure tracked-install job model with bounded strict JSON, canonical plan
  identity and replayed callback, terminal and cleanup observations. It grants
  no native effects or installation permission.
- Include exact-source Vortex 2.9.1 patches for ordinary tracking collisions,
  one-shot callback delivery and separate per-invocation core-tail diagnostics.
  The callback patch preserves reentrant tracking replacements and isolates
  notification failures from destructive cleanup. The activity patch joins
  error cleanup even when error formatting throws. These patches are uninstalled;
  source-derived tests do not replace a complete Vortex build or native acceptance.
- Specify the future fixed new-disabled entrypoint, durable preallocated job ID,
  bounded one-shot consumption and uncertain-result recovery. The contract is
  documented but the native executor is not implemented.

### Maintenance and compatibility

- Rename the project to Vortex Nexus Modding MCP at
  `Antrakt92/vortex-nexus-modding-mcp`. Accept both repository URLs in existing
  packages and source recovery. Historical release names, hashes and recovery
  bundle pins remain unchanged.
- Document bounded post-task cleanup through the Recycle Bin, preserving active
  consumers, source, required fixtures and reconstruction inputs. No general
  MCP deletion operation is added.
- Validate Rust source and Cargo lockfile UTF-8 before pinning source inventories.
- Pin the optional prototype to Rust 1.99.1, windows-sys 0.61.2, serde 1.0.229 and
  serde_json 1.0.154. Its Cargo lockfile and dependency review are included.
  Existing JavaScript dependency versions are unchanged.

### Verification and upgrading

- Local verification passed 605 MCP/helper tests, 57 Python recovery/cache/version
  tests, 35 installer tests and six Rust tests, with no skipped tests. The native
  CLI and declared imports were checked against an independently parsed local
  build; this does not establish clean-machine or installed-Vortex acceptance.
- The suite version is 0.5.0; the embedded adapter label remains 1.0.4. Updating
  this source checkout does not activate Rust, apply native patches, restart
  Vortex or enable MCP installation/removal. Preserve the existing runtime
  workspace, credentials and operation receipts.

## 0.4.0 — 2026-10-30

This release adds status checks for interrupted plans, prepares own-local mod
archives for reviewed installation helpers, and adds optional background
source-file checks. Native installation and removal remain separate guarded
workflows; the MCP does not gain a general-purpose installer.
Changes since [0.3.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.3.0...v0.4.0).

### Added

- `inspect_mod_plan` and the `plan-status` CLI read saved plan IDs, step intents
  and operation receipts after a disconnect. Inspection does not replay a step,
  resume a plan or clear an unresolved operation.
- `read_mod_lifecycle` reads batches of 1–20 installed mod IDs, including usage
  across profiles, pending removal, incoming requirements and archive references
  across games. This endpoint requires a rebuilt host bundle.
- An offline binder checks an own-local ZIP's CRCs, payload, archive hash and
  source/build evidence before preparing an inactive helper for the supported
  template family. Preparation does not authorize installation or replacement.
- Optional `--source-proof-mode worker` shares pending source proofs and drains
  checks before final verification. The read-only worker supports standalone
  Node and the verified Vortex runtime's physical `original-fs` backend.
  Prepared kits remain inactive until their native admission checks pass.
- A pure own-install preflight checks a detached inventory/metadata model for
  one new mod installed disabled, with no existing provider. Its result withholds native
  effects; it is not proof of the native installer's final selection.
- A keeper records declared build inputs and verifies restoration into a separate
  directory. Unknown consumers or unproven native restoration still block
  retirement; this tool does not remove mods.
- API-cache inspection explains missing, stale or failed generation. Explicit
  generation checks input, tool and recipe pins and retains immutable receipts;
  an older reference is not used as a fallback.
- Source-bound technical-settings comparison admits only eight reviewed tool
  rediscovery timestamp leaves and preserves all other settings. Collection-release
  guidance distinguishes preparation, publication and post-release work. Collection
  submission and profile switching are not added to the MCP.

### Improved and fixed

- Decode fragmented MCP event streams incrementally, including CR-only line
  endings. In a synthetic 2 MiB response with 512-byte chunks, median decode time
  fell from 1,065.7 ms to 5.6 ms. This measures parsing, not live installation.
- Avoid unnecessary receipt reads after failed initial plan admission. Started
  reads still settle and successful plans retain their checks.
- Give the supported own-helper payload check an independent physical reader
  instead of clearing the entire collection cache. Its generated-helper test
  halved hashed bytes while retaining physical observations and rehashing the new
  payload. Live installation speed has not been measured.
- Preserve asynchronous guard results across generated lifecycle boundaries and
  recheck live context immediately before native commands.
- Accept reviewed helper configurations up to 8 MiB. Individual source modules
  retain the 1 MiB limit. Tracked Nexus helpers now admit reviewed batch sizes
  from one through four and reject duplicate download/native targets.
- Reject mismatched helper entrypoints, engines and reviewed package names,
  archive hashes or sizes before activation.
- Make failed source recovery retryable through a verified temporary checkout.
  Reject linked skill manifests, linked inventory outputs and invalid UTF-8 in
  maintained text; write the source inventory atomically.
- Allow `sync-provenance --package-root` for a verified package outside the runtime
  workspace without relaxing bundle, license, source or receipt checks.
- Add guarded retirement of exact obsolete Rusty-hook templates, preserving
  unknown hooks, configuration and recovery evidence.
- Bound HTTP audit waits and close server admission before test teardown.
  This repair changes the tests, not production request handling.
- Document native Vortex shutdown through owned hidden windows in agent guidance
  and MCP metadata, with process-identity checks and no force fallback.
- Remove the README banner and simplify setup, support and release wording.

### Dependencies and compatibility

- Update the local pnpm bootstrap from 9.15.0 to 10.34.9. The JavaScript dependency
  lockfile is unchanged; local verification invokes the selected tools directly.
- The optional standalone redscript CLI used for API-reference verification was
  updated locally from 0.5.31 to 0.5.32. It is not bundled in this source archive
  and does not replace installed SCC.
- The suite version is 0.4.0; the embedded adapter label remains 1.0.4. Installing
  a source release does not update an existing Vortex extension automatically.

### Verification and upgrading

- Follow [Get started](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.4.0/docs/GETTING-STARTED.md) to build from source. Preserve the
  existing runtime workspace, credentials and receipts when updating. Reconnect
  an existing MCP client to load changed client-side tools and descriptions.
- Exact production worker/coordinator components passed read-only probes inside
  Vortex 2.9.1. This does not establish generated-installer acceptance or an
  end-to-end installation speedup. The default `cached-sync` preparation stays
  unchanged; generic native installation and removal remain unavailable.
- 498 MCP/helper tests (including the separately retained pinned templates),
  54 Python recovery/cache/version tests and 33 installer tests passed locally,
  with no skipped tests. Source-integrity checks also passed.
  Tests, host activation, deployed-file verification and gameplay are separate
  evidence boundaries. No game is launched by these tools.

## 0.3.0 — 2026-10-29

This release adds tools for preparing installation scripts from tracked Nexus
downloads and fixes full mod-list reads when a mod has an empty version.
Changes since [0.2.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.2.0...v0.3.0).

### Added

- Prepare installation scripts for batches of up to four tracked Nexus mods.
  A published mod you maintain uses a separate one-mod batch.
- Prepare a read-only helper to collect the Vortex data needed by those scripts.
  Both tools support specific templates; the generated scripts need source,
  package and current-state checks before they can run.
- Setup and troubleshooting instructions, a documentation index, bug and feature
  request forms, a PR template and private vulnerability reporting.

### Fixed and changed

- Read the full mod list even when a mod's version is empty.
- Accept native mod IDs containing spaces, punctuation and Unicode. Download IDs
  keep their separate validation rules.
- Check installed files and their SHA-256 hashes while waiting for installation
  to finish. A delayed Vortex `modSize` value no longer causes a false timeout
  in newly prepared helpers.
- Reuse hashes for unchanged source files, including Vortex's `app.asar`.
  A changed file still stops the helper. The test covering ten repeated checks
  now performs one hash instead of ten; overall install time has not been measured.
- Preserve the captured Move Your Way settings rather than requiring the old
  two/two values. Remove an unused policy module from Nexus helper kits.
- Set `VERSION` to 0.3.0. Release 0.2.0 accidentally contained 0.1.0 in that file;
  a new test checks that the version and dated changelog entry agree.

### Dependencies and compatibility

- The adapter's package manifest and lockfile are unchanged from 0.2.0. This
  release adds helper and inventory behavior without another dependency upgrade.
- Existing supported helper templates remain the preparation boundary. Batch
  preparation does not add a general-purpose mod-installation API to the MCP.

### Testing and setup

- 271 MCP tests, 17 recovery/version tests and 28 installer tests passed.
  The maintainer's integration run also used local template fixtures that are
  not included in the download.
- After upgrading the Vortex extension, all 433 mod records could be read.
  File, hardlink, preference and operation-record comparisons passed.
  See [the test report](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.3.0/docs/AUDIT-20261029.md#subsequent-live-upgrade-and-acceptance--2026-10-29).
- Build the extension from source using [Get started](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.3.0/docs/GETTING-STARTED.md).
  The MCP itself does not install mod archives. Existing installation scripts
  and operation records must be checked before retrying a failed operation.

## 0.2.0 — 2026-10-29

Reusable native-helper preparation, clearer installation diagnostics and an
updated development toolchain. This source release includes all changes since
[0.1.0](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/v0.1.0...v0.2.0).
The embedded Vortex adapter label remains 1.0.4.

**Archive note.** The published ZIP and tag both contain `0.1.0` in
`VERSION`. Use the `v0.2.0` tag, the dated changelog entry and the
release checksum to identify this build.

### Added

- **Offline native-helper preparation:** `prepare-native-helper.mjs` produces a
  held code kit for the reviewed single-package Cyberpunk template. Dry-run is
  the default; preparation does not approve or activate installation.
- **Complete module verification:** exact source/module hashes, a kit manifest
  and a final `verify DIR --materialization` gate detect missing dependencies,
  stale pins and incomplete or incorrect copy maps before native effects.
- **Physical proof counters:** report hash calls, cache hits and logical bytes
  hashed so subsequent installation investigations have concrete measurements.

### Improved

- Integrate the maintained settlement/import observers into newly prepared
  helpers instead of copying the legacy whole-record settlement observer.
- Reuse a physical hash across hardlink aliases only while the checked file
  generation matches; check file metadata again after hashing and bound the cache.
- Hash `app.asar` once through the retained source-pin loop instead of twice in
  the supported helper template.
- Report separate guard/read/sleep timing, waiting predicates and the last
  operation when installation settlement fails or reaches its deadline.

### Fixed

- Reject local-archive readiness when nested custom, repository or collection
  metadata contains a Nexus identity, including alternate ID names and containers.
- Stop the download regression suite from mistaking slow receipt fsync for a
  guard failure: replace its 150ms watchdog with a bounded test-runner timeout.
  Production timeouts and failure/interlock assertions are unchanged.
- Make lint/format checks inspect explicit reviewed files even when an isolated
  build sits below an ignored `local-state/` directory. Empty inventories fail;
  invalid-source and formatting probes confirm that files are actually checked.

### Dependencies

| Development dependency | Previous resolved version | New version |
| --- | --- | --- |
| TypeScript | 5.9.3 | 7.0.2 |
| Vite | 7.3.7 | 8.3.5 |
| oxfmt | 0.65.0 | 0.75.0 |
| oxlint | 1.80.0 | 1.90.0 |
| Node declarations | 22.20.1 | 24.19.2 |
| Tinypool override | 2.1.2 | 2.2.0 |

- Keep Redux 4.2.1 to satisfy Vortex API 2.9.1's exact peer requirement; use Node
  24 declarations for the selected Node 24 build/runtime major.
- Production MCP/Zod/HTTP dependencies and their resolved closure are unchanged.
- Retain original upstream attribution/licenses and refresh accepted source pins,
  the dependency lockfile and the recovery manifest.

### Documentation and maintenance

- Expand README and CONTRIBUTING with current workflows, local verification,
  source-inventory updates, branch lifecycle and release guidance.
- Document native-helper preparation, fresh binding and activation boundaries;
  attempted/completed helpers and uncertain-operation receipts stay frozen.
- List all seven published Cyberpunk mods and the Past the Night collection.
- Enable weekly Dependabot version proposals, group minor/patch updates and
  retain pending proposals for review. Record compatibility decisions for the
  earlier dependency PRs; completed branches are removed after integration.

### Verification and current limits

- **442 local tests passed:** 252 maintained adapter/client/package/wire tests,
  146 upstream/adapted safety tests, 16 recovery/bootstrap tests and 28 synthetic
  installer tests. Frozen-lockfile installation, typecheck, lint, formatting,
  builds and source-integrity checks passed.
- Registry audits on 29 October reported **zero known advisories** across
  7 production / 219 total entries. Lint retains one test-helper scoping warning;
  Vite retains its future native-config-loader warning. Neither is suppressed.
- The permanent MCP still refuses native installation/replacement. Reviewed
  helpers require fresh package, baseline, context and effect approval.
- Full native guard/poller costs and synchronous Windows process enumeration
  remain follow-ups. Real-install duration with this kit has not been measured.
- The known `OPERATIONAL_VALUE_NOT_CURATED` full-inventory limitation remains.
- Publishing this source release does not install or activate a Vortex package,
  restart Vortex, reconnect clients or establish gameplay acceptance.

See [helper preparation](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.2.0/docs/NATIVE-HELPER-PREPARATION.md),
[dependency verification](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.2.0/docs/DEPENDENCY-AUDIT.md#29-october-toolchain-refresh)
and [maintenance decisions](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.2.0/docs/MAINTENANCE.md) for detailed scope and evidence.

## 0.1.0 — 2026-10-29

First versioned source release. The earlier `recovery-sources-20261025` tag remains
the immutable host for upstream recovery bundles. The full change range since
that snapshot includes new capabilities and fixes, so this starts the suite's
SemVer series at 0.1.0. The embedded adapter label remains independently 1.0.4.

### Tools in the first release

The matching bridge exposed 19 tools, including the three combined
operations described below. It kept the generic `install_download` hidden.

| Task | MCP tools |
| --- | --- |
| Inspect the session and profile | `health`, `inspect_session`, `list_profiles`, `list_mods` |
| Inspect downloads and collections | `list_downloads`, `find_collection_downloads`, `read_collection_health` |
| Check rules and dependencies | `list_mod_rules`, `find_mod_dependents` |
| Check conflicts | `list_file_conflicts`, `list_known_mod_conflicts`, `list_unsolved_conflicts` |
| Inspect prompts and external changes | `list_dialogs`, `list_external_changes` |
| Download, change flags or deploy | `download_nexus`, `set_mods_enabled`, `deploy_mods` |
| Run a plan or check an earlier request | `run_mod_plan`, `reconcile_operation` |

### Added

- Combined `inspect_session` MCP/CLI inspection, with optional conflicts and
  collection diagnostics, bounded concurrent reads and explicit partial coverage.
  Reaching 500 mods or 500 downloads yields `partial`.
- `find_collection_downloads` for up to 100 exact Nexus mod/file pairs and compact
  tracked candidates, including duplicates and unknown identity counts.
- `run_mod_plan` through MCP and the session CLI: offline validation, pinned
  download-only steps, batched enable/disable changes and one optional final deploy.
  A plan accepts up to 100 steps and each flag change accepts up to 100 mod IDs.
- Reusable local-import and install-settlement observers for reviewed native helpers,
  with exact record/flag expectations and specific waiting diagnostics.
- Updated onboarding, workflow guides, audit records and links to maintained Nexus mods.

### Improved

- Overlap independent inspection/receipt reads while keeping changes serial.
- Reuse the game catalog within a synchronous inventory scan.
- Preserve stable request IDs, reconcile receipts and stop later plan steps on
  cancellation or connection closure after an invoked action settles.
- Keep legacy entrypoints bound to the existing runtime workspace and preserve
  credentials/receipts during supported maintenance and recovery.

### Fixed

- Invalid RPC IDs reaching direct dispatch; cancellation delayed at active queue capacity.
- Malformed diagnostics and contradictory structured/text responses accepted as valid.
- Archive checks returning success after record/file changes during hashing or receipt fsync.
- Import readiness using stale record identity after its final awaited guard,
  mutable expectations across awaits and synchronous guards overrunning deadlines.
- Settlement timers reset by unrelated catalog metadata.
- Empty recovery manifests and truncated native-preservation snapshots accepted as verified.
- Earlier integration, installer, source-recovery and publication-ledger defects documented
  in the [25 October audit](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.1.0/docs/FULL-AUDIT-20261025.md).

### Dependencies

Changes from the earlier `recovery-sources-20261025` snapshot:

| Dependency | Recovery snapshot | 0.1.0 | Scope |
| --- | --- | --- | --- |
| Hono | 4.13.13 | 4.13.14 | HTTP dependency override |
| `@hono/node-server` | 1.19.17 | 2.1.5 | Node HTTP transport override |
| `@nexusmods/vortex-api` | 2.9.0 | 2.9.1 | Build-time Vortex API declarations |

MCP server 2.4.0, MCP Node transport 2.1.2 and Zod 4.6.7 were already present in
the recovery snapshot. The declaration update does not install or upgrade the
Vortex application. See the [dependency audit](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.1.0/docs/DEPENDENCY-AUDIT.md) for the
earlier upstream-to-recovery changes, attribution and compatibility checks.

### Verification

- Latest full audit: 509 local tests, isolated package/wire proof, upstream
  typecheck/lint/format/build and source-integrity checks passed. Registry audits
  on 29 October 2026 reported zero known advisories across 7 production/168 total
  entries. These are dated audit results, not a current registry audit.
- See the [29 October audit](https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/v0.1.0/docs/FULL-AUDIT-20261029.md) for exact scope and evidence.

### Current limits

- The permanent adapter refuses native mod installation/replacement. Reviewed
  one-shot installation remains a separate workflow.
- One local DEV record still makes full mod inventory reads return
  `OPERATIONAL_VALUE_NOT_CURATED`; combined inspection reports `partial`.
- Repeated helper hashing and synchronous process enumeration remain performance work.
- Publishing this source release does not install the new adapter into Vortex,
  reconnect clients, prove deployed bytes or establish gameplay acceptance.

[Changes since the recovery snapshot](https://github.com/Antrakt92/vortex-nexus-modding-mcp/compare/recovery-sources-20261025...v0.1.0).

## Recovery sources — 2026-10-25

The `recovery-sources-20261025` release hosts immutable upstream Git bundles
referenced by `source-lock.json`, with exact sizes, hashes and source revisions.
It predates the suite's SemVer releases and is retained for restoring those
pinned sources. It is not a newer runtime or an alternative installation package.

The three Git bundles contain committed upstream code. They exclude
credentials, Vortex databases, game files and mod downloads.

| Component | Upstream revision | License |
| --- | --- | --- |
| Vortex MCP | [`d10277b8858a`](https://github.com/alandtse/vortex-mcp/commit/d10277b8858ad6d411765aa93131219f4a24533e) | GPL-3.0-only |
| Nexus upload action | [`98532f7670c2`](https://github.com/Nexus-Mods/upload-action/commit/98532f7670c27cbecc78fae03fa3e278147827e2) | MIT |
| Nexus Mods CLI | [`494f061e9f27`](https://github.com/vadimtrifonov/nexusmods-cli/commit/494f061e9f277414c4df306826b4d92cd1e6b90c) | MIT |

Use the [bundle names, sizes and checksums](source-lock.json) with the
[source recovery procedure](docs/RESTORE.md#2-recover-the-pinned-upstream-repositories).

## Downloads and upgrades

Download the source ZIP and its checksum from the same GitHub release.
Use the named release asset when checking the published hash. GitHub's
automatic source archives have a different layout.

| Versions | Source archive | Checksum file |
| --- | --- | --- |
| 0.6.0–0.28.0 | `vortex-nexus-modding-mcp-<version>-source.zip` | Same filename with `.sha256` appended |
| 0.5.0 | `vortex-nexus-modding-mcp-0.5.0-source.zip` | `SHA256SUMS` |
| 0.1.0–0.4.0 | `Nexus-Modding-Tools-<version>-source.zip` | `SHA256SUMS` |

For 0.28.0, download the
[source ZIP](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/download/v0.28.0/vortex-nexus-modding-mcp-0.28.0-source.zip)
and its [SHA-256 file](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/download/v0.28.0/vortex-nexus-modding-mcp-0.28.0-source.zip.sha256).
Run this check in the folder containing both files. Stop if the checksum
differs.

```powershell
$zip = 'vortex-nexus-modding-mcp-0.28.0-source.zip'
$expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw).Trim() -split '\s+')[0]
$actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw 'Source archive checksum mismatch' }
```

Follow [Get started](docs/GETTING-STARTED.md) or the full
[restore guide](docs/RESTORE.md). Preserve the existing runtime workspace,
credentials and records of unresolved operations. A source release requires
a separate build and local installation. Verify the loaded adapter and
reconnect MCP clients before relying on new commands. Check deployed files
and gameplay separately.
