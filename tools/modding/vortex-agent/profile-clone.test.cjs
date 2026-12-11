'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {cloneActiveCyberpunkProfile} = require('./profile-clone.cjs');

function fixture(t,hostVersion='2.11.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'vortex-clone-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const gameId = 'cyberpunk2077', profileId = 'current';
  const real = fs.realpathSync.native(root);
  const parent = path.join(real,gameId,'profiles'), source = path.join(parent,profileId);
  fs.mkdirSync(path.join(source,'settings'),{recursive:true});
  fs.mkdirSync(path.join(real,'temp'));
  fs.writeFileSync(path.join(source,'settings','prefs.txt'),'fixture private data');
  fs.writeFileSync(path.join(real,'vortex.deployment.json'),'baseline');
  const state = {settings:{profiles:{nextProfileId:profileId}},session:{base:{activity:{},toolsRunning:{}},
    notifications:{dialogs:[]},collections:{}},persistent:{profiles:{[profileId]:{id:profileId,gameId,name:'Original',
      features:{test:true},modState:{one:{enabled:true,enabledTime:123},two:{enabled:false,disabledTime:456}}}},
    mods:{[gameId]:{one:{state:'installed'},two:{state:'installed'}}},downloads:{files:{}}}};
  const api = {getState:()=>state,store:{dispatch:profile=>{ state.persistent.profiles[profile.id]=profile; }}};
  const actions = {setProfile:value=>value}, selectors = {activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const util = {getVortexPath:key=>key==='userData'?real:path.join(real,'temp')};
  const admit = Object.assign(async()=>({hostVersion}),{revalidate() {}});
  let effects = 0, verify;
  const run = (cloneName='AUDIT5 Rollback')=>cloneActiveCyberpunkProfile(api,actions,selectors,util,
    {gameId,profileId,cloneName,requestId:'clone_fixture_1',gamePath:real},admit,async (work,guard)=>{
      guard(); effects++; return work();
    },check=>{verify=check;});
  return {run,state,parent,source,verify:()=>verify(),effects:()=>effects};
}

for (const hostVersion of ['2.11.0','2.12.0']) test(hostVersion + ' clone preserves all profile flags, copies ordinary files without aliases and keeps the original active',async t=>{
  const f = fixture(t,hostVersion), before = structuredClone(f.state.persistent.profiles.current);
  const result = await f.run();
  assert.equal(result.profileActivated,false);
  assert.equal(result.profileFileCount,1);
  assert.deepEqual(f.state.persistent.profiles.current,before);
  assert.deepEqual(f.state.persistent.profiles[result.clonedProfileId],{...before,id:result.clonedProfileId,name:'AUDIT5 Rollback'});
  assert.equal(f.state.settings.profiles.nextProfileId,'current');
  const original = path.join(f.source,'settings','prefs.txt');
  const copy = path.join(f.parent,result.clonedProfileId,'settings','prefs.txt');
  assert.deepEqual(fs.readFileSync(copy),fs.readFileSync(original));
  assert.notEqual(fs.statSync(copy,{bigint:true}).ino,fs.statSync(original,{bigint:true}).ino);
  assert.doesNotThrow(f.verify);
  fs.appendFileSync(copy,'changed');
  assert.throws(f.verify,/PROFILE_CLONE_COPY_CHANGED/);
});

test('clone refuses an existing name, active operations or aliased source before effect',async t=>{
  const f = fixture(t);
  await assert.rejects(f.run('original'),/PROFILE_CLONE_DESTINATION_EXISTS/);
  f.state.session.base.activity.mods=['deployment'];
  await assert.rejects(f.run(),/PROFILE_CLONE_HOST_BUSY/);
  delete f.state.session.base.activity.mods;
  f.state.persistent.mods.cyberpunk2077.one.rules=[{type:'requires',reference:{id:'two'}}];
  await assert.rejects(f.run(),/PROFILE_CLONE_DEPENDENCIES_UNREVIEWED/);
  delete f.state.persistent.mods.cyberpunk2077.one.rules;
  fs.linkSync(path.join(f.source,'settings','prefs.txt'),path.join(f.source,'duplicate.txt'));
  await assert.rejects(f.run(),/PROFILE_CLONE_PATH_CHANGED/);
  assert.equal(f.effects(),0);
});
