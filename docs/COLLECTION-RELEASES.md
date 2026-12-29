# Collection release workflow

The permanent adapter supports inspection, download reuse, enable/disable and
deployment plans. It does not currently expose collection submission or profile
switching. A source release of this repository does not add those operations to
an installed host. Do not use generic dispatch, an arbitrary-code endpoint or a
UI fallback to fill the gap.

The owning collection project supplies its archive/recipe checks, exact baseline,
native update proof, user gameplay acceptance and guarded publication ledger.
The personal `nexus-collection-release` skill coordinates those existing gates;
the `nexus-publication` skill distinguishes collection publication from the
separate mod-file uploader. Skills do not authorize external effects.

## Prepare the path before the user's final test

Freeze the candidate and an upstream update cutoff. Keep public components and
local DEV work distinct. Check all prerequisites before reporting readiness:
the owning release guard, its actual child-process environment, original file
bindings, dedicated revision notes and the native operation's reviewed source.
The Cyberpunk source guard provides an offline preflight CLI and an API usable
inside a reviewed helper. It checks Python-child Git/Node execution and UTF-8,
then the unchanged offline preparation gates. Its own documentation is maintained
with that source, not copied here.

Supported operations reuse the running host through [session inspection and
plans](NO-RESTART-WORKFLOW.md). Native installation uses the existing
[helper preparer](NATIVE-HELPER-PREPARATION.md) or
[tracked-original batch route](TRACKED-NEXUS-HELPER-REVIEW.md). Prepare reusable
code while inert, then bind fresh task data once. Do not rebuild a new extension
for every observation. Unsupported template shapes require review before the
final user test, rather than exploratory native attempts during publication.

For the demonstrated rediscovery timestamps, use the narrowly source-bound
[settings comparison](TECHNICAL-SETTINGS.md). Full original snapshots remain
authoritative; the comparison projection must never be written back or used to
ignore other preferences. Source changes need fresh admission.

## Read release state before changing the profile

`read_collection_release_state` reads one native Cyberpunk state and returns
profile enable flags, opaque full-record digests, tags and supported ordering
selectors. Pair this observation with independent disk and private-settings
proof. A complete capture must also bind it to the exact candidate and persist
it before the first installation effect. The metadata read alone does not
prove installation or satisfy the collection project's publication gate.

An entry in `raw.downloads` can include `installedForOtherGame: true` when
the installed marker names a different game listed on that download. This
flag exposes no foreign owner or path. The field is absent on older adapters
and whenever that assignment is unconfirmed. Compare captures using the same
adapter version.

When health advertises `privateRootCheckVersion: 1`, the collector sends
`includePrivateRoots: true` on both state reads. The adapter checks enabled
collection records against the original archive, game, local filename and
installation path in that same native state. The saved `privateRootMatches`
list is separate from the catalog used by Stage and the update renderer.
Unscoped reads keep their original hash. On an older adapter the collector
omits the option. Its snapshots cannot independently establish the game or
local filename of one archive from aggregate counts and key names. Keep the
native conflict and install-specs checks for the exact root.

A snapshot must have unique store IDs, a tag row for each mod and a matching
active profile with consistent enable flags. Other game digests, automation
settings and typed flags for every profile are required. Separate installed
variants may share a Nexus file or archive ID. The collector checks these
conditions again when opening an existing capture.

Use the collector from the same reviewed adapter checkout and runtime workspace:

```powershell
node tools/modding/vortex-agent/collect-release-state.mjs --input ABSOLUTE_DISK_INPUT --input-sha256 DISK_INPUT_SHA256 --output ABSOLUTE_LOCAL_STATE_DIR --candidate ABSOLUTE_COLLECTION_ZIP --candidate-sha256 CANDIDATE_SHA256
```

The input is the existing `read-capture-disk-input/1` plan. A successful
`RELEASE-STATE-AND-DISK.json` pins the archive, current profile, native
metadata and hardlink ledger. Native metadata, collection activity and the
deployment manifest are checked on both sides of the disk capture.
Run this before any install effect. A disk-only file left after a refusal
is incomplete evidence. If the combined receipt was saved but the CLI response
was lost, use the same arguments with `--recover` before `--input`. This reads
the retained receipt and checks the original input and candidate pins. It does
not refresh the capture time or consult live Vortex. If only the disk file
exists, keep it and capture again in a fresh output directory before installation.
Pass the collector's `releaseBaseline` in the protected
`stage_reviewed_collection` request for a release installation. Immediately
before the first native import, Vortex compares the exact candidate archive,
deployment manifest and a fresh digest of the installed state. The request
receipts retain the pins. Drift blocks the import rather than rebinding the
earlier evidence. The collector does not acquire an installation lease
or create the owning project's final before-publish plan.

