import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {fixture} from './tracked-window-fixture.mjs';
import {patchCase} from './tracked-update-fixture.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {companionRenderer212,metadataRenderer212} from './tracked-update-renderers.mjs';
import hosts from './official-vortex-hosts.cjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';
import {compareTrackedOwnerPersistedState,inspectEnrichedRegistration,
  inspectEnrichedRegistrationPair} from './tracked-owner-persisted-readback.mjs';
import {inspectEnrichedWindowEvidence,inspectTrackedWindowCounts} from './tracked-window-counts.mjs';

const gameId='cyberpunk2077',profileId='profile-test',scope={gameId,profileId};
const hash=x=>createHash('sha256').update(x).digest('hex');
const digest=x=>hash(JSON.stringify(x));
const context={...scope,gamePath:'D:\\Synthetic\\Game',downloadPath:'D:\\Synthetic\\Downloads',stagingPath:'D:\\Synthetic\\Stage',
  filesystemIds:{gamePath:'763:10',stagingPath:'763:11',downloadPath:'763:12'}};
const manifest=hash('manifest');
const extra={allowRating:true,author:'fixture author',category:7,description:'metadata',endorsed:'Undecided',
  pictureUrl:'fixture',shortDescription:'sample'};
const member=path=>({path,bytes:500,sha256:hash(path)});
function source(i){
  const archive={modId:100+i,fileId:200+i,requestId:'download-request-'+i,downloadId:'download-'+i,
    format:'zip',archiveFilename:'owner-'+i+'.zip',version:'1.0',bytes:4096,sha256:hash('zip'+i),md5:hash('md5'+i).slice(0,32)};
  const script=member('r6/scripts/Fixture'+i+'/Main.reds');
  if(i===1){
    const audio=member('red4ext/plugins/AudioXL/sounds/Fixture1/alarm.mp3');
    const fileList=[audio,script].map(({path})=>({path,md5:hash(path).slice(0,32)}));
    return patchCase(archive,script,{other:[audio],fileList});
  }
  const payloadText=JSON.stringify({packages:[{nexusModId:archive.modId,nexusFileId:archive.fileId,
    archiveSHA256:archive.sha256,archiveMD5:archive.md5,archiveBytes:archive.bytes,version:'1.0',files:[script]}]});
  return {kind:'original',payloadText,packages:[{...archive,manifestSHA256:hash(payloadText)}]};
}

