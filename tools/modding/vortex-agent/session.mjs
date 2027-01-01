import {canonical} from './immutable-records.mjs';
import {completedReceipt,unusedReceipt} from './receipt-observation.mjs';
import {schedule} from './agent-queue.mjs';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_RESPONSE_BYTES, readStableInputFile, remote, clientRemote, cancellableRead, withTransportDeadline } from './bridge.mjs';
import {CONTEXT_KEYS, ROOTS, validateContext, validatePlan, hasSwitchGuard, planQueue, resolvePlanItem, validReviewedCounts} from './plan-contract.mjs';
import {canonicalPlanId, createPlanJournal, stoppedBatch, remainingPlan} from './plan-journal.mjs';
import {switchPhase,switchPlan,switchStep} from './owner-switch.cjs';
import strictJSON from './strict-json.cjs';
import downloadIdentity from './download-identity.cjs';
import receipts from './receipts.cjs';
import hosts from './official-vortex-hosts.cjs';
export {validateContext, validatePlan} from './plan-contract.mjs';

const PROTOCOL = 'vortex-agent/1';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const normalized = value => path.win32.normalize(value).toLowerCase();
function insist(value, code) { if (!value) throw new Error(code); }
function errorCode(error) { return /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message || '') ? error.message : 'SESSION_CALL_FAILED'; }
function synchronousJournal(value) {
  if (value && typeof value.then === 'function') {
    void Promise.resolve(value).catch(() => {});
    throw Error('PLAN_JOURNAL_ASYNC_UNSUPPORTED');
  }
  return value;
}
function recorded(value) {insist(synchronousJournal(value) === undefined, 'PLAN_JOURNAL_INVALID_WRITER');}
function parseToolText(text, name) {
  insist(typeof text === 'string', 'INVALID_TOOL_RESPONSE');
  // A 12,000-row release catalog can contain over a million tokens in
  // short record keys. Keep other tools, errors and the byte limit unchanged.
  const maxTokens = name === 'read_collection_release_state' ? 2_000_000 : 1_000_000;
  try {return strictJSON.parseStrictJSON(Buffer.from(text), {maxBytes: MAX_RESPONSE_BYTES, maxTokens});}
  catch {throw Error('INVALID_TOOL_RESPONSE');}
}

const liveCallers = new WeakSet();
export function withAgentQueue(call,name,args,execute,options) {
  return liveCallers.has(call) ? schedule(name,args,execute,options) : execute();
}

export function parseToolResult(response, name) {
  insist(object(response)
    && (!Object.hasOwn(response, 'isError') || typeof response.isError === 'boolean')
    && (!Object.hasOwn(response, 'content') || Array.isArray(response.content)), 'INVALID_TOOL_RESPONSE');
  const texts = response.content?.filter(item => item?.type === 'text');
  if (response.isError === true) {
    let code = 'REMOTE_TOOL_FAILED';
    try {
      const value = texts?.length === 1 ? parseToolText(texts[0].text) : null;
      if (typeof value?.error === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(value.error)) code = value.error;
    } catch { /* Never echo unstructured upstream errors or private transport text. */ }
    throw new Error(code);
  }
  if (Object.hasOwn(response, 'structuredContent')) {
    insist(object(response.structuredContent), 'INVALID_TOOL_RESPONSE');
    if (texts?.length) {
      insist(texts.length === 1, 'INVALID_TOOL_RESPONSE');
      const parsed = parseToolText(texts[0].text, name);
      // Keep canonical JSON fallback for equivalent encodings (e.g. -0 and 0).
      insist(isDeepStrictEqual(response.structuredContent, parsed) || same(response.structuredContent, parsed),
        'CONTRADICTORY_TOOL_RESPONSE');
    }
    return response.structuredContent;
  }
  insist(texts?.length === 1, 'INVALID_TOOL_RESPONSE');
  return parseToolText(texts[0].text, name);
}

export function createToolCaller(transport = remote) {
  const caller = async (name, args = {}, beforeSend) => {
    const params={name,arguments:args};
    const response=transport===remote && typeof beforeSend==='function'
      ? await remote('tools/call',params,undefined,undefined,undefined,beforeSend)
      : await transport('tools/call',params);
    return parseToolResult(response, name);
  };
  if (transport===remote) liveCallers.add(caller);
  return caller;
}

export function freshContext(health, expected) {
  insist(object(health) && health.protocol === PROTOCOL, 'WRONG_ADAPTER_PROTOCOL');
  const actual = Object.fromEntries(CONTEXT_KEYS.map(key => [key, health[key]]));
  validateContext(actual);
  insist(actual.gameId === expected.gameId && actual.profileId === expected.profileId
    && ROOTS.every(key => normalized(actual[key]) === normalized(expected[key])
      && actual.filesystemIds[key] === expected.filesystemIds[key]), 'PLAN_CONTEXT_DRIFT');
}

async function readPool(tasks, concurrency, {stopOnError = false} = {}) {
  insist(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 4, 'INVALID_READ_CONCURRENCY');
  const result = new Array(tasks.length); let next = 0, failed = false;
  await Promise.all(Array.from({length: Math.min(tasks.length, concurrency)}, async () => {
    for (;;) {
      if (stopOnError && failed) return;
      const index = next++;
      if (index >= tasks.length) return;
      try { result[index] = {value: await tasks[index]()}; }
      catch (error) { result[index] = {error: errorCode(error)}; failed = true; }
    }
  }));
  return result;
}

// Check each projection independently. These reads can observe different host
// states, and older adapters can omit optional display and control fields.
function checkObservation(name, value) {
  const text = v => typeof v === 'string' && v.length > 0;
  const rows = valid => Array.isArray(value) && value.every(row => object(row) && valid(row));
  if (name === 'list_dialogs') {
    insist(rows(row => (row.id === undefined ? text(row.title) || text(row.message) : text(row.id))
      && (row.actions === undefined || Array.isArray(row.actions) && row.actions.every(a => typeof a === 'string' || object(a)))
      && (row.input === undefined || Array.isArray(row.input) && row.input.every(object))), 'INVALID_DIALOGS_RESPONSE');
  } else if (name === 'list_external_changes') {
    insist(rows(row => text(row.filePath)), 'INVALID_EXTERNAL_CHANGES_RESPONSE');
  } else if (name === 'list_unsolved_conflicts') {
    insist(rows(row => text(row.modId) && text(row.otherModId)
      && Array.isArray(row.files) && row.files.every(file => typeof file === 'string')), 'INVALID_UNSOLVED_CONFLICTS_RESPONSE');
  } else {
    insist(name === 'read_collection_health' && validCollectionHealth(value), 'INVALID_COLLECTION_HEALTH_RESPONSE');
  }
}

function validCollectionHealth(value) {
  const count = n => n === null || Number.isSafeInteger(n) && n >= 0;
  const flag = v => v === null || typeof v === 'boolean';
  if (!object(value) || !object(value.nativeConflicts) || !object(value.collectionSession)) return false;
  const native = value.nativeConflicts, session = value.collectionSession;
  if (!object(session.counters)) return false;
  const counters = ['totalRequired', 'totalOptional', 'downloadedCount', 'installedCount', 'failedCount', 'ignoredCount'].map(key => session.counters[key]);
  if (!count(native.count) || !flag(native.hasUnsolvedConflicts) || typeof native.conflictsCalculated !== 'boolean'
    || !flag(session.present) || !flag(session.stalled) || !counters.every(count)) return false;
  const conflictsAvailable = native.count !== null && native.hasUnsolvedConflicts !== null;
  return native.available === conflictsAvailable
    && native.consistent === (conflictsAvailable && native.hasUnsolvedConflicts === (native.count > 0))
    && session.available === (session.present !== null)
    && (session.present === true || session.stalled === null && counters.every(n => n === null))
    && value.recalculationVerified === false && value.diskDeploymentVerified === false;
}

