#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {pathToFileURL} from 'node:url';
import {readStableInputFile} from './bridge.mjs';
import {createImmutableRecordIO} from './immutable-records.mjs';
import {createToolCaller, validateContext} from './session.mjs';
import {CONTEXT_KEYS} from './plan-contract.mjs';
import {inspectReleaseCapture, readExpectedReleaseDeployment, readPinnedReleaseFile, reviewApprovedDownloadBaseline,
  runReleaseInstallation} from './collect-release-state.mjs';
import paths from './paths.cjs';
import tracked from './collection-wizard-tracked.cjs';
import receipts from './receipts.cjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
const id = value => typeof value === 'string' && /^[^\x00-\x1f\x7f]{1,512}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, names) => object(value) && Object.keys(value).every(key => names.includes(key));
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const bytes = value => Buffer.from(JSON.stringify(canonical(value)));
const idsFor = workflowId => Object.fromEntries(['stage','start','finish','deploy','conflicts']
  .map(step => [step, `cw_${workflowId}_${step}`]));
const dialogOperation = 'respond_private_collection_dialog';
const choices = ['memberKey','downloadId','nexusModId','nexusFileId','oldModId'];
const downloadStates = new Set(['finished','started','paused','failed','init','finalizing']);
const waitingStates = new Set(['waiting_for_members','waiting_for_start_query','waiting_for_done_control','waiting_for_postprocess']);
const io = createImmutableRecordIO({maxBytes: 8 * 1024 * 1024, prefix:'COLLECTION_WORKFLOW_RECORD_',
  maxTokens:1_000_000,maxDepth:64});
