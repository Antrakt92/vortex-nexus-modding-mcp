import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {types} from 'node:util';
import {runInThisContext} from 'node:vm';
import {applyExact} from './native-patch-test-fixture.mjs';

const patchDir = new URL('./native-patches/vortex-2.11.0/', import.meta.url);
const patch = readFileSync(new URL('tracked-side-by-side-registration.patch', patchDir), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('tracked-side-by-side-registration.json', patchDir)));
const repo = process.env.VORTEX_EXTENSION_ADMISSION_REPO;
const sourceTest = (name, body) => test(name, {skip: repo ? false : 'Pinned Vortex checkout required'}, body);
const hash = data => createHash('sha256').update(data).digest('hex');
const source = path => execFileSync('git', ['-C', repo, 'show', manifest.upstreamCommit + ':' + path], {encoding: 'utf8'});
const gameId = 'cyberpunk2077';
const profileId = 'live';
const downloadId = 'audio-new';
const ownerId = 'Audio New Owner';
const md5 = 'a'.repeat(32);
const selection = Object.freeze({profileId, downloadId, ownerId, fileName: 'Audio Update.rar',
  nexusModId: 50, nexusFileId: 72, size: 4046, md5, version: '2.0.0', installTime: '2026-12-08T11:00:00.000Z'});

function between(text, begin, end) {
  const start = text.indexOf(begin), stop = text.indexOf(end, start + begin.length);
  assert.ok(start >= 0 && stop > start, begin);
  return text.slice(start, stop);
}

let compiled;
function implementation() {
  if (compiled) return compiled;
  const [{upstreamPath, inputSHA256, outputSHA256}] = manifest.files;
  const input = source(upstreamPath);
  assert.equal(hash(input), inputSHA256);
  const output = applyExact(input, patch, upstreamPath);
  assert.equal(hash(output), outputSHA256);
  const helper = source('src/renderer/src/util/storeHelper.ts');
  const collectionResolver = source('src/renderer/src/extensions/collections/util/resolveCollectionMods/resolveCollectionMods.ts');
  assert.equal(hash(helper), 'f54ab78f17df20db0e53f071fc727364d5a66c3380af271933d7203be3d31a28');
  const mods = source('src/renderer/src/extensions/mod_management/reducers/mods.ts');
  assert.equal(hash(mods), '04be7a9dfe39b9ebbc98cbfc35e76d0b6cdec6bb27a1b49f368c719643aa8ee1');
  const downloadState = source('src/renderer/src/extensions/download_management/reducers/state.ts');
  assert.equal(hash(downloadState), '281fb7c73de7fe6a8aa27782765d4d3ba0f0e9f3f843df1cb0c51274f21b3edc');
  const nativeFinder = source('src/renderer/src/extensions/mod_management/util/findModByRef.ts');
  assert.equal(hash(nativeFinder), '8d9eb54ecd1735c81bc2e8233054fbce258cc2d5044c4164e23821f625f54cc8');
  const stockReducers = [
    between(mods, '    [actions.addMod as any]:', '    [actions.addMods as any]:'),
    between(downloadState, '    [action.setDownloadInstalled as any]:', '    [action.setCompatibleGames as any]:'),
  ].join('');
  const program = `(function(nodeTypes) {
    ${between(helper, 'export function setSafe<T extends object>', '\n/**').replace('export ', '')}
    ${between(output, 'const trackedOwnerRegistrationType', 'export default reducers;').replaceAll(/^export /gm, '')}
    const actions = {addMod:'ADD_MOD'}, action = {setDownloadInstalled:'SET_DOWNLOAD_INSTALLED'};
    const stock = {${stockReducers}};
    const Decision = {SANITIZE: 0};
    function buildReducerTree(value) { return value; }
    function deriveReducer() {
      return (state, event) => {
        if (event.type === 'ADD_MOD') return setSafe(state, ['persistent','mods'], stock.ADD_MOD(state.persistent.mods,event.payload));
        if (event.type === 'SET_DOWNLOAD_INSTALLED') return setSafe(state, ['persistent','downloads'],
          stock.SET_DOWNLOAD_INSTALLED(state.persistent.downloads,event.payload));
        if (event.type === 'OTHER') return {...state,tick:(state.tick ?? 0)+1};
        return {...state};
      };
    }
    function enableBatching(reduce) {
      return (state,event) => event.type === 'BATCHING' ? event.payload.reduce(reduce,state) : reduce(state,event);
    }
    function isFuzzyVersion() { return false; }
    function testModReference(mod, reference) {
      return reference.testModId !== undefined
        ? mod.attributes?.modId === reference.testModId
        : mod.id === reference.id && mod.attributes?.fileMD5 === reference.fileMD5;
    }
    function modMatchesInstallSpec(mod, spec) { return !spec.fileList || mod.attributes?.fileList === spec.fileList; }
    function ruleInstallSpec(rule) { return {fileList: rule.fileList}; }
    function isDependencyRule(rule) { return rule.type === 'requires' || rule.type === 'recommends'; }
    function modRuleId(rule) { return JSON.stringify(rule.reference); }
    function modReferenceTags(mod) { return mod.attributes?.referenceTags ?? []; }
    ${between(collectionResolver, 'export interface ResolvedMods', 'export type CollectionModsResolver').replaceAll(/^export /gm, '')}
    ${nativeFinder.slice(nativeFinder.indexOf('export function findModByRef')).replace('export ', '')}
    return {reduce: reducers([], () => {}), prepare: prepareTrackedNexusOwnerRegistrationAction,
      register: registerTrackedNexusOwnerForCustody, readback: readTrackedNexusOwnerForCustody,
      findModByRef, resolveCollectionMods};
  })`;
  compiled = runInThisContext(stripTypeScriptTypes(program, {mode: 'transform'}), {timeout: 1000})(types);
  return compiled;
}

