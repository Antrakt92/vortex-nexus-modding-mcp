import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {isDeepStrictEqual,types} from 'node:util';
import {runInThisContext} from 'node:vm';
import {applyExact} from './native-patch-test-fixture.mjs';

const patchDir=new URL('./native-patches/vortex-2.11.0/',import.meta.url);
const patch=readFileSync(new URL('tracked-patched-side-by-side-registration.patch',patchDir),'utf8');
const manifest=JSON.parse(readFileSync(new URL('tracked-patched-side-by-side-registration.json',patchDir)));
const basePatch=readFileSync(new URL('tracked-side-by-side-registration.patch',patchDir),'utf8');
const base=JSON.parse(readFileSync(new URL('tracked-side-by-side-registration.json',patchDir)));
const repo=process.env.VORTEX_EXTENSION_ADMISSION_REPO;
const sourceTest=(name,body)=>test(name,{skip:repo?false:'Pinned Vortex checkout required'},body);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const readSource=file=>execFileSync('git',['-C',repo,'show',manifest.upstreamCommit+':'+file],{encoding:'utf8'});
const gameId='cyberpunk2077',profileId='active',downloadId='tracked-original',ownerId='New Patched Owner';
const md5='a'.repeat(32),oldMD5='b'.repeat(32);
const selection={profileId,downloadId,ownerId,fileName:'Tracked Original.rar',nexusModId:50,nexusFileId:72,
  size:3245,md5,version:'2.0.0',installTime:'2026-12-08T11:00:00.000Z'};
const binding={operationId:'op_'+'c'.repeat(32),requestSHA256:'d'.repeat(64),heldReceiptSHA256:'e'.repeat(64)};
const target='r6/scripts/Patched.reds',otherPath='archive/pc/mod/Sibling.archive';
const chosenSpec=()=>({patches:{[target]:'AB8000AB'},fileList:[{path:otherPath,md5:'1'.repeat(32)},
  {path:target,md5:'2'.repeat(32)}]});

function section(text,begin,end) {
  const first=text.indexOf(begin),last=text.indexOf(end,first+begin.length);
  assert.ok(first>=0 && last>first,begin);
  return text.slice(first,last).replaceAll(/^export /gm,'');
}

let loaded;
function implementation() {
  if(loaded)return loaded;
  const [{upstreamPath,inputSHA256,outputSHA256}]=manifest.files;
  const stock=readSource(upstreamPath);
  assert.equal(digest(stock),base.files[0].inputSHA256);
  const original=applyExact(stock,basePatch,upstreamPath);
  assert.equal(digest(original),inputSHA256);
  const patched=applyExact(original,patch,upstreamPath);
  assert.equal(digest(patched),outputSHA256);
  const testRef=readSource('src/renderer/src/extensions/mod_management/util/testModReference.ts');
  const setSafe=readSource('src/renderer/src/util/storeHelper.ts');
  const nativeFinder=readSource('src/renderer/src/extensions/mod_management/util/findModByRef.ts');
  const nativeMembers=readSource('src/renderer/src/extensions/collections/util/resolveCollectionMods/resolveCollectionMods.ts');
  assert.equal(digest(nativeFinder),'8d9eb54ecd1735c81bc2e8233054fbce258cc2d5044c4164e23821f625f54cc8');
  const program=`(function(nodeTypes,isEqual) {
    const _ = {isEqual,isEqualWith:isEqual};
    ${section(setSafe,'export function setSafe<T extends object>','\n/**')}
    ${section(testRef,'export function modAttributesToLookupInfo','// test if the reference')}
    ${section(testRef,'export function modMatchesInstallSpec','/**\n * Converts an IDownload')}
    ${section(nativeMembers,'export interface ResolvedMods','export type CollectionModsResolver')}
    ${nativeFinder.slice(nativeFinder.indexOf('export function findModByRef')).replace('export ','')}
    ${section(patched,'const trackedOwnerRegistrationType','export default reducers;')}
    function testModReference(mod,ref) {
      return ref.id===undefined
        ? String(mod.attributes?.modId)===ref.repo?.modId && String(mod.attributes?.fileId)===ref.repo?.fileId
        : ref.id===mod.id && ref.fileMD5===mod.attributes?.fileMD5;
    }
    function isDependencyRule(rule) { return rule.type==='requires' || rule.type==='recommends'; }
    function isFuzzyVersion() { return false; }
    function modRuleId(rule) { return JSON.stringify(rule.reference); }
    function modReferenceTags(mod) { return mod.attributes?.referenceTags ?? []; }
    const Decision={SANITIZE:0};
    function buildReducerTree(value) { return value; }
    function deriveReducer() { return (state) => state; }
    function enableBatching(reducer) { return reducer; }
    function log() {}
    return {reduce: reducers([],()=>{}),preparePlain:prepareTrackedNexusOwnerRegistrationAction,
      register:registerTrackedPatchedNexusOwnerForCustody,read:readTrackedPatchedNexusOwnerForCustody,
      readPlain:readTrackedNexusOwnerForCustody,stockSpecMatch:modMatchesInstallSpec,stockRuleSpec:ruleInstallSpec,
      findModByRef,resolveCollectionMods};
  })`;
  loaded=runInThisContext(stripTypeScriptTypes(program,{mode:'transform'}),{timeout:1000})(types,isDeepStrictEqual);
  return loaded;
}