Before import, save a plan with the pinned `before` snapshot and all five
`requests` IDs. After an interrupted client or a host restart, run
`collect-release-state.mjs --inspect ABSOLUTE_PLAN PLAN_SHA256` against the
same runtime ledger. The command checks the completed prefix and identifies the
first request without a receipt. A failure, interlock or out-of-order receipt
causes a refusal. This is a historical read and grants no replay permission.
For native Start and Done, still verify the current renderer and session.

### Register and resume by workflow ID

The workflow CLI uses the same guarded release runner and independent disk
verification. Register a `collection-workflow/1` plan with the pinned
`before` capture, `root` (`modId` and `trackedReviewSHA256`) and
`deployment.expected`. These paths are absolute and remain under approved
local task scratch. The CLI derives the phase IDs from the complete frozen
plan. It captures the post-deploy and post-conflict evidence after their
matching receipts, under the same workflow ID.

```powershell
node tools/modding/vortex-agent/collection-workflow.mjs --register ABSOLUTE_PLAN PLAN_SHA256
node tools/modding/vortex-agent/collection-workflow.mjs --preflight WORKFLOW_ID
node tools/modding/vortex-agent/collection-workflow.mjs --run WORKFLOW_ID
node tools/modding/vortex-agent/collection-workflow.mjs --status WORKFLOW_ID
```

Preflight uses two concurrent reads at most. When patches are present it
reads installed owners while reading the download inventory. Each subsequent
inventory page depends on the first generation digest. Compare
`observedDownloadCount` with `unverifiedIdentityCount`. The latter counts
rows that could not be tied to a verified Nexus file, including local mods.
A `not_observed` result only means no verified listing matched. Use the
original archive checks before deciding whether to download again.

Preflight checks the expected deployment against the candidate digest
before the first host query. After the last query it verifies the workflow,
tracked review, baseline snapshot, disk ledger and expected deployment
again. The controller also checks these inputs before recording a new
download or dialog answer. A changed input stops that step. Keep the
original workflow and request IDs for reconciliation.

Lifecycle requests
cover up to 20 owners each. As one finishes the next batch can start, and
results retain the reviewed order. Check unavailable rows and the final
context. This read-only comparison is not an atomic snapshot. For a synthetic
timing run with 245 members and 95 patches, set `VORTEX_WORKFLOW_TIMING=1`
for the collection-workflow test process. Compare production timings through
`--preflight WORKFLOW_ID --report` in a separately authorized window.

For an already reviewed and explicitly authorized full operation, register and
advance with one command. It uses the same canonical workflow ID, journal,
host checks, patch checks and deployment proof as the two-step route.

```powershell
node tools/modding/vortex-agent/collection-workflow.mjs --execute-plan ABSOLUTE_PLAN PLAN_SHA256 --apply
```

This command can perform real downloads, installation, approved dialog answers,
deployment and conflict refresh. It cannot authorize itself or publish on Nexus.
It runs until completion, the wait bound or a review boundary. For a fresh
client after interruption, inspect `--status WORKFLOW_ID --report` first. If
the registration response was lost, `--register` with the **same file and
digest** recovers the ID without applying anything. Keep any continuation ID
on status and subsequent runs. Use `--run` with the same IDs to advance only
after reconciliation. An intent without a matching terminal receipt blocks
resending that operation. Never change the plan or request IDs to bypass it.

### Compare reviewed members before another update

```powershell
node tools/modding/vortex-agent/collection-workflow.mjs --changes WORKFLOW_ID PREVIOUS_REVIEW_SHA256
node tools/modding/vortex-agent/collection-workflow.mjs --changes WORKFLOW_ID PREVIOUS_REVIEW_SHA256 --inspect --report
```

