# Faster mod lifecycle work

Enable/disable and a single deployment use the running adapter. New own-local
Cyberpunk ZIPs also use the [resident stock installer](STOCK-LOCAL-INSTALL.md);
they no longer require a temporary helper. General Nexus updates, replacement
and removal still need their separately reviewed native routes.

## Own-local installation checks — 3 November 2026

The installer separates live context/path/tools checks from process enumeration
during read-only preparation. Six fresh process probes remain at entry, both
native dispatches, the final post-await installation hook, post-install proof and
post-fsync completion publication. Process absence is never cached. Other writes
retain their existing policy. Diagnostics count all context checks, so
`context_checks.calls` is not a PowerShell invocation count.

Six serial isolated official Vortex 2.9.1 fixtures used identical 219-byte ZIPs,
an existing disabled mod and one-second progress observation cadence, in
baseline/candidate/candidate/baseline/baseline/candidate order:

| Variant | Install request samples (ms) | Median (ms) |
| --- | --- | --- |
| Baseline, 14 full process probes | 6,233; 6,304; 6,085 | 6,233 |
| Candidate, 6 full process probes | 3,719; 3,755; 3,786 | 3,755 |

The median request was about 40% shorter in this small fixture. Each run included
receipt finalization and its actual progress observations (six baseline/four
candidate). Nested metrics overlap and cannot be summed. All six independent
checks passed installed bytes, existing-mod/profile preservation, collision
refusal, deployment ownership/hardlinks, restoration and ordinary-session
preservation. Three samples per variant do not establish collection throughput,
cold-disk behavior or a latency guarantee.

A prior pilot had two successful runs and a WMI inventory failure before fixture
creation. Its failed attempt remains in the evidence. The formal comparison used
the same repaired fixture reader for both variants: complete Toolhelp/.NET
inventory and process generations rather than WMI or command lines. PID reuse
cannot pass the before/after process-preservation check.

## Check the intended mods before preparing a helper

The source adapter now exposes `read_mod_lifecycle` for 1–20 exact installed mod
IDs. It uses one Vortex state snapshot and performs no filesystem scan, hash,
download, dispatch, profile switch or helper activation.

