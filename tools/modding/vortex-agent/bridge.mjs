#!/usr/bin/env node
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import jinguji from './tracked-jinguji.cjs';
import {proveTrackedPayload212} from './tracked-native-payload.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import credential from './credential.cjs';
import {RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL, INSPECT_PLAN_TOOL, RUN_COLLECTION_WIZARD_TOOL} from './plan-tool.mjs';
import diagnostics from './install-diagnostics.cjs';
import {hasSwitchGuard} from './plan-contract.mjs';
import strictJSON from './strict-json.cjs';
import receipts from './receipts.cjs';
// A connected stdio client may outlive its release tree. Bind all local tools
// before initialization. Session and bridge use each other's bindings only at call time.
import {validateLocalInstallAcknowledgement, inspectSession, createToolCaller, validatePlan, runPlan, preflightPlan, inspectPlan} from './session.mjs';
import {findCollectionDownloads} from './collection-downloads.mjs';
import {runCollectionWizard} from './collection-wizard-runner.mjs';
export const ENDPOINT = 'http://127.0.0.1:3701/mcp';
const RESTART_GUIDANCE = 'Authorized close/restart: read docs/AUTHORIZED-RESTART.md in the maintained Vortex Nexus Modding MCP checkout. MainWindowHandle=0 does not rule out hidden windows. Use the reviewed native WM_CLOSE route scoped to the exact main PID/generation, executable/source pins, stopped game, pending-operation and updater guards; verify all Vortex processes exit. Never force-kill. A missing MCP shutdown tool alone does not require manual closure.';
const discoveryGuidance = new Map([
  ['health', RESTART_GUIDANCE],
  ['read_deployment_automation', 'pendingDeployment reads persistent.deployment.needToDeploy for the game. With auto-deploy off, pendingDeployment=true and idle=true can coexist while changes await manual deployment.'],
  ['read_native_host_activity', 'activity.deploymentPending tracks the session activity deployment_pending. Even when false, read_deployment_automation.pendingDeployment can be true if changes still need deployment.'],
]);
function maintainedToolMetadata(tool) {
  const guidance = discoveryGuidance.get(tool.name);
  if (!guidance) return tool;
  const description = typeof tool.description === 'string' ? tool.description : '';
  return description.includes(guidance) ? tool : {...tool,
    description: [description, guidance].filter(Boolean).join(' ')};
}

const MAX_REQUEST_BYTES = 1024 * 1024;
const EMPTY_BYTES = Buffer.alloc(0);
class ByteAccumulator {
  #storage = EMPTY_BYTES;
  #length = 0;
  #limit;

