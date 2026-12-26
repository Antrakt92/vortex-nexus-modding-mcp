#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import downloadIdentity from './download-identity.cjs';
import {isDeepStrictEqual as same} from 'node:util';
import {pathToFileURL} from 'node:url';
import {readStableInputFile} from './bridge.mjs';
import {createImmutableRecordIO} from './immutable-records.mjs';
import {createToolCaller, readInventoryPages, validateContext} from './session.mjs';
import {CONTEXT_KEYS} from './plan-contract.mjs';
import {inspectReleaseCapture, readExpectedReleaseDeployment, readPinnedReleaseFile, reviewApprovedDownloadBaseline,
  runReleaseInstallation, validateDownloadBaseline} from './collect-release-state.mjs';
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

async function observeLifecycle(call,context,oldIds) {
  const lifecycle = [];
  let cancellation;
  async function observeOwners(modIds) {
    try {
      const observed = await call('read_mod_lifecycle',{gameId:context.gameId,modIds});
      need(observed?.gameId === context.gameId && observed.profileId === context.profileId
        && observed.effectsAllowed === false && Array.isArray(observed.mods)
        && observed.mods.length === modIds.length, 'COLLECTION_WORKFLOW_LIFECYCLE_INVALID');
      const byId = new Map(observed.mods.map(row => [row.id,row]));
      return modIds.map(modId => {
        const row = byId.get(modId);
        need(row && Array.isArray(row.incomingRequires) && Array.isArray(row.profiles),
          'COLLECTION_WORKFLOW_LIFECYCLE_INVALID');
        return {modId,status:'observed',incomingRequires:row.incomingRequires,profiles:row.profiles};
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
        cancellation ??= error;
        return [];
      }
      const code = /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '') ? error.message : 'LIFECYCLE_UNAVAILABLE';
      return modIds.map(modId => ({modId,status:'unavailable',code}));
    }
  }
  // Keep two independent read slots busy, but report rows in plan order.
  // Ordinary errors are diagnostic rows. On cancellation drain the other read.
  let cursor=0;
  async function reader() {
    while(!cancellation && cursor<oldIds.length) {
      const offset=cursor;
      cursor+=20;
      const rows=await observeOwners(oldIds.slice(offset,offset+20));
      for(const [i,row] of rows.entries()) lifecycle[offset+i]=row;
    }
  }
  await Promise.all([reader(),reader()]);
  if (cancellation) throw cancellation;
  return lifecycle;
}