function initial() {
  return {
    settings: {profiles: {activeProfileId: profileId, nextProfileId: profileId}},
    persistent: {
      mods: {
        [gameId]: {
          'Audio Old': {id: 'Audio Old', state: 'installed', archiveId: 'old-dl', installationPath: 'Audio Old',
            attributes: {modId: 50, fileId: 71, fileMD5: 'b'.repeat(32)}},
          Collection: {id: 'Collection', state: 'installed', type: 'collection', installationPath: 'Collection',
            rules: [{type: 'requires', reference: {id: 'Audio Old', fileMD5: 'b'.repeat(32)}}]},
        },
        skyrimse: {},
      },
      profiles: {
        [profileId]: {gameId, modState: {'Audio Old': {enabled: true}}},
        rollback: {gameId, modState: {'Audio Old': {enabled: true}}},
        skyrim: {gameId: 'skyrimse', modState: {}},
      },
      downloads: {files: {
        [downloadId]: {state: 'finished', game: [gameId], size: selection.size, fileMD5: md5,
          localPath: selection.fileName, modInfo: {source: 'nexus', nexus: {ids: {gameId, modId: 50, fileId: 72}}}},
        'old-dl': {state: 'finished', installed: {gameId, modId: 'Audio Old'}},
      }},
      deployment: {needToDeploy: {[gameId]: false}},
    },
  };
}

sourceTest('renderer command binds one registration receipt and refuses partial or changed state', () => {
  const {reduce,register}=implementation();
  const binding={operationId:'op_'+'b'.repeat(32),requestSHA256:'c'.repeat(64),heldReceiptSHA256:'d'.repeat(64)};
  const makeStore=alter=>{
    let state=initial();
    return {getState:()=>state,dispatch:action=>{state=alter(reduce(state,action));}};
  };
  const store=makeStore(state=>state);
  assert.throws(()=>register(store,selection,{...binding,heldReceiptSHA256:'missing'}),/CUSTODY_BINDING/);
  const receipt=register(store,selection,binding);
  assert.deepEqual(receipt,{
    schema:'tracked-owner-renderer-registration/1',...binding,ownerId,downloadId,
    nexusModId:50,nexusFileId:72,profileId,disabled:true,archiveMarkerMatched:true,
    protectedStateUnchanged:true,persistenceVerified:false,
  });
  assert.throws(()=>register(store,selection,binding),/REGISTRATION_REFUSED/);
  const partial=makeStore(state=>({
    ...state,persistent:{...state.persistent,downloads:initial().persistent.downloads},
  }));
  assert.throws(()=>register(partial,selection,binding),/REGISTRATION_UNCERTAIN/);
  const oldOwnerChanged=makeStore(state=>{
    const mods=state.persistent.mods[gameId];
    return {...state,persistent:{...state.persistent,mods:{
      ...state.persistent.mods,[gameId]:{...mods,'Audio Old':{...mods['Audio Old'],state:'installing'}},
    }}};
  });
  assert.throws(()=>register(oldOwnerChanged,selection,binding),/REGISTRATION_UNCERTAIN/);
});

