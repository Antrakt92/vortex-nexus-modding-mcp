'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {types} = require('node:util');
const {performance} = require('node:perf_hooks');
const {context: readContext} = require('./guard.cjs');
const TIMEOUT_MS = 2000;
const EXTENSION_LIMIT = 1000;
const ROOTS = ['gamePath','stagingPath','downloadPath'];
const STATES = new Set(['disabled','idle','checking','available','downgrade-offered','downloading','staged','error']);
const insist = (ok, code) => {if (!ok) throw Error(code);};
const clean = (s, limit, empty = false) => typeof s === 'string' && s.length <= limit && (empty || s.length > 0) && !/[\x00-\x1f\x7f]/.test(s);
const objectSource = Function.prototype.toString.call(Object);
function plain(o) {
  if (o === null || typeof o !== 'object' || types.isProxy(o) || Array.isArray(o)) return false;
  const proto = Object.getPrototypeOf(o);
  if (proto === null) return true;
  if (types.isProxy(proto) || Object.getPrototypeOf(proto) !== null) return false;
  // A foreign realm's intrinsic Object.prototype is valid. Inspect descriptors
  // rather than reading constructor/toStringTag or running caller callbacks.
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'constructor');
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
  const ctor = descriptor.value;
  if (typeof ctor !== 'function' || types.isProxy(ctor)
    || Function.prototype.toString.call(ctor) !== objectSource) return false;
  const ownPrototype = Object.getOwnPropertyDescriptor(ctor, 'prototype');
  return Boolean(ownPrototype && Object.hasOwn(ownPrototype, 'value') && ownPrototype.value === proto);
}
function field(o, key) {
  insist(plain(o), 'NATIVE_PREFLIGHT_NATIVE_DATA_INVALID');
  const d = Object.getOwnPropertyDescriptor(o, key);
  insist(d && Object.hasOwn(d, 'value') && d.enumerable, 'NATIVE_PREFLIGHT_NATIVE_DATA_INVALID');
  return d.value;
}
const extensionId = s => clean(s,192) && !/[\\/:?*"<>]/.test(s);
const extensionVersion = s => clean(s,80) && /^[A-Za-z0-9.+_-]+$/.test(s);
const extensionPath = s => clean(s,1024) && path.isAbsolute(s) && !/[?*]/.test(s);
function extensionCell(row, key, validate) {
  insist(plain(row), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
  const d = Object.getOwnPropertyDescriptor(row,key);
  if (!d) {
    const proto = Object.getPrototypeOf(row);
    insist(proto === null || !Object.getOwnPropertyDescriptor(proto,key), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
    return {present:false};
  }
  insist(Object.hasOwn(d,'value') && d.enumerable, 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
  if (d.value === undefined) return {present:true,type:'undefined'};
  insist(validate(d.value), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
  return {present:true,value:d.value};
}
const extensionsUnknown = code => ({available:false,complete:false,code,pendingRemovalCount:null});
function extensionPreflight(api) {
  try {
    // Fixed extension API ports only. Project own data descriptors once: do not
    // evaluate extension callbacks, arbitrary info payloads or remove getters.
    if (typeof api.getLoadedExtensions !== 'function') return extensionsUnknown('NATIVE_PREFLIGHT_EXTENSIONS_UNAVAILABLE');
    const raw = field(field(api.getState(),'app'),'extensions');
    insist(plain(raw), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
    const keys = Reflect.ownKeys(raw);
    insist(keys.length <= EXTENSION_LIMIT, 'NATIVE_PREFLIGHT_EXTENSIONS_LIMIT');
    insist(keys.every(extensionId), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
    const bool = v => typeof v === 'boolean';
    const stateRows = keys.sort().map(stateKey => {
      const row = field(raw,stateKey);
      return {stateKey,path:extensionCell(row,'path',extensionPath),
        version:extensionCell(row,'version',extensionVersion),
        enabled:extensionCell(row,'enabled',v => bool(v) || v === 'failed'),
        remove:extensionCell(row,'remove',bool),bundled:extensionCell(row,'bundled',bool)};
    });
    const loaded = api.getLoadedExtensions();
    insist(!types.isProxy(loaded) && Array.isArray(loaded), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
    insist(loaded.length <= EXTENSION_LIMIT, 'NATIVE_PREFLIGHT_EXTENSIONS_LIMIT');
    const loadedRows = [];
    for (let i=0;i<loaded.length;i++) {
      const d = Object.getOwnPropertyDescriptor(loaded,String(i));
      insist(d && Object.hasOwn(d,'value') && d.enumerable, 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
      const row = d.value, effectiveId = field(row,'name');
      insist(extensionId(effectiveId), 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID');
      // Built-in static extensions can legitimately have no path or info.
      loadedRows.push({effectiveId,path:extensionCell(row,'path',extensionPath),
        dynamic:extensionCell(row,'dynamic',bool)});
    }
    loadedRows.sort((a,b) => a.effectiveId < b.effectiveId ? -1 : a.effectiveId > b.effectiveId ? 1 : 0);
    const pendingRemovalKeys = stateRows.filter(row => row.remove.value === true).map(row => row.stateKey);
    return {available:true,complete:true,stateRows,loadedRows,pendingRemovalKeys,
      pendingRemovalCount:pendingRemovalKeys.length};
  } catch (error) {
    const d = error !== null && (typeof error === 'object' || typeof error === 'function') && !types.isProxy(error)
      ? Object.getOwnPropertyDescriptor(error,'message') : undefined;
    const code = d && Object.hasOwn(d,'value') && d.value === 'NATIVE_PREFLIGHT_EXTENSIONS_LIMIT'
      ? d.value : 'NATIVE_PREFLIGHT_EXTENSIONS_INVALID';
    return extensionsUnknown(code);
  }
}
function absolute(p) {
  insist(clean(p,4096) && path.isAbsolute(p) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(p), 'NATIVE_PREFLIGHT_TARGETS_INVALID');
  if (process.platform === 'win32') insist(/^[a-z]:[\\/]/i.test(p) && !p.slice(2).includes(':'), 'NATIVE_PREFLIGHT_TARGETS_INVALID');
  return path.resolve(p);
}
const norm = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
function current(api, selectors) {
  try {
    const c = readContext(api, selectors);
    insist(clean(c.gameId,200) && clean(c.profileId,200)
      && api.getState().persistent?.profiles?.[c.profileId]?.gameId === c.gameId, 'NATIVE_PREFLIGHT_CONTEXT_INVALID');
    for (const key of ROOTS) {
      absolute(c[key]);
      insist(typeof c.filesystemIds[key] === 'string' && /^\d+:\d+$/.test(c.filesystemIds[key]), 'NATIVE_PREFLIGHT_CONTEXT_INVALID');
    }
    return c;
  } catch {throw Error('NATIVE_PREFLIGHT_CONTEXT_INVALID');}
}
function targets(util, c) {
  try {
    insist(typeof util?.getGame === 'function', 'NATIVE_PREFLIGHT_TARGETS_INVALID');
    const game = util.getGame(c.gameId);
    const getModPaths = game?.getModPaths;
    insist(typeof getModPaths === 'function', 'NATIVE_PREFLIGHT_TARGETS_INVALID');
    const raw = getModPaths.call(game,c.gamePath);
    insist(plain(raw), 'NATIVE_PREFLIGHT_TARGETS_INVALID');
    const keys = Reflect.ownKeys(raw);
    insist(keys.length > 0 && keys.length <= 32 && keys.includes('')
      && keys.every(k => clean(k,128,true) && /^[A-Za-z0-9_-]{0,128}$/.test(k)
        && !['__proto__','constructor','prototype'].includes(k)), 'NATIVE_PREFLIGHT_TARGETS_INVALID');
    const rows = keys.sort().map(typeId => ({typeId,path:absolute(field(raw,typeId))}));
    const defaultPath = rows.find(row => row.typeId === '').path;
    return rows.map(row => ({...row,sameAsDefault:norm(row.path) === norm(defaultPath)}));
  } catch {throw Error('NATIVE_PREFLIGHT_TARGETS_INVALID');}
}
const sameContext = (a,b) => a.gameId === b.gameId && a.profileId === b.profileId
  && ROOTS.every(k => norm(a[k]) === norm(b[k]) && a.filesystemIds[k] === b.filesystemIds[k]);
const sameTargets = (a,b) => a.length === b.length && a.every((row,i) => row.typeId === b[i].typeId && norm(row.path) === norm(b[i].path));
const stagingUnknown = code => ({available:false,tagStatus:'unknown',code,nativeInitializationRequired:null,readinessVerified:false});
const fileStamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');
function stagingTag(c) {
  try {
    const root = fs.lstatSync(c.stagingPath,{bigint:true});
    if (root.isSymbolicLink() || !root.isDirectory()) return {value:stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_UNSAFE')};
    if (root.dev + ':' + root.ino !== c.filesystemIds.stagingPath) return {value:stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_CHANGED')};
    let tag, missing = false;
    try {tag = fs.lstatSync(path.join(c.stagingPath,'__vortex_staging_folder'),{bigint:true});}
    catch (error) {
      const code = error !== null && typeof error === 'object' && !types.isProxy(error)
        ? Object.getOwnPropertyDescriptor(error,'code') : undefined;
      if (!code || !Object.hasOwn(code,'value') || code.value !== 'ENOENT') return {value:stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_UNAVAILABLE')};
      missing = true;
    }
    if (tag && (tag.isSymbolicLink() || !tag.isFile() || tag.nlink !== 1n)) return {value:stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_UNSAFE')};
    const after = fs.lstatSync(c.stagingPath,{bigint:true});
    if (after.isSymbolicLink() || !after.isDirectory() || fileStamp(root) !== fileStamp(after)) return {value:stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_CHANGED')};
    // Native ensureStagingDirectory waits for explicit input when an existing
    // directory lacks this tag. Existence alone proves neither ownership nor readiness.
    return {stamp:fileStamp(root)+'|'+(missing ? 'missing' : fileStamp(tag)),value:{available:true,
      tagStatus:missing ? 'missing' : 'present',code:missing ? 'NATIVE_PREFLIGHT_STAGING_TAG_MISSING' : null,
      nativeInitializationRequired:missing ? true : null,readinessVerified:false}};
  } catch {return {value:stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_UNAVAILABLE')};}
}
function bounded(call, project, label, timers) {
  const now = timers.now ?? (() => performance.now()), deadline = now() + TIMEOUT_MS;
  const expired = () => now() >= deadline;
  return new Promise(resolve => {
    let done = false, timer;
    const finish = value => {if (done) return; done = true; if (timer !== undefined) timers.clearTimeout(timer); resolve(value);};
    timer = timers.setTimeout(() => finish({available:false,code:'NATIVE_PREFLIGHT_' + label + '_TIMEOUT'}), TIMEOUT_MS);
    // Promise reactions observe late rejection even when the timeout already won.
    Promise.resolve().then(() => {if (expired()) return undefined; return call();}).then(value => {
      if (done) return;
      if (expired()) {finish({available:false,code:'NATIVE_PREFLIGHT_' + label + '_TIMEOUT'}); return;}
      try {const result=project(value); finish(expired() ? {available:false,code:'NATIVE_PREFLIGHT_' + label + '_TIMEOUT'} : result);} catch {finish({available:false,code:'NATIVE_PREFLIGHT_' + label + '_INVALID'});}
    }, () => finish({available:false,code:'NATIVE_PREFLIGHT_' + label + '_UNAVAILABLE'}));
  });
}
async function readNativePreflight(api, selectors, util, options = {}) {
  const initial = current(api,selectors), initialTargets = targets(util,initial);
  const initialStaging = stagingTag(initial);
  const initialExtensions = extensionPreflight(api);
  const timers = options.timers ?? {setTimeout,clearTimeout};
  insist(typeof timers.setTimeout === 'function' && typeof timers.clearTimeout === 'function', 'NATIVE_PREFLIGHT_OPTIONS_INVALID');
  let native;
  try {native = (options.getWindow ?? (() => globalThis.window))()?.api;} catch {native = undefined;}
  const [appVersion, updater] = await Promise.all([
    bounded(() => {
      const receiver=native?.app, getter=receiver?.getVersion;
      insist(typeof getter === 'function', 'UNAVAILABLE');
      return getter.call(receiver);
    }, value => {
      insist(typeof value === 'string' && value.length <= 128
        && /^\d{1,4}(?:\.\d{1,6}){2,3}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,63})?(?:\+[0-9A-Za-z][0-9A-Za-z.-]{0,31})?$/.test(value), 'INVALID');
      return {available:true,value};
    }, 'APP_VERSION',timers),
    bounded(() => {
      const receiver=native?.updater, getter=receiver?.getStatus;
      insist(typeof getter === 'function', 'UNAVAILABLE');
      return getter.call(receiver);
    }, value => {
      const sequence=field(value,'seq'), state=field(field(field(value,'snapshot'),'state'),'type');
      insist(Number.isSafeInteger(sequence) && sequence >= 0 && STATES.has(state), 'INVALID');
      return {available:true,state,sequence};
    }, 'UPDATER',timers),
  ]);
  const final = current(api,selectors);
  insist(sameContext(initial,final), 'NATIVE_PREFLIGHT_CONTEXT_CHANGED');
  const finalTargets = targets(util,final);
  insist(sameTargets(initialTargets,finalTargets), 'NATIVE_PREFLIGHT_TARGETS_CHANGED');
  const finalStaging = stagingTag(final);
  const staging = !initialStaging.value.available ? initialStaging.value : !finalStaging.value.available ? finalStaging.value
    : initialStaging.stamp !== finalStaging.stamp ? stagingUnknown('NATIVE_PREFLIGHT_STAGING_TAG_CHANGED') : finalStaging.value;
  const finalExtensions = extensionPreflight(api);
  const extensions = !initialExtensions.available ? initialExtensions : !finalExtensions.available ? finalExtensions
    : JSON.stringify(initialExtensions) !== JSON.stringify(finalExtensions)
      ? extensionsUnknown('NATIVE_PREFLIGHT_EXTENSIONS_CHANGED') : finalExtensions;
  return {protocol:'vortex-agent/1',schema:'native-preflight/1',observedAtUTC:new Date().toISOString(),
    context:final,appVersion,deploymentTargets:finalTargets,updater,staging,extensions,snapshotAtomic:false,nativeEffects:false,
    shutdownPermit:false,sourceAdmissionVerified:false,status:appVersion.available && updater.available && staging.available && extensions.available ? 'ok' : 'partial'};
}
// Stock 2.11 renderer map: base session reducer 954, deploy 697,
// purge 733, queued auto-deploy 734, and getVortexPath 1184.
// Deploy and purge can wait for the activation lock before registering activity.
// This observes published activity only and cannot authorize shutdown.
function readNativeHostActivity(api, selectors, util, {gameId, profileId}) {
  const state = api.getState();
  insist(selectors.activeGameId(state) === gameId && selectors.activeProfileId(state) === profileId
    && state.persistent?.profiles?.[profileId]?.gameId === gameId
    && (state.settings?.profiles?.nextProfileId === undefined || state.settings.profiles.nextProfileId === profileId),
  'NATIVE_HOST_ACTIVITY_CONTEXT_CHANGED');
  let activity = {available:false, runningToolCount:null, modActivityCount:null, otherActivityCount:null,
    deploying:null, deploymentPending:null, purging:null};
  try {
    const base = field(field(state,'session'),'base');
    const running = field(base,'toolsRunning'), groups = field(base,'activity');
    insist(plain(running) && plain(groups), 'INVALID_HOST_ACTIVITY');
    const names = Object.keys(groups);
    const tools = Object.keys(running);
    insist(names.length <= 256 && tools.length <= 1000, 'INVALID_HOST_ACTIVITY');
    const rows = new Map(names.map(name => {
      const row = field(groups,name);
      insist(Array.isArray(row) && !types.isProxy(row) && row.length <= 256, 'INVALID_HOST_ACTIVITY');
      const items = Array.from({length:row.length}, (_, index) => {
        const d = Object.getOwnPropertyDescriptor(row,index);
        insist(d && Object.hasOwn(d,'value') && clean(d.value,192), 'INVALID_HOST_ACTIVITY');
        return d.value;
      });
      return [name,items];
    }));
    const mods = rows.get('mods') ?? [];
    const otherActivityCount = [...rows.values()].reduce((sum, items) => sum + items.length, 0) - mods.length;
    activity = {available:true, runningToolCount:tools.length, modActivityCount:mods.length, otherActivityCount,
      deploying:mods.includes('deployment'), deploymentPending:mods.includes('deployment_pending'), purging:mods.includes('purging')};
  } catch { /* Missing or malformed native state stays unavailable. */ }

  let nativeTemp = null;
  try {
    const temp = util.getVortexPath('temp');
    insist(extensionPath(temp), 'INVALID_NATIVE_TEMP');
    const before = fs.lstatSync(temp,{bigint:true});
    insist(before.isDirectory() && !before.isSymbolicLink() && before.ino > 0n, 'INVALID_NATIVE_TEMP');
    const actual = fs.realpathSync.native(temp);
    insist(path.relative(temp,actual) === '', 'INVALID_NATIVE_TEMP');
    const after = fs.lstatSync(temp,{bigint:true});
    // Bind the path and node to the same observed directory generation.
    insist(after.isDirectory() && !after.isSymbolicLink() && before.dev === after.dev
      && before.ino === after.ino && before.birthtimeNs === after.birthtimeNs, 'INVALID_NATIVE_TEMP');
    nativeTemp = {path:actual, nodeId:`${after.dev}:${after.ino}`};
  } catch { /* A missing path is not a trusted native temp binding. */ }
  return {gameId, profileId, activity, nativeTemp, shutdownPermit:false, nativeEffects:false};
}

module.exports = {TIMEOUT_MS,readNativePreflight,readNativeHostActivity,isPlainNativeRecord:plain};