  constructor(limit) { this.#limit = limit; }
  get length() { return this.#length; }
  append(fragment) {
    if (!fragment.byteLength) return;
    const length = this.#length + fragment.byteLength;
    if (length > this.#limit) throw new RangeError('MCP byte accumulation limit exceeded');
    if (length > this.#storage.length) {
      const capacity = Math.min(this.#limit, Math.max(256, length, this.#storage.length * 2));
      const storage = Buffer.allocUnsafe(capacity);
      this.#storage.copy(storage, 0, 0, this.#length);
      this.#storage = storage;
    }
    this.#storage.set(fragment, this.#length);
    this.#length = length;
  }
  view() { return this.#storage.subarray(0, this.#length); }
  reset() {
    this.#length = 0;
    // Keep a small buffer for normal traffic without retaining a peak-sized one.
    if (this.#storage.length > 64 * 1024) this.#storage = EMPTY_BYTES;
  }
}
function parse(input, maxBytes = MAX_RESPONSE_BYTES) {
  try { return strictJSON.parseStrictJSON(typeof input === 'string' ? Buffer.from(input) : input, {maxBytes}); }
  catch { throw new Error('Invalid MCP JSON payload'); }
}
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
function cancelBody(body) { if (body) void body.cancel().catch(() => {}); }
function releaseReader(reader) { cancelBody(reader); reader.releaseLock(); }
export async function* boundedLines(input, max = MAX_REQUEST_BYTES) {
  const pending = new ByteAccumulator(max);
  let dropping = false;
  const decode = data => { try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return null; } };
  for await (const chunk of input) {
    const data = Buffer.from(chunk); let start = 0;
    while (start < data.length) {
      const newline = data.indexOf(10, start), end = newline < 0 ? data.length : newline;
      const fragment = data.subarray(start, end);
      if (!dropping) {
        if (pending.length + fragment.length > max) { pending.reset(); dropping = true; }
        else if (newline < 0 || pending.length) pending.append(fragment);
      }
      if (newline < 0) break;
      const line = dropping ? null : decode(pending.length ? pending.view() : fragment)?.replace(/\r$/, '') ?? null;
      pending.reset(); dropping = false; start = newline + 1;
      yield line;
    }
  }
  if (dropping) yield null;
  else if (pending.length) yield decode(pending.view());
}
const UNAVAILABLE = 'Vortex MCP unavailable or timed out. Start Vortex with the audited vortex-agent extension, verify port 3701 ownership; inspect receipts before retrying a write.';
const LOCAL_INSTALL_TRANSPORT_LOST = 'Vortex local archive transport lost or timed out. Native work may continue. Reconcile the original requestId with reconcile_operation; do not retry install_local_archive.';
class UnusableResponse extends Error {
  constructor(message = 'Invalid Vortex MCP response') { super(message); }
}
function isLocalArchiveInstall(method, params) {
  return method === 'tools/call' && params?.name === 'install_local_archive';
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function requireToolInventory(result) {
  if (!isObject(result) || !Array.isArray(result.tools)
    || result.tools.some(tool => !isObject(tool) || typeof tool.name !== 'string' || tool.name.length === 0)
    || (result.nextCursor !== undefined && typeof result.nextCursor !== 'string'))
    throw new Error('Invalid Vortex tool inventory');
}
// The stock adapter advertises a complete inventory in one response. A
// continuation cannot establish that the matching tool is unique.
function trackedTool(inventory,name) {
  if (inventory.nextCursor!==undefined) return;
  const matches=inventory.tools.filter(tool=>tool.name===name);
  if (matches.length===1) return matches[0];
}

export function supportsUnclaimedOriginal(inventory) {
  requireToolInventory(inventory);
  const tool=trackedTool(inventory,'read_tracked_nexus_original');
  const flag=tool?.inputSchema?.properties?.requireUnclaimed;
  return isObject(flag) && Object.keys(flag).every(key=>['type','const','enum','description','title'].includes(key))
    && (flag.type===undefined || flag.type==='boolean')
    && (Object.hasOwn(flag,'const') || Object.hasOwn(flag,'enum'))
    && (!Object.hasOwn(flag,'const') || flag.const===true)
    && (!Object.hasOwn(flag,'enum') || isDeepStrictEqual(flag.enum,[true]));
}

const PATH_PINS={gamePath:'string',stagingPath:'string',downloadPath:'string'};
const CONTEXT_PINS={gameId:'string',profileId:'string',...PATH_PINS,filesystemIds:'object'};
const SOURCE_PINS={downloadId:'string',nexusModId:'integer',nexusFileId:'integer',size:'integer',sha256:'string'};
const TRACKED_PINS={...CONTEXT_PINS,...SOURCE_PINS};
const TRACKED_WRITE_PINS={...TRACKED_PINS,modId:'string',requestId:'string',reviewSHA256:'string'};
const TRACKED_BATCH_READ='read_tracked_nexus_batch_plan';
const {TRACKED_ARCHIVES}=receipts;
const trackedWrite = (method,params) => method==='tools/call' && TRACKED_ARCHIVES.find(route=>route.install===params?.name);

function matchesPins(schema,pins) {
  const keys=Object.keys(pins);
  return schema?.type==='object' && schema.additionalProperties===false && isObject(schema.properties)
    && Array.isArray(schema.required) && schema.required.length===keys.length
    && Object.keys(schema.properties).length===keys.length
    && keys.every(key=>schema.required.includes(key) && schema.properties[key]?.type===pins[key]);
}

function supportsTrackedArchive(inventory,route,write) {
  requireToolInventory(inventory);
  const matches=(name,mutation,pins)=>{
    const tool=trackedTool(inventory,name), schema=tool?.inputSchema;
    return tool?.annotations?.readOnlyHint===!mutation && tool.annotations.destructiveHint===mutation
      && matchesPins(schema,pins) && matchesPins(schema.properties.filesystemIds,PATH_PINS)
      && schema.properties.gameId.const==='cyberpunk2077';
  };
  return matches(route.plan,false,TRACKED_PINS) && (!write || matches(route.install,true,TRACKED_WRITE_PINS));
}

const SWITCH_READ='read_installed_switch_plan';
function supportsSwitch(inventory) {
  requireToolInventory(inventory);
  const review=trackedTool(inventory,SWITCH_READ),write=trackedTool(inventory,'set_mods_enabled');
  const input=review?.inputSchema, fields=input?.properties, guard=write?.inputSchema?.properties?.switchGuard;
  const pins={stateSHA256:'string',lifecycleSHA256:'string',manifestSHA256:'string',filesSHA256:'string'};
  return review?.annotations?.readOnlyHint===true && review.annotations.destructiveHint===false
    && input.additionalProperties===false && ['context','pairs','requestPrefix'].every(k=>input.required?.includes(k))
    && input.required.length===3 && matchesPins(fields?.context,CONTEXT_PINS)
    && fields.context.properties.gameId.const==='cyberpunk2077' && matchesPins(fields.context.properties.filesystemIds,PATH_PINS)
    && isDeepStrictEqual(fields.recovery?.enum,['restore','recover'])
    && write?.annotations?.readOnlyHint===false && write.annotations.destructiveHint===true
    && write.inputSchema.additionalProperties===false
    && matchesPins(guard,{...pins,requestPrefix:'string',pairs:'array'})
    && [guard.properties,fields].every(s=>s.pairs?.minItems===1 && s.pairs.maxItems===10
      && matchesPins(s.pairs.items,{priorId:'string',nextId:'string'}) && s.requestPrefix?.pattern==='^[a-z0-9_-]{8,65}$')
    && Object.keys(pins).every(k=>guard.properties[k].pattern==='^[a-f0-9]{64}$')
    && ['previousStateSHA256','stateSHA256'].every(k=>write.outputSchema?.properties?.[k]?.pattern==='^[a-f0-9]{64}$');
}

function supportsTrackedBatch(inventory,withWriters) {
  requireToolInventory(inventory);
  const tool=trackedTool(inventory,TRACKED_BATCH_READ);
  const schema=tool?.inputSchema, {context,sources}=schema?.properties??{};
  if (tool?.annotations?.readOnlyHint!==true || tool.annotations.destructiveHint!==false
    || !matchesPins(schema,{context:'object',sources:'array'}) || !matchesPins(context,CONTEXT_PINS)
    || context.properties.gameId.const!=='cyberpunk2077' || !matchesPins(context.properties.filesystemIds,PATH_PINS)
    || sources.minItems!==2 || sources.maxItems!==8
    || !matchesPins(sources.items,{...SOURCE_PINS,operation:'string',requestId:'string'})
    || sources.items.properties.size.maximum!==64*1024**2 || sources.items.properties.sha256.pattern!=='^[a-f0-9]{64}$'
    || !isDeepStrictEqual(sources.items.properties.operation.enum,TRACKED_ARCHIVES.map(route=>route.install))) return false;
  // A v2 plan may advance only from the state observed by the previous
  // writer. Older single-install acknowledgements don't attest that state.
  return !withWriters || TRACKED_ARCHIVES.every(route=>{
    const fields=trackedTool(inventory,route.install)?.outputSchema?.properties;
    return supportsTrackedArchive(inventory,route,true) && ['stateSHA256','archiveGenerationSHA256'].every(key=>
      fields?.[key]?.type==='string' && fields[key].pattern==='^[a-f0-9]{64}$');
  });
}

const isToolResult = value => isObject(value) && Array.isArray(value.content)
  && (!Object.hasOwn(value, 'isError') || typeof value.isError === 'boolean');
function requireHealth(result) {
  if (isToolResult(result) && !result.isError) {
    const texts = result.content.filter(item => item?.type === 'text');
    if (texts.length === 1 && typeof texts[0].text === 'string') {
      let info;
      try { info = parse(texts[0].text); } catch { /* Report a stable handshake diagnostic below. */ }
      if (isObject(info) && info.protocol === 'vortex-agent/1'
        && (!Object.hasOwn(result, 'structuredContent') || isDeepStrictEqual(info, result.structuredContent))) return;
    }
  }
  throw new Error('Wrong server on port 3701: vortex-agent/1 health required');
}
const INSTALL_ERROR_ACTION = 'Re-read health/context, inspect external receipts and Vortex UI/log privately. Never blindly retry a mutation.';
function isInstallInputRefusal(result, name) {
  const prefix = 'Input validation error: Invalid arguments for tool ' + name + ': ';
  // SDK2 wraps its pre-handler Zod refusal in a text tool error. Its distinct
  // post-handler output-validation and runtime errors must still reconcile.
  const text = result?.content?.[0];
  return isObject(result) && result.isError === true && !Object.hasOwn(result, 'structuredContent')
    && Array.isArray(result.content) && result.content.length === 1 && text?.type === 'text'
    && typeof text.text === 'string' && text.text.startsWith(prefix)
    && text.text.length > prefix.length;
}
async function isInstallResult(result, args, tracked) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  const { content, structuredContent, isError } = result;
  if (!Array.isArray(content) || content.length !== 1) return false;
  const [text] = content;
  if (text?.type !== 'text' || typeof text.text !== 'string' || !text.text.length) return false;
  const parsed = parse(text.text);
  if (!isObject(parsed) || Object.hasOwn(parsed, 'installDiagnostics')
    && !diagnostics.validInstallDiagnostics(parsed.installDiagnostics)) return false;
  if (isError === true) {
    return !Object.hasOwn(result, 'structuredContent')
      && Object.keys(parsed).every(key => ['error', 'action', 'installDiagnostics'].includes(key))
      && typeof parsed.error === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(parsed.error)
      && (!Object.hasOwn(parsed, 'action') || parsed.action === INSTALL_ERROR_ACTION);
  }
  if ((isError !== undefined && isError !== false) || !isObject(structuredContent)
    || !isDeepStrictEqual(structuredContent, parsed)) return false;
  if (tracked) return tracked.accepts(structuredContent,args);
  validateLocalInstallAcknowledgement(structuredContent, args);
  return true;
}
// A transport timeout is not a failed installation. Recover only the normal
// acknowledgement from a fresh matching terminal receipt and current disabled
// owner. Never retry the installation or return private receipt fields.
const transportBudget = 300000;
async function lateInstallResult(args, dispatchedAt, started, fetcher, tokenProvider, readSignal) {
  const remaining = Math.min(5000, Math.floor(transportBudget - (performance.now() - started)));
  if (remaining <= 0 || !receipts.validParameters(args, 'install_local_archive')) return;
  const deadline = AbortSignal.timeout(remaining);
  const signal = readSignal ? AbortSignal.any([deadline, readSignal]) : deadline;
  const transport = (method, params) => remoteRequest(method, params, fetcher, tokenProvider, () => {}, signal);
  const call = createToolCaller((method, params) => cancellableRead(transport, method, params, signal));
  const observe = () => call('reconcile_operation', {requestId: args.requestId});
  let result = await observe();
  const first = result.attempt;
  // Only wait on the exact in-progress request. A foreign lock, malformed
  // record, stale request or failure must remain visible for reconciliation.
  for (const ms of [150,350,750,1500]) {
    if (result.interlock === null) break;
    const committed = result.completion !== null;
    if (result.protocol !== 'vortex-agent/1' || result.terminalOperationVerified !== committed
      || result.adapterTerminalReceiptObserved !== committed || result.incompleteCompletionObserved !== false
      || (committed && (!receipts.validCompletion(result.completion,first) || Date.parse(result.completion.at)>Date.now()))
      || result.interlockCleared !== false || !isDeepStrictEqual(result.receiptIssues, [])
      || result.failure !== null || !receipts.validAttempt(first) || first.operation !== 'install_local_archive'
      || Date.parse(first.at) <= dispatchedAt || Date.parse(first.at) > Date.now()
      || !isDeepStrictEqual(first.parameters,args) || !isDeepStrictEqual(result.attempt,first)
      || !isDeepStrictEqual(result.interlock,first)) return;
    await delay(ms,undefined,{signal});
    const next = await observe();
    if (committed && !isDeepStrictEqual(result.completion,next.completion)) return;
    result = next;
  }
  const {attempt, completion} = result;
  if (!isDeepStrictEqual(attempt,first)) return;
  if (result.protocol !== 'vortex-agent/1' || result.terminalOperationVerified !== true
    || result.adapterTerminalReceiptObserved !== true || result.incompleteCompletionObserved !== false
    || !isDeepStrictEqual(result.receiptIssues, []) || result.failure !== null || result.interlock !== null
    || result.interlockCleared !== false || attempt?.operation !== 'install_local_archive'
    || !isDeepStrictEqual(attempt.parameters, args) || !receipts.validCompletion(completion, attempt)
    || Date.parse(attempt.at) <= dispatchedAt || Date.parse(completion.at) > Date.now()
    || !isDeepStrictEqual(result.localInstall, {modId: completion.modId, installed: true, enabled: false,
      downloadId: completion.downloadId, replayAllowed: false})
    || !isDeepStrictEqual(result.download, [{id:completion.downloadId, state:'finished', terminalObserved:true}])) return;
  const {receiptVersion, gameId, profileId, at, ...ack} = completion;
  validateLocalInstallAcknowledgement(ack, args);
  const health = await call('health',{});
  if (health?.protocol !== 'vortex-agent/1'
    || !['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds']
      .every(key => isDeepStrictEqual(health[key],args[key]))) return;
  signal.throwIfAborted();
  return localToolResult(ack);
}
export async function remote(method, params = {}, fetcher = fetch, tokenProvider = credential.readToken, readSignal) {
  let dispatched = false;
  const started = performance.now();
  let dispatchedAt;
  const tracked = trackedWrite(method,params);
  if (tracked || isLocalArchiveInstall(method, params)) params = structuredClone(params);
  try { return await remoteRequest(method, params, fetcher, tokenProvider, () => {
    dispatched = true;
    dispatchedAt = Date.now();
  }, readSignal); }
  catch (error) {
    if (dispatched && tracked && (error?.message===UNAVAILABLE || error instanceof UnusableResponse))
      throw new Error('Tracked '+tracked.format+' result uncertain. Call reconcile_operation with the original requestId. Do not retry '+tracked.install+'.');
    if (dispatched && isLocalArchiveInstall(method, params)
      && (error?.message === UNAVAILABLE || error instanceof UnusableResponse)) {
      try {
        const result = await lateInstallResult(params.arguments, dispatchedAt, started, fetcher, tokenProvider, readSignal);
        if (result) return result;
      } catch { /* A missing, contradictory or late read cannot resolve uncertainty. */ }
      throw new Error(LOCAL_INSTALL_TRANSPORT_LOST);
    }
    if (error instanceof UnusableResponse) throw new Error(error.message);
    throw error;
  }
}
async function remoteRequest(method, params, fetcher, tokenProvider, onDispatch, readSignal) {
  const trackedInstall = trackedWrite(method,params);
  if (method === 'tools/call' && params.name === 'install_download') {
    throw new Error('Native installation is unsupported by this adapter. Use the inspected native workflow in vortex-mod-lifecycle; do not retry install_download.');
  }
  readSignal?.throwIfAborted();
  let response;
  let token;
  try { token = await tokenProvider(); }
  catch { throw new Error('Vortex Agent credential unavailable. Run node "' + fileURLToPath(new URL('./credential.cjs', import.meta.url)) + '" --initialize once as the Windows user running Vortex.'); }
  readSignal?.throwIfAborted();
  try {
    const deadline = AbortSignal.timeout(transportBudget);
    const request = { method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: readSignal ? AbortSignal.any([deadline, readSignal]) : deadline };
    // HTTP abort ends this transport only; it never cancels or replays native work.
    onDispatch(); response = await fetcher(ENDPOINT, request);
  }
  catch { throw new Error(UNAVAILABLE); }
  if (!response.ok) {
    cancelBody(response.body);
    // An HTTP server failure does not establish whether the install handler ran.
    if ((isLocalArchiveInstall(method, params) || trackedInstall) && response.status >= 500 && response.status <= 599)
      throw new UnusableResponse();
    throw new Error(response.status === 401 ? 'Vortex MCP authentication failed. Run credential.cjs --initialize once as the same Windows user as Vortex, then verify extension and credential ownership.' : `Vortex MCP HTTP ${response.status}; verify the adapted extension and port ownership.`);
  }
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) { cancelBody(response.body); throw new UnusableResponse('MCP response too large'); }
  if (!response.body) throw new UnusableResponse();
  let message;
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType === 'text/event-stream') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const lineBuffer = new ByteAccumulator(MAX_RESPONSE_BYTES), dataBuffer = new ByteAccumulator(MAX_RESPONSE_BYTES);
    const separator = Buffer.from('\n');
    let hasData = false, skipLF = false, firstLine = true, bytes = 0;
    try {
      while (!message) {
        const { value, done } = await reader.read();
        if (done) break;
        let start = 0;
        // Parse line boundaries before decoding so bytes after a complete reply
        // cannot change its result just because they arrived in the same read.
        for (let end = 0; end < value.length; end++) {
          if (++bytes > MAX_RESPONSE_BYTES) throw new UnusableResponse('MCP response too large');
          const byte = value[end];
          if (skipLF) {
            skipLF = false;
            if (byte === 10) { start = end + 1; continue; }
          }
          if (byte !== 13 && byte !== 10) continue;
          const fragment = value.subarray(start, end);
          let line;
          if (lineBuffer.length) {
            lineBuffer.append(fragment);
            line = decoder.decode(lineBuffer.view());
            lineBuffer.reset();
          } else line = decoder.decode(fragment);
          if (firstLine) { line = line.replace(/^\uFEFF/, ''); firstLine = false; }
          start = end + 1; skipLF = byte === 13;
          if (line.startsWith('data:')) {
            if (hasData) dataBuffer.append(separator);
            dataBuffer.append(Buffer.from(line.slice(5).trimStart()));
            hasData = true;
          } else if (!line && hasData) {
            hasData = false;
            if (dataBuffer.length) {
              const candidate = parse(dataBuffer.view());
              dataBuffer.reset();
              if (candidate?.id === 1) {
                message = candidate;
                break;
              }
            }
          }
        }
        if (!message && start < value.length) lineBuffer.append(value.subarray(start));
      }
    } catch (error) {
      throw error instanceof UnusableResponse ? error : new UnusableResponse();
    } finally { releaseReader(reader); }
  } else {
    const reader = response.body.getReader(), body = new ByteAccumulator(MAX_RESPONSE_BYTES);
    try {
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        if (body.length + value.byteLength > MAX_RESPONSE_BYTES) throw new UnusableResponse('MCP response too large');
        body.append(value);
      }
      message = parse(body.view());
    } catch (error) {
      throw error instanceof UnusableResponse ? error : new UnusableResponse();
    } finally { releaseReader(reader); }
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)
    || message.jsonrpc !== '2.0' || message.id !== 1) throw new UnusableResponse();
  if (Object.hasOwn(message, 'result') === Object.hasOwn(message, 'error')) throw new UnusableResponse();
  if (Object.hasOwn(message, 'error') && (!message.error || typeof message.error !== 'object' || Array.isArray(message.error)))
    throw new UnusableResponse();
  const localInstall = isLocalArchiveInstall(method, params);
  if (message.error) {
    // Only protocol-level parsing, routing and input refusals prove the tool was never invoked.
    if ((localInstall || trackedInstall) && (![-32700, -32600, -32601, -32602].includes(message.error.code)
      || typeof message.error.message !== 'string')) throw new UnusableResponse();
    throw new Error('Vortex MCP rejected the request; verify tool arguments and adapted protocol.');
  }
  if (localInstall || trackedInstall) {
    if (isInstallInputRefusal(message.result,params.name)) {
      const error=trackedInstall?'INVALID_TRACKED_'+trackedInstall.format+'_ARGUMENTS':'INVALID_LOCAL_INSTALL_ARGUMENTS';
      return {isError:true,content:[{type:'text',text:JSON.stringify({error})}]};
    }
    try {
      if (!await isInstallResult(message.result, params.arguments, trackedInstall)) throw new UnusableResponse();
    } catch { throw new UnusableResponse(); }
  }
  if (method === 'tools/list') {
    requireToolInventory(message.result);
    return { ...message.result, tools: message.result.tools.filter(tool => tool.name !== 'install_download').map(maintainedToolMetadata) };
  }
  return message.result;
}
const INSPECT_TOOL = {
  name: 'inspect_session',
  description: 'Read the active Vortex context, mods, downloads, dialogs and external changes in one bounded call. Optional diagnostics add native conflicts and collection observations. Partial results expose errors and limits; this is not deployment or gameplay proof.',
  inputSchema: {type: 'object', properties: {diagnostics: {type: 'boolean', default: false}}, additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};
const COLLECTION_DOWNLOADS_TOOL = {
  name: 'find_collection_downloads',
  description: 'Match up to 100 Nexus mod/file pairs against tracked downloads for the expected active game in one compact read. Reports finished/active/paused/failed candidates, duplicates, unknown identities and capped/partial observations. Metadata only: does not verify archive bytes or authorize downloading/installing.',
  inputSchema: {type: 'object', required: ['gameId', 'files'], additionalProperties: false, properties: {
    gameId: {type: 'string', pattern: '^[a-z0-9_-]{1,200}$'},
    files: {type: 'array', minItems: 1, maxItems: 100, items: {type: 'object', additionalProperties: false,
      required: ['nexusModId', 'nexusFileId'], properties: {
        nexusModId: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
        nexusFileId: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
      }}},
  }},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};
const LOCAL_TOOLS = [INSPECT_TOOL, COLLECTION_DOWNLOADS_TOOL, RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL, INSPECT_PLAN_TOOL, RUN_COLLECTION_WIZARD_TOOL];
function localToolResult(result) {
  return {content: [{type: 'text', text: JSON.stringify(result)}], structuredContent: result, ...(['partial', 'stopped'].includes(result.status) ? {isError: true} : {})};
}

// Only known observational calls may drop their response after dispatch.
// Mutations still settle through the original response or durable receipts.
const CANCELLABLE_READS = new Set([
  INSPECT_TOOL.name, COLLECTION_DOWNLOADS_TOOL.name, PREFLIGHT_PLAN_TOOL.name, INSPECT_PLAN_TOOL.name,
  'health', 'read_local_install_readiness', 'read_native_preflight', 'read_native_host_activity',
  'read_inventory_page', 'reconcile_operation', 'list_profiles', 'list_mods', 'list_downloads', 'list_mod_rules',
  'find_mod_dependents', 'read_mod_lifecycle', 'read_mod_record_fingerprints', 'assess_installed_candidates',
  'list_file_conflicts', 'list_known_mod_conflicts', 'list_unsolved_conflicts', 'read_collection_health',
  'read_collection_release_state', 'diagnose_collection_install', 'wait_for_collection_activity',
  'read_collection_wizard', 'read_profile_clone_readiness', 'read_deployment_automation',
  'read_private_collection_patch_readiness', 'read_private_collection_start',
  'read_collection_update_prompt', 'read_collection_dialog', 'read_private_collection_dialog',
  'read_download_retirement_readiness', 'read_private_collection_install_specs',
  'read_tracked_nexus_original', 'read_tracked_nexus_install_readiness', TRACKED_BATCH_READ, ...TRACKED_ARCHIVES.map(route=>route.plan), SWITCH_READ, 'read_reviewed_after_rule',
  'list_dialogs', 'read_native_dialog', 'read_native_dialog_operation', 'list_external_changes',
]);
async function cancellableRead(transport, method, params, signal) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
  });
  try {
    const request = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return transport === remote ? remote(method, params, undefined, undefined, signal) : transport(method, params);
    });
    return await Promise.race([request, cancelled]);
  } finally { signal.removeEventListener('abort', abort); }
}

