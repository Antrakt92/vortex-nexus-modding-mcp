// Offline only. No transport, filesystem path, journal writer or apply option.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {parseStrictJSON,parseStrictSnapshotGroup} from './strict-json.cjs';
import {prepareSwitchScope,previewOwnerUpdate,previewOwnerRollback,previewInterruptedUpdate} from './owner-update-plan.mjs';
import {reviewTrackedMetadata,inspectInitialCacheRegistration} from './tracked-metadata-review.mjs';
import {diagnoseTrackedDownloadDrift} from './tracked-download-reconciliation.mjs';

import {previewOwnerConflicts,previewSwitchConflicts,prepareSwitchSelection} from './owner-conflict-review.mjs';
import {reviewDeployedSwitch,verifyRedeployedSwitch,previewDeployedRollback,verifyOwnerRestoration,reviewInterruptedDisk,verifyInterruptedRestoration,reviewParkedDisk,verifyParkedRestoration,reviewStoppedUndo,verifyRecoveredUndo} from './owner-deployed-rollback.mjs';
import {previewOwnerRemoval} from './owner-removal-review.mjs';

import {reviewRecordInput,reviewRecordRoundtrip,reviewRecordReopen} from './owner-record-restore.mjs';
import {diagnoseTrackedOwnerProgress} from './tracked-owner-persisted-readback.mjs';
import {updateRendererForSchema} from './tracked-update-renderers.mjs';
import {diagnoseMissingDownload,correlateDefenderDetection} from './owner-missing-download.mjs';

const modes = new Map([
  ['record-check',['input','selection','fingerprints']],
  ['record-reopen',['input','selection','fingerprints','removed','restored','reopened']],
  ['record-compare',['input','selection','fingerprints','removed','restored']],
  ['batch-progress',['plan','before','after','inventoryPageSet']],
  ['missing-download',['before','after','beforeDisk','afterDisk','downloadId']],
  ['missing-download-defender',['before','after','beforeDisk','afterDisk','downloadId','archive','detection']],
  ['removal',['before','modId','archive']],
  ['update',['before','pairs','requestPrefix']],
  ['interrupted',['before','pairs','requestPrefix','reviewed','completion','history','after']],
  ['undo-stopped',['check','proposal','completion','history','stopped','stoppedProof','receipts']],
  ['undo-recovered',['stop','recovery','completion','history','restored','restoredProof','receipts']],
  ['parked-check',['forward','priorProof','parkedProof','receipts']],
  ['parked-restored',['check','proposal','completion','history','restored','restoredProof','receipts']],
  ['interrupted-check',['forward','priorProof','stoppedProof','receipts']],
  ['interrupted-restored',['check','proposal','restored','restoredProof','receipts']],
  ['switch-scope',['state','stateSHA256','pairs']],
  ['switch-selection',['before','pairs','requestPrefix']],
  ['pre-switch',['before','pairs','requestPrefix','proof']],
  ['conflicts',['before','pairs','requestPrefix','reviewed','completion','after','scan']],
  ['restored',['forward','proposal','restored','restoredProof','receipts']],
  ['deployed-check',['forward','priorProof','currentProof','capture']],
  ['redeployed-check',['check','proposal','capture','restoredProof']],
  ['deployed',['before','pairs','requestPrefix','reviewed','completion','after','deployed','priorProof','currentProof','receipts']],
  ['rollback',['before','pairs','requestPrefix','reviewed','completion','after']],
  ['batch-plan',['profileId','sources']],
  ['metadata',['plan','before','after','downloadMarkers','archiveProofText','archiveProofSHA256','rendererLog','localInstalls']],
  ['drift',['plan','before','after','archiveProofText','archiveProofSHA256','rendererLog']],
]);
modes.set('initial-cache',[...modes.get('metadata'),'inventory','host']);
const limit=48*1024*1024;
const parseLimits={maxBytes:limit,maxTokens:2000000,maxDepth:64};

// Only these modes carry several complete release projections. Plans, scans,
// receipts and disk proofs share the ordinary envelope budget.
const forward=['forward.before','forward.after'];
const checked=['check.forward.before','check.forward.after'];
const snapshots=new Map([
  ...['rollback','conflicts','interrupted','batch-progress','drift','metadata',
    'initial-cache','missing-download','missing-download-defender'].map(mode=>[mode,['before','after']]),
  ['deployed',['before','after','deployed']],
  ['restored',[...forward,'forward.deployed','restored']],
  ['deployed-check',[...forward,'capture.snapshot']],
  ['redeployed-check',[...checked,'check.capture.snapshot','capture.snapshot']],
  ['parked-check',forward],
  ['interrupted-check',forward],
  ['parked-restored',[...checked,'restored']],
  ['interrupted-restored',[...checked,'restored']],
  ['undo-stopped',[...checked,'stopped']],
  ['undo-recovered',['stop.check.forward.before','stop.check.forward.after','stop.stopped','restored']],
  ['record-compare',['input.before','removed','restored']],
  ['record-reopen',['input.before','removed','restored','reopened']],
]);

