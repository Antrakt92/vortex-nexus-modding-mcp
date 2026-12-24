# Find reusable collection downloads

Use the bridge's read-only `find_collection_downloads` tool before preparing
downloads or native installation for a batch of collection members. Supply the
expected active game and exact Nexus mod/file pairs, rather than archive names.
It reads the bounded download inventory once per batch, checks context before and after,
and returns only the candidates for the requested files. It does not call Nexus,
open archives, import files, install, enable, deploy or change Vortex state.

## Request

```json
{
  "gameId": "cyberpunk2077",
  "files": [
    {"nexusModId": 123, "nexusFileId": 456},
    {"nexusModId": 234, "nexusFileId": 567}
  ]
}
```

The numbers above are examples. Use exact file IDs established by the project's
public-metadata workflow. Both IDs must be positive safe integers. The request
accepts 1–100 pairs, rejects unknown fields, and collapses duplicate pairs while
reporting `requestedCount` and `uniqueCount` separately. It never switches games
or profiles to make a request fit. A wrong active game stops before inventory.

With the existing runtime workspace selected, use inline JSON in PowerShell
7.3 or newer with standard native argument passing:

```powershell
node tools/modding/vortex-agent/bridge.mjs --call find_collection_downloads '{"gameId":"cyberpunk2077","files":[{"nexusModId":123,"nexusFileId":456}]}'
```

Windows PowerShell 5.1 can pass the same arguments in an ordinary UTF-8 file
up to 1 MiB. This example writes a BOM-free file and cleans up its own temporary
input:

```powershell
$requestFile = [IO.Path]::GetTempFileName()
try {
    [IO.File]::WriteAllText($requestFile, '{"gameId":"cyberpunk2077","files":[{"nexusModId":123,"nexusFileId":456}]}', [Text.UTF8Encoding]::new($false))
    node tools/modding/vortex-agent/bridge.mjs --call find_collection_downloads --args-file "$requestFile"
} finally {
    Remove-Item -LiteralPath $requestFile
}
```