// Stock projections and tagged field digests come from two independent production readers.
function scenario(enriched=[1],change=()=>{},count=2){
  const review={schema:'tracked-single-window/4',profileId,sources:Array.from({length:count},(_,i)=>source(i))};
  const {windows:[window]}=prepareTrackedUpdate(review);
  const modIds=window.packages.map(p=>p.archiveFilename.slice(0,-4));
  const mods={Existing:{id:'Existing',type:'',state:'installed',attributes:{name:'Existing'}}};
  const profiles=Object.fromEntries([profileId,'other'].map(id=>[id,{id,gameId,modState:{Existing:{enabled:true}}}]));
  const files={local:{state:'finished',game:[gameId],size:33}};
  const native={settings:{profiles:{nextProfileId:profileId},
    automation:{deploy:false,start:false,enable:false,install:false,minimized:true}},
    persistent:{profiles,mods:{[gameId]:mods},downloads:{files}}};
  const api={getState:()=>native},selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const observe=()=>{
    const state=readCollectionReleaseState(api,selectors,scope);
    return {context,state,stateSHA256:digest(state),deploymentManifestSHA256:manifest};
  };
  for(const p of window.packages)files[p.downloadId]={state:'finished',game:[gameId],size:p.bytes,localPath:p.archiveFilename};
  const before=observe();
  const baseline={context,observedAtUTC:'2026-01-01T00:00:00.000Z',
    deploymentManifestSHA256:manifest,protectedStateSHA256:before.stateSHA256,
    planned:modIds.map(ownerId=>({ownerId,archiveGenerationSHA256:hash(ownerId)}))};
  const {rows,updateReviewSHA256,updateBaselineSHA256,patchedPayloadFile,patchedPayloadSHA256}=prepareWindowRows(window,baseline);
  const launch={schema:updateSchema,updateReviewSHA256,updateBaselineSHA256,
    ...(patchedPayloadFile?{patchedPayloadFile,patchedPayloadSHA256}:{})};
  const plan={...launch,...scope,rows,appVersion:'2.12.0',appAsarSHA256:metadataRenderer212,
    exeSHA256:hosts.officialLocalInstallHost('2.12.0').provenance.vortexExeSha256,approved:true,exclusiveWindow:true,
    game:context.gamePath,stage:context.stagingPath,downloads:context.downloadPath,
    filesystemIds:context.filesystemIds,deploymentManifestSHA256:manifest};
  const markers=rows.map(({selection:s,collectionInstallSpec},i)=>{
    const {ownerId,downloadId,nexusModId,nexusFileId,version,fileName,md5,size,installTime}=s;
    mods[ownerId]={id:ownerId,state:'installed',type:'',archiveId:downloadId,installationPath:ownerId,
      attributes:{name:ownerId,version,fileName,fileSize:size,installTime,fileMD5:md5,source:'nexus',downloadGame:gameId,
        modId:nexusModId,fileId:nexusFileId,...structuredClone(collectionInstallSpec),...(enriched.includes(i)?extra:{})}};
    files[downloadId].installed={gameId,modId:ownerId};
    return {nexusModId,nexusFileId,availability:'finished',duplicateCandidates:false,
      candidates:[{downloadId,state:'finished',size,installedModId:ownerId}]};
  });
  change({owners:modIds.map(id=>mods[id]),mods,profiles,files});
  const after=observe();
  const downloadMarkers={status:'ok',observationComplete:true,errors:[],gameId,context,files:markers,
    inventorySHA256:after.stateSHA256,inventoryCount:after.state.raw.downloads.length,
    source:'release-state+reconcile_operation+tracked-original+installed-markers'};
  const input={plan,before,after,downloadMarkers};
  const fingerprints=readModRecordFingerprints(api,selectors,{...scope,modIds});
  return {candidate:{input,fingerprints},baseline,launch,review};
}

const inspect=({input,fingerprints})=>inspectEnrichedRegistration(input,fingerprints);
const pair=candidate=>({candidate,stock:structuredClone(candidate)});

test('each fully verified owner remains disabled, with enrichment on one, some or all owners',()=>{
  for(const [count,changed] of [[1,[0]],[2,[1]],[2,[0]],[2,[0,1]],[8,[0,1,2,3,4,5,6,7]]]){
    const {candidate}=scenario(changed,undefined,count);
    const {input}=candidate;
    const saved=structuredClone(candidate);
    assert.throws(()=>compareTrackedOwnerPersistedState(input),/DISABLED_OWNER_MISMATCH/);
    const result=inspect(candidate);
    assert.equal(result.strictReadbackRefused,true);
    assert.equal(result.strictCode,'TRACKED_READBACK_DISABLED_OWNER_MISMATCH');
    assert.equal(result.schema,'tracked-update-enriched-observation/1');
    assert.equal(result.retryAllowed,false);
    assert.equal(result.settlementAllowed,false);
    assert.deepEqual(result.enriched.map(x=>x.index),changed);
    assert.deepEqual(result.installed.map(x=>x.enabled),Array(count).fill(false));
    assert.deepEqual(result,inspectEnrichedRegistrationPair(input.plan,pair(candidate)));
    assert.deepEqual(candidate,saved);
    assert.ok(!JSON.stringify(result).includes(extra.author));
    assert.throws(()=>compareTrackedOwnerPersistedState(input),/DISABLED_OWNER_MISMATCH/);
  }
  const {candidate}=scenario([]);
  assert.equal(compareTrackedOwnerPersistedState(candidate.input).installed.length,2);
  assert.throws(()=>inspect(candidate),/ENRICHMENT_SCOPE/);
});

