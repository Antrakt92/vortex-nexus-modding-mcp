# Work with the running Vortex session

`session.mjs` uses the existing authenticated bridge in one Node process. It does
not start, restart, hide, close or focus Vortex. Vortex and its resident adapter
must already be running. The bridge's SID/token cache survives across calls in
this process; credentials are not written into plans or output.

Before preparing an installed-mod update or cleanup, see the bounded
[`read_mod_lifecycle` preflight](LIFECYCLE-PERFORMANCE.md). It checks usage across
profiles, native incoming requirements and archive references without scanning
staging files. Check the loaded adapter for each required capability.
Offline plan validation needs only the matching client.

## Coordinate several clients

Use Node.js 24 and the same local `NEXUS_WORKSPACE` for all updated bridges.
Each process can inspect Vortex and prepare plans independently. Treat reads
during writes as provisional. The clients serialize changes in arrival order
across the whole workspace, including the final receipt checks of an applied
`run_mod_plan`. A standalone command reserves only its own turn. Put related
steps in one plan. The reviewed cleanup helper also reserves one turn when
using the standard `createToolCaller()`.

Call `inspect_agent_queue` without arguments. `active` lists waiting and running
tickets. `recent` lists the last 20 inactive tickets by ticket number. The PID
identifies the local client process. Request IDs and the combined plan ID link
to operation receipts and the plan journal. Use distinct request prefixes per
task. `waitMs` and `runMs` measure the client lane, including any adapter wait.
`returned` only means the call returned normally. Verify actual effects with
`inspect_mod_plan` or `reconcile_operation` and the relevant disk checks.

- The queue admits up to 64 active jobs. Duplicate active request IDs and
  overlapping known owner, archive, download or Nexus identities require a
  fresh review. Other clients can wait without using the HTTP request budget.
  Cancel an unwanted wait before it starts. Never assume transport loss
  cancelled a native call.