export async function preflightCollectionWorkflow({workflowId, workspace = defaultWorkspace(), call = createToolCaller()}) {
  const workflow = openWorkflow(workflowId,workspace), {plan,verify} = workflow;
  const {context,pageVersion,maximum,privateRootCheckVersion} = await readContextWithCapabilities(workflow,call,true);
  const review = workflowReview(workspace,plan);
  const recheck = await validateDownloadBaseline(plan.before,review.candidateArchiveSHA256,privateRootCheckVersion,plan.deployment);
  need(downloadIdentity.validInventoryCapabilities({inventoryPageVersion:pageVersion,inventoryMaxPageSize:maximum}),
    'COLLECTION_WORKFLOW_INVENTORY_CAPABILITIES');
  const paged=pageVersion===1;
  const inventoryLimit = paged ? 10000 : 500;
  // A read of installed patch owners is independent of the download pages.
  // Drain both on rejection before returning control to the caller.
  const downloads = async () => paged ? readInventoryPages(call,context.gameId,'list_downloads',maximum)
    : call('list_downloads',{gameId:context.gameId,limit:500,states:[...downloadIdentity.INVENTORY_STATES]});
  const patchState = async () => review.patches.length
    ? call('read_collection_release_state',{gameId:context.gameId,profileId:context.profileId}) : null;
  const [inventoryRead,patchRead] = await Promise.allSettled([downloads(),patchState()]);
  if (inventoryRead.status==='rejected') throw inventoryRead.reason;
  const inventory=inventoryRead.value;
  need(paged || inventory?.length !== 500,'INVENTORY_LIMIT_REACHED');
  need(Array.isArray(inventory) && inventory.length <= inventoryLimit,'COLLECTION_WORKFLOW_DOWNLOADS_INVALID');
  const index = new Map(), seen = new Set();
  let unverifiedIdentityCount=0;
  for (const row of inventory) {
    need(downloadIdentity.validInventoryRow(row,context.gameId) && !seen.has(row.id),
      'COLLECTION_WORKFLOW_DOWNLOADS_INVALID');
    seen.add(row.id);
    if (row.identityVerified !== true) {unverifiedIdentityCount++; continue;}
    const pair = `${row.nexusModId}:${row.nexusFileId}`;
    if (!index.has(pair)) index.set(pair,[]);
    index.get(pair).push({downloadId:row.id,state:row.state});
  }
  const approved=new Set(plan.downloadApprovals);
  const files = review.required.map(row => {
    need(id(row.tag) && positive(row.modId) && positive(row.fileId),'COLLECTION_WORKFLOW_REVIEW_MEMBER_INVALID');
    const candidates = index.get(`${row.modId}:${row.fileId}`) ?? [];
    return {tag:row.tag,nexusModId:row.modId,nexusFileId:row.fileId,downloadApproved:approved.has(row.tag),
      observation:candidates.length > 1 ? 'ambiguous' : candidates.length === 0 ? 'not_observed' : candidates[0].state,
      candidates};
  });
  const oldIds = [...new Set(plan.dialogApprovals.map(row => row.oldModId))];
  if (patchRead.status==='rejected') throw patchRead.reason;
  let patchedOwners = [];
  if (review.patches.length) {
    const state = patchRead.value;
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
  const lifecycle = await observeLifecycle(call,context,oldIds);
  const latest = await call('health');
  need(latest?.protocol === 'vortex-agent/1' && latest.inventoryPageVersion===pageVersion
    && latest.inventoryMaxPageSize===maximum && latest.privateRootCheckVersion===privateRootCheckVersion
    && same(canonical(scopeFrom(latest)),canonical(context)),'COLLECTION_WORKFLOW_CONTEXT_DIFFERS');
  await recheck();
  workflowReview(workspace,plan);
  verify();
  return {workflowId,status:'preflight',gameId:context.gameId,profileId:context.profileId,files,
    inventoryLimit,observedDownloadCount:inventory.length,unverifiedIdentityCount,
    archiveIntegrityVerified:false,approvedDialogCount:plan.dialogApprovals.length,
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

function requireWorkflowContext(health,context) {
  need(health?.protocol === 'vortex-agent/1' && compare(scopeFrom(health),context),'COLLECTION_WORKFLOW_CONTEXT_DIFFERS');
}

async function recheckBeforeIntent(call,context,privateRootCheckVersion) {
  const health = await call('health');
  requireWorkflowContext(health,context);
  need(health.privateRootCheckVersion === privateRootCheckVersion,'RELEASE_CAPTURE_PRIVATE_ROOT_VERSION');
}

async function prepareDownloads({workflowId,workflow,workspace,directory,pins,context,call,write,privateRootCheckVersion}) {
  if (!workflow.plan.downloadApprovals?.length) return {};
  const {required,candidateArchiveSHA256} = workflowReview(workspace,workflow.plan);
  let recheckBaseline;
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
      recheckBaseline ??= await validateDownloadBaseline(workflow.plan.before,candidateArchiveSHA256,
        privateRootCheckVersion,workflow.plan.deployment);
      await recheckBeforeIntent(call,context,privateRootCheckVersion);
      await recheckBaseline();
      workflowReview(workspace,workflow.plan);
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
    if (intent === undefined) {
      // A partial journal restore can leave later responses without the preceding intent.
      const gap = fs.readdirSync(directory).some(name => {
        const match = /^dialog-(\d+)\.(intent|terminal)\.json$/i.exec(name);
        return match && Number(match[1]) >= slot;
      });
      io.sameAncestry(directory,pins);
      need(!gap,'COLLECTION_WORKFLOW_DIALOG_INTENT_INVALID');
      return {slot,used};
    }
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

async function readContextWithCapabilities(workflow,call,checkDeployment = false) {
  const baseline = await readPinnedReleaseFile(workflow.plan.before,8 * 1024 * 1024);
  need(baseline?.schema === 'collection-release-state-and-disk/1','COLLECTION_WORKFLOW_BASELINE_REQUIRED');
  if (checkDeployment) await readExpectedReleaseDeployment(workflow.plan.deployment,baseline.candidate?.sha256);
  const context = scopeFrom(baseline.context);
  const current = await call('health');
  requireWorkflowContext(current,context);
  return {context, pageVersion:current.inventoryPageVersion, maximum:current.inventoryMaxPageSize,
    privateRootCheckVersion:current.privateRootCheckVersion};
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
  const {context,privateRootCheckVersion} = await readContextWithCapabilities(workflow,call,true);
  const directory = path.join(workflow.directory,workflowId), pins = io.ancestry(directory,true);
  const resultFor = (status,fields = {}) => ({workflowId,status,replayAllowed:false,...fields});
  const downloads = await prepareDownloads({workflowId,workflow,workspace,directory,pins,context,call,write:true,
    privateRootCheckVersion});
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
        ...(cursor && {afterCursor:cursor}), timeoutMs:Math.min(remaining,release.status === 'waiting_for_start_query' ? 250 : 2500)});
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
    const recheck = await validateDownloadBaseline(before,workflowReview(workspace,plan).candidateArchiveSHA256,
      privateRootCheckVersion,plan.deployment);
    await recheckBeforeIntent(call,context,privateRootCheckVersion);
    await recheck();
    workflowReview(workspace,plan);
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

// Recipe-level change detection is advisory. It never grants download or install authority.
function memberIndex(review) {
  const members = new Map(), assets = new Set();
  for (const row of review.required) {
    need(id(row?.tag) && positive(row.modId) && positive(row.fileId) && positive(row.archiveBytes)
      && digest(row.originalSHA256) && !members.has(row.tag),'COLLECTION_WORKFLOW_REVIEW_MEMBER_INVALID');
    const {index, ...identity} = row;
    members.set(row.tag,{row:identity,index,position:members.size,patches:[]});
  }
  for (const patch of review.patches) {
    const member = members.get(patch?.tag);
    need(member && member.row.modId === patch.modId && member.row.fileId === patch.fileId
      && digest(patch.targetSHA256) && digest(patch.assetSHA256) && typeof patch.assetPath === 'string'
      && patch.assetPath.startsWith('patches/') && !assets.has(patch.assetPath)
      && review.stagedRootFiles[patch.assetPath] === patch.assetSHA256,'COLLECTION_WORKFLOW_PATCH_INVALID');
    assets.add(patch.assetPath);
    member.patches.push(patch);
  }
  need(assets.size + 1 === Object.keys(review.stagedRootFiles).length,'COLLECTION_WORKFLOW_PATCH_INVALID');
  return members;
}

export function collectionChanges({workflowId, previous, workspace = defaultWorkspace()}) {
  const workflow = openWorkflow(workflowId,workspace);
  const prior = workflowReview(workspace,{root:{trackedReviewSHA256:previous}});
  const current = workflowReview(workspace,workflow.plan);
  const old = memberIndex(prior), next = memberIndex(current);
  const changes = [], files = new Map();
  for (const tag of new Set([...old.keys(),...next.keys()])) {
    const a = old.get(tag), b = next.get(tag);
    if (same(a,b)) continue;
    const reason = !a ? 'added' : !b ? 'removed' : !same(a.row,b.row) ? 'member_changed' : !same(a.patches,b.patches) ? 'patch_changed' : 'position_changed';
    const pair = member => member ? {nexusModId:member.row.modId,nexusFileId:member.row.fileId} : null;
    changes.push({tag,reason,from:pair(a),to:pair(b)});
    if (b && reason !== 'position_changed') files.set(b.row.modId + ':' + b.row.fileId,pair(b));
  }
  const pairs = [...files.values()], metadataRequests = [];
  for (let i=0; i<pairs.length; i+=500)
    metadataRequests.push({gameId:'cyberpunk2077',files:pairs.slice(i,i+500)});
  workflow.verify();
  return {workflowId,status:'compared',previous,current:workflow.plan.root.trackedReviewSHA256,
    archiveChanged:prior.candidateArchiveSHA256 !== current.candidateArchiveSHA256
      || prior.candidateArchiveBytes !== current.candidateArchiveBytes,
    recipeChanged:prior.recipeSHA256 !== current.recipeSHA256,
    policyChanged:!same(pick(prior,['variantMigration','reusedOwners']),pick(current,['variantMigration','reusedOwners'])),
    changes,metadataRequests,
    nativeEffects:false, effectsAllowed:false, dependencyVerificationRequired:true};
}

async function inspectChanges({workflowId,previous,workspace,call}) {
  const compared = collectionChanges({workflowId,previous,workspace});
  const workflow = openWorkflow(workflowId,workspace);
  const projects = new Set();
  for (const change of compared.changes) {
    if (change.reason === 'position_changed') continue;
    if (change.from) projects.add(change.from.nexusModId);
    if (change.to) projects.add(change.to.nexusModId);
  }
  // Selection is restricted to explicitly named owners. A policy change can
  // affect any of them even if the corresponding Nexus IDs have not changed.
  const approvals = workflow.plan.dialogApprovals;
  const owners = [...new Set(approvals.filter(row => compared.policyChanged || projects.has(row.nexusModId))
    .map(row => row.oldModId))];
  const {context} = await readContextWithCapabilities(workflow,call);
  const lifecycle = await observeLifecycle(call,context,owners);
  const after = await call('health');
  need(after?.protocol === 'vortex-agent/1' && compare(scopeFrom(after),context),'COLLECTION_WORKFLOW_CONTEXT_DIFFERS');
  workflow.verify();
  workflowReview(workspace,{root:{trackedReviewSHA256:previous}});
  workflowReview(workspace,workflow.plan);
  const observed = new Set(lifecycle.filter(row => row.status === 'observed').map(row => row.modId));
  const covered=new Set(approvals.filter(row=>observed.has(row.oldModId)).map(row=>row.nexusModId));
  return {...compared,lifecycle,scope:'changed_approved_owners_only',approvedOwnerCount:new Set(approvals.map(row=>row.oldModId)).size,
    unobservedProjects:[...projects].filter(id => !covered.has(id)),
    unavailableOwners:lifecycle.filter(row => row.status !== 'observed').length};
}

function nextCheck(result) {
  const status = result.status;
  if (waitingStates.has(status)) return 'wait_for_collection_activity';
  if (status.endsWith('_reconciliation_required') || status === 'reconciliation_required') return 'reconcile_original_request';
  if (status.endsWith('_refused_before_effect')) return 'review_refusal';
  switch (status) {
    case 'compared': return result.unavailableOwners ? 'read_mod_lifecycle' : 'verify_candidate_dependencies';
    case 'inspect_workflow_status': return 'inspect_workflow_status';
    case 'native_chain_ready': return 'verify_release_evidence';
    case 'start_source_unavailable': return 'read_private_collection_start';
    case 'restart_required': return 'review_normal_restart';
    case 'start_query_refused': return 'review_start_refusal';
    case 'patch_targets_held': case 'start_patch_check_unavailable': return 'read_private_collection_patch_readiness';
    case 'dialog_pending': return result.next?.step === 'finish' ? 'read_private_collection_dialog' : 'list_dialogs';
    case 'dialog_needs_review': return 'read_private_collection_dialog';
    case 'collection_members_need_review': case 'collection_session_stalled':
    case 'finish_observation_unavailable': return 'diagnose_collection_install';
    case 'reuse_review_required': return 'verify_original_archives_and_reused_owners';
    case 'unresolved_conflicts': return 'inspect_conflicts';
    case 'awaiting_receipt': return 'inspect_next_step';
    case 'receipts_complete': return 'verify_disk_checkpoint';
    default: return 'review_status';
  }
}

// No request arguments, paths or tool responses are copied into metrics.
export async function workflowCommand(args,{workspace = defaultWorkspace(),call = createToolCaller(),
    run,inspect,now = () => performance.now()} = {}) {
  const [mode,value,...extra] = args;
  const timed = extra.at(-1) === '--report';
  if (timed) extra.pop();
  const started = now(), operations = new Map();
  const measured = async (name,...rest) => {
    const row = operations.get(name) ?? {calls:0,errors:0,elapsedMs:0};
    operations.set(name,row);
    const start = now();
    row.calls++;
    try { return await call(name,...rest); }
    catch (error) { row.errors++; throw error; }
    finally { row.elapsedMs += now() - start; }
  };
  const report = result => {
    if (!timed && mode !== '--execute-plan') return result;
    const totals = Object.fromEntries([...operations].map(([name,row]) =>
      [name,{...row,elapsedMs:Math.round(row.elapsedMs)}]));
    return {...result,report:{nextCheck:nextCheck(result),requestId:result.requestId ?? result.next?.requestId ?? null,
      elapsedMs:Math.round(now()-started),operations:totals}};
  };
  if ((mode === '--register' || mode === '--register-continuation') && extra.length === 1) {
    const register = mode === '--register' ? registerCollectionWorkflow : registerWorkflowContinuation;
    return report(await register({file:value,sha256:extra[0],workspace}));
  }
  if (mode === '--changes') {
    const params = {workflowId:value,previous:extra[0],workspace};
    if (extra.length === 1) return report(collectionChanges(params));
    if (extra.length === 2 && extra[1] === '--inspect') return report(await inspectChanges({...params,call:measured}));
    throw Error('COLLECTION_WORKFLOW_USAGE');
  }
  const options = {workflowId:value,workspace,call:measured,run,inspect};
  if (mode === '--preflight' && extra.length === 0) return report(await preflightCollectionWorkflow(options));
  const execute = mode === '--execute-plan';
  if (mode === '--status' || mode === '--run' || execute) {
    let sha256;
    if (execute) {
      sha256 = extra.shift();
      need(digest(sha256) && extra.shift() === '--apply','COLLECTION_WORKFLOW_USAGE');
    }
    if (extra[0] === '--continuation' && digest(extra[1])) options.continuationId = extra.splice(0,2)[1];
    if (mode === '--run' && extra[0] === '--after-restart') { options.restartConfirmed = true; extra.shift(); }
    if (mode !== '--status' && extra[0] === '--wait-ms' && /^\d{1,5}$/.test(extra[1] ?? ''))
      options.waitMs = Number(extra.splice(0,2)[1]);
    need(extra.length === 0 && (options.waitMs ?? 0) <= 45000,'COLLECTION_WORKFLOW_USAGE');
    if (execute) {
      const registered = await registerCollectionWorkflow({file:value,sha256,workspace});
      options.workflowId = registered.workflowId;
    }
    try {
      return report(await (mode === '--status' ? collectionWorkflowStatus : runCollectionWorkflow)(options));
    } catch (error) {
      if ((!timed && !execute) || !digest(options.workflowId)) throw error;
      return report({workflowId:options.workflowId,status:'inspect_workflow_status',error:safeCode(error),replayAllowed:false});
    }
  }
  throw Error('COLLECTION_WORKFLOW_USAGE');
}

function safeCode(error) {
  return /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '') ? error.message : 'COLLECTION_WORKFLOW_REFUSED';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  workflowCommand(process.argv.slice(2)).then(result => {
    if (result.error) process.exitCode = 1;
    console.log(JSON.stringify(result));
  }).catch(error => {
    console.error(JSON.stringify({error:safeCode(error)}));
    process.exitCode = 1;
  });
