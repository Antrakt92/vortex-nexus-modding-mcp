import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {Script} from 'node:vm';
import {reconstructPlainOwner,reviewRecordRoundtrip} from './owner-record-restore.mjs';
import fs from 'node:fs';
import {prepareRemovalRehearsal,previewOwnerRemoval} from './owner-removal-review.mjs';
import {inventory,ownerFixture,rehearsalFixture} from './owner-restore-fixture.mjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';

// Execute stock function bodies. The event bus, filesystem, deployment and
// Redux plumbing are modeled. No renderer, runtime profile or network is used.
const repo=process.env.VORTEX_212_SOURCE_REPO;
const stock=(name,fn)=>test(name,{timeout:10000,skip:repo ? false : 'Set VORTEX_212_SOURCE_REPO to the stock clone'},fn);
const commit='a1de492abd5e1a6a93c3ff53fe042023e1537167';
function source(file,pin) {
  assert.ok(path.isAbsolute(repo));
  const bytes=execFileSync('git',['--no-replace-objects','-C',repo,'show',
    commit+':src/renderer/src/extensions/'+file+'.ts'],{windowsHide:true});
  assert.equal(createHash('sha256').update(bytes).digest('hex'),pin,file);
  return bytes.toString('utf8');
}
function section(text,first,next) {
  const start=text.indexOf(first), end=text.indexOf(next,start+first.length);
  assert.ok(start>=0 && end>start,first);
  return text.slice(start,end);
}
let script;
function stockScript() {
  if(script) return script;
  const mods=source('mod_management/actions/mods','5bde49e93ee69bef9ff56d980c2938d2c8e0a263dbc786f8cc75d05552759055');
  const modReducers=source('mod_management/reducers/mods','45e6d0d9b1c1500d7ae3cfe0a08e63c9aedbcbe339aed65932128ee02e0db115');
  const profiles=source('profile_management/actions/profiles','da0fc68de79c4aecadf61c5cae7d846f441d9be0f1dfd4eee985914ee890a9df');
  const profileReducers=source('profile_management/reducers/profiles','2a14287d4e026ed6e585fd23b1b8933ae8be9ba52ac640d3d256b57536fe83aa');
  const handlers=source('mod_management/eventHandlers','41a8bdafda53c1818088f1a04b29b53db53ec2445910a5075fc9ef9d664544d8');
  const sanitize=source('profile_management/util/sanitizeProfile','fe8471051c4d72d414f627b4faada1344c4a58474351531138136b309ee4279d');
  const body=[
    section(mods,'export const addMod =','export const setModArchiveId ='),
    section(profiles,'export const setModEnabled =','export const setFeature ='),
    section(profiles,'const setModsEnabled =','export { setModsEnabled }'),
    section(modReducers,'function withMod(','export const modsReducer ='),
    'const reducers={',
    section(modReducers,'    addMod: (state,','    setModArchiveId:'),
    section(profileReducers,'    setModEnabled:','    setProfileActivated:'),
    section(profileReducers,'    forgetMod:','    setFeature:'),
    '};',
    sanitize.slice(sanitize.indexOf('export function sanitizeProfile(')),
    section(handlers,'export function onRemoveMods(','export async function onStartInstallDownload('),
    '({onRemoveMod,onAddMod,sanitizeProfile,reducers})',
  ].join('\n').replace(/^export /gm,'');
  script=new Script(stripTypeScriptTypes(body,{mode:'transform'}));
  return script;
}

