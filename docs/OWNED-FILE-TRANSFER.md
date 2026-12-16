# Handle-owned file transfer

`tools/modding/vortex-agent/owned-file-transfer.py` is an internal Windows x64
library for copying a bounded payload into a newly created directory. It is not
connected to Vortex, the bridge or an installation endpoint. Importing it and
constructing `OwnedFileTransfer` do not open files or create directories.

The guardian can also prepare a destination parent through its existing
`_HandleCustody` owner. Preparation opens only existing NTFS ancestors and
returns a source-created token; it creates no output directory. The observation
contains a detached native parent identity and one destination leaf. It exposes
no raw HANDLE.

`ArchiveTempLease.begin_transfer_prepared(guard, token)` verifies that the token
is still registered with its actual owner, belongs to the same handle pool, and
retains its original open parent. It borrows that exact handle instead of
reopening the destination path. The existing exclusive directory/file creation
and ZIP source checks still apply. Closing the guardian while its borrower is
active refuses; failures retain the borrower and partial output. The original
`begin_transfer(parent, identity, leaf)` path remains available.

`destination_observation()` reports the held destination directory's native
identity after acquisition. It does not grant registration or cleanup permission
and is unavailable after closing or poisoning the transfer.

## Acquisition and copying

The caller supplies an existing source root, an existing destination parent,
their independently admitted native identities, and one new destination leaf.
`acquire()` opens each ancestor through retained directory handles, refuses
reparse points, verifies the root identities and exclusively creates the new
destination directory. An existing target, including an empty directory or a
case alias, is refused. A source sibling such as `Owner.installing` below the
destination parent is allowed; overlapping source/final roots are refused.

`transfer(source_relative, destination_relative, expected_size, expected_sha256)`
uses slash-separated relative paths. Every output directory/file is created
new, relative to an already held parent handle. Source bytes are hashed before
copying, hashed during copying and checked for metadata drift. Destination bytes
are read back and hashed through the retained handle. Partial writes, unexpected
destination hardlinks and mismatching hashes stop the lease. No existing file is overwritten.

This first backend admits fixed local NTFS drives with a canonical
`HarddiskVolume` mapping, ASCII components, at most 32 path components and
512-character root/relative paths. Device names, traversal, ADS, tilde aliases,
trailing dots/spaces, network paths and SUBST mappings refuse. Bounds are 4,096
attempted files, 256 MiB per file and in aggregate, 16,384 retained handle entries
and 64 KiB copy chunks. These are admission limits, not measured memory usage.

## Identity domain

Both root pins have exactly this shape; numeric values are positive decimal
strings, bounded to 64 and 128 bits respectively:

```json
{
  "schema": "win-file-id128/1",
  "volumeSerialNumber": "NATIVE_VOLUME_SERIAL",
  "fileId": "NATIVE_FILE_ID"
}
```

Obtain pins from `FILE_ID_INFO` through independently admitted native handles.
The file ID is the little-endian integer representation of its 16 bytes.
Do not convert the bridge's untagged `dev:ino` into this schema: on the tested
NTFS volume, Node's device serial had 32 bits while native `FILE_ID_INFO` and
Python 3.14 exposed a different 64-bit value. Matching path strings do not repair
that difference. A future executor must bind both domains explicitly.

## Failure and lifetime

Keep the lease alive throughout copying and reconciliation. Errors expose
`error.lease`; cancellation preserves `KeyboardInterrupt`/`SystemExit` while
poisoning the lease. Native output-handle storage is registered before creation,
so an interruption after a successful kernel call does not lose ownership.
Acquisition, transfer and close are confined to the acquiring thread and refuse
reentrant/concurrent work. Status reads are observational and do not acquire that lock.

`status()` reports acquisition, poison, retained resources and close uncertainty.
`close()` releases handles only: it never deletes partial output or retries the
operation. Confirmed closed handles are forgotten individually. A close interrupted
after the native call remains uncertain and is never attempted again against a
possibly reused raw handle. Ordinary failed closes may be attempted explicitly;
they do not establish release. There is no automatic destructor or rollback.

Sharing restrictions block ordinary rename/delete of opened names and file writes
while held, including writes through another hardlink name. A separately opened
hardlink alias may still be renamed. They do not fence directory
contents: siblings or new hardlink names can still appear. The target directory
is visible before copying completes. This is not atomic publication, an ACL
sandbox or protection from privileged actors, existing writable mappings or
hostile drive-map changes. No `FlushFileBuffers`/power-loss claim is made.

