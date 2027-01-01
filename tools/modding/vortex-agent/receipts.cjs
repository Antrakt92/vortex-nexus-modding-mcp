'use strict';
const path = require('node:path');
const {switchPhase} = require('./owner-switch.cjs');
const { validDownloadId } = require('./download-identity.cjs');
const PROTOCOL = 'vortex-agent/1', VERSION = 2;
const VERIFICATION = 'External manifest/owners/protected hashes/staging-game bytes/hardlink verification and runtime acceptance';
// The bridge, renderer and durable receipt checks must agree on the same
// protocol. The request names the format. No caller-supplied decoder or
// alternative operation is accepted.
const TRACKED_ARCHIVES=Object.freeze([
  Object.freeze({format:'ZIP',plan:'read_tracked_nexus_zip_plan',install:'install_tracked_nexus_zip',
    maxEntries:4096,accepts:validTrackedZipAcknowledgement}),
  Object.freeze({format:'RAR5',plan:'read_tracked_nexus_rar5_plan',install:'install_tracked_nexus_rar5',
    maxEntries:2048,accepts:validTrackedRar5Acknowledgement}),
]);
const trackedRoute=name=>TRACKED_ARCHIVES.find(route=>route.install===name);

// One vocabulary for both historical and current receipts. Membership never
// grants dispatch permission; the bridge still refuses install_download.
const OPERATION_NAMES = Object.freeze([
  'install_download',
  'install_local_archive',
  ...TRACKED_ARCHIVES.map(route=>route.install),
  'set_mods_enabled',
  'deploy_mods',
  'download_nexus',
  'advance_collection_wizard',
  'respond_collection_dialog',
  'respond_private_collection_dialog',
  'advance_collection_update_prompt',
  'respond_native_dialog',
  'stage_reviewed_collection',
  'start_reviewed_private_collection',
  'finish_reviewed_private_collection',
  'refresh_private_collection_conflicts',
  'retire_reviewed_collection',
  'pause_collection_install',
  'dismiss_incomplete_private_collection',
  'clone_active_cyberpunk_profile',
  'set_deployment_automation',
  'rebind_private_collection_ordering',
  'add_reviewed_after_rule',
  'retire_download',
  'retire_local_dev',
]);
const operations = new Set(OPERATION_NAMES);
const isOperation = name => operations.has(name);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\r\n\0]/.test(value);
const dialogIdentity = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
const requestId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const orderId = value => dialogIdentity(value) && !/[\\/<>:]/.test(value);
function validDownloadRetirementParameters(a) {
  return a.gameId==='cyberpunk2077' && typeof a.downloadId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(a.downloadId)
    && ['nexusModId','nexusFileId','size'].every(key=>Number.isSafeInteger(a[key]) && a[key]>0)
    && a.size<=16*1024**3 && ['sha256','archiveGenerationSHA256','manifestSHA256'].every(key=>digest(a[key]))
    && typeof a.requestId==='string' && requestId(a.requestId)
    && typeof a.archivePath==='string' && !/[\x00-\x1f]/.test(a.archivePath) && path.isAbsolute(a.archivePath)
    && typeof a.downloadPath==='string' && path.isAbsolute(a.downloadPath)
    && path.relative(a.downloadPath,path.dirname(a.archivePath))==='';
}
function validRebindParameters({ruleOwnerId,expectedRulesSHA256,manifestSHA256,edgeIndexes,oldTargetIds}) {
  return orderId(ruleOwnerId) && digest(expectedRulesSHA256) && digest(manifestSHA256)
    && Array.isArray(edgeIndexes) && [2,3].includes(edgeIndexes.length)
    && Array.from(edgeIndexes).every((index,i)=>Number.isSafeInteger(index)&&index>=0&&index<512
      && (i===0 || edgeIndexes[i-1]<index))
    && Array.isArray(oldTargetIds) && oldTargetIds.length===edgeIndexes.length
    && new Set(oldTargetIds).size===oldTargetIds.length && Array.from(oldTargetIds).every(orderId);
}
function at(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString() === value;
}
const keys = (value, allowed) => object(value) && Object.keys(value).every(k => allowed.includes(k));

