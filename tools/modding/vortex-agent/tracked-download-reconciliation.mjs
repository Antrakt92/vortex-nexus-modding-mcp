import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {compareTrackedOwnerPersistedState} from './tracked-owner-persisted-readback.mjs';
import release from './collection-release-state.cjs';
import strictJSON from './strict-json.cjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const need = (condition, code) => { if (!condition) throw Error('TRACKED_DRIFT_' + code); };
const {LOCAL_DOWNLOAD,localBinding} = release;
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exact = (row,keys) => row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row,key));

// Shared by the full release projection and the compact offline snapshot.
// A row binding alone cannot establish local ownership or a finished archive.
export function isLocalFingerprintRow(row,downloadId,recordSHA256) {
  return exact(row,['downloadId','recordSHA256','remainderSHA256','fieldSHA256','bindingSHA256'])
    && row.downloadId === downloadId && row.recordSHA256 === recordSHA256
    && sha(row.recordSHA256) && sha(row.remainderSHA256)
    && exact(row.fieldSHA256,LOCAL_DOWNLOAD.fields)
    && LOCAL_DOWNLOAD.fields.every(key => sha(row.fieldSHA256[key])
      || key.startsWith('modInfo.') && row.fieldSHA256[key] === null)
    && row.bindingSHA256 === localBinding(row);
}

// Verify the entire selection against the normal projection, including ID order
// and field domains. The caller still pins the authentic full-state bytes.
export function validateLocalDownloadFingerprints(state, ids) {
  need(Array.isArray(ids) && ids.length > 0 && ids.length <= LOCAL_DOWNLOAD.limit
    && ids.every(id => typeof id === 'string' && LOCAL_DOWNLOAD.id.test(id))
    && new Set(ids).size === ids.length, 'LOCAL_IDS');
  const proof = state?.localDownloadFingerprints, raw = state?.raw;
  need(state?.gameId === 'cyberpunk2077' && typeof state.profileId === 'string' && state.profileId.length > 0
    && state.nativeEffects === false && state.diskDeploymentVerified === false
    && raw?.serializationSchema === 'sorted-object-keys-arrays-ordered-Date-ISO-v1'
    && Array.isArray(raw.downloads) && raw.downloads.length <= 12000
    && exact(proof,['schema','rows']) && proof.schema === LOCAL_DOWNLOAD.schema
    && Array.isArray(proof.rows) && proof.rows.length === ids.length, 'LOCAL_PROJECTION');
  const downloads = new Map(), sorted = [...ids].sort();
  for (const [index,row] of raw.downloads.entries()) {
    need(typeof row?.id === 'string' && (!index || raw.downloads[index-1].id < row.id), 'LOCAL_INVENTORY');
    downloads.set(row.id,row);
  }
  for (const [index,row] of proof.rows.entries()) {
    const original = downloads.get(sorted[index]);
    need(exact(original,['id','state','recordKeys','recordSHA256']) && original.state === 'finished'
      && same(original.recordKeys,LOCAL_DOWNLOAD.keys)
      && isLocalFingerprintRow(row,sorted[index],original.recordSHA256), 'LOCAL_BINDING');
  }
  return true;
}

// A diagnosis, never authority to accept changed bytes, authorize replay or
// settle a registration. Different source/game fields always stay protected.
export function compareLocalDownloadFingerprints({before,after,downloadId}) {
  return compareLocalDownloadSelection(before,after)(downloadId);
}

// Validate the two complete inventories once per review, even for 32 lookups.
export function compareLocalDownloadSelection(before,after) {
  const rows = before?.localDownloadFingerprints?.rows;
  need(Array.isArray(rows) && rows.length <= LOCAL_DOWNLOAD.limit, 'LOCAL_PROJECTION');
  const ids = rows.map(row=>row?.downloadId);
  validateLocalDownloadFingerprints(before,ids);
  validateLocalDownloadFingerprints(after,ids);
  need(before.profileId === after.profileId, 'LOCAL_SELECTION');
  const pairs = new Map();
  for (const [i,previous] of rows.entries()) {
    const current = after.localDownloadFingerprints.rows[i];
    pairs.set(previous.downloadId,compareValidatedLocalRows(previous,current));
  }
  return id=>{
    need(pairs.has(id),'LOCAL_SELECTION');
    return pairs.get(id);
  };
}

// Inputs must already be bound to their respective inventories.
export function compareValidatedLocalRows(previous,current) {
  need(previous.downloadId===current.downloadId,'LOCAL_SELECTION');
  const {downloadId}=previous;
  const changedFields = LOCAL_DOWNLOAD.fields.filter(key => previous.fieldSHA256[key] !== current.fieldSHA256[key]);
  const remainderChanged = previous.remainderSHA256 !== current.remainderSHA256;
  need((previous.recordSHA256 === current.recordSHA256) ===
    (!remainderChanged && changedFields.length === 0), 'LOCAL_INCONSISTENT');
  const expiry = 'modInfo.meta.expires';
  return {downloadId,beforeSHA256:previous.recordSHA256,afterSHA256:current.recordSHA256,
    changedFields,remainderChanged,metadataOnly:!remainderChanged && same(changedFields,[expiry])
      && sha(previous.fieldSHA256[expiry]) && sha(current.fieldSHA256[expiry])};
}

