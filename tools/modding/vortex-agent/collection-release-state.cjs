'use strict';

const crypto = require('node:crypto');

const SCHEMA = 'sorted-object-keys-arrays-ordered-Date-ISO-v1';
const ATTRIBUTES = ['modId', 'fileId', 'fileMD5', 'version', 'source', 'downloadGame'];
const AUTOMATION = ['deploy', 'install', 'enable', 'start', 'minimized'];
const ORDER_SELECTOR = new Set(['id', 'idHint', 'archiveId', 'fileMD5', 'tag']);
const MAX_ROWS = 12000;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const sha = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const EMPTY_LIST_SHA256 = sha([]);

function requireData(ok, code = 'COLLECTION_RELEASE_STATE_UNAVAILABLE') {
  if (!ok) throw Error(code);
}

function canonical(item) {
  if (item instanceof Date) return item.toISOString();
  if (Array.isArray(item)) return item.map(canonical);
  if (item && typeof item === 'object') {
    // Preserve arbitrary own keys (including __proto__) without allocating
    // an intermediate pair for every nested field in large collections.
    const sorted = {};
    for (const key of Object.keys(item).sort()) {
      if (key in sorted) Object.defineProperty(sorted,key,{value:canonical(item[key]), enumerable:true});
      else sorted[key] = canonical(item[key]);
    }
    return sorted;
  }
  return item;
}
const releaseRulesSHA256 = rules => Array.isArray(rules) && rules.length === 0
  ? EMPTY_LIST_SHA256 : sha(canonical(rules));

function entries(value) {
  requireData(value && typeof value === 'object' && !Array.isArray(value));
  const rows = Object.entries(value);
  requireData(rows.length <= MAX_ROWS, 'COLLECTION_RELEASE_STATE_LIMIT');
  return rows.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
}

function projectedRules(value) {
  requireData(Array.isArray(value) && value.length <= MAX_ROWS);
  // Ordering expressions must be understood by the release verifier. Other
  // rule content remains covered by the original record and rule digests.
  return value.map(rule => {
    requireData(rule && typeof rule.type === 'string');
    if (!['before', 'after'].includes(rule.type)) return {type:rule.type};
    const reference = entries(rule.reference);
    requireData(reference.length > 0 && reference.every(([key, field]) =>
      ORDER_SELECTOR.has(key) && typeof field === 'string'), 'COLLECTION_RELEASE_ORDER_RULE_UNSUPPORTED');
    return {type:rule.type, reference:Object.fromEntries(reference)};
  });
}

function readCollectionReleaseState(api, selectors, {gameId, profileId}) {
  const state = api.getState();
  const native = state.persistent;
  requireData(gameId === 'cyberpunk2077' && selectors.activeGameId(state) === gameId
    && selectors.activeProfileId(state) === profileId && native?.profiles?.[profileId]?.gameId === gameId,
    'STALE_ACTIVE_CONTEXT');
  const nextProfileId = state.settings?.profiles?.nextProfileId;
  requireData(nextProfileId === undefined || nextProfileId === profileId, 'PROFILE_TRANSITION_PENDING');
  const automation = Object.fromEntries(AUTOMATION.map(key => [key, state.settings?.automation?.[key]]));
  requireData(Object.values(automation).every(value => typeof value === 'boolean'));
  const allMods = entries(native.mods);
  const targetMods = entries(native.mods[gameId]);
  requireData(targetMods.length > 0);
  const activeFlags = native.profiles[profileId].modState ?? {};
  const profiles = entries(native.profiles).map(([id, profile]) => ({
    id, gameId:profile.gameId, recordSHA256:sha(canonical(profile)),
    modState:Object.fromEntries(entries(profile.modState ?? {}).map(([modId, flag]) => {
      requireData(typeof flag?.enabled === 'boolean');
      return [modId, {enabled:flag.enabled}];
    })),
  }));
  const mods = targetMods.map(([id, item]) => {
    const attributes = item.attributes ?? {};
    requireData(typeof item.state === 'string' && (item.type === undefined || typeof item.type === 'string'));
    const rules = item.rules ?? [];
    const fileOverrides = item.fileOverrides ?? [];
    requireData(Array.isArray(fileOverrides) && fileOverrides.length <= MAX_ROWS
      && fileOverrides.every(value => typeof value === 'string'));
    const selected = ATTRIBUTES.filter(key => attributes[key] !== undefined);
    requireData(selected.every(key => ['string', 'number'].includes(typeof attributes[key])));
    const record = canonical(item);
    // Reuse only an enumerable data property, never a second read of an accessor.
    const ruleHash = rules.length && Object.hasOwn(record,'rules')
      && Object.getOwnPropertyDescriptor(item,'rules')?.value === rules
      ? sha(record.rules) : releaseRulesSHA256(rules);
    return {id, state:item.state, type:item.type ?? '', archiveId:item.archiveId ?? null,
      installationPath:item.installationPath ?? id, enabled:activeFlags[id]?.enabled === true,
      attributes:Object.fromEntries(selected.map(key => [key, attributes[key]])),
      recordSHA256:sha(record), rules:projectedRules(rules), ruleHash,
      fileOverrides:[...fileOverrides], fileOverridesSHA256:fileOverrides.length === 0 ? EMPTY_LIST_SHA256 : sha(canonical(fileOverrides))};
  });
  const downloads = entries(native.downloads?.files);
  const result = {
    gameId, profileId, automation,
    tags:targetMods.map(([id,item]) => {
      const referenceTag = item.attributes?.referenceTag ?? null;
      const referenceTags = item.attributes?.referenceTags ?? [];
      requireData((referenceTag === null || typeof referenceTag === 'string')
        && Array.isArray(referenceTags) && referenceTags.length <= MAX_ROWS
        && referenceTags.every(tag => typeof tag === 'string'));
      return {id, referenceTag, referenceTags:[...referenceTags]};
    }),
    raw:{serializationSchema:SCHEMA, mods, profiles,
      downloads:downloads.map(([id, item]) => ({id, state:item.state, recordKeys:Object.keys(item).sort(),
        recordSHA256:sha(canonical(item))})),
      gameDownloads:downloads.filter(([, item]) => Array.isArray(item.game)
        ? item.game.includes(gameId) : item.game === gameId).length},
    otherGames:Object.fromEntries(allMods.filter(([id]) => id !== gameId)
      .map(([id, inventory]) => [id, sha(canonical(inventory))])),
    nativeEffects:false, diskDeploymentVerified:false,
  };
  requireData(Buffer.byteLength(JSON.stringify(result)) <= MAX_CAPTURE_BYTES, 'COLLECTION_RELEASE_STATE_LIMIT');
  return result;
}

module.exports = {readCollectionReleaseState, releaseRulesSHA256};