function model(present=true,fault='',diskTest) {
  const {input,selection,fingerprints,native}=ownerFixture(present,(owner,state)=>{
    if(fault==='last') {
      const mods=state.persistent.mods.cyberpunk2077;
      state.persistent.mods.cyberpunk2077={Other:mods.Other,[owner.id]:owner};
    }
  });
  const disk=diskTest && rehearsalFixture(diskTest,input);
  const {modId,before:{context:{gameId,profileId,stagingPath}}}=input;
  const state=structuredClone(native), original=structuredClone(state);
  const record=()=>state.persistent.mods[gameId][modId];
  const profile=()=>state.persistent.profiles[profileId];
  const directory=path.win32.join(stagingPath,modId);
  assert.equal(state.settings.profiles.lastActiveProfile[gameId],profileId);
  const events=[], tail=Promise.withResolvers(), entered=Promise.withResolvers();
  let staged=true, active=false;
  const store={getState:()=>state,dispatch:({type,payload})=>{
    events.push(type);
    if(type==='begin'||type==='end') {active=type==='begin';return;}
    const [branch,reducer]={
      ADD_MOD:['mods','addMod'],REMOVE_MOD:['mods','removeMod'],
      SET_MOD_ENABLED:['profiles','setModEnabled'],FORGET_PROFILE_MOD:['profiles','forgetMod'],
    }[type];
    if(type==='ADD_MOD' && fault==='reject-action')return;
    state.persistent[branch]=h.reducers[reducer](state.persistent[branch],payload);
  }};
  const api={store,getState:store.getState,withPrePost:(name,fn)=>(pid,ids,enable,opts)=>{
    assert.equal(name,'enable-mods');
    events.push(['filter',pid,[...ids],enable,opts.allowAutoDeploy]);
    return fn(pid,ids,enable,opts);
  },events:{emit:name=>events.push(name)},showErrorNotification:()=>events.push('notification'),
  emitAndAwait:async name=>{
    events.push(name);
    if(name===fault)throw Error(name);
    if(name==='did-remove-mods'){entered.resolve();await tail.promise;events.push('settled');}
  }};
  const h=stockScript().runInNewContext({
    path:path.win32,Bluebird:Promise,truthy:Boolean,log:level=>{if(level==='error')events.push('error');},
    getSafe:(obj,keys,fallback)=>keys.reduce((v,k)=>v?.[k],obj)??fallback,
    require:name=>{assert.equal(name,'../selectors');return {profileById:(s,id)=>s.persistent.profiles[id]};},
    safeCreateAction:(type,fn)=>(...args)=>({type,payload:fn(...args)}),
    batchDispatch:(store,actions)=>actions.forEach(a=>store.dispatch(a)),
    startActivity:()=>({type:'begin'}),stopActivity:()=>({type:'end'}),
    installPathForGame:()=>stagingPath,undeployMods:async()=>events.push('undeploy'),
    emitModRemoved:()=>events.push('removed'),modName:mod=>mod.id,
    getErrorMessageOrDefault:e=>e.message,unknownToError:e=>e,
    fs:{removeAsync:async target=>{
      assert.equal(target,directory);
      if(fault==='remove')throw Error('remove');
      if(disk) fs.renameSync(directory,path.join(disk.root,'retained-original'));
      staged=false;
    },ensureDirAsync:async target=>{
      assert.equal(target,directory);
      if(fault==='ensure')throw Error('ensure');
      if(disk) fs.mkdirSync(directory);
      staged=true;
    }},
  },{timeout:1000});
  async function remove() {
    const done=Promise.withResolvers();
    const manager={markRecentRemoval:name=>events.push(['mark',name])};
    h.onRemoveMod(api,[],manager,gameId,modId,error=>{
      events.push('callback');
      done.resolve({error,active});
    });
    const callback=await done.promise;
    await entered.promise;
    assert.equal(callback.active,true);
    assert.equal(active,false);
    assert.ok(events.indexOf('callback')<events.indexOf('end'));
    assert.equal(events.at(-1),'did-remove-mods');
    tail.resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(events.at(-1),'settled');
    return callback.error;
  }
  function restore() {
    const rebuilt=reconstructPlainOwner(input,selection,fingerprints);
    assert.deepEqual(rebuilt,original.persistent.mods[gameId][modId]);
    return new Promise(resolve=>h.onAddMod(api,gameId,rebuilt,resolve));
  }
  function snapshot() {
    // The fingerprint reader and the Redux objects share one realm in Vortex.
    // Bring the VM-created maps into the reader's realm, retaining undefined fields.
    const observed=structuredClone(state), reader={getState:()=>observed};
    const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
    const projection=readCollectionReleaseState(reader,selectors,{gameId,profileId});
    const stateSHA256=createHash('sha256').update(JSON.stringify(projection)).digest('hex');
    const args={gameId,profileId,modIds:[modId]};
    return {...inventory(observed),state:projection,stateSHA256,context:input.before.context,archive:input.archive,
      deploymentManifestSHA256:input.before.deploymentManifestSHA256,
      ...(record() && {fingerprints:readModRecordFingerprints(reader,selectors,args),
        lifecycle:readModLifecycle(reader,selectors,{testModReference:()=>false},
          {modIds:[modId],expectedStateSHA256:stateSHA256})})};
  }
  const compare=removed=>reviewRecordRoundtrip({input,selection,fingerprints,removed,restored:snapshot()});
  return {state,original,record,profile,modId,profileId,events,remove,restore,staged:()=>staged,
    snapshot,compare,input,disk,directory,
    sanitize:()=>h.sanitizeProfile(store,profile())};
}

if(process.platform==='win32') stock('2.12 record recreation alone leaves a missing payload on NTFS',async t=>{
  const m=model(true,'last',t);
  const {entry,packet,proof}=m.disk;
  assert.equal(await m.remove(),null);
  const removed=m.snapshot();
  assert.equal(fs.existsSync(m.directory),false);
  assert.equal(await m.restore(),null);
  const restored={...m.input,before:m.snapshot()};
  const review=previewOwnerRemoval(restored);
  const read=()=>prepareRemovalRehearsal(restored,review,[entry]);
  assert.equal(m.compare(removed).metadataMatched,true);
  assert.deepEqual(fs.readdirSync(m.directory),[]);
  assert.throws(read,/^Error: DISK_BASELINE_OWNER_ENTRIES$/);
  // Only the synthetic directory inside this test receives the verified bytes.
  fs.mkdirSync(path.dirname(m.disk.file));
  fs.copyFileSync(path.join(proof.restored.path,entry.relativePath),m.disk.file,fs.constants.COPYFILE_EXCL);
  const after=read();
  assert.equal(after.payloadSHA256,packet.payloadSHA256);
  assert.equal(after.reviewSHA256,packet.reviewSHA256);
  assert.notEqual(after.treeSHA256,packet.treeSHA256);
  assert.equal(m.compare(removed).nativeRestorationVerified,false);
});

