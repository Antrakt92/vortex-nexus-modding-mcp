import crypto from 'node:crypto';
import {lstatSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {captureReleaseDiskBaseline, LIMITS, proveCurrentDeployment} from './capture-disk-baseline.mjs';
import {indexReleaseRows} from './release-inventory.mjs';
import {createToolCaller, validateContext} from './session.mjs';
import {settleReviewReads} from './settle-review-reads.mjs';
import {CONTEXT_KEYS} from './plan-contract.mjs';
import {createImmutableRecordIO} from './immutable-records.mjs';
import {completedReceipt,unusedReceipt,refusedBeforeEffect} from './receipt-observation.mjs';

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const receiptLimit = 8 * 1024 * 1024;
const receiptIO = createImmutableRecordIO({maxBytes:receiptLimit, prefix:'RELEASE_CAPTURE_RECEIPT_',
  maxTokens:2_000_000, maxDepth:64});

function need(ok, code) {
  if (!ok) throw Error(code);
}

// Recovery reconstructs the exact bytes that were published. Keep existing
// receipts byte-for-byte, dropping indentation only for oversized catalogs.
function receiptBytes(record) {
  const pretty = JSON.stringify(record, null, 2) + '\n';
  return Buffer.from(record.schema === 'collection-release-state-and-disk/1' && Buffer.byteLength(pretty) > receiptLimit
    ? JSON.stringify(record) + '\n' : pretty);
}

function saveReceipt(file, record) {
  const dir = path.dirname(file), pins = receiptIO.ancestry(dir);
  need(pins, 'RELEASE_CAPTURE_OUTPUT_REFUSED');
  const data = receiptBytes(record);
  const checkLocation = () => receiptIO.sameAncestry(dir, pins);
  try { receiptIO.readJSON(file, undefined, data); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { receiptIO.publish(dir, path.basename(file), data, pins, checkLocation); }
    catch (publishError) {
      if (publishError.code !== 'EEXIST') throw publishError;
      receiptIO.readJSON(file, undefined, data);
    }
  }
  checkLocation();
  return {file, sha256:sha(data), nativeEffects:false};
}

function activeContext(health) {
  need(health?.protocol === 'vortex-agent/1', 'RELEASE_CAPTURE_WRONG_PROTOCOL');
  const current = Object.fromEntries(CONTEXT_KEYS.map(key => [key, health[key]]));
  validateContext(current);
  need(current.gameId === 'cyberpunk2077', 'RELEASE_CAPTURE_WRONG_GAME');
  return current;
}

function checkMetadata(snapshot, context, privateRootMatches) {
  const invalid = 'RELEASE_CAPTURE_NATIVE_STATE_UNAVAILABLE';
  need(snapshot?.gameId === context.gameId && snapshot.profileId === context.profileId
    && snapshot.nativeEffects === false && snapshot.diskDeploymentVerified === false
    && snapshot.raw?.serializationSchema === 'sorted-object-keys-arrays-ordered-Date-ISO-v1', invalid);
  const {mods} = indexReleaseRows(snapshot, context, {
    invalid, duplicate:'RELEASE_CAPTURE_NATIVE_DUPLICATE',
    validId: id => typeof id === 'string' && id.length > 0,
  });
  need(mods.size > 0, invalid);
  if (privateRootMatches !== undefined) {
    need(Array.isArray(privateRootMatches) && privateRootMatches.length <= mods.size
      && new Set(privateRootMatches).size === privateRootMatches.length && privateRootMatches.every(id => {
        const mod = mods.get(id);
        return mod?.type === 'collection' && mod.state === 'installed' && mod.enabled && mod.installationPath === id
          && typeof mod.archiveId === 'string';
      }), 'RELEASE_CAPTURE_PRIVATE_ROOT_PROOF_INVALID');
  }
}

const fileGeneration = info => [info.dev,info.ino,info.size,info.nlink,info.mtimeNs,info.ctimeNs].join(':');

async function verifyFile(file, expected, limit, retainBytes = false) {
  const before = await fs.lstat(file, {bigint:true});
  need(before.isFile() && before.ino > 0n && before.size > 0n && before.size <= BigInt(limit),
    'RELEASE_CAPTURE_FILE_REFUSED');
  const descriptor = await fs.open(file, 'r');
  try {
    const stat = await descriptor.stat({bigint:true}), generation = fileGeneration(before);
    need(stat.isFile() && fileGeneration(stat) === generation, 'RELEASE_CAPTURE_FILE_CHANGED');
    const size = Number(stat.size);
    const hash = crypto.createHash('sha256');
    // Read retained receipts directly into the final buffer. Hash-only reads
    // reuse one bounded chunk. A short read must never leave a gap in either.
    need(!retainBytes || size <= 64 * 1024 * 1024, 'RELEASE_CAPTURE_FILE_REFUSED');
    const buffer = Buffer.allocUnsafe(retainBytes ? size : Math.min(size, LIMITS.chunkBytes));
    let bytes = 0;
    while (bytes < size) {
      const offset = retainBytes ? bytes : 0;
      const {bytesRead} = await descriptor.read(buffer, offset, Math.min(size - bytes, LIMITS.chunkBytes), bytes);
      need(bytesRead > 0, 'RELEASE_CAPTURE_FILE_CHANGED');
      hash.update(buffer.subarray(offset, offset + bytesRead));
      bytes += bytesRead;
    }
    const after = await fs.lstat(file,{bigint:true});
    need(after.isFile() && fileGeneration(after) === generation
      && fileGeneration(await descriptor.stat({bigint:true})) === generation
      && bytes === size && hash.digest('hex') === expected, 'RELEASE_CAPTURE_FILE_CHANGED');
    return retainBytes ? buffer : generation;
  } finally { await descriptor.close(); }
}

// A host read can outlive any earlier file check. Hash the approved bytes
// again after that read, then check the whole set together so a change to
// the first file during a later read cannot qualify a receipt or intent.
async function recheckInputs(pins) {
  const checked = new Map();
  for (const [{path:file,sha256},limit] of pins) {
    const previous = checked.get(file);
    if (previous && previous.sha256 === sha256 && previous.limit <= limit) continue;
    const generation = await verifyFile(file,sha256,limit);
    need(!previous || previous.generation === generation, 'RELEASE_CAPTURE_FILE_CHANGED');
    checked.set(file,{generation,sha256,limit});
  }
  for (const [file,{generation}] of checked) {
    const current = lstatSync(file,{bigint:true,throwIfNoEntry:false});
    need(current?.isFile() && fileGeneration(current) === generation, 'RELEASE_CAPTURE_FILE_CHANGED');
  }
}

function snapshotInputs(ref,snapshot,deployment) {
  const pins = [[ref,receiptLimit],[snapshot.disk,64 * 1024 * 1024]];
  if (deployment) pins.push([deployment.expected,receiptLimit]);
  return pins;
}

export async function collectReleaseState({input, inputSHA256, output, candidate, call = createToolCaller(),
    capture = captureReleaseDiskBaseline}) {
  need(typeof candidate?.path === 'string' && path.isAbsolute(candidate.path)
    && digest(candidate.sha256), 'RELEASE_CAPTURE_CANDIDATE_REQUIRED');
  candidate = structuredClone(candidate);
  await verifyFile(candidate.path, candidate.sha256, 512 * 1024 * 1024);
  const health = await call('health');
  const context = activeContext(health);
  const scope = {gameId:context.gameId, profileId:context.profileId};
  const version = health.privateRootCheckVersion;
  need(version === undefined || version === 1, 'RELEASE_CAPTURE_PRIVATE_ROOT_VERSION');
  const readMetadata = async () => {
    const response = await call('read_collection_release_state', version ? {...scope,includePrivateRoots:true} : scope);
    need((response?.privateRootMatches !== undefined) === (version === 1),
      'RELEASE_CAPTURE_PRIVATE_ROOT_PROOF_INVALID');
    checkMetadata(response, context, response?.privateRootMatches);
    return response;
  };
  const activity = async () => {
    const state = await call('wait_for_collection_activity', {...scope, timeoutMs:1});
    need(state.collectionSession?.available === true && state.collectionSession.present === false
      && state.nativeDialog?.available === true && state.nativeDialog.count === 0
      && state.renderer?.available === true
      && ['installNow','done','downloadUpdate'].every(name => state.renderer.prompts?.[name] === false),
    'RELEASE_CAPTURE_COLLECTION_BUSY');
  };
  await activity();
  const before = JSON.stringify(await readMetadata());
  const disk = structuredClone(await capture({input, inputSHA256, output, apply:true}));
  const diskContext = validateContext(disk.health);
  need(disk.status === 'captured' && disk.noManagedWrites === true && disk.manifestPairs > 0
    && same(diskContext, context) && digest(disk.sha256)
    && path.resolve(disk.file) === path.resolve(output, 'ROOT-DISK-BEFORE.json'),
  'RELEASE_CAPTURE_DISK_CONTEXT_DIFFERS');
  const diskBytes = await verifyFile(disk.file, disk.sha256, 64 * 1024 * 1024, true);
  const physical = JSON.parse(diskBytes);
  need(physical.schema === 'root-current-physical-ledger/1'
    && same(validateContext(physical.health), context)
    && physical.sourceProof === path.resolve(input) && physical.sourceProofSHA256 === inputSHA256
    && digest(physical.manifestSHA256) && physical.records?.length === disk.manifestPairs,
  'RELEASE_CAPTURE_DISK_CONTEXT_DIFFERS');
  const manifest = {path:path.join(context.gamePath,'vortex.deployment.json'),sha256:physical.manifestSHA256};
  await verifyFile(manifest.path,manifest.sha256,LIMITS.manifestBytes);
  const after = await readMetadata();
  await activity();
  const current = await call('health');
  need(same(activeContext(current), context) && current.privateRootCheckVersion === version,
    'RELEASE_CAPTURE_NATIVE_STATE_CHANGED');
  const atUTC = new Date().toISOString();
  const ledger = {path:disk.file,sha256:disk.sha256,manifestSHA256:physical.manifestSHA256};
  const parent = await fs.lstat(output);
  need(parent.isDirectory() && !parent.isSymbolicLink(), 'RELEASE_CAPTURE_OUTPUT_REFUSED');
  const file = path.join(output, 'RELEASE-STATE-AND-DISK.json');
  await recheckInputs([[candidate,512 * 1024 * 1024],[{path:input,sha256:inputSHA256},LIMITS.inputBytes],
    [ledger,64 * 1024 * 1024],[manifest,LIMITS.manifestBytes]]);
  need(before === JSON.stringify(after), 'RELEASE_CAPTURE_NATIVE_STATE_CHANGED');
  // Stage hashes the ordinary projection, even for enhanced release captures.
  const {privateRootMatches,...state} = after;
  const record = {
    schema:'collection-release-state-and-disk/1', atUTC, context, candidate, disk:ledger,
    state, stateSHA256:sha(JSON.stringify(state)), nativeEffects:false,
    ...(version && {privateRootMatches}),
  };
  const written = saveReceipt(file, record);
  const afterParent = await fs.lstat(output);
  need(afterParent.isDirectory() && afterParent.dev === parent.dev && afterParent.ino === parent.ino,
    'RELEASE_CAPTURE_OUTPUT_REFUSED');
  return {...written, manifestPairs:disk.manifestPairs,
    releaseBaseline:{candidateSHA256:candidate.sha256, manifestSHA256:physical.manifestSHA256,
      stateSHA256:record.stateSHA256}};
}

const releaseOperations = {
  stage:'stage_reviewed_collection', start:'start_reviewed_private_collection',
  finish:'finish_reviewed_private_collection', deploy:'deploy_mods',
  conflicts:'refresh_private_collection_conflicts',
};

async function readPinned(ref, limit) {
  need(typeof ref?.path === 'string' && path.isAbsolute(ref.path) && digest(ref.sha256),
    'RELEASE_CAPTURE_FILE_PIN_REQUIRED');
  const bytes = await verifyFile(ref.path, ref.sha256, limit, true);
  return JSON.parse(bytes);
}
export {readPinned as readPinnedReleaseFile};

function reviewedRelativePath(entry) {
  const relative = typeof entry?.path === 'string' ? entry.path.split('/') : [];
  need(relative.length && relative.every(part => part && !/[\\:\x00-\x1f]/.test(part) && !['.','..'].includes(part))
    && typeof entry.owner === 'string' && entry.owner && !/[\\/:\x00-\x1f]/.test(entry.owner)
    && !['.','..'].includes(entry.owner) && digest(entry.sha256) && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0,
  'RELEASE_INSTALL_DEPLOYMENT_REVIEW_INVALID');
  return relative;
}

export async function readExpectedReleaseDeployment(deployment,candidateSHA256) {
  const expected = deployment ? await readPinned(deployment.expected,8 * 1024 * 1024) : null;
  need(!deployment || expected?.schema === 'collection-expected-deployment/1'
    && digest(candidateSHA256) && expected.candidateSHA256 === candidateSHA256 && Array.isArray(expected.files)
    && expected.files.length > 0 && expected.files.length <= LIMITS.pairs, 'RELEASE_INSTALL_DEPLOYMENT_REVIEW_INVALID');
  if (expected) need(new Set(expected.files.map(row => reviewedRelativePath(row).join('/').toLowerCase())).size === expected.files.length,
    'RELEASE_INSTALL_DEPLOYMENT_REVIEW_INVALID');
  return expected;
}

async function validatedSnapshot(ref) {
  const snapshot = await readPinned(ref, receiptLimit);
  const context = validateContext(snapshot.context);
  need(snapshot.schema === 'collection-release-state-and-disk/1'
    && snapshot.nativeEffects === false && digest(snapshot.candidate?.sha256)
    && digest(snapshot.disk?.manifestSHA256)
    && snapshot.stateSHA256 === sha(JSON.stringify(snapshot.state))
    && Number.isFinite(Date.parse(snapshot.atUTC)), 'RELEASE_CAPTURE_INVALID_RECEIPT');
  const physical = await readPinned(snapshot.disk,64 * 1024 * 1024);
  need(physical.schema === 'root-current-physical-ledger/1' && physical.noManagedWrites === true
    && same(validateContext(physical.health),context) && physical.manifestSHA256 === snapshot.disk.manifestSHA256
    && Array.isArray(physical.records) && physical.records.length > 0, 'RELEASE_CAPTURE_DISK_CONTEXT_DIFFERS');
  checkMetadata(snapshot.state, context, snapshot.privateRootMatches);
  return {snapshot, physical};
}

function checkRootVersion(snapshot, version) {
  need(version === (snapshot.privateRootMatches === undefined ? undefined : 1),
    'RELEASE_CAPTURE_PRIVATE_ROOT_VERSION');
}

async function checkReleaseHost(initial, call) {
  const health = await call('health');
  need(same(activeContext(health), initial.context), 'RELEASE_INSTALL_CONTEXT_CHANGED');
  checkRootVersion(initial, health.privateRootCheckVersion);
}

// Validate the full approved pair once per run. Later new requests must
// still match both byte pins. Existing intents only need reconciliation.
export async function validateDownloadBaseline(before, candidateSHA256, privateRootCheckVersion, deployment) {
  const {snapshot} = await validatedSnapshot(before);
  checkRootVersion(snapshot, privateRootCheckVersion);
  need(snapshot.candidate.sha256 === candidateSHA256, 'COLLECTION_WORKFLOW_CANDIDATE_DIFFERS');
  const pins = snapshotInputs(before,snapshot,deployment);
  return () => recheckInputs(pins);
}

export async function recoverReleaseCapture({input, inputSHA256, output, candidate}) {
  const file = path.join(output,'RELEASE-STATE-AND-DISK.json');
  const pins = receiptIO.ancestry(output);
  need(pins, 'RELEASE_CAPTURE_OUTPUT_REFUSED');
  const record = receiptIO.readJSON(file);
  const bytes = receiptBytes(record);
  const sha256 = sha(bytes);
  const {snapshot,physical} = await validatedSnapshot({path:file,sha256});
  need(same(snapshot.candidate,candidate) && physical.sourceProof === path.resolve(input)
    && digest(inputSHA256) && physical.sourceProofSHA256 === inputSHA256
    && snapshot.disk.path === path.join(output,'ROOT-DISK-BEFORE.json'), 'RELEASE_CAPTURE_RECOVERY_DIFFERS');
  receiptIO.readJSON(file,undefined,bytes);
  receiptIO.sameAncestry(output,pins);
  return {file,sha256,manifestPairs:physical.records.length,nativeEffects:false,recovered:true,
    releaseBaseline:{candidateSHA256:snapshot.candidate.sha256,manifestSHA256:snapshot.disk.manifestSHA256,
      stateSHA256:snapshot.stateSHA256}};
}

const requestForStep = (requests, step, recovery, startFallback) =>
  (step === 'finish' ? recovery?.requestId : step === 'start' ? startFallback?.requestId : undefined) ?? requests[step];

async function observePreEffectRefusal({originalId, expected, operation, codes, time, call, observation}) {
  const row = observation ?? await call('reconcile_operation', {requestId:originalId});
  const {attempt, failure} = row ?? {};
  if (!(refusedBeforeEffect(row,operation)
    && Object.keys(attempt.parameters).length === Object.keys(expected).length
    && Object.keys(expected).every(key => same(attempt.parameters[key],expected[key]))
    && codes.includes(failure.errorCode) && Date.parse(attempt.at) >= time
    && Date.parse(failure.at) >= Date.parse(attempt.at))) return null;
  return {originalRequestId:originalId, originalAttemptSHA256:sha(JSON.stringify(attempt)),
    originalFailureSHA256:sha(JSON.stringify(failure)), refusalAt:failure.at, errorCode:failure.errorCode};
}

const collectionRoot = ({completion}) => ({modId:completion.modId,downloadId:completion.downloadId,
  trackedReviewSHA256:completion.trackedReviewSHA256});

async function observeFinishRefusal({context, originalId, recovery, start, stage, time, call}) {
  need(start && stage, 'RELEASE_FINISH_RECOVERY_START_UNVERIFIED');
  const expected = {...context,...collectionRoot(stage),requestId:originalId,
    startRequestId:start.attempt.requestId,sessionId:start.completion.sessionId};
  const refusal = await observePreEffectRefusal({originalId,expected,time,call,operation:releaseOperations.finish,
    codes:['COLLECTION_WIZARD_PRIVATE_FINISH_SESSION_UNVERIFIED_ARCHIVE']});
  need(refusal && recovery.reuseReviewSHA256 !== expected.trackedReviewSHA256, 'RELEASE_FINISH_RECOVERY_REFUSAL_UNVERIFIED');
  return {...refusal,requestId:recovery.requestId,reuseReviewSHA256:recovery.reuseReviewSHA256};
}

async function observeStagedStartRefusal({context, originalId, stage, time, call, observation}) {
  if (!stage) return null;
  const expected = {...context,...collectionRoot(stage),requestId:originalId,stageRequestId:stage.attempt.requestId};
  return observePreEffectRefusal({originalId,expected,time,call,observation,operation:releaseOperations.start,
    codes:['COLLECTION_WIZARD_PRIVATE_STAGED_CONTROL_UNVERIFIED','COLLECTION_WIZARD_PRIVATE_STAGED_CONTROL_CHANGED',
      'COLLECTION_WIZARD_PRIVATE_FRESH_DRIVER_REQUIRED']});
}

async function observeReleaseChain(initial, requests, call, recovery, startFallback, {finalizing=false}={}) {
  const context = initial.context;
  const ids = Object.keys(releaseOperations).map(key => requests?.[key]);
  if (recovery !== undefined) {
    need(recovery && Object.keys(recovery).sort().join(',') === 'requestId,reuseReviewSHA256'
      && digest(recovery.reuseReviewSHA256), 'RELEASE_FINISH_RECOVERY_INVALID');
    ids.push(recovery.requestId);
  }
  if (startFallback !== undefined) {
    need(startFallback && Object.keys(startFallback).join(',') === 'requestId', 'RELEASE_START_FALLBACK_INVALID');
    ids.push(startFallback.requestId);
  }
  need(ids.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id))
    && new Set(ids.map(id => id.toLowerCase())).size === ids.length, 'RELEASE_CAPTURE_BAD_REQUEST_IDS');
  // Overlap historical reads only once both snapshots are sealed. Keep
  // fallback/refusal paths serial. In particular never prefetch across a
  // mutation or carry observations from one polling iteration to another.
  const paired = finalizing && recovery === undefined && startFallback === undefined;
  const prefetched = new Map();
  async function readStep(key,requestId) {
    if (paired && (key === 'stage' || key === 'finish')) {
      const other = key === 'stage' ? 'start' : 'deploy';
      const batch = [requestId, requests[other]];
      const replies = await settleReviewReads(batch.map(async id => call('reconcile_operation',{requestId:id})));
      for (const [i,reply] of replies.entries()) prefetched.set(batch[i],reply);
    }
    const reply = prefetched.get(requestId);
    if (!reply) return call('reconcile_operation',{requestId});
    prefetched.delete(requestId);
    if (reply.status === 'rejected') throw reply.reason;
    return reply.value;
  }
  const observed = {};
  let time = Date.parse(initial.atUTC);
  let next = null, finishRecovery = null, startRefusal = null;
  for (const [key, operation] of Object.entries(releaseOperations)) {
    if (key === 'start' && startFallback) {
      const refusal = await observeStagedStartRefusal({context,originalId:requests.start,stage:observed.stage,time,call});
      need(refusal, 'RELEASE_START_FALLBACK_REFUSAL_UNVERIFIED');
      startRefusal = {...refusal,requestId:startFallback.requestId};
      time = Date.parse(refusal.refusalAt);
    }
    if (key === 'finish' && recovery) {
      finishRecovery = await observeFinishRefusal({context, originalId:requests.finish, recovery,
        start:observed.start, stage:observed.stage, time, call});
      time = Date.parse(finishRecovery.refusalAt);
    }
    const requestId = requestForStep(requests, key, recovery, startFallback);
    const row = await readStep(key,requestId);
    const {attempt, completion} = row ?? {};
    if (key === 'start' && !startFallback && next === null && row?.failure) {
      startRefusal = await observeStagedStartRefusal({context,originalId:requestId,stage:observed.stage,
        time,call,observation:row});
      if (startRefusal) { next = key; continue; }
    }
    if (unusedReceipt(row)) {
      next ??= key;
      continue;
    }
    const refusal = 'RELEASE_CAPTURE_OPERATION_UNVERIFIED_' + key.toUpperCase();
    need(next === null, refusal + '_GAP');
    need(completedReceipt(row,operation), refusal + '_RECEIPT');
    need(attempt.requestId === requestId, refusal + '_REQUEST');
    need(same(Object.fromEntries(CONTEXT_KEYS.map(field => [field,attempt.parameters[field]])), context),
      refusal + '_CONTEXT');
    need(Date.parse(attempt.at) >= time, refusal + '_TIME');
    observed[key] = {attempt, completion};
    time = Date.parse(completion.at);
  }
  const {stage, start, finish, conflicts} = observed;
  const baseline = {candidateSHA256:initial.candidate.sha256,
    manifestSHA256:initial.disk.manifestSHA256,stateSHA256:initial.stateSHA256};
  const root = ['modId','downloadId','trackedReviewSHA256'];
  need((!stage || same(stage.attempt.parameters.releaseBaseline, baseline))
    && (!start || (startFallback ? start.completion.stageRequestId === undefined
      : start.completion.stageRequestId === undefined || start.completion.stageRequestId === stage.attempt.requestId))
    && (!finish || finish.attempt.parameters.startRequestId === start.attempt.requestId
      && finish.completion.sessionId === start.completion.sessionId
      && (!recovery || finish.completion.reuseReviewSHA256 === recovery.reuseReviewSHA256))
    && [start,finish,conflicts].filter(Boolean).every(row => root.every(key => row.completion[key] === stage.completion[key])),
  'RELEASE_CAPTURE_CHAIN_DIFFERS');
  return {observed,next,time,finishRecovery,startRefusal};
}