sourceTest('restart reconciliation distinguishes absent, exact disabled and incomplete tracked records', () => {
  const {reduce,prepare,readback}=implementation();
  const before=initial();
  assert.equal(readback(before,selection).status,'absent');
  const after=reduce(before,prepare(before,selection));
  assert.equal(readback(after,selection).status,'registered-disabled');
  const restored=structuredClone(after);
  assert.equal(readback(restored,selection).status,'registered-disabled');
  delete restored.persistent.downloads.files[downloadId].installed;
  assert.equal(readback(restored,selection).status,'conflict');
  restored.persistent.downloads.files[downloadId].installed={gameId,modId:ownerId};
  restored.persistent.profiles[profileId].modState[ownerId]={enabled:true};
  assert.equal(readback(restored,selection).status,'conflict');
});

test('registration patch is pinned as source-only', () => {
  assert.equal(hash(patch), manifest.patchSHA256);
  assert.equal(manifest.preparedOnly, true);
  assert.equal(manifest.nativeAcceptanceVerified, false);
  assert.equal(manifest.files.length, 1);
});

sourceTest('stock reducer composition publishes both Native records in one root transition without changing dependencies or flags', () => {
  const {reduce, prepare} = implementation();
  const before = initial();
  const action = prepare(before, selection);
  assert.deepEqual(Object.keys(action), ['type']);
  const after = reduce(before, action);
  assert.notEqual(after, before);
  assert.equal(after.persistent.mods[gameId]['Audio Old'], before.persistent.mods[gameId]['Audio Old']);
  assert.equal(after.persistent.mods[gameId].Collection, before.persistent.mods[gameId].Collection);
  assert.equal(after.persistent.profiles, before.persistent.profiles);
  assert.equal(after.persistent.deployment, before.persistent.deployment);
  assert.equal(after.persistent.mods.skyrimse, before.persistent.mods.skyrimse);
  assert.equal(after.persistent.downloads.files['old-dl'], before.persistent.downloads.files['old-dl']);
  assert.deepEqual(after.persistent.downloads.files[downloadId].installed, {gameId, modId: ownerId});
  assert.deepEqual(after.persistent.mods[gameId][ownerId], {
    id: ownerId, archiveId: downloadId, type: '', installationPath: ownerId, state: 'installed',
    attributes: {name: ownerId, source: 'nexus', downloadGame: gameId, fileName: selection.fileName,
      fileMD5: md5, fileSize: selection.size, modId: 50, fileId: 72,
      version: selection.version, installTime: selection.installTime},
  });
  assert.equal(before.persistent.mods[gameId][ownerId], undefined);
  assert.equal(before.persistent.downloads.files[downloadId].installed, undefined);
  assert.equal(reduce(before, action), before, 'a successful action is consumed even with its former root');
});