const defaultWorkspace = () => paths.absolute(process.env.NEXUS_RUNTIME_WORKSPACE ?? paths.workspace,'NEXUS_RUNTIME_WORKSPACE');
const inside = (parent, file) => {
  const relative = path.relative(parent,file);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
function need(ok, code) { if (!ok) throw Error(code); }

function location(workspace) {
  const scratch = path.join(workspace,'local-state');
  const pins = io.ancestry(scratch);
  need(pins && path.relative(scratch,fs.realpathSync(scratch)) === '', 'COLLECTION_WORKFLOW_SCRATCH_INVALID');
  return {scratch, directory:path.join(scratch,'collection-workflows'),
    roots:[scratch,path.join(paths.sourceWorkspace,'local-state')]};
}

function scopedPath(file, roots) {
  need(typeof file === 'string' && path.isAbsolute(file), 'COLLECTION_WORKFLOW_PATH_REQUIRED');
  const resolved = path.resolve(file), parent = path.dirname(resolved);
  need(roots.some(root => inside(root,resolved)) && io.ancestry(parent)
    && path.relative(resolved,fs.realpathSync(resolved)) === '', 'COLLECTION_WORKFLOW_PATH_REFUSED');
  return resolved;
}

function pinnedRef(ref, roots) {
  need(only(ref,['path','sha256']) && digest(ref.sha256), 'COLLECTION_WORKFLOW_REF_INVALID');
  return {path:scopedPath(ref.path,roots),sha256:ref.sha256};
}

function validatePlan(plan, roots) {
  need(only(plan,['schema','before','root','deployment','dialogApprovals','downloadApprovals'])
    && plan.schema === 'collection-workflow/1' && only(plan.root,['modId','trackedReviewSHA256'])
    && typeof plan.root.modId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(plan.root.modId)
    && digest(plan.root.trackedReviewSHA256) && only(plan.deployment,['expected']),
  'COLLECTION_WORKFLOW_PLAN_INVALID');
  const input = plan.dialogApprovals ?? [];
  need(Array.isArray(input) && input.length <= 512 && input.every(row => only(row,choices)
    && id(row.memberKey) && id(row.downloadId) && id(row.oldModId)
    && positive(row.nexusModId) && positive(row.nexusFileId))
    && new Set(input.map(row => row.memberKey)).size === input.length
    && new Set(input.map(row => row.downloadId)).size === input.length, 'COLLECTION_WORKFLOW_APPROVALS_INVALID');
  const downloadApprovals = plan.downloadApprovals ?? [];
  need(Array.isArray(downloadApprovals) && downloadApprovals.length <= 512 && downloadApprovals.every(id)
    && new Set(downloadApprovals).size === downloadApprovals.length,'COLLECTION_WORKFLOW_DOWNLOAD_APPROVALS_INVALID');
  const before = pinnedRef(plan.before,roots), expected = pinnedRef(plan.deployment.expected,roots);
  need(path.basename(before.path) === 'RELEASE-STATE-AND-DISK.json', 'COLLECTION_WORKFLOW_BASELINE_REQUIRED');
  return {schema:plan.schema,before,root:{...plan.root},
    deployment:{expected},
    ...(downloadApprovals.length && {downloadApprovals:[...downloadApprovals].sort()}),
    dialogApprovals:[...input].sort((a,b) => a.memberKey < b.memberKey ? -1 : a.memberKey > b.memberKey ? 1 : 0)};
}

function save(dir, name, data, pins) {
  const file = path.join(dir,name);
  io.sameAncestry(dir,pins);
  try { return io.readJSON(file,undefined,data); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { io.publish(dir,name,data,pins,() => io.sameAncestry(dir,pins)); }
    catch (publishError) { if (publishError.code !== 'EEXIST') throw publishError; }
    const result = io.readJSON(file,undefined,data);
    io.sameAncestry(dir,pins);
    return result;
  }
}

export async function registerCollectionWorkflow({file, sha256, workspace = defaultWorkspace()}) {
  const {directory, roots} = location(workspace);
  const source = scopedPath(file,roots);
  const input = await readStableInputFile(source);
  need(digest(sha256) && sha(input) === sha256, 'COLLECTION_WORKFLOW_PLAN_SHA_DIFFERS');
  const plan = validatePlan(io.readJSON(source,undefined,input),roots);
  const data = bytes(plan), workflowId = sha(data);
  const pins = io.ancestry(directory,true);
  save(directory,workflowId + '.json',data,pins);
  return {workflowId,status:'registered',nativeEffects:false};
}

function openWorkflow(workflowId, workspace) {
  need(digest(workflowId),'COLLECTION_WORKFLOW_ID_INVALID');
  const {directory,roots} = location(workspace), pins = io.ancestry(directory);
  need(pins,'COLLECTION_WORKFLOW_REGISTRY_MISSING');
  const file = path.join(directory,workflowId + '.json');
  const record = io.readJSON(file);
  const plan = validatePlan(record,roots);
  const verify = () => { io.sameAncestry(directory,pins); io.readJSON(file,undefined,bytes(plan)); };
  need(sha(bytes(plan)) === workflowId,'COLLECTION_WORKFLOW_ID_DIFFERS');
  verify();
  return {plan,verify,directory,pins,requests:idsFor(workflowId)};
}

function validateContinuation(value) {
  need(only(value,['schema','workflowId','startFallback','finishRecovery','reuseReviewSHA256'])
    && value.schema === 'collection-workflow-continuation/1' && digest(value.workflowId)
    && (value.reuseReviewSHA256 === undefined || digest(value.reuseReviewSHA256))
    && (value.startFallback === undefined || only(value.startFallback,['requestId']) && requestId(value.startFallback.requestId))
    && (value.finishRecovery === undefined || only(value.finishRecovery,['requestId','reuseReviewSHA256'])
      && requestId(value.finishRecovery.requestId) && digest(value.finishRecovery.reuseReviewSHA256))
    && !(value.reuseReviewSHA256 && value.finishRecovery)
    && Boolean(value.reuseReviewSHA256 || value.startFallback || value.finishRecovery), 'COLLECTION_WORKFLOW_CONTINUATION_INVALID');
  const {schema,workflowId,...pins} = value;
  return pins;
}

export async function registerWorkflowContinuation({file, sha256, workspace = defaultWorkspace()}) {
  const {roots} = location(workspace), source = scopedPath(file,roots);
  const input = await readStableInputFile(source);
  need(digest(sha256) && sha(input) === sha256, 'COLLECTION_WORKFLOW_CONTINUATION_SHA_DIFFERS');
  const record = io.readJSON(source,undefined,input);
  validateContinuation(record);
  const workflow = openWorkflow(record.workflowId,workspace);
  const data = bytes(record), continuationId = sha(data);
  save(workflow.directory,`${continuationId}.continuation.json`,data,workflow.pins);
  return {workflowId:record.workflowId,continuationId,status:'registered',nativeEffects:false};
}

function openContinuation(workflow, workflowId, continuationId) {
  if (continuationId === undefined) return {};
  need(digest(continuationId),'COLLECTION_WORKFLOW_CONTINUATION_INVALID');
  const file = path.join(workflow.directory,`${continuationId}.continuation.json`);
  const record = io.readJSON(file);
  need(record?.workflowId === workflowId && sha(bytes(record)) === continuationId,
    'COLLECTION_WORKFLOW_CONTINUATION_DIFFERS');
  io.readJSON(file,undefined,bytes(record));
  return validateContinuation(record);
}

function scopeFrom(state) {
  const context = Object.fromEntries(CONTEXT_KEYS.map(key => [key,state?.[key]]));
  validateContext(context);
  return context;
}

export async function preflightCollectionWorkflow({workflowId, workspace = defaultWorkspace(), call = createToolCaller()}) {
  const workflow = openWorkflow(workflowId,workspace), {plan,verify} = workflow;
  const context = await readContext(workflow,call);
  const review = workflowReview(workspace,plan);
  const inventory = await call('list_downloads',{gameId:context.gameId,limit:500});
  need(Array.isArray(inventory) && inventory.length <= 500 && new Set(inventory.map(row => row?.id)).size === inventory.length,
    'COLLECTION_WORKFLOW_DOWNLOADS_INVALID');
  const index = new Map();
  for (const row of inventory) {
    if (row?.identityVerified !== true || row.identityAmbiguous !== false || row.gameId !== context.gameId
      || !positive(row.nexusModId) || !positive(row.nexusFileId) || !id(row.id)
      || !downloadStates.has(row.state)) continue;
    const pair = `${row.nexusModId}:${row.nexusFileId}`;
    if (!index.has(pair)) index.set(pair,[]);
    index.get(pair).push({downloadId:row.id,state:row.state});
  }
  const files = review.required.map(row => {
    need(id(row.tag) && positive(row.modId) && positive(row.fileId),'COLLECTION_WORKFLOW_REVIEW_MEMBER_INVALID');
    const candidates = index.get(`${row.modId}:${row.fileId}`) ?? [];
    return {tag:row.tag,nexusModId:row.modId,nexusFileId:row.fileId,downloadApproved:plan.downloadApprovals?.includes(row.tag) === true,
      observation:candidates.length > 1 ? 'ambiguous' : candidates.length === 0 ? 'not_observed' : candidates[0].state,
      candidates};
  });
  const lifecycle = [];
  const oldIds = [...new Set(plan.dialogApprovals.map(row => row.oldModId))];
  async function observeOwners(modIds) {
    try {
      const observed = await call('read_mod_lifecycle',{gameId:context.gameId,modIds});
      need(observed?.gameId === context.gameId && observed.profileId === context.profileId
        && observed.effectsAllowed === false && Array.isArray(observed.mods)
        && observed.mods.length === modIds.length && new Set(observed.mods.map(row => row.id)).size === modIds.length
        && observed.mods.every(row => modIds.includes(row.id) && Array.isArray(row.incomingRequires)
          && Array.isArray(row.profiles)), 'COLLECTION_WORKFLOW_LIFECYCLE_INVALID');
      return observed.mods.map(row => ({modId:row.id,status:'observed',
        incomingRequires:row.incomingRequires,profiles:row.profiles}));
    } catch (error) {
      const code = /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '') ? error.message : 'LIFECYCLE_UNAVAILABLE';
      return modIds.map(modId => ({modId,status:'unavailable',code}));
    }
  }
  // Overlap transport only for independent observations, never a native mutation.
  // Wait for each pair (including failures) before the next pair and final health check.
  for (let offset = 0; offset < oldIds.length; offset += 40) {
    const reads = [observeOwners(oldIds.slice(offset, offset + 20))];
    if (offset + 20 < oldIds.length) reads.push(observeOwners(oldIds.slice(offset + 20, offset + 40)));
    for (const rows of await Promise.all(reads)) lifecycle.push(...rows);
  }
  let patchedOwners = [];
  if (review.patches.length) {
    const state = await call('read_collection_release_state',{gameId:context.gameId,profileId:context.profileId});
    need(state?.gameId === context.gameId && state.profileId === context.profileId && state.nativeEffects === false
      && Array.isArray(state.raw?.mods),'COLLECTION_WORKFLOW_PATCH_OWNERS_UNAVAILABLE');
    const installed = new Map(), patched = new Map();
    for (const row of state.raw.mods) {
      if (row.state !== 'installed' || row.type === 'collection' || !id(row.id)) continue;
      const pair = `${row.attributes?.modId}:${row.attributes?.fileId}`;
      if (!installed.has(pair)) installed.set(pair,[]);
      installed.get(pair).push(row.id);
    }
    for (const patch of review.patches) {
      const owners = installed.get(`${patch.modId}:${patch.fileId}`);
      if (!owners) continue;
      if (!patched.has(patch.tag)) patched.set(patch.tag,{tag:patch.tag,modIds:owners,postimageCount:0});
      patched.get(patch.tag).postimageCount++;
    }
    patchedOwners = [...patched.values()];
  }
  need(same(canonical(scopeFrom(await call('health'))),canonical(context)),'COLLECTION_WORKFLOW_CONTEXT_DIFFERS');
  verify();
  return {workflowId,status:'preflight',gameId:context.gameId,profileId:context.profileId,files,
    inventoryLimit:500,archiveIntegrityVerified:false,approvedDialogCount:plan.dialogApprovals.length,
    lifecycle,patchedOwners,patchPostimagesVerified:false,nativeEffects:false};
}