// Serialization validates the adapter's own report. The client also binds
// every row to its reviewed target. A held report is never an acknowledgement.
function validCleanupReport(value,operation) {
  const apply=operation==='apply_cleanup_batch', held=value?.status==='held';
  if ((!apply && operation!=='read_cleanup_batch') || !Array.isArray(value?.results)
    || value.results.length<1 || value.results.length>32) return false;
  const exact=(obj,fields)=>keys(obj,fields) && Object.keys(obj).length===fields.length;
  if (held) {
    if (!exact(value,['status','results','stoppedAt','code'])
      || !Number.isSafeInteger(value.stoppedAt) || value.stoppedAt<0 || value.stoppedAt>=value.results.length
      || typeof value.code!=='string' || value.code.length===0) return false;
  } else if (apply ? value.status!=='completed' || !exact(value,['status','results'])
    : value.status!=='reviewed' || !exact(value,['status','results','reviewSHA256']) || !digest(value.reviewSHA256)) {
    return false;
  }
  const requests=new Set(),downloads=new Set();
  for (const row of value.results) {
    if (!exact(row,['requestId','downloadId','status']) || !requestId(row.requestId)
      || typeof row.downloadId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.downloadId)
      || requests.has(row.requestId.toLowerCase()) || downloads.has(row.downloadId)) return false;
    requests.add(row.requestId.toLowerCase());
    downloads.add(row.downloadId);
  }
  const {results,stoppedAt}=value;
  let i=0;
  const consume=status=>{while(results[i]?.status===status)i++;};
  if (apply) consume('previously_verified');
  const firstFresh=i;
  if (apply) consume('verified');
  if (!held) {
    if (!apply) consume('reviewed');
    return i===results.length;
  }
  // Preparation can stop at an unstarted row. Once dispatch starts, all
  // remaining rows have already passed review. Only one can be uncertain.
  if (apply && results[i]?.status==='uncertain') {
    if (stoppedAt!==i) return false;
    i++;
    consume('reviewed');
    return i===results.length;
  }
  const firstReviewed=i;
  consume('reviewed');
  if (i<results.length) {
    if (firstReviewed!==firstFresh || stoppedAt!==i) return false;
    consume('unstarted');
    return i===results.length;
  }
  // Final receipt checks can revisit any row after the last dispatch.
  if (firstReviewed===results.length) return true;
  return firstReviewed===firstFresh ? stoppedAt>=firstFresh
    : stoppedAt===firstReviewed-1 || stoppedAt===firstReviewed;
}

function matchesCleanupReport(value,operation,targets) {
  return validCleanupReport(value,operation) && Array.isArray(targets) && targets.length===value.results.length
    && value.results.every((row,i)=>row.requestId===targets[i]?.requestId && row.downloadId===targets[i]?.downloadId);
}

function validMemberKeys(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 32
    && new Set(value).size === value.length && value.every(dialogIdentity);
}
function validEarlyPause(value) {
  const pending = value?.pendingMemberKeys;
  return keys(value,['pendingMemberKeys','acceptNativePostprocess']) && value.acceptNativePostprocess === true
    && validMemberKeys(pending);
}
const common = ['protocol', 'receiptVersion', 'requestId', 'operation', 'gameId', 'profileId', 'at'];
const privateDialogPins = ['modId','archiveId','startRequestId','trackedReviewSHA256','sessionId',
  'dialogId','memberKey','downloadId','nexusModId','nexusFileId','oldModId','fingerprint','action'];