export async function inspectSession({call = createToolCaller(), concurrency = 4, diagnostics = false} = {}) {
  insist(typeof diagnostics === 'boolean', 'INVALID_INSPECTION_OPTIONS');
  const names = ['list_mods', 'list_downloads', 'list_dialogs', 'list_external_changes'];
  if (diagnostics) names.push('list_unsolved_conflicts', 'read_collection_health');
  return inspectReads({call, concurrency, names});
}

export async function inspectDownloadSession({call = createToolCaller(), gameId} = {}) {
  insist(typeof gameId === 'string' && /^[a-z0-9_-]{1,200}$/.test(gameId), 'INVALID_COLLECTION_REQUEST');
  return inspectReads({call, concurrency: 1, names: ['list_downloads'], expectedGameId: gameId});
}

const PAGE_SIZE = 500, MAX_INVENTORY = 10000;
const PAGE_FIELDS = new Set(['gameId', 'kind', 'offset', 'total', 'generationSHA256', 'pageSize', 'rows']);
function checkInventoryRows(rows, kind, gameId, ids, code) {
  for (const row of rows) {
    insist(object(row) && !ids.has(row.id), code);
    if (kind === 'list_downloads') {
      insist(downloadIdentity.validInventoryRow(row, gameId), code);
    } else {
      insist(typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 200 && !/[\x00-\x1f]/.test(row.id)
        && (row.gameId === undefined || row.gameId === gameId)
        && typeof row.enabled === 'boolean' && typeof row.installed === 'boolean', code);
    }
    ids.add(row.id);
  }
}

export async function readInventoryPages(call, gameId, kind, maximum) {
  return (await readInventorySnapshot(call, gameId, kind, maximum)).rows;
}

// Retain the host's opaque generation for callers that compare complete
// inventories. It binds pre-redaction names and cannot be rebuilt from rows.
export async function readInventorySnapshot(call, gameId, kind, maximum) {
  let expanded=maximum===2000;
  insist(kind === 'list_mods' || kind === 'list_downloads', 'INVALID_INVENTORY_KIND');
  insist(downloadIdentity.validInventoryCapabilities({inventoryPageVersion: 1, inventoryMaxPageSize: maximum}),
    'INVALID_INVENTORY_CAPABILITIES');
  const rows = [], ids = new Set();
  let total, generationSHA256, bytes = 2;
  do {
    const offset = rows.length;
    const page = await call('read_inventory_page', {gameId, kind, offset,
      ...(expanded ? {pageSize:2000} : {}), ...(offset ? {generationSHA256} : {})});
    insist(object(page) && Object.keys(page).every(key => PAGE_FIELDS.has(key))
      && (expanded ? [PAGE_SIZE,2000].includes(page.pageSize) : !Object.hasOwn(page,'pageSize')),
      'INVALID_INVENTORY_RESPONSE');
    expanded=page.pageSize===2000;
    insist(object(page) && page.gameId === gameId && page.kind === kind && page.offset === offset
      && Number.isSafeInteger(page.total) && page.total >= 0 && page.total <= MAX_INVENTORY
      && typeof page.generationSHA256 === 'string' && /^[a-f0-9]{64}$/.test(page.generationSHA256)
      && Array.isArray(page.rows) && page.rows.length === Math.min(expanded?2000:PAGE_SIZE, page.total - offset),
      'INVALID_INVENTORY_RESPONSE');
    if (!offset) ({total, generationSHA256} = page);
    insist(total === page.total && generationSHA256 === page.generationSHA256, 'INVENTORY_GENERATION_CHANGED');
    bytes += Buffer.byteLength(JSON.stringify(page.rows)) - 2 + (offset ? 1 : 0);
    insist(bytes <= MAX_RESPONSE_BYTES, 'INSPECTION_RESPONSE_TOO_LARGE');
    // A caller can reuse response objects. Keep the validated rows independent
    // of later page reads and the final context check.
    const batch = structuredClone(page.rows);
    checkInventoryRows(batch, kind, gameId, ids, 'INVALID_INVENTORY_RESPONSE');
    rows.push(...batch);
  } while (rows.length < total);
  return {rows, total, generationSHA256};
}

function boundedInspection(snapshot) {
  // The bridge returns both structuredContent and a JSON string inside content.
  // Reserve space for the envelope and never cut a tool's output mid-inventory.
  const {results, errors} = snapshot;
  const sizes = Object.keys(results).map(tool => {
    const json = JSON.stringify(results[tool]);
    return {tool, bytes: Buffer.byteLength(json) + Buffer.byteLength(JSON.stringify(json))};
  }).sort((a, b) => b.bytes - a.bytes);
  let bytes = sizes.reduce((n, item) => n + item.bytes, 0);
  for (const item of sizes) {
    if (bytes <= MAX_RESPONSE_BYTES - 16384) break;
    delete results[item.tool];
    errors.push({tool: item.tool, code: 'INSPECTION_RESPONSE_TOO_LARGE'});
    snapshot.status = 'partial';
    bytes -= item.bytes;
  }
  return snapshot;
}

async function inspectReads({call, concurrency, names, expectedGameId}) {
  const results = {}, errors = [];
  try {
    const health = await call('health', {});
    insist(health?.protocol === PROTOCOL, 'WRONG_ADAPTER_PROTOCOL');
    insist(downloadIdentity.validInventoryCapabilities(health), 'INVALID_INVENTORY_CAPABILITIES');
    validateContext(Object.fromEntries(CONTEXT_KEYS.map(key => [key, health[key]])));
    if (expectedGameId !== undefined) insist(health.gameId === expectedGameId, 'REQUESTED_GAME_NOT_ACTIVE');
    results.health = structuredClone(health);
  } catch (error) { return {status: 'partial', snapshotAtomic: false, results, errors: [{tool: 'health', code: errorCode(error)}]}; }
  const paged = results.health.inventoryPageVersion === 1;
  const inventoryLimit = paged ? MAX_INVENTORY : PAGE_SIZE;
  const inventoryTools = ['list_mods', 'list_downloads'];
  const game = {gameId: results.health.gameId};
  const reads = await readPool(names.map(name => async () => {
    const inventory = inventoryTools.includes(name);
    if (inventory && paged) return readInventoryPages(call, game.gameId, name, results.health.inventoryMaxPageSize);
    const args = inventory ? {...game, limit: inventoryLimit} : {};
    if (name === 'list_downloads') args.states = [...downloadIdentity.INVENTORY_STATES];
    const value = await call(name, args);
    if (inventory) {
      insist(Array.isArray(value) && value.length <= inventoryLimit, 'INVALID_INVENTORY_RESPONSE');
      const code = value.length === inventoryLimit ? 'INVENTORY_LIMIT_REACHED'
        : expectedGameId ? 'INVALID_DOWNLOAD_OBSERVATION' : 'INVALID_INVENTORY_RESPONSE';
      checkInventoryRows(value, name, game.gameId, new Set(), code);
    } else checkObservation(name, value);
    return structuredClone(value);
  }), concurrency);
  for (let i = 0; i < names.length; ++i) {
    if (reads[i].error) errors.push({tool: names[i], code: reads[i].error});
    else {
      results[names[i]] = reads[i].value;
      if (!paged && inventoryTools.includes(names[i]) && reads[i].value.length === inventoryLimit) errors.push({tool: names[i], code: 'INVENTORY_LIMIT_REACHED'});
    }
  }
  try {
    const after = await call('health', {});
    insist(after?.protocol === PROTOCOL && after.inventoryPageVersion === results.health.inventoryPageVersion
      && after.inventoryMaxPageSize === results.health.inventoryMaxPageSize
      && same(CONTEXT_KEYS.map(key => after[key]), CONTEXT_KEYS.map(key => results.health[key])), 'INSPECTION_CONTEXT_DRIFT');
  } catch (error) { errors.push({tool: 'health', code: errorCode(error)}); }
  const snapshot = {status: errors.length ? 'partial' : 'ok', snapshotAtomic: false, inventoryLimit, results, errors};
  return expectedGameId === undefined ? boundedInspection(snapshot) : snapshot;
}

