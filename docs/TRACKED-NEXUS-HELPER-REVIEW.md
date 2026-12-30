# Review a helper for tracked Nexus originals

This is a task-owned preparation/review procedure, not an installer or activation approval.
For a new download on stock 2.12.0, use the resident [ZIP](#install-a-new-tracked-zip)
or [RAR5](#install-a-new-tracked-rar5) installer
when the loaded adapter provides it. For several downloads,
[review the whole batch](#install-several-new-tracked-downloads) first.
Updates and replacements remain separate.
The automated
[single-own-package preparer](NATIVE-HELPER-PREPARATION.md) does not support a
multi-Nexus template; do not remove its admission checks to make one pass.
No helper is installed, materialized, restarted or invoked by this procedure.

## Supported offline preparation

`prepare-tracked-nexus.mjs` recognizes one source-pinned multi-Nexus template
family and one read-capture family listed in `tracked-nexus-template.json`.
Unknown source/module hashes fail. Output is restricted to a new directory below
this source checkout's ignored `local-state/`; its parent must already exist.
It copies code only, never archives, old baselines, controls or approvals.
The three historical preference/scope/settlement reference policies are replaced
unconditionally by maintained owner modules. Preparation reads those owner bytes
directly; their runtime pins and copy-map order remain enforced. Other referenced
source inputs still require their exact catalog hashes.

First review a held plan: 1 to 4 unique exact Nexus mod/file pairs, versions, bytes
and SHA-256 values. Actual tracked/provider/type/flag/payload/baseline bindings
remain null. Pin the plan's raw SHA-256. Then run from the tools repository:

```powershell
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs --reference 'C:/Task/reviewed-multi-reference' --plan 'C:/Task/UNBOUND-TEMPLATE.json' --plan-sha256 REVIEWED_PLAN_SHA --output 'C:/Tools/local-state/new-tracked-kit'
# Add --apply to create the reviewed held output.
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs verify 'C:/Tools/local-state/new-tracked-kit'
```

The generated code integrates maintained settlement with durable per-item event
receipts, exact type/download pins and a post-settlement flag check. It uses
generation-checked physical hashing, retains effect-phase guards and simulations,
and removes the unused private-overlay policy. Move Your Way preference checks
compare the fresh captured values; they do not force the old two/two values.
Native target identity is projected from the pinned map key, while a conflicting
stored ID is rejected. No completed helper is modified.
At startup, the generated installer checks the baseline against the reviewed
batch size and scope policy, including unique download and native target IDs.
The pinned reference's original two-package limit is not retained.
Reviewed configuration files have an 8 MiB read limit to accommodate protected
collection inventories; source modules and other kit inputs remain limited to
1 MiB. Baseline files retain their separate 64 MiB limit.

Generate the read-only capture code from its separately pinned source family:

```powershell
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs capture --reference 'C:/Task/reviewed-capture-reference' --install-kit 'C:/Tools/local-state/new-tracked-kit' --output 'C:/Tools/local-state/new-capture-kit'
# Review the plan, then repeat with --apply.
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs capture-verify 'C:/Tools/local-state/new-capture-kit'
```

Capture code preserves the admitted native metadata/previous-provider selection,
all-game mod/profile digests, complete stages and protected disk/preferences
checks. The timestamp policy is copied/pinned locally rather than loaded from a
historical task path; an old task-specific diagnostic is removed. The family
remains scoped to Cyberpunk. With no profile argument, it retains its historical
`ptndev1016` restriction. To prepare for another exact current profile, add
`--profile-id CURRENT_PROFILE_ID` to the capture preparation command. The opaque
ID is pinned into both the new kit contract and generated native context guard;
materialization must match the same ID. No profile is selected or switched.
Existing kits cannot be retargeted by editing their bound health/configuration.
A new kit is required; old contracts without a target field remain DEV-only.
Malformed profile IDs refuse rather than silently falling back to the default.
Returned `missingBindings` lists fresh inputs still required.
Preparing this code does not perform a capture or verify live freshness.
Selecting a profile is code/configuration binding only. It does not establish
source admission for the current host, approve a native caller/version choice,
prove profile transfers or authorize installation. Complete the same disk,
all-profile, protected-owner and fresh host/materializer gates below.

An own published Collection Patches original uses a **separate one-item Nexus
batch**, with `ownStableCPIncluded=true`, a source commit and own-source proof
SHA. It cannot be mixed into the four-original batch. Reuse its tracked original
archive, never import another local ZIP. Capture its baseline again after the
first batch's native operations are independently reconciled and verified.

## Prepare the bounded review packet

Use a new inactive task directory. Retain completed/attempted helpers, receipts
and interlocks unchanged. Keep activation held and actual baseline binding false
until a new coordinated capture is available. Historical profiles, provider
counts, package lists and settings inventories are references, not current proof.

For every item, include the exact Nexus game/mod/file IDs, selected variant and
version, official archive bytes/SHA-256, tracked download ID, payload projection,
expected native target and previous-provider IDs, intended native type/flags,
rules/overrides transfer evidence and source-admission pins. Reuse the existing
finished download: no reimport, archive copy or substitute acquisition.

After the exclusive Vortex window returns, capture fresh active context, root
paths/filesystem identities, complete stage/provider inventory, all profiles,
deployed owners/bytes/hardlinks and all protected preferences/drafts. Inspect
same-ID replacement, existing same-file providers, patched/DEV owners, userdata
and other-profile users before accepting any item. Do not infer these fields
from package size or a matching display name.

## Review and adapt the caller

The tooling owner reviews the exact entrypoint, all runtime dependencies and
source pins. Freeze one explicit batch allowlist; review its package count,
duplicate handling, scope pins and forbidden own-build items together. A copied
two-item helper or a three-item comment is not a reviewed four-item workflow.
Include every required policy JSON and module; copied `.cjs` files alone may
omit required inputs such as `scope-pins.json`.

Use the maintained `install-settlement.cjs` directly, with one exact expectation
per sequential native operation. Native mod IDs can contain spaces; they are
not download UUIDs. Pin `id`, `archiveId`, `installationPath`, `type`, payload
bytes, expected enabled flag and old IDs that must be explicitly disabled.
Project only the record selected by the pinned map key and the required flags;
do not adopt an identity from a different observed record. Supply the full
reviewed operational guard and a synchronous durable receipt writer. Reject
identity drift and stop later items after an uncertain outcome.

The old settlement module's `observe`/`flagsReady` exports are not exports of
the maintained observer or its single-own compatibility shim. The generated
Nexus kit uses its own maintained `wait`/`flagsReady` compatibility entry;
it retains the exact post-settlement flag recheck. Do not substitute the own
shim or assume a fulfilled native callback proves transfer. Keep the
earlier accepted items' records, staged payloads and profile transfers protected
through every subsequent item. Native version choice can transfer enablement
despite `allowAutoEnable:false`; this requires its own exact reviewed plan.

If adopting `physical-proof.cjs`, retain ancestry/containment checks and scope
its generation cache to the reviewed checkpoint. Preserve its invalidation at
effect boundaries. Remove duplicate `app.asar` hashes only when the same guard
pass already verifies the exact required pin; checks at different effect phases
are not interchangeable. Full guard/poller costs remain separate follow-ups.

## Gate materialization separately

The single-own preparer's `verify DIR --materialization` belongs only to its
own kit; do not fabricate that manifest to bless a different entrypoint. The
tracked-Nexus preparer has separate install/capture verifiers and requires an exact files-to-copy map, entrypoint/module and
config hashes, required policy/data files, frozen host/root approval and fresh
baseline/source/package admission. A held packet with null tracked/provider or
baseline fields is not install-ready. Source review does not grant native effects.

Both new kits contain an immutable control `COPY-MAP.prepared.json` and a complete
runtime graph. Use every runtime entry, including JSON policy data. Install kits
add `index.prepared.js` to `index.js`, `info.json`, `reviewed.json` and `frozen.json`;
capture kits use the same base without `frozen.json`. Reference source, kit manifests
and the control copy-map are not plugin entries. Current install/capture graphs
contain 20/9 runtime files, making their final copy maps 24/12 entries; derive
these counts from the kit rather than hardcoding an old host list.

Fresh binding must retain both the exact module pins and `helperSHA256`.
Prepare and review a new host/materializer, with a unique plugin path and the
current complete copy map; do not reuse the historical fixed map or host approvals.
The host must reject a wrong map **before** closing Vortex. Root materialization
creates/pins reviewed config (and install freeze data) before the host copies
anything. Null config/freeze pins are accepted only while those future files
are absent; existing files require exact SHA values. Plugin metadata must be
present and pinned for the final map check.

```powershell
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs capture-verify 'C:/Task/final-inactive-capture' --materialization
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs verify 'C:/Task/final-inactive-install' --materialization
```

These commands check held code/bindings/map contracts and retain
`activationGranted=false`. They do not approve a host script, execute source
admission, prove that the supplied baseline is current, or grant lifecycle effects.
Fresh root approval and actual native/disk guards remain mandatory. After a
successful read capture, review `BASELINE.json`, `STAGE-INVENTORY.json`,
`INSTALL-HELPER-BINDINGS.json`, metadata results and source admission before
binding installation; do not invent missing installer/type/transfer evidence.

## Review a stopped-host capture on official Vortex 2.11.0

Generate a fresh task-owned capture kit with `capture --host-version 2.11.0` and the exact profile ID. Its held `reviewed.prepared.json` binds
the exact profile, roots, tracked download, native temp path and node ID, source evidence and
independent disk baseline. The effective `reviewed.json` must be identical
except that `activationApproved` is true and `allActivationHold` is false.
Those flags arm only read capture. Keep `noEffects` true. Freeze the complete
`READY.prepared.json` map and bind the task-owned normal-close helper as
`host.prepared.ps1`. Reuse neither an old close attempt nor old source evidence.

Root reviews the actual loaded extensions and installed source for this exact
capture before generating `ROOT-CAPTURE-REVIEW.json`. Its schema is
`tracked-capture-host-review/1`. Set `readCaptureOnly` and
`nativeMetadataLookupApproved` to true. Set `installApproved` and
`updaterUpgradeAuthorized` to false. Include `expectedHostVersion` (2.11.0),
`expectedProfileId`, `issuedAtUTC`, `expiresAtUTC`, and the lowercase SHA-256 values
`readySHA256`, `preparedSHA256`, `effectiveSHA256`, `admissionSHA256` and
`hostManifestSHA256`. The latter pins `stock-vortex-2.11.0-admission.json`.
Bind `captureExpiresAtUTC` in both configs to the same `expiresAtUTC`. The
2.11.0 renderer checks this deadline before reading state or publishing proof.
The source admission uses `reviewedScope` set to
`read-only-tracked-capture-on-official-2.11.0`, records the reviewed disk
extension census and binds `captureEntrypointSHA256` and `captureBodySHA256`
to the final generated entrypoint and `capture.cjs`. Keep `installApproved`
and `activationGranted` false in the source admission.
Use UTC timestamps with `Z` and at most three fractional digits throughout
this packet. In PowerShell, use
`[DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)`.
Native `lookupModMeta` may query the metadata database and populate its cache
on a miss. The capture does not guarantee cache-only behavior.

Verify both contracts before closing Vortex:

```powershell
node tools/modding/vortex-agent/prepare-tracked-nexus.mjs capture-verify KIT --materialization
node tools/modding/vortex-agent/tracked-capture-host.mjs KIT ROOT_REVIEW_SHA256
```

The offline binder can assemble an unapproved packet from the observed
resident state, independent disk ledger and exact original archive:

```powershell
python -B tools/modding/vortex-agent/prepare-tracked-capture-bindings.py KIT NATIVE_OBSERVATION DISK_LEDGER ARCHIVE OUTPUT
```

The packet contains the physically verified extension and package pins, a
held config, and draft control/map files. It lists missing inputs without
generating a root review or an armed config. The native temp path can be overridden at host startup and must be observed directly. The resident
`read_native_host_activity` reports tools, mod activity, deployment/purge
and native temp identity when the loaded adapter advertises it. Unavailable
data remains unknown. Updating source on disk does not add the tool to an
already running bundle.
An empty activity sample can omit operations waiting for a native lock.
`shutdownPermit` remains false even when the sample is empty.

With a fresh exclusive window, follow [the authorized normal-close procedure](AUTHORIZED-RESTART.md)
and save its stopped-host receipt as `CLOSE-RESULT.json` in the same kit.
Bind `close` in the review to `mode`, the positive numeric `priorMainPid`, and
`priorMainCreationTime` as a decimal Windows FILETIME ticks string. The mode is
`verified-manual-normal-close` or `reviewed-native-normal-close`. After exit,
the reviewed observer emits schema `tracked-capture-close-result/1`, the same
three fields, `rootReviewSHA256`, `hostSHA256` from `READY.prepared.json`,
`observedAtUTC`, `allVortexProcessesExited: true` and `forceUsed: false`. The
observation must be inside the approved window and no later than the current
time. Review the observer's receipt output before coordinating this close.
Keep the receipt from the original close attempt for reconciliation.
After every Vortex process and the game have exited, hash the exact receipt
and use the stopped-host materializer:

```powershell
python -B tools/modding/vortex-agent/tracked-capture-materialize.py KIT ROOT_REVIEW_SHA256 CLOSE_RESULT_SHA256
```

The materializer hashes every source, stages outside `plugins`, rechecks the
review and stopped state, and publishes one previously absent extension.
It leaves the attempt and any partial staging in place after an error for
reconciliation. It does not restart Vortex. Root starts the reviewed executable
normally after inspecting the result, then verifies the capture receipts and
compares the loaded extension census, all profile flags and protected proof.
Check `completed.json` against the SHA-256 of `CAPTURE-ATTEMPT.json` and every
listed evidence file. The configuration digest in these receipts describes the
parsed configuration. The root review separately pins the raw `reviewed.json`
bytes. Reconcile any attempt or partial evidence without a valid completion
receipt before preparing another generation. A metadata lookup may already
have populated the cache.
The install helper stays held until the actual previous provider and disabled
new-owner path have been reviewed separately.

For a separate disabled owner, require the captured native selector to return
no previous record or one that is disabled in the active profile. Keep the
active DEV provider and other profiles pinned. Review the exact target ID and
staging path for absence, and require no dependency that would need `Ignore`.
During installation use only the reviewed version choice for the active profile.
The callback must settle on the exact new record, staged payload and disabled
state with the previous provider preserved. A capture receipt establishes the
inputs to this review. A verified install receipt and independent readback
establish the resulting owner.

An exact-version dependency can still block a side-by-side installation.
Stock Vortex 2.11.0 checks matching `requires` rules on installed records for
the game before offering the previous-version choice. This includes disabled
collection roots and skips only the source root of the current install.
The stock Ignore response changes the old rules globally. There is no qualified
route in this helper for retaining those rules while adding a newer Nexus
version. A profile clone shares the roots and rules. Qualify a separate native
side-by-side contract against these exact dependencies before admitting it.

Local tests:

```powershell
node --test tools/modding/vortex-agent/tracked-nexus.test.mjs
```

Set `VORTEX_TRACKED_REFERENCE` and `VORTEX_TRACKED_CAPTURE_REFERENCE` to the exact
reviewed source-family directories to include the real-template integration
case. Without the private reference, that case is explicitly skipped; the pure
policy/settlement/preference tests remain portable. Release verification must
run the integration case with both inputs, including inert-entrypoint execution,
dependency closure and map refusals. No test loads a live Vortex extension.

Run focused observer tests, reviewed generated-template tests, inert-entrypoint
tests, scope/duplicate/collision refusal cases and exact copy-map/freeze tests.
Exercise distinct per-item IDs and a later failure without replaying earlier
items. Run all required protected-stage, settings, dependency and transfer tests.
Do not repeat unrelated source suites merely to activate an unchanged package.

After separately authorized execution, require exact callback/native identity,
complete staged byte proof and preservation of protected state. Reconcile a
timeout before retrying anything. Deployment, independent owner/byte/hardlink
proof, helper retirement and gameplay acceptance remain separate boundaries.

## Resident tracked-original proof

`read_tracked_nexus_original` takes the active Cyberpunk game/profile and
filesystem pins, one finished download ID, exact Nexus mod/file IDs, archive
size, and an independently known SHA-256. It requires the canonical Nexus
source marker and IDs, verifies the physical file under the tracked download
root, and compares SHA-256 and any stored Vortex MD5 against the opened file.
The result preserves exact operational pins for the next review.

The `format` field identifies the header of a ZIP, 7z, RAR4 or RAR5 archive.
The reported MD5 is computed from the same file stream. The
`trackedMD5Verified` flag confirms a match against the native record when it
has an MD5. Header recognition is archive identity evidence. Payload contents,
CRC, encryption and installer behavior require separate verification.
`archivePayloadVerified`, `installSupported` and `nativeEffects` are false.

## Install several new tracked downloads

Use this route on stock Vortex 2.12.0 for **2–8 new Cyberpunk mods** already
in Downloads. Each must independently qualify for the [ZIP](#install-a-new-tracked-zip)
or [RAR5](#install-a-new-tracked-rar5) route. The two formats can share a plan.
Allow at most 64 MiB per archive and 256 MiB total in Downloads. The individual
unpacked limits still apply. Keep replacements, patches, existing owners,
interactive installers and activation out of this plan.

1. Check the loaded adapter for `read_tracked_nexus_batch_plan` and both
   single-archive read/write pairs. The client must support version 2 plans.
   If a command or compatible schema is missing, stop before any install.
2. Call `read_tracked_nexus_batch_plan` with `{ "context": CONTEXT, "sources": SOURCES }`.
   Copy only `gameId`, `profileId`, `gamePath`, `stagingPath`, `downloadPath`
   and `filesystemIds` from fresh health into `context`. Keep `sources` in the
   desired order. Each row has exactly these fields.

   | Field | Value |
   | --- | --- |
   | `operation` | `install_tracked_nexus_zip` or `install_tracked_nexus_rar5` |
   | `requestId` | Unique operation ID, 8–80 letters, digits, underscores or hyphens |
   | `downloadId` | Exact finished Vortex download |
   | `nexusModId`, `nexusFileId` | Positive integers from the verified original |
   | `size`, `sha256` | Exact byte count and lowercase SHA-256 |

3. Review the returned owner names, order, IDs, source hashes and context.
   Preserve the entire plan, including `initialStateSHA256`, `deploy: null`
   and each step's `sourceSHA256` and `archiveGenerationSHA256`. Pass it
   unchanged to `run_mod_plan` for offline validation and save the `planId`. Call `preflight_mod_plan` with the same
   plan to check the running host, all sources, conflicts and unused IDs.
4. Only for an authorized install, call `run_mod_plan` once with
   `{ "plan": PLAN, "apply": true }`. The client repeats the review and
   records each intent before it calls the stock installer. New mods stay
   disabled. Check all original receipts and the staged files before
   separately authorizing enablement and deployment.

The read checks all proposed paths in a shared pass over game, manifest and
staging. A file cannot shadow another file or directory. Names, Nexus pages,
archives, existing owners, references in other games and capacity limits are
checked before starting. A code such as `TRACKED_BATCH_2_PACKAGE_PIN_MISMATCH`
identifies the second source without exposing its path.

Every write reopens the original, checks its own paths again and requires
the precise state established by the previous confirmation. The client
rechecks the preceding owner before advancing and all owners before finishing.
Each step's completion receipt includes the original file generation and the
new state digest. The journal binds the generation to the original plan,
even if the caller loses the response. Single-install writes retain their
existing digest and arguments. Single ZIP and RAR5 plan reads additionally
return `sourceSHA256`, `archiveGenerationSHA256` and `stateSHA256`. These pins
allow a final single item to be verified against its original batch review.

A stopped plan can leave mods installed. Use [plan status](NO-RESTART-WORKFLOW.md#inspect-a-plan-after-a-disconnect)
and `reconcile_operation` for each original request. Keep the journal and
inspect missing acknowledgements, failures and interlocks. A historical
`adapter_completed` only describes that operation's receipt. Check the
current `trackedInstall` flags, including `generationVerified`, and actual
files. `trackedStateMatchesCompletion` compares the current protected state
with **that step** and normally becomes false on earlier steps as the batch
advances. Never replay a batch, issue replacement IDs for an uncertain step,
activate a partial result or infer a rollback.

For a stopped version 2 batch, [review remaining work](NO-RESTART-WORKFLOW.md#review-the-untouched-part-of-a-stopped-batch)
to obtain a separate plan for the exact final 1–7 untouched steps. The
`remainingOf` field binds the parent plan ID, events and exact attempted
operations with their terminal receipts. A lost reply can qualify only with
a verified original completion. Every earlier owner must still be disabled
and match its archive, generation and staged bytes. The last confirmed state
must match the current state. The client checks the remaining request IDs
and earlier owners again before each write. Changes during observation can
still cause a hold. Installation and deployment remain separate.

## Install a new tracked RAR5

Use `read_tracked_nexus_rar5_plan` and `install_tracked_nexus_rar5` only
when both are advertised by the running adapter. Version 0.26.0 lacks these
operations. The [ZIP procedure](#install-a-new-tracked-zip) below lists the
same eleven input fields, owner and conflict checks, supported payloads,
document limits and recovery steps. Use the RAR5 pair for both calls.
The review digest and acknowledgement are specific to the format.

1. With the game closed, refresh `health` and pin the existing finished
   download. Check stock Vortex 2.12.0 and an idle, clean deployment state.
2. Request the RAR5 plan, verify the expected source and counts, then add
   its `modId` and `reviewSHA256` and one fresh `requestId` to the same inputs.
   Submit the RAR5 install once. Keep the original in Downloads.
3. [Reconcile](#recover-without-a-second-install) that request. Confirm the
   new owner is disabled and the archive and staging proofs still hold.
   Activation, deployment and restoring an earlier deployment are separate
   authorized steps. No existing owner may be replaced by this route.

### RAR5 format checks

The [RAR5 header format](https://www.rarlab.com/technote.htm) permits
several optional features. This route accepts single-volume, non-solid
Windows or Unix archives with regular files, bounded directories and a CRC
for every file. Limits are 64 MiB per archive and per file, 256 MiB expanded
and 2,048 file and directory records. It checks header CRCs and sizes,
supports ordinary timestamps and verifies each cached Quick Open header
against its original bytes. It refuses RAR4, encryption, links, split data,
unknown fields, missing CRCs, solid encoding and unsupported dictionaries.
A different format or a rejected layout requires its own review.

The adapter compares raw names, types, sizes, order and CRCs with the
listing from the pinned 2.12 decoder. It then verifies the decoded stream,
builds the stock file list and checks staged SHA-256 values. Names and
member hashes never come from the caller. A decoder error or incomplete
cleanup stops the plan. The older `read_tracked_nexus_install_readiness`
and separate side-by-side renderer retain their original RAR restrictions.

## Install a new tracked ZIP

This operation uses a finished Cyberpunk 2077 Nexus download already tracked
by official Vortex 2.12.0. It uses the running adapter and the stock file
list installer. The original archive stays in Downloads with its Nexus IDs.
The installer receives a list derived from the verified ZIP. Callers cannot
supply paths to extract, a custom installer, patches, or replacement options.

1. Check the loaded adapter with `tools/list`. Require both
   `read_tracked_nexus_zip_plan` and `install_tracked_nexus_zip`. The shipped
   0.26.0 adapter lacks both commands. Updating a client alone cannot add
   them to the host. The bridge checks both tools before writing. It stops
   on a partial listing, duplicate name, changed read/write role or missing
   or incompatible required input. The legacy `health.installSupported`
   field applies to `install_download` only.
2. Close the game and coordinate exclusive use of Vortex. Require an idle
   host with no pending deployment or prompts. Capture `gameId`, `profileId`,
   `gamePath`, `stagingPath`, `downloadPath` and the complete `filesystemIds`
   object from fresh `health`. Add `downloadId`, numeric `nexusModId` and
   `nexusFileId`, archive byte count `size` and independently verified lowercase
   `sha256`. Call `read_tracked_nexus_zip_plan` with these eleven fields.
3. Review the intended owner, archive, staged and document counts. Pass the
   same eleven fields plus the returned `modId` and `reviewSHA256` and one
   new durable `requestId` to `install_tracked_nexus_zip` once. The request
   is rechecked against current state immediately before native dispatch.
4. Require the exact completion and `enabled: false`. Use
   `reconcile_operation` with the original `requestId` before activation and
   whenever a response is missing. Require `terminalOperationVerified`, a
   matching completion, no failure or interlock, and `trackedInstall` flags
   `installed`, `disabled`, `archiveVerified`, `soleOwnerVerified` and
   `stagedBytesVerified`. These describe the current installation. The
   receipt records the original outcome. Activation or a later deployment
   can change the current evidence.
5. For separately authorized activation, refresh context and conflict checks,
   require auto-deploy off, then use `set_mods_enabled` and `deploy_mods`
   with distinct request IDs. Verify the manifest, deployed bytes, owners and
   hardlinks independently. The disabled install never requests those steps.

### What the review checks

* A new owner only. Existing archive consumers in any game, an installed
  version from the same Nexus page, conflicting references, profile entries,
  duplicate archives or matching pending installs block the plan. A numeric
  Nexus pair alone does not identify a download across different games.
  `requireUnclaimed` belongs to `read_tracked_nexus_original`. The ZIP plan
  always checks all games internally. A client seeing
  `TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE` must keep that check required.
* ZIP only, at most 64 MiB compressed, 256 MiB unpacked and 4,096 entries.
  Stored and Deflate members must have consistent headers, sizes and CRCs.
  Supported regular files include FAT permission bits 0644, the FAT archive
  and non-indexed flags, and ordinary Unix and NTFS records. Links, encrypted
  members, extra fields, unsafe paths, ambiguous MD5 file-list keys and
  installer layouts are refused. SHA-256 covers the archive and each staged
  file. The stock list installer needs MD5 as its lookup key.
* Payloads are limited to scripts under `r6/scripts`, tweaks under
  `r6/tweaks`, input XML under `r6/input`, `.archive` and `.xl` files
  directly under `archive/pc/mod`, and supported scripts and data under the
  Cyber Engine Tweaks mods directory. Native binaries require separate review.
  Up to eight root text or Markdown documents, at most 1 MiB each, may have
  ReadMe, License, Licence, Changelog or Credits names. They count toward
  `archiveFiles` and `documentFiles` and stay in the original ZIP. The
  nonempty `payloadFilesVerified` count covers only the installation list.
* An existing game path, deployment entry or competing staged provider blocks
  the operation even for a disabled mod. Before the final receipt the adapter
  rechecks the disabled owner, every staged file, the download marker, paths,
  manifest, previous mods, rules, flags and other downloads.

### Recover without a second install

A changed plan or pre-effect refusal requires a fresh review after correcting
the cause. Check the failure receipt and absence of an interlock before using
a new ID. On a timeout, lost response, uncertain effect, or partial result,
read the original operation only. A matching folder alone cannot prove
completion. Keep the original receipts and any interlock for investigation.
Never send a second install to test whether the first one worked.

A second native callback before receipt publication blocks completion, even
during the final flush. Reconciliation can still identify an installed,
disabled owner if the archive disappears. In that case `archiveVerified` is
false and the response omits file counts. `soleOwnerVerified` requires the
verified archive and a scan of all games for other owners using that download
ID or MD5. A competing owner, uncertain profile flags or modified staged file
prevents `stagedBytesVerified` from becoming true. Stop before activation if
any required flag is missing or false. No observation authorizes a replay.

### Isolated verification

The stock [download handler](https://github.com/Nexus-Mods/Vortex/blob/a1de492abd5e1a6a93c3ff53fe042023e1537167/src/renderer/src/extensions/mod_management/eventHandlers.ts#L985-L1105)
passes the existing download, profile, `allowAutoEnable` and file list to
[InstallManager](https://github.com/Nexus-Mods/Vortex/blob/a1de492abd5e1a6a93c3ff53fe042023e1537167/src/renderer/src/extensions/mod_management/InstallManager.ts#L1464-L1969).
The [list installer](https://github.com/Nexus-Mods/Vortex/blob/a1de492abd5e1a6a93c3ff53fe042023e1537167/src/renderer/src/extensions/mod_management/listInstaller.tsx)
resolves the selected entries inside the original archive.

Run `node --test tools/modding/vortex-agent/tracked-zip-install.test.mjs`
for modeled refusals, ownership, context changes and interrupted responses.
The isolated native route also requires a short dedicated workspace, its own
compiled package, the pinned official executable and a verified support copy
from an earlier isolated fixture. Set both workspace variables to the test
workspace. From the repository root run

```powershell
$v = 'tools/modding/vortex-agent'
node "$v/native-fixture.mjs" --run --isolated-only --tracked-zip-probe --mcp-local-archive --with-existing-mod --host-version 2.12.0 --vortex-exe-sha256 $exeSha --support-extension $fixtureSupport --support-index-sha256 $supportSha
node "$v/native-fixture-verify.mjs" $fixtureRoot
```

For RAR5 replace `--tracked-zip-probe` with `--tracked-rar5-probe`.
Use a fresh isolated root for each format and the resulting root for
verification. The worker seeds one test
download with synthetic Nexus metadata before measurement. It proves one
dispatch, zero reimports, 34 staged scripts and one archive-only document,
separate enable/deploy, 34 hardlinks, disable/restore, original preservation
and post-exit checks. It does not test Nexus acquisition, a particular
third-party mod, a user's profile or gameplay.

For a mixed batch use `--tracked-batch-probe` instead of the single-format
switch. The isolated run exercises the session client, the compiled adapter,
two existing synthetic downloads, the original profile and the durable journal.
After the separate fixture setup, the batch checks for two disabled installs,
68 staged files, two documents retained in the archives, zero reimports and
zero deployments. A second apply attempt must stop before any RPC. Verify
the resulting directory with `native-fixture-verify.mjs` after process exit.

Use `--tracked-remainder-probe` separately to interrupt that mixed batch after
the ZIP confirmation. The verifier checks the original stopped journal, the
separate RAR5 plan, both original receipts, the exclusive parent reservation
and both replay refusals after exit. The stock 2.12.0 run uses synthetic
archives and a separate fixture profile.

Use [`--tracked-switch-probe`](../tools/modding/vortex-agent/README.md#verify-a-batch-and-version-switches-together)
to verify both installations followed by a guarded switch and its reversal
in one isolated renderer. This includes separate fixture preparation for
the previous versions. It does not test registering a second version while
a provider from the same Nexus page already exists.

### Measure the joint review

Run the optional benchmark in a fresh PowerShell process at the repository
root. It uses eight synthetic ZIPs, 500 real temporary staging directories
and a modeled Vortex API. After a warm-up it alternates the order of the
two methods for seven rounds and prints both sample series and medians
in milliseconds. The separate scan-count regression checks 16 reads of the
staging directory for eight single proposals and one for the joint proposal.
The benchmark excludes IPC, live host checks, installation and deployment.

```powershell
$env:VORTEX_BENCH_TRACKED_PLAN = '1'
node --test --test-name-pattern 'tracked proposal catalog benchmark' tools/modding/vortex-agent/tracked-zip-install.test.mjs
```

### Check the stock decoder

Run `tracked-rar5.test.mjs` alongside `tracked-zip-install.test.mjs`.
On Windows x64, set `VORTEX_TRACKED_RAR_DECODER_DIRECTORY` to the stock
2.12 decoder directory for those tests and `tracked-update-archive.test.mjs`.
The separate `native-tracked-rar-fixture.test.mjs` requires the historical
2.11 executable. Set `VORTEX_TRACKED_211_FIXTURE_DIRECTORY` to its pinned
directory when both suites run. Otherwise unset the 2.12 variable for the
historical suite. Only the historical test import redirects the directory.
The production module uses its fixed path and verifies both binary hashes.
`VORTEX_JINGUJI_RAR5_FIXTURE` optionally names a
separate verified copy for compressed member checks. That evidence covers
decoding, while the native installation probe uses a synthetic stored RAR5.

## Resident ZIP and previous-provider preflight

For an authorized payload inspection, `read_tracked_nexus_install_readiness`
takes the same active game, profile, path and filesystem pins, download ID,
Nexus mod and file IDs, size and SHA-256 as `read_tracked_nexus_original`.
Use it only where the project's source and archive rules permit inspection.
It requires an admitted stock host and a finished download. For Cyberpunk ZIPs stay
within the [local ZIP limits](STOCK-LOCAL-INSTALL.md), including the 64 MiB
archive cap. It verifies the original download, member CRCs and payload paths
without extracting files. Unsupported inputs fail the check.

A tracked ZIP may include one root `ReadMe.txt` (case insensitive)
alongside supported files. The read-only check verifies every member,
including the document. For example, 34 scripts and one readme yield
`payloadFilesVerified: 35`, `rootReadmeVerified: true` and
`layoutReviewRequired: true`. This grants no permission to omit or deploy
the document. The own-local installer still refuses this layout. A readme
alone, duplicate names, unrelated root files and invalid CRCs fail the check.

The pinned ZIP decoder recognizes the exact FAT file label ` 01A40000`
for permission bits 0644. It requires `Folder = -` and the existing path,
link, encryption, size and digest checks. No archive rewriting is needed.

For a new ZIP, [request a separate installation plan](#install-a-new-tracked-zip).
The plan reviews the exact layout. This older inspection tool cannot issue
its approval digest.

The one RAR5 exception for this older preflight is the exact Jinguji 8318/139622 original on stock
2.12.0. Use the maintained Windows bridge. A direct adapter response with
`clientPayloadCheckRequired: true` only confirms the original and the
provider checks. The bridge verifies the same host observations and archive
generation on both sides of decoding. It uses a private temporary copy and
the pinned 2.12 decoder, streaming both files without installing them.
Require `clientPayloadCheckRequired: false`, `archivePayloadVerified: true`
and `payloadFilesVerified: 2` together. Each file must match its expected
path, length and SHA-256. A missing CRC is never counted as verified.
Cancellation stops the private decoder and prevents the next phase.
Cleanup waits for the decoder to close.

`alreadyAssociated` covers the download's installation link and archive
references across games. `previousProviderCandidates` counts non-collection
owners for this game with a matching Nexus page or newest file ID. Vortex can
enrich logical names before choosing a previous owner, so a different local
filename does not rule out a match. `otherProfilesUsingPrevious` counts each
other profile of this game with at least one such owner enabled.

The read leaves the original download linked to its Nexus IDs and always
returns `nativeInstallSupported: false` and `effectsAllowed: false` on success.
Zero candidates cannot predict native selection or authorize an install.
Stock Vortex can choose replacement automatically with a single profile or
a remembered choice. `allowAutoEnable: false` does not control that decision.
Keep the independent decoder and side-by-side qualification gates below.

## Side-by-side qualification plan for Vortex 2.11.0

1. Bind each exact original with the resident proof. Independently validate the
   supported archive structure, declared paths, bounded extraction and resulting
   payload hashes using the pinned native decoder. The decoder tests cover ZIP,
   7z, RAR4 and RAR5, including RAR5 with BLAKE2sp and no CRC. The independent
   manifest supplies a SHA-256 for each file.
2. Run the internal selection model over detached native inventory projections.
   The target owner starts absent, the old owner and every existing collection
   rule stay pinned, and the target must remain disabled in all profiles. The
   model's prepared snapshot and checks carry no permission to install.
3. Connect those checks to a dedicated native operation with a fresh target
   reservation and durable intent. Stream the stock decoder's output to
   numbered private files and pass the reviewed destination names to the
   handle-based transfer. The decoder can normalize names when listing an
   archive, so this route uses filenames from the independent reviewed manifest.
   Reserve and validate the target and temporary path across native awaits.
   Keep failure cleanup bound to owned paths and preserve the original
   download record on archive failure. Qualify terminal outcomes against native
   receipts and independent staging hashes.
4. Verify the isolated 2.11.0 run with an old disabled owner depended on by an
   older collection and an old enabled owner in another profile. Include one
   ordinary ZIP, a real RAR, stale context, collision, original-record drift,
   extractor failure and lost-response settlement. Verify releases of native
   ownership, the complete previous owners and rules, all profile flags, and a
   staged-disabled new owner. Activation and deployment are separate operations.
   Budget the literal Windows path for the copied application before building
   the fixture. Vortex's bundled DuckDB loader can reject its own
   `level_pivot.duckdb_extension` path at startup even when the file copier
   successfully created that path. Use a short isolated directory with its own
   user data, dedicated stage and task-only downloads.

Current tests cover identity, decoding and selection. In the isolated stock
2.11 fixture, both ZIP and RAR5 go through the handle-based transfer into an
empty fixture staging directory. A second transfer refuses the occupied
destination. The isolated renderer registers the transferred owner and archive
marker together, then verifies them against the same staged bytes and
protected records after a normal restart. A separate batch uses exact Nexus
originals with pinned member manifests, copied into isolated downloads, and
verifies each corresponding registration and staged tree after hydration.
The fixture uses isolated Nexus tracking records, an owned staging directory
and a fixture-specific launcher. The tracked-owner custody worker preserves
the native destination handles until the controller provides a registration
witness. Subsequent readback verifies the archived and staged bytes.

The worker's intent is created before the destination is acquired. Losing the
registration response leaves the original intent and copied bytes for
reconciliation. EOF closes the handles and does not create a release receipt
or remove the destination. Retrying the same operation ID cannot acquire
another destination.

The internal renderer command dispatches one registration and returns a receipt
only after reading both records and verifying that existing records, profiles and
other state are preserved. The receipt binds the request and retained custody
receipt, and records that persistence still needs verification. The companion
readback distinguishes an absent pair, an exact disabled registration and a
conflict, including a partial pair. The isolated fixture runs that readback
again after normal restart and hydration.

The source-pinned 2.11 host entrypoint can start the bounded renderer channel
after UI initialization. It checks the exact user data, resources and game
paths, a quiet profile, disabled automatic deployment and the original
deployment manifest before every dispatch. The channel verifies the sealed
request, live destination custody and reviewed archive and staged file hashes.
The isolated fixture exercises the host and channel with synthetic user data.

### Prepare an ordinary-host window

Run the read-only preflight against the fixed input packet:

```powershell
node tools/modding/vortex-agent/tracked-owner-preflight.mjs ABSOLUTE_PLAN PROFILE_ID --include-baseline
```

Reconcile any shared unresolved operation before scheduling effects. Take a new
preflight after reconciliation, reserve the lifecycle window, and verify that
the game and collection queues are idle. Use the existing guarded automation
command to set automatic deployment to false if the reviewed operation
requires it. Bind only the checked archives, their identities, explicit
disabled owner IDs and a fresh deadline in the launch plan. Copy the observed
`context.filesystemIds` to `plan.filesystemIds` and each archive's
`archiveGenerationSHA256` to its row alongside the reviewed byte digest. The
optional baseline contains the curated state and digest needed for comparison
after an ordinary restart. Keep it in the private task ledger.
Bind the observed `deploymentPending` value as well. A pre-existing pending
flag may be retained with automatic deployment off. Restore auto-deployment
only once the flag is clear, since stock schedules a deploy when enabling it
with pending work.

After an independently verified normal close, start the source-pinned alternate
Vortex application with the same ordinary user data and the exact launch plan
path and SHA-256 in `NEXUS_VORTEX_TRACKED_OWNER_PLAN` and
`NEXUS_VORTEX_TRACKED_OWNER_PLAN_SHA256`. Record the newly observed main PID
and native generation in its separate start receipt. The host writes an
exclusive readiness receipt only after checking the actual renderer context.
The guarded launcher takes the SHA-256 of `close-binding.json` in the same task
directory. The binding points to `RESTART-CLOSE-INTENT.json`,
`RESTART-CLOSE-DISPATCH.json` and `RESTART-CLOSE-RESULT.json` from the reviewed
normal-close helper. Its original `ROOT-RESTART-REVIEW.json` must bind the
tracked owner session, launch SHA, launch directory and role before shutdown.
The launcher requires the exact stopped host, an empty operation
interlock and a verified deployment manifest before launching the alternate
renderer against ordinary Vortex user data. It does not copy or launch the game.

```powershell
node tools/modding/vortex-agent/tracked-owner-start.mjs --apply ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 CLOSE_BINDING_SHA256
node tools/modding/vortex-agent/tracked-owner-window.mjs --apply ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 START_SHA256
```

The driver accepts only the files in the exact approved plan. It retains both
the ordinary and native dialog locks through reconciliation. A partial lock
acquisition has its own receipt. Keep the original attempt if command
publication, registration or custody release is uncertain.

The automated stock restore below requires every planned row to have completed
custody release. An interrupted or partly successful batch needs reconciliation
of the original per-row receipts, staged destinations, native owner and archive
markers, and any remaining custody workers. Preserve both locks and the
original attempt records during that inspection. Reissuing the batch or using
the completed-window restore contract cannot establish what the interrupted
operation changed. For the record and archive marker comparison, follow
[batch-progress](NO-RESTART-WORKFLOW.md#review-owner-changes-offline).
This read covers only the observed metadata. Check custody, disk and
receipts independently, even when both records appear.

For a retained 2.12.0 batch, run the following command from the repository
root with the absolute path to the original LAUNCH.json and its previously
reviewed SHA-256. Keep the entire private ledger together.

```powershell
node tools/modding/vortex-agent/tracked-batch-ledger.mjs $launchFile $launchSHA256
```

The command reads the plan and sibling protocol records twice. It checks
custody, command seals, dispatch, renderer, registration and release in
order for each row. It also checks the Input Loader archive proof when
present. Exit 2 reports the last observed phase for each row. Exit 1 means
the evidence could not be validated. A sealed command can still be pending.
Missing evidence cannot establish that an operation never started. A
released row cannot prove that Vortex persisted it. Preserve all locks.

A complete 2.12 window also requires the sealed `renderer-ready.json` for the
same session, renderer PID and row count. The candidate close check verifies
the entire command chain against the reviewed start, intent and dispatch.
A partial journal missing both renderer readiness files can still be read
for diagnosis. A lone file or mismatched renderer invalidates the pair.
The ledger digest now covers both files when present. Keep historical
digests with their original reader revision. Compare fresh observations
made with the same reader and retain any earlier refusal.

For a joint comparison, pass the private batch-progress packet as the
optional third argument to `inspectTrackedBatchLedger(file,launchSHA256,packet)`.
The returned report keeps the receipt phase and observed metadata in
separate fields. Reconcile any disagreement against the original records.

Only in the trusted SDK, after confirming worker quiescence and separately
approving the staging root, interpreter and launch plan, call
`inspectHeldStaging(file,launchSHA256,approvedPlan,packet)`. This checks
the actual NTFS identities, trees and bytes for the consecutive rows with
held records, then rechecks the ledger. Retain the summary digest
`heldTreesSHA256` together with `launchSHA256` and `ledgerSHA256`. Files outside
that prefix and the archive inputs still require independent checks.

To check all destinations and original archives in the same review, independently
approve the game and download roots as well. Call the trusted SDK function
`inspectBatchRecovery(file,launchSHA256,approvedPlan,packet)` instead.
It compares the deployment manifest, physical root identities and all available
custody parent IDs, streams each original against the launch digest, checks
the held prefix and looks for unexpected directories and discovery aliases
in the remaining rows. Missing or changed originals and occupied destinations
stop this check. Preserve the ledger and investigate before doing anything else.

Retain `diskGenerationSHA256`, `originalArchivesVerified` and
`absentDestinationsObserved` with the ledger summary. Without the optional
packet there is no comparison against Vortex metadata. The manifest digest
does not verify deployed game files. Observations require exclusive access
and confirmed worker quiescence. They cannot exclude concurrent writes or
establish that a prior command never ran. All results remain held and grant
no permission to repeat, close or settle.

For a combined capture with the original profile still open, use the same
trusted SDK boundary and the authenticated read client. Keep the original
`baseline.json` beside `LAUNCH.json`. Its exact bytes must match
`approvedPlan.preflightSHA256`. Provide the original `download_nexus`
request IDs in launch order, including all rows without custody receipts.
For older baselines without recorded request IDs, obtain them from the
original download records. A custody request hash is not a download ID.

```js
import {captureBatchRecovery} from './tools/modding/vortex-agent/tracked-recovery-capture.mjs';

const {packet, report} = await captureBatchRecovery(read, {
  file, launchSHA256, approvedPlan, requestIds
});
```

This checks the launch and baseline, opens the deployment manifest and
captures fresh health and profile state before reading inventory pages.
The first profile sample also anchors the inventory. The reader samples
state and health again after the last page and once more after checking the
original download receipts, archives and staged files. It rechecks the
journal and disk generations after those final reads. A disconnect or a
different inventory generation requires a fresh observation.

Keep the packet private. Each report row
separates the last receipt phase, current owner and marker projection,
and observed destination. For example, a verified tree with neither
record present still requires investigation. A row at `renderer_sealed`
with both the owner and download marker visible may already be installed.
The controller has no registration receipt yet. Do not retry the command,
move the tree or prepare the remaining batch from this state.
Retain the report with
`downloadEvidenceSHA256` in row order. Errors ending in `INTERLOCK_N`,
`RECEIPT_N` or `ORIGINAL_N` identify a shared interlock, a receipt problem
or a failed original check at zero-based row N. Preserve all locks and
use the offline ledger if the profile or authenticated client is unavailable.
This read cannot confirm persistence after restart or authorize any writes.

For a settled partial ZIP batch on 2.12.0, see
[preparing a new review](#prepare-a-new-review-after-partial-settlement).

After a verified normal close of the candidate, place the close binding and
original helper receipts in the task's `restore` directory. The binding must
pin the original candidate start, completed window and both owned locks.
Check the stopped candidate and unchanged stock executable with:

```powershell
node tools/modding/vortex-agent/tracked-owner-start.mjs --verify-restore ABSOLUTE_LAUNCH_PLAN LAUNCH_SHA256 RESTORE_BINDING_SHA256
```

In the authorized restore window, use `--restore-stock` with those same inputs
to start the pinned ordinary Vortex. It writes one start intent, checks both
locks again and leaves them in place. The start receipt identifies the process.

After starting the ordinary host, compare the preflight baseline with fresh
stock readback using `compareTrackedOwnerPersistedState`. Separately verify
the staged files and the deployed disk state before releasing the two locks.
The read-only comparison checks the new disabled owners and download markers,
existing mods and rules, all profiles, unrelated downloads and the pinned
deployment manifest. A complete run against ordinary user data is still an
acceptance gate.

On startup, stock Vortex may queue a metadata lookup for an existing download.
A changed hash on an unrelated download still holds strict readback. A lookup
log proves which record was queried. It cannot prove the field-level delta
because the stock lookup can update the source, Nexus IDs or game assignment.
Retain the original observations and receipts until the exact changed fields,
download identity and archive, existing owners and deployment reconcile.

The direct registration route verifies the files from the original archive.
For collection members with local deltas, the maintained route is the
[reviewed private collection workflow](STOCK-LOCAL-INSTALL.md#preserve-an-installed-owner-while-testing-a-new-patch-variant).
It binds the canonical downloads and reviewed patch results to the collection's
install specification. Run the patch-readiness check on the staged root before
Start. Collection Start can enable dependencies in its target profile.

### Compare a sealed registration after lost confirmation

For a reviewed 2.12 update with a sealed renderer receipt and no final
custody receipt, compare two observations with the read-only SDK. This
covers `renderer_sealed`, `registration` and `release_intent`. Every
command requires the original renderer handshake and its seal. Confirm
exclusive access and stopped workers independently for each observation.

```js
import {captureSealedUpdatePrefix} from './tools/modding/vortex-agent/tracked-remaining-review.mjs';

const input = {file, launchSHA256, approvedPlan, requestIds};
const first = await captureSealedUpdatePrefix(candidateRead, input);
// Keep first.observation and the full private evidence outside the ledger.
// Only after an independently verified normal return to stock
const next = await captureSealedUpdatePrefix(stockRead, input, first.observation.prefixSHA256);
```

Keep the original launch and both locks. The ledger digest includes its
directory generation. Save the first proof in a separate directory and
verify its digest before using it again. The comparison covers disabled
owners, download markers, the untouched suffix, original archives, staged
trees, the profile and the deployment manifest. Files and root identities
must match across reads. Each individual read also checks the three root
directory timestamps, which may change between processes.

`priorMatched` only confirms matching evidence. It does not identify a
new process, establish worker release, check deployed hardlinks or grant
permission to archive locks or start another batch. The observation stays
`held`. A prefix of three released rows followed by one sealed renderer
registration reports three releases and four disabled owners. Never
manufacture a fourth release or reuse the pre-dispatch quarantine route.

### Review an interrupted update after a verified worker exit

The private SDK supports one narrower case on 2.12. The update callback
failed after the renderer sealed its registration, before the controller
wrote `registration.json`. The pinned worker received clean EOF, rechecked
the held directory, closed all handles and reported `custody_closed_after_eof`.
The controller observed that worker exit with code 73 and no signal, then
bound the PID, command, original held bytes and renderer receipt in
`<operation>.custody-stop.json`. This record belongs to the initial ledger.
Never add it retrospectively. A timeout with an outstanding callback,
missing seal, uncertain close, different PID or missing exit remains held.

Use this reader only with independent process, adapter, file and deployment
evidence. The caller must verify the ordinary return to stock separately.
The full-window close controller still requires a complete dispatch chain.
Do not pass it partial evidence or manufacture a dispatch, registration,
release or completion. Historical holds without a stop receipt remain held.

Use the original trusted launcher for both captures. Keep its approved
plan, interpreter, paths and original request IDs independently of the
ledger. Retain the protected physical records before registration. A saved
launch file or MCP request alone cannot establish any of these inputs.

```js
import {captureInterruptedCandidate, captureInterruptedStock}
  from './tools/modding/vortex-agent/tracked-interrupted-update.mjs';
import {recoverInterruptedSession} from './tools/modding/vortex-agent/tracked-interrupted-archive.mjs';

const original = {file, approvedPlan, launchSHA256, requestIds};
const candidate = await captureInterruptedCandidate(original, records, {signal});
if (candidate.status !== 'candidate_observed') throw Error('Hold the original window');
const {handoff, handoffSHA256} = candidate;
// Persist the exact JSON.stringify(handoff) bytes and its digest separately.
// Stop here for independently authorized, verified normal exit and stock startup.
```

The candidate read checks both original locks, the window intent, the
renderer PID and generation, the loader path, the deployed adapter, the
reviewed executable and app.asar. It requires an idle host on both sides
of the capture. The candidate uses the automation reader whose idle check
includes an empty dialog queue and no active collection. The stock read
also checks the official installation capability and native dialog reader.
Both readers recheck the deployed hardlinks and all original archives.
The deployment digest includes exact decimal file IDs and link counts.

The trusted process controller supplies `exit` with the observed candidate
`mainPid`, `mainGeneration`, `observedAtUTC`, `exitCode`, `exitSignal`,
`remainingPids` and `forceUsed`. Supply `stock` with the independently
observed new `mainPid`, `mainGeneration` and `mainCreationCim`. The reader
checks the original `host-start.log` identity, startup prefix and retained
candidate prefix. It requires the main process closing event, clean
application end and database close in order. A truncated log, pending
return directory, unrelated process, changed deployment or incomplete
archive stops preparation. Preserve the original material for review.

```js
const observed = await captureInterruptedStock(original, records,
  {handoff, handoffSHA256, exit, stock}, {signal});
if (observed.status !== 'return_captured') throw Error('Hold the stock return');
const {workflow} = observed;
const draft = await recoverInterruptedSession(workflow, records, {signal});
if (draft.status !== 'return_review_required' || draft.summary.returnSHA256 !== observed.returnSHA256)
  throw Error('Review the original attempt');
const {returnSHA256, returnApprovalSHA256} = draft.summary;
// Check draft.returnBytes against both captures and the independent exit evidence.
// Retain the digests outside the worker before granting the exact write.
```

The two capture calls are private read-only SDK functions. They do not
close or launch processes, create receipts or release locks. Existing
controllers with independent observations can still use
`captureInterruptedCheckpoint` and `prepareInterruptedReturn`. Neither
route can grant its own approval or repeat an installation.

Both snapshots include `main`, `bundle`, `manifest`, `stateSHA`, `context`
and `inventoryCount`. Count all downloads across games. Retain the complete
captures privately. The checkpoint binds the initial database startup sample,
worker exit, immutable ledger, baseline and both lock generations. A missing
startup sample, changed generation, existing return or started archive stops
preparation. Reconcile any existing evidence before proceeding.

Use the independent pre-update disk `records` described below. Keep the
original captures and approval pins private. The draft review rechecks the
current host, ledger and disk without writing. `returnApprovalSHA256`
binds the publication to those readings and the original checkpoint.
The launcher remains responsible for confirming the normal exit and
verifying the new host. The SDK cannot close or start Vortex.

```js
// Only after checking the exact draft. This approval cannot move a lock.
const review = await recoverInterruptedSession(workflow, records, {
  signal, returnApproval: returnApprovalSHA256
});
```

The worker flushes the file in a new sibling directory and publishes the
directory without replacement. It reopens the exact bytes for an independent
archive review. A failed operation may leave a private `pending-*` sibling.
Retain it for reconciliation. Never use a temporary name as proof of
publication. A previous launcher using `prepareInterruptedReturn` can still
review and retain its exact bytes separately.

Keep a private, independently checked `RETURN.json` under the runtime
`local-state/vortex-agent-build/tracked-owners-interrupted-<sessionId>/`.
Pin its exact bytes. The `tracked-interrupted-return/1` record includes

* Original session, launch, start and window-intent hashes, ledger hash and
  custody-stop hash from the interrupted update.
* `before` and `after`, each with a process and context `snapshot` and the
  corresponding `comparison` from `captureSealedUpdatePrefix` above. Use
  the first prefix digest on the stock read. Bind process generations,
  adapter hash, inventory size, state and manifest on both sides.
* `exit` with the candidate PID, generation, clean end, database close,
  observed exit times, code, signal, remaining process IDs and force flag.
  `stock` binds the previous and new main processes, stock binary hashes and
  both lock hashes. `review` preserves the two original lock generations.
* Independently verified hardlink and byte evidence in `deployment` and
  the full protected `baseline`. Bind `deployment.baselineSHA256` to the
  UTF-8 bytes of `JSON.stringify(baseline)`. Preserve the underlying
  physical observations with full file identities separately.

#### Recover both locks with the trusted launcher

Use the private Windows SDK on the authenticated stock host. Keep the
original independent disk capture in manifest order. Each record supplies
`game`, `stage`, the full string `nodeId`, `links`, `bytes` and `sha256`.
Use the protected game and staging pairs from the disk capture, never
rounded file IDs reconstructed from JSON numbers. The SDK rehashes each
distinct deployed file and verifies that the two paths still refer to the
same file. It checks the original downloads, staged owners, ledger, source
admission, profile, deployment state, native activity and dialogs again.

On each stock host check, one PowerShell process reads the loopback
listener before and after the process census. Both observations must
identify the same renderer. The eight-second budget includes both reads
and any retries for transient process changes. The first PID remains
pinned across those attempts. An incomplete observation stops recovery.

```js
const request = {...original, returnSHA256};
// After loss of the RETURN response only, recover the original review with
// const review = await recoverInterruptedSession(request, records, {signal});
if (review.status !== 'archive_review_required') throw Error('Review the existing evidence');
const {archiveSHA256, bindingSHA256} = review.summary;
// Stop here. Independently review and retain both digests before approving.
```

If publication was interrupted, first verify the canonical file against the
previously retained `returnSHA256`. Use the read above when the file matches.
Never reissue a write to discover its outcome. An absent, partial or
conflicting result needs independent reconciliation.

Retain the original `bindingSHA256` separately
from the archive. It binds the host and adapter generation, control receipts,
physical deployment and original evidence. The position-specific
`archiveSHA256` changes after each step. Only a separate, authorized call
may use that exact approval. Keep the same stock renderer and exclusive
window. Never pass an interpreter, plan, callback or approval via MCP.

```js
const next = await recoverInterruptedSession(request, records, {
  signal, bindingSHA256, approval: archiveSHA256
});
```

The worker uses the pinned Python interpreter to archive the native dialog
lock first and the ordinary lock second. It holds Windows handles for the
original evidence, creates and flushes an exclusive intent before each
move, preserves file identity and never replaces an existing destination.
It writes a separate result after confirming each move. The final
`tracked-interrupted-settlement/2` record in
`tracked-owners-settled-<sessionId>/INTERRUPTED.json` binds the original
scope, launch, return, readback and deployment. It records actual disabled
and released counts with `windowCompleted: false`. There is no `COMPLETE.json`.

On interruption, preserve every file. Call the reader again with
`{signal, bindingSHA256}` from the first review and no approval. If the
destination alone holds the expected original, the next authorized step
can record its result without moving it again. An intent with the source
still present, a conflicting control receipt, a changed host or an unknown
archive prefix stops recovery. Never retry a registration or supply the
old approval for a different position. An already verified settlement
needs no writes. `archiveSteps` counts worker steps in the current invocation.

For historical manually archived `tracked-interrupted-settlement/1`
records only, use `reviewInterruptedSession({...request, settledSHA256},
{signal})`. The reader rejects partial archives and journals with
`BINDING.json`. Its pre-archive read returns `lock_review_required` without
authorizing a move. The lower-level `reviewInterruptedUpdate(stockRead,
request)` expects the caller to supply current host proofs.

After settlement, the reader checks the whole original batch and verifies
a fresh preflight of only the unobserved suffix. Use `next.summary` for
counts, status and digests. Only `review_required` supplies
`next.nextWindow` with private `input`, `observation` and `draft` for a
separate, newly authorized window. Preserve the compiler outputs for the
original and any recompiled group until the final file check.
Use the original download receipt IDs and new registration hashes. Omit
both patched payload fields when the suffix contains only unmodified
archives. `recompile_required` needs a new compilation for a split patch
group. `no_remaining_rows` means every owner was already observed. None
of the draft statuses authorizes startup, installation, activation or deployment.
For a [single switch review of all registered versions](TRACKED-UPDATE-PLAN.md#review-a-recovered-batch),
keep both full captures, the original entry close records and the exact
summary digests before starting any remaining work.

### Replay a patched package offline

The patched payload compiler takes a digest-pinned evidence document and a
digest-pinned private collection ZIP. It reopens the original archives through
the stock decoder and checks the full input tree. It then replays each approved
delta with the pinned stock WASM and checks the complete output tree. A native
file list is accepted when it is empty or covers the entire original tree.
Every supplied file-list MD5 must match the original member bytes, including
members that will be patched.

```powershell
node tools/modding/vortex-agent/tracked-owner-patched-payload.mjs --compile-offline ABSOLUTE_EVIDENCE EVIDENCE_SHA256 ABSOLUTE_PATCH_ZIP PATCH_ZIP_SHA256 ABSOLUTE_NEW_LOCAL_STATE_CHILD
```

Keep the reviewed document named by `reviewSHA256` next to the evidence file.
Retain the prior codec receipts, the fresh replay receipt, and
`PATCHED-PAYLOAD.json` with its exact output paths. Treat the outputs as private
task inputs. The compiler does not open a Vortex transport or approve a managed
installation. Qualify native metadata, disabled registration and post-restart
readback separately on an isolated stock host. Collection Start remains a
separate check because Vortex can reinstall a patched member on its download
path even when native install-spec metadata matches.

For [one reviewed registration window](TRACKED-UPDATE-PLAN.md#one-registration-window)
the separate `--compile-update-212` mode admits reviewed ZIP and RAR5 originals
through the pinned 2.12 decoder. Keep that compiler output and the new
`tracked-owner-update-launch/1` contract together.

The legacy patched runtime entry uses `tracked-owner-patched-launch/1` and binds
`patchedPayloadFile`, `patchedPayloadSHA256` and each row's
`collectionInstallSpec`. After a verified close, start the source-pinned
patched renderer using the same guarded starter. Dispatch with
`tracked-owner-window.mjs --apply-patched`. The ordinary archive route keeps
its existing `tracked-owner-launch/1` and `--apply` entry.

Before stopping the patched renderer, capture the complete record fingerprint
of each new owner after native spec readback. Require the exact fingerprints
again after starting ordinary Vortex. The curated attributes expose archive
identity and independent disk checks expose final file bytes. The fingerprint
comparison also binds the persisted native patch map and ordered file list.

### Publication and settlement

The renderer must reserve a fresh owner while the game/profile context is
settled. Use the same context to check the selected download, every owner
claim on that archive and the existing dependency matches. Prepare the durable
attempt before the first destination-directory creation. Record the reviewed
payload, the pre-existing active and inactive profile flags, the original
archive identity and the expected empty destination.

Keep the destination lease through the file readback and renderer dispatch.
The registration patch takes the exact current Redux root, then adds the owner
and the archive's installed marker in a single transition. Call it from the
admitted renderer, after file verification, with no asynchronous gap between
capturing the root and dispatching. Compare the resulting state and stock
dependency lookups, including matches for older collections. Registration
checks the stock matcher both with and without the install spec for existing
requires and recommends. It also checks collection membership when the
collection's exact-hash index could take precedence over a prior match.
An existing match must stay bound to the same owner.

If publication starts and settlement is interrupted, keep the same attempt
and report three observations for reconciliation: the destination's identity
and file hashes, the owner record and the installed marker. A duplicate target
or an indeterminate response never authorizes another copy or an automatic
directory removal. Qualification needs independent observation after a
normal restart to verify that both records survive persistence. A successful
transition does not by itself prove persistence.

## Vortex 2.12.0 plain ZIP qualification

The separate renderer copy supports reviewed original ZIPs under
`tracked-owner-launch/1`. The installed application stays intact. The
readiness tool is read-only. This route does not enable generic installation,
patched collections, RAR, 7z or upgrades to other host versions.

The controller verifies the stock EXE and ASAR, the candidate ASAR and the
launch schema before dispatch and again when checking the return to stock.
The ZIP decoder has a new signature. Both its executable and its companion DLL
must match the reviewed pair. The receipt records the executable actually used.

Set `VORTEX_212_SOURCE_REPO` to a pristine checkout containing the commit in
`native-patches/vortex-2.12.0/tracked-owner-plain.json` and run
`node --test tracked-owner-212.test.mjs` from the agent directory. The test
checks both original sources, exact hunk positions, patched outputs and
renderer module hashes. An isolated two-archive run verified 88 files and
both disabled registrations after a normal restart with prior providers
enabled in two test profiles. The fixture uses a separate bootstrap.

Apply the additional review in `native-patches/vortex-2.12.0/startup.json`
over that base. Copy its tracked-startup.mjs to src/renderer/src and
apply startup.patch to the three pinned inputs. Run both source tests with
`node --test tracked-owner-212.test.mjs tracked-startup.test.mjs` and the
same source repository. Use only the candidate ASAR pinned in startup.json
for new launches. The earlier 2.12 renderer remains recognizable for
close and stock restoration only.

For new 2.12 launches, keep `tracked-owner-start.mjs`,
`tracked-owner-window.mjs` and `tracked-persistence-ready.mjs` together.
The launcher binds the empty exclusive `host-start.log` handle to its
observed Main process in `start-observed.json`. The window checks the
reviewed version, Main persistence initialization, query readiness with
two queries and completion of persistence setup before acquiring locks.
The query and setup completion messages may arrive in either order. The
first observation waits at most three seconds within the launch deadline.
The window checks the same growing log again before file custody and
before sealing each renderer command. It rejects a replaced log, changes
to an observed prefix, ambiguous events, failure or shutdown signals and
incomplete evidence. The log limit is 8 MiB and 65,535 complete lines.
Do not add a log identity to an older receipt or replay a held command.

`persistenceStartup` in the intent and `lastPreDispatchStartup` in the
dispatch receipt identify the sampled prefixes. These are startup
diagnostics from the child process output stream, which descendants may
share. They cannot authenticate the writer of each line or prove a commit.
Keep the process, executable, source and custody checks. Always verify the
owner and installed marker after reopening. See the [transaction
fixture](NATIVE-LEVEL-PIVOT-TRANSACTIONS.md) for the interrupted batch case.

A quiet host can still be building its initial staging inventory.
Publishing a directory during that scan can cause a manual-change prompt
after registration. The renderer waits for the active profile's stock
activation and refreshMods completion on the planned staging path before
publishing readiness. Disk changes, overlapping activation, path drift
or an expired deadline block the operation. In an isolated test with a
two-second setup delay, the refresh event preceded readiness. Both disabled
registrations and 88 files survived restart. That fixture used a synthetic
game definition and its own bootstrap.

If a batch stops, preserve the original receipts and reconcile each row.
Separate released owners, held directories and undispatched inputs. A
held directory alone cannot prove registration. Do not retry the batch,
reuse its locks or synthesize completion. Reconcile under exclusive control
before preparing a fresh plan for outstanding archives.

For multiple packages use the [tracked update plan](TRACKED-UPDATE-PLAN.md).
It validates the complete input, combines compatible ZIP manifests, separates
renderer versions and prepares the next disabled registration. The same guide
covers optional local download fingerprints and recovery evidence.

For a read-only route review on Vortex 2.12.0, run
`node tracked-owner-preflight.mjs ABSOLUTE_PACKAGES PROFILE --review-route`
from the agent directory. Supply a JSON object with a `packages` array.
An optional `localDownloadIds` array selects one to 32 existing local ZIPs for
paired fingerprinting on a compatible adapter.
Each row must contain exactly `archiveFilename`, `bytes`, `downloadId`, `fileId`,
`format`, `manifestSHA256`, `md5`, `modId`, `requestId`, `sha256` and `version`.
Use positive integer IDs for the Nexus pair, an integer byte count, lowercase
hex digests and the original `download_nexus` request ID. The receipt must
match the same profile, paths and original request with `reuseOnly: false`.

The review accepts one to eight plain ZIP rows or the single RAR5 described
below. It checks the original archives, receipts, owner collisions, host
activity, all download states and physical roots with automatic deployment
off. Keep the included baseline private. The returned `routeReview` identifies
the expected renderer digest. It does not authenticate a renderer, validate
the supplied payload manifest, check ZIP members or authorize installation.
For ZIP, `payloadFilesVerified` is zero. Runtime pins, exclusion of other
writers, a stopped game and the separate launch approvals remain mandatory.

Preflight reads up to three originals together, preserving package order.
A failed read stops later groups. The SDK accepts an optional `signal` in
the options argument to `inspectTrackedOwnerWindow`. Ctrl+C during CLI
inspection requests the same cancellation. The default reader aborts
its own HTTP requests. An injected reader must settle its outstanding calls
before preflight returns. The ZIP and RAR checks also wait for their own
decoder children and private copy cleanup. No partial observation can be
used as a baseline. A disconnected transport cannot prove host quiescence.

For a full ZIP check before restart use
`node tracked-owner-preflight.mjs ABSOLUTE_PACKAGES PROFILE --review-payload ABSOLUTE_PAYLOAD`.
The SDK equivalent adds `payloadBytes` (the raw Buffer) to the options
`{reviewRoute:true,includeBaseline:true}`. Each package must pin the SHA-256
of the same complete PAYLOAD.json, including whitespace. Its only key is
`packages`, in the same order. Each row has `nexusModId`, `nexusFileId`,
`archiveSHA256`, `archiveBytes`, `archiveMD5`, `version` and `files`.
Each file has a forward-slash relative `path`, integer `bytes` and lowercase
`sha256`. Include all seven Input Loader members even though only five
are managed. Patched payloads use the separate offline compiler.

The stock 2.12 decoder checks each member by streaming its bytes from a
temporary copy. At most two decoders run concurrently. No extracted members
are written or installed. Check `routeReview.archives` in order for the file
counts, decoded byte totals, proof digests and any `verifiedOnly` paths.
A decoder failure names the zero-based package index. The final launch must
still fit 2 MiB including all runtime fields. Recheck originals and decoded
bytes during custody. The review does not replace installation checks.

For an authorized window, capture a fresh preflight with
`tracked-owner-preflight.mjs PACKAGES PROFILE --include-baseline`. Require
the reviewed close binding, run `tracked-owner-start.mjs --apply`, then
`tracked-owner-window.mjs --apply` with the observed start digest. After
staging and close readiness checks, use a new reverse close binding with
`tracked-owner-start.mjs --restore-stock`. Compare persisted records, files,
flags, existing rules and deployment against the baseline. Each phase needs
its own evidence. Reconcile any uncertain result before proceeding.


### Prepare a new review after partial settlement

Use this review for a legacy plain ZIP batch or one reviewed ZIP and RAR5
window (`tracked-owner-update-launch/1`). One or more released rows must be
followed by exactly one sealed command without a dispatch receipt. Later
rows must have no observed intent. Preserve all original records.

For a reviewed update, use the following observations in the separately
authorized recovery procedure. These readers require a trusted client,
pinned roots, interpreter and launch, and an exclusive idle window.

1. Before close, call `captureBatchRecovery(read,{file,launchSHA256,approvedPlan,requestIds})`
   from [tracked-recovery-capture.mjs](../tools/modding/vortex-agent/tracked-recovery-capture.mjs).
   Pass its private `packet` and `report` together to
   `compareTrackedUpdatePrefix(packet,report)`. Every released row needs
   both its exact disabled owner and installed marker. The remainder must
   have neither. Record the held comparison and `inspectHeldPrefix` result
   for all held trees, including the unregistered directory. Match its
   owners digest to `report.heldTreesSHA256`. Keep the original refusal if
   any comparison fails.
2. After independently verifying a normal close, the exact move into
   quarantine and the stock start, call `captureQuarantinedUpdatePrefix(read,input)`.
   Supply the same four inputs plus the canonical `quarantine` directory and
   independently verified `approvedIntent` from its INTENT.json. Retain the
   returned comparison, staging owners, `inventoryRows` and unregistered
   file ID alongside the actual stock snapshot. Only the released directories
   may remain in staging. Pin the stock and candidate process identities,
   adapter digest and deployment manifest in the snapshots. Use the complete
   download count for `snapshot.inventoryCount`. The current game's
   `inventoryRows` may be smaller when other games have downloads.

   The reader checks originals in launch order, up to three at a time.
   It verifies every receipt in the group before requesting those archive
   hashes. If one fails, it waits for outstanding reads and stops before
   starting another group. The subsequent review checks released owners
   this way and preflights the unregistered remainder separately.
3. Both comparisons must agree. Neither certifies a complete installation.
   The reader cannot authorize a close, perform quarantine or archive locks.
   Use the remaining review only after the independently verified return,
   protected deployment check and settlement of both locks. A missing
   receipt, ambiguous dispatch or additional drift stops this route.

From the trusted SDK, import `deriveRemainingReview` and `reviewRemainingBatch`
from [tracked-remaining-review.mjs](../tools/modding/vortex-agent/tracked-remaining-review.mjs).
Provide absolute canonical paths and independently reviewed SHA-256 values.

| Input | Meaning |
| --- | --- |
| `file`, `launchSHA256` | Original LAUNCH.json and digest, beside baseline.json, PROTECTED-DEPLOY-BASELINE.json, the original ledger and either legacy PAYLOAD.json or UPDATE-REVIEW.json |
| `recovery` | Directory containing partial.json and the quarantine and restore directories |
| `settled` | Directory containing both archived locks, their intents, results and COMPLETE.json |
| `stockSHA256`, `quarantineSHA256`, `completeSHA256` | Digests of restore/stock-start-observed.json, quarantine/RESULT.json and settled COMPLETE.json respectively |
| `requestIds` | Original download request IDs for the entire batch in launch order |

`await deriveRemainingReview(input)` compares retained evidence offline.
It excludes the confirmed disabled owners and keeps the quarantined row
first. For a legacy ZIP batch, retain the exact `payloadText` without a BOM
or trailing newline. Offline comparison cannot verify legacy request IDs,
current files or the running host.

For a reviewed update, keep the same original download receipt IDs. If a
patch group is split, `status: "recompile_required"` lists only the remaining
`patchDownloadIds`. Slice the original evidence packages in order, preserving
the review digest and original patch ZIP. Run the existing
`--compile-update-212` compiler in a fresh task directory. Supply the exact
UTF-8 `evidenceText`, `payloadText` and `replayText` as `input.recompiled`.
The SDK compares the source trees, final trees, patch metadata and replay
measurements after renumbering. Do not edit the previous compiler output.
With a complete review, use `draft.input` only as a proposal.

`await reviewRemainingBatch(read,input)` also runs the applicable preflight
with an explicit authenticated client. In addition to the table above, supply
`input.approvedPlan`, the complete independently reviewed original launch
object. Verify the pinned Python interpreter and all root paths first. Never
take this object from an untrusted request or approve it by reading the same
launch file on demand.

The SDK verifies the original archives for every row, the released staging
trees and the absence of all remaining destinations. It checks each remaining
download receipt and owner name. Reviewed updates also require a fresh
paged inventory and receipt checks for released rows. The returned
`windowDraft` contains fresh registration hashes for the remaining rows
and always has `approved: false`. The quarantine directory must still match
the retained name, parent, directory and child NTFS identities, file sizes
and hashes, with no extra entries or named data streams. A final observation
checks for changes across the review. Historical Windows timestamps may lose
precision in JSON. The proof covers current files and does not rule out an
earlier same-byte rewrite of the same file.

The returned `diskReview` includes the number of verified archives, released
owners, absent destinations and retained files and bytes. It requires the
same context, state digest and deployment manifest observed after settlement.
Any drift requires investigation. Neither function dispatches commands or
issues an approval. Recheck protected deployed files independently. A new
approved window needs a fresh session,
renderer qualification, timestamps, request hashes and close binding.
Never reuse the old launch or run a historical example against a live profile.

### Interrupted return to stock

Run the following read-only check from the agent directory. Supply the
absolute launch plan and the SHA-256 digests of the launch plan and reverse
close binding. Use the original receipt directory.

```powershell
node tracked-owner-start.mjs --inspect-restore $launch $launchSha $closeBindingSha
```

The report lists evidence by filename. It does not authenticate the content
of each receipt, check whether a process is running or authorize a launch.
An empty log cannot rule out a previous spawn. Both verification and launch
refuse previous stock or recovery evidence. Preserve it for reconciliation
with the process generation, locks and independent persisted readback.
A new stock launch records the child PID in stock-start-spawned.json after
the spawn event. Only the subsequent observation identifies the main
process generation.

### Observe an already spawned stock process

After spawn, a missing CIM path or command line can trigger another census
within the original time budget. This requires a matching native executable
and the child PID or its direct child. Incomplete rows never count as a
successful observation. Before launch, missing metadata still blocks startup.

For a **fully released 2.12 window**, if the original controller has stopped
and the stock observation deadline passed, inspect the journal first. Proceed
only with the original intent, log and spawn receipt, no other restore attempt
and the same running stock process. Pin the exact spawn receipt independently.

```powershell
node tracked-owner-start.mjs --observe-stock-late $launch $launchSha $closeBindingSha $spawnSha
```

This checks the launch, reverse close, files, adapter and both owned locks.
Two process samples must agree on the main process and listener renderer.
The main PID must be the recorded child, created between intent and spawn.
Success creates only `restore/stock-start-late.json` with its own observation
time. Preserve the original journal. The command cannot launch, settle or
replace a receipt. Stop on any failure, including conflicting observations.

After a separate persisted readback and protected deployment check, pass
the SHA-256 of the late receipt explicitly to the evidence counter.

```powershell
node tracked-window-counts.mjs $launch $launchSha $lateSha $readbackSha $deploymentSha --late
```

This evidence path excludes partial windows and does not authorize switching,
lock archival or replay. Ordinary counts never fall back to late evidence.
After **separate strict settlement** with both lock archives and
`COMPLETE.json`, [switch review](TRACKED-UPDATE-PLAN.md) accepts an explicit
`late: true` on the corresponding pin object. A held reconciliation cannot
replace that settlement.

### Capture metadata before a tracked window

Run from the agent directory using the approved local bridge. Use the complete
`tracked-owner-preflight.mjs --include-baseline` observation. Choose local
download IDs from reviewed local installation receipts **before** the window.
Use a private JSON array such as `["local-id-one","local-id-two"]`. Omitting
the ID file selects only the IDs already embedded in the baseline, possibly
none. Check the first snapshot's `local` and `records` counts before proceeding.

Use absolute paths and lowercase SHA-256 of exact file bytes for every input.
Save each successful JSON output separately in private scratch as UTF-8. Never
overwrite earlier evidence. The internal `snapshotSHA256` is not a file pin.

```powershell
# Before any registration, save stdout as $before
node tracked-metadata-cli.mjs --before $baseline $baselineSha $ids $idsSha
# Under the original context after registration, save stdout as $after
node tracked-metadata-cli.mjs --after $baseline $baselineSha $before $beforeSha
# Offline, including when a strict readback failed
node tracked-metadata-cli.mjs --compare $baseline $baselineSha $before $beforeSha $after $afterSha
```

Capture checks paths and filesystem IDs at both ends, compares complete
release inventories, and reads all old installed owners in batches of 20
and selected local downloads in batches of 32. Repeat the after capture
to a new file to diagnose changes across a restart. The diff contains
private IDs, known field names and digests. Unknown mod keys remain hashed.
Unselected downloads have record-level coverage only. No historical key can
be inferred from a lone record digest. A diff cannot establish cause, prove
disk contents, clear a hold or authorize a retry.

When the persisted comparison raises
`TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED`, inspect `error.downloadDrift`.
It includes a count and at most 32 rows with safe download IDs, digest
pairs and changed field categories. A null ID is redacted. An opaque-only
change means the projection exposes only a digest difference. Verify
archives, owner bindings, profiles and deployment independently. The
diagnostic does not establish a metadata lookup as the cause or clear a
refusal.

### Jinguji RAR5 on Vortex 2.12.0

This separate candidate supports **one** original Jinguji Personal Shopping
Service 2.11 archive for Cyberpunk 2077, Nexus 8318/139622. It accepts
`Jinguji Personal Shopping Service - Full Version-8318-2-11-1773521603.rar`
(17,102 bytes, SHA-256
`41b0992ee6934c044ad66738121b864992a031dd75fe4f5077be4ce24125c135`).
It requires the two reviewed members, including their exact lengths and hashes.
Mixed batches, other RAR files, patched payloads and collection specs are excluded.

1. Apply the plain and startup reviews above, then apply
   [jinguji-host.patch](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/jinguji-host.patch)
   only to the startup variant of `tracked-owner-host.mjs`. Verify
   [jinguji.json](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/jinguji.json),
   including the production renderer entry, and the complete candidate ASAR
   `d8b66bd2721b08c99602ce47afa1e088a61a593f22362e9992a857110121efa9`.
   The original Vortex installation stays intact. Never use a fixture renderer
   against an ordinary profile.
2. Run `node --test tracked-owner-212.test.mjs tracked-startup.test.mjs tracked-jinguji.test.mjs tracked-owner-route.test.mjs`
   from the agent directory with `VORTEX_212_SOURCE_REPO` as above and
   `VORTEX_JINGUJI_RAR5_FIXTURE` set to an absolute, isolated copy of the
   original RAR. Without that archive the decoder test skips. Require the exact
   stock 7z executable and DLL pair checked by the test.
   Run the [isolated storage checks](NATIVE-LEVEL-PIVOT-TRANSACTIONS.md)
   with the same archive and candidate. Require independent evidence of
   transaction wiring for the exact Main process before relying on rollback.
   A ready renderer or a drained queue is insufficient. A marker without
   its matching owner requires reconciliation before any further attempt.
3. Run the read-only `--review-route` command above with one `rar5` row.
   Require both decoded members and their exact hashes. The command calls
   `read_tracked_nexus_original`. The separate
   `read_tracked_nexus_install_readiness` tool can also verify the Jinguji
   payload through the bridge. It does not replace the route review.
   Verify the exact download generation, original download receipt, unused
   owner ID, quiet host, disabled automatic deployment and protected baseline.
   Require a fresh approved `tracked-owner-launch/1` plan and close binding.
4. Use the plain `--apply` start and window sequence above. The decoder
   checks both files before custody. Require released and disabled registration,
   `tracked-owner-close-readiness.mjs --check`, a reverse close binding and
   `tracked-owner-start.mjs --restore-stock`. Recheck both installed files,
   the download marker, disabled owner and prior state before settling locks.
   If a limited legacy inventory hides the marker, hold for a complete read.

An isolated 2.12.0 fixture verified both files and disabled registration
through restart under synthetic IDs. The production candidate was rebuilt
and checked offline. Its source map differs from the reviewed ZIP build only
in the host module and the generated startup module ID. This does not establish
a production launch, a live registration or permission to activate or deploy.
The [compiled registration fixture](NATIVE-LEVEL-PIVOT-TRANSACTIONS.md#compiled-jinguji-registration-and-custody)
exercises the candidate mailbox, reducer and persistence middleware with
real NTFS custody and an isolated LevelDB reopen. The Electron application
entry stays disabled throughout that check.

### Input Loader 0.2.7 on Vortex 2.12.0

For Cyberpunk 2077 Nexus 4575 file 191443, keep the full seven-member
review and use the exact five managed files in the plain ZIP launch row.
The decoder binds the archive digest and verifies every member, including
the two pinned XML files under `r6/cache` that stay outside custody.
Preserve `red4ext/plugins/input_loader/inputUserMappings.xml` in the
managed set. The operation's `.archive-proof.json` binds the seven checks
and five selected paths to the launch and request. Verify the held and
persisted five-file tree separately and check the unmanaged cache files
around deployment. Other ordinary ZIPs in the same window retain their
full manifest checks. This exception does not authorize arbitrary filters.

### Draw Distance Reimagined 1.0.2 on Vortex 2.12.0

The separate renderer in `native-patches/vortex-2.12.0/ddr.json` accepts
one Cyberpunk 2077 patched ZIP for Nexus 27210 file 191569. Start from the
plain 2.12 source review plus the startup patch. Apply the additional
renderer and reducer hunks at the listed offsets and the dedicated host
patch. Copy the added modules with the exact listed digests. With
`VORTEX_212_SOURCE_REPO` configured, run
`node --test tracked-ddr-212.test.mjs` in the agent directory.

Use a separately verified original, native replay and patched payload
receipt. Check both file hashes, the single script patch CRC and the
two native file-list entries before closing the ordinary host. Use
`tracked-owner-patched-launch/1` and the window controller's
`--apply-patched` mode. Verify the disabled registration, return to stock,
and compare the complete new record digest and both files after restart.
Keep the previous owner, profile flags, rules and deployment intact.
The native isolation test used a distinct bootstrap and synthetic profiles.
It grants no authority to activate or deploy.

### Selected archive markers in large inventories

Before closing the ordinary host, check visibility of each finished, uninstalled
download. Use the complete page sequence on hosts advertising inventory
page version 1. A legacy listing only covers the first 500 rows. Never fall
back to it after a page error. Retain the original download-only
Nexus request IDs in launch order. After registration use
`readTrackedOwnerMarkers(read, plan, baseline, requestIds)` from
`tracked-owner-markers.mjs` with the authenticated tool caller and the original
preflight baseline. Pass its result as `downloadMarkers` to
`compareTrackedOwnerPersistedState` for the same release-state snapshot.

`TRACKED_MARKER_OWNER_CONFLICT` means another download already claims the
proposed owner, including a case variant or a discovery alias. Check both
download records before proceeding. `TRACKED_MARKER_INVENTORY_INCOMPLETE`
means the listing is short or hides an unverified installed marker. A
matching adapter can confirm a foreign assignment in the release snapshot.
If the adapter cannot supply that evidence, keep the operation on hold.

The marker and batch recovery readers issue up to three independent reads
at once. Use an authenticated client supporting concurrent reads. For each
group, every download receipt must match before any original in that group
is hashed. Failure waits for outstanding reads and stops later groups.
The result keeps launch order. This does not schedule concurrent writes.

The list supplies positive installed markers only. Reconciliation checks the
original request against the full inventory for duplicate Nexus identities.
The reader compares the download ID set with the baseline, verifies each
archive generation and owner, and brackets reads with matching snapshots and
context. A missing visible marker, missing receipt or unrelated drift still
requires review. Never clear a lock or replay an operation based on this
reader alone. Check staged files, profile flags, rules and deployment separately.

### New Game Plus 1.5.0 on Vortex 2.12.0

Only the reviewed single patched ZIP for Cyberpunk 2077 Nexus 15043 file
191786 is admitted by the NG+ renderer. Its host uses the DDR source chain
with the dedicated NG+ predicate. Run `tracked-ddr-212.test.mjs` with
`VORTEX_212_SOURCE_REPO` and `tracked-ng-212.test.mjs` for the two changed
source digests and the exact binary admission. Keep the 42 original MD5
entries and verify all 42 staged hashes after native replay of the single
NGPlusModSettings.reds patch. Require matching owner and release-state digests
across the return to stock before settlement. Activation and deployment
require their own checks.
