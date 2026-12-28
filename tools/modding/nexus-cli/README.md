# Nexus CLI installation

Stable shell entrypoint for the pinned community CLI.

The examples below run from the repository root. From elsewhere, invoke the
wrapper by its full path; it derives the workspace from its own location. Set
`NEXUS_WORKSPACE` to an absolute directory to keep runtime files elsewhere.
Installation uses `<workspace>/local-state/nexus-cli`; no personal drive is built in.

Pinned community tool: [vadimtrifonov/nexusmods-cli](https://github.com/vadimtrifonov/nexusmods-cli), MIT,
release 1.1.1, source commit `494f061e9f277414c4df306826b4d92cd1e6b90c`.
The Windows x64 distribution requires a separately installed .NET 10 runtime.
ZIP size 377388 bytes; GitHub release asset SHA256
`4790715ab94847757eb405c6442dae8dcc73c2f656ec43c367038b7b79c5812d`.
`install.py` downloads/reuses that exact asset, verifies hash and ZIP CRC, refuses
changed installed files, and writes the executable pin to
`<workspace>/local-state/nexus-cli/installation.json`. No global PATH change.
The installer rejects reparse points in output paths, including dangling links.
It checks all existing files and the receipt before extraction and unpacks the
same in-memory archive bytes whose size/hash passed verification.
New files are published only after their contents are flushed to disk. An
interruption during a write leaves the final path available for a retry.
The installer rechecks the pinned runtime files and their physical generations
after flushing the staged receipt and before publishing it.
Before launch, the wrapper checks the executable, shipped DLLs and runtime
configuration against pins from that archive and refuses reparse paths.
Pass flags and values as separate PowerShell arguments. The wrapper preserves
literal quotes, spaces and empty strings in Windows PowerShell 5.1 and
PowerShell 7, including when capturing the output in a pipeline.

To install or reuse the verified release, run this explicit installation command
from the repository root; it may download the pinned asset:

```powershell
python tools/modding/nexus-cli/install.py
```

Then check the installed version and run a public search:

```powershell
& "tools/modding/nexus-cli/nexusmods.ps1" --version
& "tools/modding/nexus-cli/nexusmods.ps1" search --game cyberpunk2077 --query "SPLAT" --field name-stemmed --limit 3
```

## Scan a Cyberpunk collection for later uploads

Use [check_updates.py](check_updates.py) from a maintained checkout with Python 3.
Input is a UTF-8 JSON object with 1–500 positive game-scoped integer pairs,
for example `{"gameId":"cyberpunk2077","files":[{"nexusModId":32312,"nexusFileId":191797}]}`.
The default only plans the requests. For an authorized public metadata check:

```powershell
python -B tools/modding/nexus-cli/check_updates.py REQUEST.json
python -B tools/modding/nexus-cli/check_updates.py REQUEST.json --apply-read
```

The reader groups distinct projects into serial batches of eight. Each call
sends public mod IDs and the game number to Nexus GraphQL v2 without account
credentials. Current file IDs stay local. It does not follow redirects, retry
failed requests or download files. Each response is capped at 4 MiB.
The reader rejects ranged responses, conflicting length declarations and
any declared length that differs from the received byte count. The only
supported transfer encoding is a single `chunked` header without `Content-Length`. The results array
has a separate serialized budget below 8 MiB.

- `planned` performs no network access. `complete` means every requested pair
  was found in a validated listing for a project with published status.
  The same request reads the page status and checks the project ID on every file.
  A hidden or unverified project appears in issues even if it lists MAIN files.
  `modStatus` reports Nexus metadata. `hasValidatedListing` describes the whole
  nonempty listing and does not guarantee a particular file is present.
  `downloadAvailability` remains `unknown` because no download is attempted.
- `partial` exits 2. Check `issues` and preserve successful rows. Resolve only
  the missing pairs before deciding on an update. HTTP 401, 403 and 429 stop
  later batches. A GraphQL error tied to a specific project excludes all its
  pairs while keeping validated results for other projects in the same response.
  An ambiguous error excludes the entire batch. The query expects a plain
  `modFiles` list. A response with `hasNext: true` or any entries in
  `pending`, `incremental` or `completed` also excludes its batch, even when
  the last fragment reports `hasNext: false`. If two published listings assign one Cyberpunk
  file ID to different projects, `conflicting_file_ids` identifies the affected
  projects even across batches. Never interpret a missing result as up to date.
- `newerUploads` compares positive integer Unix seconds. Equal timestamps are
  excluded. Values past year 9999 UTC (such as modern millisecond timestamps)
  and blank names, versions or categories invalidate that project's listing.
  Each label must contain a letter, number, punctuation mark or symbol.
  NUL and unpaired surrogates invalidate only the affected listing. Invalid
  JSON, including literal NaN or Infinity, invalidates the response batch.
  Later uploads can be optional files, other branches or older
  versions. Check group, category and version, then inspect candidate
  requirements and file dependencies through the wrapper. A null size is
  unknown. Verify original bytes through Vortex before installation.

## Read the nexusmods CLI result

Basic public research works without authentication. Inspect JSON `status`, `data`,
source-attributed `errors` and `meta`. For the `nexusmods.ps1` wrapper, both
`complete` and `partial` exit 0 and `failed` exits 1. The separate
`check_updates.py` scanner exits 2 for a partial result. Preserve the wrapper's
decimal IDs and sizes as strings, and distinguish game-scoped IDs from global v3 IDs.

Use `--help` or `inspect --help` for the current command contract. Search uses
`--offset`/`--limit`; uploaded-file lists use `--file-offset`/`--file-limit`;
indexed contents use `--content-offset`/`--content-limit`. Compare returned counts
with reported totals before claiming full coverage. File-list options cannot be
combined with a selected `--file`; `--contents` needs that selected file.

Author-declared requirements and file-specific dependencies are separate evidence,
not compatibility proof. Selected-file dependencies may require existing Nexus
authentication; an unavailable section does not justify configuring a key for
ordinary anonymous metadata work. An empty contents index does not prove an
archive is empty. Managed downloads, installation and deployment use Vortex.

For future file-dependency queries or publication, configure a personal Nexus API key
once in an interactive terminal:

```powershell
& "tools/modding/nexus-cli/nexusmods.ps1" auth set
& "tools/modding/nexus-cli/nexusmods.ps1" auth status
```

`auth set` validates a hidden-input key and saves it in Windows Credential Manager.
Do not send the key in chat, command arguments, environment, or plaintext files.
The source-verified target `skill-nexus` is shared by the guarded publication runner's
`--credential windows-cli` mode. No Vortex credentials are extracted.
During initial inspection the target was absent. Historical setup evidence recorded
configuration and CLI/publisher validation of a Premium key. Anonymous and authenticated
live search/inspection/indexed-contents checks succeeded in that setup session; these
are not current account-access guarantees. The indexed query returned
109 entries for the selected public test file; only three were requested, not a full audit.

If terminal paste fails, copy only a newly generated key to the Windows clipboard,
then explicitly run:

```powershell
python "tools/modding/nexus-cli/credential_setup.py" --from-clipboard
```

This personal-use helper validates the key with Nexus before writing the same
source-verified Credential Manager target. It refuses redirects, outputs only status
and Premium boolean, and never writes the key to arguments/environment/files.
It does not read the clipboard unless explicitly invoked. After successful setup,
clear the key from the clipboard and revoke any key exposed in chat/logs.
