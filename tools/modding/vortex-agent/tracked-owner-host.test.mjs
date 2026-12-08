import assert from 'node:assert/strict';
import test from 'node:test';
import { assertTrackedOwnerHostQuiet } from './tracked-owner-host.mjs';
import { stageTrackedOwnerWindow } from './tracked-owner-window.mjs';

const profileId='fixture';
const state=()=>({
  settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId},automation:{deploy:false}},
  persistent:{profiles:{[profileId]:{gameId:'cyberpunk2077'}},deployment:{needToDeploy:{}}},
  session:{collections:{},notifications:{dialogs:[]},base:{activity:{mods:[]},toolsRunning:{}}},
});

test('live host predicate requires stable profile, disabled automation and a quiet current renderer',()=>{
  assert.doesNotThrow(()=>assertTrackedOwnerHostQuiet(state(),profileId));
  for(const change of [
    x=>{x.settings.profiles.nextProfileId='another';},
    x=>{x.settings.automation.deploy=true;},
    x=>{x.persistent.deployment.needToDeploy.cyberpunk2077=true;},
    x=>{x.session.base.activity.mods=['deployment'];},
    x=>{x.session.base.toolsRunning.game={};},
    x=>{x.session.collections.activeSession={};},
    x=>{x.session.notifications.dialogs.push({});},
  ]){
    const current=state();
    change(current);
    assert.throws(()=>assertTrackedOwnerHostQuiet(current,profileId),/TRACKED_HOST_BUSY_OR_PROFILE_CHANGED/);
  }
});

test('a live request without bound launch and start receipts cannot reach custody',async()=>{
  await assert.rejects(stageTrackedOwnerWindow(undefined,undefined,undefined),/TRACKED_WINDOW_PLAN/);
});