function isLocalDevName(name){
  return id(name) && /-(DEV|LOCAL|LAB-ONLY)/i.test(name)
    && /^(CIAtelierProbe|Clean-Atelier|Clean-Inventory|FSR-Exit-Guard|MoveYourWay|NearbyAutoLoot|NearbyNative4|NearbySA34Take251|NearbyTakeTrace251|NearbyTrace4|SmartVendor)-[A-Za-z0-9._-]{1,140}$/.test(name)
    && !name.endsWith('.');
}
function validParameters(a, operation) {
  if (!operations.has(operation)) return false;
  const guarded=operation==='set_mods_enabled' && object(a) && Object.hasOwn(a,'switchGuard');
  const allowed = guarded
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','modIds','enabled','switchGuard']
    : trackedRoute(operation)
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds',
      'downloadId','modId','size','sha256','nexusModId','nexusFileId','reviewSHA256']
    : operation === 'respond_native_dialog'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','dialogId','fingerprint','action']
    : operation === 'advance_collection_update_prompt'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','oldModId','collectionId','collectionSlug','revisionNumber','action']
    : operation === 'respond_private_collection_dialog'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds', ...privateDialogPins]
    : operation === 'respond_collection_dialog'
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'dialogId', 'action']
    : operation === 'advance_collection_wizard'
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'action', 'trackedReviewSHA256']
    : operation === 'stage_reviewed_collection'
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'trackedReviewSHA256', 'releaseBaseline']
    : operation === 'start_reviewed_private_collection'
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'downloadId', 'trackedReviewSHA256', 'stageRequestId']
    : operation === 'refresh_private_collection_conflicts'
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'downloadId', 'trackedReviewSHA256', 'manifestSHA256']
    : operation === 'set_deployment_automation'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','expectedEnabled','enabled']
    : operation === 'add_reviewed_after_rule'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds',
      'installRequestId','priorId','ruleOwnerId','targetId','conflictPath','reviewSHA256']
    : operation === 'rebind_private_collection_ordering'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','modId','downloadId',
      'trackedReviewSHA256','ruleOwnerId','expectedRulesSHA256','manifestSHA256','edgeIndexes','oldTargetIds']
    : operation === 'retire_local_dev'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','downloadId',
      'modId','size','sha256','manifestSHA256','reviewSHA256','keepArchive','confirmedObsolete','additional']
    : operation === 'retire_download'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','downloadId',
      'nexusModId','nexusFileId','archivePath','size','sha256','archiveGenerationSHA256','manifestSHA256']
    : operation === 'clone_active_cyberpunk_profile'
    ? ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','cloneName']
    : operation === 'retire_reviewed_collection'
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'expectedRootSHA256', 'keeperSHA256']
    : ['finish_reviewed_private_collection','pause_collection_install', 'dismiss_incomplete_private_collection'].includes(operation)
    ? ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modId', 'downloadId', 'trackedReviewSHA256', 'startRequestId', 'sessionId',
      ...(operation === 'finish_reviewed_private_collection' ? ['reuseReviewSHA256']
        : operation === 'pause_collection_install' ? ['earlyPause'] : ['failedMemberKeys','manifestSHA256'])]
    : ['gameId', 'profileId', 'requestId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds', 'modIds', 'enabled', 'downloadId', 'size', 'sha256', 'archivePath', 'nexusModId', 'nexusFileId', 'reuseOnly'];
  if (!keys(a, allowed)
    || !id(a.gameId) || !id(a.profileId) || !requestId(a.requestId)) return false;
  if (!['gamePath', 'stagingPath', 'downloadPath'].every(k => typeof a[k] === 'string' && path.isAbsolute(a[k])
    && typeof a.filesystemIds?.[k] === 'string' && /^\d+:\d+$/.test(a.filesystemIds[k]))) return false;
  if (!keys(a.filesystemIds, ['gamePath', 'stagingPath', 'downloadPath'])) return false;
  if (operation==='retire_local_dev' && Object.hasOwn(a,'additional')) {
    const {additional,...first}=a;
    if (!Array.isArray(additional) || additional.length<1 || additional.length>7
      || !additional.every(row=>keys(row,['modId','downloadId','sha256','size','reviewSHA256']) && Object.keys(row).length===5)) return false;
    const rows=[first,...additional.map(row=>({...first,...row}))];
    return rows.every(row=>validParameters(row,operation))
      && new Set(rows.map(r=>r.modId.toLowerCase())).size===rows.length
      && new Set(rows.map(r=>r.downloadId)).size===rows.length
      && rows.reduce((sum,r)=>sum+r.size,0)<=64*1024**2;
  }
  if (operation==='retire_local_dev') return a.gameId==='cyberpunk2077' && a.keepArchive===true
    && a.confirmedObsolete===true && isLocalDevName(a.modId) && typeof a.downloadId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(a.downloadId)
    && Number.isSafeInteger(a.size) && a.size>0 && a.size<=64*1024**2
    && digest(a.sha256) && digest(a.manifestSHA256) && digest(a.reviewSHA256);
  if (trackedRoute(operation)) return a.gameId==='cyberpunk2077'
    && typeof a.downloadId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(a.downloadId)
    && id(a.modId) && /^[a-z0-9][a-z0-9 ._()+-]{0,179}$/i.test(a.modId) && !/[ .]$/.test(a.modId)
    && [a.nexusModId,a.nexusFileId,a.size].every(n=>Number.isSafeInteger(n)&&n>0)
    && a.size<=64*1024**2 && digest(a.sha256) && digest(a.reviewSHA256);
  if (['stage_reviewed_collection', 'start_reviewed_private_collection', 'finish_reviewed_private_collection', 'refresh_private_collection_conflicts', 'pause_collection_install', 'dismiss_incomplete_private_collection'].includes(operation) && !(a.gameId === 'cyberpunk2077'
    && typeof a.modId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(a.modId)
    && typeof a.trackedReviewSHA256 === 'string' && /^[a-f0-9]{64}$/.test(a.trackedReviewSHA256))) return false;
  if (operation === 'stage_reviewed_collection' && a.releaseBaseline !== undefined) {
    const pins = ['candidateSHA256','manifestSHA256','stateSHA256'];
    if (!keys(a.releaseBaseline, pins) || !pins.every(key => typeof a.releaseBaseline[key] === 'string'
      && /^[a-f0-9]{64}$/.test(a.releaseBaseline[key]))) return false;
  }
  if (['start_reviewed_private_collection', 'finish_reviewed_private_collection', 'refresh_private_collection_conflicts', 'pause_collection_install', 'dismiss_incomplete_private_collection'].includes(operation) && !validDownloadId(a.downloadId)) return false;
  if (operation === 'start_reviewed_private_collection' && a.stageRequestId !== undefined
    && (!requestId(a.stageRequestId) || a.stageRequestId.toLowerCase() === a.requestId.toLowerCase())) return false;
  if (operation === 'refresh_private_collection_conflicts' && !(typeof a.manifestSHA256 === 'string'
    && /^[a-f0-9]{64}$/.test(a.manifestSHA256))) return false;
  if (operation === 'set_deployment_automation' && !(a.gameId === 'cyberpunk2077' && typeof a.enabled === 'boolean'
    && typeof a.expectedEnabled === 'boolean' && a.enabled !== a.expectedEnabled)) return false;
  if (operation === 'add_reviewed_after_rule') {
    const ids = [a.priorId,a.ruleOwnerId,a.targetId];
    return a.gameId==='cyberpunk2077' && ids.every(orderId) && new Set(ids).size===3
      && requestId(a.installRequestId) && a.installRequestId.toLowerCase()!==a.requestId.toLowerCase()
      && digest(a.reviewSHA256) && dialogIdentity(a.conflictPath)
      && !/[\\:]/.test(a.conflictPath) && a.conflictPath.split('/').every(part=>part && part!=='.' && part!=='..');
  }
  if (operation === 'rebind_private_collection_ordering' && !(a.gameId==='cyberpunk2077'
    && typeof a.modId==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(a.modId) && validDownloadId(a.downloadId)
    && digest(a.trackedReviewSHA256) && validRebindParameters(a))) return false;
  if (operation === 'retire_download' && !validDownloadRetirementParameters(a)) return false;
  if (operation === 'clone_active_cyberpunk_profile' && !(a.gameId === 'cyberpunk2077' && typeof a.cloneName === 'string'
    && /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,62}[A-Za-z0-9])?$/.test(a.cloneName))) return false;
  if (operation === 'retire_reviewed_collection' && !(a.gameId === 'cyberpunk2077' && typeof a.modId === 'string'
    && /^[A-Za-z0-9_-]{1,64}$/.test(a.modId)
    && [a.expectedRootSHA256, a.keeperSHA256].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))) return false;
  if (['finish_reviewed_private_collection','pause_collection_install', 'dismiss_incomplete_private_collection'].includes(operation) && (!requestId(a.startRequestId)
    || a.startRequestId === a.requestId || !dialogIdentity(a.sessionId))) return false;
  if (operation === 'dismiss_incomplete_private_collection'
    && (!digest(a.manifestSHA256) || !validMemberKeys(a.failedMemberKeys))) return false;
  if (operation === 'pause_collection_install' && a.earlyPause !== undefined && !validEarlyPause(a.earlyPause)) return false;
  if (operation === 'finish_reviewed_private_collection' && a.reuseReviewSHA256 !== undefined
    && (typeof a.reuseReviewSHA256 !== 'string' || !/^[a-f0-9]{64}$/.test(a.reuseReviewSHA256)
      || a.reuseReviewSHA256 === a.trackedReviewSHA256)) return false;
  if (operation === 'respond_native_dialog' && !(dialogIdentity(a.dialogId)
    && typeof a.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(a.fingerprint)
    && ['ignore_dependencies','update_current_profile'].includes(a.action))) return false;
  if (operation === 'advance_collection_wizard' && !(a.gameId === 'cyberpunk2077' && id(a.modId) && id(a.archiveId)
    && ['collectionId', 'revisionId', 'revisionNumber'].every(key => Number.isSafeInteger(a[key]) && a[key] > 0)
    && (a.trackedReviewSHA256 === undefined || (typeof a.trackedReviewSHA256 === 'string'
      && /^[a-f0-9]{64}$/.test(a.trackedReviewSHA256) && a.action !== 'finish_without_optionals'))
    && ['install_now', 'done', 'finish_without_optionals'].includes(a.action))) return false;
  if (operation === 'respond_private_collection_dialog' && !(a.gameId === 'cyberpunk2077' && a.action === 'update_current_profile'
    && [a.modId,a.archiveId,a.dialogId,a.oldModId].every(id)
    && [a.sessionId,a.memberKey,a.downloadId].every(dialogIdentity) && a.archiveId !== a.downloadId
    && requestId(a.startRequestId) && a.startRequestId.toLowerCase() !== a.requestId.toLowerCase()
    && [a.trackedReviewSHA256,a.fingerprint].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
    && [a.nexusModId,a.nexusFileId].every(value => Number.isSafeInteger(value) && value > 0))) return false;
  if (operation === 'respond_collection_dialog' && !(a.gameId === 'cyberpunk2077' && id(a.modId) && id(a.archiveId) && id(a.dialogId)
    && ['collectionId', 'revisionId', 'revisionNumber'].every(key => Number.isSafeInteger(a[key]) && a[key] > 0)
    && a.action === 'update_current_profile')) return false;
  if (operation === 'advance_collection_update_prompt' && !(a.gameId === 'cyberpunk2077' && id(a.oldModId) && typeof a.collectionSlug === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(a.collectionSlug)
    && ['collectionId','revisionNumber'].every(key => Number.isSafeInteger(a[key]) && a[key] > 0)
    && a.action === 'download_update')) return false;
  if (guarded && (a.gameId!=='cyberpunk2077' || !switchPhase(a))) return false;
  if (operation === 'set_mods_enabled' && !(Array.isArray(a.modIds) && a.modIds.length >= 1 && a.modIds.length <= 100 && a.modIds.every(id) && typeof a.enabled === 'boolean')) return false;
  if (['download_nexus', 'install_download', 'install_local_archive'].includes(operation) && !(Number.isSafeInteger(a.size) && a.size > 0 && typeof a.sha256 === 'string' && /^[a-f0-9]{64}$/.test(a.sha256))) return false;
  if (operation === 'install_local_archive' && !(typeof a.archivePath === 'string' && path.isAbsolute(a.archivePath) && /\.zip$/.test(a.archivePath))) return false;
  if (operation === 'install_download' && !id(a.downloadId)) return false;
  if (operation === 'download_nexus' && !(Number.isSafeInteger(a.nexusModId) && a.nexusModId > 0 && Number.isSafeInteger(a.nexusFileId) && a.nexusFileId > 0
    && (a.reuseOnly === undefined || typeof a.reuseOnly === 'boolean'))) return false;
  return true;
}
function base(value) { return object(value) && value.protocol === PROTOCOL && value.receiptVersion === VERSION && operations.has(value.operation)
  && requestId(value.requestId) && at(value.at); }
