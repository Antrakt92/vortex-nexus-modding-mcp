import { validDownloadId } from './download-identity.cjs';
import { indexReleaseRows } from './release-inventory.mjs';

const invalid = 'INCOMPLETE_RELEASE_STATE';
const validId = id => validDownloadId(id) && id.trim().length > 0;
const incomplete = reason => ({status:'incomplete', reason, rows:[], blockers:[], nativeEffects:false, startApproved:false});

// Mirror provePrivateVariantMigration's plan bounds. Each collision requires
// one primary owner and every remaining owner as a retained legacy variant.
function migrationBlockers(rows, deploy) {
  const collisions = rows.filter(row => row.owners.length > 0);
  const blockers = [];
  let total = 0;
  for (const {tag,owners} of collisions) {
    total += owners.length;
    if (owners.length - 1 > 8) blockers.push({code:'LEGACY_OWNER_LIMIT',tag,count:owners.length - 1,limit:8});
  }
  if (collisions.length > 8) blockers.push({code:'MIGRATION_LIMIT',count:collisions.length,limit:8});
  if (total > 20) blockers.push({code:'TOTAL_OWNER_LIMIT',count:total,limit:20});
  if (collisions.length && deploy) blockers.push({code:'VARIANT_AUTODEPLOY_ENABLED'});
  return blockers;
}

// Advisory only. The canonical binding and no_reuse observation are inputs.
// Only provePrivateVariantMigration can check the live matcher and rollback proof.
export function preflightPrivateVariants({state, gameId, profileId, reviewed} = {}) {
  if (gameId !== 'cyberpunk2077' || !validId(profileId)
      || state?.gameId !== gameId || state.profileId !== profileId) return incomplete('CONTEXT_MISMATCH');
  if (state.nativeEffects !== false || state.diskDeploymentVerified !== false
      || state.raw?.serializationSchema !== 'sorted-object-keys-arrays-ordered-Date-ISO-v1'
      || [state,state.raw].some(value => value.truncated || value.partial || value.complete === false))
    return incomplete(invalid);
  if (!Array.isArray(reviewed) || !reviewed.length || reviewed.length > 4096)
    return incomplete('NO_REUSE_BINDINGS_REQUIRED');
  const bindings = new Map(), tags = new Set();
  for (const row of reviewed) {
    if (row?.status !== 'no_reuse' || typeof row.tag !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(row.tag)
        || !validId(row.canonicalDownloadId) || tags.has(row.tag) || bindings.has(row.canonicalDownloadId))
      return incomplete('INVALID_NO_REUSE_BINDING');
    tags.add(row.tag);
    bindings.set(row.canonicalDownloadId, {tag:row.tag, rollbackProfileId:row.rollbackProfileId, owners:[]});
  }
  let inventory;
  try {
    inventory = indexReleaseRows(state, {gameId,profileId}, {
      validId, invalid, duplicate:'DUPLICATE_RELEASE_ID', mismatch:'ACTIVE_FLAG_MISMATCH',
    });
  } catch (error) {
    if (![invalid,'DUPLICATE_RELEASE_ID','ACTIVE_FLAG_MISMATCH'].includes(error.message)) throw error;
    return incomplete(error.message);
  }
  const {mods, profiles, downloads} = inventory;
  if (!mods.size) return incomplete(invalid);
  const byId = new Map();
  for (const mod of mods.values()) {
    if (!(mod.archiveId === null || validId(mod.archiveId)) || !validId(mod.state)
        || typeof mod.type !== 'string') return incomplete(invalid);
    const binding = bindings.get(mod.archiveId);
    if (!binding) continue;
    const owner = {modId:mod.id, state:mod.state, type:mod.type, enabledProfileIds:[]};
    binding.owners.push(owner);
    byId.set(mod.id, owner);
  }
  for (const profile of profiles.values()) {
    if (!validId(profile.gameId)) return incomplete(invalid);
    if (profile.gameId !== gameId) continue;
    for (const [id,flag] of Object.entries(profile.modState)) {
      if (flag.enabled) byId.get(id)?.enabledProfileIds.push(profile.id);
    }
  }
  const rows = [];
  for (const [canonicalDownloadId,{tag,rollbackProfileId,owners}] of bindings) {
    const download = downloads.get(canonicalDownloadId);
    const active = owners.filter(owner => owner.enabledProfileIds.includes(profileId));
    let reason;
    if (state.raw.gameDownloads < bindings.size || download?.state !== 'finished' || download.installedForOtherGame === true)
      reason = 'CANONICAL_DOWNLOAD_UNCONFIRMED';
    else if (rollbackProfileId !== undefined && (rollbackProfileId === profileId
      || profiles.get(rollbackProfileId)?.gameId !== gameId)) reason = 'INVALID_ROLLBACK_PROFILE';
    else if (!owners.length) reason = 'NO_ARCHIVE_COLLISION';
    else if (owners.some(owner => owner.state !== 'installed' || owner.type === 'collection'))
      reason = 'INELIGIBLE_ARCHIVE_OWNER';
    else if (!active.length) reason = owners.some(owner => owner.enabledProfileIds.length)
      ? 'OTHER_PROFILES_ONLY' : 'DISABLED_ONLY';
    else if (active.length > 1) reason = 'MULTIPLE_ACTIVE_OWNERS';
    else if (!active[0].enabledProfileIds.includes(rollbackProfileId)) reason = 'ROLLBACK_OWNER_UNCONFIRMED';
    else reason = 'ACTIVE_AND_ROLLBACK_REVIEW_REQUIRED';
    rows.push({tag, canonicalDownloadId, rollbackProfileId:rollbackProfileId ?? null, reason, owners});
  }
  return {status:rows.some(row => ['CANONICAL_DOWNLOAD_UNCONFIRMED','INVALID_ROLLBACK_PROFILE'].includes(row.reason))
    ? 'incomplete' : 'observed', gameId, profileId, rows, blockers:migrationBlockers(rows,state.automation.deploy),
    nativeEffects:false, startApproved:false};
}