// RAR5 decoding belongs in the maintained Windows client. The renderer
// verifies Vortex state and the original archive before and after the read.
let checkingRar = false;
async function jingujiReadiness(input, read, signal) {
  const failed = error => ({isError:true,content:[{type:'text',text:JSON.stringify({error})}]});
  if (checkingRar) return failed('TRACKED_RAR5_REVIEW_BUSY');
  checkingRar = true;
  let phase = 'INPUT';
  try {
    const args = structuredClone(input);
    const insist = value => { if (!value) throw Error('TRACKED_RAR5_REVIEW_FAILED'); };
    const root = args.downloadPath;
    insist(process.platform === 'win32' && jinguji.matches(args) && typeof root === 'string'
      && /^[A-Za-z]:\\/.test(root) && path.resolve(root) === root
      && typeof args.downloadId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(args.downloadId));
    const source = path.join(root,jinguji.filename);
    const call = createToolCaller(read);
    const observe = async () => {
      signal?.throwIfAborted();
      phase = 'HOST';
      const host = structuredClone(await call('read_tracked_nexus_install_readiness',structuredClone(args)));
      phase = 'RESPONSE';
      insist(host.clientPayloadCheckRequired === true && host.archiveSha256Verified === true
        && host.archivePayloadVerified === false && host.payloadFilesVerified === 0 && host.archiveCRCVerified === false
        && host.stockHostVerified === true && host.nativeInstallSupported === false && host.effectsAllowed === false
        && host.downloadId === args.downloadId && host.sha256 === args.sha256
        && typeof host.alreadyAssociated === 'boolean'
        && Number.isSafeInteger(host.previousProviderCandidates) && host.previousProviderCandidates >= 0
        && Number.isSafeInteger(host.otherProfilesUsingPrevious) && host.otherProfilesUsingPrevious >= 0);
      phase = 'GENERATION';
      const dir = await fs.lstat(root,{bigint:true});
      insist(dir.isDirectory() && !dir.isSymbolicLink() && path.relative(root,await fs.realpath(root)) === ''
        && dir.dev+':'+dir.ino === args.filesystemIds.downloadPath);
      const file = await fs.lstat(source,{bigint:true});
      insist(file.isFile() && file.nlink === 1n && file.ino > 0n && file.size === BigInt(args.size)
        && createHash('sha256').update([file.dev,file.ino,file.size,file.mtimeNs,file.ctimeNs].join(':')).digest('hex')
          === host.archiveGenerationSHA256);
      signal?.throwIfAborted();
      return host;
    };
    const first = await observe();
    phase = 'DECODER';
    const proof = await proveTrackedPayload212(source,{format:'rar5',bytes:args.size,sha256:args.sha256},jinguji.members,signal);
    insist(proof.archivePayloadVerified === true && proof.files.length === 2);
    const last = await observe();
    phase = 'STATE_CHANGED';
    insist(isDeepStrictEqual(first,last));
    return localToolResult({archiveSha256Verified:true,archivePayloadVerified:true,
      archiveCRCVerified:proof.files.every(file=>file.crc32!==null),payloadFilesVerified:proof.files.length,
      previousProviderCandidates:first.previousProviderCandidates,otherProfilesUsingPrevious:first.otherProfilesUsingPrevious,
      alreadyAssociated:first.alreadyAssociated,stockHostVerified:true,clientPayloadCheckRequired:false,
      nativeInstallSupported:false,effectsAllowed:false});
  } catch (error) {
    signal?.throwIfAborted();
    if (phase === 'HOST' && ['TRACKED_NEXUS_RAR5_HOST','TRACKED_NEXUS_RAR5_CHANGED','TRACKED_NEXUS_ZIP_REQUIRED',
      'STALE_ACTIVE_CONTEXT','PROFILE_TRANSITION_PENDING','PATH_PIN_MISMATCH','PACKAGE_PIN_MISMATCH',
      'TRACKED_NEXUS_DOWNLOAD_CHANGED'].includes(error?.message)) return failed(error.message);
    return failed('TRACKED_RAR5_REVIEW_' + phase);
  } finally { checkingRar = false; }
}

