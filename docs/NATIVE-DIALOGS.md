# Native installation questions

Use `read_native_dialog` and `respond_native_dialog` for the current first stock
installation question. Other questions may remain queued. Supported responses
are **Cancel**, **Ignore dependencies**, and **Update current profile**. The tools
never choose Update all profiles or remember an answer.

1. Read `read_native_preflight` for the active game/profile and filesystem pins.
2. Call `read_native_dialog` with that game and profile. Inspect the question and
   its eligible actions. Keep the returned dialog ID and fingerprint.
3. Call `respond_native_dialog` with the standard context pins, a new request ID,
   that exact dialog ID/fingerprint, and one eligible action. The observation must
   still be fresh and match the current first question.
4. Read the next question separately. After a lost reply, use
   `read_native_dialog_operation` with the original request ID. For Ignore or
   Update current profile, also call `reconcile_operation` with that same ID
   before considering another response.

The observed question survives separate MCP HTTP requests within the same Vortex
process and receipts workspace. Each request still uses fresh source/context
checks and its current mutation guard. Concurrent reads/responses refuse while a
dialog action is pending. Restarting Vortex requires a new observation; existing
attempts and control receipts still prevent replay. The retained control
history has a 15-second scan budget checked between filesystem reads. If the
scan exceeds that budget, the response holds. Each running renderer also
retains up to 4,096 attempted dialog keys in memory.

During a live stock 2.11.0 collection install, multiple installation
questions appeared between reading the first dialog and confirming it.
Two attempts refused with `NATIVE_DIALOG_FRONT_CHANGED`. Both failed before
invoking a response and left no global interlock. Reconcile the original
request. Once it proves no effects and no retained interlock, take a fresh
observation before answering the newly observed question with a new request.

Follow-up: add a bounded wait for the same first dialog ID and fingerprint
over an observation interval, and distinguish a different first ID from a
changed fingerprint on the same ID. Retain the final synchronous proof and
test both races, the expired wait, and an ambiguous post-response outcome
before exposing the wait to workflows.

Cancel is an abort-only control. It uses its own control journal and can answer a
question while an earlier operation's global interlock is retained. It does not
remove that interlock or claim the failed installation has been reconciled.
Ignore and Update current profile require the ordinary mutation guard. If the
ordinary guard cannot verify dismissal after invoking the callback, it retains
the global interlock. The ordinary guard can also verify dismissal and finish
before a separate failure writing the dialog control receipt. In that case,
`read_native_dialog_operation` can report `held` even if `reconcile_operation`
returns a matching completion with `terminalOperationVerified: true`. That
completion verifies dismissal only. Reconcile any retained interlock separately.
A missing or pending control receipt leaves the outcome unknown. Neither
inspection replays the response or clears an interlock.

Eligible actions describe what the question supports, not which mod caused it.
Before ignoring dependencies or updating, establish that it belongs to the
authorized installation and assess the affected dependencies separately.

The native source admission supports the reviewed Vortex 2.9.1 packages and
official Vortex 2.10.1, 2.11.0 and 2.12.0. Unknown source, changed context, unsupported
question shapes, stale observations and
ambiguous dialog IDs refuse before a response. No generic dispatcher, arbitrary
code, keyboard input or window automation is involved.

For official 2.11.0, the ASAR's renderer source map matches upstream commit
`9c785f8ae3741def2421d6a1ed66cf52b1035414` for `InstallManager.ts`,
`ExtensionManager.ts` and `actions/notifications.ts`. The two admitted question
shapes and `api.closeDialog` callback contract match the controller. Run
`wire.test.mjs` with `VORTEX_NATIVE_DIALOG_2110_APP_ASAR` set to the stock
`resources/app.asar` to check supported actions through the compiled MCP.
Add `--native-dialog-probe` to the paired 2.11.0 [native fixture](STOCK-LOCAL-INSTALL.md)
to exercise Cancel on a synthetic question in the official renderer and verify
that the ordinary profile stays intact. Use `--native-dialog-probe-all` for
Cancel, Ignore dependencies, and Update current profile. The additional actions
use synthetic stock question shapes and verify `remember=false`, delivery to
the native callback, both receipt ledgers, and unchanged synthetic profile and
mod state. Live mod updates, dependency overrides, tracked Nexus installation,
and collection wizard admission require separate evidence.

A successful response proves that the selected question disappeared. It does not
prove callback origin, archive identity, installation completion, rollback or disk
deployment. Verify those separately before continuing a release.

## Stock 2.12.0

The paired native dialog probe verified synthetic callbacks and queue changes.
The private installer probe separately confirmed that a previous-version
question still lacks an explicit target profile. Keep the profile-bound
answer on hold in this case. A successful synthetic callback does not prove
which profile a real installation would modify.

## Profile attribution for private collections on stock 2.11.0

The private collection policy leaves a previous-version question pending when
it cannot establish the affected profile. Stock **Update current profile**
affects the profile captured by the installer. The active profile shown in
Vortex and the collection's requested profile are insufficient evidence of
which profile that callback will change.