function initial() {
  const gameMods={
    'Old Owner':{id:'Old Owner',state:'installed',archiveId:'old-download',installationPath:'Old Owner',
      attributes:{modId:50,fileId:71,fileMD5:oldMD5}},
    'Old Root':{id:'Old Root',state:'installed',installationPath:'Old Root',type:'collection',
      rules:[{type:'requires',reference:{id:'Old Owner',fileMD5:oldMD5}}]},
  };
  return {settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId}},
    persistent:{mods:{[gameId]:gameMods},profiles:{
      [profileId]:{gameId,modState:{'Old Owner':{enabled:true}}},
      rollback:{gameId,modState:{'Old Owner':{enabled:true}}},
    },downloads:{files:{
      [downloadId]:{state:'finished',game:[gameId],size:selection.size,fileMD5:md5,localPath:selection.fileName,
        modInfo:{source:'nexus',nexus:{ids:{gameId,modId:50,fileId:72}}}},
      'old-download':{state:'finished',installed:{gameId,modId:'Old Owner'}},
    }},deployment:{needToDeploy:{}}}};
}

function store(state,afterRead=()=>{}) {
  const api=implementation();
  return {getState(){afterRead();return state;},dispatch(action){state=api.reduce(state,action);}};
}

const candidateReference={repo:{repository:'nexus',modId:'50',fileId:'72'}};

test('patched reducer pins exact stock and unchanged plain base',()=>{
  assert.equal(manifest.upstreamCommit,base.upstreamCommit);
  assert.equal(manifest.baseRegistrationCommit,'4f50480a81298c6cea7a61c28953f60241511dd1');
  assert.equal(manifest.baseRegistrationPatchSHA256,base.patchSHA256);
  assert.equal(manifest.baseRegistrationPatchSHA256,digest(basePatch));
  assert.equal(manifest.files[0].inputSHA256,base.files[0].outputSHA256);
  assert.equal(manifest.patchSHA256,digest(patch));
  assert.equal(manifest.preparedOnly,true);
  assert.equal(manifest.nativeAcceptanceVerified,false);
});

sourceTest('stock spec resolves new owner with original archive MD5 and exact patches and ordered source fileList',()=>{
  const api=implementation();
  const before=initial(),spec=chosenSpec(),expected=structuredClone(spec);
  const oldMods=before.persistent.mods[gameId];
  const priorSpec={patches:{[target]:'0FFFFFFF'},fileList:[{path:target,md5:'3'.repeat(32)}]};
  Object.assign(oldMods['Old Owner'].attributes,priorSpec);
  Object.assign(oldMods['Old Root'].rules[0],{fileList:priorSpec.fileList,extra:{patches:priorSpec.patches}});
  const trusted=store(before,()=>{spec.fileList.reverse();spec.patches[target]='FFFFFFFF';});
  const receipt=api.register(trusted,selection,binding,spec);
  const after=trusted.getState(), mods=after.persistent.mods[gameId];
  assert.equal(receipt.disabled,true);
  assert.equal(receipt.protectedStateUnchanged,true);
  assert.equal(after.persistent.profiles,before.persistent.profiles);
  assert.equal(mods['Old Owner'],before.persistent.mods[gameId]['Old Owner']);
  assert.equal(mods['Old Root'],before.persistent.mods[gameId]['Old Root']);
  assert.equal(mods[ownerId].attributes.fileMD5,md5);
  assert.deepEqual(mods[ownerId].attributes.patches,expected.patches);
  assert.deepEqual(mods[ownerId].attributes.fileList,expected.fileList);
  assert.deepEqual(after.persistent.downloads.files[downloadId].installed,{gameId,modId:ownerId});
  const old=mods['Old Root'].rules[0];
  assert.equal(api.findModByRef(old.reference,mods).id,'Old Owner');
  assert.equal(api.findModByRef(old.reference,mods,undefined,api.stockRuleSpec(old)).id,'Old Owner');
  assert.equal([...api.resolveCollectionMods([old],mods).byRule.values()][0].id,'Old Owner');
  assert.equal(api.findModByRef(candidateReference,mods,undefined,api.stockRuleSpec(expected)).id,ownerId);
  assert.equal(api.findModByRef(candidateReference,mods,undefined,{...expected,fileList:[...expected.fileList].reverse()}),undefined);
  assert.equal(api.read(after,selection,expected).status,'registered-disabled');
  assert.equal(api.read(structuredClone(after),selection,expected).status,'registered-disabled');
  assert.equal(api.readPlain(after,selection).status,'conflict');
});