Use the established absolute bridge entrypoint from another working directory.
The local tool supports older adapters with a 500-entry limit. An adapter with
[inventory paging](NO-RESTART-WORKFLOW.md#inspect) can report up to 10,000 rows.
Existing MCP clients need to reload their bridge process to discover client
changes. The CLI loads current code.

## Interpret the compact result

`status: "ok"` means the requested reads and validation completed. It does not
mean the collection is ready. Every result has `metadataOnly: true`,
`archiveIntegrityVerified: false` and `snapshotAtomic: false`. Check
`inventoryLimit` for the current reader's limit. Each requested file contains
the following fields.

| Field | Meaning |
| --- | --- |
| `availability` | `finished`, `active`, `paused`, `redirect`, `failed`, `not_observed` or `unknown` |
| `candidates` | Downloads with a verified, unambiguous matching game/mod/file identity |
| `duplicateCandidates` | More than one verified candidate; `null` when uniqueness is not established by a complete observation |

Finished candidates take priority over active, paused, redirected and failed
ones, in that order. The updated adapter includes `redirect` by default.
The client asks explicitly for all seven states on older adapters.
The complete candidate list retains every observed matching state; no candidate
is selected or removed automatically. Each candidate exposes only download ID,
state, size and optional `installedModId`. This field is Vortex tracking metadata
for an installed-mod marker that names the requested game. Current installation,
enabling and deployment require independent evidence.

`not_observed` means no verified pair appeared in the observed inventory. It is
not proof that the file is absent from disk or safe to download again. Downloads
without verified Nexus identities are counted in `unverifiedIdentityCount` and
are never guessed into a requested pair; local-only packages can contribute to
this count. Use the native lifecycle's exact archive/identity checks before
effects. A finished state does not prove file size, SHA-256 or ZIP CRC on disk.

A capped or failed read or a malformed row returns `partial` and an MCP error.
Unseen requested files become `unknown`. A legacy read that reaches 500 rows
keeps valid observed matches with uncertain uniqueness. For paged reads, a
changed generation, incomplete page, unsupported capability, duplicate ID or
failed page discards the entire list. A failed context check also discards
candidate associations. A reply that exceeds the final encoded MCP limit can
return `INSPECTION_RESPONSE_TOO_LARGE` without any candidates.

Results are current observations, not an atomic transaction or a saved plan.
Later operations must repeat their own context, identity and archive guards.
The existing `download_nexus` reuse/ambiguity guards and native install workflow
remain the authority for authorized effects; this helper grants no extra scope.

## Work avoided and verification limits

For up to 100 pairs, the MCP tool makes two health checks around one legacy
read or a sequence of pages. A page normally carries 500 rows. With explicit
support for 2,000 rows, the bridge requests that size until the host returns
a smaller encoded page. It then uses 500 for the remaining pages and keeps
the original generation. MCP initialization runs once per bridge session.
The CLI also performs its ordinary preliminary health check.
One index joins the bounded inventory to all unique requests, rather than making
one native inventory query per requested file or sending every unrelated row
back to the agent. The general session inspector and this tool share their
context/error/cap handling in `session.mjs`.

The native download projection and acquisition-matching scan also reuse one
fresh Nexus game-catalogue read per synchronous scan and index numeric IDs
once. Duplicate IDs stay ambiguous. Unrelated mod/file pairs are filtered
before resolving numeric game metadata in the matching scan. No
cache survives an operation: later reads and final effect preflights reload the
catalogue. A truncated or changed file, duplicate JSON key or failed catalogue
read leaves numeric game identity ambiguous for that scan. The next scan
reads the catalogue again. Domain-only records need no catalogue read.

The adapter checks cached installer mod and file IDs against the primary
download IDs, including the project named by the cached file. A file with
contradictory game, origin or collection metadata cannot qualify as a verified
Nexus original. The acquisition
matcher considers both reported pairs, so a conflict cannot make a tracked
file look safe to fetch again. Cached IDs alone cannot qualify an archive
for reuse. These producer checks require the updated adapter.

The regression fixture reduced catalogue reads from 100 to one for 100 numeric
game records, while retaining duplicate and ambiguity refusals. This is an
operation-count result, not a measured whole-workflow speedup. The native
optimizations require a separately verified host-extension upgrade; the new
bridge-local batch tool already works with the existing curated host reads.

Local checks:

```powershell
node --test tools/modding/vortex-agent/catalog-snapshot.test.mjs tools/modding/vortex-agent/collection-downloads.test.mjs tools/modding/vortex-agent/inspection-client.test.mjs tools/modding/vortex-agent/session.test.mjs tools/modding/vortex-agent/inventory-page.test.cjs tools/modding/vortex-agent/inventory-large.test.mjs
```

The broader adapter/receipt/process suites and compiled-artifact wire check
remain required for native producer changes. Metadata matching, archive checks,
native installation, disk deployment and gameplay acceptance are separate gates.

## Check the stock update prompt offline

Run `node --test tools/modding/vortex-agent/collection-update-native-source.test.mjs`
with `VORTEX_TYPESCRIPT` pointing to the reviewed TypeScript 5.9.3
`lib/typescript.js`. Set `VORTEX_212_SOURCE_REPO` to the official 2.12.0 Git
checkout. For the historical comparison, set `VORTEX_EXTENSION_ADMISSION_REPO`
to a Git cache containing the pinned 2.9.1, 2.10.1 and 2.11.0 commits.
Each group skips independently when its inputs are absent. An unexpected
compiler or source digest fails the check.

The 2.12.0 dialog passes the description and content flag to a new Markdown
component. Its acquisition handler still matches the earlier source.
The test exercises both callbacks using modeled React components and events.
**Later** closes the prompt without resolving a URL. **Download Update**
requests the matching revision with installation disabled. The model
stops at that request, before any network transfer. It does not verify
a live prompt, a completed download or a new installation.