function workflowReview(workspace,plan) {
  return tracked.readTrackedReview(path.join(workspace,'local-state','vortex-agent-build','collection-review'),
    plan.root.trackedReviewSHA256);
}

const dialogIdFor = (workflowId, index) => `cw_${workflowId}_d${index}`;
const journalName = (slot, kind) => `dialog-${slot}.${kind}.json`;
const pick = (value, names) => Object.fromEntries(names.map(key => [key,value?.[key]]));
function compare(left,right) { return same(canonical(left),canonical(right)); }

function dialogTerminal(receipt,args) {
  return operationTerminal(receipt,dialogOperation,args);
}

function operationTerminal(receipt,operation,args) {
  const {attempt,completion} = receipt ?? {};
  return receipt?.protocol === 'vortex-agent/1' && receipt.terminalOperationVerified === true
    && receipt.adapterTerminalReceiptObserved === true && receipt.incompleteCompletionObserved === false
    && receipt.interlock === null && receipt.failure === null && Array.isArray(receipt.receiptIssues)
    && receipt.receiptIssues.length === 0 && attempt?.operation === operation
    && compare(attempt.parameters,args) && receipts.validCompletion(completion,attempt);
}
const terminalPins = receipt => pick(receipt,['attempt','completion']);
function currentDownloadTerminal(receipt,args) {
  return operationTerminal(receipt,'download_nexus',args) && Array.isArray(receipt.download) && receipt.download.length === 1
    && receipt.download[0]?.id === receipt.completion.downloadId && receipt.download[0].state === 'finished'
    && receipt.download[0].terminalObserved === true;
}
function noEffectCode(receipt,operation,args) {
  const {attempt,failure} = receipt ?? {};
  return receipt?.protocol === 'vortex-agent/1' && receipt.completion === null && receipt.interlock === null
    && receipt.terminalOperationVerified === false && receipt.adapterTerminalReceiptObserved === true
    && receipt.incompleteCompletionObserved === false && Array.isArray(receipt.receiptIssues) && receipt.receiptIssues.length === 0
    && receipts.validAttempt(attempt) && attempt.operation === operation && compare(attempt.parameters,args)
    && receipts.validFailure(failure,attempt) && failure.effectsMayHaveOccurred === false ? failure.errorCode : undefined;
}