export function cleanUnusedReceipt(value) {
  insist(unusedReceipt(value), 'REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN');
}
const ACK_FIELDS = ['protocol', 'requestId', 'operation', 'operationCompleted', 'diskDeploymentVerified', 'verificationRequired'];
const SWITCH_ACK_FIELDS = new Set([...ACK_FIELDS,'previousStateSHA256','stateSHA256','modIds','enabled','enabledFlagsVerified']);
const INSTALL_AUTHORITY_KEYS = [...ACK_FIELDS, 'modId', 'downloadId', 'installedRecordVerified', 'enabled', 'archiveSha256Verified', 'payloadFilesVerified'];
function installAuthority(value) {return Object.fromEntries(INSTALL_AUTHORITY_KEYS.map(key => [key, value[key]]));}
function verifiedAcknowledgement(value, operation, args) {
  insist(object(value) && value.protocol === PROTOCOL && value.operation === operation && value.requestId === args.requestId
    && value.operationCompleted === true && value.diskDeploymentVerified === false, 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
  if (args.switchGuard) insist(value.verificationRequired===receipts.VERIFICATION
    && Object.keys(value).length===SWITCH_ACK_FIELDS.size && Object.keys(value).every(key=>SWITCH_ACK_FIELDS.has(key))
    && digest(value.stateSHA256) && digest(value.previousStateSHA256)
    && value.stateSHA256!==value.previousStateSHA256,'OWNER_SWITCH_ACK_UNCERTAIN');
  const tracked=receipts.TRACKED_ARCHIVES.find(route=>route.install===operation);
  if (tracked) insist(tracked.accepts(value,args) && digest(value.stateSHA256),'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
  else if (operation === 'deploy_mods') insist(value.deploymentPromiseResolved === true, 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
  else if (operation === 'download_nexus') insist(downloadIdentity.validDownloadId(value.downloadId) && typeof value.reused === 'boolean'
    && (!args.reuseOnly || value.reused) && value.autoInstall === false && value.archiveSha256Verified === true
    && value.archiveCRCVerified === false && value.size === args.size, 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
  else if (operation === 'install_local_archive') {
    const allowed = [...INSTALL_AUTHORITY_KEYS, 'installDiagnostics'];
    insist(Object.keys(value).every(key => allowed.includes(key))
      && INSTALL_AUTHORITY_KEYS.every(key => Object.hasOwn(value, key))
      && value.verificationRequired === receipts.VERIFICATION
      && value.modId === path.win32.basename(args.archivePath, '.zip') && downloadIdentity.validDownloadId(value.downloadId)
      && value.installedRecordVerified === true && value.enabled === false && value.archiveSha256Verified === true
      && Number.isSafeInteger(value.payloadFilesVerified) && value.payloadFilesVerified > 0 && value.payloadFilesVerified <= 4096,
    'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
  } else insist(value.enabledFlagsVerified === true && value.enabled === args.enabled && same(value.modIds, args.modIds), 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
}
export function validateLocalInstallAcknowledgement(value, args) {
  insist(object(args) && typeof args.requestId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(args.requestId)
    && typeof args.archivePath === 'string' && args.archivePath.endsWith('.zip'), 'WRITE_ACKNOWLEDGEMENT_UNCERTAIN');
  verifiedAcknowledgement(value, 'install_local_archive', args);
}
function verifiedReceipt(value, {operation,args,archiveGenerationSHA256,reviewedCounts}, acknowledgement, priorState) {
  insist(completedReceipt(value,operation) && same(value.attempt.parameters,args), 'TERMINAL_RECEIPT_UNCERTAIN');
  if (args.switchGuard) {
    if (priorState!==undefined) insist(value.completion.previousStateSHA256===priorState,'OWNER_SWITCH_CHAIN_CHANGED');
  } else if (priorState!==undefined) {
    insist(digest(value.completion.stateSHA256) && value.completion.stateSHA256!==priorState,
      'TRACKED_BATCH_RECEIPT_STATE_CHANGED');
    // Compare with the reviewed source even if the client lost the
    // acknowledgement and never appended its observation to the journal.
    insist(value.completion.archiveGenerationSHA256===archiveGenerationSHA256,
      'TRACKED_BATCH_RECEIPT_GENERATION_CHANGED');
    if(reviewedCounts)insist(value.completion.payloadFilesVerified===reviewedCounts.payloadFilesVerified
      && value.completion.documentFiles===reviewedCounts.documentFiles,'TRACKED_REMAINDER_COUNTS_CHANGED');
  }
  if (operation === 'install_local_archive') {
    insist(same(installAuthority(acknowledgement), installAuthority(value.completion)), 'ACK_RECEIPT_MISMATCH');
  } else insist(same(acknowledgement, Object.fromEntries(Object.keys(acknowledgement).map(key => [key, value.completion[key]]))), 'ACK_RECEIPT_MISMATCH');
}
function receiptSummary(value, item) {
  const receiptIssues = Array.isArray(value?.receiptIssues)
    ? value.receiptIssues.filter(item => typeof item === 'string' && /^[A-Z0-9_]+$/.test(item))
    : ['UNVERIFIABLE_RESPONSE'];
  let terminalOperationVerified = false;
  if (value?.terminalOperationVerified === true) {
    try {
      // A failed or lost acknowledgement leaves only the durable receipt
      // available. Verify it against the attempted step, as plan status does.
      verifiedReceipt(value, item, value.completion, item.priorState);
      if(item.predecessors)requireTrackedChain(value,item.predecessors);
      terminalOperationVerified = true;
    } catch (error) {
      const issue = errorCode(error);
      if (!receiptIssues.includes(issue)) receiptIssues.push(issue);
    }
  }
  return {attemptObserved: object(value?.attempt), completionObserved: object(value?.completion), failureObserved: object(value?.failure),
    interlockObserved: object(value?.interlock), terminalOperationVerified, receiptIssues};
}

const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);

// Current state gates execution only. A durable receipt can remain valid
// after another operation changed the observed owner, archive or flags.
function requireCurrentObservation({operation, args}, value, latest) {
  if (operation === 'set_mods_enabled') {
    const expected = args.modIds.map(modId => {
      const enabled = latest?.get(modId)?.completion.enabled ?? args.enabled;
      return {modId, enabled, installed: true, requested: args.enabled, requestedFlagObserved: enabled === args.enabled};
    });
    insist(isDeepStrictEqual(value.enabledFlags, expected),
      args.switchGuard ? 'OWNER_SWITCH_FLAGS_CHANGED' : 'PLAN_ENABLED_FLAGS_CHANGED');
  } else if (operation === 'deploy_mods') {
    insist(isDeepStrictEqual(value.deployment, {needToDeploy: false, diskDeploymentVerified: false}),
      'PLAN_DEPLOYMENT_UNCERTAIN');
  } else {
    const {modId, downloadId} = value.completion;
    const finished = isDeepStrictEqual(value.download, [{id: downloadId, state: 'finished', terminalObserved: true}]);
    if (operation === 'install_local_archive') {
      const enabled = latest?.get(modId)?.completion.enabled ?? false;
      insist(finished && isDeepStrictEqual(value.localInstall, {modId, downloadId, installed: true,
        enabled, replayAllowed: false}), 'PLAN_LOCAL_INSTALL_CHANGED');
    } else insist(operation === 'download_nexus' && finished, 'PLAN_DOWNLOAD_CHANGED');
  }
}

// A later flag receipt replaces the expected enabled flag, never the ID of
// the ZIP installed by this plan. Inventory pages do not expose that ID.
async function recheckReceipts(proofs, latest, read) {
  const checks = await readPool([...new Set(proofs)].map(({item, completion}) => async () => {
    const current = await read('reconcile_operation', {requestId: item.args.requestId});
    verifiedReceipt(current, item, completion);
    requireCurrentObservation(item, current, latest);
  }), 4, {stopOnError: true});
  const issue = checks.find(result => result?.error);
  if (issue) throw Error(issue.error);
}

async function checkPlanOwners(latest, installs, health, context, read, changed) {
  if (!latest.size) return;
  insist(downloadIdentity.validInventoryCapabilities(health), 'INVALID_INVENTORY_CAPABILITIES');
  const proofs = [...installs.values()];
  if (health.inventoryPageVersion === 1) {
    const rows = await readInventoryPages(read, context.gameId, 'list_mods', health.inventoryMaxPageSize);
    const mods = new Map(rows.map(row => [row.id, row]));
    for (const [id, {completion}] of latest) {
      const mod = mods.get(id);
      insist(mod?.installed === true && mod.enabled === completion.enabled
        && (mod.installationState === undefined || mod.installationState === 'installed'), changed);
    }
  } else {
    // Legacy list_mods truncates at 500. Check each surviving request once,
    // including batches where only some flags were subsequently superseded.
    proofs.push(...latest.values());
  }
  await recheckReceipts(proofs, latest, read);
  freshContext(await read('health', {}), context);
}

// A one-step recovery enables just one side of each pair. The other side
// has no receipt in that plan. Read all 2–20 owners from the exact Redux
// generation verified by the final switch acknowledgement.
async function checkSwitchOwners(plan, expectedStateSHA256, read) {
  const {gameId, profileId} = plan.context;
  const {switchGuard, modIds: enabled} = plan.steps.at(-1);
  const modIds = switchGuard.pairs.flatMap(({priorId, nextId}) => [priorId, nextId]);
  const life = await read('read_mod_lifecycle', {gameId, modIds: [...modIds], expectedStateSHA256});
  insist(life?.protocol === PROTOCOL && life.metadataOnly === true && life.effectsAllowed === false
    && life.gameId === gameId && life.profileId === profileId && life.stateSHA256 === expectedStateSHA256
    && Array.isArray(life.mods) && life.mods.length === modIds.length
    && modIds.every((id, i) => life.mods[i]?.id === id && life.mods[i].installationState === 'installed'
      && life.mods[i].activeEnabled === enabled.includes(id)), 'PLAN_FINAL_OWNER_CHANGED');
  freshContext(await read('health', {}), plan.context);
}

function requireTrackedChain({attempt,completion},previous) {
  insist(!previous.some(entry=>entry.priorState===completion.stateSHA256),
    'TRACKED_BATCH_RECEIPT_STATE_CHANGED');
  const last=previous.at(-1);
  if(last)insist(Date.parse(attempt.at)>=Date.parse(last.acknowledgement.at),'TRACKED_BATCH_RECEIPT_ORDER_CHANGED');
}

function requireTrackedObservation(value, latest) {
  const fact=value.trackedInstall, completion=value.completion;
  insist(fact?.installed===true && fact.disabled===true && fact.archiveVerified===true
    && fact.soleOwnerVerified===true && fact.stagedBytesVerified===true && fact.generationVerified===true
    && fact.replayAllowed===false
    && fact.payloadFiles===completion.payloadFilesVerified && fact.documentFiles===completion.documentFiles
    && (!latest || value.trackedStateMatchesCompletion===true),'TRACKED_BATCH_OBSERVATION_UNCERTAIN');
}

async function recheckTrackedStep({item,acknowledgement,priorState,attempt},read,latest) {
  const fact=await read('reconcile_operation',{requestId:item.args.requestId});
  verifiedReceipt(fact,item,acknowledgement,priorState);
  if (attempt) insist(same(fact.attempt,attempt) && same(fact.completion,acknowledgement),'TRACKED_REMAINDER_RECEIPT_CHANGED');
  requireTrackedObservation(fact,latest);
}

async function recheckOwners(tracked,read) {
  for (const [index,entry] of tracked.entries())
    await recheckTrackedStep(entry,read,index===tracked.length-1);
}

function checkSingleRemainder(fact,step,state) {
  insist(digest(fact?.sourceSHA256) && digest(fact.archiveGenerationSHA256) && digest(fact.stateSHA256),
    'TRACKED_REMAINDER_ADAPTER_UPDATE_REQUIRED');
  insist(['modId','downloadId','nexusModId','nexusFileId','sourceSHA256','archiveGenerationSHA256']
    .every(key=>fact[key]===step[key]) && fact.stateSHA256===state && digest(fact.reviewSHA256)
    && fact.nativeEffects===false && fact.conflictsChecked===true && fact.unclaimedAcrossGames===true
    && fact.archiveSha256Verified===true && fact.archiveCRCVerified===true && fact.archiveOnlyDocuments===true
    && validReviewedCounts(step.operation,{payloadFilesVerified:fact.payloadFilesVerified,documentFiles:fact.documentFiles})
    && fact.archiveFiles===fact.payloadFilesVerified+fact.documentFiles,
    'TRACKED_BATCH_PLAN_CHANGED');
}

async function reviewSources({remainingOf,...expected},read) {
  const context=structuredClone(expected.context);
  const sources=expected.steps.map(({modId,sourceSHA256,archiveGenerationSHA256,...source})=>source);
  if (remainingOf && sources.length===1) {
    // Keep the 2–8 item batch API strict. The single archive read also
    // provides the original v2 pins, independent of its own write digest.
    const [{operation,requestId,...source}]=sources;
    const route=receipts.TRACKED_ARCHIVES.find(row=>row.install===operation);
    const fact=await read(route.plan,{...context,...source});
    checkSingleRemainder(fact,expected.steps[0],expected.initialStateSHA256);
    return {payloadFilesVerified:fact.payloadFilesVerified,documentFiles:fact.documentFiles};
  }
  const fresh=await read('read_tracked_nexus_batch_plan',{context,sources});
  insist(same(validatePlan(fresh),expected),'TRACKED_BATCH_PLAN_CHANGED');
}

// At most seven predecessors. Every child must equal the original untouched
// suffix, in order, and bind the actual intents and durable adapter receipts.
async function trackedHistory(store,parentId,read,{historical=false}={}) {
  const ancestors=new Map(), tracked=[];
  for(let id=parentId; id; ) {
    insist(ancestors.size<7 && !ancestors.has(id),'TRACKED_REMAINDER_HISTORY');
    const record=structuredClone(synchronousJournal(store.read(id)));
    ancestors.set(id,{record,queue:stoppedBatch(record,id)});
    id=record.plan.remainingOf?.planId;
  }
  let plan;
  for (const {record,queue} of [...ancestors.values()].reverse()) {
    if (plan) insist(same(plan,record.plan),'TRACKED_REMAINDER_HISTORY');
    let priorState=record.plan.initialStateSHA256;
    const proofs=[];
    for (const [index,queued] of queue.entries()) {
      const item=resolvePlanItem(queued,priorState);
      const fact=await read('reconcile_operation',{requestId:item.args.requestId});
      verifiedReceipt(fact,item,fact?.completion,priorState);
      const {attempt,completion}=structuredClone(fact);
      const observed=record.events[index*2+1];
      requireTrackedChain(fact,tracked);
      insist(observed.kind!=='observed' || observed.stateSHA256===completion.stateSHA256,
        'TRACKED_BATCH_RECEIPT_STATE_CHANGED');
      if(!historical)requireTrackedObservation(fact,record.planId===parentId && index===queue.length-1);
      proofs.push([attempt,completion]);
      tracked.push({item,priorState,acknowledgement:completion,attempt});
      priorState=completion.stateSHA256;
    }
    plan=remainingPlan(record,proofs);
  }
  function verifyRecovery() {
    for(const [id,{record}] of ancestors)
      insist(same(synchronousJournal(store.read(id)),record),'TRACKED_REMAINDER_HISTORY_CHANGED');
  }
  verifyRecovery();
  return {plan,tracked,verifyRecovery,ancestors};
}

function requireAvailable(store,plan,planId) {
  insist(synchronousJournal(store.read(planId))===null,'PLAN_JOURNAL_EXISTS_HOLD');
  if(plan.remainingOf)
    insist(synchronousJournal(store.remainingId(plan.remainingOf.planId))===null,'PLAN_JOURNAL_EXISTS_HOLD');
}

async function checkTrackedPlan(plan,read,store,history) {
  if(plan.remainingOf) {
    history??=await trackedHistory(store,plan.remainingOf.planId,read);
    insist(same(history.plan,plan),'TRACKED_REMAINDER_HISTORY');
  }
  const reviewedCounts=await reviewSources(plan,read);
  history?.verifyRecovery();
  return history && {...history,reviewedCounts};
}

async function checkUnused(queue,read) {
  const requests=queue.map(({operation,args})=>({operation,requestId:args.requestId}));
  // Match installed-switch's alternative branches. For a recovery the
  // disable is the required predecessor, never an unused request.
  const guard=queue[0]?.args.switchGuard;
  if(guard) {
    const phases=['enable','restore'];
    if(guard.requestPrefix.endsWith('-undo'))phases.push('recover');
    for(const phase of phases) {
      const {operation,requestId}=switchStep(guard,phase);
      if(!requests.some(row=>row.requestId===requestId))requests.push({operation,requestId});
    }
  }
  const results=await readPool(requests.map(({requestId})=>async()=>{
    cleanUnusedReceipt(await read('reconcile_operation',{requestId}));
  }),4,{stopOnError:true});
  const index=results.findIndex(result=>result?.error);
  if(index!==-1)return {code:results[index].error,...requests[index]};
}

// Checking a large archive can take long enough for another client to
// use a later ID or for a previously installed tree to change.
async function recheckRemainder(history,queue,read) {
  const refusal=await checkUnused(queue,read);
  if(refusal)return refusal;
  await recheckOwners(history.tracked,read);
  history.verifyRecovery();
}

export async function reviewTrackedRemainder(planId,{call=createToolCaller(),journal}={}) {
  const base={...(digest(planId)?{planId}:{}),applied:false,nativeEffects:false,diskDeploymentVerified:false,
    snapshotAtomic:false,retryAllowed:false,resumeSupported:false};
  try {
    insist(digest(planId),'INVALID_PLAN_ID');
    const store=journal??createPlanJournal();
    const existing=synchronousJournal(store.remainingId(planId));
    if(existing!==null) {
      insist(digest(existing),'PLAN_JOURNAL_CORRUPT');
      return {...base,status:'blocked',code:'PLAN_JOURNAL_EXISTS_HOLD',remainingPlanId:existing,
        instruction:'Inspect the previously reserved plan by remainingPlanId. Do not retry an uncertain operation.'};
    }
    const history=await trackedHistory(store,planId,call);
    const {plan,tracked}=history;
    base.remainingPlanId=canonicalPlanId(plan);
    const checkAbsent=()=>requireAvailable(store,plan,base.remainingPlanId);
    checkAbsent();
    freshContext(await call('health',{}),plan.context);
    const queue=planQueue(plan), refusal=await checkUnused(queue,call);
    if(refusal)return {...base,status:'blocked',...refusal};
    await checkTrackedPlan(plan,call,store,history);
    freshContext(await call('health',{}),plan.context);
    const late=await recheckRemainder(history,queue,call);
    if(late)return {...base,status:'blocked',...late};
    checkAbsent();
    return {...base,status:'review_required',completedCount:tracked.length,remainingCount:plan.steps.length,plan,
      instruction:'Review and preflight this separate disabled-install plan before explicit apply. Keep all original IDs. No activation or deployment.'};
  } catch(error) {
    return {...base,status:'blocked',code:errorCode(error)};
  }
}

function requireLocalInstallReadiness(readiness) {
  insist(object(readiness) && readiness.localArchiveInstallSupported === true && readiness.sourceAdmissionVerified === true
    && hosts.officialLocalInstallHost(readiness.hostVersion) !== undefined && readiness.nativeEffects === false
    && Number.isSafeInteger(readiness.reviewedDynamicExtensions) && readiness.reviewedDynamicExtensions >= 0
    && readiness.reviewedDynamicExtensions <= 256, 'LOCAL_INSTALL_READINESS_UNCERTAIN');
}

// A recovery is a separate plan tied to one acknowledged disable. Merely
// finding a terminal cancellation or a missing enable receipt is insufficient.
function stoppedSwitch(store,plan) {
  const original=switchPlan(plan.context,plan.steps[0].switchGuard);
  const id=canonicalPlanId(original);
  const stopped=synchronousJournal(store.read(id));
  insist(stopped?.planId===id && same(stopped.plan,original) && stopped.valid===true
    && stopped.state==='stopped' && stopped.observed===1 && stopped.pending===null
    && same(stopped.events.map(e=>e.kind),['intent','observed','terminal'])
    && stopped.events[0].index===0 && stopped.events[1].index===0
    && digest(stopped.events[1].stateSHA256) && stopped.events[2].status==='stopped'
    && stopped.events[2].code==='PLAN_CANCELLED','OWNER_SWITCH_RECOVERY_HISTORY');
  return stopped;
}

// The adapter rechecks the same scope inside each mutation. Recovery is a
// separate reviewed plan, never the missing step of an interrupted journal.
async function checkSwitchPlan(plan,read,journal) {
  const first=plan.steps[0], guard=first?.switchGuard;
  if(!guard)return;
  const {requestPrefix,pairs}=guard;
  const phase=switchPhase(first);
  const recovery=phase==='disable'?undefined:phase;
  let prior, verifyRecovery;
  if(recovery) {
    const store=journal??createPlanJournal();
    // A previous cancellation authorizes this exact recovery only while
    // its original record still exists and agrees with the reviewed stop.
    prior=structuredClone(stoppedSwitch(store,plan));
    verifyRecovery=()=>insist(same(prior,stoppedSwitch(store,plan)),'OWNER_SWITCH_RECOVERY_HISTORY');
    const history=await inspectPlan(prior.planId,{call:read,journal:store});
    insist(history.status==='partial' && history.journalState==='stopped' && history.journalAdvanced===false
      && history.journalObserved===true && !Object.hasOwn(history,'journalIssue')
      && history.steps[0].state==='adapter_completed' && history.steps[1].state==='intent_not_recorded',
      'OWNER_SWITCH_RECOVERY_HISTORY');
  }
  const fresh=await read('read_installed_switch_plan',structuredClone({context:plan.context,requestPrefix,pairs,
    ...(recovery?{recovery}:{})}));
  insist(fresh?.nativeEffects===false && fresh.status==='review_required' && same(validatePlan(fresh.plan),plan)
    && fresh.switchFilesSHA256===guard.filesSHA256 && fresh.deploymentManifestSHA256===guard.manifestSHA256
    && (recovery || fresh.stateSHA256===guard.stateSHA256 && fresh.lifecycleSHA256===guard.lifecycleSHA256),
    'OWNER_SWITCH_PLAN_CHANGED');
  if(prior)insist(fresh.stateSHA256===prior.events[1].stateSHA256 && digest(fresh.lifecycleSHA256),
    'OWNER_SWITCH_RECOVERY_HISTORY');
  verifyRecovery?.();
  return {stateSHA256:fresh.stateSHA256,verifyRecovery};
}

export async function preflightPlan(input, {call = createToolCaller(), journal} = {}) {
  const plan = validatePlan(input), queue = planQueue(plan), planId = canonicalPlanId(plan);
  const base = {planId, operationCount: queue.length, applied: false, nativeEffects: false,
    diskDeploymentVerified: false, snapshotAtomic: false};
  try {
    const store = journal ?? createPlanJournal();
    requireAvailable(store,plan,planId);
    freshContext(await call('health', {}), plan.context);
    const refusal=await checkUnused(queue,call);
    if(refusal)return {...base,status:'blocked',...refusal};
    const localInstallChecked = queue.some(item => item.operation === 'install_local_archive');
    if (localInstallChecked) requireLocalInstallReadiness(await call('read_local_install_readiness', {}));
    const review=plan.version===2 ? await checkTrackedPlan(plan,call,store)
      : plan.steps[0]?.switchGuard && await checkSwitchPlan(plan,call,store);
    freshContext(await call('health', {}), plan.context);
    const late=plan.remainingOf && await recheckRemainder(review,queue,call);
    if(late)return {...base,status:'blocked',...late};
    requireAvailable(store,plan,planId);
    review?.verifyRecovery?.();
    return {...base, status: 'ready', localInstallChecked,
      message: 'Preflight checks passed. Apply still checks its own guards and can refuse if state changes.'};
  } catch (error) {
    return {...base, status: 'blocked', code: errorCode(error)};
  }
}

export async function runPlan(input, {apply = false, call = createToolCaller(), read = call, signal, journal} = {}) {
  const plan = validatePlan(input);
  insist(typeof apply === 'boolean', 'INVALID_APPLY_FLAG');
  insist(signal === undefined || signal instanceof AbortSignal, 'INVALID_PLAN_SIGNAL');
  const queue = planQueue(plan), planId = canonicalPlanId(plan);
  if (!apply) return {status: 'validated', planId, applied: false, operationCount: queue.length, requestIds: queue.map(item => item.args.requestId),
    diskDeploymentVerified: false, message: 'Offline validation only. Apply the exact reviewed plan explicitly; no Vortex calls were made.'};
  let admitted=false;
  // A process may have recorded a valid terminal stop just before losing
  // its queue ticket. Only prove the untouched suffix of that exact batch.
  // executePlan validates the history, current state and unused IDs again
  // after admission, including any time spent waiting for another client.
  async function reviewInterrupted(){
    const store=journal??createPlanJournal();
    const observe=signal?(name,args)=>cancellableRead(read,name,args,signal):read;
    requireAvailable(store,plan,planId);
    const history=await trackedHistory(store,plan.remainingOf.planId,observe);
    insist(same(history.plan,plan),'TRACKED_REMAINDER_HISTORY');
    requireAvailable(store,plan,planId);
    return new Map([...history.ancestors].map(([id,{record}])=>[id,record.plan]));
  }
  try {
    return await withAgentQueue(call,'run_mod_plan',plan,()=>{
      admitted=true;
      return executePlan(plan,queue,planId,call,read,signal,journal);
    },{signal,planId,reviewInterrupted:plan.remainingOf?reviewInterrupted:undefined});
  } catch (error) {
    // Neither cancellation in the queue nor a refused history check has
    // dispatched the child. Never claim this after admission or settlement.
    const cancelled=signal?.aborted && (error===signal.reason || error?.name==='AbortError');
    if (admitted || (!cancelled && !plan.remainingOf)) throw error;
    return {status:'stopped',planId,completed:[],code:cancelled?'PLAN_CANCELLED':errorCode(error),
      applied:false,nativeEffects:false,diskDeploymentVerified:false};
  }
}

async function executePlan(plan,queue,planId,call,read,signal,journal) {
  const completed = []; let current, execution;
  const latestOwners = new Map(), localInstalls = new Map();
  const checkCancellation = () => insist(!signal?.aborted, 'PLAN_CANCELLED');
  function readBeforeEffect(name, args) {
    checkCancellation();
    if (!signal) return read(name, args);
    // Only the pre-effect reads can be cancelled. Keep private abort
    // reasons out of the durable plan journal.
    return cancellableRead(read,name,args,signal).catch(error=>{
      if (signal.aborted && error===signal.reason) throw Error('PLAN_CANCELLED');
      throw error;
    });
  }
  try {
    const store=journal??createPlanJournal();
    function begin() {
      execution=synchronousJournal(store.begin(plan));
      insist(object(execution) && execution.planId===planId
        && ['intent','observed','finish'].every(key=>typeof execution[key]==='function'),'PLAN_JOURNAL_INVALID_WRITER');
    }
    // A failed read must not consume the only recovery ID. Check existing
    // history early, then claim the plan exclusively just before intent.
    if(plan.remainingOf || typeof store.read==='function') requireAvailable(store,plan,planId);
    checkCancellation();
    const refusal=await checkUnused(queue,readBeforeEffect);
    checkCancellation();
    if(refusal) {
      current={operation:refusal.operation,args:{requestId:refusal.requestId},invoked:false};
      throw Error(refusal.code);
    }
    if (queue.some(item => item.operation === 'install_local_archive')) {
      checkCancellation();
      requireLocalInstallReadiness(await readBeforeEffect('read_local_install_readiness', {}));
      checkCancellation();
    }
    if (plan.version===2) freshContext(await readBeforeEffect('health', {}),plan.context);
    const review=plan.version===2 ? await checkTrackedPlan(plan,readBeforeEffect,store)
      : plan.steps[0]?.switchGuard && await checkSwitchPlan(plan,readBeforeEffect,store);
    const tracked=review?.tracked??[];
    const checkHistory=()=>{
      review?.verifyRecovery?.();
      if(execution?.verify)recorded(execution.verify());
      if(execution && plan.remainingOf)
        insist(synchronousJournal(store.remainingId(plan.remainingOf.planId))===planId,'PLAN_JOURNAL_CHANGED');
    };
    let priorState=review?.stateSHA256 ?? plan.initialStateSHA256;
    for (const [index, queued] of queue.entries()) {
      checkCancellation();
      const item=resolvePlanItem(queued,priorState);
      if(!plan.remainingOf && tracked.length)await recheckTrackedStep(tracked.at(-1),readBeforeEffect,true);
      current = {...item, priorState, invoked: false,
        ...(plan.version===2?{predecessors:tracked.slice(),reviewedCounts:review?.reviewedCounts}: {})};
      if(!plan.remainingOf)cleanUnusedReceipt(await readBeforeEffect('reconcile_operation', {requestId: item.args.requestId}));
      checkCancellation();
      const health = await readBeforeEffect('health', {});
      freshContext(health, plan.context);
      if (item.operation === 'set_mods_enabled' && localInstalls.size) {
        const selected = item.args.modIds.map(id => localInstalls.get(id)).filter(Boolean);
        if (selected.length) {
          await recheckReceipts(selected, latestOwners, readBeforeEffect);
          freshContext(await readBeforeEffect('health', {}), plan.context);
        }
      }
      if (item.operation === 'deploy_mods')
        await checkPlanOwners(latestOwners, localInstalls, health, plan.context, readBeforeEffect, 'PLAN_DEPLOY_OWNER_CHANGED');
      if(plan.remainingOf) {
        const late=await recheckRemainder(review,queue.slice(index),readBeforeEffect);
        if(late) {
          current={operation:late.operation,args:{requestId:late.requestId},invoked:false};
          throw Error(late.code);
        }
      }
      checkCancellation();
      // Persist uncertainty before sending. A failed durable write must never
      // become permission to dispatch without an inspectable original intent.
      checkHistory();
      if (!execution) {
        begin();
        checkHistory();
        checkCancellation();
      }
      recorded(current.reviewedCounts ? execution.intent(index,item.operation,item.args,current.reviewedCounts)
        : execution.intent(index,item.operation,item.args));
      checkHistory();
      checkCancellation();
      current.invoked = true;
      const acknowledgement = await call(item.operation, item.args, canSend => {
        // The default transport may still have been acquiring a credential
        // after intent. A local refusal here precedes the HTTP request.
        current.invoked=false;
        checkHistory();
        checkCancellation();
        current.invoked=canSend;
      });
      verifiedAcknowledgement(acknowledgement, item.operation, item.args);
      // An in-flight mutation is not abandoned on cancellation: establish its
      // exact receipt first, then stop before invoking any later step.
      const reconciled=await call('reconcile_operation', {requestId: item.args.requestId});
      verifiedReceipt(reconciled, current, acknowledgement, priorState);
      if (plan.version===2) {
        requireTrackedChain(reconciled,tracked);
        requireTrackedObservation(reconciled,true);
        const {attempt,completion}=structuredClone(reconciled);
        tracked.push({item,acknowledgement:completion,attempt,priorState});
        priorState=reconciled.completion.stateSHA256;
      } else {
        requireCurrentObservation(item,reconciled);
        if (!item.args.switchGuard && queue.length > 1
            && (item.operation === 'set_mods_enabled' || item.operation === 'install_local_archive')) {
          const proof = {item, completion: structuredClone(reconciled.completion)};
          for (const id of item.args.modIds ?? [proof.completion.modId]) latestOwners.set(id, proof);
          if (item.operation === 'install_local_archive') localInstalls.set(proof.completion.modId, proof);
        }
        if(item.args.switchGuard)priorState=reconciled.completion.stateSHA256;
      }
      completed.push({operation: item.operation, requestId: item.args.requestId, adapterReceiptVerified: true,
        ...(item.operation === 'install_local_archive' || plan.version===2 ? {modId: acknowledgement.modId, downloadId: acknowledgement.downloadId,
          installedRecordVerified: true, enabled: false, archiveSha256Verified: true, payloadFilesVerified: acknowledgement.payloadFilesVerified} : {}),
        ...(plan.version===2 ? {documentFiles:acknowledgement.documentFiles,stateSHA256:priorState} : {}),
        ...(item.operation === 'download_nexus' ? {downloadId: acknowledgement.downloadId, reused: acknowledgement.reused,
          size: acknowledgement.size, archiveSha256Verified: true, archiveCRCVerified: false} : {})});
      recorded(plan.version===2 || item.args.switchGuard ? execution.observed(index,priorState) : execution.observed(index));
      current = undefined;
      checkCancellation();
    }
    if (tracked.length) {
      // The final receipt describes the whole protected state. Earlier
      // receipts must still match their own exact owners and payloads.
      await recheckOwners(tracked,readBeforeEffect);
    }
    // Reconciliation reads the recorded profile. A verified receipt can
    // survive a switch to another active profile during the final call.
    const finalHealth = await readBeforeEffect('health', {});
    freshContext(finalHealth, plan.context);
    // If the final receipt covered every owner, we just verified the complete selection.
    const lastId = completed.at(-1).requestId;
    if (hasSwitchGuard(plan)) await checkSwitchOwners(plan, priorState, readBeforeEffect);
    else if (localInstalls.size || [...latestOwners.values()].some(({completion}) => completion.requestId !== lastId))
      await checkPlanOwners(latestOwners, localInstalls, finalHealth, plan.context, readBeforeEffect, 'PLAN_FINAL_OWNER_CHANGED');
    checkCancellation();
    // A confirmed effect must remain recorded even if the original
    // recovery evidence was lost while the adapter settled.
    checkHistory();
    recorded(execution.finish('completed'));
    return {status: 'completed', planId, completed, diskDeploymentVerified: false,
      verificationRequired: 'Independently verify archive CRC, preserved state, deployment manifest, owners, hashes and hardlinks. Installation receipts describe their guarded installation only; they do not prove current disk deployment, safe migration or gameplay acceptance.'};
  } catch (error) {
    let reconciliation;
    if (current?.invoked) {
      try {
        const value = await call('reconcile_operation', {requestId: current.args.requestId});
        reconciliation = receiptSummary(value, current);
      } catch { reconciliation = {receiptIssues: ['RECONCILIATION_UNAVAILABLE']}; }
    }
    let journalIssue;
    if (execution) {
      try {recorded(execution.finish('stopped', errorCode(error)));}
      catch (failure) {journalIssue = errorCode(failure);}
    }
    return {status: 'stopped', planId, completed, diskDeploymentVerified: false, code: errorCode(error),
      ...(current ? {requestId: current.args.requestId, operation: current.operation, invocationAttempted: current.invoked} : {}),
      ...(reconciliation ? {reconciliation} : {}),
      ...(journalIssue ? {journalIssue} : {}),
      instruction: 'Stop and inspect the exact existing request receipts. Do not generate new request IDs or retry an uncertain write.'};
  }
}

export async function inspectPlan(planId, {call = createToolCaller(), journal} = {}) {
  const base = {...(typeof planId === 'string' && /^[a-f0-9]{64}$/.test(planId) ? {planId} : {}), diskDeploymentVerified: false, currentStateVerified: false,
    retryAllowed: false, resumeSupported: false, snapshotAtomic: false, executionLiveness: 'unknown'};
  try {
    insist(typeof planId === 'string' && /^[a-f0-9]{64}$/.test(planId), 'INVALID_PLAN_ID');
    const store = journal ?? createPlanJournal(), stored = synchronousJournal(store.read(planId));
    if (stored === null) return {...base, status: 'not_observed', journalObserved: false,
      instruction: 'No journal was observed in this configured workspace. This does not establish that another client or workspace performed no effects.'};
    const plan = validatePlan(stored.plan, {historical: true});
    insist(canonicalPlanId(plan) === planId, 'PLAN_JOURNAL_ID_MISMATCH');
    const queue = planQueue(plan, {historical: true}), intents = stored.events.filter(event => event.kind === 'intent');
    const history=plan.remainingOf && await trackedHistory(store,plan.remainingOf.planId,call,{historical:true});
    if (history) insist(same(history.plan,plan),'TRACKED_REMAINDER_HISTORY');
    const initial=plan.steps[0];
    const recovery=initial?.enabled && initial.switchGuard ? stoppedSwitch(store,plan) : undefined;
    const observedStates=new Map(stored.events.filter(event=>event.kind==='observed')
      .map(event=>[event.index,event.stateSHA256]));
    const reads = await readPool(intents.map(event => async () => {
      // Reconstruct from the journal's preceding proof. Never use a fresh
      // baseline to explain a historical write after an interrupted plan.
      const prior=event.index===0 ? (recovery?.events[1].stateSHA256??initial?.switchGuard?.stateSHA256??plan.initialStateSHA256)
        : observedStates.get(event.index-1);
      const item=resolvePlanItem(queue[event.index],prior);
      if(plan.version===2 || item.args.switchGuard)insist(same(item.args,event.args),'PLAN_JOURNAL_CORRUPT');
      const value = await call('reconcile_operation', {requestId: item.args.requestId});
      // Status is deliberately conservative about a current global interlock.
      // It never relaxes the execution gate or infers current flags from history.
      insist(!object(value?.interlock), 'CURRENT_INTERLOCK_OBSERVED');
      verifiedReceipt(value,{...item,reviewedCounts:event.reviewedCounts},value.completion,prior);
      if(item.args.switchGuard && observedStates.has(event.index))
        insist(observedStates.get(event.index)===value.completion.stateSHA256,'OWNER_SWITCH_CHAIN_CHANGED');
      if(plan.version===2 && observedStates.has(event.index))
        insist(observedStates.get(event.index)===value.completion.stateSHA256,'TRACKED_BATCH_RECEIPT_STATE_CHANGED');
      return plan.version===2 ? {prior,attempt:value.attempt,completion:value.completion} : {adapterReceiptVerified: true};
    }), 4);
    if(plan.version===2) {
      // Parallel reads finish out of order. Judge their state and time
      // transitions in the original journal order, never in arrival order.
      const previous=history?.tracked??[];
      for(const row of reads) {
        if(row.error)continue;
        try {
          requireTrackedChain(row.value,previous);
          previous.push({priorState:row.value.prior,acknowledgement:row.value.completion});
        } catch(error) {row.error=errorCode(error);}
      }
    }
    const byIndex = new Map(intents.map((event, n) => [event.index, reads[n]]));
    const steps = queue.map((item, index) => {
      const observed = byIndex.get(index);
      return {index, operation: item.operation, requestId: item.args.requestId,
        state: !observed ? 'intent_not_recorded' : observed.error ? 'uncertain' : 'adapter_completed',
        remoteChecked: !!observed, ...(observed?.error ? {code: observed.error} : {})};
    });
    let journalAdvanced = false, journalIssue;
    try {
      const after = synchronousJournal(store.read(planId));
      insist(after !== null && same(after.plan, stored.plan), 'PLAN_JOURNAL_CHANGED');
      history?.verifyRecovery();
      journalAdvanced = !same(after.events, stored.events) || (!!recovery && !same(recovery,stoppedSwitch(store,plan)));
    } catch (error) {journalIssue = errorCode(error);}
    return {...base, journalObserved: true, journalState: stored.state,
      ...(stored.terminal?.status==='stopped'?{journalStopCode:stored.terminal.code}:{}),
      journalAdvanced, ...(journalIssue ? {journalIssue} : {}),
      status: !journalAdvanced && !journalIssue && steps.every(step => step.state === 'adapter_completed') ? 'completed' : 'partial',
      steps, instruction: 'Historical exact receipts only. An intent without verified completion remains uncertain. Do not resubmit this plan, clear locks or generate replacement request IDs. Independently verify current state and disk deployment.'};
  } catch (error) {return {...base, status: 'partial', code: errorCode(error), journalUsable: false};}
}

async function readPlan(filename) {
  const bytes = await readStableInputFile(filename, {message: 'INVALID_PLAN_FILE', sizeMessage: 'PLAN_FILE_TOO_LARGE'});
  try { return strictJSON.parseStrictJSON(bytes, {maxBytes: 1024 * 1024}); }
  catch { throw new Error('INVALID_PLAN_FILE'); }
}

function makeCancellableRead(signal) {
  // A read may still be obtaining its credential or draining a response at
  // the deadline. The CLI must stop waiting just like an MCP inspection.
  return createToolCaller((method, params) => cancellableRead(remote, method, params, signal));
}

const usage = ['session.mjs inspect [--diagnostics]', 'session.mjs plan FILE [--apply]',
  'session.mjs plan-status FULL_PLAN_ID', 'session.mjs plan-remaining FULL_PLAN_ID'];

export async function main(argv = process.argv.slice(2), {call, read = readPlan, journal, interrupts, transport = remote,
  makeRead = call === undefined ? makeCancellableRead : undefined,
  output = value => process.stdout.write(JSON.stringify(value) + '\n')} = {}) {
  if (argv.length === 1 && argv[0] === '--help') {
    output({status: 'help', usage,
      inspect: 'Read Vortex. Add --diagnostics for recorded conflicts and collection status.',
      plan: 'Validate offline by default. Only use --apply with authorization.',
      history: 'Use the original full plan ID for status or to review untouched steps of a stopped version 2 batch.',
      exit: '0 for success or a remaining plan ready for review, 1 for partial or stopped results and invalid usage.'});
    return 0;
  }
  const toolCall = call ?? createToolCaller();
  const applying = argv.length === 3 && argv[0] === 'plan' && argv[2] === '--apply';
  const controller = applying && interrupts ? new AbortController() : undefined;
  const onInterrupt = () => controller.abort();
  // Keep the handler through settlement. Another Ctrl+C must not drop the
  // original in-flight response or abandon its reconciliation.
  if (controller) interrupts.on('SIGINT', onInterrupt);
  let result;
  try {
    if (argv[0] === 'inspect' && (argv.length === 1 || argv.length === 2 && argv[1] === '--diagnostics')) {
      const inspect = call => inspectSession({call, diagnostics: argv[1] === '--diagnostics'});
      result = await (makeRead ? withTransportDeadline(undefined, signal => inspect(makeRead(signal))) : inspect(toolCall));
    } else if ((argv.length === 2 || applying) && argv[0] === 'plan') {
      const plan=await read(argv[1]);
      if(applying && (plan?.version===2 || hasSwitchGuard(plan)) && call===undefined) {
        // Use the same writer capability check as stdio before the journal
        // is created. A partial adapter cannot start a batch or switch.
        const reply=await clientRemote('tools/call',{name:'run_mod_plan',arguments:{plan,apply:true}},transport,
          {signal:controller?.signal,journal});
        // The local client marks stopped plans as errors but also reports
        // their exact plan ID, completed prefix and reconciliation.
        insist(object(reply.structuredContent),'INVALID_TOOL_RESPONSE');
        result=reply.structuredContent;
      } else result = await runPlan(plan, {apply: applying, call: toolCall,
        read: controller && makeRead ? makeRead(controller.signal) : undefined, journal, signal: controller?.signal});
    }
    else if (argv.length===2 && argv[0]==='plan-remaining') {
      if (call) result=await reviewTrackedRemainder(argv[1],{call,journal});
      else {
        const reply=await clientRemote('tools/call',{name:'inspect_mod_plan',
          arguments:{planId:argv[1],reviewRemaining:true}},transport,{journal});
        insist(object(reply.structuredContent),'INVALID_TOOL_RESPONSE');
        result=reply.structuredContent;
      }
    }
    else if (argv.length === 2 && argv[0] === 'plan-status') result = await inspectPlan(argv[1], {call: toolCall, journal});
    else result = {status: 'stopped', code: 'USAGE_INSPECT_OR_PLAN_FILE_OPTIONAL_APPLY', usage, diskDeploymentVerified: false};
  } catch (error) { result = {status: 'stopped', code: errorCode(error), diskDeploymentVerified: false}; }
  finally { if (controller) interrupts.off('SIGINT', onInterrupt); }
  output(result);
  if (argv[0]==='plan-remaining') return result.status==='review_required' ? 0 : 1;
  return ['ok', 'validated', 'completed'].includes(result.status) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  // The bridge imports this module to validate local-install replies.
  // Let module evaluation finish before waiting for the CLI result.
  process.exitCode = 1;
  void main(process.argv.slice(2), {interrupts: process}).then(code => { process.exitCode = code; });
}
