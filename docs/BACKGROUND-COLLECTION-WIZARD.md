# Background collection wizard

Install Now has passed an authorized live collection test on official Vortex 2.9.1.
The 2.10.1 controls have source and regression coverage. A live collection
transition on 2.10.1 still requires separate acceptance.
Done for a full Nexus collection still needs live acceptance through MCP.
Closing a resumed installation through Windows UI Automation does not establish
that gate. The isolated stock 2.11.0 bundled case is covered below.

The official Vortex 2.9.1 collection extension exposes session inspection, but
not its exact Install Now/Done transitions as extension APIs. A renderer extension
can inspect its own DOM without taking over the desktop. The maintained bridge
will use only fixed collection-wizard controls, not generic selectors, JavaScript
evaluation, OS input, React internals or changes to Vortex's ASAR.

Verified live: the installed official application allowed a read-only extension
to inspect its renderer document while the window remained hidden and unfocused.
Native mod/profile/download/settings digests and publisher state were unchanged.
The wizard was idle: that result does not prove identity binding or a click.

Implementation checklist:

- [x] Source-bound DOM inspection with fixed modal, card, profile and footer shape.
- [x] Pure identity/session policy and native metadata projection.
- [x] Observe collection lifecycle events and bind a new owner to its query modal.
- [x] Expose read readiness and one guarded transition through MCP.
- [x] Use the shared mutation lock, durable intent and uncertain-outcome interlock.
- [x] Verify integrated source/model behavior and malformed/concurrent scenarios.
- [x] Package/install the resident integration and verify normal tool discovery.
- [x] Retire reconciled task-only probes, preserving their final evidence.
- [x] Accept Install Now against a real authorized collection flow.
- [ ] Accept Done through MCP in the same uninterrupted collection flow.

