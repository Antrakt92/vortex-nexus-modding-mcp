'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {readNativeHostActivity}=require('./native-preflight.cjs');
const {safe}=require('./serialization.cjs');
const {fixtureDirectory}=require('./test-fixture-directory.cjs');

const args={gameId:'cyberpunk2077',profileId:'p'};
function fixture(base={toolsRunning:{},activity:{}}) {
  const state={session:{base},persistent:{profiles:{p:{gameId:args.gameId}}},settings:{profiles:{nextProfileId:'p'}}};
  const api={getState:()=>state};
  const selectors={activeGameId:()=>args.gameId,activeProfileId:()=>args.profileId};
  return {api,state,read:(temp=os.tmpdir())=>readNativeHostActivity(api,selectors,{getVortexPath:()=>temp},args)};
}
test('stock empty mod group and tools are distinct from unavailable activity',()=>{
  const f=fixture(), view=f.read();
  assert.deepEqual(view.activity,{available:true,runningToolCount:0,modActivityCount:0,otherActivityCount:0,
    deploying:false,deploymentPending:false,purging:false});
  assert.equal(view.shutdownPermit,false);
  assert.equal(view.nativeEffects,false);
  const physical=fs.statSync(os.tmpdir(),{bigint:true});
  assert.deepEqual(view.nativeTemp,{path:fs.realpathSync.native(os.tmpdir()),nodeId:`${physical.dev}:${physical.ino}`});
  assert.deepEqual(safe(view,f.api,'read_native_host_activity'),view);
  assert.equal(f.read('relative').nativeTemp,null);
});
test('native temp refuses an ordinary directory replacement during observation',t=>{
  const root=fixtureDirectory(t,path.resolve(__dirname,'../../../local-state'),'native-host-activity-test-');
  const temp=path.join(root,'native-temp'), previous=path.join(root,'previous-temp');
  fs.mkdirSync(temp);
  const original=fs.lstatSync;
  let replaced=false;
  t.mock.method(fs,'lstatSync',(target,...options)=>{
    const observed=original(target,...options);
    if(target===temp && !replaced){
      fs.renameSync(temp,previous);
      fs.mkdirSync(temp);
      replaced=true;
    }
    return observed;
  });
  const view=fixture().read(temp);
  assert.equal(replaced,true);
  assert.equal(view.nativeTemp,null);
  assert.equal(view.activity.available,true);
  assert.equal(view.shutdownPermit,false);
});
test('counts and checks deployment/purge without exporting activity labels or executable paths',()=>{
  const view=fixture({toolsRunning:{'private-process':{}},activity:{mods:['deployment','purging','deployment_pending','private-task'],
    unrelated:['private-job']}}).read();
  assert.deepEqual(view.activity,{available:true,runningToolCount:1,modActivityCount:4,otherActivityCount:1,
    deploying:true,deploymentPending:true,purging:true});
  assert.doesNotMatch(JSON.stringify(view), /private-/);
});
test('malformed groups, accessor elements, untracked state and profile switch cannot be interpreted as idle',()=>{
  const accessor=[];
  Object.defineProperty(accessor,0,{get(){throw Error('must not evaluate');}});
  for(const base of [{},{toolsRunning:null,activity:{}},{toolsRunning:{},activity:{mods:'deployment'}},
    {toolsRunning:{},activity:{mods:accessor}}]) {
    const view=fixture(base).read();
    assert.equal(view.activity.available,false);
    assert.equal(view.activity.runningToolCount,null);
    assert.equal(view.activity.deploying,null);
  }
  const f=fixture();
  f.state.settings.profiles.nextProfileId='another-profile';
  assert.throws(f.read,/NATIVE_HOST_ACTIVITY_CONTEXT_CHANGED/);
});