All results retain `effectsAllowed:false` and `persistenceVerified:false`;
status also retains `nativeInstallAccepted:false`. These mean no installation
permit is granted, despite the explicit filesystem effects of this library.

## Verification and remaining integration

The [archive/temp custody lease](ARCHIVE-TEMP-CUSTODY.md) can lend its original
temporary-root handle to one already acquired transfer. Both share a lock and
aggregate handle limit; borrower handles close separately, before the parent's
archive/root handles. This is physical custody, not extractor-terminal admission.

Run the native suite explicitly; it is separate from the Node test glob and
Python `tests/` discovery:

```powershell
python -B tools/modding/vortex-agent/owned-file-transfer.test.py -v
```

On the tested Windows x64/NTFS host with Python 3.14, 22 cases passed with no
skips. They exercise actual creation, byte readback, hardlink write refusal,
junction refusal, partial outputs and handle release; injected failures cover
post-create cancellation, reentrancy and post-close interruption. Tests use
only their own ignored scratch roots and retain them for inspection.

Before native installation can consume this component, it still needs durable
intent/job binding, parent/owner admission, an accepted extractor lifetime and
handoff, registration/cleanup ownership, and complete isolated Vortex acceptance.
The current legacy extraction/removal paths cannot be made compatible by
releasing handles early or falling back to pathname copying/deletion. No native
installation or end-to-end speedup is established by this component.

## Disabled owner restore rehearsal

This is an internal Windows NTFS check for one reviewed, disabled Nexus owner.
It does not remove a mod, register it in Vortex or grant permission to do so.
The [metadata review](NO-RESTART-WORKFLOW.md) remains offline and reads no paths
from standard input. Run the disk checks separately, only on approved roots.

1. Retain the exact input and output of `previewOwnerRemoval`. Independently
   review the full installed payload as rows of `relativePath` (forward slashes),
   `bytes` and lowercase `sha256`. Include any approved postimages.
2. Call `prepareRemovalRehearsal(input, reviewed, payload)` in
   [owner-removal-review.mjs](../tools/modding/vortex-agent/owner-removal-review.mjs).
   It checks the on-disk manifest against the review, samples the deployed
   hardlink pairs and requires a separate single-link staging tree. It hashes
   that tree. It does not rehash unrelated deployed files or read the archive.
3. Preserve the exact packet and key order. In a trusted local caller use
   [owner-restore-rehearsal.py](../tools/modding/vortex-agent/owner-restore-rehearsal.py)
   with `rehearse(packet['context'], packet['modId'], packet['tree'], attempt_id)`.
   Use a new 8–80 character ASCII identifier with letters, digits, hyphens or
   underscores. The only destinations are new `local-state/owner-keeper-ID`
   and `local-state/owner-restored-ID` directories. The second copy comes from
   the keeper. All paths must satisfy the ASCII transfer contract. The upper
   bounds are 4,096 files and 256 MiB per tree. All three trees must fit
   within the available handle budget. The reader rejects different drive
   letters mapped to the same volume before copying.
4. Retain the receipt with the input packet. Compare `treeSHA256` and
   `contextSHA256` with that packet. The observation covers file names and
   ordinary data bytes during the run. ACLs, alternate streams, restart
   persistence, metadata restoration and native installation remain unproved.
   On interruption preserve both directories and reconcile before any new
   attempt. Never merge partial trees or repeat the same attempt.
5. Pin the original receipt independently using SHA-256 of compact ASCII JSON
   in original key order. In a fresh process call
   `verify_rehearsal(context, mod_id, tree, receipt, receipt_sha256)` before
   any change to the original. It reopens all three trees from fixed roots
   and the attempt ID. It checks full volume and file identities, generations,
   contents and directory membership. A mismatch or missing copy stops the
   review. The check cannot recreate files or authorize a managed write.
   This observation covers the three trees only. Recheck deployment and
   profile state separately.

Test with synthetic directories from the repository root.

```powershell
node --test tools/modding/vortex-agent/owner-removal-review.test.mjs tools/modding/vortex-agent/capture-disk-baseline.test.mjs
python -B tools/modding/vortex-agent/owner-restore-rehearsal.test.py
```