sourceTest('rejects forged, cloned, stale and batched action delivery and preserves stock ADD_MOD behavior', () => {
  const {prepare, reduce} = implementation();
  const before = initial();
  const action = prepare(before, selection);
  assert.equal(reduce(before, {...action, payload: selection}), before);
  assert.deepEqual(reduce(before, {type: 'BATCHING', payload: [{...action}]}), before);
  const batchedOnly = prepare(before, selection);
  const batched = reduce(before, {type: 'BATCHING', payload: [batchedOnly]});
  assert.deepEqual(batched, before);
  assert.equal(reduce(batched, batchedOnly), batched, 'stock batching made the prepared root stale');
  const drift = reduce(before, {type: 'OTHER'});
  assert.equal(reduce(drift, action), drift);
  assert.equal(reduce(before, action), before, 'a stale direct delivery consumes one attempt');
  const replacement = {id: 'Audio Old', state: 'installed', marker: 'ordinary action'};
  const legacy = reduce(before, {type: 'ADD_MOD', payload: {gameId, mod: replacement}});
  assert.equal(legacy.persistent.mods[gameId]['Audio Old'], replacement);
  assert.equal(legacy.persistent.downloads, before.persistent.downloads);
});

sourceTest('keeps prior candidate order for Vortex references that match several providers', () => {
  const {reduce, prepare, findModByRef} = implementation();
  const before = initial();
  const original = before.persistent.mods[gameId];
  // Both versions match this deliberately loose identity. The pinned native
  // finder decides the enumeration order, independent of predicate behavior.
  const loose = {testModId: 50};
  const numeric = {...original, 123: {id: '123', attributes: {modId: 50, fileId: 72}}};
  assert.equal(findModByRef(loose, numeric).id, '123');
  for (const id of ['0','123','4294967294']) {
    assert.throws(() => prepare(before, {...selection, ownerId: id}),
      {message: 'TRACKED_OWNER_REGISTRATION_SELECTION'});
  }
  for (const id of [ownerId,'001','4294967295']) {
    const after = reduce(before, prepare(before, {...selection, ownerId: id}));
    assert.equal(findModByRef(loose, after.persistent.mods[gameId]), original['Audio Old']);
    assert.equal(after.persistent.mods[gameId][id].id, id);
  }
});

sourceTest('refuses to take over an already resolved requires through native id or MD5 hints', () => {
  const {reduce, prepare, findModByRef} = implementation();
  for (const hint of [{idHint: ownerId}, {md5Hint: md5}]) {
    const before = initial();
    const mods = before.persistent.mods[gameId];
    const reference = {testModId: 50, ...hint};
    mods.Collection.rules[0].reference = reference;
    assert.equal(findModByRef(reference, mods).id, 'Audio Old');
    assert.equal(findModByRef(reference, {...mods, [ownerId]: {
      id: ownerId, attributes: {modId: 50, fileMD5: md5},
    }}).id, ownerId);
    assert.equal(reduce(before, prepare(before, selection)), before);
    // An unresolved rule can still be satisfied by the first matching owner.
    delete mods['Audio Old'].attributes.modId;
    assert.equal(findModByRef(reference, mods), undefined);
    assert.equal(reduce(before, prepare(before, selection)).persistent.mods[gameId][ownerId].id, ownerId);
  }
});

sourceTest('protects native identity-only consumers of patched and recommended dependencies', () => {
  const {reduce, prepare, findModByRef} = implementation();
  for (const type of ['requires','recommends']) {
    const before = initial();
    const mods = before.persistent.mods[gameId];
    const fileList = ['own-patch-source'];
    const reference = {testModId: 50, md5Hint: md5};
    mods['Audio Old'].attributes.fileList = fileList;
    mods.Collection.rules = [{type, reference, fileList}];
    const withCandidate = {...mods, [ownerId]: {id: ownerId, attributes: {modId: 50, fileMD5: md5}}};
    assert.equal(findModByRef(reference, withCandidate, undefined, {fileList}).id, 'Audio Old');
    assert.equal(findModByRef(reference, withCandidate).id, ownerId);
    assert.equal(reduce(before, prepare(before, selection)), before);
  }
});