The first command reads two local, hash-bound tracked reviews. It compares
members by tag, including original archive pins, file lists and patch rows.
It reports ZIP, recipe and reuse/variant policy changes separately. Position
changes alone do not trigger metadata queries. Each item in `metadataRequests`
is input to the [public metadata checker](../tools/modding/nexus-cli/README.md#scan-a-cyberpunk-collection-for-later-uploads).
This is a recipe delta. Use the full list to discover new upstream uploads.

`--inspect` additionally reads current Vortex lifecycle data for explicitly
approved old owners associated with changed projects, including removals.
Policy changes select all approved owners. Check `unobservedProjects`,
`unavailableOwners`, and the reported profiles and incoming dependencies.
Unlisted owners, changed root rules and unrelated profile changes still need
full preflight. This comparison never authorizes reuse, writes or skipped
installation checks.

### Timings and recovery

Append `--report` last to get wall time and per-tool calls, thrown errors
and cumulative elapsed milliseconds. The one-command path includes it by
default. Concurrent calls overlap. Counts of transport errors cannot tell
whether Vortex performed an action. Use `report.nextCheck` and the original
request ID, where present. Check the workflow status if execution fails.
A recommendation to inspect a restart never closes Vortex. A missing or
unavailable Start response is a source check, not proof of a restart need.
A temporarily disabled Install Now can wait within the original five-second
Stage window for the same verified modal, control and profile. The workflow
caps each pending Start wait at 250 ms because the progress cursor may stay
unchanged when the button becomes enabled.

Registration and status are separate from applying the plan. Preflight joins
the exact reviewed Nexus pairs against one bounded observed download inventory.
An unobserved row is inconclusive, and shown archive records still need disk
proof. It also reports incoming dependencies and profile usage for exact
approved old owners, and identifies installed archive owners that need
independent postimage proof for reviewed patches.
Run waits for activity for up to 30 seconds per invocation by default.
`--wait-ms 0` returns the next stable waiting state immediately.

Optional `downloadApprovals` lists exact recipe tags. The workflow pins each
download by the original review's Nexus mod/file IDs, byte count and SHA-256.
Preflight and the first new download validate the original state, physical
ledger and candidate digest against the review. Subsequent new downloads
recheck both file hashes before recording intent. A different root check
version blocks new work. Reconcile requests already issued under their
original IDs before preparing another plan.

A download never auto-installs the package. When a new download record
is created, Stage uses a fresh pinned capture only after proving that precisely
the approved finished records were added and that deployment and every other
captured field match the original baseline. Reuse of a pre-existing archive
still requires the native SHA-256 receipt and the later Start checks.

Optional `dialogApprovals` lists exact `memberKey`, incoming `downloadId`,
`nexusModId`, `nexusFileId` and `oldModId` values. It permits the typed stock
Update current profile action for a single source-bound private question.
The adapter checks the current Start, member, archive, old owner, profile,
and freshly observed fingerprint before clicking. Multiple candidates,
dependency warnings, other profiles and unapproved choices are held.
The stock Vortex 2.11.0 private collection dependency path omits the effective
profile from its install event, so the active profile alone cannot authorize an
answer. The separately admitted renderer can bind the question to the native
installation's profile. See [Native dialogs](NATIVE-DIALOGS.md) for the exact
host and scope.
The workflow journals the exact action before dispatch and compares cached
terminal records with the adapter when a client resumes. A proved no-effect
refusal includes its native error code. An unknown outcome keeps the original
request ID for reconciliation.

Register a separate `collection-workflow-continuation/1` record using
`--register-continuation ABSOLUTE_PLAN PLAN_SHA256` for the same workflow ID and
the applicable `startFallback`, `finishRecovery` or `reuseReviewSHA256` fields.
Use `--run WORKFLOW_ID --continuation CONTINUATION_ID` and, for the admitted
post-restart Start route, append `--after-restart`. The original phase IDs
and durable observations remain attached to the workflow.

Before a patch-only update, compare the affected staged files to the newly
reviewed postimages. Stock Vortex 2.11.0 matches installed owners by the
tracked file and installer specification. The native patch map records
original CRC values, and unchanged CRC values can match a prior installed
owner even when the new patch or postimage SHA-256 differs. Existing owners
that satisfy Start are skipped during installation. Stock postprocessing
does not replay the new delta on those owners. Use the exact clean original
and verify the new postimages before accepting such a change.

The private workflow now runs `read_private_collection_patch_readiness` before
either Start route. `patch_targets_held` returns exact blocking rows and keeps
the Start request unused. For `isolated_clean_install_required`, use the
[clean stock verification route](STOCK-LOCAL-INSTALL.md), with independent
user-data, staging and deployment roots. Reused archive provenance still needs
the full canonical owner proof described above.

Include `root` with `modId` and `trackedReviewSHA256` in that plan to use
`collect-release-state.mjs --run-install ABSOLUTE_PLAN PLAN_SHA256`. It imports
the disabled root and tries the stock Install Now control for that exact
import. It reports `waiting_for_start_query` while the control mounts. If it
reports `restart_required`, follow the reviewed restart and run the same
command with `--after-restart`. It starts the private session,
waits for complete required members on subsequent invocations, finishes the
exact session and requests deployment. A pending native question pauses the
runner before Done or deployment without writing that step's intent.
For a bound private session, `waiting_for_done_control` means the stock Done
control is still hidden, disabled or changing even though the renderer
reported that its dialog was mounted. The runner retains the unused finish ID.
If the dialog queue is unavailable before deployment, the runner returns
`deployment_readiness_unavailable` and retains the original deployment request
ID. Run the same plan again once Vortex can report the queue.
If the exact same-renderer query changes during Start and the resulting receipt
proves that no effect occurred, the runner reports `start_query_refused`.
Keep its original ID in `requests.start`, add
`startFallback: { "requestId": "NEW_START_ID" }`, and use the reviewed restart.
After restart, pass `--after-restart` with that plan. The runner retains the
refusal and uses the new ID only after verification. A source admission failure
reports `start_source_unavailable` and calls for checking the loaded bundle.
After Done, `read_private_collection_install_specs` reads one enabled,
reviewed private root on the admitted Vortex 2.11.0 or 2.12.0 renderer. Supply
`gameId`, `profileId`, `modId`, `downloadId` and `trackedReviewSHA256`.
It verifies the installed recipe and returns its file pin, one native
install-spec result per recipe member in recipe order, and the staged patch
output hashes of those same enabled providers. The proof's helper hash
identifies the loaded MCP bundle admitted for the read.

The `ordering` rows test each recipe edge against the selected providers using
Vortex's reference matcher. `matched: false` identifies a missing, repeated
or reversed edge. On 2.11.0, collection postprocessing resolves ordering
references without an install specification, then stores an exact target
owner ID. If this selects a historical variant, a shared archive does not
make that rule apply to the currently selected variant. Preserve the observed
ordering result for release verification.

For two or three stale `after` references on the same active-only rule owner,
`rebind_private_collection_ordering` can apply one native
`MOD_RULES_REPLACED` action. Use fresh `read_private_collection_install_specs`
and `read_collection_release_state` evidence. Supply the reviewed collection
identity, all missing recipe indexes in strictly increasing order and the corresponding unique historical target IDs, the rule
owner, its full ordered rule hash, and the current deployment manifest hash.
Do not split a three-edge correction into partial requests. Any additional
missing edge blocks the entire action. The completion count must equal the
number of approved indexes.
The adapter checks the exact preimage again immediately before dispatch.
Automatic deployment must be off. Preserve the completion receipt, verify
matching order and the actual manifest, then recalculate conflicts for the
verified deployment. If the owner is enabled in another profile, the operation
refuses because native mod rules are shared across profiles.

The read does not recalculate conflicts. Join the authenticated terminal
`refresh_private_collection_conflicts` receipt for the same root, review,
profile and deployment manifest. Retain the independent deployment file proof.

If the active session reused an archive outside the review, the runner reports
`reuse_review_required` without creating a Done intent. Keep the existing IDs,
build the [supplemental reuse review](BACKGROUND-COLLECTION-WIZARD.md#complete-the-same-session-when-vortex-reuses-a-different-archive),
and submit its digest as `reuseReviewSHA256`. The runner waits for the native
postprocess witness before submitting Done in the original renderer.
If the original Done already returned a proved no-effect archive refusal,
keep its ID in `requests.finish` and add
`finishRecovery: { "requestId": "NEW_FINISH_ID", "reuseReviewSHA256": "SHA256" }`.
The original refusal stays in the ledger. Other failures and uncertain effects
require reconciliation before another attempt.
It uses the original IDs, flushes an intent before each dispatch, and queries
the original receipt after losing a response. An intent without a verified
terminal receipt requires reconciliation.

For automatic conflict refresh and finalization, add `deployment.expected`,
the reviewed file list pinned by `path` and `sha256`. The reviewed JSON has schema
`collection-expected-deployment/1`, the `candidateSHA256`, and a `files` array.
Each row specifies the exact game-relative `path` using `/`, the staging
directory name `owner`, file `bytes` (which can be zero), and `sha256`. The
runner checks the entire file set, owner paths, sizes, hashes and hardlink
evidence. Before dispatching
the conflict request it checks the live manifest and each captured file
generation on disk. Older checkpoints without file generations require one
bounded hash per physical file. A changed deployment requires a fresh proof.
The runner takes fresh snapshots after deployment and after the conflict scan,
using the original disk input's reviewed preference scope. Each qualified
checkpoint is retained and reopened on restart. A partial checkpoint never
authorizes a conflict scan. Alternatively, supply `deployment.snapshot` and
`after` as pinned references to independently collected snapshots.

After native Done, run the guarded deployment and conflict refresh, then
capture the after state. Finalize with
`collect-release-state.mjs --finalize ABSOLUTE_PLAN PLAN_SHA256`. The pinned plan
contains `before` and `after` file references (`path`, `sha256`) and a `requests`
object with the `stage`, `start`, `finish`, `deploy`, and `conflicts` request IDs.
The command reads each terminal receipt and verifies order, candidate, session,
conflict scan and unrelated profile preservation. Both the deployed and final
checkpoints must contain the same enabled collection and finished archive
identified by Stage. When private root checks are available, both snapshots
must include the exact collection ID in the verified list. The resulting
`RELEASE-NATIVE-CHAIN.json` is source evidence for the collection project's
release gate, which still checks selected identities, patch postimages, gameplay
and Nexus readback.
The controller checks all five operation IDs on entry and after each action.
Within one uninterrupted call the completed check supplies the next step.
Each resumed call starts fresh. A new install plan records the number of steps
that predate local control. From Start onward, version 2 intents bind the exact
parameters and earlier successful receipts. A changed receipt or a missing
managed completion intent stops progress. Preserve all original records for
reconciliation. Manual evidence and older version 1 records cannot prove this
extra binding. An independently verified Finish refusal can originate outside
the controller. Preserve the separate Finish binding for managed attempts.
The controller checks refused Start and Finish requests before recovery.

During ordinary finalization the controller reads Stage and Start together,
then Finish and Deploy together. The conflict receipt is read last. Validation
keeps the original order and rejects uncertain or out-of-order receipts.
Recovery chains retain sequential reads. For an offline synthetic timing run,
set `VORTEX_RELEASE_TIMING=1` for `collect-release-state.test.mjs`.

Capture rechecks the candidate ZIP, disk input, physical ledger and manifest
after the final host response. Finalization checks the approved before and
after snapshots and both physical ledgers again after the last receipt read.
Even an edit that only changes whitespace invalidates the file checksum.
These checks use local files and add no host requests. They do not prove
that a historical deployment still matches the current game files.

Repeating finalization with the same plan returns the existing chain only
if its bytes match and the evidence still verifies. If a check fails, keep
the original inputs, receipts and any existing chain. Investigate the drift
before proceeding. A new review cannot overwrite an existing chain.

## Keep the critical path short

Finish all non-fresh preparation before the last current-state capture. Where
authorized, establish the draft and dedicated notes before that capture. Then
perform the required boundary validation, publish, independently read back the
revision and verify the original download. Existing freshness and uncertainty
guards remain binding. Do not bypass stale evidence with adjusted timestamps.

Do not rerun unchanged source suites solely to perform a later copy edit. Do not
replace a candidate after acceptance without affected verification. Record a
failed or uncertain effect before any recovery, retain its stable operation
identity, and reconcile instead of trying a fresh request.

Report publication and the remote-byte check separately from subsequent page
artwork, source bookkeeping and DEV restoration. Coordinate one owner of Vortex
and hand the window back after restoration and helper retirement. A pending image
upload should be reported as that specific remaining item.

The present additions prove offline preflight and comparison behavior. They do
not claim an upgraded resident adapter, a new collection API, a no-restart profile
switch or a measured end-to-end release time. Those changes need their own narrow
source-backed contracts and live acceptance during an agreed stopped-game window.