sourceTest('an empty native filter is admitted without substituting a postimage manifest',()=>{
  const api=implementation();
  const spec={...chosenSpec(),fileList:[]};
  const trusted=store(initial());
  api.register(trusted,selection,binding,spec);
  const after=trusted.getState();
  assert.deepEqual(after.persistent.mods[gameId][ownerId].attributes.fileList,[]);
  assert.equal(api.stockSpecMatch(after.persistent.mods[gameId][ownerId],{patches:spec.patches}),true);
  assert.equal(api.read(after,selection,spec).status,'registered-disabled');
  const wrong=structuredClone(after);
  wrong.persistent.mods[gameId][ownerId].attributes.fileList.push({path:target,md5:'2'.repeat(32)});
  assert.equal(api.read(wrong,selection,spec).status,'conflict');
});

sourceTest('plain registration remains available and does not accept a generic patched payload',()=>{
  const {preparePlain,read,readPlain}=implementation();
  const before=initial(),trusted=store(before);
  assert.throws(()=>preparePlain(before,{...selection,patches:chosenSpec().patches}),/TRACKED_OWNER_REGISTRATION_SELECTION/);
  trusted.dispatch(preparePlain(before,selection));
  const after=trusted.getState();
  assert.equal(readPlain(after,selection).status,'registered-disabled');
  assert.equal(read(after,selection,chosenSpec()).status,'conflict');
});

sourceTest('wrong original MD5 and ambiguous existing raw original fail without crossing CAS',()=>{
  const {register}=implementation();
  for(const change of [
    state=>{delete state.persistent.downloads.files[downloadId].fileMD5;},
    state=>{state.persistent.downloads.files[downloadId].fileMD5=oldMD5;},
    state=>{state.persistent.mods[gameId]['Raw Same Archive']={
      id:'Raw Same Archive',archiveId:downloadId,installationPath:'Raw Same Archive',state:'installed',
      attributes:{fileMD5:md5,modId:50,fileId:72},
    };},
  ]){
    const state=initial();
    change(state);
    const trusted=store(state);
    assert.throws(()=>register(trusted,selection,binding,chosenSpec()),/TRACKED_OWNER_REGISTRATION_REFUSED/);
    assert.equal(trusted.getState(),state);
  }
});

sourceTest('rejects altered, aliased or executable spec structure before dispatch',()=>{
  const {register}=implementation();
  let getterCalls=0;
  const state=initial();
  for(const change of [
    spec=>{spec.patches={};},
    spec=>{spec.patches[target]='ab8000ab';},
    spec=>{spec.patches[target.toLowerCase()]='AB8000AB';},
    spec=>{spec.patches['../escape.reds']='AB8000AB';},
    spec=>{spec.patches['r6/NUL.reds']='AB8000AB';},
    spec=>{spec.patches[Symbol()]='AB8000AB';},
    spec=>{delete spec.fileList[1];},
    spec=>{spec.fileList[1].path=target.toLowerCase();},
    spec=>{spec.fileList[1].md5='not-the-original-md5';},
    spec=>{spec.fileList[1].xxh64='not-admitted-for-this-route';},
    spec=>{Object.defineProperty(spec.fileList[1],'md5',{enumerable:true,get(){getterCalls++;return md5;}});},
    spec=>{spec.extra={installerChoices:{}};},
  ]){
    const spec=chosenSpec(),trusted=store(state);
    change(spec);
    assert.throws(()=>register(trusted,selection,binding,spec),/TRACKED_OWNER_PATCH_SPEC/);
    assert.equal(trusted.getState(),state);
  }
  assert.equal(getterCalls,0);
});
