'use strict';

const crypto = require('node:crypto');
const {isProxy} = require('node:util/types');

const SCHEMA = 'sorted-object-keys-arrays-ordered-Date-ISO-v1';
const ATTRIBUTES = ['modId', 'fileId', 'fileMD5', 'version', 'source', 'downloadGame'];
const AUTOMATION = ['deploy', 'install', 'enable', 'start', 'minimized'];
const ORDER_SELECTOR = new Set(['id', 'idHint', 'archiveId', 'fileMD5', 'tag']);
const MAX_ROWS = 12000;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
// Every projected download has these keys and a fixed-width hex digest.
// Charge all variable data, including the real IDs, key lists and states,
// to the original budget. At 12,000 rows even a second JSON encoding fits
// the 8 MiB bridge envelope. Keep the serialized projection byte-compatible.
const DOWNLOAD_FRAME_BYTES = Buffer.byteLength(JSON.stringify({
  id:'',recordKeys:[],recordSHA256:'0'.repeat(64),
}));
function fitsReleaseCapture(result) {
  const rows = result.raw.downloads.length;
  return rows <= MAX_ROWS
    && Buffer.byteLength(JSON.stringify(result)) <= MAX_METADATA_BYTES + rows * DOWNLOAD_FRAME_BYTES;
}
const sha = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const EMPTY_LIST_SHA256 = sha([]);
const LOCAL_DOWNLOAD = Object.freeze({
  schema:'local-download-fingerprints/1',
  limit:32, id:/^[A-Za-z0-9_-]{1,128}$/,
  keys:Object.freeze(['fileMD5','fileTime','game','installed','localPath','modInfo','received','size','state','urls']),
  fields:Object.freeze(['fileMD5','fileTime','game','installed','localPath','received','size','state',
    'modInfo.source','modInfo.meta.expires','modInfo.meta.fileMD5','modInfo.meta.fileSizeBytes',
    'modInfo.meta.fileVersion','modInfo.meta.gameId']),
});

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

const local = ok => requireData(ok, 'COLLECTION_RELEASE_LOCAL_DOWNLOAD_UNSUPPORTED');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// The legacy JSON digest omits undefined and coerces non-finite numbers. The
// optional narrower proof accepts only a bounded, lossless subset of that domain.
function localRecord(input) {
  let nodes = 0, chars = 0;
  function copy(value, depth) {
    local(++nodes <= 4096 && depth <= 16);
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') { local(Number.isFinite(value) && !Object.is(value,-0)); return value; }
    if (typeof value === 'string') { local((chars += value.length) <= 65536); return value; }
    local(typeof value === 'object' && !isProxy(value));
    const array = Array.isArray(value), proto = Object.getPrototypeOf(value);
    local(array ? proto === Array.prototype : proto === Object.prototype || proto === null);
    const keys = Reflect.ownKeys(value);
    local(keys.length <= 4096 && keys.every(key => typeof key === 'string' && key.length <= 512));
    if (array) local(keys.length === value.length + 1);
    const out = array ? [] : Object.create(null);
    for (const key of array ? Array.from({length:value.length}, (_,i) => String(i)) : keys.sort()) {
      local((chars += key.length) <= 65536);
      const property = Object.getOwnPropertyDescriptor(value,key);
      local(property?.enumerable && Object.hasOwn(property,'value'));
      out[key] = copy(property.value,depth + 1);
    }
    return out;
  }
  return copy(input,0);
}

function localBinding({downloadId,recordSHA256,fieldSHA256,remainderSHA256}) {
  return sha([LOCAL_DOWNLOAD.schema,downloadId,recordSHA256,
    LOCAL_DOWNLOAD.fields.map(key => [key,fieldSHA256[key]]),remainderSHA256]);
}

function fingerprintLocalDownload(downloadId, item, gameId, owner) {
  const record = localRecord(item);
  local(object(record) && JSON.stringify(Object.keys(record)) === JSON.stringify(LOCAL_DOWNLOAD.keys));
  const {game,installed,modInfo,urls,fileMD5,size} = record;
  local(record.state === 'finished' && Array.isArray(game) && game.length === 1 && game[0] === gameId
    && object(installed) && Object.keys(installed).length === 2 && installed.gameId === gameId
    && owner?.state === 'installed' && owner.id === installed.modId && owner.installationPath === owner.id
    && record.localPath === owner.id + '.zip' && Array.isArray(urls) && urls.length === 0
    && Number.isSafeInteger(size) && size > 0 && record.received === size && Number.isSafeInteger(record.fileTime)
    && typeof fileMD5 === 'string' && /^[a-f0-9]{32}$/.test(fileMD5) && fileMD5 === owner.attributes.fileMD5
    && owner.attributes.downloadGame === gameId && owner.attributes.modId === undefined
    && owner.attributes.fileId === undefined && [undefined,'unknown'].includes(owner.attributes.source));
  local(object(modInfo) && Object.keys(modInfo).every(key => ['source','meta'].includes(key))
    && [undefined,'unknown'].includes(modInfo.source));
  const meta = modInfo.meta;
  local(meta === undefined || (object(meta) && [undefined,''].includes(meta.sourceURI)
    && [undefined,'unknown'].includes(meta.source) && [undefined,gameId].includes(meta.gameId)
    && [undefined,gameId].includes(meta.domainName) && meta.details?.modId === undefined
    && meta.details?.fileId === undefined && meta.modId === undefined && meta.fileId === undefined
    && meta.nexus === undefined && (meta.expires === undefined || Number.isSafeInteger(meta.expires) && meta.expires > 0)));
  const recordSHA256 = sha(record);
  const fieldSHA256 = Object.fromEntries(LOCAL_DOWNLOAD.fields.map(key => {
    const field = key.split('.').reduce((value,part) => value?.[part],record);
    return [key,field === undefined ? null : sha([LOCAL_DOWNLOAD.schema,downloadId,key,field])];
  }));
  // Stock 2.12 queryDLInfo.ts stores the modmeta-db negative cache entry
  // (daa8935b, src/moddb.ts:489–505). Only its numeric expiry may be
  // separated. A changed source, new cache object or unknown key stays held.
  if (meta && meta.fileMD5 === fileMD5 && meta.fileSizeBytes === size && meta.gameId === gameId
      && meta.fileVersion === '' && meta.sourceURI === '' && meta.expires !== undefined
      && Object.keys(meta).length === 6) delete meta.expires;
  const remainderSHA256 = sha([LOCAL_DOWNLOAD.schema,downloadId,record]);
  const row = {downloadId,recordSHA256,fieldSHA256,remainderSHA256};
  return {...row,bindingSHA256:localBinding(row)};
}