- A dead waiting client loses its ticket. If a running client exits or a
  request returns an uncertain result, waiting work stops for revalidation.
  Inspect `ownerExited`, `interrupted`, `inspect` and `recheck` before proceeding.
  The local queue stores routing data in `local-state/vortex-agent-build/agent-queue-v1.sqlite`.
  It never restarts a dead process or reconstructs a write. The existing
  resumable archive batch and collection wizard can resubmit identical input
  subject to their own receipt checks. Keys may be reordered on new tickets.
  Array order, IDs and values must still match. Older tickets retain their
  original byte-for-byte request check. For a stopped version 2 plan, review
  [only its untouched suffix](#review-the-untouched-part-of-a-stopped-batch).
- Native dialog responses retain their own guarded control path. Do not mix
  older clients, raw HTTP writers or external helpers into an active plan.
  Host restarts still require the [exclusive restart procedure](AUTHORIZED-RESTART.md).
  The queue does not authorize restarts, bypass the adapter lock, or settle
  unresolved operations.

### Share one deployment

Supply `plan` and an optional `additionalPlans` array of one to nine other
authorized version 1 plans. Validate with `run_mod_plan` (omit `apply`), then
pass the identical inputs to `preflight_mod_plan`. Verify the same combined
`planId` and all request IDs. Only then call `run_mod_plan` with `apply: true`.

All plans need the same context and disjoint targets. Each must authorize
the same final deploy request ID, or all must omit deployment with `deploy: null`.
The group preserves each member's order, places installations before flag
changes, and uses one journal and at most one deployment. Review `members`
for each source plan's confirmed request IDs. This is sequential execution
with a verified prefix, not automatic rollback. Tracked batches, version
switches and recovery plans stay separate. Independent callers never have
their deployment consent combined implicitly.

## Inspect

`health.rendererAppVersion` reports a numeric version from renderer state when
available. Use `read_native_preflight` for independent host evidence.
`targetVortexVersion` is a historical compatibility pin. `installSupported`
refers to the disabled generic installation route. Check
`read_local_install_readiness` separately for your local ZIP.

From the repository root:

```powershell
node tools/modding/vortex-agent/session.mjs inspect
```

This reads health, mods, downloads, dialogs and external changes. At most four
reads overlap. Health is checked again afterward to detect context changes.
A failed read, changed context or size limit produces `partial` and exit code 1.
Older adapters still report partial at 500 entries. A matching adapter advertises
`health.inventoryPageVersion === 1`. Its `read_inventory_page` defaults to 500
rows for either `list_mods` or `list_downloads`. Only send `pageSize: 2000`
when health also advertises `inventoryMaxPageSize: 2000`. Otherwise omit
the parameter. Start at offset zero and advance by the number of returned
rows, keeping the original generationSHA256 until the reported total is
reached. A large page may return `pageSize: 500` to fit the encoded reply.
Continue at the next offset without the parameter. Never restart on drift
or treat an error as a smaller page. The bridge checks the total, ordered projection
digest and unique IDs. It discards the affected inventory on drift. Each list
is limited to 10,000 rows and the combined MCP reply has an 8 MiB budget.
A redirect is its own download state. Inspect the result before taking action.
The checks apply to one list at a time and cannot prove disk or gameplay state.

The collection download join, update preflight and installed-marker reader
also use paging when available. Preflight refuses a saturated legacy list.
An existing client needs reconnection to load new code. New bridge processes
bind the inspection, plan and wizard modules before answering their first call.

For native unresolved-conflict and collection observations in the same snapshot:

```powershell
node tools/modding/vortex-agent/session.mjs inspect --diagnostics
```

Agents can make the same combined read through the bridge's `inspect_session`
MCP tool, with `{ "diagnostics": true }` to include those observations. The
default is the basic inspection above. It overlaps at most four existing reads
and performs no mutations, conflict recalculation or staging-file scan. Missing
diagnostic tools and failed reads remain per-read errors; they
are never converted into zero conflicts. A successful read can still return
unavailable (`null`) observations; `ok` describes acquisition, not collection
health. The MCP result retains successful reads and sets `isError` for `partial`.
Diagnostic responses must contain the native flags, nullable nonnegative counts
and collection counters with their expected types. Missing or malformed fields
produce `INVALID_COLLECTION_HEALTH_RESPONSE`. When a tool returns both JSON text
and structured content, they must describe the same value; contradictory copies
are refused before a snapshot or a write acknowledgement is trusted.

The equivalent command is available before reloading an existing MCP client.
The inline JSON examples on this page use PowerShell 7.3 or newer with
standard native argument passing. Windows PowerShell 5.1 can use
[an argument file](COLLECTION-DOWNLOADS.md#request).

```powershell
node tools/modding/vortex-agent/bridge.mjs --call inspect_session '{"diagnostics":true}'
```

This operation is composed in the bridge, rather than added to the loaded host
extension. Existing MCP processes need reloading to discover it; Vortex stays
running. CLI partial results exit with code 1. Both paths verify context again
after the reads, but changes that leave and return to the same context between
checks cannot be excluded by this bounded, non-atomic inspection.

## Review cleanup on Cyberpunk 2077

Check the running tool list. The local candidate adds three tools for stock
Vortex 2.12.0. Loading a new adapter is separate from running a cleanup.

1. Call `read_cleanup_inventory` with `gameId` and the active `profileId`.
   Inspect profile use, incoming requirements, versions and shared archives.
   The inventory is metadata only. Sizes describe downloads. Do not sum
   installed rows as disk usage. MD5 groups are hints. Installed owners,
   local DEV files and uncertain identities stay on hold.
2. Select only independently reviewed unused Nexus downloads. Exclude inputs
   referenced by code, documentation, builds, collections, active work or a
   rollback plan. The adapter cannot establish external use. Keep any uncertain
   item. A disabled owner or matching hash alone never grants removal.
3. For each file obtain `read_download_retirement_readiness` and retain its
   exact `file` as `archivePath`, `size`, `sha256`, `archiveGenerationSHA256`,
   `downloadId`, `nexusModId` and `nexusFileId`. Assign one unique `requestId`
   within the returned length limit. Send these 1–32 rows as `targets` to
   `read_cleanup_batch`. Supply `context` with gameId, profileId, gamePath,
   stagingPath, downloadPath, filesystemIds and the verified manifestSHA256.
4. Save the exact request and returned `reviewSHA256` before applying. Only for
   an authorized list with external references and rollback inputs excluded,
   call `apply_cleanup_batch` with the same fields, digest and
   `externalInputsAndRollbackExcluded: true`. Each child uses the guarded
   `retire_download` watcher and Windows Recycle Bin operation. Inspect
   `status` and every row. A held report may follow a completed transfer.
5. On interruption use `reconcile_operation` for the original request IDs.
   Only a verified contiguous prefix is skipped on identical resubmission.
   A failed or uncertain attempt, reappearing file, unexpected order or
   interlock stops the batch. Preserve original receipts and held paths.
   Never substitute fresh IDs to retry an effect. Each Bin item refers to
   the retained path in its receipt. There is no automatic reimport or undo.

General installed removal and combined owner/archive removal remain blocked.
For explicitly approved local builds, see the narrower
[DEV retirement workflow](#retire-an-obsolete-local-dev-installation).
The [native handler](NATIVE-LIFECYCLE-GATES.md#removal-and-archive-retirement)
deletes staged content permanently and can acknowledge before final settlement.
Restoring only the database record cannot recover staged preferences and local
changes. A future route needs reversible native custody and tested recovery of
the original payload, flags, rules and owner identity.

## Review a write plan offline

Save a JSON plan with context copied from a fresh health result. Use the actual
paths, filesystem IDs and installed Vortex mod IDs. The values below are examples:

```json
{
  "version": 1,
  "context": {
    "gameId": "cyberpunk2077",
    "profileId": "YOUR_PROFILE_ID",
    "gamePath": "F:/SteamLibrary/steamapps/common/Cyberpunk 2077",
    "stagingPath": "F:/Vortex Mods/cyberpunk2077",
    "downloadPath": "D:/Modding/Vortex/downloads/cyberpunk2077",
    "filesystemIds": {
      "gamePath": "1:2",
      "stagingPath": "1:3",
      "downloadPath": "2:4"
    }
  },
  "steps": [
    {
      "operation": "set_mods_enabled",
      "requestId": "reviewed_enable_20261025_001",
      "modIds": ["EXACT_INSTALLED_MOD_ID"],
      "enabled": true
    }
  ],
  "deploy": {"requestId": "reviewed_deploy_20261025_001"}
}
```

```powershell
node tools/modding/vortex-agent/session.mjs plan reviewed-plan.json
```

The default only validates the plan locally. It makes **zero Vortex calls**.
This proves the plan's shape, not the current profile, installed mods or files.
No request ID is generated automatically. Choose stable IDs for this particular
reviewed plan and retain the file. A request ID must be 8–80 letters, digits,
underscores or hyphens and must be unique within the plan.

## Apply the reviewed plan

```powershell
node tools/modding/vortex-agent/session.mjs plan reviewed-plan.json --apply
```

The client checks all request IDs for previous or uncertain receipts before any
write, with at most four independent receipt reads in flight. Every check must
finish successfully before the first effect. It then processes the plan serially.
Before each write, it checks that
the ID is still unused and reads fresh health to compare the game, profile,
paths and filesystem IDs against the plan. The adapter independently enforces
installed-mod eligibility, a stopped game and its ordinary context/effect guards.

Version 1 accepts `set_mods_enabled`, pinned `download_nexus` and new own-local
Cyberpunk `install_local_archive` steps. Set `deploy` to `null` to skip deployment.
An explicit deployment runs once after all steps. Version 2 handles only
[2–8 new tracked Cyberpunk mods](TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads).
Use the exact plan returned by `read_tracked_nexus_batch_plan`. Each step
installs disabled. Keep activation separate. Neither version supports
replacement, generic dispatch, game launch or restart.

An own-local install step has this shape:

```json
{
  "operation": "install_local_archive",
  "requestId": "own_build_install_001",
  "archivePath": "D:/Modding/Nexus/local-state/own-build/OwnBuild.zip",
  "size": 219,
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

Replace the example size/hash with the reviewed archive values. The same
[stock installation limits](STOCK-LOCAL-INSTALL.md) apply: a new ordinary own ZIP,
exact context/size/SHA-256 pins and installation disabled. All install steps must
precede activation steps. Installed basenames and request IDs must be unique
ignoring case. The request-ID rule applies to every new plan.
The client checks `read_local_install_readiness` before any plan effect.
Use the expected ZIP basename without `.zip` as the explicit activation mod ID;
the installer acknowledgement and original durable receipt must confirm that ID
before the plan can reach activation. Diagnostic observations are separate from
the receipt authority fields. There is no inferred migration or automatic retry.

Each successful step needs both a matching acknowledgement and a verified
terminal adapter receipt. The acknowledgement's fields must also match the
completion receipt, including the exact download ID. A rejected call, lost response, malformed result,
context change, existing request or uncertain receipt stops the queue. Already
completed steps remain recorded. They are never automatically rolled back or replayed.
Bridges sharing the queue coordinate their writes. Vortex and external clients
can still change state between observations.

For version 1 the client also checks current flags, installed owners, finished
downloads and pending deployment when those steps are acknowledged. It verifies
the latest requested state of each affected owner immediately before Deploy.
For local installations it rechecks the original download ID and the finished
archive record before changing that owner's flags, before Deploy and at the
end of a multi-step plan. An enabled flag alone cannot identify the ZIP.
At the end it checks again if an earlier step still controls any owner, even
when `deploy` is null. A final mismatch stops the plan with the verified steps
still listed. Review the current state before deciding what to do next. Neither
the last profile read nor a completed Deploy verifies the files on disk.

The client reserves a durable local journal just before recording the first
intent. A refusal during the initial read-only checks can therefore return a
`planId` without creating a journal. For batch and switch plans,
`PLAN_ADAPTER_INVENTORY_UNAVAILABLE` means the bridge could not establish the
adapter's capabilities. Verify the connection and repeat preflight first.
The journal is keyed by the full SHA-256 `planId`. It preserves the exact
validated plan and fsyncs a separate
intent before each command. A storage failure prevents that command; a later
storage failure stops subsequent commands. An existing journal cannot be
overwritten, resumed or replayed, including after cancellation or restart.
Offline validation returns the same ID without creating files.
This covers client/process interruption; file fsync and exclusive publication
do not promise that directory entries survive a hardware or power failure.

If a stopped result names a request, reconcile that exact operation. A final
observation failure may have no single failing request. Inspect `planId` and
`completed[].requestId`, then verify the current owners and flags. Never replay
confirmed steps or change the IDs to get past a refusal. The client may read
reconciliation once after a failed write. It never retries a write, clears an
interlock or resumes an old plan automatically.

`completed` means the adapter verified its receipts. It always reports
`diskDeploymentVerified:false`. Independently compare the deployment manifest,
owners, staged/game hashes and hardlinks before claiming a deployed result;
gameplay acceptance is a separate user test.

### Inspect a plan after a disconnect

```powershell
node tools/modding/vortex-agent/session.mjs plan-status FULL_PLAN_ID
node tools/modding/vortex-agent/bridge.mjs --call inspect_mod_plan '{"planId":"FULL_PLAN_ID"}'
```

Replace `FULL_PLAN_ID` with the 64-character lowercase SHA returned by offline
validation or apply. With `{ "planId": "..." }` the client reads the frozen
journal and checks the exact recorded intent IDs, up to four at a time.
Inspecting a remaining-work plan also checks its earlier journals and receipts.
A stop includes `journalStopCode` even when all individual operations have
receipts. Inspect the reason and verify current state separately.

Each planned step reports `adapter_completed`, `uncertain` or
`intent_not_recorded`. The last state means the inspected journal contained no
intent, with `remoteChecked:false`; it is not proof the ID is unused. Completion
requires exact verified receipts for every original step, including deployment.
An intent without a usable completion remains uncertain, even if the client
may have crashed before sending. A current global interlock conservatively
prevents status verification too. Corrupt, partial or pending journal files
produce a partial result and are preserved for investigation.

The journal is checked again after receipt reads. An advancing or damaged
journal makes the result partial; `snapshotAtomic:false` remains explicit.
Journal state records history, not a heartbeat: `executionLiveness:"unknown"`
does not establish that an executor stopped. Historical completion reports
`currentStateVerified:false`, `diskDeploymentVerified:false`, `retryAllowed:false`
and `resumeSupported:false`.

All clients must keep the same configured runtime workspace and therefore the
same `<workspace>/local-state/vortex-agent-build/plan-journals` directory.
This is a sibling of the adapter's flat `receipts` directory; it must not be
nested inside that server-owned receipt inventory.
Do not select a source/build checkout as a fresh runtime ledger. `not_observed`
means no journal was found in this configured location, not that another client
or workspace performed no effects. Adapter receipts and unresolved-operation
interlocks remain authoritative; never delete journals or change workspaces to
get past a refusal. Plans created by older clients have no retroactive journal.

### Review the untouched part of a stopped batch

On the same client workspace, check `plan-status` first. For a stopped version
2 batch with at least one confirmed installation and one untouched step, use
one of these read-only commands.

```powershell
node tools/modding/vortex-agent/session.mjs plan-remaining FULL_PLAN_ID
node tools/modding/vortex-agent/bridge.mjs --call inspect_mod_plan '{"planId":"FULL_PLAN_ID","reviewRemaining":true}'
```

1. Require `status: "review_required"`. Check `completedCount`, `remainingCount`
   and every source in `plan.steps` against the original request. Extract only
   the `plan` object. Keep `remainingOf`, the context and original request IDs intact.
2. Validate it offline with `run_mod_plan` and match `remainingPlanId`. Call
   `preflight_mod_plan`. A stale archive, changed generation, used request ID,
   unresolved intent, changed profile or modified installed file stops recovery.
   A single remaining archive requires an adapter that reports all three
   [source and state pins](TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads).
3. After approval, pass the exact plan to `run_mod_plan` with `apply: true` once.
   Installations stay disabled. Verify the complete set of owners and staged
   bytes before a separate enable or deploy decision.

For a single remaining archive the client saves the expected installed and
archive-only document counts in its intent before dispatch. If the receipt
disagrees, even a later status read reports `TRACKED_REMAINDER_COUNTS_CHANGED`
and the step stays uncertain.

The original journal stays stopped. The new plan has its own ID and a
`remaining-PARENT_ID.json` reservation beside the journal directories. Preserve
this file. A competing client or changed receipt cannot reserve another child.
If the parent process exited after recording the stop, the client can admit
the exact reviewed child while retaining the interrupted ticket. It compares
the ancestor plans, request IDs, receipts and current observations, then checks
again after waiting for its turn. An unrelated interrupted ticket still blocks
overlapping work. If the queue reports `QUEUE_RECHECK_REQUIRED`, inspect it
and revalidate before proceeding.
On `PLAN_JOURNAL_EXISTS_HOLD` inspect the previously reserved `remainingPlanId`.
If that child was also stopped, request review against the child ID.
A missing child journal after reservation, an unclosed journal or an intent
without a verified completion requires investigation. Never clear a reservation
or generate replacement IDs to continue.

## Download and activation phases

A download step requires exact reviewed size/SHA-256 pins and an explicit
`reuseOnly` boolean, in addition to the plan's existing context and request IDs:

```json
{
  "operation": "download_nexus",
  "requestId": "reviewed_download_20261029_001",
  "nexusModId": 123,
  "nexusFileId": 456,
  "size": 123456,
  "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
  "reuseOnly": true
}
```

The IDs, size and hash above are placeholders, not a usable archive pin. Obtain
the exact evidence through the established research/lifecycle workflow. A true
`reuseOnly` forbids new acquisition; false permits the guarded download-only
route if no verified tracked archive is reusable. It never permits auto-install.
Completed download steps report their exact download ID, reuse decision, size,
SHA-256 verification and `archiveCRCVerified:false`. CRC and preservation checks
remain separate. A lost acknowledgement stops the plan even if reconciliation
observes a terminal receipt; it does not authorize replay.

For a newly acquired package, end the acquisition plan with `deploy:null`, hand
its exact tracked download ID to the separately reviewed native installer, and
verify installation before preparing the activation plan. Download completion
records acquisition only. For eligible existing downloads on stock Vortex
2.12.0, use the [single ZIP](TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-zip),
[single RAR5](TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-rar5) or
[version 2 batch](TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads)
route. Plans cannot refer to the future result of a download step.

For an already installed update candidate, batch the explicitly reviewed old
IDs into one disable step and the new IDs into one enable step, then request one
final deploy. Each flag step accepts 1–100 exact installed IDs. Preserve the
requested ordering where intermediate state matters; the client never merges,
reorders or rewrites an existing plan or its request IDs automatically.
In the modeled ten-disable/ten-enable example, two flag batches plus deployment
use 3 guarded mutation calls and 15 total guarded calls, versus 21 mutation calls and 105
calls for individual steps. This is a call-count comparison, not a live latency
benchmark. Fresh native process/context guards remain in place for every write.

## Run the reviewed plan through MCP

The bridge exposes `run_mod_plan` with `{ "plan": PLAN }`. Its default is offline
validation and makes no upstream calls. Applying the exact authorized reviewed
plan requires `{ "plan": PLAN, "apply": true }`. Invalid and stopped plans set
MCP `isError`; successful validation and completion retain structured results.
The tool is advertised as mutating and non-idempotent, even though its default
is validation. Discovery does not grant permission for effects.

Call `preflight_mod_plan` with `{ "plan": PLAN }` to check a reviewed plan
against the running Vortex session before applying it. It checks for an existing
local journal, verifies the pinned game, profile, and filesystem identities before
and after the live reads, and checks for unused request IDs and adapter interlocks.
Plans with own-local installs also check whether the host admits that operation.
A `blocked` result includes a code and, for failed receipt checks, the operation
and request ID. The preflight creates no plan journal and makes no native changes.
A `ready` result is a point-in-time observation. It reserves nothing.
Version 1 leaves archive contents and individual eligibility to each writer.
Version 2 repeats the full archive and conflict review and compares it to the
saved plan before any install. Neither preflight verifies deployed files.
The executor repeats its checks at apply time. After recording the final
verified receipt it reads `health` once more, regardless of batch size.
A change of active profile, game or root identity stops the plan with
`PLAN_CONTEXT_DRIFT`. Earlier verified steps remain in the journal. Keep
the original IDs, inspect the receipts and verify the actual deployment
before deciding how to recover. A stopped journal can contain a complete
set of historical receipts. Profile drift does not qualify as cancellation.

`run_mod_plan` uses the same executor and receipt checks as `session.mjs plan`.
Existing MCP sessions must reload their bridge to discover new tools. For
version 2, both the loaded adapter and the client must understand tracked
batches. Check the tool inventory before starting. The bridge CLI also makes
a preliminary health check when invoking this tool.
For long acquisition queues, the session CLI avoids a caller's MCP tool timeout.

MCP `notifications/cancelled` stops the addressed plan before its next write
and aborts any in-flight preflight read. It also cancels `tools/list` and the
bridge's allowlisted observations, such as `inspect_session`,
`read_mod_lifecycle`, `read_tracked_nexus_original` and
`wait_for_collection_activity`. Those reads stop issuing requests and send
no result after cancellation. Original archive hashing checks for disconnects
between blocks. An interrupted bridge payload review stops copying at a block
boundary or asks its private decoder to stop. It waits for the child to close
before cleanup and can remain busy until then. A normal end of bridge
input still drains queued read responses.
For direct `install_tracked_nexus_zip` and `install_tracked_nexus_rar5`
requests the bridge checks cancellation during discovery and again after
credential lookup. `TRACKED_INSTALL_CANCELLED_BEFORE_DISPATCH` means this
request stopped before the bridge sent the install. Once sent, the bridge
waits for the original result. Reconcile a lost reply using that request ID.

Closing the bridge input/output also cancels pending plans. If a write was
already invoked, it is allowed to settle and its receipt is checked before the
executor stops; cancellation neither rolls it back nor abandons its identity.
Completed steps remain listed. Cancelled or stopped plans never automatically
resume, clear interlocks or generate replacement request IDs. An unrelated
cancellation cannot stop another request. A client timeout that sends no
cancellation and leaves the connection open is not proof of cancellation;
reconcile the original request IDs before any recovery.

Ctrl+C in `session.mjs plan FILE --apply` requests the same stop before the next
write. The CLI waits for any already invoked write to settle and records the
stopped plan under its original ID.

The bridge limits pending requests to 100 by default. Cancellation/control
notifications remain readable at capacity while handlers are active. An extra
ordinary request beyond that capacity closes the channel with
`MCP request capacity exceeded`, cancels later plan steps and waits for invoked
settlement; it does not dispatch the excess request or create an unbounded queue.
When only stdout is blocked, normal output backpressure remains in effect.

Coordinate shared-source maintenance with any other chat's native helper before
editing files it pins. A `SOURCE_CHANGED` stop requires reconciliation and review
of the new pins; do not replay an import or suppress the guard.

## Boundaries

The client cannot prevent Vortex itself from presenting a legitimate native
dialog during a requested operation. It does not manipulate application windows.
With a compatible resident adapter the supported installation routes work
without a temporary extension or restart. Interactive installers and upgrades
of existing Nexus owners require a separate workflow.

Tests use modeled adapter responses and make no live Vortex writes:

```powershell
node --test tools/modding/vortex-agent/session.test.mjs
```

## Switch installed Cyberpunk versions

Use `read_installed_switch_plan` on stock Vortex 2.12.0 when the old and
new versions are already installed. No restart is required with a compatible
resident adapter. Check the loaded tool list for the reader and the
`switchGuard` input on `set_mods_enabled`. Stop on
`OWNER_SWITCH_ADAPTER_UPDATE_REQUIRED`. Never remove the guard to make a plan
work with an older client or adapter. The bridge checks both the inputs
and the acknowledgement fields before starting a switch. Sending a guarded
flag change directly returns `OWNER_SWITCH_PLAN_REQUIRED`. Submit the full
reviewed plan through `run_mod_plan` so the original journal and receipts
can be checked throughout the switch.

Keep the game closed, automatic deployment off and other writers idle.
Start from a settled hardlink deployment. Review 1–10 pairs of exact
installed IDs. Each pair must have a common Nexus project, distinct
downloads, one active prior version and one inactive replacement. The
checks include dormant variants, references across games, other profiles
and every enabled provider. Active requirements on a selected owner,
custom installation types, ambiguous ordering, competing files and unsafe
links can all block the switch. The offline conflict review checks ordering
in both the current and proposed selections. For example, an enabled mod
with an `after` rule pointing to the inactive replacement can block the
return path. A mismatched native ID on another enabled provider also blocks
review. Resolve the cause before continuing.

On completion, the client uses `read_mod_lifecycle` with the last acknowledged
state digest to verify both owners in every pair. This includes a single
`restore` or `recover` step, even if the other owner has no new receipt.
`LIFECYCLE_STATE_CHANGED` means that the protected state changed since the
last acknowledgement. Inspect the original plan and the current owners before
proceeding. The check never issues a second switch.

Deploy checks the enabled flags again after saving its intent. A conflicting
deployment from a second profile of the same game during this operation
leaves the result unverified, even if the original profile is active again.
Reconcile the existing request before taking any further action.

For versions staged by a completed tracked update, use the
[registration check](TRACKED-UPDATE-PLAN.md#match-completed-registrations-to-a-version-switch)
to derive the pairs in step 1 and verify the exact staged bytes in step 2.
An independent switch preview alone can select a different inactive version
of the same project.

1. From `health` take only `gameId`, `profileId`, `gamePath`, `stagingPath`,
   `downloadPath` and `filesystemIds` as `context`. Choose a new request
   prefix of 8–60 lowercase letters, digits, hyphens or underscores.
   Reserve the `-undo` suffix for reversal. For example, with an authenticated
   reader and the two exact local IDs, request a preview.

   ```js
   const pairs = [{priorId: oldModId, nextId: newModId}]
   const requestPrefix = 'review-01'
   const review = await read('read_installed_switch_plan',
     {context, pairs, requestPrefix})
   ```

2. Require `review_required` and `nativeEffects: false`. Build `before`
   from the same context, `read_collection_release_state`, its lowercase
   SHA-256 over UTF-8 `JSON.stringify(state)`, the `switch-scope` lifecycle
   read and the independently verified deployment manifest digest. Include
   `before.switchFilesSHA256 = review.switchFilesSHA256`. This binds file
   identities, link counts and generations. Check actual bytes separately.
   Run the [offline checks](#review-owner-changes-offline) for `update`,
   `switch-selection` and `pre-switch`. Compare the entire plan and all
   four digests with the adapter preview. Keep the disk proof and plan ID.
   Older snapshots without the file digest can reconstruct historical plans.
   Do not use them to downgrade a guarded switch.
3. Pass `{plan: review.plan}` to `preflight_mod_plan` and check `ready`
   with the same plan ID. With authorization, send that exact plan once to
   `run_mod_plan` with `apply: true`. The plan disables all prior IDs and
   enables all replacements in two separate writes. The adapter checks the
   first receipt, resulting state and original file generations again before
   the second write. The [stock profile reducer](https://github.com/Nexus-Mods/Vortex/blob/a1de492abd5e1a6a93c3ff53fe042023e1537167/src/renderer/src/extensions/profile_management/reducers/profiles.ts#L51-L71)
   stamps each changed flag. Both receipts bind the preceding and resulting
   state digests. The two writes are **not atomic**.
4. Verify plan history, receipts, flags, other profiles, conflicts and the
   unchanged on-disk deployment. The flag plan has `deploy: null`. When
   authorized, deploy separately as `<prefix>-deploy`. Verify winners,
   contents, hardlinks, settings and conflicts again. Keep the original
   versions and the evidence for rollback.

For reversal after both writes, swap each pair in place and use
`<prefix>-undo`. Require both forward receipts. Use `parked-check` before
Deploy or `deployed-check` afterwards. Only the exact parked switch may
carry a pending deployment into this reversal. After Deploy obtain a fresh
reverse preview with the new manifest and file generations. Verify the
reverse plan and any separate reverse Deploy with the checks below.

On interruption, inspect the original journal and reconcile the same IDs.
Never repeat an uncertain write. A verified cancellation after disable,
with **no enable intent**, can qualify for a separate one-step plan. Keep
the stopped plan's pairs and prefix. Use `recovery: 'restore'` for a prior
version still on disk, or `recovery: 'recover'` for an interrupted parked
undo. Require the corresponding `interrupted-check` or `undo-stopped`
proof and compare the exact proposal before preflight. Unknown outcomes,
changed files or missing receipts require reconciliation.

## Review owner changes offline

Run `node tools/modding/vortex-agent/owner-review.mjs MODE SHA256` with the exact
reviewed UTF-8 JSON bytes on standard input. Pass their lowercase digest. The
input is capped at 48 MiB. Keep evidence private. For example, from PowerShell
set `$inputFile` to your reviewed file and `$mode` to one of the modes below.

```powershell
$pin = (Get-FileHash -LiteralPath $inputFile).Hash.ToLowerInvariant()
python -B -c "import subprocess,sys,pathlib; sys.exit(subprocess.run(['node','tools/modding/vortex-agent/owner-review.mjs',sys.argv[1],sys.argv[2]],input=pathlib.Path(sys.argv[3]).read_bytes()).returncode)" $mode $pin $inputFile
```

- `batch-progress` diagnoses an interrupted tracked registration. In the
  authenticated reader, call `readTrackedOwnerProgress(read,{plan,before,after})`
  from `tracked-owner-markers.mjs` with the original launch plan and both
  persisted-readback observations (context, state, stateSHA256 and
  deploymentManifestSHA256). Pin the returned private `packet` as JSON for
  offline replay of this **diagnosis only**. It includes the three inputs
  and `inventoryPageSet`. A legacy client, incomplete pages, a changed
  generation or a different release state during capture blocks the read.
  The host generation covers names before redaction. A separate digest binds
  the returned operational fields without display names. Game resolution
  via Nexus can make `pageRows` larger than `explicitGameRows`.
  Each position reports `both`, `owner_only`, `marker_only`, `neither` or
  `conflict` for the expected disabled mod record and download marker.
  Even `both` is held (exit 2). The projection cannot verify archive bytes,
  staging directories, durable writes or operation receipts. Keep the
  interlock and original evidence. Never retry, close or settle based on it.
- `missing-download` takes `before` and `after` from the two release state
  captures, their matching `beforeDisk` and `afterDisk` ledger objects and
  the exact `downloadId`. Preserve the original JSON key order for hash checks.
  It reports a held diagnosis (exit 2) only for one missing finished record
  with unchanged remaining state, manifest hash, file rows and preferences.
  The count covers direct archive ID matches
  for this game only. The comparison cannot verify
  current disk contents or tell whether the archive was quarantined. Confirm
  any cause separately against an independent event for that exact file and
  time interval. No download or recovery is authorized by this result.
- `missing-download-defender` takes the same inputs plus the retained
  `archive` from `read_tracked_nexus_original` for that ID and one private
  `detection` projection from
  [MSFT_MpThreatDetection](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/defender/msft-mpthreatdetection).
  Include only `ActionSuccess` (true), `ThreatStatusID` (3), `ThreatStatusErrorCode`
  (0), `InitialDetectionTime` and `RemediationTime` (UTC ISO with milliseconds),
  and the complete `Resources` array. The sole resource must equal
  `file:_<absolute Windows path>` under the exact download directory. Do not
  trim a multi-resource detection or send account names, process names or logs.
  Both times must fall strictly between the before snapshot and the second
  disk input observation (`observedAtUTC`). Check provenance privately before pinning the input. Matching the
  path and time corroborates quarantine at that location. It cannot identify
  the bytes Defender moved or prove why Vortex removed a record. The result
  stays held (exit 2), with no retry. Without these receipts use the base
  comparison. Neither mode reads system logs or changes Defender.
- `switch-scope` takes `state` from `read_collection_release_state`, its
  `stateSHA256` and the proposed `pairs`. Pass the returned private
  `arguments` to `read_mod_lifecycle`. It selects the explicit IDs first and
  adds every other local owner of their archives in release inventory order.
  Keep the resulting lifecycle alongside the original state. Repeat reads
  with the same ID order and a fresh digest after each change. The limit
  of 20 includes all variants. Never truncate this list.
- `update` takes `before`, `pairs` (one to ten objects with priorId and nextId)
  and `requestPrefix` (8 to 60 lowercase letters, digits, hyphens or underscores).
  Each pair must already be installed with distinct archives and staging paths,
  share a Nexus project and have no custom rules, overrides or active dependents.
  If another variant shares either archive, include it in the lifecycle
  using `switch-scope`. All native references must agree with the local
  inventory. Each additional variant must be installed, disabled in the
  active profile, separately staged and match its selected owner's Nexus
  IDs, archive MD5 and type. The same rule, override and dependency checks
  apply to every additional variant. Other profiles can still use them.
  Only selected pairs appear in the flag plan. The comparison checks the
  other variants' projected metadata and flags. The separate disk review
  below also protects their staged files. Neither permits removal or
  replacement of a shared archive.
  Keep automatic deployment off. The output is a v1 plan for review with two
  separate flag operations and no deployment. Verify the archive and files,
  inspect conflicts, pin a fresh baseline and check receipts independently.
  No flags are switched by this command.
- `switch-selection` takes the same input as `update`. It returns a private
  ordered list in `selection.directories` and a digest of the complete
  selection, including the plan, context, state, lifecycle and manifest pins.
  Check the list against the independently reviewed installation directories.
  A second record that would normalize to any selected directory during
  stock refresh blocks the entire batch, including for unrelated enabled mods.
  This offline mode never samples paths or executes a plan.
- A trusted local controller can import `captureSwitchReview` from
  `owner-conflict-review.mjs` to capture all reviewed staging trees once
  and prepare both the conflict and rollback inputs.

  ```js
  const {packet, review, priorProof} = captureSwitchReview(
    {before, pairs, requestPrefix, disk, sourceText, manifestText},
    {context, directories, selectionSHA256, diskSHA256, runtime}
  )
  ```

  Supply the independently confirmed context, directory allowlist in selection
  order, approved selection digest, trusted ledger digest and pinned runtime.
  Use the lowercase SHA-256 of UTF-8 `JSON.stringify(disk)` in original key
  order from the independently retained ledger. The ledger also binds the
  exact source text. Never populate controller inputs from an untrusted
  request. Selection and ledger checks precede sampling. Python is checked
  before invocation only when needed. Preserve the private `packet`
  for offline `pre-switch` review. Keep `priorProof` with its original
  timestamps for the deployed comparison. A held review stops the switch
  even if a proof was returned. This read does not refresh the earlier disk
  ledger or authorize any flag change.
- `pre-switch` takes the same fields as `update` plus `proof`. Use it
  before the first flag change. Supply the disk ledger and exact source and
  manifest texts described below. For `proof.trees`, use the read-only
  `captureSwitchTrees(context, directories, disk.manifestSHA256, runtime, dormant)`.
  Start with each prior/next pair in order. Append the other variants of
  those archives in release inventory order, then every remaining enabled
  mod in that order, including providers with no winning files. Pass the
  middle group of reviewed directory names as `dormant`. These trees
  participate in alias checks and rollback only. They contribute no
  projected paths or game probes. Limits are 500 active owners, 20 in the
  first two groups combined and 510 total in one shared capture window.
  The usual entry and byte limits apply.
  Supply `runtime` from the reviewed local controller as
  `{python, pythonSHA256}` with the absolute Windows Python 3.12+ executable
  and independently pinned lowercase digest. Never take it from the packet.
  For staged relative names without an exact two-link winner, one isolated
  Python process reads game path metadata. It rechecks each exact component,
  stops at the first missing or blocked component, and never opens file
  contents at these destinations. With no such names it skips the process.
  Missing evidence for new names holds the review. Occupied path indices
  refer to the sorted unique names from `unlistedDestinations(trees.owners, dormant)`.
  Preserve the entire packet. To reuse its protected trees for `priorProof`,
  copy the proof with only the first `before.lifecycle.mods.length` tree entries and
  omit `trees.destinationProbe` from that copy.
  Compare SHA-256 of compact JSON in original key order to
  `rollbackProofSHA256`. Keep the original timestamps.

  Counts compare candidate file rows with the prior versions by normalized
  relative path. Removed counts are prior paths missing from the projected
  set. Overlaps identify zero-based tree indices and hash the normalized path
  as a JSON string. Treat competing files, even identical ones, ambiguous
  ordering, custom types, overrides, and protected path collisions as holds.
  The destination check is a point observation for the captured relative
  paths. It does not cover custom mappings, attest the whole game tree or
  prevent later changes. Keep an exclusive window, review original evidence
  independently and refresh paths and native conflicts before deployment.
  The result authorizes no operations.
- `rollback` adds `reviewed` (exact update output), `completion` (completed
  run_mod_plan result) and `after`. The two snapshots contain context, state
  (read_collection_release_state), stateSHA256 (SHA256 of JSON.stringify(state)),
  deploymentManifestSHA256 and lifecycle (read_mod_lifecycle for the same selected
  IDs in the same order with expectedStateSHA256 set to stateSHA256). The
  adapter compares the digest on the same Redux state used for reference
  matching. Older responses without this binding cannot qualify. Only a pre-deploy reversal of enabled flags is planned.
  Disabled entries may remain. A partial switch requires separate reconciliation.
- `interrupted` takes the rollback inputs plus `history` from inspect_mod_plan.
  Only PLAN_CANCELLED with a stopped, stable journal, verified disable and no
  recorded enable intent can produce a preview. Both sets must now be disabled.
  The only proposed step enables the original owners. Never replay the original
  plan. Confirm exclusive access, current receipts for both IDs, disk contents
  and conflict checks independently before any action. A missing reply or an
  uncertain intent must be reconciled separately.
- `parked-check` covers both flag changes **before Deploy**, including a
  cancellation after the second acknowledgement. Supply `forward` (the
  `rollback` input plus `history` from inspect_mod_plan for the original
  plan), `priorProof` from before switching, `receipts` and `parkedProof`.
  Preserve the actual completion. A cancelled plan must show PLAN_CANCELLED
  with two completed steps and a stopped journal. For ordinary completion
  the journal must be completed. In both cases inspection must show two
  verified steps and completed history.

  Call `await captureParkedReceipts(read,forward)` from
  [owner-deployed-rollback.mjs](../tools/modding/vortex-agent/owner-deployed-rollback.mjs)
  with the authenticated reader in an exclusive window. Compare the returned
  snapshot to `forward.after`. Retain the returned `receipts` and collect
  `parkedProof` in the same format as `priorProof` after that read. The
  manifest, hardlinks, file generations and settings must still describe the
  original deployment. Vortex must report idle with automatic deployment off
  and a pending deployment. Reserve the original and undo request IDs for
  disable and enable, plus `<prefix>-deploy` and `<prefix>-undo-deploy`.
  Both Deploy IDs and both undo IDs must be unused. This check cannot
  exclude other writers or a Deploy under a different request ID.
  The result only proposes a new flag plan. Check activity, conflicts and
  eligibility again before any separately authorized action.
- `parked-restored` verifies a completed reverse switch before Deploy.
  Supply the entire parked-check input as `check`, its exact result as
  `proposal`, plus `completion` and `history` for the reverse plan. Repeat
  the capture with the original `check.forward`, keeping its `snapshot` as
  `restored` and its `receipts` as `receipts`. Then capture `restoredProof`.
  The original receipts must remain unchanged, but their requested flags
  must now differ from the observed flags. Both reverse operations must
  have matching terminal receipts. Both Deploy IDs must still be unused.
  The result covers these observations only. The game can still require
  deployment even after the original selection has been restored. Do not
  automatically deploy, clear pending state or re-enable auto deployment.
- `undo-stopped` covers cancellation of the parked reverse plan after
  disabling the replacements, before recording an intent to enable the
  original owners. Both sets must now be disabled. Keep the same `check`
  and `proposal` as for parked-restored, and the actual reverse `completion`
  and `history`. Require a stopped journal with exactly one verified step.
  Call `await captureStoppedUndoReceipts(read,check)` from the same module
  in an exclusive window. Keep the returned snapshot as `stopped` and the
  returned `receipts`. Capture fresh `stoppedProof` after the read.
  The six earlier IDs and the reserved `<prefix>-recover` ID are checked
  together. The original two changes and the first reverse step need
  terminal receipts. All other IDs must be unused. The result proposes
  only enabling the original owners under the separate recovery ID.
  Recheck conflicts, current activity and eligibility before any separately
  approved action. Never resubmit the cancelled plan.
- `undo-recovered` takes the entire undo-stopped input as `stop`, the exact
  proposal returned by undo-stopped as `recovery`, and the one-step recovery
  plan's `completion` and `history`. Repeat the seven-ID capture with
  `stop.check` and supply the snapshot as `restored`, the `receipts` and
  subsequent `restoredProof`. The two Deploy IDs and the cancelled plan's
  enable ID must still be unused. The original hardlinks and manifest
  must remain unchanged across all four observations. A pending deployment
  is still expected. The same limits on concurrency and independent checks
  apply as for parked-restored.
- `interrupted-check` binds that proposed one-step restoration to actual
  receipts and unchanged deployment files. Its input has four fields.
  Use the entire `interrupted` input as `forward` and the protected-tree proof
  captured before disable as `priorProof` (see `pre-switch` above). From a
  trusted Windows controller with an authenticated read client, call
  `await captureInterruptedReceipts(read,forward)` from
  [owner-deployed-rollback.mjs](../tools/modding/vortex-agent/owner-deployed-rollback.mjs).
  The helper reads the local manifest in the verified game context, brackets
  reconciliation with health and release state, and reads lifecycle in the
  original order. Compare its `snapshot` with `forward.after`. Retain its
  `receipts` object intact, including timestamps and the request IDs attached
  at capture time. Empty reconciliation responses alone contain no request ID.
  The original disable must be complete, the new-version enable and the
  proposed restore IDs unused. Then collect `stoppedProof` with fresh source,
  disk and protected trees in the same format as `priorProof`. Disk observations
  must begin after the corresponding operation and cover the unchanged prior
  deployment even though both versions are now disabled in Vortex.

  Keep the original result. It proposes a flag change only. Verify exclusive
  access, process and activity guards, conflict status, deployment automation
  and a fresh plan preflight separately. An uncertain restore attempt needs
  reconciliation under its own ID. Do not retry the forward plan.
- `interrupted-restored` checks an already completed restoration without
  Deploy. Supply the entire `interrupted-check` input as `check`, its exact
  result as `proposal`, and repeat the same SDK capture with `check.forward`.
  Use the new `snapshot` as `restored` and the new `receipts` as `receipts`.
  Then collect `restoredProof` as above. The original disable receipt must be
  unchanged, but its current flags now show the old versions enabled again.
  The forward enable must remain unused. The restore must have a separate
  verified completion. `evidence_matched` covers the supplied observations
  only. It cannot certify unprojected profile fields, concurrent changes
  outside those reads or the current live state. Refresh conflicts separately.
- `conflicts` takes the rollback inputs plus an unfiltered `list_file_conflicts`
  result in `scan` from the same exclusive window before Deploy. Check overlapping
  providers by index in the private scan. The response lacks scope, filter and
  winner evidence. Projected order can include ignored rules. Treat a cycle as
  a reason to review native rules. Even empty results grant no deploy permission.
- For a new post-Deploy rollback review, prefer `deployed-check`. Keep the
  original rollback inputs (`before`, `pairs`, `requestPrefix`, `reviewed`,
  `completion`, `after`) together as `forward`. Call
  `await captureDeployedReceipts(read,forward,manifestSHA256)` from
  [owner-deployed-rollback.mjs](../tools/modding/vortex-agent/owner-deployed-rollback.mjs)
  with the authenticated reader, exclusive access and the independently
  observed post-Deploy manifest digest. Keep the entire output as `capture`.
  Collect `currentProof` after that read. Supply `forward`, `priorProof`,
  `currentProof` and `capture`. Both automation reads require idle with
  automatic deployment off and no pending deployment. Preserve the three
  completed forward receipts and the three empty replies for the reserved
  undo IDs (disable, enable, Deploy). Absence at observation time cannot
  reserve IDs or exclude another writer. Review conflicts and fresh state
  separately before considering the proposed inverse flags.
- `redeployed-check` compares the original deployed-check input as `check`
  and its result as `proposal` with a second `capture` and `restoredProof`.
  Repeat the SDK call after the separately authorized reversal and Deploy,
  with the same forward inputs and the restored manifest digest. Then
  collect the restored disk and tree proof. The first three attempts and
  completions must still match with reversed current flags. All three undo
  receipts must now be terminal. Neither check runs a plan, establishes
  the undo journal history, authorizes retries or verifies current conflicts.
- `deployed` takes the rollback inputs including the actual pre-deploy `after`,
  plus `deployed` (same snapshot format taken after Deploy), `priorProof`,
  `currentProof` and `receipts`. Preserve the original flag plan and both
  snapshots. Do not replace a historical manifest digest. Take the prior proof
  before the first flag change and the current proof after the completed deploy.
  Save the full three `reconcile_operation` replies in order for disable, enable
  and a separately reviewed Deploy with ID `<requestPrefix>-deploy`. A successful
  comparison proposes inverse flags only. Independently check conflicts and
  current disk state before any operation.
- `restored` verifies an already completed reversal. Supply the entire deployed
  input as `forward`, its exact result as `proposal`, final snapshot `restored`,
  final `restoredProof` and the three reversal `receipts` in the same order
  with deploy ID `<requestPrefix>-undo-deploy`. The output `evidence_matched`
  covers recorded bytes, links, projected state and receipts. Check native
  conflicts again. These inputs cannot attest to gameplay or current disk state.
- `removal` takes `before` with lifecycle for a single disabled mod, `modId`,
  and `archive` from read_tracked_nexus_original. This metadata review cannot
  remove a mod. The result lists outstanding checks. Stock removal can delete
  staged files directly and rewrite the activation timestamp even for a
  disabled mod. Preserve a verified keeper and do not infer disk safety from
  an empty profile flag or a successful callback.
  For a separate, internal Windows [byte restore rehearsal](OWNED-FILE-TRANSFER.md#disabled-owner-restore-rehearsal),
  preserve the reviewed metadata and an independently verified file list.
- `record-check` compares a retained plain Nexus registration against the
  original owner. Supply `input` (the removal input above), `selection` (the
  ten original registration fields) and `fingerprints` (the complete
  `read_mod_record_fingerprints` result for just that owner, without rule
  baselines). Include `ownerOrder` and `marker` in `input.before` as described
  below. Reconstruct only an exact plain owner. Extra attributes, patches,
  a Date instead of the original ISO string, and even an extra undefined
  field prevent a match. Keep the original inputs private. The result omits
  the filename and reconstructed record. Check `appendPreservesOrder` before
  considering a rehearsal.
- `record-compare` additionally takes two independent observations named
  `removed` and `restored`. Each contains `context`, `state`, `stateSHA256`,
  `deploymentManifestSHA256`, `archive`, `ownerOrder` and `marker`. Include
  the new `fingerprints` and `lifecycle` on the restored observation. Compare
  only snapshots with the same manifest digest. Any manifest change needs
  independent review. A successful comparison means the projected metadata
  matched. It cannot prove the callbacks, disk effects or their chronology.
  Never replay registration on a missing or inconsistent result.
- `record-reopen` adds a separately captured `reopened` observation to
  `record-compare`. Use the same fields as `restored` after a fresh load.
  Keep both samples and their independent capture evidence. The tool
  compares removal, immediate restoration and reloaded order separately.
  Any order change holds the result even if the final order matches.
  Matching snapshots do not establish when or how they were collected.
- For all record checks, retain the exact ID array from unfiltered
  `list_mods` in native enumeration order. Use `readInventoryPages` for
  complete inventories. Retain the exact `list_downloads` row for the archive,
  including its installed owner, as `marker`. Repeat the reads on each side
  of the state capture and reject changes. The sorted release projection
  alone hides order changes that can affect first-match resolution.

The [stock source test](../tools/modding/vortex-agent/owner-restore-stock.test.mjs)
uses pinned Vortex 2.12.0 functions with modeled I/O, events and dispatch.
Set `VORTEX_212_SOURCE_REPO` to an existing reviewed checkout containing commit
`a1de492abd5e1a6a93c3ff53fe042023e1537167` before running it with `node --test`.
The removal callback can succeed before the final hook or after file removal
failed. Creation can persist a record before directory creation fails.
Switching profiles during the gap can discard the disabled flag. An added
owner can also move to the end of the inventory. Require separate checks for
late metadata changes and persisted state. No review grants removal,
registration or deployment.

- `drift` takes `plan`, `before` and `after` from the persisted tracked owner
  comparison plus `archiveProofText` (exact UTF-8 text), `archiveProofSHA256`
  and `rendererLog` from the verified process window. Each independent proof
  row contains id, owner, md5, sha256, files, differences, before and after.
  The join checks ownership and metadata lookup observations. Opaque changes
  remain held. No retry or interlock release is authorized.

For each deployment proof use the same capture inputs and scope.

1. Save `disk` from [capture-disk-baseline.mjs](../tools/modding/vortex-agent/capture-disk-baseline.mjs)
   and the exact UTF-8 input and deployment manifest as `sourceText` and
   `manifestText`. Keep source and receipt hashes independently.
2. In that same stable window use its exported read-only
   `captureOwnerTrees(context, directories, disk.manifestSHA256)` for `trees`.
   Use the reviewed installationPath values in prior/next order for each pair,
   then append all dormant variants from the same archives in release order.
   Require their complete file generations to remain unchanged, including
   link count and change time. Validate paths and the archive inventory before
   calling. Preserve the proof locally. This is a separate filesystem read.
3. Require the exact same staged identities, sizes and hashes across the switch.
   Every selected file must have two links while enabled and one while disabled.
   Extra staged files, shared winners, changed preferences and unrelated file
   changes hold the review. The evidence comparison is offline. Retain the
   original packets even when a check fails.

Exit code 0 indicates a preview or matched evidence, 2 a held diagnostic and 1 invalid
or incomplete evidence. No mode issues a Vortex request or edits a journal.

### Retire an obsolete local DEV installation

On stock 2.12.0, use `retire_local_dev` only for an explicitly reviewed obsolete build from a supported local project. The stock removal permanently removes the unpacked installation. The original verified ZIP stays in Downloads. Check source and documentation references, rollback needs and ongoing work separately before setting `confirmedObsolete`. Disabled status alone never authorizes removal.

Use fresh health context pins, a unique request ID, exact mod and download IDs, ZIP size and SHA-256, the mod record SHA-256 from `read_collection_release_state` as `reviewSHA256`, current deployment manifest SHA-256, `keepArchive:true` and `confirmedObsolete:true`. Require idle state, no pending deployment and automatic deployment off. Verify deployment links and restore the previous automation setting after reconciliation.

The optional `additional` array binds up to seven more installations by mod ID, download ID, size, SHA-256 and review SHA-256. Limit combined ZIP size to 64 MiB. A group uses one stock removal request and one durable attempt. Stock may remove only part of a group. A callback alone never establishes success. On interruption inspect every member of that request, including its ZIP and staging directory. Never replay it.

The Windows MCPB exposes `read_cleanup_inventory`, `read_cleanup_batch` and
`apply_cleanup_batch` through the matching adapter. To combine archives and
local DEV removals, run [reviewed-cleanup.mjs](../tools/modding/vortex-agent/reviewed-cleanup.mjs)
from the matching source checkout. Both this helper and the restart evidence
SDK below require the source distribution.

1. Read `read_cleanup_inventory` and use `shortlistCleanup(inventory, protectedIds)` to sort candidates. Supply local build and rollback exclusions. Duplicate hints and file sizes do not prove obsolescence.
2. Use `reviewCleanup({context, devs, archives, protectedIds}, call)`. Supply fresh health pins plus manifest SHA-256 as context, individual retire_local_dev arguments as devs, and exact read_cleanup_batch targets as archives. Select only independently unused Nexus archives. A retained local ZIP cannot be recycled in this plan.
3. Review the returned plan and digest. Call `applyReviewedCleanup(review, {call, record, verify, externalInputsAndRollbackExcluded:true})`. Provide the authenticated caller, an exclusive durable journal writer and a verifier that checks protected state and every completed member and returns the fresh manifest hash. The read-only devReview option checks every DEV group, including on-disk files, before the first effect. Free archives are then processed first. A held report blocks subsequent groups. Group completions list all mod IDs under the first request ID.
4. Compare deployment files, profiles, owners and ZIPs independently after the last group. Restore the original automation setting after reconciliation.

For a held archive preview, `reviewCleanup` reports `ARCHIVE_PREFLIGHT_FAILED`.
When the rows match the request, use the error's zero-based `stoppedAt` and
`reason` to locate the refusal. A redacted reason is reported as `HELD`.
If the adapter returns a held report after removal, verify each original
request independently, even if every row already says `verified`.

### Diagnose a first metadata lookup after a restart

Use the read-only [restart evidence SDK](../tools/modding/vortex-agent/restart-cache-evidence.mjs)
only for an independently [authorized restart](AUTHORIZED-RESTART.md) of stock
Vortex 2.12.0. It can explain a narrow first negative lookup on 1–32 local
downloads from `install_local_archive` or `stage_reviewed_collection`. It
does not start Vortex or change receipts. Keep the original refusal.

1. Before closing, retain the approved executable and process identities,
   `priorHost` from `readCacheHost()` in
   [tracked-initial-cache-capture.mjs](../tools/modding/vortex-agent/tracked-initial-cache-capture.mjs)
   and a complete `before` packet. Capture `host` and `after` the same way
   after startup. Use exactly the `gameId`, `profileId`, `gamePath`,
   `stagingPath`, `downloadPath` and `filesystemIds` fields of `health` as
   `context`. Both packets contain this `context`, the plain
   `read_collection_release_state` result as `state`, the lowercase SHA-256
   of UTF-8 `JSON.stringify(state)` as `stateSHA256` and
   `deploymentManifestSHA256` from the exact deployment manifest bytes.
2. Keep the original install or Stage request IDs for exactly the changed
   downloads, the original private reviews and the current renderer log
   locally. Pass the UTF-8 text of the log as `rendererLog`. It must include
   the matching lookup ID and MD5 during the
   new renderer's lifetime. Never supply account exports or publish a log.
3. Use the same authenticated workspace and the default process observation.
   From the matching source checkout root, with the private inputs already
   in memory, call

   ```js
   import {createToolCaller} from './tools/modding/vortex-agent/session.mjs';
   import {captureRestartCacheEvidence} from './tools/modding/vortex-agent/restart-cache-evidence.mjs';
   const evidence = await captureRestartCacheEvidence(createToolCaller(), {
     before, after, priorHost, host, rendererLog, requestIds
   });
   ```

The SDK rereads the live state, checks the original receipts, ZIPs, staged
trees, ownership, manifest and lookup window, then repeats the stability
checks. A successful result is `evidence_only`. It cannot settle an operation,
permit a retry or establish deployed bytes. Missing evidence, extra changes
or an unexplained digest keep the review on hold.

For expiry-only refreshes use `compareCleanupSnapshots` with paired local
fingerprints. This lower-level comparison relies on its caller for any
external proofs. Do not mix the two snapshot formats.