The stock collection driver names its requested profile in
`install-dependencies`. The installer snapshots a shared dependency or
recommendation context before entering its install concurrency limiter. The
context has an empty item key and can be overwritten by a second request.
When the operation ends, the context retains its last profile even if the
depth returns to zero or the last writer is cancelled. A direct native
`mod-enabled` route also starts dependency installation without the collection
driver's event. These observations prevent a reliable join between the next
install question and the last observed dependency request.

The installer can also override the captured profile after resolving the
target game or an explicit install option. `will-install-mod` passes the caller's
options and a mod reference. The stock collection member path does not include
a profile option, and the event does not export the installer's resolved
profile. The previous-version prompt obtains a fresh dialog ID from the native
dialog system and supplies no install identity. Its callback uses the resolved
profile held by the installer.

Run the pinned-source regression alongside the native dialog checks above.
Point `VORTEX_EXTENSION_ADMISSION_REPO` at the local source clone containing
commit `9c785f8ae3741def2421d6a1ed66cf52b1035414`. Also set
`VORTEX_NATIVE_DIALOG_2110_APP_ASAR` to check the stock renderer's source map
against the same source hashes. The test executes the stock context code under
overlapping and cancelled operations and verifies the source path from
collection Start to the callback.

```powershell
node --test tools/modding/vortex-agent/stock-dependency-profile.test.mjs
```

Future automatic handling requires a native source hook at prompt creation.
Read the effective profile from the install closure, allocate the exact native
dialog ID, and bind both to a process-local, single-use install identity with
the game, archive, and old and candidate owners. Invalidate the binding when
the question is dismissed or its install is cancelled. Recheck the approved
profile, binding and current first question immediately before answering.

Qualify any changed host through source admission and an isolated fixture with
two profiles and real prior-version callbacks. The stock fixture should show a
question without authoritative profile evidence, zero automatic responses, and
unchanged flags and bytes in both profiles. The future hook fixture must prove
that a queued competing install or profile switch cannot cause a wrong-profile
response, that stale IDs cannot be reused, and that only the profile actually
bound to a valid answer changes.

### Native profile witness candidate

The [2.11.0 source patch](../tools/modding/vortex-agent/native-patches/vortex-2.11.0/previous-version-profile.patch)
takes the profile from the same install closure as **Update current profile**.
It associates the native dialog ID with the installation generation, dependency
run, source root, archive, and old and candidate owner IDs. The getter returns a
copy for the front dialog only while the matching installation and dependency
run are still active. Answering or dismissing the prompt retires the witness.

The source fixture applies the exact patch to the pinned upstream commit and
executes the stock dialog and immediate version-choice action. Its tests cover
competing prompts, an inactive DEV owner, profile switching, retired and
replaced installations, and the callback's profile-specific disable step.

```powershell
node --test tools/modding/vortex-agent/native-previous-version-profile-patch.test.mjs
```

The MCP response guard checks the witness against the approved session,
member, archive, owners and profile immediately before dispatch. The isolated
2.11.0 fixture verified the authenticated response receipt, active profile
selection, retained old bytes and inactive profile flags, then completed the
native Done transition. Dependency settlement still reads a shared profile
context; verify protected flags after installation. The original stock
renderer cannot attest to a dialog it already created.

The renderer-only 2.11.0 qualification uses an independent copy of the stock
application. The copied executable and native dependencies retain their
original bytes. The archive changes are confined to the production renderer,
its source map and its license inventory. The compiled adapter admits this
candidate for the private wizard only when the launch environment sets
`NEXUS_VORTEX_PROFILE_WITNESS_CANDIDATE` to the exact reviewed candidate ASAR
SHA-256. An opt-in still requires a successful hash and loaded-extension
review. Omit it on a normal launch of the unmodified stock application.
The source release includes the patch, its input and output pins, and the
source fixture. Qualifying another renderer build requires its own candidate
admission and native verification before enabling profile-bound responses.

The stock Pause route also clears the shared install queues and removes
tracking for the running member. The pause promise proves neither dismissal
of the native question nor settlement of the install closure waiting on it.
Keep mid-question recovery separate from the existing MCP Pause route for
settled collections.

Use the isolated private wizard fixture with
`--wizard-private-dialog-cancel-probe` to exercise a real version-choice
callback when the old owner is enabled only in the inactive profile. The
fixture saves each exact Cancel receipt and checks the profiles, collection,
old owner, downloads and staged bytes. Stock can leave the member marked
`installing` with a retry pending and the dialog queue empty.

`--wizard-private-dialog-cancel-pause-probe` follows that state with the native
Pause event inside the fixture. The paused history can show the member as
`downloaded` before collection postprocessing runs. Stock
`postprocessCollection` separately applies collection rules and explicitly
requests deployment. Use the postprocessing witness and manifest readback
before drawing any conclusion about restart readiness. The fixture parks one
enabled synthetic owner with automatic deployment disabled. Stock Pause still
deploys the pending file, and the fixture verifies the resulting bytes and
restores its original sentinel through Vortex. The production MCP Pause tool
retains its separate settled-session contract.