// A game-filtered inventory page can omit a download's installed marker.
// Prove a foreign marker from the same canonical record as its digest. Omit
// the flag for missing, case-aliased or contradictory game assignments.
// Cleanup-only evidence. Never alter the normal release/registration digests.
function initialCacheProof(downloadId,item,gameId,owner){
  const {recordSHA256}=fingerprintLocalDownload(downloadId,item,gameId,owner);
  const record=localRecord(item), meta=record.modInfo.meta;
  if(record.modInfo.source!=='unknown'||!meta||meta.fileMD5!==record.fileMD5
    ||meta.fileSizeBytes!==record.size||meta.gameId!==gameId||meta.fileVersion!==''
    ||meta.sourceURI!==''||!Number.isSafeInteger(meta.expires)||Object.keys(meta).length!==6)return null;
  return {recordSHA256,initialSHA256:sha({...record,modInfo:{}}),
    unknownSHA256:sha({...record,modInfo:{source:'unknown'}})};
}
function projectedDownload(id,item,gameId){
  const record=canonical(item);
  const marker=record.installed;
  const other=marker?.gameId;
  const foreign=typeof other==='string' && other.length>0 && other.trim()===other
    && other.toLowerCase()!==gameId.toLowerCase()
    && typeof marker.modId==='string' && marker.modId.length>0
    && (Array.isArray(record.game)?record.game.includes(other):record.game===other);
  return {id,state:record.state,recordKeys:Object.keys(record).sort(),recordSHA256:sha(record),
    ...(foreign?{installedForOtherGame:true}:{})};
}

function readCollectionReleaseState(api, selectors, {gameId, profileId, localDownloadIds}) {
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
    // The tracked reducer checks both the store key and mod.id. Keep an
    // inconsistent key visible for preflight without returning a second ID.
    return {id, ...(item.id!==undefined && item.id!==id ? {nativeIdMismatch:true} : {}),
      state:item.state, type:item.type ?? '', archiveId:item.archiveId ?? null,
      installationPath:item.installationPath ?? id, enabled:activeFlags[id]?.enabled === true,
      attributes:Object.fromEntries(selected.map(key => [key, attributes[key]])),
      recordSHA256:sha(record), rules:projectedRules(rules), ruleHash,
      fileOverrides:[...fileOverrides], fileOverridesSHA256:fileOverrides.length === 0 ? EMPTY_LIST_SHA256 : sha(canonical(fileOverrides))};
  });
  const downloads = entries(native.downloads?.files);
  let fingerprints;
  if (localDownloadIds !== undefined) {
    local(Array.isArray(localDownloadIds) && localDownloadIds.length > 0
      && localDownloadIds.length <= LOCAL_DOWNLOAD.limit
      && localDownloadIds.every(id => typeof id === 'string' && LOCAL_DOWNLOAD.id.test(id)));
    const selected = new Set(localDownloadIds);
    local(selected.size === localDownloadIds.length);
    const owners = new Map();
    for (const mod of mods) if (selected.has(mod.archiveId)) {
      local(!owners.has(mod.archiveId));
      owners.set(mod.archiveId,mod);
    }
    for (const [id,inventory] of allMods) if (id !== gameId)
      local(entries(inventory).every(([,item]) => !selected.has(item?.archiveId)));
    fingerprints = downloads.filter(([id]) => selected.has(id))
      .map(([id,item]) => fingerprintLocalDownload(id,item,gameId,owners.get(id)));
    local(fingerprints.length === selected.size);
  }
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
      downloads:downloads.map(([id,item])=>projectedDownload(id,item,gameId)),
      gameDownloads:downloads.filter(([, item]) => Array.isArray(item.game)
        ? item.game.includes(gameId) : item.game === gameId).length},
    otherGames:Object.fromEntries(allMods.filter(([id]) => id !== gameId)
      .map(([id, inventory]) => [id, sha(canonical(inventory))])),
    nativeEffects:false, diskDeploymentVerified:false,
  };
  if (fingerprints) result.localDownloadFingerprints = {schema:LOCAL_DOWNLOAD.schema,rows:fingerprints};
  requireData(fitsReleaseCapture(result), 'COLLECTION_RELEASE_STATE_LIMIT');
  return result;
}

function modRecordDigest(record) { return sha(canonical(record)); }
module.exports = {initialCacheProof,modRecordDigest,readCollectionReleaseState, fitsReleaseCapture, releaseRulesSHA256, LOCAL_DOWNLOAD, localBinding};