export async function reviewOwnerInput(argv,stream) {
  const [mode,pin]=argv;
  if (argv.length!==2 || !modes.has(mode) || !/^[0-9a-f]{64}$/.test(pin)) throw Error('OWNER_REVIEW_USAGE');
  const chunks=[];
  let size=0;
  for await (const chunk of stream) {
    if (!Buffer.isBuffer(chunk) || (size+=chunk.length)>limit) throw Error('OWNER_REVIEW_SIZE');
    chunks.push(chunk);
  }
  const bytes=Buffer.concat(chunks);
  if (createHash('sha256').update(bytes).digest('hex')!==pin) throw Error('OWNER_REVIEW_CHANGED');
  const projections=snapshots.get(mode);
  const input=projections
    ? parseStrictSnapshotGroup(bytes,parseLimits,projections.map(key=>key+'.state'))
    : parseStrictJSON(bytes,parseLimits);
  const fields=mode==='batch-plan' && updateRendererForSchema(input?.schema)
    ? ['schema',...modes.get(mode)] : modes.get(mode);
  if (!input || Object.keys(input).length!==fields.length || !fields.every(k=>Object.hasOwn(input,k)))
    throw Error('OWNER_REVIEW_FIELDS');
  if (mode==='batch-plan') {
    const {prepareTrackedUpdate}=await import('./tracked-update-plan.mjs');
    return prepareTrackedUpdate(input).report;
  }
  if (mode==='initial-cache') return inspectInitialCacheRegistration(input);
  if (mode==='metadata') return reviewTrackedMetadata(input);
  if (mode==='record-check') return reviewRecordInput(input);
  if (mode==='record-reopen') return reviewRecordReopen(input);
  if (mode==='record-compare') return reviewRecordRoundtrip(input);
  if (mode==='batch-progress') return diagnoseTrackedOwnerProgress(input);
  if (mode==='missing-download') return diagnoseMissingDownload(input);
  if (mode==='missing-download-defender') return correlateDefenderDetection(input);
  if (mode==='removal') return previewOwnerRemoval(input);
  if (mode==='update') return previewOwnerUpdate(input);
  if (mode==='interrupted') return previewInterruptedUpdate(input);
  if (mode==='undo-stopped') return reviewStoppedUndo(input);
  if (mode==='undo-recovered') return verifyRecoveredUndo(input);
  if (mode==='parked-check') return reviewParkedDisk(input);
  if (mode==='parked-restored') return verifyParkedRestoration(input);
  if (mode==='interrupted-check') return reviewInterruptedDisk(input);
  if (mode==='interrupted-restored') return verifyInterruptedRestoration(input);
  if (mode==='switch-scope') return prepareSwitchScope(input);
  if (mode==='switch-selection') return prepareSwitchSelection(input);
  if (mode==='pre-switch') return previewSwitchConflicts(input);
  if (mode==='conflicts') return previewOwnerConflicts(input);
  if (mode==='restored') return verifyOwnerRestoration(input);
  if (mode==='deployed-check') return reviewDeployedSwitch(input);
  if (mode==='redeployed-check') return verifyRedeployedSwitch(input);
  if (mode==='deployed') return previewDeployedRollback(input);
  if (mode==='rollback') return previewOwnerRollback(input);
  if(typeof input.archiveProofText!=='string') throw Error('OWNER_REVIEW_PROOF');
  return diagnoseTrackedDownloadDrift({...input,archiveProof:Buffer.from(input.archiveProofText)});
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const result=await reviewOwnerInput(process.argv.slice(2),process.stdin);
    process.stdout.write(JSON.stringify(result)+'\n');
    if(result.status==='held')process.exitCode=2;
  } catch(error) {
    const code=/^(?:OWNER_|TRACKED_(?:BATCH|UPDATE|WINDOW|ZIP|PATCHED|PAYLOAD|DRIFT|READBACK)_|STRICT_JSON_)[A-Z0-9_]{1,80}$/.test(error?.message)
      ? error.message : 'OWNER_REVIEW_INVALID';
    process.stdout.write(JSON.stringify({status:'held',code})+'\n');
    process.exitCode=1;
  }
}