test('post-restart fingerprints must still identify the exact supported boolean and endorsement domains',()=>{
  for(const [name,value] of [['allowRating',1],['allowRating','false'],['endorsed',true],['endorsed','unknown']]){
    const {candidate}=scenario([1],({owners})=>owners[1].attributes[name]=value);
    assert.throws(()=>inspect(candidate),/TRACKED_ENRICHMENT_VALUE/);
  }
  for(const endorsed of ['Undecided','Endorsed','Abstained','Disabled']){
    const {candidate}=scenario([1],({owners})=>Object.assign(owners[1].attributes,{allowRating:false,endorsed}));
    assert.equal(inspect(candidate).status,'evidence_only');
  }
});

test('metadata proof cannot explain changes outside seven exact keys including hidden patch attributes',()=>{
  for(const edit of [
    o=>delete o.attributes.category,o=>o.attributes.newestFileId=555,o=>o.attributes.futureKey='',
    o=>o.attributes.name='Changed',o=>o.attributes.fileSize++,o=>o.attributes.fileName='different.zip',
    o=>o.attributes.installTime='2026-01-02T00:00:00.000Z',o=>o.attributes.fileList.reverse(),
    o=>o.attributes.patches['r6/scripts/Fixture1/Main.reds']='DDCCBBAA',o=>o.attributes.fileList[0].md5=hash('edit').slice(0,32),
    o=>o.rules=[],o=>o.fileOverrides=[],o=>o.futureField='changed',
  ]){
    const {candidate}=scenario([1],({owners})=>edit(owners[1]));
    assert.throws(()=>inspect(candidate),/TRACKED_ENRICHMENT_/,String(edit));
  }
});

test('a second error, projection drift or competing download cannot be hidden behind the first mismatch',()=>{
  for(const change of [
    ({profiles})=>profiles.other.modState['owner-1']={enabled:false},
    ({mods})=>mods.Existing.attributes.description='other owner',
    ({files})=>files.local.extra='unrelated',
    ({files})=>delete files['download-1'].installed,
  ])assert.throws(()=>inspect(scenario([0],change).candidate),/TRACKED_READBACK_/);
  for(const alter of [
    ({plan})=>plan.appAsarSHA256=companionRenderer212,
    ({downloadMarkers:m})=>delete m.source,
    ({downloadMarkers:m})=>m.inventoryCount++,
    ({downloadMarkers:m})=>m.inventorySHA256=hash('borrowed'),
    ({downloadMarkers:m})=>m.files.pop(),
    ({downloadMarkers:m})=>m.files[1].duplicateCandidates=true,
    ({downloadMarkers:m})=>m.files[1].candidates[0].installedModId='other',
    ({downloadMarkers:m})=>m.files[0].candidates[0].downloadId='other',
    ({after})=>after.state.raw.profiles.pop(),
    ({plan})=>plan.rows[1].unchangedSHA256=hash('different'),
  ]){
    const {candidate}=scenario([0]);
    alter(candidate.input);
    assert.throws(()=>inspect(candidate),/TRACKED_/,String(alter));
  }
});

test('both digest domains must agree for every owner, in launch order, on both hosts',()=>{
  for(const edit of [
    f=>f.records.reverse(),f=>f.records.pop(),f=>f.records.push(f.records[1]),
    f=>f.records[0].recordDigest=hash('wrong'),
    f=>f.records[1].attributeFields.pop(),f=>f.records[1].rules={type:'array',present:true},
    f=>f.profileId='other',f=>f.records[1].modId='other',f=>f.nativeEffects=true,
  ]){
    const {candidate}=scenario();
    edit(candidate.fingerprints);
    assert.throws(()=>inspect(candidate),/TRACKED_ENRICHMENT_/,String(edit));
  }
  const {candidate}=scenario();
  const stock=scenario([1],({owners})=>owners[1].attributes.author='changed').candidate;
  inspect(stock);
  const run=stock=>inspectEnrichedRegistrationPair(candidate.input.plan,{candidate,stock});
  assert.throws(()=>run(stock),/ENRICHMENT_CHANGED/);
  assert.throws(()=>run({...stock,input:candidate.input}),/ENRICHMENT_CHANGED/);
  assert.throws(()=>run({...stock,fingerprints:candidate.fingerprints}),/ENRICHMENT_CHANGED/);
  assert.throws(()=>run({...stock,input:{...candidate.input,plan:{}}}),/ENRICHMENT_PLAN/);
});

