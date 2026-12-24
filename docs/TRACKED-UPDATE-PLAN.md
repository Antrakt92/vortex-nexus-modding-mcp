# Check a tracked Cyberpunk update on Vortex 2.12.0

Start in `tools/modding/vortex-agent`. Keep inputs, outputs, scoped logs and
the baseline in a private task directory. All commands here are read-only.
Use lowercase SHA-256 of exact file bytes. For stdin, use a binary pipe that
preserves UTF-8 bytes and line endings. A successful command can report
`held` or `evidence_only`. Inspect the result before proceeding.

## Plan before changing anything

```text
node owner-review.mjs batch-plan INPUT_SHA256
```

Pass a JSON object on stdin with `profileId` and an ordered `sources` array.
Use 1–32 tracked downloads total. Keep local DEV builds, disabled versions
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
The maintained patched candidates are exact DDR and NG+ builds. Private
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

## Reconcile a hold

* For a partial registration, keep the original intent and call the existing
  [ledger and marker readers](TRACKED-NEXUS-HELPER-REVIEW.md#selected-archive-markers-in-large-inventories).
  Only after proof of settlement, use `reviewRemainingBatch` in
  `tracked-remaining-review.mjs` for the supported plain ZIP remainder. It
  excludes released owners and checks the retained files, disk and original
  archive generations again. It cannot retry or unlock an operation.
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