// The transport can reorder object keys. Preserve array order and exact
// membership, including optional fields such as reuseReviewSHA256.
function bindingDigest(value) {
  return sha(JSON.stringify(value,(_,row)=>row && typeof row==='object' && !Array.isArray(row)
    ? Object.fromEntries(Object.keys(row).sort().map(key=>[key,row[key]])) : row));
}

function localRecord(file) {
  try {return receiptIO.readJSON(file);}
  catch(error) {
    if(error.code!=='ENOENT') throw error;
    return undefined;
  }
}

function checkReleaseIntents(before,requests,observed,startRefusal,finishRecovery) {
  const prior={}, dir=path.dirname(before.path);
  const parents=receiptIO.ancestry(dir);
  need(parents,'RELEASE_CAPTURE_OUTPUT_REFUSED');
  const plan=localRecord(path.join(dir,'RELEASE-INSTALL-PLAN.json'));
  const historical=plan?.historicalSteps;
  if(plan!==undefined) {
    const root=observed.stage?.completion;
    need(plan?.before?.sha256===before.sha256 && bindingDigest(plan.requests)===bindingDigest(requests)
      && (!root || plan.root?.modId===root.modId && plan.root.trackedReviewSHA256===root.trackedReviewSHA256)
      && (plan.schema===undefined && historical===undefined
        || plan.schema==='collection-release-install-plan/2' && Number.isInteger(historical)
          && historical>=0 && historical<=Object.keys(observed).length),'RELEASE_CAPTURE_RECEIPT_CHANGED');
  }
  let bound=false;
  function verify(step,parameters,refused=false) {
    const {requestId}=parameters;
    const intent=localRecord(path.join(dir,`RELEASE-INTENT-${requestId}.json`));
    const managed=bound || (historical!==undefined && Object.keys(prior).length>=historical);
    const finishPin=step==='finish' ? localRecord(path.join(dir,`RELEASE-PIN-${requestId}.json`)) : undefined;
    const required=managed && !refused || refused && step==='start' || finishPin!==undefined;
    if(finishPin!==undefined) need(finishPin?.requestId===requestId && intent
      && finishPin.intentSHA256===bindingDigest(intent),'RELEASE_CAPTURE_INTENT_DIFFERS');
    if(intent===undefined) {
      // Only a historical/manual step or an independently observed refusal
      // can lack a controller record. Never silently downgrade a managed chain.
      need(!required,'RELEASE_CAPTURE_INTENT_DIFFERS');
      return;
    }
    const root=observed.stage.completion;
    const legacy=intent?.schema==='collection-release-install-intent/1';
    need(intent?.step===step && intent.requestId===requestId && intent.before?.sha256===before.sha256
      && intent.root?.modId===root.modId && intent.root.trackedReviewSHA256===root.trackedReviewSHA256
      && ['stageRequestId','reuseReviewSHA256','manifestSHA256'].every(k=>intent[k]===parameters[k])
      && (legacy ? ((!required || step==='stage') && intent.parametersSHA256===undefined && intent.priorSHA256===undefined)
        : intent.schema==='collection-release-install-intent/2'
          && intent.parametersSHA256===bindingDigest(parameters)
          && intent.priorSHA256===bindingDigest(prior)), 'RELEASE_CAPTURE_INTENT_DIFFERS');
    if(!legacy) bound=true;
  }
  for(const step of Object.keys(releaseOperations)) {
    const refusal=step==='start' ? startRefusal : step==='finish' ? finishRecovery : null;
    if(refusal) {
      const context=Object.fromEntries(CONTEXT_KEYS.map(k=>[k,prior.stage.attempt.parameters[k]]));
      verify(step,{...context,...collectionRoot(prior.stage),requestId:refusal.originalRequestId,
        ...(step==='start'?{stageRequestId:prior.stage.attempt.requestId}
          :{startRequestId:prior.start.attempt.requestId,sessionId:prior.start.completion.sessionId})},true);
    }
    if(!observed[step]) break;
    verify(step,observed[step].attempt.parameters);
    prior[step]=observed[step];
  }
  receiptIO.sameAncestry(dir,parents);
  return plan;
}