This inline JSON example uses PowerShell 7.3 or newer with standard native
argument passing. Windows PowerShell 5.1 can use
[an argument file](COLLECTION-DOWNLOADS.md#request).

```powershell
node tools/modding/vortex-agent/bridge.mjs --call read_mod_lifecycle '{"gameId":"cyberpunk2077","modIds":["EXACT_INSTALLED_MOD_ID"]}'
```

For an update, inspect the old provider's installed ID. For removal, inspect the
candidate IDs together. The result includes:

- enabled/reference flags in every profile for that game, including profiles
  pending removal; malformed flags remain `null` with an unknown counter;
- incoming `requires` matches through Vortex's native matcher, including
  repository/file references and ignored rules. `recordedFileId` is the file ID
  stored on the rule. `exactFileId` is populated when the native version policy
  requires that file and the rule has no tag shortcut. A fuzzy version or an
  unavailable policy classifier leaves `exactFileId` unset (`null`). Native
  collection rules can carry a tag even when the author specifies an exact
  policy. A null value alone cannot establish whether an update is allowed;
- references to each archive ID from mod records across all games.

This avoids starting a helper just to discover a known old provider, an enabled
copy in another profile or a collection's recorded file and version policy. The older
`find_mod_dependents` matches only explicit ID references and is not equivalent.
The new read does not decide whether the new download satisfies each dependency.

No raw state, comments, account data or full rule references are returned. Limits
are explicit; missing native matching or an oversized scan fails rather than
returning a truncated success. `effectsAllowed`, `installationSupported`,
`removalSupported` and `diskDeploymentVerified` remain false. Empty results do
not prove a package or archive is safe to remove: staging aliases, deployed owners,
preferences, archive integrity and retained build inputs still need separate
checks.

The new read requires the new resident extension bundle. Reloading just the
bridge cannot add it to an older host. Build/package checks do not establish
native loading. On the maintained workspace, the 30 October upgrade was verified
through the actual running reader: ten profiles, 344 game mods and 506 rules,
with unknown profile flags reported as zero. Before/after session values and the
deployment manifest matched; this does not establish gameplay or removal safety.
Coordinate any host upgrade; do not restart Vortex during another chat's install
or a user's game test.

## Avoid repeated work without losing freshness

For new single-own helpers prepared by `prepare-native-helper.mjs`, the final
new-payload proof uses an independent physical reader. Every payload file is
fully hashed again. Its metrics are recorded as `freshPayloadProof` in the payload
receipt. The shared collection/source cache is no longer cleared by that local
checkpoint. Subsequent guards still enumerate paths, check metadata, identities
and links, and rehash changed generations.

This does not change `physical-proof.cjs` or the tracked Nexus installer's final
full-checkpoint cache clear. Completed helpers remain frozen; prepare a new kit
and bind it freshly. [Preparation contract](NATIVE-HELPER-PREPARATION.md).

Plan admission now stops scheduling further receipt reads after an initial
blocking error. Up to four already-started reads settle before the client returns.
Successful plans still preflight every request ID and retain fresh context,
immediate receipt checks and terminal acknowledgement checks before later steps.
Ordinary inspections still collect all requested diagnostic results.

For larger collections, use the existing exact-pair download join for up to 100
Nexus pairs, batch enable/disable IDs and deploy once. Do not ask for every mod's
rules individually or deploy after each change.

Private collection Start now checks the renderer's native driver eligibility
before reading and hashing the reviewed archives. The effect still checks this
eligibility again with the original context.

Tracked archive matching indexes the download snapshot once per verification
pass. In a synthetic run with 244 required members and 461 download records,
20 alternating measurements after five warmups had median times of 5.71 ms
for repeated lookups and 0.31 ms for the indexed join. The two joins returned
identical records. This times only the metadata join, without native install,
disk hashing or deployment. Each later verification pass creates a new index.

## Evidence and limits — 30 October 2026

Two historical single-own installation receipts recorded 60 / 68 guard calls,
43.586 / 60.384 seconds in guards, and about 20.6 GB hashed in each operation.
Warm guards cost approximately 0.5–0.64 seconds. Those receipts identify a real
bottleneck; they are not a before/after measurement of this change.

Another historical Family receipt recorded 95 guards taking 126.575 seconds,
with eight warm samples of 1.145–1.255 seconds. Its physical reader recorded
1,297,000 observations but only 5,511 hashes: about 99.575% were cache hits.
Moving source hashing off-thread therefore leaves substantial metadata,
directory-inventory and synchronous process-enumeration work. These receipts
have different workloads and code checkpoints; they are not a controlled timing
comparison. Source-only offloading must not be described as eliminating the
whole install bottleneck.

The generated-helper benchmark used the same 512 protected 8 KiB files and two
4 KiB payload files: cold guard, independent payload proof, then full guard.
After two warmups, five alternating samples had these results:

| Measure | Before | After |
| --- | ---: | ---: |
| SHA-256 file reads | 1,028 | 516 |
| Bytes hashed | 8,404,992 | 4,210,688 |
| Physical observations | 1,028 | 1,028 |
| Median phase time | 342.69 ms | 183.21 ms |

The payload was fully rehashed; protected/source mutations still caused a fresh
hash and rejection. A separate synthetic plan with 100 steps plus deployment and
an already-used first request ID reduced receipt reads from 101 to 4, with zero
effects. Artificial delayed-read medians were 403.94 / 15.49 ms; these are not live
Vortex timings. No end-to-end live install/delete speedup is claimed.

A synthetic metadata check with 500 mods, 13 profiles and 20 selected IDs returned
identical per-mod details with one batch state read instead of 20 individual state
reads. This reduces agent requests and repeated inventory traversal; it does not
skip the native matcher for any target.

Verification: 307 maintained tests passed with a freshly compiled adapter and
the real pinned tracked-template fixtures, with no skips. This includes the new
read through the actual compiled HTTP/SDK transport, bounded output, exact ID
serialization and refusal of extra arguments. All 21 recovery/bootstrap tests
passed. Independent follow-up review ran 64 focused tests covering mutations,
fresh payload metrics, plan admission and the new reader. No host acceptance was
performed on the running Vortex session.

## Next architectural boundary

A resident typed lifecycle worker could remove repeated helper activation and
retirement, but it must own a narrow reviewed contract rather than arbitrary
events or task code. Its next implementation gates are:

1. Early metadata preflight, followed by fresh disk/source/package admission.
   Immutable source proofs may be reused only while their physical generations
   and host identity remain unchanged.
2. A frozen operation plan with explicit old/new provider IDs, all-profile usage,
   incoming rules, archive SHA/CRC, staged payload, preferences and deployed owners.
3. One durable attempt/interlock per native effect and exact post-effect readback.
   Lost callbacks stop the queue for reconciliation, never a new request-ID retry.
4. For deletion, one ID at a time with a verified retained archive/payload keeper.
   The installed Vortex removal route permanently deletes files and can disable a
   mod before its pre-remove hook. Callback success is not terminal disk proof.
   Download deletion remains a separate operation with all-game archive closure.

A separate follow-up is a disable-only operation for one exact installed mod
in explicitly named profiles. Collection exclusions can leave an obsolete
mod enabled in an inactive development profile. The operation should bind
the current host and all affected profile records, preserve unrelated flags,
keep the active profile and deployment unchanged, and verify the selected
flags after the native action. Qualify against stock Vortex with an isolated
active and inactive profile pair before exposing it through MCP.

Capture per-field fingerprints for newly installed collection members before
a restart when exact persistent-record preservation matters. A whole-record
digest can differ after hydration even when the owner, archive, rules,
flags and full staged tree still match. Trace the changed fields from paired
snapshots before classifying a difference as bookkeeping.

There is no approved general install/remove worker yet. In particular, the
current native installer can prompt to ignore dependencies before offering
side-by-side installation; continuing changes collection rules. Removing the
helper guard would not make that route safe.

The internal [handle-owned transfer library](OWNED-FILE-TRANSFER.md) now provides
bounded new-only copying with retained parent/file handles and verified bytes.
It addresses one filesystem primitive; it does not yet replace the native
installer, establish extractor exit or measure a complete install speedup.

Build retention also needs an explicit consumer manifest: each canonical recipe
should name the exact source/variant archives and hashes it consumes, its current
output and any rollback keeper. Cleanup must preserve those referenced inputs.
An old filename or DEV suffix does not prove an archive is redundant. A reference
cache likewise needs a matching hash, completion receipt and expected outputs
before reuse; an incomplete attempt is held, not an accepted source or permission
to retry. The [API cache helper](PRISTINE-API-CACHE.md) now implements that status
and reconstruction boundary. The [keeper](KEEPER-RETENTION.md) retains declared
consumer artifacts and proves an isolated byte/archive restore. It grants no
deletion actions and does not establish native installation or exhaustive consumers.

## Update preparation measurements — 15 December 2026

Windows comparisons against 0.23.0. Except for the two live samples, times
are medians from alternating baseline and candidate runs after warm-up.
These are independent workloads. Do not sum them to estimate install time.

| Workload | Pairs | Before | After |
| --- | ---: | ---: | ---: |
| Eight concurrent first reads with synthetic data and real Windows PowerShell process startup, excluding DPAPI work | 6 | 2485 ms | 534 ms |
| Validate matching text and structured tool replies from one saved collection snapshot | 16 | 11.32 ms | 8.09 ms |
| Verify 1,365 synthetic hardlink pairs with 4 KiB files and legacy records requiring hashing | 6 | 944 ms | 727 ms |
| Preflight 245 distinct previous owners with injected 10 ms timers per lifecycle response | 6 | 214 ms | 122 ms |
| Offline publisher dry run with 50 compressed entries of 8 KiB each | 24 | 99.46 ms | 82.92 ms |

Cold credential reads now use two child processes in the model (SID and
one unprotect) instead of nine. Rotation invalidates the generation. Disk
hashing reuses a synchronous buffer within one capture. Lifecycle preflight
allows two outstanding read batches of up to 20 owners each, retaining
request order, per-batch errors and the final context check. Real renderer
work may serialize. Neither mutations nor deployment checks run in parallel.

Four fresh local client processes per version each made three simultaneous
health reads against the same running Vortex 2.12.0. In ABBA ABBA order,
medians were 1,430 ms and 800 ms from the first request to the last reply.
These short samples include authentication and transport, excluding Node
startup and module imports. They do not measure serialized requests.

A single live public comparison of the same eight Nexus projects took
1.272 s across eight requests and 0.300 s in one batch, with identical
results. Network latency varies. The [offline scale test](../tools/modding/nexus-cli/test_check_updates.py)
checks 238 unique projects in 30 batches. No uploads, installation, game
launch or end-to-end update timing were involved.

## Collection preparation and recovery — 15 December 2026

Independent Windows measurements against the previous serial paths. Each
number is a median of alternating runs on the same inputs after warm-up.

| Operation | Pairs | Serial | Updated |
| --- | ---: | ---: | ---: |
| 16 independent create and replay jobs with 8 KiB originals, installed Vortex 2.12 WASM | 6 | 1,460 ms | 942 ms |
| Offline payload compilation phase checking 96 synthetic deltas against 48 prior reports | 16 | 37.50 ms | 22.83 ms |
| Validate a newly captured download baseline with 435 mods, 598 existing downloads, one new download and 1,365 disk rows | 12 | 31.1 ms | 25.6 ms |

HDiff output hashes matched across serial and paired runs. Previous reports
are grouped by exact path, with each delta checked independently. Checkpoint
reuse lasts one invocation and requires fresh descriptor and SHA checks of
both files after publication. Stored checkpoints still require validation.
The last two samples model specific verification phases, excluding native
installation and actual collection throughput.

For comparable local measurements append `--report` to `check_updates.py`,
`publish.py`, `collection-hdiff.mjs`, `tracked-owner-patched-payload.mjs`
or [collection workflow commands](COLLECTION-RELEASES.md#timings-and-recovery).
Read `report.elapsedMs` on stdout. It excludes process startup and module
imports. The flag does not change effect permissions. Keep the publisher
in its default dry-run mode for benchmarks. No timing data is written to
installation, publication or patch receipts.
