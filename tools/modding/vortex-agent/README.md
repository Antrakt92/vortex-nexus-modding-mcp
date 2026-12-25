# Guarded Vortex adapter

An authenticated local MCP adapter for selected Vortex operations. It reuses
the running Vortex process; ordinary reads, Nexus download-only acquisition,
enable changes and deployment need no temporary extension or restart.

This is an adapted GPL-3.0-only community project based on
[Alan Tse's vortex-mcp](https://github.com/alandtse/vortex-mcp). The vendor source
has broader capabilities than this adapter. Generic dispatch, game launch,
profile switching, automatic installation and unrestricted API access are not
part of this guarded surface.

## Use the running session

From the repository root:

```powershell
node tools/modding/vortex-agent/bridge.mjs --health
node tools/modding/vortex-agent/bridge.mjs --call read_native_preflight '{}'
node tools/modding/vortex-agent/session.mjs inspect
node tools/modding/vortex-agent/session.mjs plan reviewed-plan.json
```

The plan command is offline by default. Add `--apply` only for an authorized,
reviewed plan. It uses stable request IDs, serial download/own-ZIP/enable changes and one optional
final deployment, then checks acknowledgements and exact terminal receipts.
See [the no-restart workflow](../../../docs/NO-RESTART-WORKFLOW.md).

Adapter 1.1.0 includes [resident native preflight](../../../docs/NATIVE-PREFLIGHT.md):
the actual deployment-target table, application version and updater status from
fixed native getters. Reads preserve target aliases and reject context drift;
unavailable getters remain explicit partial results. No temporary helper or
restart is needed per read after the adapter upgrade. This does not approve
installation or shutdown.

For update or removal preparation, the current source adds the bounded read-only
[`read_mod_lifecycle` preflight](../../../docs/LIFECYCLE-PERFORMANCE.md): exact
installed IDs, usage across profiles, native incoming requirements and global
archive references. It requires the new resident bundle and grants no effects.

The client does not call window or restart APIs. Vortex itself can still show a
legitimate native dialog during a requested operation. Starting minimized is
not a guarantee against a brief window.

For tracked Nexus updates on 2.12.0 use the [batch and recovery guide](../../../docs/TRACKED-UPDATE-PLAN.md).
It covers original downloads, compiled patches, optional fingerprints for local
ZIP downloads, historical close checks and counts from verified registrations.
After settlement, [bind the switch to those exact installations](../../../docs/TRACKED-UPDATE-PLAN.md#match-completed-registrations-to-a-version-switch)
before changing flags.

For exact metadata drift, use
[`read_mod_record_fingerprints`](../../../docs/MOD-RECORD-FINGERPRINTS.md).
It compares record and rule fingerprints without exposing raw values or
changing records. Installation, compatibility and deployment remain separate.

[Native installation questions](../../../docs/NATIVE-DIALOGS.md) have typed
read/response tools for Cancel, Ignore dependencies and Update current profile.
They respond through Vortex callbacks without desktop input. Cancel preserves
any existing failed-operation interlock; the other responses use the ordinary
mutation guard. Unknown questions refuse.

The maintained source also provides a
[background collection wizard](../../../docs/BACKGROUND-COLLECTION-WIZARD.md):
curated readiness and guarded Install Now/Done transitions without OS input or
desktop takeover. Its newly observed-owner scope is narrower than normal manual
Vortex use. Source/model and built-wire checks pass; live wizard-action acceptance
is tracked separately in that guide.

## Paths and authentication

`NEXUS_WORKSPACE` defaults to the repository root. Runtime build files,
credentials and receipts live in its ignored `local-state` directory.
`NEXUS_CONTEXT_ROOT` defaults to `<workspace>/local-state/upstream-sources`.
Overrides must be absolute. Compiled packages retain their selected runtime
workspace; `NEXUS_RUNTIME_WORKSPACE` selects it independently of build artifacts.
Keep the installed package and bridge environment consistent. The installer
accepts an explicit `--package-root` but refuses a different runtime workspace
before replacing anything, preserving the existing credential and receipt paths.

`manage-install.py sync-provenance --expected-sha <installed-bundle-sha256>`
updates only installed provenance for that exact bundle. It also accepts
`--package-root <absolute-verified-package-directory>` when build artifacts live
outside the runtime workspace. Source pins, package licenses, runtime workspace
and receipt preservation are still checked; the flag does not bypass them or
replace the running bundle. Snapshot and compare reject this flag.

On a new Windows account, initialize the per-user bearer explicitly:

```powershell
node tools/modding/vortex-agent/credential.cjs --initialize
```

The token is DPAPI-encrypted and never printed. Existing credentials are not
overwritten. This does not initialize or extract a Nexus API key. See
[configuration](../../../docs/CONFIGURATION.md) and
[restoration](../../../docs/RESTORE.md) before changing a working setup.

## Curated operations

Reads include health, profiles, installed-mod/download projections, mod rules
and dependents, bounded file conflicts, native unresolved conflicts, collection
health observations, dialogs and external changes. They do not expose raw
Vortex state or account/config exports. Collection health returns observed
numbers/booleans; it does not infer installation completion or force recalculation.
`list_unsolved_conflicts` checks each recorded pair against the settled active
profile and refuses pairs with missing, non-installed or disabled endpoints.
Vortex retains a shared conflict snapshot, so a successful list does not prove
that Vortex ran a fresh conflict calculation for this profile. The read accepts
up to 20,000 conflict groups, 20,000 pair rows, 50,000 filename references,
4 MiB of raw UTF-8 filename data and 200,000 rule visits. Mirrored rows and
resolved pairs count toward these limits. An exceeded limit returns
`NATIVE_CONFLICT_READ_LIMIT`. The MCP
transport separately limits the serialized response.

The bridge also exposes `inspect_session` with optional `{ "diagnostics": true }`.
It composes existing curated reads with at most four in flight, checks context
before and after, and reports per-read errors and inventory caps. Diagnostics add
native unresolved conflicts and collection observations without a staging scan.
A partial snapshot is an MCP error with retained successful results, never a
healthy empty inventory. `status: "ok"` means the reads completed; inspect the
returned observations to assess conflicts or collection state. It is not an
atomic snapshot or disk proof. New clients preload their local tool modules
before connecting. Reconnect older clients before retiring their source tree.
The legacy inspection is still available. [Paged inspection and offline owner
review](../../../docs/NO-RESTART-WORKFLOW.md#inspect) describe the adapter
capability needed for larger catalogs.

`run_mod_plan` brings that reviewed workflow to MCP: offline validation by
default, explicit `apply:true` for pinned Nexus download-only steps, new own-local
Cyberpunk ZIP installations, batched enable/disable changes and at most one
requested final deploy. Installs run disabled before activation steps and use the
same readiness, collision and archive checks as `install_local_archive`. Initial receipt
checks overlap at most four at a time; mutations stay serial. Cancellation or
disconnection stops later steps after an invoked write's receipt is reconciled.
Apply persists the exact plan and a durable intent before each write; the full
`planId` also supports read-only `inspect_mod_plan` or `session.mjs plan-status`.
Existing journals cannot be replayed or resumed. Status reports historical
receipts, uncertainty and missing local history, without claiming current state
or deployment proof. All clients must retain the same configured runtime
workspace. General Nexus installation and replacement remain unsupported. See the
[plan guide](../../../docs/NO-RESTART-WORKFLOW.md#run-the-reviewed-plan-through-mcp).

For collection preparation, use the bridge-local `find_collection_downloads`
tool with the expected active `gameId` and up to 100 exact Nexus mod/file pairs.
One bounded inventory read returns compact matching download IDs and states,
duplicate candidates and unknown identity counts. It shares the session reader's
context/cap/error handling and makes no managed changes. See the
[collection-download guide](../../../docs/COLLECTION-DOWNLOADS.md) for the schema,
partial-result rules and the separate archive-verification gate.

For an already installed update candidate, use `assess_installed_candidates`
with the exact active profile, installed collection and old/candidate IDs. It
checks native identity and recorded installation specifications, incoming rules,
profile usage and review gates. It never authorizes a migration or checks disk
payloads. See the [candidate guide](../../../docs/INSTALLED-CANDIDATES.md).

For [switching installed Cyberpunk versions](../../../docs/NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions)
use `read_installed_switch_plan` on stock Vortex 2.12.0. Preserve the complete
version 1 plan with both `switchGuard` inputs. Review the independent disk
proof and preflight before applying. Each write checks the current state and
files. The second requires a verified disable receipt. Reversal checks both
forward receipts. Keep automatic deployment off and deploy separately.

For [2–8 tracked ZIP or RAR5 downloads](../../../docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads)
on stock Vortex 2.12.0, use `read_tracked_nexus_batch_plan`. Send the returned
version 2 plan unchanged to `preflight_mod_plan` and `run_mod_plan`. The client
uses the single-archive writers below. Version 2 installs new mods disabled
and always requires `deploy: null`. An interruption can leave a completed
prefix. Preserve the plan ID and inspect every original request before recovery.
For a stopped version 2 batch, use [`plan-remaining` or `inspect_mod_plan` with `reviewRemaining: true`](../../../docs/NO-RESTART-WORKFLOW.md#review-the-untouched-part-of-a-stopped-batch)
to check earlier owners and review a separate plan for untouched steps.

Supported writes are deliberately separate:

| Operation | Contract |
| --- | --- |
| `set_mods_enabled` | Installed records, exact IDs and effective flags; auto-deploy disabled |
| `deploy_mods` | Native deployment progress for this request, exact-profile completion event, and freshly cleared Vortex deployment state. No manual bypass or disk verification |
| `download_nexus` | Exact Nexus IDs, archive size/hash and context pins; download-only, with verified existing-download reuse |
| `install_local_archive` | New own-local Cyberpunk ZIP; reviewed host/extensions, exact pins, metadata/collision refusal, disabled installation and verified staged payload |
| `install_tracked_nexus_zip` | [New tracked Cyberpunk ZIP](../../../docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-zip) on stock 2.12.0. Requires `read_tracked_nexus_zip_plan`, exact pins and unused download. Leaves the new mod disabled. |
| `install_tracked_nexus_rar5` | [New tracked Cyberpunk RAR5](../../../docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-rar5) on stock 2.12.0. Requires `read_tracked_nexus_rar5_plan`, matching raw headers and stock decode. Leaves the new mod disabled. |
| `install_download` | Refused before installation; not advertised by the bridge |

Vortex 2.9.1 can swallow a deployment error, so the adapter also checks for a
fresh clean deployment state after the native event. The shared Vortex state
cannot attribute an identical concurrent write to this request. Coordinate
concurrent native work and verify deployment files independently.

Writes require an explicit request ID, active game/profile, canonical
game/staging/download paths and filesystem identity pins. The adapter checks
that the game/tools are stopped, persists attempt/interlock evidence and
rechecks eligibility immediately before effects. No cached absence of a game
process authorizes a later write.

Use [the stock local-install guide](../../../docs/STOCK-LOCAL-INSTALL.md) for
`read_local_install_readiness`, supported archive roots and recovery. It uses
official Vortex 2.9.1 without Core patches or per-task temporary extensions.
The [native-install design](LOCAL-PACKAGE-INSTALL-DESIGN.md) explains why a fresh
archive name and `allowAutoEnable:false` do not prove non-replacement. A queue
around the same native install event would not repair that boundary.

### Prepare one own-local helper offline

`own-helper-binder.mjs` prepares a held helper from one pinned, reviewed
Clean Inventory template family. It checks the ZIP's CRCs, sizes, hashes,
complete payload and pinned source/build evidence before producing anything.
It does not contact Vortex or install, enable or deploy a mod.

```powershell
node tools/modding/vortex-agent/own-helper-binder.mjs --reference ABSOLUTE_TEMPLATE_DIRECTORY --plan ABSOLUTE_PLAN_JSON --plan-sha256 RAW_PLAN_SHA256 --output ABSOLUTE_NEW_LOCAL_STATE_DIRECTORY
```

The default is a dry run. On Windows, `--apply` writes a new inactive directory
under this checkout's ignored `local-state`; existing outputs are refused.
The template itself is environment-specific: this is not a portable installer.
The output explicitly lists missing current-session bindings and still needs
source/build review, native admission and a separately reviewed materializer.
Old approvals, baselines, attempts and completions are never inherited.
See the [input and output contract](../../../docs/OWN-LOCAL-BINDER.md) and
[implementation checklist](../../../docs/LIFECYCLE-IMPLEMENTATION.md).

For a native read capture without packages, use the separate
[read-capture preparer](../../../docs/READ-CAPTURE-PREPARATION.md). It reconstructs
one pinned read-only family, omits historical optional diagnostics and leaves
current-session bindings empty. It does not install an extension or capture a
running host; code verification is separate from native execution approval.
The [external baseline CLI](../../../docs/READ-CAPTURE-BASELINE.md) checks protected
hardlink pairs and preference files before native capture. Its default plan avoids
a full payload hash pass; explicit capture writes only new local evidence.

For reviewed task-owned one-shots, the [installation settlement observer](install-settlement.md)
provides pinned record/flag checks and specific waiting diagnostics without
resetting its quiet window for unrelated metadata. It must be copied and pinned
in the next helper; existing frozen helpers and the live adapter are unchanged.

The internal [file-proof worker foundation](../../../docs/FILE-PROOF-WORKER.md)
checks bounded known-file lists with checkpoint-local hashes, stale-reply
rejection and parent-side metadata checks. Exact production components passed
read-only probes inside Vortex 2.9.1. Helper preparation can opt into shared
source proofs with `--source-proof-mode worker`; the default remains
`cached-sync`. Generated kits stay inactive pending their native admission checks.
The worker is not a general-purpose adapter operation, and these component probes
do not establish native installer acceptance or an installation speedup.

## Retire a single finished Nexus download

Run `read_download_retirement_readiness` for the active Cyberpunk profile, exact
Vortex download ID, and Nexus mod/file IDs. It checks finished status,
checkpoints, installed archive owners and profile entries across games, native
dependency references, and a globally unique download basename. It returns an
archive SHA-256, size and physical generation digest. If Vortex has no recorded
MD5, corroborate the archive SHA-256 independently before using it as a write pin.
Choose a `requestId` within the `maxRequestIdLength` returned by readiness. The
limit accounts for the full path of the archive in the private folder.

`retire_download` requires those exact identity and archive pins, a fresh active
context and filesystem IDs, the deployment manifest SHA-256, and a unique
`requestId`. It is limited to the admitted stock Vortex 2.11.0 and 2.12.0 Windows hosts.
Readiness reports host support. The native backend also requires the archive
to be on a fixed local NTFS volume and checks that when opening the file.
Stock `remove-download` can permanently remove the archive and has no
recycle-only mode. Instead, the adapter flushes the intent and opens the exact
file generation for a Windows handle-bound, no-replace move to a private folder
in the same directory. It waits for the stock download watcher to retire the
exact record, verifies the protected state, flushes a second intent and sends
only the held archive to the Recycle Bin. Success requires positive native Bin
proof, original path and record absence, and unchanged deployment and profiles.

If the watcher misses the event, the exact archive is retained in the private
folder. If a call is interrupted or anything is uncertain, use
`reconcile_operation` with the original ID. It reports observations for the
original record, source and held archive, and checks the retained stage and
recycle evidence against the original attempt. It can verify the retained
recycle proof even if the operation failed during its final state check. It
never completes, replays or undoes an operation. Retain all phase files and the
original interlock. Restoring from the Recycle Bin restores the file into the
retained folder. Importing the
archive again can create a different Vortex ID and need not recover the original
Nexus metadata. The operation has no automatic directory refresh or forced
record-removal fallback.

The optional watcher regression reads stock source from the local checkout set
in `VORTEX_DOWNLOAD_WATCHER_FIXTURE_SOURCE`. It runs that handler against a
Windows directory event and a synthetic store. Run
`node --test tools/modding/vortex-agent/download-retirement-readiness.test.cjs`.
The official-host fixture `--download-retirement-probe` exercises the adapter on
synthetic downloads and checks the physical Windows Bin entry independently.

## Receipts and uncertainty

Operations serialize through a filesystem lock. Attempts, failures and committed
completion receipts live under `<workspace>/local-state/vortex-agent-build/receipts`.
An unresolved effect blocks further mutations. Changing a request ID or creating
another client does not clear it.

`reconcile_operation` is read-only. It compares exact receipt identity/schema and
current bounded observations, but never clears an interlock or retries an effect.
Inspect an uncertain operation before any manual recovery; do not remove a lock
merely because a callback timed out. When release reports
`MUTATION_LOCK_CLEANUP_PENDING_RECONCILE`, inspect the original request receipt.
The operation may have completed before the lock release failed.

Ordering rebinds report the first failed protected-state check in the receipt
using the `COLLECTION_ORDER_REBIND_` prefix. `HOST_BUSY` and
`AUTO_DEPLOY_ENABLED` identify failed runtime preconditions. `SETTINGS_CHANGED`,
`PROFILES_CHANGED`, `DOWNLOADS_CHANGED`, `DEPLOYMENT_STATE_CHANGED`, and
`COLLECTIONS_CHANGED` identify the affected state checks. The ordinary change
of Cyberpunk's pending-deployment flag is allowed. A failure after dispatch
still requires reconciliation with the original request ID. The error alone
cannot establish whether either rule was applied.

Own-local installs also expose optional live/final `installDiagnostics` through
reconciliation and the final tool response: phase, waiting reason, a shared work
budget and measured checks. Missing diagnostics never change receipt authority.
See [progress and waiting limits](../../../docs/STOCK-LOCAL-INSTALL.md#progress-and-waiting-limits).

Success always reports `diskDeploymentVerified:false`. Independently compare the
deployment manifest, owners, preserved hashes, staged/game bytes and hardlinks.
Game behavior needs a separate user test. Source compatibility, MCP connectivity,
package installation and gameplay acceptance are different gates.

## Build and verification

[Restoration](../../../docs/RESTORE.md) contains the source-locked build sequence.
The vendored dependency snapshot has original/current file pins and a documented
local change set. Compile receipts bind the accepted inputs and workspace;
packaging refuses drift.

Local modeled tests:

```powershell
node --test tools/modding/vortex-agent/tests.mjs tools/modding/vortex-agent/review.test.mjs tools/modding/vortex-agent/rereview.test.mjs tools/modding/vortex-agent/audit-fixes.test.mjs tools/modding/vortex-agent/native-conflicts.test.mjs tools/modding/vortex-agent/process-guard.test.mjs tools/modding/vortex-agent/session.test.mjs tools/modding/vortex-agent/stdio.test.mjs tools/modding/vortex-agent/response-cleanup.test.mjs
node --test tools/modding/vortex-agent/inspection-client.test.mjs
node --test tools/modding/vortex-agent/own-local-install-plan.test.mjs tools/modding/vortex-agent/plan-journal.test.mjs tools/modding/vortex-agent/plan-status.test.mjs
node --test tools/modding/vortex-agent/catalog-snapshot.test.mjs tools/modding/vortex-agent/collection-downloads.test.mjs
node --test tools/modding/vortex-agent/tracked-zip-install.test.mjs tools/modding/vortex-agent/tracked-rar5.test.mjs
node --test tools/modding/vortex-agent/tracked-plan-contract.test.mjs tools/modding/vortex-agent/tracked-remainder.test.mjs
node --test tools/modding/vortex-agent/installed-switch.test.mjs tools/modding/vortex-agent/owner-guarded-rollback.test.mjs tools/modding/vortex-agent/native-fixture-snapshot.test.mjs
python -B tools/modding/vortex-agent/install.test.py
```

On a prepared isolated stock 2.12.0 fixture, add `--owner-switch-probe`
to the `native-fixture.mjs --run --isolated-only --mcp-local-archive
--with-existing-mod` invocation with the reviewed executable and support
extension pins. Run `native-fixture-verify.mjs` on the resulting directory.
The probe uses synthetic versions, a second profile and a separate control
mod. It verifies both journals, four flag receipts and the hardlinked files
after two explicit deployments. Run `--tracked-batch-probe` separately.
Use `--tracked-remainder-probe` in another isolated run to check cancellation
after the first ZIP and the separate remaining RAR5 plan.

### Verify a batch and version switches together

Use `--tracked-switch-probe` as the **only** probe flag to test a complete
handoff on an isolated stock 2.12.0 host. Keep the same executable and support
copy pins. Follow the [isolated setup](../../../docs/TRACKED-NEXUS-HELPER-REVIEW.md)
in a fresh shell, with `NEXUS_WORKSPACE` and `NEXUS_RUNTIME_WORKSPACE` both
set to the same prepared test workspace. Run from the repository root.
Keep the resulting directory. After the process tree exits cleanly, use
the exact `root` from the runner's output as `$fixtureRoot`.

```powershell
$v = 'tools/modding/vortex-agent'
node "$v/native-fixture.mjs" --run --isolated-only --mcp-local-archive --with-existing-mod --tracked-switch-probe --host-version 2.12.0 --vortex-exe-sha256 $exeSha --support-extension $fixtureSupport --support-index-sha256 $supportSha
node "$v/native-fixture-verify.mjs" $fixtureRoot
```

The combined probe installs two **new** synthetic projects from tracked
ZIP and RAR5 downloads through the authenticated adapter. It checks both
disabled owners, then adds two prior versions, a second profile and a
separate control mod in the fixture. The original two records and all 68
staged files must survive this setup unchanged. Two guarded plans switch both
pairs together and reverse them. Each plan requires its own explicit Deploy.
The verifier checks all three journals, the complete receipt directory,
intermediate manifests, hardlink identities and the absence of 66 additional
paths after rollback.

`trackedSwitchEvidence.phasesMs` reports the elapsed time between verified
fixture events, including checks and waits. The interval starts before
preparing the two downloads and ends at the physical rollback check. It
includes synthetic setup and excludes host startup, the earlier local-archive
probe, shutdown and post-exit verification. It cannot establish collection
update time. An installed version from the same project still blocks the
new-download writer. Use the [tracked update guide](../../../docs/TRACKED-UPDATE-PLAN.md)
for those updates. Never attach synthetic identities to real downloads.


The order-rebind tests optionally exercise the pinned Vortex 2.11.0 ordering
and dependency listeners in an isolated store fixture. Set
`VORTEX_ORDER_REBIND_FIXTURE_SOURCE` to the reviewed local upstream Git checkout,
then run `node --test tools/modding/vortex-agent/private-order-rebind.test.cjs`.
The fixture reads pinned Git blobs and does not start Vortex.

Wire/package tests additionally require the locally prepared compiled package.
The isolated native fixture uses a separate user-data directory and synthetic
files. It requires an explicitly supplied support extension/hash, never launches
a game, and checks original-file restoration and ordinary-session preservation.
It does not prove real Nexus acquisition, ordinary-profile deployment or gameplay.

The portable package passed the isolated Vortex 2.9 native fixture and a later
ordinary-session upgrade/read/no-op acceptance check. See
[the verification record](../../../docs/AUDIT-20261025.md) for the precise scope.
Earlier Vortex 2.7/2.8 source-target fields and the
[accepted source snapshot](../../../recovery/accepted-adapter/README.md) are
historical evidence, not today's installed-host version or acceptance claim.
Use the exact package SHA/provenance and fresh health, not version labels alone.

Current dependency pins, audit results and build limitations are recorded in
[the dependency audit](../../../docs/DEPENDENCY-AUDIT.md). Do not carry forward
an old audit count as a current security verdict.
The [29 October follow-up](../../../docs/AUDIT-20261029.md) records newer HTTP
dependency pins, stricter read validation, the update review and the remaining
inventory-read investigation and the subsequent authorized live upgrade and
preservation checks. An isolated build alone remains separate from host activation.