const heldFields = (kind, requestId, code) => ({requestId,
  status:code ? `${kind}_refused_before_effect` : `${kind}_reconciliation_required`,...(code && {code})});

async function prepareDownloads({workflowId,workflow,workspace,directory,pins,context,call,write}) {
  if (!workflow.plan.downloadApprovals?.length) return {};
  const required = workflowReview(workspace,workflow.plan).required;
  const members = new Map(required.map(row => [row.tag,row]));
  need(members.size === required.length,'COLLECTION_WORKFLOW_REVIEW_MEMBER_INVALID');
  const requests = workflow.plan.downloadApprovals.map((tag,index) => {
    const row = members.get(tag);
    need(positive(row?.modId) && positive(row.fileId) && positive(row.archiveBytes) && digest(row.originalSHA256),
      'COLLECTION_WORKFLOW_DOWNLOAD_MEMBER_UNVERIFIED');
    return {...context,requestId:`cw_${workflowId}_a${index}`,nexusModId:row.modId,nexusFileId:row.fileId,
      size:row.archiveBytes,sha256:row.originalSHA256};
  });
  need(new Set(requests.map(row => `${row.nexusModId}:${row.nexusFileId}`)).size === requests.length,
    'COLLECTION_WORKFLOW_DOWNLOAD_MEMBER_UNVERIFIED');
  const createdDownloadIds = [];
  for (const [index,args] of requests.entries()) {
    const intentName = `archive-${index}.intent.json`, terminalName = `archive-${index}.terminal.json`;
    const intent = optionalRecord(path.join(directory,intentName));
    const terminal = optionalRecord(path.join(directory,terminalName));
    if (terminal !== undefined) {
      need(compare(intent,args) && operationTerminal(terminal,'download_nexus',args),
        'COLLECTION_WORKFLOW_DOWNLOAD_TERMINAL_INVALID');
      let actual;
      try { actual = await call('reconcile_operation',{requestId:args.requestId}); }
      catch { return {held:args.requestId}; }
      if (!currentDownloadTerminal(actual,args) || !compare(terminalPins(actual),terminalPins(terminal)))
        return {held:args.requestId};
      if (actual.completion.reused === false) createdDownloadIds.push(actual.completion.downloadId);
      continue;
    }
    if (intent === undefined && !write) return {waiting:args.requestId};
    if (intent !== undefined) need(compare(intent,args),'COLLECTION_WORKFLOW_DOWNLOAD_INTENT_INVALID');
    let response;
    try { response = await call('reconcile_operation',{requestId:args.requestId}); }
    catch { return {held:args.requestId}; }
    if (intent === undefined) {
      if (!unused(response)) return {held:args.requestId};
      workflow.verify();
      try { io.publish(directory,intentName,bytes(args),pins,() => io.sameAncestry(directory,pins)); }
      catch (error) { if (error.code !== 'EEXIST') throw error; return {held:args.requestId}; }
      try { await call('download_nexus',args); }
      catch { /* The same durable request is reconciled below. */ }
      try { response = await call('reconcile_operation',{requestId:args.requestId}); }
      catch { return {held:args.requestId}; }
    }
    if (!currentDownloadTerminal(response,args)) return {held:args.requestId,code:noEffectCode(response,'download_nexus',args)};
    if (response.completion.reused === false) createdDownloadIds.push(response.completion.downloadId);
    if (write) save(directory,terminalName,bytes(response),pins);
  }
  return {createdDownloadIds};
}

