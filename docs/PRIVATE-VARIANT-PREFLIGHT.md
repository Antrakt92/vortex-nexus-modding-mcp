# Check private collection variants before Stage

Use the [offline SDK helper](../tools/modding/vortex-agent/private-variant-preflight.mjs)
to find installed variants sharing a patched member's canonical archive. It
only examines supplied data. Every result has `nativeEffects:false` and
`startApproved:false`.

Use the full, unmodified `read_collection_release_state` result for the
intended Cyberpunk profile. For a capture, pass the state inside the capture.
Supply one entry per distinct reviewed patch tag with an independently
confirmed `no_reuse` result for the exact rule and owner inventory. Bind its
canonical download ID independently to the reviewed original. A release
snapshot alone cannot prove that binding or reproduce the native matcher.
Never infer it from an owner name, a Nexus mod ID or an empty archive field.
If those observations are unavailable before Stage, leave the question open.

Example from the repository root using a local snapshot and synthetic IDs

```js
import {readFileSync} from 'node:fs';
import {preflightPrivateVariants} from './tools/modding/vortex-agent/private-variant-preflight.mjs';

const state = JSON.parse(readFileSync('release-state.json', 'utf8'));
const report = preflightPrivateVariants({
  state, gameId:'cyberpunk2077', profileId:'current',
  reviewed:[{tag:'member', status:'no_reuse', canonicalDownloadId:'exact',
    rollbackProfileId:'backup'}],
});
console.dir(report, {depth:null});
```

Keep the report local. Each row lists every exact `archiveId` match in this
game and the same-game profiles that enable each owner. An empty profile
list includes owners without an explicit flag. A rollback profile is optional
for diagnosis. The helper never chooses one from the other profiles.

| Reason | Interpretation |
|---|---|
| `NO_ARCHIVE_COLLISION` | No owner in this snapshot shares the download ID. |
| `DISABLED_ONLY` | All matching owners remain registered. None is enabled in a same-game profile. |
| `OTHER_PROFILES_ONLY` | Another profile uses a matching owner, but the active profile has none enabled. |
| `MULTIPLE_ACTIVE_OWNERS` | The current profile enables several variants. Review each before planning a migration. |
| `ROLLBACK_OWNER_UNCONFIRMED` | The same active owner must also be enabled in the named rollback profile. |
| `ACTIVE_AND_ROLLBACK_REVIEW_REQUIRED` | The flags match. Review the migration, legacy owners, files and native rollback selection separately. |
| `INELIGIBLE_ARCHIVE_OWNER` | A collection or an owner outside the installed state shares this archive. |
| `CANONICAL_DOWNLOAD_UNCONFIRMED` or `INVALID_ROLLBACK_PROFILE` | Recheck the archive inventory or the supplied profile. |

Read `blockers` alongside the individual reasons. It lists additional
constraints for a migration covering every supplied collision. Each matching
tag needs one primary owner and all remaining owners as legacy variants.

| Blocker | Current Start limit |
|---|---|
| `LEGACY_OWNER_LIMIT` | At most 8 legacy owners per tag in addition to its primary owner. |
| `MIGRATION_LIMIT` | At most 8 tags requiring migration. Tags without collisions do not count. |
| `TOTAL_OWNER_LIMIT` | At most 20 primary and legacy owners combined. |
| `VARIANT_AUTODEPLOY_ENABLED` | A migration requires automatic deployment to be off. This check leaves the setting unchanged. |

An empty list does not clear a row-level issue or authorize Start.
The release projection exposes each store key as the mod ID. It can flag
a conflicting native ID but cannot prove that the native record contains
an ID at all. It also omits the native install specification, the full
file list and staged file contents. Start independently checks owner IDs,
matcher results, rollback rules or file-list evidence, and file proofs.

`incomplete` means the input could not support the comparison. Check the
top-level reason or individual rows. Obtain a fresh full snapshot if the
context changed, records were omitted or flags disagree. The SDK cannot
detect every omission from a hand-edited snapshot. `observed` covers only
the supplied tags.

The [Start guard](../tools/modding/vortex-agent/private-collection-activation.cjs)
checks every matching owner, including disabled ones, because profiles share
staging. The original migration requires a primary owner enabled in both
profiles. Disabled siblings may accompany it. Existing reviews keep that
contract. The retained route below requires a new review and matching adapter.

## Preserve an inactive group and its working version

Use this route when the current working mod is a local replacement, or when
the original must be disabled separately before Start. An archive name or
similar mod ID never establishes the working version.

1. While the working versions are still enabled, check profile clone readiness.
   Preserve a [verified rollback profile](STOCK-LOCAL-INSTALL.md) containing
   all of them. Record the exact working mod ID per tag. Do not switch profiles.
2. With separate approval and automatic deployment off, disable the working
   versions and competing collection roots only in the target profile. Preserve
   all installed records and archives. Capture the full inventory again.
3. Obtain complete staged file maps for every canonical sibling and working
   counterpart. Use relative paths with forward slashes and lowercase SHA-256
   digests. Call the offline planner with the same input as above.

```js
import {planRetainedVariants} from './tools/modding/vortex-agent/private-variant-preflight.mjs';
const plan = planRetainedVariants(input, {
  rollbackProfileId: 'backup',
  workingOwners: new Map([['member', 'local-working-mod']]),
  trees: new Map([['canonical-owner', originalFiles], ['local-working-mod', localFiles]]),
});
```

A null draft means stop and read the blockers. A draft supplies only the
`variantMigration` rows for a **new** review. Never replace the review of a
staged root. Retain the old root and use a distinct reviewed Stage identity.
The planner checks metadata only. It cannot grant permission to start.

Stop on `VARIANT_CANONICAL_RETENTION_UNPROVEN`. Vortex 2.12 can replace an
unused archive owner before Done. When the working owner uses a different
archive, retaining that working version alone does not protect the original.
At least one installed canonical owner must be enabled in another same-game
profile. The guard deliberately does not rely on inferred collection membership.
Do not enable a mod in somebody else's profile to satisfy this check.

Each `retainedRollback` pins the working mod ID, archive ID, complete file
map, record digest and rollback profile digest. The common profile must keep
that version enabled with no canonical sibling enabled. The working version
must contain every patched destination. The same canonical owner may serve
both roles when the file maps agree. All trees together count toward the
20-owner and 4,096-file limits. Start checks the trees and native selection
of up to 512 enabled rollback dependencies. A changed selection, missing
working file, reactivation or profile drift holds the operation. Reconcile
the existing request after any uncertain result. Never replay Start.

Use the [private workflow](BACKGROUND-COLLECTION-WIZARD.md) for native patch
readiness and independent Start and Done checks. Two isolated Vortex 2.12.0 runs verified a single synthetic patched
member through Stage, Start, Done, Deploy and conflict refresh. One used
the canonical owner in rollback with a disabled sibling. The other used a
local replacement in rollback and a canonical owner enabled in a separate
profile. Both retained the old files. Stock recorded a redundant disable
timestamp on canonical owners. The comparison allows this only for reviewed
canonical owners in the target profile. Neither run tested an entire real
collection or authenticated Nexus downloads.

Run the synthetic checks with
`node --test tools/modding/vortex-agent/private-variant-preflight.test.mjs tools/modding/vortex-agent/private-collection-activation.test.cjs`.
