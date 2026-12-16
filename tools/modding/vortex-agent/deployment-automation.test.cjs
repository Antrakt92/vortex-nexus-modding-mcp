'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {readDeploymentAutomation,setDeploymentAutomation} = require('./deployment-automation.cjs');

for (const hostVersion of ['2.11.0','2.12.0']) test(hostVersion + ' changes only the pinned auto-apply value and refuses restoration while deploy is pending', async t => {
  const gamePath = fs.mkdtempSync(path.join(os.tmpdir(),'vortex-deploy-setting-'));
  t.after(()=>fs.rmSync(gamePath,{recursive:true,force:true}));
  const gameId = 'cyberpunk2077', profileId='profile';
  const state = {settings:{automation:{deploy:true,enable:false},profiles:{nextProfileId:profileId}},
    persistent:{profiles:{[profileId]:{gameId}},mods:{},downloads:{},deployment:{needToDeploy:{[gameId]:true}}},
    session:{base:{activity:{},toolsRunning:{}},collections:{},notifications:{dialogs:[]}}};
  const api = {getState:()=>state,store:{dispatch:value=>{state.settings.automation.deploy=value;}}};
  const actions={setAutoDeployment:value=>value}, selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const util={getVortexPath:()=>gamePath};
  const admit=Object.assign(async()=>({hostVersion}),{revalidate(){}});
  let effects=0, verify;
  const run = (expectedEnabled,enabled)=>setDeploymentAutomation(api,actions,selectors,util,
    {expectedEnabled,enabled,gameId,profileId,gamePath},admit,async(work,check)=>{check(); effects++; return work();},fn=>{verify=fn;});
  await assert.rejects(run(false,true),/FLAG_CHANGED/);
  const disabled = await run(true,false);
  assert.deepEqual(disabled,{enabled:false,previousEnabled:true,globalSetting:true,deploymentManifestPreserved:true});
  assert.equal(state.settings.automation.enable,false);
  assert.doesNotThrow(verify);
  await assert.rejects(run(false,true),/DEPLOYMENT_PENDING/);
  assert.equal(effects,1);
  const {readNativeHostActivity}=require('./native-preflight.cjs');
  function observe() {
    const {pendingDeployment,idle}=readDeploymentAutomation(api,selectors,util,{gameId,profileId});
    const {activity}=readNativeHostActivity(api,selectors,util,{gameId,profileId});
    return {pendingDeployment,idle,deploymentPending:activity.deploymentPending};
  }
  assert.deepEqual(observe(),{pendingDeployment:true,idle:true,deploymentPending:false});
  state.session.base.activity.mods=['deployment_pending'];
  assert.deepEqual(observe(),{pendingDeployment:true,idle:false,deploymentPending:true});
  state.session.base.activity.mods=[];
  const pending = state.persistent.deployment.needToDeploy;
  for (const invalid of [[], Object.setPrototypeOf([], null), new Date(0)]) {
    state.persistent.deployment.needToDeploy = invalid;
    assert.throws(() => readDeploymentAutomation(api,selectors,util,{gameId,profileId}),/SOURCE_UNAVAILABLE/);
    await assert.rejects(run(false,true),/SOURCE_UNAVAILABLE/);
    assert.equal(effects,1);
  }
  state.persistent.deployment.needToDeploy = pending;
  state.persistent.deployment.needToDeploy[gameId]=false;
  assert.deepEqual(observe(),{pendingDeployment:false,idle:true,deploymentPending:false});
  assert.equal((await run(false,true)).enabled,true);
  assert.doesNotThrow(verify);
});