// Entirely synthetic JSON ledgers. The helper supplies no live transport.
async function retained(t,edit=()=>{}){
  const {candidate,baseline,launch,review}=scenario([0,1]);
  const {input}=candidate;
  const {file,pins}=await fixture(t,2,{chain:{index:0,baseline,rows:input.plan.rows,candidate:metadataRenderer212,
    after:input.after.stateSHA256,inventoryCount:input.downloadMarkers.inventoryCount},
  edit(name,row){
    if(name==='LAUNCH.json'){
      Object.assign(row,launch);
      input.plan=JSON.parse(JSON.stringify(row));
    }
    if(row?.comparison)row.comparison=inspect(candidate);
    edit(name,row);
  }});
  await fs.writeFile(join(file,'..','UPDATE-REVIEW.json'),JSON.stringify(review)+'\n',{flag:'wx'});
  return {pins:{file,...pins},observations:pair(candidate)};
}

test('complete released ledger and separate stock pair qualify only for the supplementary SDK',async t=>{
  const {pins,observations}=await retained(t);
  await assert.rejects(inspectTrackedWindowCounts(pins),/TRACKED_COUNTS_READBACK/);
  const {counts,revalidate}=await inspectEnrichedWindowEvidence(pins,observations);
  assert.equal(counts.schema,'tracked-update-enriched-counts/1');
  assert.equal(counts.status,'evidence_only');
  assert.equal(counts.released,2);
  assert.equal(counts.stagedFiles,3);
  assert.equal(counts.installedDisabled,2);
  assert.equal(counts.enrichedOwners,2);
  assert.equal(counts.strictReadbackRefused,true);
  assert.equal(counts.retryAllowed,false);
  assert.equal(counts.settlementAllowed,false);
  await revalidate();
  await assert.rejects(inspectEnrichedWindowEvidence(pins,{}),/TRACKED_COUNTS_ENRICHMENT/);
  const second=inspectEnrichedWindowEvidence(pins,observations);
  observations.stock.fingerprints.records[0].recordDigest=hash('replacement');
  await second; // The argument was snapshotted before the first file read.
  await assert.rejects(inspectEnrichedWindowEvidence(pins,observations),/ENRICHMENT_CHANGED/);
  await assert.rejects(inspectTrackedWindowCounts(pins),/TRACKED_COUNTS_READBACK/);
  await fs.appendFile(join(pins.file,'..','restore','PERSISTED-READBACK.json'),' ');
  await assert.rejects(revalidate(),/TRACKED_COUNTS_CHANGED/);
});

for(const [what,edit] of [
  ['both saved comparisons',(name,r)=>{if(r?.comparison)r.comparison.installed[1].recordSHA256=hash('other');}],
  ['both snapshot counts',(name,r)=>{if(r?.comparison)r.snapshot.inventoryCount++;}],
  ['stock identity',(name,r)=>{if(name==='restore/PERSISTED-READBACK.json')r.snapshot.main.pid++;}],
  ['both staging proofs',(name,r)=>{if(r?.staging)r.staging.owners[1].bytes++;}],
  ['stock deployment',(name,r)=>{if(name==='restore/PROTECTED-DEPLOYMENT-READBACK.json')r.newOwnersDeployed=true;}],
  ['missing release',(name,r)=>{if(name.endsWith('.released.json'))r.phase='held';}],
])test('supplementary counts reject altered '+what,async t=>{
  const {pins,observations}=await retained(t,edit);
  await assert.rejects(inspectEnrichedWindowEvidence(pins,observations),/TRACKED_(COUNTS|BATCH)_/);
});