function unresolvedConflicts(observed) {
  const completion = observed.conflicts?.completion;
  if (!completion || completion.count === 0) return null;
  const {requestId,count,manifestSHA256} = completion;
  return {requestId,count,manifestSHA256};
}

export async function inspectReleaseCapture({before, requests, finishRecovery, startFallback, call = createToolCaller()}) {
  before = structuredClone(before);
  const {snapshot} = await validatedSnapshot(before);
  const {observed,next,finishRecovery:verifiedRecovery,startRefusal} =
    await observeReleaseChain(snapshot,requests,call,finishRecovery,startFallback);
  await recheckInputs(snapshotInputs(before,snapshot));
  checkReleaseIntents(before,requests,observed,startRefusal,verifiedRecovery);
  const stage = observed.stage?.completion;
  const conflicts = unresolvedConflicts(observed);
  return {status:!startFallback && startRefusal ? 'start_query_refused' : next ? 'awaiting_receipt'
    : conflicts ? 'unresolved_conflicts' : 'receipts_complete',
    completed:Object.keys(observed),
    next:next ? {step:next,requestId:requestForStep(requests,next,finishRecovery,startFallback)} : null,
    ...(conflicts && {conflicts}),
    ...(verifiedRecovery && {finishRecovery:verifiedRecovery}),
    ...(startRefusal && (startFallback ? {startFallback:startRefusal} : {startRefusal})),
    root:stage ? {modId:stage.modId,downloadId:stage.downloadId,trackedReviewSHA256:stage.trackedReviewSHA256} : null,
    sessionId:observed.start?.completion.sessionId ?? null, nativeEffects:false, replayAllowed:false};
}