for(const present of [false,true]) stock('2.12 remove and recreate retains '+(present?'disabled timestamps':'absent flag'),async()=>{
  const m=model(present);
  if(present) assert.deepEqual(m.profile().modState[m.modId],{enabled:false,enabledTime:1000,disabledTime:1500});
  assert.equal(Object.hasOwn(m.profile().modState,m.modId),present);
  assert.equal(await m.remove(),null);
  assert.deepEqual(m.events[0],['filter',m.profileId,[],false,false]);
  assert.equal(m.record(),undefined);
  assert.equal(m.staged(),false);
  assert.deepEqual(m.state.persistent.profiles,m.original.persistent.profiles);
  const removed=m.snapshot();
  assert.equal(await m.restore(),null);
  assert.equal(m.staged(),true);
  assert.deepEqual(structuredClone(m.state),m.original);
  const compared=m.compare(removed);
  assert.equal(compared.metadataMatched,true);
  // Release rows sort by ID. Removing then adding the first string key
  // moves it behind Other, which a first-match lookup can observe.
  assert.equal(compared.orderPreserved,false);
  assert.equal(compared.code,'OWNER_RECORD_ORDER_CHANGED');
  assert.deepEqual(m.events.filter(e=>typeof e==='string' && /^[A-Z]/.test(e)),['REMOVE_MOD','ADD_MOD']);
});

for(const fault of ['remove','did-remove-mod']) stock('2.12 swallows '+fault+' failure before REMOVE_MOD',async()=>{
  const m=model(true,fault);
  assert.equal(await m.remove(),null);
  assert.equal(m.staged(),fault==='remove');
  assert.ok(m.events.includes('error'));
  assert.deepEqual(m.state,m.original);
  assert.throws(()=>m.compare(m.snapshot()),/OWNER_RECORD_DRIFT/);
});

for(const fault of ['ensure','reject-action']) stock('2.12 create-mod partial outcome: '+fault,async()=>{
  const m=model(true,fault);
  assert.equal(await m.remove(),null);
  const removed=m.snapshot();
  const outcome=await m.restore();
  if(fault==='ensure') {
    assert.equal(outcome.message,'ensure');
    assert.deepEqual(structuredClone(m.state),m.original);
    assert.equal(m.staged(),false);
    // The reducer already ran. Matching metadata cannot prove disk success.
    const proof=m.compare(removed);
    assert.equal(proof.metadataMatched,true);
    assert.equal(proof.nativeRestorationVerified,false);
    assert.equal(proof.diskDeploymentVerified,false);
    assert.equal(proof.retryAllowed,false);
  } else {
    assert.equal(outcome,null);
    assert.equal(m.record(),undefined);
    assert.equal(m.staged(),true);
    assert.throws(()=>m.compare(removed),/OWNER_RECORD_DRIFT/);
  }
});

stock('2.12 enabled control proves the disable filter exercises the timestamp reducer',async()=>{
  const m=model();
  m.profile().modState[m.modId].enabled=true;
  assert.equal(await m.remove(),null);
  assert.deepEqual(m.events[0],['filter',m.profileId,[m.modId],false,false]);
  assert.ok(m.events.includes('SET_MOD_ENABLED') && m.events.includes('mods-enabled'));
  const flag=m.profile().modState[m.modId];
  assert.equal(flag.enabled,false);
  assert.equal(flag.enabledTime,1000);
  assert.ok(flag.disabledTime>1500);
});

stock('2.12 profile sanitation in the removal gap loses the disabled entry',async()=>{
  const m=model();
  assert.ok(Object.hasOwn(m.profile().modState,m.modId));
  assert.equal(await m.remove(),null);
  const removed=m.snapshot();
  m.sanitize();
  assert.equal(await m.restore(),null);
  assert.ok(!Object.hasOwn(m.profile().modState,m.modId));
  assert.notDeepEqual(structuredClone(m.state),m.original);
  assert.throws(()=>m.compare(removed),/OWNER_RECORD_DRIFT/);
});

stock('2.12 last owner retains enumeration order but later lookup metadata invalidates the comparison',async()=>{
  const m=model(true,'last');
  assert.equal(await m.remove(),null);
  const removed=m.snapshot();
  assert.equal(await m.restore(),null);
  const result=m.compare(removed);
  assert.equal(result.orderPreserved,true);
  assert.equal(result.status,'review_required');
  assert.equal(result.nativeRestorationVerified,false);
  m.record().attributes.description='modeled delayed enrichment';
  assert.throws(()=>m.compare(removed),/OWNER_RECORD_DRIFT/);
});
