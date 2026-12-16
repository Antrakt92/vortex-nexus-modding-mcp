import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inventory,ownerFixture} from './owner-restore-fixture.mjs';
import {reconstructPlainOwner,reviewRecordInput,reviewRecordRoundtrip} from './owner-record-restore.mjs';
import {reviewOwnerInput} from './owner-review.mjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {previewOwnerRemoval} from './owner-removal-review.mjs';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const cli=(mode,x)=>reviewOwnerInput([mode,digest(x)],[Buffer.from(JSON.stringify(x))]);
function snapshots(present=true,edit) {
  const {input,selection,fingerprints,native}=ownerFixture(present,edit);
  const {before,modId,archive}=input;
  const {context,deploymentManifestSHA256}=before;
  const {gameId,profileId}=context;
  delete native.persistent.mods[gameId][modId];
  const state=readCollectionReleaseState({getState:()=>native},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId});
  const removed=structuredClone({...inventory(native),context,state,stateSHA256:digest(state),archive,deploymentManifestSHA256});
  const restored=structuredClone({...before,archive,fingerprints});
  return {input,selection,fingerprints,removed,restored};
}

test('reconstruction matches the exact plain record and never emits an action or private archive name',async()=>{
  for(const present of [false,true]) {
    const {input,selection,fingerprints,native}=ownerFixture(present);
    const packet={input,selection,fingerprints};
    assert.deepEqual(reconstructPlainOwner(input,selection,fingerprints),native.persistent.mods.cyberpunk2077[input.modId]);
    const proof=await cli('record-check',packet);
    assert.deepEqual(proof,reviewRecordInput(packet));
    assert.equal(proof.reviewSHA256,digest(previewOwnerRemoval(input)));
    assert.equal(proof.recordReconstructable,true);
    assert.equal(proof.removalSupported,false);
    assert.ok(!JSON.stringify(proof).includes(selection.fileName));
    await assert.rejects(cli('record-check',{...packet,apply:true}),/OWNER_REVIEW_FIELDS/);
    const samples=snapshots(present);
    const comparison=await cli('record-compare',samples);
    assert.equal(comparison.metadataMatched,true);
    assert.equal(comparison.restoredSHA256,input.before.stateSHA256);
    for(const key of ['nativeEffects','removalSupported','retryAllowed','nativeRestorationVerified','diskDeploymentVerified'])
      assert.equal(comparison[key],false);
  }
});

test('release hash alone cannot qualify date or undefined field reconstruction',()=>{
  const base=ownerFixture();
  for(const edit of [m=>m.attributes.installTime=new Date(m.attributes.installTime),m=>m.rules=undefined]) {
    const x=ownerFixture(true,edit);
    assert.equal(x.input.before.stateSHA256,base.input.before.stateSHA256);
    assert.notEqual(x.fingerprints.records[0].recordDigest,base.fingerprints.records[0].recordDigest);
    assert.throws(()=>reviewRecordInput(x),/OWNER_RECORD_FINGERPRINTS/);
  }
  for(const edit of [m=>m.attributes.extra='lookup',m=>m.rules=[],m=>m.attributes.patches={},
    m=>m.attributes.fileList=['extra'],m=>m.fileOverrides=[]]) {
    assert.throws(()=>reviewRecordInput(ownerFixture(true,edit)),/OWNER_RECORD_PROJECTION/);
  }
});

test('rejects altered selection, archive and fingerprint bindings',()=>{
  for(const change of [
    x=>x.selection.fileName='different.zip',x=>x.selection.ownerId='Other',x=>x.selection.size++,
    x=>x.selection.version='2',x=>x.selection.profileId='other',x=>x.selection.downloadId='other',
    x=>x.selection.nexusModId++,x=>x.selection.nexusFileId++,x=>x.selection.md5='b'.repeat(32),
    x=>x.selection.installTime='2026-02-31T12:00:00.000Z',x=>x.selection.hidden=true,
    x=>x.input.archive.format='rar5',x=>x.fingerprints.records[0].recordDigest=digest('other'),
    x=>x.fingerprints.records[0].attributeFields.pop(),x=>x.fingerprints.records.push(x.fingerprints.records[0]),
  ]) {
    const x=ownerFixture();
    change(x);
    assert.throws(()=>reviewRecordInput(x),/OWNER_RECORD_/,String(change));
  }
});