function finishedGameArchive(row) {
  return row?.state === 'finished' && row.recordKeys.includes('game') && row.recordKeys.includes('state')
    && row.recordKeys.includes('localPath') && !Object.hasOwn(row,'installedForOtherGame');
}

function checkInstalledRoot(snapshot, {modId,downloadId}, initial) {
  const {mods,downloads,gameDownloads} = snapshot.state.raw;
  const root = mods.find(row => row.id === modId);
  need(root?.type === 'collection' && root.state === 'installed' && root.enabled === true
    && root.installationPath === modId && root.archiveId === downloadId
    && (initial.privateRootMatches === undefined) === (snapshot.privateRootMatches === undefined)
    && (snapshot.privateRootMatches === undefined || snapshot.privateRootMatches.includes(modId))
    && gameDownloads > 0
    && finishedGameArchive(downloads.find(row => row.id === downloadId)), 'RELEASE_CAPTURE_ROOT_DIFFERS');
}

async function checkReviewedDeployment(ref, initial, expected, afterTime, root) {
  const {snapshot,physical} = await validatedSnapshot(ref);
  need(same(snapshot.context,initial.context) && same(snapshot.candidate,initial.candidate)
    && Date.parse(snapshot.atUTC) >= afterTime, 'RELEASE_INSTALL_DEPLOYMENT_SNAPSHOT_DIFFERS');
  checkInstalledRoot(snapshot,root,initial);
  const {gamePath,stagingPath} = initial.context;
  const index = new Map(physical.records.map(row => [path.relative(gamePath,row.game).toLowerCase(),row]));
  need(index.size === physical.records.length && expected.files.length === index.size,
    'RELEASE_INSTALL_DEPLOYMENT_COUNT_DIFFERS');
  for (const entry of expected.files) {
    const relative = reviewedRelativePath(entry);
    const key = path.join(...relative).toLowerCase(), row = index.get(key);
    need(row?.game === path.join(gamePath,...relative) && row.stage === path.join(stagingPath,entry.owner,...relative)
      && row.sha256 === entry.sha256 && row.bytes === entry.bytes && Number.isSafeInteger(row.links) && row.links >= 2,
    'RELEASE_INSTALL_DEPLOYMENT_FILE_DIFFERS');
    index.delete(key);
  }
  return {snapshot, physical};
}