// Compose existing guarded operations; their native eligibility/receipt guards remain authoritative.
export async function clientRemote(method, params = {}, transport = remote, {signal, readSignal, journal} = {}) {
  if (method === 'tools/call' && ['inspect_session','find_collection_downloads'].includes(params?.name)) {
    const deadline = AbortSignal.timeout(300000);
    readSignal = readSignal ? AbortSignal.any([readSignal,deadline]) : deadline;
  }
  const read = readSignal ? (method, params) => cancellableRead(transport, method, params, readSignal) : transport;
  if (method === 'tools/list') {
    const result = await read(method, params);
    requireToolInventory(result);
    const tools = result.tools
      .filter(tool => tool.name !== 'install_download' && !LOCAL_TOOLS.some(local => local.name === tool.name))
      .map(maintainedToolMetadata);
    if (params?.cursor === undefined) tools.push(...structuredClone(LOCAL_TOOLS));
    return {...result, tools};
  }
  if (method === 'tools/call' && params.name === 'inspect_session') {
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).some(key => key !== 'diagnostics')
      || args.diagnostics !== undefined && typeof args.diagnostics !== 'boolean')
      return {isError: true, content: [{type: 'text', text: '{"error":"INVALID_INSPECTION_OPTIONS"}'}]};
    const result = await inspectSession({call: createToolCaller(read), diagnostics: args.diagnostics ?? false});
    return localToolResult(result);
  }
  if (method === 'tools/call' && params.name === 'find_collection_downloads') {
    try {
      const result = localToolResult(await findCollectionDownloads(params.arguments, {call: createToolCaller(read)}));
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESPONSE_BYTES - 16384)
        return {isError:true,content:[{type:'text',text:'{"error":"INSPECTION_RESPONSE_TOO_LARGE"}'}]};
      return result;
    }
    catch (error) {
      if (error.message !== 'INVALID_COLLECTION_REQUEST') throw error;
      return {isError: true, content: [{type: 'text', text: '{"error":"INVALID_COLLECTION_REQUEST"}'}]};
    }
  }
  if (method === 'tools/call' && params.name === RUN_COLLECTION_WIZARD_TOOL.name) {
    return localToolResult(await runCollectionWizard(params.arguments, {call: createToolCaller(transport),
      read: (name, args, observationSignal) => createToolCaller((method, params) =>
        cancellableRead(transport, method, params, observationSignal))(name, args), signal: signal ?? readSignal}));
  }
  if (method === 'tools/call' && [RUN_PLAN_TOOL.name, PREFLIGHT_PLAN_TOOL.name].includes(params.name)) {
    const preflight = params.name === PREFLIGHT_PLAN_TOOL.name;
    const args = params.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(args, 'plan')
      || Object.keys(args).some(key => key !== 'plan' && (preflight || key !== 'apply'))
      || args.apply !== undefined && typeof args.apply !== 'boolean')
      return localToolResult({status: 'stopped', code: 'INVALID_PLAN_REQUEST', diskDeploymentVerified: false});
    const readPreflight = signal ? createToolCaller((method, params) => cancellableRead(transport, method, params, signal)) : undefined;
    try {
      const apply=args.apply??false;
      let plan=args.plan;
      const switching=hasSwitchGuard(plan);
      if ((plan?.version===2 || switching) && (preflight || apply)) {
        plan=validatePlan(plan);
        const inventory=await (signal ? cancellableRead(transport,'tools/list',{},signal) : read('tools/list',{}));
        if (!(switching ? supportsSwitch(inventory) : supportsTrackedBatch(inventory,true))) return localToolResult({status:preflight?'blocked':'stopped',
          code:switching?'OWNER_SWITCH_ADAPTER_UPDATE_REQUIRED':'TRACKED_BATCH_ADAPTER_UPDATE_REQUIRED',applied:false,nativeEffects:false,diskDeploymentVerified:false});
      }
      if (preflight) return localToolResult(await preflightPlan(plan, {call: createToolCaller(read), journal}));
      return localToolResult(await runPlan(plan, {apply, call: createToolCaller(transport),
        read: readPreflight, signal, journal}));
    }
    catch (error) {
      const code = signal?.aborted && (args.plan?.version===2 || hasSwitchGuard(args.plan)) ? 'PLAN_CANCELLED'
        : /^(?:INVALID_PLAN(?:_CONTEXT|_STEPS|_STEP|_SIGNAL)?|INVALID_SWITCH_PLAN|INVALID_TRACKED_BATCH|TRACKED_BATCH_DUPLICATE|TRACKED_BATCH_SIZE_LIMIT|INVALID_DEPLOY_STEP|INVALID_APPLY_FLAG|DUPLICATE_REQUEST_ID|EMPTY_PLAN)$/.test(error?.message)
        ? error.message : 'PLAN_VALIDATION_FAILED';
      return localToolResult({status: 'stopped', code, diskDeploymentVerified: false});
    }
  }
  if (method === 'tools/call' && params.name === 'inspect_mod_plan') {
    const args = params.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 1
      || !Object.hasOwn(args, 'planId') || typeof args.planId !== 'string' || !/^[a-f0-9]{64}$/.test(args.planId))
      return localToolResult({status: 'stopped', code: 'INVALID_PLAN_ID', diskDeploymentVerified: false});
    return localToolResult(await inspectPlan(args.planId, {call: createToolCaller(read), journal}));
  }
  const tracked=method==='tools/call' && TRACKED_ARCHIVES.find(route=>route.plan===params.name || route.install===params.name);
  const batch=method==='tools/call' && params.name===TRACKED_BATCH_READ;
  const unclaimed=method==='tools/call' && params.name==='read_tracked_nexus_original' && params.arguments?.requireUnclaimed===true;
  const switching=method==='tools/call' && (params.name===SWITCH_READ
    || params.name==='set_mods_enabled' && params.arguments?.switchGuard!==undefined);
  if (tracked || unclaimed || batch || switching) {
    // Older adapters cannot prove cross-game ownership. Never strip a guard
    // or fall back to an unguarded install when the client is newer.
    params=structuredClone(params);
    const write=tracked && params.name===tracked.install || switching && params.name==='set_mods_enabled';
    const inventory=await (write?transport:read)('tools/list',{});
    if (!(switching ? supportsSwitch(inventory) : batch ? supportsTrackedBatch(inventory,false)
      : unclaimed ? supportsUnclaimedOriginal(inventory) : supportsTrackedArchive(inventory,tracked,write))) {
      const error=switching?'OWNER_SWITCH_ADAPTER_UPDATE_REQUIRED':unclaimed
        ? 'TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE' : 'TRACKED_'+(batch?'BATCH':tracked.format)+'_ADAPTER_UPDATE_REQUIRED';
      return {isError:true,content:[{type:'text',text:JSON.stringify({error})}]};
    }
  }
  if (method === 'tools/call' && params.name === 'read_tracked_nexus_install_readiness' && jinguji.matches(params.arguments))
    return jingujiReadiness(params.arguments,read,readSignal);
  if (method === 'tools/call' && CANCELLABLE_READS.has(params.name)) return read(method, params);
  return transport(method, params);
}

