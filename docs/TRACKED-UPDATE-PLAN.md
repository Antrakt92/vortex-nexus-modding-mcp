# Check a tracked Cyberpunk update on Vortex 2.12.0

Start in `tools/modding/vortex-agent`. Keep inputs, outputs, scoped logs and
the baseline in a private task directory. Planning and review are read-only.
The optional offline compiler writes new private outputs. Running a reviewed
installation requires separate authority, a qualified host and a fresh plan.
Use lowercase SHA-256 of exact file bytes. For stdin, use a binary pipe that
preserves UTF-8 bytes and line endings. A successful command can report
`held` or `evidence_only`. Inspect the result before proceeding.

## Plan before changing anything

```text
node owner-review.mjs batch-plan INPUT_SHA256
```

Pass a JSON object on stdin with `profileId` and an ordered `sources` array.
The original two-field format supports 1–32 tracked downloads total.
For mixed ZIP and RAR5 updates, see [One registration window](#one-registration-window). Keep local DEV builds, disabled versions
and unavailable upstream files out of the installation list. Keep the
original download request ID and never use a new ID to replay an attempt.
Each source has `kind` and `packages`. Each package uses exactly these fields.

```text
archiveFilename, bytes, downloadId, fileId, format, manifestSHA256,
md5, modId, requestId, sha256, version
```

| Kind | Additional exact UTF-8 strings | Treatment |
| --- | --- | --- |
| `zip` | `payloadText` with the original packages manifest | Verify each pin first. Combine adjacent compatible groups in their original order, up to eight archives per window. Recompute the manifest hash after combining. |
| `rar5` | None | Only the reviewed Jinguji singleton is supported by this plain RAR5 renderer. |
| `patched` | `payloadText` from PATCHED-PAYLOAD.json, `evidenceText` from the compiler input and `replayText` from replay/NATIVE-HDIFF.json | Check original and final trees, patch CRC and digests, replay plan, codec, size cap and native install specification. Use a separate approved renderer. |

See the [offline patch compiler](TRACKED-NEXUS-HELPER-REVIEW.md#replay-a-patched-package-offline)
and [helper review](TRACKED-NEXUS-HELPER-REVIEW.md) for the input contracts.
A compiled task lives directly under this checkout's ignored `local-state`.
For the original two-field format the maintained patched candidates are
exact DDR and NG+ builds. Private
one-off candidates, including NCTO, need their own qualification. The planner
accepts no renderer path or executable hash from the input. Unknown candidates,
overlapping destinations and file/directory collisions hold the batch.
Invalid pins, duplicate requests or identities reject it. Owner names and
download IDs must also be distinct after case normalization. Update batches
select one version per Nexus project. A standalone `--review-payload` can
check separate files of one project with distinct IDs and destinations.

Planning checks the encoded row sizes before the first host read. Automatic
ZIP grouping reserves 16 KiB of the 2 MiB launch limit for controller fields.
An oversized group stays separate. An indivisible input that cannot fit even
the minimum launch document stops with `TRACKED_BATCH_DRAFT_LIMIT`. The
controller still checks the exact launch bytes, including paths and pins.

## One registration window

Set `schema` alongside `profileId` and `sources` in the same `batch-plan` command.
For a fresh update, choose `tracked-single-window/4` to handle
[Nexus metadata](#when-vortex-adds-nexus-metadata) between registrations.
It includes [immutable companions](#immutable-companions) from version 3
and the larger catalog from version 2. Versions 1–3 still select their
original renderers. All four formats accept up to eight tracked originals,
one per Nexus project, for the reviewed Cyberpunk 2077 renderer on Vortex
2.12.0. Preserve input order. The source kinds for this format are

* `original` with `packages` and the complete original manifest as `payloadText`.
  Each package declares `format` as `zip` or `rar5`.
* `patched` with the same three document strings as in the table. Combine
  all patched packages into one compilation. Place that group anywhere in
  the list. Keep the exact original downloads and every replay input.

To prepare that group use the [offline compiler](TRACKED-NEXUS-HELPER-REVIEW.md#replay-a-patched-package-offline)
with `--compile-update-212` in place of `--compile-offline`. Use a fresh direct
child of the checkout's ignored `local-state`. Review the original tree, patch
assets, original CRC, file-list MD5, replay receipt and final member hashes.
The launch review checks those against the pinned original archives and the
compiled output on disk. A change to an archive's physical identity also
requires a new review, even for an identical file.

The [tree checks](../tools/modding/vortex-agent/tracked-update-212.mjs)
require complete, disjoint runtime trees. Each archive and member is limited
to 64 MiB. The batch allows 256 MiB for each of the original and final trees.
Root documentation, generated caches, installer instructions, unknown formats,
overlapping paths and a second patch group are outside this route. Keep the
original archive intact. A held plan grants no fallback to another mode.

For an authorized window, retain the exact input as `UPDATE-REVIEW.json` and
the whole `observation` from the following `all` review as `baseline.json`
in the launch directory. Bind `preflightSHA256` to those observation bytes.
Start from the reviewed rows, `updateBaselineSHA256`, `updateReviewSHA256`,
any `updateLocalDownloadIds` and both compiled payload fields when applicable.
Keep those pins through final readback. The draft always has `approved: false`.

The separate authorized controller binds `LAUNCH.json` to
`tracked-owner-update-launch/1` and the exact
[stock and original renderer hashes](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/update.json).
Version 2 applies the [catalog reader and renderer hashes](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/update-catalog.json)
to that source list. Version 3 keeps that reader and selects the
[companion policy and renderer](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/update-companions.json).
Version 4 keeps that policy and replaces only the
[update host](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/update-metadata.json).
Never edit a stored review to select a different renderer.
The review digest and each request digest bind the format.

Version 1 limits the entire release projection to 2 MiB. Versions 2–4 budget
2 MiB for variable data, including download IDs, states and key lists, plus
the fixed fields and digest of each download. A single-window preflight
checks the projected final size including every new owner, tag row and
installed marker. If it reports `TRACKED_UPDATE_LEGACY_CATALOG_LIMIT`,
prepare a fresh version 2, 3 or 4 review before any restart. If that review also refuses
the catalog, keep the full records intact and stop. A fresh paged review
can inspect at most 10,000 downloads for the current game and the release
reader can cover at most 12,000 across all games. Each selected download
must be visible even when the adapter only supports the legacy list.

The guarded starter uses `tracked-owner-start.mjs --apply` after a verified
ordinary close. Only `tracked-owner-window.mjs --apply-update` accepts this
launch for registration. Preserve the [close and return protocol](AUTHORIZED-RESTART.md).
An approval for a legacy launch cannot be reused.

Each registration runs separately with the previous results checked.
A failure can leave a completed prefix. Stop there and reconcile the original
requests and locks. A [new review of the remaining archives](TRACKED-NEXUS-HELPER-REVIEW.md#prepare-a-new-review-after-partial-settlement)
requires independent proof of settlement. There is no automatic retry.
Require a fresh stock readback of owner records, file identities, profiles,
archive markers and protected deployment before any version switch.
The isolated 2.12.0 check registered a plain ZIP, plain RAR5, patched ZIP
and patched RAR5 together. Stock reopened all four as disabled, preserving
four pre-existing exact dependencies across three profiles. A separate
isolated stock run activated all four replacements, deployed, reversed
the flags and deployed again. The fixture had four original hardlinks,
eight after replacement and four after rollback. A further stock start
confirmed the restored manifest. The new disabled records remained
available. Gameplay and conflicts in a real collection still need tests.

### Immutable companions

Use a version 3 or 4 review when a script patch must keep its AudioXL files
or a framework carries additional data. Keep every member in the source and
destination trees, including empty markers and licenses. For example, an
archive with these three members can patch only the script.

```text
r6/scripts/Example/Main.reds
red4ext/plugins/AudioXL/sounds/Example/sounds.json
red4ext/plugins/AudioXL/sounds/Example/alarm.mp3
```

MP3 files must be nonempty and directly inside one sound folder whose name
matches a script directory in that archive, including capitalization. Its
name can contain ASCII letters, digits, underscores and hyphens. Audio file
stems can also contain spaces. Every patch in that archive must target a
`.reds` file in the matching script directory or a subdirectory. A different
namespace, a nested sound or a patch against audio fails the review.

The following framework layouts qualify as **original** inputs. Each needs
the matching Nexus project and its own nonempty plugin DLL in the same
archive. INCF uses the two core files below instead. Frameworks may share
the window with a separate patched archive.

| Nexus project | Additional files accepted in their reviewed locations |
| --- | --- |
| TweakXL (4197) | Plugin licenses and `Data/ExtraFlats.dat`, `Data/InheritanceMap.dat` |
| ArchiveXL (4198) | Plugin licenses, `Bundle/ArchiveXL.archive`, the named bundle XL files and `r6/config/redsUserHints/ArchiveXL.toml` |
| Codeware (7780) | Plugin licenses and `Data/KnownHashes.txt` |
| INCF (27040) | `r6/config/redsUserHints/INCF.toml` with `r6/scripts/INCF-CORE/INCF-CORE.reds` and `archive/pc/mod/#INCF-CORE.archive` |
| RedFunctions (32312) | Plugin license, framework card and docs, `tweakdb_names.dvns` and the RedRequire license alongside its DLL |
| AudioXL (33442) | Plugin license, framework card and docs, `audioxl_routing.bnk` |

The [exact paths](../tools/modding/vortex-agent/tracked-update-212.mjs)
are case sensitive. The planner derives `unchangedSHA256` for each affected
row from all original members outside the patch list. It hashes the UTF-8
JSON array of `[path, bytes, sha256]` tuples sorted by exact path. Both the
planner and renderer check the destination against it. The controller also
decodes the pinned archive, checks replay results and compares the complete
review before registration. Never supply the derived field by hand.

On `TRACKED_UPDATE_AUDIO_SCOPE` or `TRACKED_UPDATE_FRAMEWORK_SCOPE`, check
the complete original layout and patch targets. On
`TRACKED_UPDATE_UNCHANGED_TREE`, reconcile the differing member against the
original before preparing a new review. Earlier renderers reject these extra
paths. Keep the original archive intact in every case.

An isolated version 3 run on Vortex 2.12.0 registered four ZIP and four
RAR5 packages, including two patched scripts. A stock restart confirmed
eight disabled owners, all 16 new files and the eight original hardlinks.
The AudioXL fixture uses a nonplaying ID3 marker to check byte preservation.
This tests registration and persistence only.

### When Vortex adds Nexus metadata

Vortex 2.12.0 can finish a Nexus lookup after installing a mod. The version
4 renderer accepts a single addition of seven fields to a **new owner from
this window**. The previous registration must have returned a verified
disabled owner. Before the next command, the renderer checks the full
predicted catalog against the actual one. The seven keys are `allowRating`,
`author`, `category`, `description`, `endorsed`, `pictureUrl` and
`shortDescription`. It validates their types, accepts all seven together
and preserves each value for the rest of the window. An earlier owner, a
partial addition, a changed value or an unrelated change stops the batch.
The immediate comparison around the native registration remains strict.

The standard readback still rejects a changed owner digest. Preserve this
refusal. For a fully released version 4 window, only the exact failure
`TRACKED_READBACK_DISABLED_OWNER_MISMATCH` permits a supplementary
comparison. Use the private SDK on each host independently.

1. Check the process generation, active profile, automation, locks, activity,
   deployment and file identities. Retain the original launch and baseline.
2. Read `read_mod_record_fingerprints` for all new owner IDs in plan order.
   Bracket the release snapshot and `readTrackedOwnerMarkers` with that
   same fingerprint read. Use the original request IDs and local download
   selection. Require stable results, including the complete inventory.
3. Keep each side as `{input, fingerprints}`. The input contains `plan`,
   `before`, `after` and `downloadMarkers`. Save the exact result of
   `inspectEnrichedRegistration(input, fingerprints)` with that side's
   staging and host checks. After the verified return to stock, use
   [inspectEnrichedRegistrationPair](../tools/modding/vortex-agent/tracked-owner-persisted-readback.mjs)
   with `(plan, {candidate, stock})`. Any difference holds the operation.
4. Build `pins` as `{file, launchSHA256, stockSHA256, readbackSHA256, deploymentSHA256}`.
   Use the absolute path to `LAUNCH.json` for `file` and the four
   [window count digests](#reconcile-a-hold) in the same order as the CLI.
   Pass both observations to `inspectEnrichedWindowEvidence(pins, {candidate, stock})`
   from [tracked-window-counts.mjs](../tools/modding/vortex-agent/tracked-window-counts.mjs).
   Call `await result.revalidate()` before using the counts.

The fingerprint reader compares every original field, including hidden patch
data and ordered file lists. It can check the boolean and endorsement values
against their finite sets. For the other five additions it proves field
identity and stable digests across hosts. It cannot determine their types or
attest to the lookup's origin from hashes alone. The result is
`evidence_only`. Preserve the strict refusal and both original captures.
This result cannot settle locks, qualify a version switch, activate a mod
or retry an installation.

The version 4 isolated test reopened eight disabled owners on stock 2.12.0.
It checked 17 new files, including the unchanged audio marker, a synthetic
TweakXL license and data file, plus eight existing hardlinks across three
profiles. A second isolated run applied the seven synthetic attributes
through Vortex actions after the first and third registrations. The next
commands completed, the strict readback still stopped, and the supplemental
comparison identified exactly those two owners on both hosts. Neither
test activated the replacements or ran the game.

## Read the running session before registration

```text
node tracked-update-plan.mjs --review-window ABS_INPUT INPUT_SHA256 all [LOCAL_ID ...]
node tracked-update-plan.mjs --review-window ABS_INPUT INPUT_SHA256 INDEX [LOCAL_ID ...]
```

Use the same input bytes. Require exclusive access, an idle stock host, the
intended active profile and automatic deployment off. `all` checks every
window against the same protected state before preparing the first draft.
It takes an initial inventory and one more at every window boundary. Three
windows require four inventories. Each must match the initial protected
state, active profile, native activity, updater and deployment manifest.
These reads are not atomic. Keep exclusive access until the review ends.

Within each group of up to three downloads, every receipt must match before
the originals are hashed. The check covers stage occupancy, file generations
and member hashes. Compiled patch outputs are rechecked after all windows.
The draft covers the first window only. A later `INDEX` invocation starts a
new observation. If other games have inventories, the adapter must support
`read_tracked_nexus_original` with `requireUnclaimed: true`. This checks
archive ID and MD5 consumers without exposing other games' records.
The CLI checks this capability once per review. If it reports
`TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE`, the connected adapter
does not advertise the required check. Use a matching reviewed adapter
before proceeding. Never remove the flag to retry. The per-download
`unclaimedAcrossGames` result remains mandatory even with a matching schema.
`durationsMs` measures planning, reads with verification and draft assembly.
`checks` reports each window separately. The initial inventory contributes
to the first window. Shared final disk checks contribute to the last window.
These times exclude registration and deployment.

Keep the resulting `observation.baseline`, `draft.packages` and `draft.rows`
together. For merged ZIPs use the exact returned `draft.payloadText`. They
still need fresh host, session, binary, approval and custody checks through
the [reviewed controller](TRACKED-NEXUS-HELPER-REVIEW.md). Only after verifying
the preceding stock return and settlement, use the next zero-based `INDEX`
to obtain a fresh observation. An index selects a read and cannot prove a
previous operation finished. Never reuse a previous baseline for a new window.

Group compatible registrations before switching versions. Once the new
owners are verified disabled and all prior owners and profiles reconcile,
use the [installed switch review](NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions)
for eligible pairs. Keep both flag steps together. Verify the receipts and
unchanged deployment before a separate final Deploy. Check files, hardlinks,
settings and conflicts again. Older snapshots remain readable for historical
review. Never remove the switch guard to work around an incompatible adapter.
Tracked side-by-side registration still needs a qualified renderer and a
verified return to stock.

## Match completed registrations to a version switch

Use this private, read-only check after the last normal return to stock,
while the exclusive window is still held. It selects the version registered
by this batch even when several older versions on the same Nexus page remain
installed. It supports 1–10 upgrades and at most 20 lifecycle targets including
dormant variants. Every project needs exactly one active previous owner.
Keep automatic deployment off, the game closed and the deployment settled.

Keep the exact input of `--review-window all`. For each launch save the
**whole** `observation` as `baseline.json` beside `LAUNCH.json`, with the
launch's `preflightSHA256` bound to those bytes. Retain the strict before
and after records, protected deployment, both close records, stock startup
and both archived locks. Use the same optional local download IDs throughout.
Review the original paths and SHA-256 values independently. Never replace
a historical failed receipt with a new one to qualify it.

Run from `tools/modding/vortex-agent`. Supply absolute paths to the actual
runtime workspace and each launch, in original window order. Feed a private
UTF-8 JSON packet on stdin, at most 48 MiB, and pass its exact SHA-256.

```text
node tracked-switch-review.mjs scope INPUT_SHA256 RUNTIME LAUNCH_1 [LAUNCH_2 ...]
node tracked-switch-review.mjs verify REVIEW_SHA256 RUNTIME LAUNCH_1 [LAUNCH_2 ...]
```

The standard `scope` packet has six fields.

| Field | Source |
| --- | --- |
| `batchText`, `batchSHA256` | Exact original batch JSON text and its SHA-256. Keep nested payload text unmodified. |
| `initialStateSHA256` | Protected state digest from the first approved observation. |
| `requestPrefix` | Fresh [switch prefix](NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions) without the reserved `-undo` suffix. |
| `current` | Fresh `context`, `state`, `stateSHA256` and `deploymentManifestSHA256` after settlement. Use the same `read_collection_release_state` projection as the original observation. Hash UTF-8 `JSON.stringify(state)` with the returned key order. |
| `pins` | One object per launch with `launchSHA256`, `stockSHA256`, `readbackSHA256`, `deploymentSHA256` and `completeSHA256`. |

Pin `LAUNCH.json`, then `restore/stock-start-observed.json`,
`restore/PERSISTED-READBACK.json` and `restore/PROTECTED-DEPLOYMENT-READBACK.json`.
The fifth pin covers `COMPLETE.json` under the runtime's
`local-state/vortex-agent-build/tracked-owners-settled-<sessionId>`.
The reader checks the actual lock files, intents and results. The historical
count report alone cannot qualify a switch.

For a fully released 2.12 window with a [late stock observation](TRACKED-NEXUS-HELPER-REVIEW.md#observe-an-already-spawned-stock-process),
set `late: true` only on that window's pin object. Use the SHA-256 of
`restore/stock-start-late.json` for `stockSHA256`. Keep all four other pins.
Omit `late` on ordinary windows. The review rechecks the intent and spawn,
requires strict persisted and deployment evidence, and verifies both lock
archive intents occurred at or after the late observation. A missing
`COMPLETE.json`, an exceptional settlement or an interrupted recovery cannot
use this route. The result is a review, with no permission to change flags
or deploy.

1. Require `review_required`. Save `scopeSHA256` and `pairs`. Pass the
   returned `lifecycle` arguments to `read_mod_lifecycle` and `preview`
   arguments to `read_installed_switch_plan`. When optional fingerprints
   were used, retain them in `current`. For the switch's `before` use a
   fresh **standard** release read matching `lifecycle.expectedStateSHA256`.
2. Follow the [independent switch and disk checks](NO-RESTART-WORKFLOW.md#switch-installed-cyberpunk-versions).
   Retain the `packet` and `priorProof` from `captureSwitchReview`. Build
   the `verify` input from the complete scope packet, adding `scopeSHA256`,
   `packet` and `adapterPreview` (the entire native preview).
3. Review only a `review_required` result. Compare `rollbackProofSHA256`
   with the digest of `priorProof` and retain it before using the separate
   plan preflight. The command checks every staged destination, size, hash
   and recorded file identity against the selected launch, including patched
   output. For previously deployed files it checks owner, path, size and
   hash across every window. Large numeric file IDs in historical JSON can
   be rounded. Rely on current independent hardlink and file checks.

A conflict returns `held` without a plan and exit code 2. Invalid or
inconsistent evidence returns exit code 1. Partial settlement, unresolved
drift, historical counts that disagree, changes between windows and unapproved
renderers require separate review. These are point-in-time comparisons.
They cannot attest to the current absence of locks or authorize any write.
Check current host health, receipts and file generations again at execution.
Do not rerun an install to reconstruct evidence.

### Review a recovered batch

Use this variant for one registration batch (versions 1–4) interrupted
after the renderer registered an owner but before the controller received
the acknowledgement. Keep the original batch and initial state. Never
replace a missing completion with a synthetic success.

1. Preserve the private captures from
   [the stock return](TRACKED-NEXUS-HELPER-REVIEW.md#review-an-interrupted-update-after-a-verified-worker-exit).
   Add a seventh field, `recovery`, to both stdin packets. Use the helper
   below to split each complete document into bounded JSON strings.
   Keep the original key order and store the private data outside Git.

   ```js
   import {encodeSwitchRecovery} from './tracked-switch-review.mjs'
   const {prior, current} = observed.workflow.returnReview.facts
   const recovery = encodeSwitchRecovery({candidate: prior.capture, stock: current.capture})
   ```

   The reader checks the candidate and stock documents independently.
   Each before and after state has a limit of 2 million JSON tokens.
   The remaining fields share a separate 2 million token limit. The
   complete document may use at most 4 million tokens when both states
   are present. The same accounting applies to the current and pre-switch
   states in `verify`. A single state still shares 2 million tokens with
   its surrounding fields. The maximum depth is 64 and the entire stdin
   packet must fit in 48 MiB. The SDK also accepts both objects directly.
   Large unframed captures can reach `TRACKED_SWITCH_LIMIT` on stdin.
2. Pass the original launch first. Use `launchSHA256`, `returnSHA256`,
   `bindingSHA256` and `settledSHA256` for `pins[0]` from the verified
   [two-lock settlement](TRACKED-NEXUS-HELPER-REVIEW.md#recover-both-locks-with-the-trusted-launcher).
   This requires version 2 of `INTERRUPTED.json`, the retained startup
   and exit log, and the original stock-to-candidate close records.
3. For `review_required`, retain `nextInputSHA256`, `nextObservationSHA256`
   and `nextDraftSHA256` from that same `next.summary` in `pins[0]`. The
   separately approved second launch must cover exactly the untouched
   downloads. Keep its `UPDATE-REVIEW.json` and full observation. After
   normal return and complete settlement, pass this second launch with
   the five standard pins in `pins[1]`. For `no_remaining_rows`, omit
   all three next-window hashes and the second launch and pins.
4. Require the complete list of pairs. `history[0].windowCompleted`
   stays false. `registeredDisabled` includes the owner confirmed from
   both captures. `released` excludes the lost acknowledgement. The
   independent disk check must still match the physical file IDs and
   link counts recorded during recovery.

An open lock, a changed profile, a different stock session between
windows, a reordered remainder or an incomplete second window stops
the review. Scope and verification never install, enable or deploy.

## Reconcile a hold

For version 3 or 4, a separate read-only comparison covers exactly one
released owner with the seven additional fields, one sealed command without
dispatch and an untouched suffix. Preserve `TRACKED_REMAINING_OWNER_PREFIX`
and the original conflict. Use
[compareEnrichedUpdatePrefix](../tools/modding/vortex-agent/tracked-remaining-review.mjs)
with the recovery packet, report and owner fingerprints. Pin the complete
comparison as SHA-256 of UTF-8 `JSON.stringify(comparison)`. Pass
`{packet, report, fingerprints, comparisonSHA256}` to
`captureEnrichedUpdatePrefix(read, input, pin, verifySession)`. The session
check must throw on failure or return a boolean. It runs before and after
the transport reads. After independently approved quarantine and stock
return, keep the same pin as `enrichedPrefix` for
`captureQuarantinedUpdatePrefix`. Only after separate verified settlement
can `deriveRemainingReview` and `reviewRemainingBatch` use that pin to
prepare an unapproved draft excluding the installed owner. Do not dispatch
the old command or change its launch document.

* For a partial registration, keep the original intent and call the existing
  [ledger and marker readers](TRACKED-NEXUS-HELPER-REVIEW.md#selected-archive-markers-in-large-inventories).
  If the renderer sealed the registration but the controller lost confirmation,
  [compare the two observations](TRACKED-NEXUS-HELPER-REVIEW.md#compare-a-sealed-registration-after-lost-confirmation).
  Keep the operation held. Never retry the command. Only an independently
  [verified worker exit, stock return and archived interruption](TRACKED-NEXUS-HELPER-REVIEW.md#review-an-interrupted-update-after-a-verified-worker-exit)
  can supply a fresh review for the untouched suffix after a sealed registration.
  The trusted launcher calls `captureInterruptedCheckpoint` before normal
  close. After independently verified stock startup, pass both captures,
  the checkpoint and the exit proof as `returnReview` to the recovery SDK.
  Review the return hash before approving publication. Keep the original
  locks in place. On loss of the reply, check the exact retained hash.
  On that stock host use [`recoverInterruptedSession`](TRACKED-NEXUS-HELPER-REVIEW.md#recover-both-locks-with-the-trusted-launcher)
  with the original physical capture. Retain the first binding digest and
  review each interrupted position before approving archival. Keep private
  data separate from the summary. A new draft needs separate approval.
* For a pre-dispatch interruption, after the [partial settlement checks](TRACKED-NEXUS-HELPER-REVIEW.md#prepare-a-new-review-after-partial-settlement),
  `reviewRemainingBatch` can prepare a fresh proposal for a legacy plain ZIP
  batch or a single reviewed ZIP and RAR5 window. It excludes released owners
  and checks retained files, disk and original archive generations again.
  A split patch group needs fresh compiler output for the remaining rows.
  The reader cannot retry, move files, unlock an operation or issue approval.
* To examine changes in local downloads, select 1–32 exact existing own ZIP
  download IDs at preflight. Use the same ordered IDs in
  `read_collection_release_state({gameId, profileId, localDownloadIds})`
  before and after each transition. This optional projection requires the
  updated adapter. Keep the unextended snapshot for `read_mod_lifecycle`,
  which uses the ordinary state digest.
* Run `node owner-review.mjs metadata INPUT_SHA256` with stdin fields
  `plan`, `before`, `after`, `downloadMarkers`, `archiveProofText`,
  `archiveProofSHA256`, `rendererLog` and `localInstalls`. Supply the launch
  plan, paired snapshots, selected marker observations, independently pinned
  archive report, scoped renderer lookup lines and one original
  `reconcile_operation` result per changed local install. Each archive proof
  row needs `id`, `owner`, `before`, `after`, `sha256`, `md5`, `files` and
  an empty `differences` array. The operator must verify log provenance and
  the time window. Only a change to the existing negative lookup cache expiry
  alone is classified as metadata. An altered source, missing prior fingerprint,
  unexplained field or uncertain receipt remains held. The original strict
  refusal stands. No interlock is removed.

* If the strict comparison rejects the **first** negative lookup after a
  complete plain ZIP registration, use the [first-cache review](#first-negative-lookup)
  below. Keep the refusal and the original snapshots. Do not replay the install.

For a stock close that lacked the final DuckDB log record, review the
unchanged original ledger and independent later stock capture. This requires
a distinct proposed session and no evidence that the candidate started.

```text
node tracked-prestart-review.mjs --check ABS_INTENT ABS_HOLD HOLD_SHA256 ABS_STOCK_CAPTURE STOCK_SHA256 ABS_NEXT_REVIEW NEXT_REVIEW_SHA256
```

For a fully dispatched and verified return, count the actual disabled owners
and files from the original ledger. Use the SHA-256 of the launch, then of
`restore/stock-start-observed.json`, `restore/PERSISTED-READBACK.json` and
`restore/PROTECTED-DEPLOYMENT-READBACK.json`, in that order.

```text
node tracked-window-counts.mjs ABS_LAUNCH LAUNCH_SHA256 STOCK_START_SHA256 PERSISTED_SHA256 DEPLOYMENT_SHA256
```

The timing intervals include any waits between recorded events. These two
commands produce historical evidence only. They neither certify a missing
shutdown event nor start a process, settle locks or rewrite old receipts.
Retain the original refusal and reconcile disk state separately.

### First negative lookup

On Vortex 2.12.0, an existing local ZIP may acquire an empty Nexus lookup
result while a new owner is being registered. Use this review only for
`tracked-owner-launch/1` ZIP rows after `TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED`.
For example, two newly installed originals and thirteen older local archives
need two new installed markers and thirteen original local install receipts.
Do not install any of them again.

1. Keep the approved plan, baseline, first refusal and complete release
   observations. Pin the exact candidate renderer lookup lines locally. Use
   the same lines after returning to stock. The operator verifies their origin.
   The paired window checks the event times against renderer creation and
   the candidate close intent. Never publish private input packets.
2. In the trusted controller, collect [selected markers](TRACKED-NEXUS-HELPER-REVIEW.md#selected-archive-markers-in-large-inventories)
   and call the [read-only capture](../tools/modding/vortex-agent/tracked-initial-cache-capture.mjs)
   once per host. Supply an authenticated read function and the original
   `install_local_archive` request IDs for the changed ZIPs only.

   ```js
   const {input, comparison} = await captureInitialCacheRegistration(read, {
     plan, before, after, downloadMarkers, rendererLog, requestIds
   });
   ```

   Each capture uses the native process census and listener owner before and
   after the reads. It checks the active roots and snapshots, reads the current
   cleanup inventory, reconciles each receipt and checks the managed ZIP and
   staged files twice. Retain the private input independently. To reproduce the
   comparison offline, pipe its exact JSON bytes into
   `node owner-review.mjs initial-cache INPUT_SHA256`. This uses the metadata
   fields above plus `inventory` and the captured `host`. Offline review reads no disk paths from
   stdin and cannot independently attest to file contents.
3. Save each host's own comparison in its candidate or stock readback
   alongside the usual staging proofs. The host bindings differ. Each main
   PID and creation time must match its recorded startup and snapshot.
   The candidate listener must match the renderer in the window intent.
   Never copy a capture across the restart. Preserve existing receipts.
   Use [inspectInitialCacheWindowEvidence](../tools/modding/vortex-agent/tracked-window-counts.mjs)
   with the ordinary count pins and `{candidate: candidateInput, stock: stockInput}`.
   It recomputes both comparisons, checks the complete ledger and protected
   deployment, and reports `initialCaches` separately from `installedDisabled`.
   Call the returned `revalidate()` before relying on the result.

The renderer must reproduce the exact earlier record digest from empty
`modInfo` or the sole source `unknown`. If preflight selected local download
fingerprints, keep that selection on both sides. It must include every changed
local ZIP. A partial selection stays held with `TRACKED_DRIFT_LOCAL_SELECTION`.
Do not drop the selection or rewrite the baseline. A missing receipt, a shared archive,
a different owner, any positive Nexus identity, an unexplained difference,
a mixed expiry refresh or more than 32 changed records keeps the operation
held. A single capture cannot replace a missing candidate observation.
The result is evidence only. It never grants lock removal, activation,
deployment or retry authority.

### Archive a confirmed first-cache change

Use the private Windows [archive controller](../tools/modding/vortex-agent/tracked-interrupted-archive.mjs)
only under exclusive ownership of the original window. It needs the running
stock renderer, a paged adapter, auto-deploy off and both independent observations
above. Keep the original refusal and the two private input packets. A return to
stock must already be complete. This controller cannot close or start Vortex.

1. Independently verify the approved launch, interpreter, current source and
   workspace. Set `NEXUS_WORKSPACE` to that runtime before importing the SDK.
   Never take the executable or authorization from an untrusted request.
2. Use the same `pins` and `pair` as for the count check. Include `late: true`
   only for a separately verified late stock observation. Supply the original
   **download_nexus** request IDs in plan order. The controller reads the
   **install_local_archive** request IDs separately from the stock packet.
   For two new downloads and fourteen prior ZIPs, expect two IDs in
   `requestIds`, fourteen in `pair.stock.localInstalls`.
3. Supply the independent deployment records in manifest order with
   `game`, `stage`, exact string `nodeId` (device and inode separated by a colon),
   `links`, `bytes` and `sha256`. Do not rebuild identities from rounded JSON numbers.
   Preview without moving locks.

```js
import {archiveInitialCacheWindow} from './tracked-interrupted-archive.mjs';
const source = {...pins, approvedPlan, requestIds};
const preview = await archiveInitialCacheWindow(source, pair, physical);
```

Check that `preview.status` is `archive_review_required`. In `preview.summary`,
verify `installedDisabled`, `initialCaches`, `strictCode`, `movedLanes` and
`confirmedLanes`. Save `archiveSHA256` and `bindingSHA256` from that summary
outside the ledger. Only a separate archive authorization for that exact
preview permits this second call with the **previously reviewed** hashes.

```js
const result = await archiveInitialCacheWindow(source, pair, physical, {
  approval: approvedArchiveSHA256, bindingSHA256: approvedBindingSHA256,
});
```

The controller checks the stock host, original archives, owners, local ZIPs,
staging and hardlinks before each step. It archives the native-dialog lock
first, then the ordinary lock. A verified `initial_cache_settled` preserves
the strict refusal in `INITIAL-CACHE.json` in the session's settlement directory.
It cannot substitute for `COMPLETE.json` in a strict switch review.

After a lost response, use only `{bindingSHA256: approvedBindingSHA256}`
to inspect the same window while the original stock host is still running.
The controller checks for changed locks, interlocks and settlement files
again after reading Vortex. A confirmed terminal result requires no more
writes. Two moved lanes with one confirmation means both locks are already
archived. A fresh approval records the missing result and terminal receipt
without moving either lock again. A partial move requires a new preview and approval for the remaining
position. An intent without a proven move stays held (`MOVE_UNCERTAIN`).
Never replay registration, delete receipts or remove a lock by hand.
