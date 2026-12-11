# Offline Vortex binary patches

Use this for reviewing or rebasing the binary patches of a collection prepared
for official Vortex 2.11.0 and 2.12.0. Each receipt records the actual container digest. The CLI runs the installed, hash-pinned
`hdiffz.wasm` via WASI in a worker. It may read the installed
`C:/Program Files/Vortex/resources/app.asar`. The collection inputs and generated
outputs live in task-owned local state. Node 22.2 or newer with `node:zlib.crc32`
and WASI is required. No package install is needed.

Upstream Vortex source is commit `9c785f8ae3741def2421d6a1ed66cf52b1035414`.
The native entry points are `src/main/src/bsdiff/wasm.ts`, `patch.ts` and
`worker.ts`. Creation uses `-s -BSD -f`. Application uses `--patch -s-8m -f`.
The renderer's `collections/util/binaryPatching.ts` rejects a patch if
`patchBytes - 130 > originalBytes * 0.2`. Original CRC matches the renderer's
uppercase eight-digit CRC32. The earlier renderer `hdiff.wasm` ABI is
incompatible with this host.

## Run a plan

Place the plan and all its inputs in a dedicated subdirectory beneath
`D:/Modding/Nexus/local-state`, `F:/GitHub/Nexus-Modding-Tools/local-state` or
this checkout's `local-state`. Use ordinary copies of the curated author
original and desired target bytes. Paths inside the plan are relative to its
parent directory. The output field names a new directory there.

For creation the row is shaped as follows.

```json
{
  "schema": "collection-hdiff-plan/1",
  "output": "rebased",
  "operations": [
    {
      "id": "nca-traffic",
      "action": "create",
      "original": {
        "path": "inputs/original.bin",
        "sha256": "<lowercase SHA-256>",
        "crc32": "<uppercase eight-digit CRC32>"
      },
      "target": {
        "path": "inputs/desired.bin",
        "sha256": "<lowercase SHA-256>"
      }
    }
  ]
}
```

To replay an existing patch use `action: "apply"`, add
`patch: {"path":"inputs/reviewed.diff","sha256":"<lowercase SHA-256>"}` and set
`target` to `{"sha256":"<lowercase SHA-256>","bytes":1234}` with the exact expected
postimage size. A plan may contain up to 512 uniquely named operations. The
runner verifies supplied source digests, original CRC, BSDIFF40 header, native
size cap and replay SHA before exporting each result.

```powershell
$plan = 'D:/Modding/Nexus/local-state/my-collection-patches/PLAN.json'
$pin = (Get-FileHash -LiteralPath $plan -Algorithm SHA256).Hash.ToLowerInvariant()
node tools/modding/vortex-agent/collection-hdiff.mjs --plan $plan --sha256 $pin
```

Creation emits `<id>.diff`. Replay emits `<id>.patched`. Completion is
`NATIVE-HDIFF.json`, which records the exact plan, ASAR, codec and per-operation
SHA-256, CRC and byte counts. An operation failure instead writes
`NATIVE-HDIFF-FAILED.json` with its ID, error code, measured original and
patch sizes, expected target size where known, native ceiling and the
verified rows exported earlier in that invocation. Unknown measurements
remain null. Retain the output for inspection and use a new output
directory for the next attempt. An output directory without the completion
receipt does not qualify the batch. Package only deltas from a complete, reviewed
batch and use each row's original CRC32 in the recipe. A successful replay
does not establish native installation or deployment.

## Verify

```powershell
node --test tools/modding/vortex-agent/collection-hdiff.test.mjs
```

The offline checks cover plan validation and the cap. On a host with the
official installed ASAR they also exercise the exact WASI binary against
fixture bytes, including independent apply and SHA/size/CRC refusals.
