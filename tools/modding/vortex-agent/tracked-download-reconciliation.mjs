import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {compareTrackedOwnerPersistedState} from './tracked-owner-persisted-readback.mjs';
import strictJSON from './strict-json.cjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const need = (condition, code) => { if (!condition) throw Error('TRACKED_DRIFT_' + code); };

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
function lookupIds(log, proofs) {
  need(typeof log === 'string' && log.length <= 32 * 1024 * 1024, 'LOG_SIZE');
  const found = new Set();
  for (const match of log.matchAll(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[(?:INFO|\x1b\[32mINFO\x1b\[39m)\] \[RENDERER\] lookup mod meta info (.*)$/gm)) {
    const row = /^\{"dlId":"([A-Za-z0-9_-]{1,128})","md5":"([a-f0-9]{32})"\}\s*$/.exec(match[1]);
    need(row, 'LOG_FORMAT');
    if (!proofs.has(row[1])) continue;
    need(proofs.get(row[1]).md5 === row[2], 'LOOKUP_CONFLICT');
    found.add(row[1]);
  }
  return found;
}

/**
 * Offline diagnostic for parsed launch, baseline.baseline, and the full fresh
 * observation passed to compareTrackedOwnerPersistedState. Supply independent
 * archives-proof.json bytes, its previously reviewed pin and the scoped renderer
 * log text. The caller must establish provenance and the process window.
 * A match cannot identify which opaque fields changed, verify target markers,
 * attest to current disk bytes, authorize a retry or advance an interlock.
 */
export function diagnoseTrackedDownloadDrift({plan, before, after, archiveProof, archiveProofSHA256, rendererLog}) {
  let drift;
  try {
    compareTrackedOwnerPersistedState({plan, before, after});
  } catch (error) {
    if (error.message !== 'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED') throw error;
    drift = error.downloadDrift;
  }
  need(drift && !drift.truncated && drift.rows.length === drift.count && drift.count > 0, 'INCOMPLETE');
  const proofs = archiveRows(archiveProof, archiveProofSHA256, drift.count);
  const lookups = lookupIds(rendererLog, proofs);
  const initial = before.state.raw, current = after.state.raw;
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
    return {downloadId, beforeSHA256, afterSHA256, reportedArchiveSHA256:proof.sha256, reportedFiles:proof.files};
  });
  return {status:'held', reason:'TRACKED_READBACK_OTHER_DOWNLOAD_CHANGED', retryAuthorized:false,
    causeVerified:false, archiveProofSHA256, rendererLogSHA256:hash(rendererLog),
    beforeStateSHA256:before.stateSHA256, afterStateSHA256:after.stateSHA256, rows};
}
