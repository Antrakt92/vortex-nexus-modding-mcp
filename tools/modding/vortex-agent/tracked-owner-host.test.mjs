import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertTrackedArchiveGeneration, assertTrackedOwnerHostQuiet, assertTrackedOwnerRoots } from './tracked-owner-host.mjs';
import { stageTrackedOwnerWindow } from './tracked-owner-window.mjs';

const profileId='fixture';
const state=()=>({
  settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId},automation:{deploy:false}},
  persistent:{profiles:{[profileId]:{gameId:'cyberpunk2077'}},deployment:{needToDeploy:{}},downloads:{files:{}}},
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
    x=>{x.persistent.downloads.files.pending={state:'started'};},
  ]){
    const current=state();
    change(current);
    assert.throws(()=>assertTrackedOwnerHostQuiet(current,profileId),/TRACKED_HOST_BUSY_OR_PROFILE_CHANGED/);
  }
});

test('a live request without bound launch and start receipts cannot reach custody',async()=>{
  await assert.rejects(stageTrackedOwnerWindow(undefined,undefined,undefined),/TRACKED_WINDOW_PLAN/);
});

test('a pinned pre-existing deployment flag can be preserved with automation disabled',()=>{
  const current=state();
  current.persistent.deployment.needToDeploy.cyberpunk2077=true;
  assert.doesNotThrow(()=>assertTrackedOwnerHostQuiet(current,profileId,true));
  current.settings.automation.deploy=true;
  assert.throws(()=>assertTrackedOwnerHostQuiet(current,profileId,true),/TRACKED_HOST_BUSY_OR_PROFILE_CHANGED/);
});

test('preflight volume identities reject a new directory at the same staging path',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-root-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const plan={filesystemIds:{}};
  for(const [key,field] of [['game','gamePath'],['stage','stagingPath'],['downloads','downloadPath']]){
    plan[key]=path.join(root,key);
    await fs.mkdir(plan[key]);
    const stat=await fs.stat(plan[key],{bigint:true});
    plan.filesystemIds[field]=stat.dev+':'+stat.ino;
  }
  assert.doesNotThrow(()=>assertTrackedOwnerRoots(plan));
  await fs.rename(plan.stage,plan.stage+'-before');
  await fs.mkdir(plan.stage);
  assert.throws(()=>assertTrackedOwnerRoots(plan),/TRACKED_HOST_ROOT_GENERATION_CHANGED/);
});

test('archive generation binds the physical file even when replacement bytes match',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-owner-archive-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const archive=path.join(root,'original.zip');
  await fs.writeFile(archive,'fixture');
  const stat=await fs.stat(archive,{bigint:true});
  const pin=createHash('sha256').update([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')).digest('hex');
  assert.doesNotThrow(()=>assertTrackedArchiveGeneration(archive,pin));
  await fs.rename(archive,archive+'.before');
  await fs.writeFile(archive,'fixture');
  assert.throws(()=>assertTrackedArchiveGeneration(archive,pin),/TRACKED_HOST_ARCHIVE_GENERATION_CHANGED/);
});