Scope: Cyberpunk 2077, reviewed official Vortex 2.9.1, 2.10.1 or the bounded 2.11.0 or 2.12.0 route below, a newly observed
collection owner, and the reviewed controls in the same flow. Existing owners
without an observed lifecycle event, profile creation or switching, failure
footers, unknown dialogs and incomplete sessions hold. A matching display
name and revision label alone cannot establish the collection identity.
The public wizard route requires the observed Install Now query. An already
staged private local root uses the [separate start/finish route](#start-a-staged-private-collection).
A completed public Done receipt arms a fresh idle epoch without restarting
Vortex. Uncertain operations keep the shared interlock.

## Follow installation progress without polling

Call `wait_for_collection_activity` with the active `gameId` and `profileId`.
The initial response has status `snapshot` and an opaque `cursor`. Submit
that cursor as `afterCursor` to wait for a change to native collection
counters, stalled state, the front native-dialog queue or known collection
markers mounting, disappearing or being replaced in the renderer. The wait returns
`changed` or `timeout` within `timeoutMs` (maximum 15 seconds). Canceling the
read releases its subscription. A profile switch invalidates the wait.
The cursor is tied to the running adapter and can be replaced after a restart.

If progress stalls (for example, 100% downloaded and 98% installed), call
`diagnose_collection_install` with the same `gameId` and `profileId`. Pass
`collectionModId` to restrict the result to one exact local collection.
The report shows reported member states, required members with missing or
disabled owners, the front queued dialog title and known renderer markers.
Member names and exact Nexus file IDs appear when present in the native
records. It reports the full issue count and at most `limit` rows (default 50,
maximum 100), with required members first. An unavailable or capped inventory
never implies that the other members are installed.

During a reviewed private Start in the current renderer, the same read compares
installed required owners against the tracked archive plan. If stock Vortex
reuses an owner associated with another archive, `privateReview` reports the
tag, installed mod ID, selected download ID, and owner archive ID as soon as
that member is installed. The report lists any mismatches outside the reviewed
reuse declarations. Check it during installation and before native Done.
An archive mismatch requires independent original and staged-tree evidence.
This read does not amend the active review or certify an owner's bytes.

Follow `next.readTools` to verify the current blocker. A queued dialog is
reported independently of member status. The report does not associate an
arbitrary dialog with one member, authorize a response, or claim completion.
An absent session is only an idle observation, even if an old progress bar is
visible. This tool requires an adapter build that advertises it.

On native-dialog activity, use `read_native_dialog` to get the fresh approved
controls and fingerprint. New questions behind the same fingerprint no longer
invalidate the read if the previously observed tail still exists in order.
A different front still requires a new read. Answer only with the matching typed operation and
its normal context and authorization. Renderer-only collection wizard or
update prompts still have their own `read_collection_wizard` and
`read_collection_update_prompt` commands. An absent session or a timeout
does not settle an install. Use the original request ID with
`reconcile_operation` to verify the terminal receipt, and verify deployment
separately.

A paired stock 2.11.0 run verified queue open and close observations with
the real renderer callbacks for fixture Cancel, Ignore dependencies and
Update current profile questions. The ordinary profile and deployment
were preserved.

Separate paired stock 2.11.0 runs verified Install Now and Done through the
same watcher, the corresponding terminal receipts, and staged and deployed
bytes. A guarded Download Update run verified the wake on open and close,
an exact native download request to a fixture-owned loopback server, the
terminal receipt, and a hidden, unfocused window throughout. It stopped
acquisition in the isolated host. The Download Update receipt therefore
covers the request and prompt dismissal. Installation remains a separate
phase. Both runs preserved the ordinary profile and deployment.

### Run Install Now and Done together

The maintained MCP stdio bridge exposes `run_collection_wizard`. Supply the
context from `health` (`gameId`, `profileId`, the three paths and their
`filesystemIds`), the exact `modId`, `archiveId`, `collectionId`, `revisionId`
and `revisionNumber`, and two distinct saved IDs, `startRequestId` and
`doneRequestId`. Use the same reviewed digest as the lower-level wizard
when it requires `trackedReviewSHA256`. The default call validates the
request offline. Set `apply: true` for an authorized install, with an
optional observation window `waitMs` (1–90 seconds, default 45).

The bridge waits for the fixed stock controls and checks the collection and
profile before calling the guarded actions. If the matching Install Now prompt
requires tracked disk proof, the bridge passes the supplied review digest to
the guarded advance, which verifies that proof before clicking. Each step
requires an exact terminal receipt for its original ID. If a call times out, loses its reply,
or stops for a native question, resume with the same two IDs. Inspect and
answer the exact native question with the typed native-dialog tools before
resuming. A present but unverified attempt or interlock requires manual
reconciliation. Optional skipping remains an explicit lower-level operation.
Cancellation stops later actions and leaves an invoked native action to settle
through its receipt.

The command returns the verified transitions and the original IDs. Check
deployed owners and bytes separately. For the isolated stock 2.11.0 test, add
`--wizard-runner` to the required-only fixture command below. It drops the
real Install Now acknowledgement at the client boundary, completes via the
native receipt, and invokes the same request again to check resumption.

## Official Vortex 2.12.0

Use the [2.12.0 host checks](STOCK-LOCAL-INSTALL.md#verify-official-vortex-2120)
with the private workflow below. The paired `--wizard-private-same-renderer-probe`
verified Stage, Install Now, Done, deployment and conflict refresh in one
renderer. For a version DLL with Windows system hardlinks, supply an independent
fixture copy with the same verified digest. The separate early pause probe
verified a cancelled question, one ended dependency round and deferred
postprocessing with the original manifest intact.

## Official Vortex 2.11.0

The wizard supports one or two required ZIPs bundled under matching paths in the
collection archive. It can also skip one missing bundled optional member when
the caller explicitly chooses `finish_without_optionals`. All bundle filenames
and rule tags must be distinct. The reviewed route uses the default phase and
simple bundle rules. Nexus downloads, binary patches, file overrides and custom
installer selections require separate qualification. Collection version warnings
and Download Update also have separate source admission.

For an exact, required-only Nexus recipe, readiness distinguishes missing,
ambiguous, unfinished and mismatched tracked downloads. A metadata-complete
collection remains held as `COLLECTION_WIZARD_REQUIRED_TRACKED_DISK_PROOF_REQUIRED`
until the caller submits the reviewed plan to `advance_collection_wizard`.
Save a reviewed `required-nexus-collection-review/1` manifest in
`local-state/vortex-agent-build/collection-review/<sha256>.json` under the
adapter workspace. Use that same lowercase `trackedReviewSHA256` for
`install_now` and `done`. The controller requires the exact collection archive,
staged recipe and patch assets, and finished original archives before starting.
Before Done it verifies the matching archive owner and staged postimage for
every reviewed patch. Completion records the review digest and requires the
native close event and matching session history. Deployment and gameplay
require separate checks. The readiness check performs no download or import.

The exact tracked route passed a paired stock 2.11.0 run with 243 required
Nexus originals and 103 patch postimages. Both MCP transition receipts and
all 1,174 deployed file identities were verified. The fixture supplied
isolated revision metadata and denied public network access. The ordinary
profile was preserved.

Keep the physical staging root short. In the full fixture a patch worker
left a file unchanged at a 254-character destination. The same collection
and patch passed with shorter physical roots. Retain the reviewed archive
and expected output bytes when repeating a run for this failure.

The paired fixture loads the candidate adapter with the same controller and
a fixture-owned port/token. It embeds synthetic revision metadata in its own
collection archive's download record and exercises the actual stock driver
and dependency installer. The independent verifier checks the transition
receipts, the exact native session in history, and each required member's SHA-256,
manifest owner and hardlink after stock deployment. In the optional case it also
checks that the skipped member has no installed or deployed payload. The runner
checks the ordinary Vortex profile, process cohort and deployment manifest before
and after the test. It never launches the game.

Use the paired 2.11.0 fixture command in [Stock local installation](STOCK-LOCAL-INSTALL.md#verify-official-vortex-2110)
and add `--required-wizard-probe --fixture-version-dll PATH --fixture-version-dll-sha256 SHA256`.
Add `--wizard-member-count 2` to exercise two required bundles, and
`--wizard-skip-one-optional` to exercise No Thanks. Supply a reviewed local DLL with
Windows version resources, such as PowerShell's `pwsh.dll`. Cyberpunk Support
only reads its metadata in the fixture's placeholder game directory. After the
fixture exits cleanly, run `native-fixture-verify.mjs FIXTURE_ROOT` with the same
workspace for independent checks.

For a required-only run, add `--wizard-release-state-probe` to compare the
authenticated `read_collection_release_state` response after Done with the stock
Vortex profile flags and the installed collection and member records. The
fixture's physical verification checks the deployed files separately.

Use `--wizard-release-capture-probe` to additionally run the release collector
and recover its saved response after Done. Set `NEXUS_WORKSPACE` to the adapter
source checkout for this mode, with the reviewed compiled bundle in that
checkout's build workspace. The collector writes only under the isolated
fixture and binds actual Vortex metadata to the native manifest and hardlinks.

Use `--wizard-private-stage-probe` in that same fixture workspace to exercise
the private root import separately. It first captures the existing deployment,
then checks that a mismatched state digest is refused before import. The exact
snapshot admits an offline synthetic root and leaves it disabled. The verifier
checks the import's durable receipt, staged recipe and unchanged deployment.

Use `--wizard-private-restart-probe` to additionally close the isolated host
and start a new renderer with the same isolated user data. It reopens the
SHA-pinned release plan, reconciles the original stage request and verifies the
disabled root and unchanged deployment. This restart check dispatches no
private Start or Done request.

Use `--wizard-private-lifecycle-probe` in that same fixture workspace to run
the remaining native Start, Done, deployment and conflict scan on the new
renderer. It uses an isolated repository lookup restricted to the synthetic
member identity. No credentials or real Nexus transfers are part of this test.
The independent verifier checks the final chain against all five native
receipts, the reviewed bytes and the unchanged ordinary profile.

The Vortex 2.11.0 source check for Install optional mods covers a fresh bundled
member that has no imported archive. The button can return to review without
installing that member. The stock Collection Mods route installed one exact
selected bundle after the wizard closed in a separate native fixture. It used
the source and imported ZIP hashes, preserved the wizard history and other
profiles, and proved deploy ownership, staging and deployed hashes and hardlink
identity. To run that test, add `--wizard-verify-selected-optional` alongside
`--wizard-skip-one-optional`. This separate fixture route has no production MCP
entrypoint.

The standalone binary patch fixture drives the stock renderer outside the
tracked Nexus route. For the two owned files, it records the
original bytes, the deployment observations and the final staging and deployed
hashes, manifest owners and hardlinks. Run with `--wizard-binary-patch-probe`
using a short physical fixture workspace. Add
`--wizard-binary-patch-crc-mismatch` for the independent CRC refusal control.
Stock Windows WASI failed to open a known existing diff at 260 characters in
the observed length test and succeeded at 259. The fixture requires paths
shorter than 240 characters. Successful Done and a postprocess event still
require independent disk verification.

## Stage an unpublished collection

Place the reviewed collection ZIP at
`local-state/vortex-agent-build/collection-inbox/<modId>.zip` and its
review at `collection-review/<sha256>.json` in the same build directory.
Call `stage_reviewed_collection` with the live context and filesystem pins,
a unique request ID, the exact `modId`, and `trackedReviewSHA256`.
The operation imports one ZIP and installs its root disabled. Its receipt
requires an unchanged deployment manifest, unchanged other profiles and
mod records, and exact staged recipe and patch files. It does not start an
installation session or attach Nexus revision metadata to a private archive.

## Agent entrypoints

Call `read_collection_wizard` with no arguments. It returns only curated identity,
phase and hold reasons. `status: ready` means the observed binding passes the
local policy; `writesAvailable: false` records that asynchronous preflight has
not yet approved an action. The read performs no action or network lookup. It
verifies sources even while idle, before starting a collection, through a separate
admission cache. Concurrent reads cannot replace a prepared action's source proof.

Call `advance_collection_wizard` with the normal live game/profile/path and
filesystem pins, a unique request ID, exact `modId`, `archiveId`, positive numeric
`collectionId`, `revisionId`, `revisionNumber`, and `action: install_now|done|finish_without_optionals`.
Only the fixed native wizard button is clicked. No arbitrary selector, script,
event, pointer/keyboard input or window activation is exposed.

Install Now requires the exact embedded `download.modInfo.nexus.revisionInfo`
consumed by stock InstallDriver, Nexus authentication and a matching installed
game version. Missing embedded metadata holds; a new network response would not
prove what the driver's private cache consumes. Rules with equivalent references
hold because stock replacement semantics would make augmentation ambiguous.
Outside the reviewed 2.11.0 bundle case, unresolved recommendation decisions
hold before Install Now. Done requires the exact session observed after Install
Now and a fully installed member set. For `finish_without_optionals`, the session
must show one skipped optional, the required members must all be installed, and
Vortex must emit the completion event for that same session. The optional action
selects only No Thanks.
The controller rechecks native context, DOM element identity and source/file
generations immediately before clicking. Waiting polls native session metadata;
it does not repeatedly hash the host or scan staging/game files.

Success confirms a new matching native session (`started`) or the same completed
session moved to history with its finish modal closed (`finished`). An installation
question can appear as soon as the matching session starts. In that case the
start receipt confirms the session, and the question requires its own read and
response. Finish still requires an empty native dialog queue. A click,
disappearing button or timeout alone is never success. On transport loss/error,
inspect `reconcile_operation` using the original request ID; do not invent a new
ID or issue another click to bypass uncertainty. The session plan runner does
not include these wizard actions.

## Local source admission

The official host and known extensions use maintained source pins. Unknown
loaded extensions refuse. A maintainer may review additional task-helper source
closures and record their relative files and SHA-256 pins in
`<runtime>/local-state/vortex-agent-build/collection-wizard-reviewed-helpers.json`
for 2.9.1 or `collection-wizard-reviewed-helpers-2.10.1.json` in the same
directory for 2.10.1. Each file uses schema `collection-wizard-reviewed-helpers/1`, `reviewed: true`, the exact
reviewed `appAsarSha256`, and `helpers: [{folder, files: [{path, sha256}]}]`.
`files` are plugin-relative paths. A helper that imports code or immutable
configuration outside that folder must also declare its complete reviewed
`externalSources: [{path, sha256}]` closure using exact absolute local paths.
Include the immutable configuration/source graph and its transitive imports;
pinning only six launcher files does not close external code. Unknown fields,
relative external paths, UNC paths, conflicting pins and changed generations
refuse. External sources use the same chunked raw-filesystem hashing/cache and
immediate generation checks as installed sources; they are never executed by
source admission. Mutable request/result files are not executable source inputs.
This private file is not an MCP parameter. Observed hashes alone are not a code
review. Do not add credentials, runtime state or this local manifest to Git.

Main-window state uses the official preload window getters. The old
`@electron/remote` package can exist even when its IPC handlers are absent; it is
not an admitted way to read the current window in this host.

Successful transition acceptance does not prove final archive/staging/deployment
bytes or gameplay. Those remain the caller's separate lifecycle verification.
The agent never grabs mouse/keyboard input or enables a debugging port. Native
Vortex dialogs can still require attention; unknown prompts are not acknowledged.


## Stock collection version questions

The locally verified `read_collection_dialog({})` and `respond_collection_dialog`
source wiring adds only the stock previous-version question during a retained,
observed collection session. The response requires normal write context, the same
seven collection identity fields, exact `dialogId`, a unique request ID, and
`action: update_current_profile`. It invokes the captured native `closeDialog`
with the fixed Update current profile action and `remember: false`. Other
questions, Update all profiles, generic responses and remembered choices refuse.
The observer is created once per API before server requests, so it does not guess
install events missed before its startup. Read and write source proofs are independent.

This route shares the mutation lock, durable intent, uncertain-outcome interlock
and receipt verification. Success proves only `nativeDialogDismissalVerified`;
`installationCompleted` and disk-deployment proof remain false. Inspect the
original receipt after uncertainty instead of answering again with a new ID.

Stock dialog records expose no incoming archive identity or callback-origin token.
The controller joins an observed native install epoch to one exact retained
session, member rule, finished download and installed old-mod display identities. Same-title candidates are accepted only
when every candidate has the same positive Nexus mod ID and none is a collection;
all candidate IDs are reported as `oldModIds`, without claiming which private
callback record stock selected.
Those bounded joins do not prove private callback origin or target archive identity;
readiness explicitly reports both unverified. This is source/model evidence; a real
response through the installed MCP remains a separate acceptance check.

When the approved installation plan already includes updating the current profile,
agents should handle these recognized questions serially through the named tools.
Use a stable request ID for each dialog, leave remembered choices off, and observe
the next question after each verified dismissal. This standard choice does not
require asking the user again. An unfamiliar question or a held readiness result
requires diagnosis; it does not authorize replaying the installation.


## Retire an obsolete private collection root

Use `retire_reviewed_collection` on stock Vortex 2.11.0 for one explicitly
approved obsolete private root at a time. This is separate from changing
the game's profile selection, removing member mods or updating old rules.
The stock previous-version check reads old collection rules even when their
roots are disabled.

1. Read `health`, check the active profile and exact filesystem identities,
   then use `read_mod_lifecycle` and `read_mod_record_fingerprints` for the
   root. Establish rollback inputs and the absence of other consumers. The
   root must be disabled in every profile before removal.
2. Keep the original ZIP as an ordinary file at
   `collection-retirement-keepers/<keeperSHA256>.zip` under the runtime
   `local-state/vortex-agent-build`. Retain the recipe and all patch assets.
   The adapter checks the complete staged root against the keeper. If the
   root archive is still tracked, the managed archive must match the keeper
   and belong only to that root.
3. Supply the live write context, exact `modId`, `expectedRootSHA256` from the
   record fingerprint, `keeperSHA256`, and a fresh `requestId`. The admitted
   stock Remove collection action keeps both destructive member options
   false. Stock Vortex removes the root and may remove its own tracked ZIP.
   Unfinished referenced downloads, incoming requires, a conflicting
   dialog or a deployed root stop the operation.
4. Save the original completion receipt. The adapter checks the exact root
   and its managed archive are absent, other mod/download records and
   profile/settings state are preserved, and the deployment manifest file
   is unchanged. Check the actual deployed files and rollback evidence
   independently. If the request becomes uncertain, reconcile its original
   ID before any new mutation and retain the original keeper.

This route is limited to complete, non-workshop, private collection roots.
Keep an exclusive Vortex window from preflight through readback. The paired
stock-host fixture adds `--wizard-private-retirement-probe` to the required
wizard fixture. It stages a disabled private root, performs the real Vortex
removal, and independently compares the retained keeper, member deployment
and ordinary Vortex state.

## Start a staged private collection

`start_reviewed_private_collection` accepts the normal write context plus the
staged root `modId`, its exact `downloadId`, and `trackedReviewSHA256`. It
requires an admitted fresh Vortex 2.11.0 renderer, an authenticated session,
the exact disabled local root, and all original tracked downloads with their
reviewed bytes. The full ordered native rule snapshot is rechecked at dispatch.
A competing enabled collection in the target profile stops
the request before native dispatch.

Call `read_private_collection_patch_readiness` with `gameId`, `profileId`,
`modId`, `downloadId` and `trackedReviewSHA256` after staging. It uses the
stock dependency matcher and checks the SHA-256 of every reviewed patch target
that an installed owner would supply. `held` identifies affected tags, owners,
destinations and canonical archive identities; `truncated` marks a bounded
response. Both private Start routes repeat the gate and recheck verified files
at dispatch. `no_reuse` means the stock matcher found no owner to reuse under
the new rule. Patch readiness describes the file checks. Start also checks the
canonical archive's installed variants. If a `no_reuse` member has an existing
owner for that archive, Start requires a reviewed variant migration with a
rollback profile before sending any native request.

A retained plan accepts up to nine migration groups, including at most eight
patched groups. For an unpatched group the stock matcher must find no reusable
owner under the exact reviewed file list. The one canonical installed owner
must be disabled in the active profile and enabled in the common rollback
profile. The complete old tree must match every reviewed path and member MD5
as well as the retained SHA-256 values. Finish checks the same tree on the
distinct new owner. Extra files, local substitutes, siblings and reuse overrides
are refused for these unpatched groups.

For a staged collection with duplicate downloads, optionally pass
`selectionFileIds` with 1 to 16 distinct reviewed Nexus file IDs. The adapter
proves the staged root and selected archives, then runs the stock download
and installed-owner matchers on the current catalog. Read `selection` by
`nexusFileId`. A false `nativeDownloadMatches` means the expected download was
not selected. If `existingOwner` is true, check `existingUsesOriginal` before
considering reuse. A matching MD5 alone does not establish Nexus provenance.
`selectionClear` requires the exact download and no existing owner for every
selected member. It is a point-in-time prediction for fresh installations only.
The patch `status` and Start admission are separate checks. An ambiguous download
or changed proof stops the read. Never retry by changing owner metadata.

On Vortex 2.12.0, pass `checkDependencies: true` together with
`selectionFileIds` to preview the **Updating may break dependencies** question
before Start. Inspect `dependencyRisks` even if `selectionClear` is true.
For every fresh install the check uses the native download lookup and matcher.
It excludes the source collection, examines the first matching non-ignored
requirement per owner and skips ID-only or still-compatible references.
Each result gives the incoming and previous Nexus file IDs, rule owner,
zero-based rule index, active flag and number of profiles enabling that owner.

A `byNewestFileId` match takes precedence. Otherwise the final logical filename
may depend on metadata available only during installation. The preview includes
possible same-page predecessors, so some warnings may not occur. The read fails
on mismatched downloads or exceeded scan limits. It cannot authorize Ignore.
Ignore changes stored rules globally, including rules on disabled collections.
A profile clone alone does not preserve those rules.

For `isolated_clean_install_required`, use a separate Vortex user-data, staging
and deployment instance with the exact canonical originals and immutable
review. Verify their hashes and the new postimages there before considering a
managed replacement. A second profile in the same Vortex shares staging. See
[Stock local install](STOCK-LOCAL-INSTALL.md) for the clean verification route.

The fixed stock resume event starts the collection driver directly. Its
durable receipt verifies the target profile and native session, without
changing other profile flags at the start boundary. The SDK action check
is armed for that operation and refuses the malformed private vote with no
revision identity. Genuine revision actions pass through unchanged.

The start receipt records `installationCompleted: false` and supplies a
`sessionId`. In the same renderer generation,
`finish_reviewed_private_collection` takes that session ID and the original
`startRequestId` alongside the context and immutable root pins. It checks
each required member, its enabled flag in that profile, and its reviewed staged
patch outputs before clicking
the exact native Done control. It allows a bounded wait while that control
mounts or remains disabled during native postprocessing, with the same session
and profile checked throughout. Completion requires the same session's
terminal history and the native completion event. Game bytes and hardlinks
still require separate verification.

Stock Vortex can satisfy a required member with an already installed owner
whose original download record is absent. For a private collection only, the
digest-pinned review may include `reusedOwners` records with the exact recipe
`tag`, installed `modId`, historical `archiveId`, and `files` mapping every
relative staged file to its SHA-256. Derive that mapping from a checked stock
installation of the canonical original, including any reviewed patch outputs.
The adapter still verifies every canonical original archive. It independently
checks the full staged tree before start and rechecks it before Done. Additional
files, changed archive ownership, different member bindings and hash
mismatches stop the request. Public revisions still require exact tracked
archive IDs.

### Pause at the private review screen

`pause_collection_install` is available for a settled, required-only private
installation in the original Vortex 2.11.0 renderer. Supply the live write
context, `modId`, `downloadId`, the Start receipt's `trackedReviewSHA256` and
`sessionId`, `startRequestId`, and a fresh `requestId`. The admitted session
must be the exact current Start binding. It must have completed native collection
postprocessing, all required members must be installed and enabled, and the stock
Done control must be enabled. Active work or queued
questions block the request.

The adapter dispatches only the native collection pause. It checks that the
exact pre-pause session moved into native history, the review screen closed
and the root's `collectionPauseCount` increased once. All other mod and
collection metadata, downloads, profiles, settings and the deployment
manifest must stay unchanged. Keep the durable MCP receipt. Pause leaves the
root enabled and does not create a Done completion. Reconcile the original
request after a lost response. An uncertain terminal outcome keeps the
mutation interlock.

For an unfinished required-only session after native questions have been
cancelled, the separate `earlyPause` mode of the same command takes
`pendingMemberKeys` and `acceptNativePostprocess: true`. Read the member keys
from `diagnose_collection_install` in the same renderer. The original Start
generation must still own the session. The exact pending members must all be
installing and unassociated with an installed result. Auto-deploy must be off,
the native dialog queue must be empty, and the only activity may be dependency
installation for that collection.

On 2.12.0, early Pause must observe exactly one matching
`did-install-dependencies` for required members, no postprocessing, no deploy
request and the original manifest. The receipt records
`nativePostprocessDeferred: true` and `nativePostprocessObserved: false`.
Keep the session pending until Resume finishes the required members.

On 2.11.0, stock Pause can request collection postprocessing and a native deployment even
with auto-deploy off. An early-pause receipt requires the exact paused history,
the owned postprocess event, one native collection deployment request, and
preserved mod records, downloads, profiles, and settings. It reports whether
the manifest generation stayed the same and whether native deployment
refreshed the Cyberpunk modded-tool discovery timestamp. All other tool
metadata stays pinned. Verify deployed files independently
afterward. Unexpected state or incomplete evidence holds the original request.
Stock cancellation may return the pinned members to downloaded or pending in
the recorded history. Changes to other members or their installed owners fail
verification. The paired `--wizard-private-early-pause-probe` covers the
cancelled installer question and the typed pause receipt on an isolated host.

The paired native fixture uses `--wizard-private-pause-probe` with the required
wizard options. It verifies both the native history and the authenticated
MCP receipt on a synthetic test collection. The active session and stock
session history exist only in the current renderer. A normal Vortex close
flushes persistent state but does not invoke Pause or Done. Reopening Vortex
cannot recover the old active session.

### Dismiss a terminal incomplete private installation

Use `dismiss_incomplete_private_collection` after the original private Start
reaches the stock **Collection installation incomplete** screen. Supply the
same Start, root, archive, review and session identity as Pause, the complete
`failedMemberKeys` list from `diagnose_collection_install`, the current
`manifestSHA256`, and a fresh request ID. The session must contain only
required members with terminal installed or failed outcomes, with at least
one exact failed member, an empty native queue and idle Vortex.

The operation clicks **Close** once and verifies that stock Vortex archived
the exact failed session. If the same review still shows **Done** after
settling, the operation rechecks the failed history and dismisses that
residual control once. The result always reports
`installationCompleted: false`. Profiles, rules, downloads, settings and the
deployment manifest are preserved. Stock Vortex clears the root's
install-start, pause-count and resume-count markers when archiving the
failed session. Reconcile the original request after an uncertain result.

### Run the private workflow through MCP

1. Read `health` and confirm the intended game, profile and paths. Use its
   `gameId`, `profileId`, `gamePath`, `stagingPath`, `downloadPath` and
   `filesystemIds` as the write context. Confirm the available commands
   through MCP tool discovery and read the actual app version with
   `read_native_preflight`. A successful bridge connection alone does not
   identify the loaded adapter bundle.
2. [Stage the reviewed root](#stage-an-unpublished-collection) in the
   disabled state. Read back its exact `modId` and `downloadId` from the
   successful completion receipt. Read `read_private_collection_start` with
   those root pins, the active game/profile and the original `stageRequestId`.
   If Vortex presents the verified Install Now control for that exact import,
   start in the same renderer using that Stage request ID. If this route is
   unavailable, follow the [authorized restart procedure](AUTHORIZED-RESTART.md)
   before starting, while there is no running collection session.
3. Call `start_reviewed_private_collection` with the write context,
   `modId`, `downloadId`, `trackedReviewSHA256` and a unique `requestId`.
   Retain the start request ID and the returned `sessionId`. A successful
   start confirms that the native installer accepted this session. Retain the
   `stageRequestId` when the receipt records the same-renderer route. For a
   restart-based Start the field is omitted.
4. Poll `read_collection_health` and observe the front question with
   `read_native_dialog`. Handle
   reviewed questions through [native dialog operations](NATIVE-DIALOGS.md)
   in order. Advance only when all required members are installed, failed
   and ignored counts are zero, and the dialog queue is empty. The generic
   `read_collection_wizard` can report `COLLECTION_WIZARD_BINDING_UNAVAILABLE`
   for a private root without a Nexus revision. Use the private start receipt
   and its bound session with the private finish command.
5. Call `finish_reviewed_private_collection` in the same renderer with
   the same write context and root pins, the original `startRequestId`,
   the exact `sessionId` and a new finish `requestId`. Use
   `reconcile_operation` with the original request ID for a held or lost
   response. Stop on uncertainty and preserve the live session until the
   result is understood. A known no-effect refusal is evidence of that
   attempt only.
6. Check the final deployment independently against the frozen expected
   file set, including patch SHA-256, staging owners and hardlinks. Read
   the recorded native conflict state separately. Stock Vortex 2.11 can
   deploy while the collection session is still active, and Done schedules
   a conflict scan asynchronously. A zero unresolved count and the Done
   receipt alone do not establish that a fresh scan completed. Gameplay
   and collection publication have separate gates.

### Complete the same session when Vortex reuses a different archive

1. Read the mismatch rows with `diagnose_collection_install`. Match the
   exact installed owner tree to an independently reviewed canonical stock
   installation, including every patch postimage. Keep the original archive
   and the Start receipt.
2. Save a separate digest-named review in `collection-review/` using the
   same schema as the original review. Preserve every original field and
   existing reuse row. Add only the proven mismatch rows to `reusedOwners`,
   with the exact `tag`, `modId`, `archiveId` and complete file hash map.
   With a pinned independent `collection-historical-owner-evidence/1` file,
   run `prepare-reuse-review.mjs --proof ABSOLUTE_JSON --proof-sha256 SHA256
   --start-request-id SUCCESSFUL_START_ID`. Use the fallback Start ID if it opened
   the active session. The command reconciles that Start,
   checks the current owner trees, and writes the supplemental review when all
   files match. The input must describe complete expected owner trees from
   independent evidence, rather than a merged deployment manifest.
   For direct-layout Cyberpunk ZIPs with a complete reviewed file inventory,
   `prepare-canonical-owner-evidence.mjs --plan ABSOLUTE_JSON --sha256 PLAN_SHA`
   can build those trees offline. Its `collection-canonical-owner-plan/1` plan
   uses layout `cyberpunk-direct-zip/1`, a pinned `review`, and member rows with
   `tag`, `modId`, `archiveId`, `canonicalDownloadId`, `archive` and `patches`.
   Patch rows bind `destination`, a pinned native replay `receipt`,
   `operationId` and `postimage`. Paths are relative to the task directory.
   Archives with unknown layout or installer choices still require independent
   canonical installation evidence.
3. Keep the renderer running, and wait for `privateReview.postprocessVerified`.
   Call `finish_reviewed_private_collection` with the original
   `trackedReviewSHA256`, Start request and session, and the supplemental
   `reuseReviewSHA256`. Use a new finish request only after reconciliation
   establishes that an earlier finish refusal had no effect and no interlock.
   The receipt records both digests. Native Done and independent deployment
   verification still apply.

`--run-install` reports `reuse_review_required` before it writes a finish
intent when diagnosis finds archive mismatches. Add `reuseReviewSHA256` to
the runner input, keeping the planned request IDs. It waits for the native
postprocess witness before binding the digest to its finish intent. For an
already recorded archive refusal with no effects, supply `finishRecovery`
with a new `requestId` and the supplemental `reuseReviewSHA256`. Keep the old
request in `requests.finish`. The runner preserves the original and verifies
its attempt, terminal failure and absence of an interlock before using the
new ID. The same recovery data is required for subsequent inspection and
finalization.

### Verify a fresh conflict scan

After native Done and independent deployment verification, wait until the
renderer is idle. Send `refresh_private_collection_conflicts` with the
same write context and exact `modId`, `downloadId` and
`trackedReviewSHA256`. Provide the independently checked deployment
manifest's SHA-256 as `manifestSHA256` and a new `requestId`.

The operation uses Vortex 2.11.0's fixed conflict event with override
calculation disabled. It requires a witnessed native activity start,
result and stop for the same enabled private root and profile, with the
manifest and scoped state unchanged through receipt publication. The
returned count may be positive. The receipt verifies the conflict scan
of the active profile against that deployment snapshot. It does not
verify whether every required mod was installed, whether the deployment
bytes match the recipe, or whether the game works.

Read the terminal result with `reconcile_operation` using the same
request ID. In case of a lost or held result, keep the original request.
`read_collection_health` reports stored conflicts once the active profile has
settled. It does not claim a fresh recalculation.

## Stock Download update prompt

`read_collection_update_prompt({})` observes the exact stock prelude from its
genuine `collection-update` event, with a persistent observer initialized before
requests. `advance_collection_update_prompt` accepts normal write context plus
`oldModId`, positive `collectionId`, `collectionSlug`, positive `revisionNumber`
and only `action: download_update`. It clicks the captured fixed Download update
control after independent source admission and immediate native/DOM revalidation.
It exposes no arbitrary selector or generic dispatch.

The shared mutation lock and durable interlock apply. Current code waits for
both prompt dismissal and the matching stock `start-download` event. The
observer checks collection and revision metadata without retaining URLs or
using the download callback. The receipt keeps `installationCompleted: false`.
The requested revision number comes from the UI and live binding. Archive
identity, transfer, replacement of the previous revision and final installation
need separate verification. Existing v2 receipts record dismissal only. A read of an
old receipt cannot establish that a native download request was observed.

Paired fixture runs on stock 2.11.0 verified the guarded Download Update
transition with the window hidden and unfocused. The changelog uses Bootstrap
directly. The renderer can report opacity zero on that exact modal root while
the opening `fade in` classes are present. For the source-admitted 2.11.0
changelog only, the controller accepts that root state and still checks its
layout, ancestors, text, button state and competing modals. It does not change
window focus or styling.

The fixture verified a durable MCP receipt and a matching request to an owned
loopback server that deliberately refused transfer. A Later control did not
request any download. The ordinary Vortex profile, process and deployment
manifest were preserved. Full archive acquisition and collection installation
still need their own verification.