function validAttempt(value) {
  return base(value) && keys(value, [...common, 'parameters']) && id(value.gameId) && id(value.profileId)
    && validParameters(value.parameters, value.operation) && value.parameters.requestId === value.requestId
    && value.parameters.gameId === value.gameId && value.parameters.profileId === value.profileId;
}
function same(value, attempt) { return value?.requestId === attempt?.requestId && value?.operation === attempt?.operation
  && value?.gameId === attempt?.gameId && value?.profileId === attempt?.profileId; }
function validFailure(value, attempt) {
  return base(value) && same(value, attempt) && Date.parse(value.at) >= Date.parse(attempt.at)
    && keys(value, [...common, 'operationCompleted', 'effectsMayHaveOccurred', 'inspectBeforeRetry', 'errorCode'])
    && value.operationCompleted === false && typeof value.effectsMayHaveOccurred === 'boolean' && value.inspectBeforeRetry === value.effectsMayHaveOccurred
    && typeof value.errorCode === 'string' && /^[A-Z][A-Z0-9_]+$/.test(value.errorCode);
}
function validDownloadRetirementPhase(value, attempt, heldArchivePath, phase) {
  if (attempt?.operation!=='retire_download' || !object(value)) return false;
  const fields={
    'stage-intent':[], 'stage-result':['stageVerified'], 'recycle-intent':[],
    'recycle-result':['downloadRecordRemoved','recycled','recycleEntryVerified'],
  };
  if (!Object.hasOwn(fields,phase)) return false;
  const passed=fields[phase];
  const a=attempt.parameters;
  const expected={schema:'vortex-download-retirement-intent/1',requestId:a.requestId,downloadId:a.downloadId,
    archivePath:path.normalize(a.archivePath),heldArchivePath,archiveGenerationSHA256:a.archiveGenerationSHA256,sha256:a.sha256,size:a.size};
  return keys(value,[...Object.keys(expected),'sourceNodeId',...passed])
    && Object.entries(expected).every(([key,pin])=>value[key]===pin)
    && typeof value.sourceNodeId==='string' && /^\d{1,20}:\d{1,20}$/.test(value.sourceNodeId)
    && passed.every(key=>value[key]===true);
}
function trackedInstallFields(value,a,fields) {
  return keys(value,[...fields,'modId','downloadId',
    'nexusModId','nexusFileId','reviewSHA256','installedRecordVerified','enabled','archiveSha256Verified',
    'payloadFilesVerified','documentFiles','stateSHA256','archiveGenerationSHA256'])
    && ((!Object.hasOwn(value,'stateSHA256') && !Object.hasOwn(value,'archiveGenerationSHA256'))
      || (digest(value.stateSHA256) && digest(value.archiveGenerationSHA256)))
    && ['modId','downloadId','nexusModId','nexusFileId','reviewSHA256'].every(key=>value[key]===a[key])
    && value.installedRecordVerified===true && value.enabled===false && value.archiveSha256Verified===true
    && Number.isSafeInteger(value.documentFiles) && value.documentFiles>=0 && value.documentFiles<=8
    && Number.isSafeInteger(value.payloadFilesVerified) && value.payloadFilesVerified>0
    && value.payloadFilesVerified+value.documentFiles<=trackedRoute(value.operation).maxEntries;
}
// A public acknowledgement and its durable completion attest the same
// operation fields. Only the latter carries receipt identity and timestamps.
function validAcknowledgement(value,args,operation) {
  return object(value) && value.protocol===PROTOCOL && value.operation===operation
    && validParameters(args,operation) && value.requestId===args.requestId
    && validStatus(value,args,['protocol','requestId','operation']);
}
function validTrackedZipAcknowledgement(value,args) {
  return validAcknowledgement(value,args,'install_tracked_nexus_zip');
}
function validTrackedRar5Acknowledgement(value,args) {
  return validAcknowledgement(value,args,'install_tracked_nexus_rar5');
}
function validCompletion(value, attempt) {
  return base(value) && same(value,attempt) && validAttempt(attempt) && Date.parse(value.at)>=Date.parse(attempt.at)
    && validStatus(value,attempt.parameters,common);
}
function validStatus(value,a,identity) {
  if (value.operationCompleted !== true || value.diskDeploymentVerified !== false
    || value.verificationRequired !== VERIFICATION) return false;
  const fields = [...identity, 'operationCompleted', 'diskDeploymentVerified', 'verificationRequired'];
  if (value.operation === 'stage_reviewed_collection') return keys(value, [...fields, 'modId', 'downloadId',
    'trackedReviewSHA256', 'enabled', 'installedRecordVerified', 'payloadFilesVerified'])
    && value.modId === a.modId && validDownloadId(value.downloadId) && value.trackedReviewSHA256 === a.trackedReviewSHA256
    && value.enabled === false && value.installedRecordVerified === true
    && Number.isSafeInteger(value.payloadFilesVerified) && value.payloadFilesVerified >= 1 && value.payloadFilesVerified <= 4096;
  if (value.operation === 'start_reviewed_private_collection') return keys(value, [...fields, 'modId', 'downloadId',
    'trackedReviewSHA256', 'sessionId', 'started', 'rejectedUnaddressableVote', 'requiredCount', 'installationCompleted', 'stageRequestId'])
    && value.modId === a.modId && value.downloadId === a.downloadId && value.trackedReviewSHA256 === a.trackedReviewSHA256
    && value.stageRequestId === a.stageRequestId
    && dialogIdentity(value.sessionId) && value.started === true && value.rejectedUnaddressableVote === true
    && value.installationCompleted === false && Number.isSafeInteger(value.requiredCount)
    && value.requiredCount >= 1 && value.requiredCount <= 512;
  if (value.operation === 'refresh_private_collection_conflicts') return keys(value, [...fields, 'modId', 'downloadId',
    'trackedReviewSHA256', 'manifestSHA256', 'count', 'hasUnsolvedConflicts', 'recalculationVerified'])
    && ['modId', 'downloadId', 'trackedReviewSHA256', 'manifestSHA256'].every(key => value[key] === a[key])
    && value.recalculationVerified === true && Number.isSafeInteger(value.count) && value.count >= 0
    && value.hasUnsolvedConflicts === (value.count > 0);
  if (value.operation === 'set_deployment_automation') return keys(value,[...fields,'enabled','previousEnabled','globalSetting','deploymentManifestPreserved'])
    && value.enabled === a.enabled && value.previousEnabled === a.expectedEnabled
    && value.globalSetting === true && value.deploymentManifestPreserved === true;
  if (value.operation === 'add_reviewed_after_rule') return keys(value,[...fields,'ruleOwnerId','reviewSHA256',
    'rulesSHA256','manifestSHA256','profilesPreserved','enabled','addedCount'])
    && value.ruleOwnerId===a.ruleOwnerId && value.reviewSHA256===a.reviewSHA256 && value.addedCount===1
    && digest(value.rulesSHA256) && digest(value.manifestSHA256) && value.profilesPreserved===true && value.enabled===false;
  if (value.operation === 'rebind_private_collection_ordering') return keys(value,[...fields,'ruleOwnerId','replacedCount',
    'previousRulesSHA256','rulesSHA256','manifestSHA256','profilesPreserved'])
    && value.ruleOwnerId===a.ruleOwnerId && value.replacedCount===a.edgeIndexes.length && value.previousRulesSHA256===a.expectedRulesSHA256
    && digest(value.rulesSHA256) && value.rulesSHA256!==value.previousRulesSHA256
    && value.manifestSHA256===a.manifestSHA256 && value.profilesPreserved===true;
  if (value.operation==='retire_local_dev') return keys(value,[...fields,'modId','downloadId','archiveSha256Verified',
    'payloadFilesVerified','protectedStatePreserved',...(a.additional?['modIds']:[])])
    && (!a.additional || JSON.stringify(value.modIds)===JSON.stringify([a.modId,...a.additional.map(r=>r.modId)]))
    && value.modId===a.modId && value.downloadId===a.downloadId
    && value.archiveSha256Verified===true && value.protectedStatePreserved===true
    && Number.isSafeInteger(value.payloadFilesVerified) && value.payloadFilesVerified>0;
  if (value.operation === 'retire_download') return keys(value,[...fields,'downloadId','archiveRecycled',
    'downloadRecordRemoved','recycleProofSHA256','protectedStatePreserved','deploymentManifestPreserved'])
    && value.downloadId===a.downloadId && digest(value.recycleProofSHA256)
    && ['archiveRecycled','downloadRecordRemoved','protectedStatePreserved','deploymentManifestPreserved'].every(key=>value[key]===true);
  if (value.operation === 'clone_active_cyberpunk_profile') return keys(value,[...fields,'clonedProfileId','cloneName',
    'profileFileCount','profileFilesSHA256','modStateSHA256','profileActivated'])
    && /^mcp-[a-f0-9]{24}$/.test(value.clonedProfileId ?? '') && value.clonedProfileId !== a.profileId
    && value.cloneName === a.cloneName && value.profileActivated === false
    && Number.isSafeInteger(value.profileFileCount) && value.profileFileCount >= 0 && value.profileFileCount <= 2048
    && [value.profileFilesSHA256,value.modStateSHA256].every(hash=>typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
  if (value.operation === 'retire_reviewed_collection') {
    const passed = ['rootRemoved', 'memberModsPreserved', 'memberDownloadsPreserved',
      'profilesPreserved', 'settingsPreserved', 'deploymentManifestPreserved'];
    return keys(value, [...fields, 'modId', 'expectedRootSHA256', 'keeperSHA256', 'rootArchiveRemoved', ...passed])
      && ['modId', 'expectedRootSHA256', 'keeperSHA256'].every(key => value[key] === a[key])
      && passed.every(key => value[key] === true) && typeof value.rootArchiveRemoved === 'boolean';
  }
  if (value.operation === 'dismiss_incomplete_private_collection') return keys(value, [...fields, 'modId', 'downloadId',
    'trackedReviewSHA256', 'sessionId', 'startRequestId', 'manifestSHA256', 'dismissedIncomplete',
    'followupDismissed', 'failedCount', 'installationCompleted', 'protectedStatePreserved', 'deploymentManifestPreserved'])
    && ['modId','downloadId','trackedReviewSHA256','sessionId','startRequestId','manifestSHA256'].every(key => value[key] === a[key])
    && value.dismissedIncomplete === true && typeof value.followupDismissed === 'boolean'
    && value.failedCount === a.failedMemberKeys.length && value.installationCompleted === false
    && value.protectedStatePreserved === true && value.deploymentManifestPreserved === true;
  if (value.operation === 'pause_collection_install') return keys(value, [...fields, 'modId', 'downloadId',
    'trackedReviewSHA256', 'sessionId', 'startRequestId', 'paused', 'nativeSessionRetained', 'installationCompleted',
    'protectedStatePreserved', 'deploymentManifestPreserved', 'pauseCountBefore', 'pauseCountAfter',
    ...(a.earlyPause !== undefined ? ['earlyPause','nativePostprocessObserved','nativeToolDiscoveryTimestampRefreshed',
      ...(value.nativePostprocessDeferred === true ? ['nativePostprocessDeferred'] : [])] : [])])
    && ['modId','downloadId','trackedReviewSHA256','sessionId','startRequestId'].every(key => value[key] === a[key])
    && value.paused === true && value.nativeSessionRetained === true && value.installationCompleted === false
    && value.protectedStatePreserved === true
    && (a.earlyPause === undefined ? value.deploymentManifestPreserved === true
      : value.earlyPause === true && (value.nativePostprocessDeferred === true
        ? value.nativePostprocessObserved === false && value.nativeToolDiscoveryTimestampRefreshed === false
          && value.deploymentManifestPreserved === true
        : value.nativePostprocessObserved === true && typeof value.nativeToolDiscoveryTimestampRefreshed === 'boolean'
          && typeof value.deploymentManifestPreserved === 'boolean'))
    && Number.isSafeInteger(value.pauseCountBefore) && value.pauseCountBefore >= 0
    && Number.isSafeInteger(value.pauseCountAfter) && value.pauseCountAfter === value.pauseCountBefore + 1;
  if (value.operation === 'finish_reviewed_private_collection') return keys(value, [...fields, 'modId', 'downloadId',
    'trackedReviewSHA256', 'sessionId', 'transition', 'nativeTransitionVerified', 'reuseReviewSHA256'])
    && ['modId', 'downloadId', 'trackedReviewSHA256', 'sessionId', 'reuseReviewSHA256'].every(k => value[k] === a[k])
    && value.transition === 'finished' && value.nativeTransitionVerified === true;
  if (value.operation === 'respond_native_dialog') return keys(value,[...fields,'schema','action','dialogId','nativeDialogDismissalVerified','remember','abortOnly','callbackOriginVerified','targetArchiveIdentityVerified','installationCompleted','dialogDismissalOnly'])
    && value.schema === 'native-dialog-response/1' && value.action === a.action && value.dialogId === a.dialogId
    && value.nativeDialogDismissalVerified === true && value.remember === false && value.abortOnly === false
    && value.callbackOriginVerified === false && value.targetArchiveIdentityVerified === false
    && value.installationCompleted === false && value.dialogDismissalOnly === true;
  if (value.operation === 'advance_collection_wizard') return keys(value, [...fields, 'modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'action', 'transition', 'nativeTransitionVerified', 'trackedReviewSHA256'])
    && ['modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'action', 'trackedReviewSHA256'].every(key => value[key] === a[key])
    && value.transition === (a.action === 'install_now' ? 'started' : 'finished') && value.nativeTransitionVerified === true;
  if (value.operation === 'advance_collection_update_prompt') return keys(value,[...fields,'oldModId','collectionId','collectionSlug','revisionNumber','action','nativePromptDismissalVerified','installationCompleted'])
    && ['oldModId','collectionId','collectionSlug','revisionNumber','action'].every(key=>value[key] === a[key])
    && value.nativePromptDismissalVerified === true && value.installationCompleted === false;
  if (value.operation === 'respond_private_collection_dialog') return keys(value,[...fields,...privateDialogPins,'nativeDialogDismissalVerified','installationCompleted'])
    && privateDialogPins.every(key => value[key] === a[key])
    && value.nativeDialogDismissalVerified === true && value.installationCompleted === false;
  if (value.operation === 'respond_collection_dialog') return keys(value, [...fields, 'modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'dialogId', 'action', 'sessionId', 'memberKey', 'downloadId', 'oldModIds', 'nativeDialogDismissalVerified', 'installationCompleted'])
    && ['modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber', 'dialogId', 'action'].every(key => value[key] === a[key])
    && ['sessionId', 'memberKey', 'downloadId'].every(key => dialogIdentity(value[key]))
    && Array.isArray(value.oldModIds) && value.oldModIds.length > 0 && value.oldModIds.length <= 100 && value.oldModIds.every(dialogIdentity)
    && new Set(value.oldModIds).size === value.oldModIds.length && JSON.stringify(value.oldModIds) === JSON.stringify([...value.oldModIds].sort())
    && value.nativeDialogDismissalVerified === true && value.installationCompleted === false;
  if (value.operation === 'set_mods_enabled') {
    const guarded=Object.hasOwn(a,'switchGuard');
    return keys(value, [...fields, 'modIds', 'enabled', 'enabledFlagsVerified',...(guarded?['previousStateSHA256','stateSHA256']:[])])
      && JSON.stringify(value.modIds) === JSON.stringify(a.modIds) && value.enabled === a.enabled && value.enabledFlagsVerified === true
      && (!guarded || digest(value.stateSHA256) && digest(value.previousStateSHA256)
        && value.stateSHA256!==value.previousStateSHA256
        && (a.enabled || value.previousStateSHA256===a.switchGuard.stateSHA256));
  }
  if (value.operation === 'deploy_mods') return keys(value, [...fields, 'deploymentPromiseResolved']) && value.deploymentPromiseResolved === true;
  if (value.operation === 'download_nexus') return keys(value, [...fields, 'downloadId', 'reused', 'archiveSha256Verified', 'size', 'autoInstall', 'archiveCRCVerified'])
    && validDownloadId(value.downloadId) && typeof value.reused === 'boolean' && (!a.reuseOnly || value.reused) && value.archiveSha256Verified === true
    && value.size === a.size && value.autoInstall === false && value.archiveCRCVerified === false;
  if (trackedRoute(value.operation)) return trackedInstallFields(value,a,fields);
  if (value.operation === 'install_local_archive') return keys(value, [...fields, 'modId', 'downloadId', 'installedRecordVerified', 'enabled', 'archiveSha256Verified', 'payloadFilesVerified'])
    && value.modId === path.basename(a.archivePath, '.zip') && validDownloadId(value.downloadId) && value.installedRecordVerified === true && value.enabled === false
    && value.archiveSha256Verified === true && Number.isSafeInteger(value.payloadFilesVerified)
    && value.payloadFilesVerified > 0 && value.payloadFilesVerified <= 4096;
  return false; // The legacy general-purpose install_download remains disabled.
}
module.exports = { isLocalDevName, VERSION, VERIFICATION, OPERATION_NAMES, TRACKED_ARCHIVES, isOperation,
  validCleanupReport, matchesCleanupReport, validTrackedZipAcknowledgement,
  validTrackedRar5Acknowledgement, validAcknowledgement, validAttempt, validParameters, validCompletion, validFailure,
  validDownloadRetirementParameters, validDownloadRetirementPhase, validRebindParameters, validEarlyPause };