function unused(receipt) {
  return receipt?.protocol === 'vortex-agent/1' && receipt.terminalOperationVerified === false
    && receipt.adapterTerminalReceiptObserved === false && receipt.incompleteCompletionObserved === false
    && receipt.attempt === null && receipt.completion === null && receipt.failure === null
    && receipt.interlock === null && Array.isArray(receipt.receiptIssues) && receipt.receiptIssues.length === 0;
}

function optionalRecord(file) {
  try { return io.readJSON(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return undefined; }
}

function validateDialogArgs(args, workflow, workflowId, context, continuation) {
  const index = workflow.plan.dialogApprovals.findIndex(row => compare(row,pick(args,choices)));
  return index >= 0 && only(args,[...CONTEXT_KEYS,...choices,'requestId','modId','archiveId','startRequestId',
    'trackedReviewSHA256','sessionId','dialogId','fingerprint','action'])
    && compare(pick(args,CONTEXT_KEYS),context) && args.requestId === dialogIdFor(workflowId,index)
    && args.modId === workflow.plan.root.modId && args.trackedReviewSHA256 === workflow.plan.root.trackedReviewSHA256
    && args.startRequestId === (continuation.startFallback?.requestId ?? workflow.requests.start)
    && id(args.archiveId) && id(args.sessionId) && id(args.dialogId)
    && digest(args.fingerprint) && args.action === 'update_current_profile' ? index : -1;
}

async function observeDialogJournal({workflowId, workflow, directory, pins, context, continuation, call, write, verified = new Map()}) {
  const used = new Set();
  for (let slot = 0; slot < workflow.plan.dialogApprovals.length; slot++) {
    io.sameAncestry(directory,pins);
    const intent = optionalRecord(path.join(directory,journalName(slot,'intent')));
    if (intent === undefined) return {slot,used};
    const index = validateDialogArgs(intent?.args,workflow,workflowId,context,continuation);
    need(intent?.schema === 'collection-workflow-dialog-intent/1' && intent.slot === slot && index >= 0
      && !used.has(index), 'COLLECTION_WORKFLOW_DIALOG_INTENT_INVALID');
    const existing = optionalRecord(path.join(directory,journalName(slot,'terminal')));
    if (existing) need(existing.schema === 'collection-workflow-dialog-terminal/1' && existing.slot === slot
      && dialogTerminal(existing.receipt,intent.args),'COLLECTION_WORKFLOW_DIALOG_TERMINAL_INVALID');
    let observed = verified.get(intent.args.requestId);
    if (!observed) {
      try { observed = await call('reconcile_operation',{requestId:intent.args.requestId}); }
      catch { return {held:intent.args.requestId,slot,used}; }
    }
    if (!dialogTerminal(observed,intent.args) || (existing && !compare(terminalPins(existing.receipt),terminalPins(observed))))
      return {held:intent.args.requestId,code:noEffectCode(observed,dialogOperation,intent.args),slot,used};
    verified.set(intent.args.requestId,observed);
    if (existing === undefined && write) save(directory,journalName(slot,'terminal'),
      bytes({schema:'collection-workflow-dialog-terminal/1',slot,receipt:observed}),pins);
    used.add(index);
  }
  return {slot:used.size,used};
}

async function readContext(workflow,call,checkDeployment = false) {
  const baseline = await readPinnedReleaseFile(workflow.plan.before,8 * 1024 * 1024);
  need(baseline?.schema === 'collection-release-state-and-disk/1','COLLECTION_WORKFLOW_BASELINE_REQUIRED');
  if (checkDeployment) await readExpectedReleaseDeployment(workflow.plan.deployment,baseline.candidate?.sha256);
  const context = scopeFrom(baseline.context);
  const current = await call('health');
  need(current?.protocol === 'vortex-agent/1' && compare(scopeFrom(current),context),'COLLECTION_WORKFLOW_CONTEXT_DIFFERS');
  return context;
}

export async function collectionWorkflowStatus({workflowId, continuationId, workspace = defaultWorkspace(),
    call = createToolCaller(), inspect = inspectReleaseCapture, reviewDownloads = reviewApprovedDownloadBaseline}) {
  const workflow = openWorkflow(workflowId,workspace), continuation = openContinuation(workflow,workflowId,continuationId);
  const journal = path.join(workflow.directory,workflowId);
  const pins = io.ancestry(journal);
  let before = workflow.plan.before;
  if (!pins && workflow.plan.downloadApprovals?.length) return {workflowId,status:'downloads_pending',nativeEffects:false};
  if (pins && workflow.plan.downloadApprovals?.length) {
    const baseline = await readPinnedReleaseFile(workflow.plan.before,8 * 1024 * 1024);
    const downloads = await prepareDownloads({workflowId,workflow,workspace,directory:journal,pins,
      context:scopeFrom(baseline.context),call,write:false});
    if (downloads.held) return {workflowId,...heldFields('download',downloads.held,downloads.code),nativeEffects:false};
    if (downloads.waiting) return {workflowId,status:'downloads_pending',requestId:downloads.waiting,nativeEffects:false};
    if (downloads.createdDownloadIds?.length) {
      before = await reviewDownloads({before,workflowId,createdDownloadIds:downloads.createdDownloadIds,call});
      if (before === null) return {workflowId,status:'download_baseline_pending',nativeEffects:false};
    }
  }
  if (pins && workflow.plan.dialogApprovals.length) {
    const baseline = await readPinnedReleaseFile(workflow.plan.before,8 * 1024 * 1024);
    const dialogs = await observeDialogJournal({workflowId,workflow,directory:journal,pins,
      context:scopeFrom(baseline.context),continuation,call,write:false});
    if (dialogs.held) return {workflowId,...heldFields('dialog',dialogs.held,dialogs.code),nativeEffects:false};
  }
  const result = await inspect({before,requests:workflow.requests,...continuation,call});
  const nextId = result.next?.requestId;
  const intentDir = path.dirname(before.path);
  if (result.status === 'awaiting_receipt' && nextId && requestId(nextId)
    && optionalRecord(path.join(intentDir,`RELEASE-INTENT-${nextId}.json`)))
    return {...result,workflowId,status:'reconciliation_required'};
  return {...result,workflowId};
}

export async function runCollectionWorkflow({workflowId, continuationId, restartConfirmed = false,waitMs = 30000,
    workspace = defaultWorkspace(), call = createToolCaller(), run = runReleaseInstallation, inspect = inspectReleaseCapture,
    reviewDownloads = reviewApprovedDownloadBaseline}) {
  const workflow = openWorkflow(workflowId,workspace), continuation = openContinuation(workflow,workflowId,continuationId);
  need(typeof restartConfirmed === 'boolean','COLLECTION_WORKFLOW_RESTART_INVALID');
  need(Number.isSafeInteger(waitMs) && waitMs >= 0 && waitMs <= 45000,'COLLECTION_WORKFLOW_WAIT_INVALID');
  const {plan,requests} = workflow;
  const context = await readContext(workflow,call,true);
  const directory = path.join(workflow.directory,workflowId), pins = io.ancestry(directory,true);
  const resultFor = (status,fields = {}) => ({workflowId,status,replayAllowed:false,...fields});
  const downloads = await prepareDownloads({workflowId,workflow,workspace,directory,pins,context,call,write:true});
  if (downloads.held) return {workflowId,replayAllowed:false,...heldFields('download',downloads.held,downloads.code)};
  const before = downloads.createdDownloadIds?.length
    ? await reviewDownloads({before:plan.before,workflowId,createdDownloadIds:downloads.createdDownloadIds,apply:true,call})
    : plan.before;
  const runArgs = {before,root:plan.root,deployment:plan.deployment,
    requests,...continuation,restartConfirmed,call};
  const deadline = performance.now() + waitMs;
  const verified = new Map();
  let cursor, waits = 0;
  for (;;) {
    workflow.verify();
    const journal = await observeDialogJournal({workflowId,workflow,directory,pins,context,continuation,call,write:true,verified});
    if (journal.held) return {workflowId,replayAllowed:false,...heldFields('dialog',journal.held,journal.code)};
    const release = await run(runArgs);
    const remaining = Math.floor(deadline - performance.now());
    if (waitingStates.has(release.status) && remaining > 0 && waits++ < 36) {
      const progress = await call('wait_for_collection_activity',{gameId:context.gameId,profileId:context.profileId,
        ...(cursor && {afterCursor:cursor}), timeoutMs:Math.min(remaining,2500)});
      need(progress?.nativeEffects === false && digest(progress.cursor)
        && ['snapshot','changed','timeout'].includes(progress.status),'COLLECTION_WORKFLOW_ACTIVITY_INVALID');
      cursor = progress.cursor;
      continue;
    }
    if (release.status !== 'dialog_pending' || release.next?.step !== 'finish' || plan.dialogApprovals.length === 0)
      return {...release,workflowId};
    const state = await inspect({before,requests,...continuation,call});
    const ready = await call('read_private_collection_dialog',{});
    const index = plan.dialogApprovals.findIndex(row => compare(row,pick(ready,choices)));
    if (ready?.status !== 'ready' || index < 0 || !state.sessionId || state.root?.modId !== plan.root.modId
      || state.root?.trackedReviewSHA256 !== plan.root.trackedReviewSHA256
      || ready.sessionId !== state.sessionId || ready.modId !== state.root.modId || ready.archiveId !== state.root.downloadId
      || ready.gameId !== context.gameId || ready.profileId !== context.profileId)
      return resultFor('dialog_needs_review',{release,observation:ready});
    const args = {...context,...pick(ready,[...choices,'modId','archiveId','startRequestId','trackedReviewSHA256',
      'sessionId','dialogId','fingerprint','action']),requestId:dialogIdFor(workflowId,index)};
    if (validateDialogArgs(args,workflow,workflowId,context,continuation) !== index || journal.used.has(index))
      return resultFor('dialog_needs_review',{release,observation:ready});
    if (!unused(await call('reconcile_operation',{requestId:args.requestId})))
      return resultFor('dialog_reconciliation_required',{requestId:args.requestId});
    workflow.verify();
    const intent = bytes({schema:'collection-workflow-dialog-intent/1',slot:journal.slot,args});
    try { io.publish(directory,journalName(journal.slot,'intent'),intent,pins,() => io.sameAncestry(directory,pins)); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = io.readJSON(path.join(directory,journalName(journal.slot,'intent')));
      need(validateDialogArgs(owner?.args,workflow,workflowId,context,continuation) >= 0,
        'COLLECTION_WORKFLOW_DIALOG_INTENT_INVALID');
      return resultFor('dialog_reconciliation_required',{requestId:owner.args.requestId});
    }
    try { await call(dialogOperation,args); }
    catch { /* Reconcile the original ID even if the response was lost. */ }
    let response;
    try { response = await call('reconcile_operation',{requestId:args.requestId}); }
    catch { return resultFor('dialog_reconciliation_required',{requestId:args.requestId}); }
    if (!dialogTerminal(response,args)) return {workflowId,replayAllowed:false,
      ...heldFields('dialog',args.requestId,noEffectCode(response,dialogOperation,args))};
    verified.set(args.requestId,response);
    save(directory,journalName(journal.slot,'terminal'),
      bytes({schema:'collection-workflow-dialog-terminal/1',slot:journal.slot,receipt:response}),pins);
  }
}

async function main(args) {
  const [mode,value,...extra] = args;
  if ((mode === '--register' || mode === '--register-continuation') && extra.length === 1) {
    const register = mode === '--register' ? registerCollectionWorkflow : registerWorkflowContinuation;
    return register({file:value,sha256:extra[0]});
  }
  if (mode === '--preflight' && extra.length === 0) return preflightCollectionWorkflow({workflowId:value});
  if (mode === '--status' || mode === '--run') {
    const options = {workflowId:value};
    if (extra[0] === '--continuation' && digest(extra[1])) options.continuationId = extra.splice(0,2)[1];
    if (mode === '--run' && extra[0] === '--after-restart') { options.restartConfirmed = true; extra.shift(); }
    if (mode === '--run' && extra[0] === '--wait-ms' && /^\d{1,5}$/.test(extra[1] ?? ''))
      options.waitMs = Number(extra.splice(0,2)[1]);
    need(extra.length === 0,'COLLECTION_WORKFLOW_USAGE');
    return (mode === '--run' ? runCollectionWorkflow : collectionWorkflowStatus)(options);
  }
  throw Error('COLLECTION_WORKFLOW_USAGE');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(JSON.stringify({error:/^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '')
      ? error.message : 'COLLECTION_WORKFLOW_REFUSED'}));
    process.exitCode = 1;
  });