test('swallowed removal errors, loss of prior disabled flags and unrelated changes fail comparison',()=>{
  for(const change of [
    x=>x.removed.state=structuredClone(x.input.before.state),
    x=>x.removed.state.tags.pop(),x=>x.restored.state.raw.mods.pop(),
    x=>x.removed.state.raw.profiles[0].modState={},x=>x.restored.state.raw.profiles[0].recordSHA256=digest('clock'),
    x=>x.restored.state.raw.downloads[0].recordSHA256=digest('renamed'),
    x=>x.removed.state.automation.deploy=true,x=>x.restored.state.otherGames.newGame=digest('new'),
    x=>x.restored.lifecycle.modCount++,x=>x.removed.context.profileId='other',
    x=>x.restored.archive.archiveGenerationSHA256=digest('new'),
    x=>x.removed.deploymentManifestSHA256=digest('new'),x=>x.restored.fingerprints.records.pop(),
  ]) {
    const x=snapshots();
    change(x);
    for(const s of [x.removed,x.restored]) s.stateSHA256=digest(s.state);
    assert.throws(()=>reviewRecordRoundtrip(x),/OWNER_RECORD_/,String(change));
  }
});

test('selection follows registration descriptor and ID restrictions before reading field values',()=>{
  let reads=0;
  for(const unsafe of [
    s=>new Proxy(s,{get(){++reads;}}),
    s=>Object.defineProperty(s,'ownerId',{get(){++reads;return 'Original 1.0';}}),
    s=>Object.defineProperty(s,'extra',{value:true}),
    s=>Object.assign(s,{[Symbol('extra')]:1}),
    s=>Object.setPrototypeOf(s,{other:1}),
  ]) {
    const x=ownerFixture();
    x.selection=unsafe(x.selection);
    assert.throws(()=>reviewRecordInput(x),/OWNER_RECORD_SELECTION/);
  }
  assert.equal(reads,0);
  for(const [field,value] of [['ownerId','45'],['downloadId','constructor'],
    ['profileId','__proto__'],['profileId','a'.repeat(129)],['ownerId','4294967294']]) {
    const x=ownerFixture();
    x.selection[field]=value;
    assert.throws(()=>reviewRecordInput(x),/OWNER_RECORD_SELECTION/);
  }
});

test('ordered inventories and exact download association are independent of sorted state hashes',()=>{
  const x=snapshots();
  assert.equal(reviewRecordInput(x).appendPreservesOrder,false);
  assert.equal(reviewRecordRoundtrip(x).orderPreserved,true);
  x.restored.ownerOrder.reverse();
  const changed=reviewRecordRoundtrip(x);
  assert.equal(changed.status,'held');
  assert.equal(changed.orderPreserved,false);
  assert.equal(changed.metadataMatched,true);
  for(const sample of [x.input.before,x.removed,x.restored]) {
    const saved=sample.ownerOrder;
    sample.ownerOrder=[];
    assert.throws(()=>reviewRecordRoundtrip(x),/OWNER_RECORD_ORDER/);
    sample.ownerOrder=saved;
    sample.marker.installedModId='other';
    assert.throws(()=>reviewRecordRoundtrip(x),/OWNER_RECORD_MARKER/);
    sample.marker.installedModId=x.input.modId;
  }
});

test('only the removal gap changes order and the comparison keeps each phase distinct',async()=>{
  const packet=snapshots(true,(_owner,state)=>{
    const mods=state.persistent.mods.cyberpunk2077;
    mods.Third={...mods.Other,id:'Third'};
  });
  packet.reopened=structuredClone(packet.restored);
  packet.removed.ownerOrder.reverse();
  const result=await cli('record-reopen',packet);
  assert.equal(result.status,'held');
  assert.equal(result.removedOrderPreserved,false);
  assert.equal(result.immediateOrderPreserved,true);
  assert.equal(result.reopenedOrderPreserved,true);
});

test('fresh hydration must match independently and cannot hide an earlier ordering change',async()=>{
  for(const phase of ['restored','reopened']) {
    const packet=snapshots();
    packet.reopened=structuredClone(packet.restored);
    const ok=await cli('record-reopen',packet);
    assert.equal(ok.status,'review_required');
    assert.equal(ok.nativeRestorationVerified,false);
    packet[phase].ownerOrder.reverse();
    const result=await cli('record-reopen',packet);
    assert.equal(result.status,'held');
    assert.equal(result.immediateOrderPreserved,phase!=='restored');
    assert.equal(result.reopenedOrderPreserved,phase!=='reopened');
    assert.notEqual(result.observedOrderSHA256[2],result.observedOrderSHA256[3]);
    packet[phase].marker.installedModId='other';
    await assert.rejects(cli('record-reopen',packet),/OWNER_RECORD_MARKER/);
  }
  await assert.rejects(cli('record-reopen',snapshots()),/OWNER_REVIEW_FIELDS/);
});

test('a substring or malformed key list cannot stand in for an installed download marker',()=>{
  for(const recordKeys of ['uninstalled',['installed'],['installed','installed'],[null]]) {
    const packet=ownerFixture();
    const {before}=packet.input;
    before.state.raw.downloads[0].recordKeys=recordKeys;
    before.lifecycle.stateSHA256=before.stateSHA256=digest(before.state);
    assert.throws(()=>reviewRecordInput(packet),/OWNER_RECORD_MARKER/);
  }
});