// The renderer reconstructs both permitted pre-cache records from the current
// local download. Matching the entire old digest protects every other field.
export function initialCacheFields(proof,before,after) {
  need(sha(before) && sha(after) && before!==after && proof?.recordSHA256===after
    && sha(proof.initialSHA256) && sha(proof.unknownSHA256)
    && new Set([proof.initialSHA256,proof.unknownSHA256,after]).size===3
    && [proof.initialSHA256,proof.unknownSHA256].includes(before),'UNREVIEWED_INITIAL_CACHE');
  return before===proof.initialSHA256?['modInfo.source','modInfo.meta']:['modInfo.meta'];
}

function archiveRows(bytes, pin, count) {
  need(Buffer.isBuffer(bytes) && bytes.length <= 131072 && hash(bytes) === pin, 'PROOF_PIN');
  let rows;
  try {
    rows = strictJSON.parseStrictJSON(bytes, {maxBytes:131072});
  } catch {
    throw Error('TRACKED_DRIFT_PROOF_PARSE');
  }
  need(Array.isArray(rows) && rows.length === count, 'PROOF_COUNT');
  const index = new Map();
  for (const row of rows) {
    need(typeof row?.id === 'string' && !index.has(row.id)
      && typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256)
      && typeof row.md5 === 'string' && /^[a-f0-9]{32}$/.test(row.md5)
      && Number.isSafeInteger(row.files) && row.files > 0 && same(row.differences, []), 'PROOF_ROW');
    index.set(row.id, row);
  }
  return index;
}

// Accept only the stock renderer's lookup event. Never expose arbitrary log text.
export function lookupIds(log, proofs, installedAt, window) {
  need(typeof log === 'string' && log.length <= 32 * 1024 * 1024, 'LOG_SIZE');
  const found = new Set();
  for (const match of log.matchAll(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[(?:INFO|\x1b\[32mINFO\x1b\[39m)\] \[RENDERER\] lookup mod meta info (.*)$/gm)) {
    const row = /^\{"dlId":"([A-Za-z0-9_-]{1,128})","md5":"([a-f0-9]{32})"\}\s*$/.exec(match[1]);
    need(row, 'LOG_FORMAT');
    if (!proofs.has(row[1])) continue;
    need(proofs.get(row[1]).md5 === row[2], 'LOOKUP_CONFLICT');
    if (installedAt) {
      const stamp=match[0].slice(0,24), prior=installedAt.get(row[1]);
      need(Number.isFinite(Date.parse(stamp)) && new Date(stamp).toISOString()===stamp
        && Date.parse(stamp)>=Date.parse(prior) && Date.parse(stamp)<=Date.now()
        && (!window || Date.parse(stamp)>=window.start && Date.parse(stamp)<=window.end),'LOOKUP_TIME');
    }
    found.add(row[1]);
  }
  return found;
}

/**
 * Offline diagnostic for parsed launch, baseline.baseline, and the full fresh
 * observation passed to compareTrackedOwnerPersistedState. Supply independent
 * archives-proof.json bytes, its previously reviewed pin and the scoped renderer
 * log text. The caller must establish provenance and the process window.
 * Optional paired fingerprints identify allowlisted changed fields only.
 * A match cannot verify target markers, attest to current disk bytes, prove
 * the cause, authorize a retry or advance an interlock.
 */
export function diagnoseTrackedDownloadDrift({plan, before, after, archiveProof, archiveProofSHA256, rendererLog}, installedAt, window) {
  let drift;
  try {
    compareTrackedOwnerPersistedState({plan, before, after});
  } catch (error) {
    if (error.message !== 'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED') throw error;
    drift = error.downloadDrift;
  }
  need(drift && !drift.truncated && drift.rows.length === drift.count && drift.count > 0, 'INCOMPLETE');
  const proofs = archiveRows(archiveProof, archiveProofSHA256, drift.count);
  const lookups = lookupIds(rendererLog, proofs, installedAt, window);
  const initial = before.state.raw, current = after.state.raw;
  const selected = before.state.localDownloadFingerprints || after.state.localDownloadFingerprints
    ? compareLocalDownloadSelection(before.state,after.state) : null;
  const rows = drift.rows.map(({downloadId, beforeSHA256, afterSHA256, opaqueOnly}) => {
    const proof = proofs.get(downloadId);
    need(downloadId && opaqueOnly && proof && proof.before === beforeSHA256 && proof.after === afterSHA256
      && initial.downloads.find(row => row.id === downloadId)?.state === 'finished', 'PAIR');
    need(lookups.has(downloadId), 'LOOKUP_MISSING');
    const owners = raw => raw.mods.filter(row => row.archiveId === downloadId);
    const prior = owners(initial);
    const owner = prior[0];
    need(prior.length === 1 && same(prior, owners(current))
      && !plan.rows.some(row => row.selection.ownerId.toLowerCase() === owner.id.toLowerCase())
      && owner.id === proof.owner && owner.state === 'installed'
      && owner.attributes?.downloadGame === plan.gameId && owner.attributes.fileMD5 === proof.md5,
      'OWNER');
    const pair = selected ? selected(downloadId) : {downloadId,beforeSHA256,afterSHA256};
    return {...pair, reportedArchiveSHA256:proof.sha256, reportedFiles:proof.files};
  });
  return {status:'held', reason:'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED', retryAuthorized:false,
    causeVerified:false, archiveProofSHA256, rendererLogSHA256:hash(rendererLog),
    beforeStateSHA256:before.stateSHA256, afterStateSHA256:after.stateSHA256, rows};
}