async function captureDeploymentCheckpoint({before, initial, physical, phase, call, takeSnapshot, validate}) {
  const dir = path.dirname(before.path);
  const parents = receiptIO.ancestry(dir);
  need(parents, 'RELEASE_CAPTURE_OUTPUT_REFUSED');
  const checkpoint = path.join(dir,`RELEASE-${phase}.json`);
  let stored;
  try { stored = receiptIO.readJSON(checkpoint); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (stored !== undefined) {
    need(stored.phase === phase && same(stored.before,before), 'RELEASE_INSTALL_CHECKPOINT_DIFFERS');
    return {ref:stored.snapshot,verified:await validate(stored.snapshot)};
  }
  const source = await readPinned({path:physical.sourceProof,sha256:physical.sourceProofSHA256},LIMITS.inputBytes);
  const context = initial.context;
  need(source.schema === 'read-capture-disk-input/1' && same(validateContext(source.health),context),
    'RELEASE_INSTALL_CAPTURE_SCOPE_DIFFERS');
  await checkReleaseHost(initial,call);
  const manifest = path.join(context.gamePath,'vortex.deployment.json');
  const descriptor = await fs.open(manifest,'r');
  let manifestSHA256;
  try {
    const stat = await descriptor.stat();
    need(stat.isFile() && stat.size > 0 && stat.size <= LIMITS.manifestBytes, 'RELEASE_CAPTURE_FILE_REFUSED');
    const hash = crypto.createHash('sha256');
    for await (const chunk of descriptor.createReadStream({autoClose:false,start:0,end:stat.size-1})) hash.update(chunk);
    manifestSHA256 = hash.digest('hex');
  } finally { await descriptor.close(); }
  await verifyFile(manifest,manifestSHA256,LIMITS.manifestBytes);
  receiptIO.sameAncestry(dir,parents);
  const attempt = await fs.mkdtemp(path.join(dir,`${phase}-`));
  const packet = saveReceipt(path.join(attempt,'DISK-INPUT.json'), {...source,health:context,manifestSHA256,
    observedAtUTC:new Date().toISOString()});
  const proof = await takeSnapshot({input:packet.file,inputSHA256:packet.sha256,output:path.join(attempt,'capture'),
    candidate:initial.candidate,call});
  const snapshot = {path:proof.file,sha256:proof.sha256};
  const verified = await validate(snapshot);
  receiptIO.sameAncestry(dir,parents);
  saveReceipt(checkpoint,{phase,before,snapshot});
  // Publication may race with changes. Reopen and hash both files again, but
  // reuse their parsed contents and the reviewed joins only within this call.
  await recheckInputs(snapshotInputs(snapshot,verified.snapshot));
  return {ref:snapshot,verified};
}

export async function reviewApprovedDownloadBaseline({before,workflowId,createdDownloadIds,apply = false,
    call = createToolCaller(),takeSnapshot = collectReleaseState}) {
  need(digest(workflowId) && Array.isArray(createdDownloadIds) && createdDownloadIds.length > 0
    && createdDownloadIds.length <= 512 && new Set(createdDownloadIds).size === createdDownloadIds.length
    && createdDownloadIds.every(id => typeof id === 'string' && /^[^\x00-\x1f\x7f]{1,512}$/.test(id)),
  'RELEASE_DOWNLOAD_BASELINE_PINS_REQUIRED');
  const {snapshot:initial,physical} = await validatedSnapshot(before);
  const phase = 'AFTER-DOWNLOADS-' + workflowId;
  const created = new Set(createdDownloadIds);
  const validate = async ref => {
    const {snapshot,physical:updatedDisk} = await validatedSnapshot(ref);
    const [old, current] = [initial.state,snapshot.state];
    const observedNew = current.raw.downloads.filter(item => created.has(item.id));
    need(same(snapshot.context,initial.context) && same(snapshot.candidate,initial.candidate)
      && Date.parse(snapshot.atUTC) >= Date.parse(initial.atUTC) && snapshot.disk.manifestSHA256 === initial.disk.manifestSHA256
      && same(updatedDisk.records,physical.records) && Array.isArray(physical.settings)
      && same(updatedDisk.settings,physical.settings) && physical.preferenceDiscovery?.schema === 'read-capture-preference-discovery/1'
      && same(updatedDisk.preferenceDiscovery,physical.preferenceDiscovery) && !old.raw.downloads.some(item => created.has(item.id))
      && observedNew.length === created.size && new Set(observedNew.map(item => item.id)).size === created.size
      && observedNew.every(finishedGameArchive) && same(snapshot.privateRootMatches,initial.privateRootMatches)
      && current.raw.gameDownloads === old.raw.gameDownloads + created.size
      && same({...current,raw:{...current.raw,gameDownloads:old.raw.gameDownloads,
        downloads:current.raw.downloads.filter(item => !created.has(item.id))}},old),
    'RELEASE_DOWNLOAD_BASELINE_COLLATERAL_CHANGED');
    return {snapshot};
  };
  if (!apply) {
    let stored;
    try { stored = receiptIO.readJSON(path.join(path.dirname(before.path),`RELEASE-${phase}.json`)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    need(stored.phase === phase && same(stored.before,before),'RELEASE_DOWNLOAD_BASELINE_DIFFERS');
    await validate(stored.snapshot);
    return stored.snapshot;
  }
  const {ref} = await captureDeploymentCheckpoint({before,initial,physical,phase,call,takeSnapshot,validate});
  return ref;
}

function collectionFinishBlocker(session) {
  if (session?.available !== true || session.present !== true) return null;
  const {failedCount,ignoredCount} = session.counters ?? {};
  if ([failedCount,ignoredCount].some(count => Number.isSafeInteger(count) && count > 0))
    return 'collection_members_need_review';
  return session.stalled === true ? 'collection_session_stalled' : null;
}

function membersReadyForFinish(session) {
  const {totalRequired,installedCount,ignoredCount,failedCount,totalOptional} = session?.counters ?? {};
  return session?.available === true && session.present === true && session.stalled === false
    && Number.isSafeInteger(totalRequired) && totalRequired > 0 && installedCount === totalRequired
    && ignoredCount === 0 && failedCount === 0 && totalOptional === 0;
}

export async function runReleaseInstallation({before, requests, root, deployment, after, reuseReviewSHA256, finishRecovery,
    startFallback, restartConfirmed = false, stopAfterStage = false,
    call = createToolCaller(), takeSnapshot = collectReleaseState}) {
  before = structuredClone(before);
  deployment = structuredClone(deployment);
  need(typeof stopAfterStage === 'boolean', 'RELEASE_INSTALL_STAGE_BOUNDARY_INVALID');
  const {snapshot:initial,physical} = await validatedSnapshot(before);
  need(typeof root?.modId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(root.modId)
    && digest(root.trackedReviewSHA256), 'RELEASE_INSTALL_ROOT_REQUIRED');
  need(reuseReviewSHA256 === undefined || digest(reuseReviewSHA256) && reuseReviewSHA256 !== root.trackedReviewSHA256,
    'RELEASE_INSTALL_REUSE_REVIEW_INVALID');
  need(finishRecovery === undefined || reuseReviewSHA256 === undefined, 'RELEASE_FINISH_RECOVERY_INVALID');
  const finishReview = finishRecovery?.reuseReviewSHA256 ?? reuseReviewSHA256;
  const context = initial.context;
  const scope = {gameId:context.gameId,profileId:context.profileId};
  const dir = path.dirname(before.path), parents = receiptIO.ancestry(dir);
  need(parents, 'RELEASE_CAPTURE_OUTPUT_REFUSED');
  root = {modId:root.modId,trackedReviewSHA256:root.trackedReviewSHA256};
  const result = (status, observed, next) => ({status, completed:Object.keys(observed),
    next:next ? {step:next,requestId:requestForStep(requests,next,finishRecovery,startFallback)} : null, replayAllowed:false});
  const expected = await readExpectedReleaseDeployment(deployment,initial.candidate.sha256);
  const inputs = snapshotInputs(before,initial,deployment);
  const capture = (phase, validate) => captureDeploymentCheckpoint({before,initial,physical,phase,call,takeSnapshot,validate});

  // A fresh invocation always starts with a complete read. The full
  // post-dispatch reconciliation also starts the next step in this call.
  let chain = await observeReleaseChain(initial,requests,call,finishRecovery,startFallback);
  for (;;) {
    const {observed,next,finishRecovery:verifiedRecovery,startRefusal} = chain;
    const existing = checkReleaseIntents(before,requests,observed,startRefusal,verifiedRecovery);
    const priorSHA256=bindingDigest(observed);
    need(finishReview === undefined || !observed.finish
      || observed.finish.completion.reuseReviewSHA256 === finishReview, 'RELEASE_INSTALL_REUSE_REVIEW_DIFFERS');
    const storedRoot = observed.stage?.completion;
    need(!storedRoot || storedRoot.modId === root.modId && storedRoot.trackedReviewSHA256 === root.trackedReviewSHA256,
      'RELEASE_INSTALL_ROOT_CHANGED');
    if (stopAfterStage) need(next === 'stage' || next === 'start' && !startRefusal && !startFallback,
      'RELEASE_INSTALL_ALREADY_BEYOND_STAGE');
    const planRecord={before,requests,root};
    if (!existing || existing.schema) Object.assign(planRecord,{schema:'collection-release-install-plan/2',
      historicalSteps:existing?.historicalSteps ?? Object.keys(observed).length});
    saveReceipt(path.join(dir,'RELEASE-INSTALL-PLAN.json'), planRecord);
    if (!startFallback && startRefusal) return {...result('start_query_refused',observed,next),startRefusal};
    if (next === null) {
      const conflicts = unresolvedConflicts(observed);
      if (conflicts) return {...result('unresolved_conflicts',observed,next),conflicts};
      if (!expected || !after && deployment.snapshot) return result('conflicts_verified',observed,next);
      const validate = async ref => {
        const {snapshot} = await checkReviewedDeployment(ref,initial,expected,Date.parse(observed.conflicts.completion.at),storedRoot);
        need(snapshot.disk.manifestSHA256 === observed.conflicts.completion.manifestSHA256, 'RELEASE_CAPTURE_CHAIN_DIFFERS');
        return {snapshot};
      };
      let final = after;
      if (final == null) final = (await capture('AFTER-CONFLICTS',validate)).ref;
      else await validate(final);
      return {...result('native_chain_ready',observed,next),
        chain:await finalizeReleaseCapture({before,after:final,requests,finishRecovery,startFallback,call})};
    }
    if (next === 'conflicts' && !expected) return result('deployment_receipt_ready',observed,next);

    const requestId = requestForStep(requests,next,finishRecovery,startFallback);
    const intent = {schema:'collection-release-install-intent/1',before,requestId,step:next,root};
    const intentName = `RELEASE-INTENT-${requestId}.json`;
    const intentFile = path.join(dir,intentName);
    // Finish can also be explicitly refused by a manual, pre-controller
    // request. Preserve a second witness for controller-owned Finish calls.
    const finishPin = next==='finish' ? path.join(dir,`RELEASE-PIN-${requestId}.json`) : null;
    if (finishPin && localRecord(finishPin)!==undefined) return result('reconciliation_required',observed,next);
    try {
      receiptIO.readJSON(intentFile);
      return result('reconciliation_required',observed,next);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await checkReleaseHost(initial,call);

    if (stopAfterStage && next === 'start') return result('staged',observed,next);
    let pins = root, revalidateDeployment;
    if (storedRoot) pins = {modId:root.modId,trackedReviewSHA256:root.trackedReviewSHA256,downloadId:storedRoot.downloadId};
    let restartRequired = false;
    if (next === 'start' && !restartConfirmed) {
      restartRequired = Boolean(startFallback);
      if (!restartRequired) {
        const request = {...scope,...pins,stageRequestId:requests.stage};
        let readiness;
        try { readiness = await call('read_private_collection_start',request); }
        catch (error) {
          if (error?.message !== 'REMOTE_TOOL_FAILED') throw error;
          return result('start_source_unavailable',observed,next);
        }
        need(readiness?.nativeEffects === false && Object.keys(request).every(key => readiness[key] === request[key]),
          'RELEASE_INSTALL_START_READINESS_DIFFERS');
        if (readiness.status === 'pending') return result('waiting_for_start_query',observed,next);
        if (readiness.status === 'dialog_pending') return result('dialog_pending',observed,next);
        if (['source_unavailable','unavailable'].includes(readiness.status)) return result('start_source_unavailable',observed,next);
        need(['ready','restart_required'].includes(readiness.status), 'RELEASE_INSTALL_START_READINESS_INVALID');
        restartRequired = readiness.status !== 'ready';
        if (!restartRequired) {
          pins.stageRequestId = request.stageRequestId;
          intent.stageRequestId = request.stageRequestId;
        }
      }
    }
    if (next === 'start') {
      const request = {...scope,modId:pins.modId,downloadId:pins.downloadId,trackedReviewSHA256:pins.trackedReviewSHA256};
      let patchReadiness;
      try { patchReadiness = await call('read_private_collection_patch_readiness',request); }
      catch (error) {
        if (error?.message !== 'REMOTE_TOOL_FAILED') throw error;
        return result('start_patch_check_unavailable',observed,next);
      }
      need(patchReadiness?.nativeEffects === false
        && Object.keys(request).every(key => patchReadiness[key] === request[key])
        && ['ready','held'].includes(patchReadiness.status) && Number.isSafeInteger(patchReadiness.blockingTargets)
        && patchReadiness.blockingTargets >= 0 && (patchReadiness.status === 'ready') === (patchReadiness.blockingTargets === 0)
        && Array.isArray(patchReadiness.rows) && patchReadiness.rows.length <= 100
        && (patchReadiness.status !== 'ready' || patchReadiness.rows.every(row => ['verified','no_reuse'].includes(row?.status))),
      'RELEASE_INSTALL_PATCH_READINESS_DIFFERS');
      if (patchReadiness.status === 'held') return {...result('patch_targets_held',observed,next),patchReadiness};
    }
    if (restartRequired) return result('restart_required',observed,next);
    if (next === 'start' && startRefusal) saveReceipt(path.join(dir,'RELEASE-START-FALLBACK.json'), startRefusal);
    if (next === 'stage') pins = {...root,releaseBaseline:{candidateSHA256:initial.candidate.sha256,
      manifestSHA256:initial.disk.manifestSHA256,stateSHA256:initial.stateSHA256}};
    const activity = next === 'finish' || next === 'deploy'
      ? await call('wait_for_collection_activity',{...scope,timeoutMs:1}) : null;
    const queue = activity?.nativeDialog;
    const count = queue?.available === true && Number.isSafeInteger(queue.count) && queue.count >= 0 ? queue.count : null;
    if (count !== null && count > 0) return result('dialog_pending',observed,next);
    if (next === 'deploy' && count === null) return result('deployment_readiness_unavailable',observed,next);
    if (next === 'finish') {
      const {collectionSession, renderer} = activity ?? {};
      const {requiredCount} = observed.start.completion;
      pins = {...pins,startRequestId:observed.start.attempt.requestId,sessionId:observed.start.completion.sessionId};
      // Start already observed its session. An idle renderer cannot advance it.
      if (collectionSession?.available !== true || collectionSession.present !== true || count === null
        || collectionSession.counters?.totalRequired !== requiredCount)
        return result('finish_observation_unavailable',observed,next);
      if (!collectionFinishBlocker(collectionSession)) {
        if (!membersReadyForFinish(collectionSession)) return result('waiting_for_members',observed,next);
        if (renderer?.prompts?.done !== true) return result('waiting_for_done_control',observed,next);
      }
      let diagnosis;
      try { diagnosis = await call('diagnose_collection_install', {...scope,collectionModId:root.modId,limit:20}); }
      catch { return result('finish_observation_unavailable',observed,next); }
      const review = diagnosis?.privateReview;
      const currentCount = diagnosis?.dialogQueue?.count;
      if (diagnosis?.status !== 'observed' || diagnosis.nativeEffects !== false
        || diagnosis.gameId !== scope.gameId || diagnosis.profileId !== scope.profileId
        || diagnosis.collectionModId !== root.modId || diagnosis.sessionId !== pins.sessionId
        || diagnosis.collectionSession?.available !== true || diagnosis.collectionSession.present !== true
        || diagnosis.collectionSession.counters?.totalRequired !== requiredCount
        || review?.startRequestId !== pins.startRequestId || !Number.isSafeInteger(currentCount) || currentCount < 0)
        return result('finish_observation_unavailable',observed,next);
      if (currentCount > 0) return result('dialog_pending',observed,next);
      const blocker = collectionFinishBlocker(diagnosis.collectionSession);
      if (blocker) return {...result(blocker,observed,next),diagnosis};
      if (!membersReadyForFinish(diagnosis.collectionSession)) return result('waiting_for_members',observed,next);
      // Pending members are also issues. Once installed, a missing or disabled
      // required owner would consume the Finish request without a transition.
      const {requiredIssueCount,issueCount,issuesTruncated,issues} = diagnosis;
      if (Number.isSafeInteger(requiredIssueCount) && requiredIssueCount > 0
        || Array.isArray(issues) && issues.some(row => row?.type === 'requires'))
        return {...result('collection_members_need_review',observed,next),diagnosis};
      // This release route accepts required-only collections. An empty page
      // is evidence of no issues only if the complete counters agree with it.
      if (requiredIssueCount !== 0 || issueCount !== 0 || issuesTruncated !== false
        || !Array.isArray(issues) || issues.length || diagnosis.next?.reason === 'required_members_need_review')
        return result('finish_observation_unavailable',observed,next);
      if (!Number.isSafeInteger(review.archiveMismatchCount) || review.archiveMismatchCount < 0
        || typeof review.postprocessRequired !== 'boolean') return result('finish_observation_unavailable',observed,next);
      if (review.archiveMismatchCount > 0 && finishReview === undefined)
        return {...result('reuse_review_required',observed,next),privateReview:review};
      if (review.doneControlReady !== true) return result('waiting_for_done_control',observed,next);
      if ((review.postprocessRequired || finishReview !== undefined) && review.postprocessVerified !== true)
        return result('waiting_for_postprocess',observed,next);
      if (finishReview !== undefined) {
        pins.reuseReviewSHA256 = finishReview;
        intent.reuseReviewSHA256 = finishReview;
      }
      if (verifiedRecovery) saveReceipt(path.join(dir,'RELEASE-FINISH-RECOVERY.json'), verifiedRecovery);
    }
    if (next === 'deploy') pins = {};
    const required = inputs.slice();
    if (next === 'conflicts') {
      const validate = ref => checkReviewedDeployment(ref,initial,expected,Date.parse(observed.deploy.completion.at),storedRoot);
      const {ref,verified:{snapshot,physical:deployed}} = deployment.snapshot == null
        ? await capture('DEPLOYED',validate) : {ref:deployment.snapshot,verified:await validate(deployment.snapshot)};
      pins = {...pins,manifestSHA256:snapshot.disk.manifestSHA256};
      try { revalidateDeployment = proveCurrentDeployment(context, deployed.records); }
      catch { throw Error('RELEASE_INSTALL_DEPLOYMENT_FILE_CHANGED'); }
      required.push(...snapshotInputs(ref,snapshot),
        [{path:path.join(context.gamePath,'vortex.deployment.json'),sha256:pins.manifestSHA256},LIMITS.manifestBytes]);
      intent.manifestSHA256 = pins.manifestSHA256;
    }
    // Existing intents are reconciled above. Only a new dispatch needs to
    // revalidate local evidence after the last host query.
    await recheckInputs(required);
    try { revalidateDeployment?.(); }
    catch { throw Error('RELEASE_INSTALL_DEPLOYMENT_FILE_CHANGED'); }
    const parameters={...context,requestId,...pins};
    const parametersSHA256=bindingDigest(parameters);
    if(next!=='stage') Object.assign(intent,{schema:'collection-release-install-intent/2',parametersSHA256,priorSHA256});
    const bytes = Buffer.from(JSON.stringify(intent));
    const check = () => receiptIO.sameAncestry(dir,parents);
    try { receiptIO.publish(dir,intentName,bytes,parents,check); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return result('reconciliation_required',observed,next);
    }
    if (finishPin) saveReceipt(finishPin,{requestId,intentSHA256:bindingDigest(intent)});
    try { revalidateDeployment?.(); await call(releaseOperations[next],parameters); }
    catch { /* The original request receipt, rather than its response, determines progress. */ }
    let confirmed;
    try { confirmed = await observeReleaseChain(initial,requests,call,finishRecovery,startFallback); }
    catch { return result('reconciliation_required',observed,next); }
    if (!startFallback && confirmed.startRefusal) {
      checkReleaseIntents(before,requests,confirmed.observed,confirmed.startRefusal,confirmed.finishRecovery);
      return {...result('start_query_refused',confirmed.observed,confirmed.next),startRefusal:confirmed.startRefusal};
    }
    const {[next]:applied,...prior}=confirmed.observed;
    if (!applied || bindingDigest(prior)!==priorSHA256 || bindingDigest(applied.attempt.parameters)!==parametersSHA256)
      return result('reconciliation_required',observed,next);
    chain = confirmed;
  }
}

export async function finalizeReleaseCapture({before, after, requests, finishRecovery, startFallback, call = createToolCaller()}) {
  ({before, after, requests, finishRecovery, startFallback} =
    structuredClone({before, after, requests, finishRecovery, startFallback}));
  const {snapshot:initial} = await validatedSnapshot(before), {snapshot:final} = await validatedSnapshot(after);
  const context = initial.context;
  need(same(context, final.context) && same(initial.candidate, final.candidate)
    && Date.parse(initial.atUTC) < Date.parse(final.atUTC), 'RELEASE_CAPTURE_PAIR_DIFFERS');
  const {observed,next,time,finishRecovery:verifiedRecovery,startRefusal} =
    await observeReleaseChain(initial,requests,call,finishRecovery,startFallback,{finalizing:true});
  await recheckInputs([...snapshotInputs(before,initial),...snapshotInputs(after,final)]);
  checkReleaseIntents(before,requests,observed,startRefusal,verifiedRecovery);
  need(next === null, 'RELEASE_CAPTURE_OPERATION_UNVERIFIED');
  need(observed.conflicts.completion.manifestSHA256 === final.disk.manifestSHA256
    && time <= Date.parse(final.atUTC), 'RELEASE_CAPTURE_CHAIN_DIFFERS');
  need(!unresolvedConflicts(observed), 'RELEASE_CAPTURE_UNRESOLVED_CONFLICTS');
  checkInstalledRoot(final,observed.stage.completion,initial);
  const unrelated = state => state.raw.profiles.filter(profile => profile.id !== context.profileId);
  need(same(unrelated(initial.state), unrelated(final.state)) && same(initial.state.otherGames,final.state.otherGames)
    && same(initial.state.automation,final.state.automation), 'RELEASE_CAPTURE_COLLATERAL_CHANGE');
  const record = {schema:'collection-release-native-chain/1', before, after, candidate:initial.candidate, context,
    operations:Object.fromEntries(Object.entries(observed).map(([key,row]) => [key,
      {requestId:row.attempt.requestId, at:row.completion.at, attemptSHA256:sha(JSON.stringify(row.attempt)),
        completionSHA256:sha(JSON.stringify(row.completion))}])),
    ...(verifiedRecovery && {finishRecovery:verifiedRecovery}), ...(startRefusal && {startFallback:startRefusal}), nativeEffects:false};
  const file = path.join(path.dirname(after.path),'RELEASE-NATIVE-CHAIN.json');
  return saveReceipt(file, record);
}

async function main(args) {
  const scratch = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../local-state');
  if ((args.length === 3 && ['--inspect','--finalize','--run-install'].includes(args[0]))
    || (args.length === 4 && args[0] === '--run-install' && args[3] === '--after-restart')) {
    const plan = await readPinned({path:args[1],sha256:args[2]},1024 * 1024);
    const root = await fs.realpath(scratch);
    for (const ref of [plan.before, ...(plan.after ? [plan.after] : [])]) {
      const capturePath = await fs.realpath(ref.path);
      const relative = path.relative(root,capturePath);
      need(relative && !relative.startsWith('..') && !path.isAbsolute(relative)
        && path.basename(capturePath) === 'RELEASE-STATE-AND-DISK.json', 'RELEASE_CAPTURE_OUTPUT_REFUSED');
    }
    if (args[0] === '--inspect') return inspectReleaseCapture(plan);
    if (args[0] === '--run-install') return runReleaseInstallation({...plan,restartConfirmed:args.length === 4});
    return finalizeReleaseCapture(plan);
  }
  const recover = args[0] === '--recover';
  if (recover) args = args.slice(1);
  const flags = ['--input','--input-sha256','--output','--candidate','--candidate-sha256'];
  need(args.length === 2 * flags.length && flags.every((flag,index) => args[index * 2] === flag),
    'RELEASE_CAPTURE_INVALID_ARGUMENTS');
  const [input, inputSHA256, output, candidatePath, candidateSHA256] = args.filter((_arg, index) => index % 2 === 1);
  const options = {input,inputSHA256,output,candidate:{path:candidatePath,sha256:candidateSHA256}};
  if (!recover) return collectReleaseState(options);
  const relative = path.relative(await fs.realpath(scratch), await fs.realpath(output));
  need(path.isAbsolute(output) && relative && !relative.startsWith('..') && !path.isAbsolute(relative),
    'RELEASE_CAPTURE_OUTPUT_REFUSED');
  return recoverReleaseCapture(options);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(JSON.stringify({error:/^[A-Z_]{1,100}$/.test(error?.message ?? '') ? error.message : 'RELEASE_CAPTURE_REFUSED'}));
    process.exitCode = 1;
  });
}
