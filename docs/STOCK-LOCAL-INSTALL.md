# Install a new local ZIP through MCP

`install_local_archive` installs one new own-local Cyberpunk ZIP through the
official Vortex installer. It leaves the mod disabled and does not deploy it.
The extension stays installed; agents do not generate a temporary plugin or
restart Vortex for each mod.

This path supports the reviewed **official Vortex 2.9.1, 2.10.1, 2.11.0 and 2.12.0** packages
and extension sources. It does not require a Vortex fork, application patch or UI automation.
The stock event/callback approach was investigated from
[Doodlebot](https://github.com/doodlum/vortex-doodlebot/tree/3b78fdfba1d1d07858908fffea53b32d46033df1).
Its automatic dialog and FOMOD responders are not included.

## Inherit one ordering rule

On an admitted stock Vortex 2.12.0, use this optional step **after** a successful
`install_local_archive` and **before** switching owners. Check the running tool
list for both commands. The source change alone does not update a loaded client.
Use an exclusive maintenance window with the game closed, automatic deployment
off, no active transfer, session, dialog or tool, and the previous winner still
enabled and deployed. Keep the replacement disabled.

1. Pass the six context fields from the installation (game and profile IDs,
   three paths and `filesystemIds`, excluding its request ID) to
   `read_reviewed_after_rule`. Supply `installRequestId` from the completed
   installation, `priorId` for the previous winner, `ruleOwnerId` for the new
   own ZIP, `targetId` for the other enabled provider and `conflictPath` as a
   game-relative path with forward slashes.
2. Check the returned manifest, file and rule hashes against the intended change.
   The new rule applies to the whole mod. The file is evidence of overlap and
   does not limit ordering to that file. Review other collisions first.
3. For an authorized change, call `add_reviewed_after_rule` with the same inputs,
   the returned `reviewSHA256` and one new stable `requestId`. The adapter
   repeats the checks and dispatches a single stock `ADD_MOD_RULE`. Only
   the replacement's rules can change. Vortex may mark deployment pending.
4. After a lost reply or duplicate ID, call `reconcile_operation` with the
   original write ID. Never resend under another ID to bypass uncertainty.
   Check the enabled flags and the replacement's single rule with
   `list_mod_rules`. Activation, deployment, conflict refresh and independent
   disk verification remain separate steps under their own authorization.

This route requires an exact non-ignored prior after reference, an empty new
rule list, default deployment types, no file overrides on these three records,
a unique staging folder per owner and the prior manifest winner hardlinked to
the game. The original managed ZIP must still match its installation receipt
and the entire new staging tree. Shared replacement profiles are refused.

The graph checks persisted rules including disabled owners and native metadata
for enabled mods plus the replacement. Native metadata lookup may use cache or
network. A filename without MD5 stops review before Vortex can emit a download
hash update. A reverse path, ambiguous match, changed review, stale receipt or
unknown context stops the operation. This proves the proposed edge for the
observed state only. Recheck conflicts before using a different profile or set
of enabled mods.

## Before installation

1. Read `health` and retain the active game/profile, three canonical paths and
   `filesystemIds`. Keep the same context; never switch profiles to fit old pins.
2. Call `read_local_install_readiness`. This verifies the actual running package
   path and the loaded extensions against reviewed source hashes. A new host or
   unknown/changed extension refuses installation until its sources are reviewed.
3. Prepare the own ZIP, record its exact size and SHA-256, and choose one stable
   `requestId`. The filename must use ASCII letters, digits, dots, underscores or
   hyphens, begin with a letter/digit, end in lowercase `.zip`, and fit 120 characters.
   Its basename becomes the expected Vortex mod ID.

The ZIP validator checks CRCs, paths, sizes, link attributes and duplicate names
without extracting files. Limits are 64 MiB compressed, 256 MiB uncompressed and
4,096 entries. Supported file roots are:

- `archive/pc/mod/`
- `r6/scripts/`
- `r6/tweaks/`
- `r6/input/*.xml` for Input Loader XML files directly under that directory
- `red4ext/plugins/`
- `bin/x64/plugins/cyber_engine_tweaks/mods/`

FOMOD, Vortex override instructions, unsupported ZIP extra fields and files
outside those roots refuse. This first path is for our ordinary build ZIPs;
it is not a general installer for every Nexus archive.

## Install, verify, enable and deploy

Call `install_local_archive` with the normal write pins plus:

| Field | Value |
| --- | --- |
| `requestId` | Stable operation ID, 8 to 80 letters/digits/underscores/hyphens |
| `archivePath` | Absolute path to the approved own ZIP |
| `size` | Exact archive byte count |
| `sha256` | Lowercase SHA-256 |

The tool refuses an existing mod/directory name, an already tracked archive or
any metadata match. Reuse the existing tracked/native workflow for those cases;
renaming a package is not a recovery procedure or permission to replace a mod.

Installation imports the ZIP once, checks the imported copy, then calls native
`start-install-download` with `allowAutoEnable:false`. Original and imported
archive generations remain pinned. An awaited native hook rechecks context,
sources and metadata before installation. It rejects foreign installs/removals
and prevents a later metadata match from reaching native replacement selection.

Success returns the exact `modId` and `downloadId`, an installed-record check,
`enabled:false`, and a count of payload files whose staged hashes were verified.
The installed tree must contain the exact ZIP file set. File and directory
generations are checked again before the completion receipt is published, so a
changed tree leaves the original operation held for reconciliation. Existing mod
records and all profiles must remain unchanged. The original
operation intent covers both native stages.

After success, review the mod's resources and priority, then use the existing
`set_mods_enabled` / reviewed enable plan and one final `deploy_mods`. Verify
deployment owners, protected bytes and staging/game hardlink identity separately.
An installation receipt is not deployment or gameplay proof.

For several new own ZIPs, use the existing
[reviewed plan](NO-RESTART-WORKFLOW.md): exact install steps first, then explicit
activation and at most one final deploy. Each step retains its original receipt.
An uncertain installation stops later installs, activation and deployment; inspect
the original attempt before preparing any remaining work.

The CLI fallback uses the same tool and credentials:

```powershell
node tools/modding/vortex-agent/bridge.mjs --call read_local_install_readiness '{}'
# Pass the reviewed JSON arguments to --call install_local_archive.
```

## Progress and waiting limits

While the call is running, call `reconcile_operation` with its original request
ID to read `installDiagnostics`. Poll at most once per second. The observation
includes the current phase, `waitReason`, elapsed milliseconds, remaining budget,
exclusive `phaseTimes` and metric call counts/durations. Nested metrics overlap;
do not add them together as total installation time. Diagnostics contain fixed
labels and numbers, without raw host state or authenticated URLs.
Context-check counts include inexpensive preparation checks as well as full
process checks. They are not a count of PowerShell invocations. Fresh process
checks remain at native effect/permission boundaries and before completion
publication; no earlier observation of process absence is reused.

The work budget is 240 seconds, starting after the mutation lock is acquired
(the lock itself waits at most 30 seconds). Host/source and metadata waits are
capped at 30 seconds each; native callbacks at 120 seconds each. Every wait also
uses the remaining work budget. The bridge transport allows 300 seconds.
Synchronous file/process checks cannot be interrupted by a JavaScript timer;
the budget is checked at operation boundaries. Durable receipt finalization is
not canceled or raced against a timeout.

Success and guarded failures include a final diagnostic snapshot. Reconciliation
reports `installDiagnosticsSource` as `live`, `retained` or `unavailable`, with
separate `diagnosticsIssues`. A small immutable `.diagnostics.json` sidecar may
retain the final observation alongside the original receipts. Missing or corrupt
diagnostics do not invalidate a completion, prove success, clear an interlock or
authorize a retry. Older operations remain valid without diagnostic records.
Before the attempt exists (including lock contention), diagnostics are unavailable.
An unavailable observation does not mean Vortex is idle or the operation failed.

## Refusal or lost response

When a dispatched local install loses its reply, the bridge uses up to five
seconds of the remaining transport budget to check the original request. It
polls only when the exact fresh attempt owns the pending lock. It returns a
normal acknowledgement only for an exact terminal success, a finished archive
a disabled installed owner and a fresh matching active context. It never submits a second installation. An
expired budget, uncertain outcome or foreign lock still requires reconciliation.

Keep the original request ID and call `reconcile_operation`. It reports matching
download records, the expected mod's observed state and the original receipts.
It never clears the interlock or replays installation. A native timeout does not
cancel Vortex. Failed/uncertain native work remains held, including its in-memory
guards, until explicit reconciliation and an authorized restart when needed.

`nativeMayContinue:true` means the adapter cannot rule out native work after
losing acknowledgement; it does not report current native activity. If completion
was already published but marker cleanup failed, the error is
`COMPLETION_PUBLISHED_CLEANUP_PENDING`. Inspect the published completion and
remaining markers; the adapter does not manufacture a contradictory failure.

Do not replay with another ID, change the workspace or delete a marker. A
pre-effect refusal can be corrected without pretending a native attempt ran.
Coordinate other chats and manual Vortex work during managed operations; this
tool does not claim atomic protection against arbitrary outside writers.

## Verify while the ordinary Vortex host is stopped

Use the native fixture when an unresolved collection operation makes launching
the ordinary profile unsuitable. The fixture starts the official Vortex
executable with isolated user data, a synthetic game and a separate authenticated
MCP listener on port 3702. The game executable in the fixture is a text
placeholder. The runner never opens the ordinary profile.

Start from the already verified adapter build in a separate workspace. Set
`NEXUS_WORKSPACE` to that build workspace and obtain the exact official Vortex
executable SHA-256 and installed Cyberpunk Support folder and index digest from
the reviewed local package and admission records. Then run:

```powershell
node tools/modding/vortex-agent/native-fixture.mjs --run --stopped-ordinary `
  --ordinary-workspace $ordinaryWorkspace --ordinary-manifest $ordinaryManifest `
  --vortex-exe-sha256 $vortexExeSha256 --support-extension $supportExtension `
  --support-index-sha256 $supportIndexSha256 --mcp-local-archive --with-existing-mod
node tools/modding/vortex-agent/native-fixture-verify.mjs $fixtureRoot
```

To recheck a retained run, pass its root followed by `--check-only`. The
verifier runs the same checks and prints the result without replacing the saved
independent verification.

Supply the absolute ordinary deployment-manifest path and the workspace holding
the unresolved operation. Keep the fixture and ordinary workspaces disjoint.
The runner checks the admitted app.asar and support source, confirmed stopped
state and inactive ordinary MCP port before and after launch. It samples the
fixture process identity during the run and compares the ordinary unresolved
operation and deployment manifest against their initial file pins. Leave any
failure receipt in place for inspection and close a remaining fixture only
through its verified native shutdown path.

For a coordinated own-archive plan, add `--own-local-plan`. For modeled
collection candidate assessment on the stock host, use
`--candidate-assessment` instead. These exercise disposable fixture data. They
do not establish installation, deployment or Done acceptance for the user's
collection.

On 2026-11-16 the adapter bundled for source release 0.9.0 passed the
stopped-ordinary fixture on official Vortex 2.9.1 with Cyberpunk Support 0.13.2.
Authenticated health, local install readiness and collection-session readback
succeeded. One ZIP was installed disabled, enabled and deployed, then disabled
and restored. A separate two-ZIP plan installed both disabled and used one final
deployment. The independent verifier checked the deployed owners, hashes,
hardlink identities, rollback, eleven durable completion records and clean
fixture shutdown. The ordinary deployment manifest and unresolved R13 marker
retained their file identity and bytes. The single tiny ZIP took 5.6 seconds
inside the guarded installer. The ordinary collection and Nexus downloads were
outside this run.

A separate run passed candidate assessment for compatible records, exact
conflicts, installer choices, ignored conflicts and pending profile changes.
The verifier confirmed the assessment preserved fixture state. During the run,
the process monitor resamples only a proven change within the owned fixture
process tree. Unrecognized processes or unverifiable identities fail the check.

## Verify official Vortex 2.10.1

The 2.10.1 admission manifest pins the signed Windows release installer,
the matching installed executable and ASAR, and the reviewed file closure
of all 122 bundled extensions. Cyberpunk Support 0.13.3 has separate pins.
The original 2.9.1 manifest still applies to that exact version.

The fixture can run alongside an ordinary Vortex instance. Use the same
fixture command with `--host-version 2.10.1` in place of
`--stopped-ordinary`, supply the exact 2.10.1 executable and support pins,
and omit `--ordinary-manifest` so the runner reads the active manifest path
from authenticated ordinary health. Keep the build in a separate workspace.
The runner independently compares the ordinary process cohort, profile, mod
inventory, deployment manifest, and unresolved operation if one exists.

The 16 November 2026 official-host run installed a synthetic ZIP disabled,
refused a duplicate, enabled and deployed it, then restored the original
bytes and hardlink identity. A two-ZIP plan kept both new mods disabled until
activation, deployed once and restored both original files. The independent
verifier confirmed eleven durable completions, matching deployed owners and
clean fixture shutdown. The ordinary active collection, deployment manifest
and unresolved operation marker were preserved.

The native dialog read identified a startup error outside the reviewed
installation questions and left its queue intact. The official 2.10.1
collection wizard and prompt transitions still require live acceptance.

On 2026-11-21, the stopped-ordinary mode also passed on official 2.10.1 with
no pending ordinary operation. The verifier checked authenticated profile, mod,
download, lifecycle and fingerprint reads before activation. Stock Vortex writes
the local `installed.gameId` and `installed.modId` association on the download
record after installation. Completion accepts that association only for the
verified installed mod and continues rejecting Nexus metadata.

The built HTTP dialog test can use the official 2.10.1 installation as its
source pin. Set `VORTEX_NATIVE_DIALOG_2101_APP_ASAR` to its `resources/app.asar`
and run `node --test tools/modding/vortex-agent/wire.test.mjs` with the built
artifact and prepared vendor tree. This test exercises modeled Cancel, Ignore
and Update current profile callbacks through the compiled MCP and its receipts.

## Complete inventories in paired tests

Use `inspect_session` for the active game and check the returned status.
`list_mods` and `list_downloads` are bounded samples. A sample cannot
establish that a particular owner or archive is absent.

Paired fixtures use the same paged reader as the session client. They retain
the host generation, total and a separate digest of the returned mod rows.
The host can redact display names after computing its generation. Both the
generation and the returned projection must match after shutdown. A missing
page, changed generation, duplicate ID or missing proof stops verification.
Re-run a paired fixture if its adapter advertised paging but an earlier runner
saved no proof. Older adapters without paging still require fewer than 500
mods. A failed page never triggers a fallback to a sample.

## Verify official Vortex 2.12.0

Use the paired fixture with `--host-version 2.12.0` and the executable digest
from the [2.12.0 manifest](../tools/modding/vortex-agent/stock-vortex-2.12.0-admission.json).
It binds the signed Windows executable, ASAR, bundled plugins and reviewed
user extensions to the [upstream source](https://github.com/Nexus-Mods/Vortex/tree/a1de492abd5e1a6a93c3ff53fe042023e1537167).
Verify `read_local_install_readiness` again after loading the adapter. A healthy
bridge alone cannot establish that the current sources are admitted.

For a paired run, wait for the ordinary host to be idle. Point
`NEXUS_WORKSPACE` at a separate, verified test build. The runner reads the
ordinary host before and after the test. The second Vortex process uses its
own home, application data, temporary files, receipts and synthetic game.

```powershell
node tools/modding/vortex-agent/native-fixture.mjs --run --host-version 2.12.0 `
  --ordinary-workspace $ordinaryWorkspace --vortex-exe-sha256 $vortexExeSha256 `
  --support-extension $supportExtension --support-index-sha256 $supportIndexSha256 `
  --own-local-plan --mcp-local-archive --with-existing-mod
# Use the root printed by the successful run.
node tools/modding/vortex-agent/native-fixture-verify.mjs $fixtureRoot
```

The 1 January 2027 run verified two disabled installs, one deployment,
restoration of the original file identities and eleven completed operations.
The paired inventory included 589 ordinary mod records with matching
generations and projection digests before and after the test.

If `runner-result.json` reports `FIXTURE_PROCESS_LIST_UNVERIFIABLE`, inspect
`processInventoryStage` on the result or its `restartResult`. A timeout, a
disagreement between Windows process lists and a change of identity all
stop the check. A null `remainingFixturePids` means the final inventory is
unavailable. An empty list requires a completed observation of both process
trees when a restart was requested. Keep the failed run intact. Later reads
can confirm current state but cannot validate the missing observation.

New paired private restarts record the second launch in `restart-process.json`
before the runner waits for exit. The verifier checks the PID, executable,
profile arguments, ordinary process list and release plan digest against
the other records. Older runs without this record retain their original
evidence limits.

Paired runs on 11 December 2026 verified import, disabled install, activation,
deployment, hardlink identity, restoration, and independent post-exit checks.
The download retirement probe also checked the watcher and Recycle Bin.
These fixtures use synthetic packages. Custom 2.11.0 renderers and tracked
side-by-side registration remain outside this stock admission.

## Verify official Vortex 2.11.0

To check an owned Input Loader package with the paired fixture below, add
`--input-loader-archive PATH --input-loader-archive-sha256 SHA256`. This
uses a pinned copy in the isolated fixture, verifies installation with the mod
disabled, and checks the imported ZIP, every staged file and absence from the
fixture game directory. The test does not launch the game.


The [2.11.0 admission manifest](../tools/modding/vortex-agent/stock-vortex-2.11.0-admission.json)
applies to own-local Cyberpunk ZIP installation. It pins the signed Windows
release installer, exact executable and ASAR, and the reviewed executable
closures for the official bundled extensions. Cyberpunk Support 0.13.3 retains
its reviewed bytes. The manifest also covers the exact installed Unity 1.0.7
and Far Cry 6 1.2.4 extensions, whose installers and relevant listeners are
scoped to their own game IDs. An unlisted extension or changed source refuses
installation. Collection controls retain their separate version scope.
See [native questions](NATIVE-DIALOGS.md) for 2.11.0 dialog admission and the
optional paired Cancel probe.

Use the paired fixture command above with `--host-version 2.11.0` and the
executable and Cyberpunk Support pins from the new manifest. The independent
verifier binds the fixture to the reviewed executable, ASAR and source
manifest, then checks disabled installation, deployment and restoration.

The 23 November 2026 paired run on the official 2.11.0 host verified one-ZIP
and two-ZIP plans, collision refusal, eleven durable completions, deployed
hardlinks and restoration of original files and identities. The fixture
closed normally. The ordinary active profile, mod projection, process
cohort and deployment manifest were preserved.

## When a collection would reuse stale patched files

Run `read_private_collection_patch_readiness` for the exact staged private
root and its review digest before Start. A `stale` row identifies the matched
installed owner, its archive ID, the destination and the expected SHA-256.
`isolated_clean_install_required` means the reviewed collection needs to be
tested from a clean instance before any replacement is considered.

Stock Vortex 2.11.0 skips installing dependencies that already match their
reference and install specification. The patch specification describes the
original CRC, so new patch bytes can produce a different destination without
invalidating the match. The binary patch worker runs during installation on
the pristine original. A forced reinstall of the same archive can trigger the
native replacement or variant flow even under a different archive name.
Depending on the native selection, Vortex can remove the old owner or disable
colliding owners in the target profile. `install_local_archive` covers own
local packages with different provenance and refuses tracked Nexus originals.

For a clean verification, use a separate Vortex instance with separate user
data, staging, downloads and deployment directories. Profiles in one instance
share installed records and staged bytes. Import the verified original from
the exact reviewed Nexus file and SHA-256, with no matching installed owner in
the isolated instance. Verify the review digest, run the private collection
Start and Done, and compare the staged and deployed destinations against the
reviewed target hashes. Keep the existing instance and its owner as rollback
inputs. Any later migration of that owner must account for its consumers,
profile flags, rules and rollback separately from the clean verification.

Run the paired 2.11.0 [required wizard fixture](BACKGROUND-COLLECTION-WIZARD.md#official-vortex-2110)
with `--wizard-private-stale-patch-probe` to check the held report and the
separate refusal of a direct Start request. Both use a synthetic package.

### Preserve an installed owner while testing a new patch variant

The isolated 2.11.0 fixture exercises stock `Start` and `Done` with an old
owner that is already deployed. Keep the two collection rules distinct by
ordering the same reviewed `hashes` rows differently. Every path and MD5 must
remain the same. The old rule still matches the old installed spec. The new
rule must report `no_reuse` and the selected download must be the one archive
owned by the old installed record.

The immutable private review binds each migrated member through
`variantMigration`. A row contains `tag`, `modId`, `rollbackProfileId` and
`files`, the exact relative-path-to-SHA-256 map of the full old staged tree.
If the same canonical download ID has other installed owners, add
`legacyOwners` containing `{modId, files}` for every other owner in that
archive group. Each tree is verified before Start and retained through Done.
For the original migration the selected owner must be enabled in the active
and rollback profiles. For a group already disabled in the active profile,
see the separate [retained review](PRIVATE-VARIANT-PREFLIGHT.md). All
listed legacy siblings must already be disabled in the active profile.
Set `rollbackRootId` and `rollbackTag` to bind the exact old collection rule
when the spec differs for reasons other than file-list order, including a
previous owner without a file list. The old rule must still resolve to the
specified old owner before and after the migration. The old root must remain
enabled in the rollback profile.

Call `read_profile_clone_readiness` for the active Cyberpunk profile. An
ordinary enabled mod with actionable dependency rules can trigger native
installation when stock sees its copied flags; these owners block the clone.

Use `clone_active_cyberpunk_profile` with the ordinary write context (`gameId`,
`profileId`, `requestId`, game/staging/download paths and their `filesystemIds`)
and a unique `cloneName`. It copies the stock profile directory and registers
one inactive profile with the original flags and features. Verify the returned
`clonedProfileId` against the fresh profile inventory; use that ID for the
immutable review. The operation has no profile-switch or deployment step.
Reconcile its original request before retrying an uncertain clone.

Use `read_deployment_automation` to capture the global auto-apply value and
pending state. Use `set_deployment_automation` with the ordinary write context,
`expectedEnabled` and `enabled` to change only that flag. Turn auto-apply off
before the migration and keep the game closed. Restore its original value
only after the final verified deployment. Enabling refuses a pending deploy,
which stock would otherwise schedule as soon as the flag changes.
Keep the old root and originals for recovery. For the original migration,
disable only the old root in the
target profile before Start so it does not compete with the new root. Use a new
root archive and immutable review after changing the file-list order. Re-read
patch readiness, start the exact new root, finish the verified session and
verify the final deployment. Confirm that the old owner, archive, rollback
flags and old root remain usable and that the target profile enables only the
new provider for those destinations.

Stock's collection postprocessing can request deployment even with automatic
deployment off. That request can race asynchronous binary patching. The final
verification still needs native completion, patched SHA-256, owner and
hardlink checks. Reconcile any external-change dialog or nonterminal attempt
before another operation. The fixture verifies the successful path with an
already deployed synthetic owner. It does not qualify concurrent dependency
installs or the full AUDIT5 collection.

Run the paired required wizard fixture with
`--wizard-private-patch-variant-probe`, then run `native-fixture-verify.mjs`
on its output. Append `--wizard-private-patch-variant-without-old-list` for
the rollback-root-anchored route. Both probes use a synthetic repository
identity and an ordinary archive in the isolated instance.

## Verification boundary

On 2026-11-03, an isolated instance of official Vortex 2.9.1 passed:

- direct native `start-install`, confirming Doodlebot's underlying event approach;
- the actual bundled MCP tool: import, disabled installation, enable/deploy and
  disable/deploy, checked through bytes, manifest ownership and hardlink identity;
- preservation of an existing disabled mod's record, all profile flags, staged
  bytes and file identity, plus collision refusal before effects;
- five durable completions, clean fixture exit and unchanged ordinary Vortex
  profile/mod inventory/deployment manifest/process identity.

The synthetic direct install took about 0.22 seconds. The curated import/install
request in the initial empty fixture took about 6.3 seconds including its guards.
These are individual tiny-fixture observations, not collection benchmarks.
No real collection install, Nexus update, interactive installer or gameplay
acceptance is established by those tests.

The adapter's legacy `install_download` remains disabled. `health.installSupported`
retains that general-install meaning; use `read_local_install_readiness` for this
narrower capability. Source release, native extension activation and client tool
rediscovery are separate checks.