export function handler(call = remote, {journal} = {}) {
  let initialized = false;
  const active = new Map();
  const handle = async (request, retainResponseId) => {
    const hasId = request !== null && typeof request === 'object' && Object.hasOwn(request, 'id');
    const validId = hasId && (typeof request.id === 'string' || Number.isSafeInteger(request.id));
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || request.jsonrpc !== '2.0' || typeof request.method !== 'string' || hasId && !validId)
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    if (!hasId) {
      if (request.method === 'notifications/cancelled') {
        const entry = active.get(request.params?.requestId);
        // MCP permits transport shutdown during initialize, but no client notification can cancel it.
        if (entry?.method !== 'initialize') entry?.controller?.abort();
      }
      return undefined;
    }
    const isPlan = request.method === 'tools/call' && request.params?.name === 'run_mod_plan';
    const isWizard = request.method === 'tools/call' && request.params?.name === RUN_COLLECTION_WIZARD_TOOL.name;
    const isWorkflow = isPlan || isWizard;
    const existing = active.get(request.id);
    // A collision cannot be attributed to the original pending response.
    if (existing) return {jsonrpc: '2.0', id: null, error: {code: -32600,
      message: isPlan && existing.isPlan ? 'DUPLICATE_ACTIVE_PLAN_REQUEST' : 'DUPLICATE_ACTIVE_REQUEST'}};
    const cancellable = request.method === 'tools/list'
      || request.method === 'tools/call' && CANCELLABLE_READS.has(request.params?.name);
    const entry = {method: request.method, isPlan, isWorkflow, controller: undefined};
    active.set(request.id, entry);
    const release = () => active.delete(request.id);
    try {
      retainResponseId?.(release);
      let result;
      if (request.method === 'initialize') {
        const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
        // SDK2 stateless upstream has no initialize; terminate the legacy handshake
        // here and speak only tools/list and tools/call to HTTP.
        const controller = new AbortController();
        entry.controller = controller;
        const health = await cancellableRead(call, 'tools/call', { name: 'health', arguments: {} }, controller.signal)
          .catch(error => { if (!controller.signal.aborted) throw error; })
          .finally(() => { entry.controller = undefined; });
        if (controller.signal.aborted) return undefined;
        requireHealth(health);
        initialized = true;
        result = { protocolVersion: versions.includes(request.params?.protocolVersion) ? request.params.protocolVersion : '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'vortex-agent-bridge', version: '1.1.0' } };
      } else if (request.method === 'ping') result = {};
      else if (['tools/list', 'tools/call'].includes(request.method)) {
        if (!initialized) throw new Error('Initialize the bridge first');
        if (isWorkflow) {
          const controller = new AbortController(); entry.controller = controller;
          try {result = await clientRemote(request.method, request.params, call, {signal: controller.signal, journal});}
          finally {entry.controller = undefined;}
        } else if (cancellable) {
          const controller = new AbortController(); entry.controller = controller;
          try {result = await clientRemote(request.method, request.params || {}, call, {readSignal: controller.signal, journal});}
          catch (error) { if (!controller.signal.aborted) throw error; }
          finally {entry.controller = undefined;}
          if (controller.signal.aborted) return undefined;
        } else result = await clientRemote(request.method, request.params || {}, call, {journal});
        if (request.method === 'tools/call' && !isToolResult(result)) throw new Error('Invalid Vortex tool result');
      } else return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } };
      const response = { jsonrpc: '2.0', id: request.id, result };
      // Large legal string IDs can use more than the standard envelope reserve.
      if (request.method === 'tools/call' && ['inspect_session','find_collection_downloads'].includes(request.params?.name)
        && typeof request.id === 'string' && request.id.length > 2000
        && Buffer.byteLength(JSON.stringify(response)) > MAX_RESPONSE_BYTES) {
        response.result = {isError:true,content:[{type:'text',text:'{"error":"INSPECTION_RESPONSE_TOO_LARGE"}'}]};
      }
      return response;
    } catch (error) { return { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: error.message } }; }
    finally { if (!retainResponseId) release(); }
  };
  handle.cancelPendingPlans = () => {for (const entry of active.values()) if (entry.isWorkflow) entry.controller?.abort();};
  handle.cancelPendingReads = () => {for (const entry of active.values()) if (!entry.isWorkflow) entry.controller?.abort();};
  return handle;
}
export async function readStableInputFile(filename, {
  message = 'Could not read a stable ordinary arguments file (maximum 1 MiB)', sizeMessage = message,
} = {}) {
  const expectedPath = path.resolve(filename);
  const generation = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  const observePath = async () => {
    const info = await fs.lstat(expectedPath, {bigint: true});
    if (!info.isFile() || path.relative(expectedPath, await fs.realpath(expectedPath)) !== '') throw Error(message);
    return info;
  };
  let before;
  try { before = await observePath(); }
  catch { throw Error(message); }
  if (before.size > BigInt(MAX_REQUEST_BYTES)) throw Error(sizeMessage);
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0);
    const file = await fs.open(expectedPath, flags);
    try {
      const opened = await file.stat({bigint: true});
      const stamp = generation(opened);
      if (!opened.isFile() || stamp !== generation(before)) throw Error(message);
      const size = Number(opened.size), buffer = Buffer.alloc(size + 1);
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const chunk = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
        if (!chunk.bytesRead) break;
        bytesRead += chunk.bytesRead;
      }
      if (bytesRead !== size || generation(await file.stat({bigint: true})) !== stamp
        || generation(await observePath()) !== stamp) throw Error(message);
      return buffer.subarray(0, bytesRead);
    } finally { await file.close(); }
  } catch { throw Error(message); }
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length) {
    const [mode, name, rawArgs, filename] = argv;
    const fromFile = rawArgs === '--args-file';
    if (!(mode === '--health' && argv.length === 1
      || mode === '--call' && (fromFile ? argv.length === 4 && filename : argv.length <= 3)))
      throw new Error('Usage: bridge.mjs [--health | --call TOOL [JSON_ARGUMENTS | --args-file FILE]]');
    if (mode === '--call' && !name) throw new Error('--call requires a tool name and optional JSON arguments');
    const args = rawArgs === undefined ? {} : parse(fromFile ? await readStableInputFile(filename) : rawArgs, MAX_REQUEST_BYTES);
    if (args === null || typeof args !== 'object' || Array.isArray(args))
      throw new Error('--call arguments must be a JSON object');
    const health = await remote('tools/call', { name: 'health', arguments: {} });
    requireHealth(health);
    const result = mode === '--health' ? health : await clientRemote('tools/call', { name, arguments: args });
    if (!isToolResult(result)) throw new Error('Invalid Vortex tool result');
    process.stdout.write(JSON.stringify(result) + '\n');
    if (result.isError) process.exitCode = 1;
    return;
  }
  await runStdio(process.stdin, process.stdout, handler());
}
export async function runStdio(input, output, handle, maxPending = 100) {
  if (!Number.isSafeInteger(maxPending) || maxPending < 1) throw new Error('Invalid MCP pending limit');
  const writes = new AbortController();
  let writing = Promise.resolve();
  const write = response => {
    const next = writing.then(() => new Promise((resolve, reject) => {
      if (writes.signal.aborted) { reject(writes.signal.reason); return; }
      const aborted = () => finish(writes.signal.reason);
      const finish = error => {
        writes.signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve();
      };
      writes.signal.addEventListener('abort', aborted, {once: true});
      output.write(JSON.stringify(response) + '\n', finish);
    }));
    writing = next;
    return next;
  };
  // Concurrent requests preserve IDs; long writes must not block dialog reads.
  const pending = new Set();
  let activeDispatches = 0;
  const cancelPlans = () => handle.cancelPendingPlans?.();
  let failure;
  const failBridge = error => {
    if (failure !== undefined) return;
    failure = error instanceof Error ? error : new Error('MCP request failed');
    writes.abort(failure);
    cancelPlans();
    handle.cancelPendingReads?.();
    input.destroy?.();
  };
  const onOutputClose = () => failBridge(new Error('MCP output closed'));
  const onInputClose = () => {
    if (input.readableEnded === false) failBridge(new Error('MCP input closed before EOF'));
  };
  output.on('close', onOutputClose); output.on('error', failBridge);
  // The iterator cannot report input failures while the loop awaits output drain.
  input.on?.('error', failBridge);
  input.on?.('close', onInputClose);
  try {
    if (output.destroyed) throw new Error('MCP output closed');
    for await (const line of boundedLines(input)) {
      if (failure) throw failure;
      if (output.destroyed) throw new Error('MCP output closed');
      if (line !== null && !line.trim()) continue;
      let request, parseError;
      try { if (line === null) throw new Error(); request = parse(line, MAX_REQUEST_BYTES); }
      catch {
        parseError = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
        if (activeDispatches === 0) {
          await write(parseError);
          continue;
        }
      }
      const notification = request?.jsonrpc === '2.0' && typeof request.method === 'string'
        && !Object.hasOwn(request, 'id');
      // A full active queue must still receive cancellation. Do not grow a
      // second ordinary-request queue: overload closes fail-closed, cancelling
      // later plan steps while finally waits for already invoked settlement.
      if (!notification && pending.size >= maxPending && activeDispatches > 0)
        throw new Error('MCP request capacity exceeded');
      // Parse replies share the bounded output queue. Waiting here for stdout
      // would prevent cancellation from reaching an in-flight plan.
      let dispatch, releaseResponseId;
      if (parseError) dispatch = Promise.resolve(parseError);
      else {
        activeDispatches++;
        // Keep the original ID reserved while its response is backpressured.
        dispatch = Promise.resolve(handle(request, release => { releaseResponseId = release; })).then(
          response => {activeDispatches--; return response;},
          error => {activeDispatches--; throw error;});
      }
      const work = dispatch.then(response => response ? write(response) : undefined).finally(() => releaseResponseId?.());
      pending.add(work);
      work.then(() => pending.delete(work), failBridge);
      if (pending.size >= maxPending) {
        // Let already-resolved handlers leave activeDispatches before deciding
        // whether this is native work or merely stdout backpressure.
        await Promise.resolve();
        if (pending.size >= maxPending && activeDispatches === 0) await Promise.race(pending);
      }
    }
    if (failure) throw failure;
  } catch (error) {
    failBridge(error);
    throw failure;
  } finally {
    cancelPlans();
    await Promise.allSettled(pending);
    input.off?.('error', failBridge);
    input.off?.('close', onInputClose);
    output.off('close', onOutputClose); output.off('error', failBridge);
  }
  if (failure !== undefined) throw failure;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