sourceTest('preserves resolved collection membership when its exact hash would outrank a loose match', () => {
  const {reduce, prepare, findModByRef, resolveCollectionMods} = implementation();
  const before = initial();
  const mods = before.persistent.mods[gameId];
  const rule = {type: 'requires', reference: {testModId: 50, fileMD5: md5, tag: 'old-tag'}};
  mods.Collection.rules = [rule];
  const withCandidate = {...mods, [ownerId]: {id: ownerId, attributes: {modId: 50, fileMD5: md5}}};
  assert.equal(findModByRef(rule.reference, withCandidate).id, 'Audio Old');
  assert.equal([...resolveCollectionMods([rule], withCandidate).byRule.values()][0].id, ownerId);
  assert.equal(reduce(before, prepare(before, selection)), before);
  mods['Audio Old'].attributes.referenceTags = ['old-tag'];
  assert.equal(reduce(before, prepare(before, selection)).persistent.mods[gameId][ownerId].id, ownerId);
});

sourceTest('refuses current renderer profile, target, original and cross-game archive collisions before any partial update', () => {
  const {prepare, reduce} = implementation();
  const cases = [
    b => {b.settings.profiles.nextProfileId = 'rollback';},
    b => {b.persistent.downloads.files[downloadId].state = 'failed';},
    b => {b.persistent.downloads.files[downloadId].modInfo.nexus.ids.fileId = 71;},
    ...['collectionId','collectionSlug','revisionId','revisionNumber'].flatMap(key => [
      b => {b.persistent.downloads.files[downloadId].modInfo[key] = 'collection';},
      b => {b.persistent.downloads.files[downloadId].modInfo.nexus.ids[key] = 'collection';},
    ]),
    b => {b.persistent.downloads.files[downloadId].modInfo.nexus.ids.type = 1;},
    b => {b.persistent.downloads.files[downloadId].modInfo.nexus.fileInfo = {file_id: 71};},
    b => {b.persistent.downloads.files[downloadId].installed = {gameId, modId: 'Audio Old'};},
    b => {b.persistent.downloads.files[downloadId].fileMD5 = null;},
    b => {b.persistent.profiles.rollback.modState[ownerId.toUpperCase()] = {enabled: false};},
    b => {b.persistent.mods[gameId]['Audio Old'].installationPath = ownerId.toLowerCase() + '.installing';},
    b => {b.persistent.mods.skyrimse.Sample = {id: 'Sample', archiveId: downloadId};},
    b => {b.persistent.mods.skyrimse.Sample = {id: 'Sample', attributes: {fileMD5: md5.toUpperCase()}};},
    b => {b.persistent.mods.skyrimse.Sample = {id: 'Sample', state: 'installing'};},
    b => {b.persistent.mods[gameId]['Audio Old'].attributes.fileId = selection.nexusFileId;},
  ];
  for (const change of cases) {
    const before = initial();
    const action = prepare(before, selection);
    change(before);
    const unchanged = structuredClone(before);
    assert.equal(reduce(before, action), before);
    assert.deepEqual(before, unchanged);
  }
  const before = initial();
  before.persistent.downloads.files[downloadId].modInfo.nexus.ids.type = 0;
  assert.ok(reduce(before, prepare(before, selection)).persistent.mods[gameId][ownerId]);
});

sourceTest('snapshots closed primitive fields and rejects executable accessors, proxies and unsafe names', () => {
  const {prepare, reduce} = implementation();
  const before = initial();
  const plan = {...selection};
  const action = prepare(before, plan);
  plan.ownerId = 'Wrong';
  assert.ok(reduce(before, action).persistent.mods[gameId][ownerId]);
  let invoked = 0;
  const get = Object.defineProperty({...selection}, 'fileName', {enumerable: true, get() {invoked++; return 'file.rar';}});
  const proxy = new Proxy(selection, {ownKeys() {invoked++; return [];}});
  for (const invalid of [get, proxy, {...selection, enable: true},
    {...selection, ownerId: 'CONOUT$.zip'}, {...selection, fileName: 'OLD~1.RAR'},
    {...selection, ownerId: '  Test'}, {...selection, fileName: 'file.exe'}]) {
    assert.throws(() => prepare(before, invalid), {message: 'TRACKED_OWNER_REGISTRATION_SELECTION'});
  }
  assert.equal(invoked, 0);
});
