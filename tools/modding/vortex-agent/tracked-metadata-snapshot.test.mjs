import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {inspectMetadataArgs,metadataOutput} from './tracked-metadata-cli.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';
import {captureTrackedMetadata as capture,compareTrackedMetadata as compare} from './tracked-metadata-snapshot.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const gameId='cyberpunk2077',profileId='profile',context={gameId,profileId};
const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
function fixture(count=2,total=3,selected=1,embed=false){
  const mods={},files={},localDownloadIds=[],calls=[];
  for(let i=0;i<total;i++){
    const archiveId='d'+i;
    files[archiveId]={state:'finished',game:[gameId]};
    if(i>=count)continue;
    const id='m'+i,fileMD5='a'.repeat(32);
    mods[id]={id,state:'installed',archiveId,rules:[],attributes:{fileMD5,downloadGame:gameId}};
    if(i<selected){
      localDownloadIds.push(archiveId);
      Object.assign(files[archiveId],{installed:{gameId,modId:id},urls:[],localPath:id+'.zip',
        fileMD5,fileTime:1,size:17,received:17,modInfo:{}});
    }
  }
  const store={persistent:{profiles:{[profileId]:{gameId}},mods:{[gameId]:mods},downloads:{files}},
    settings:{automation:{deploy:false,install:false,enable:false,start:false,minimized:false},
      profiles:{nextProfileId:profileId}}};
  const api={getState:()=>store};
  const state=readCollectionReleaseState(api,selectors,{...context,...(embed?{localDownloadIds}:{})});
  const baseline={context:{...context,gamePath:'F:/Game',stagingPath:'F:/Mods',
    downloadPath:'D:/Downloads',filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}},state,stateSHA256:hash(state),deploymentManifestSHA256:'e'.repeat(64)};
  const read=(name,args)=>{
    calls.push({name,args});
    if(name==='health')return structuredClone(baseline.context);
    if(name==='read_collection_release_state')return readCollectionReleaseState(api,selectors,args);
    assert.equal(name,'read_mod_record_fingerprints');
    return readModRecordFingerprints(api,selectors,args);
  };
  return {mods,files,store,calls,baseline,localDownloadIds,read};
}

test('complete owner window with 17 changed local records, five markers and an old disabled mod',async()=>{
  const f=fixture(538,798,37);
  const before=JSON.parse(JSON.stringify(await capture(f)));
  assert.equal(f.calls.filter(c=>c.args.modIds).length,27);
  assert.deepEqual(f.calls.filter(c=>c.args.localDownloadIds).map(c=>c.args.localDownloadIds.length),[32,5]);
  for(let i=0;i<17;i++)f.files['d'+i].modInfo={source:'unknown',meta:{fileSizeBytes:17,
    fileMD5:'a'.repeat(32),gameId,sourceURI:'',fileVersion:'',expires:456}};
  for(let i=0;i<5;i++){
    const id='new'+i,archiveId='d'+(700+i);
    f.mods[id]={id,state:'installed',archiveId};
    f.files[archiveId].installed={modId:id,gameId};
  }
  f.mods.m537.attributes.author='sensitive-value';
  f.mods.m537.attributes['untrusted-custom-name']='sensitive-value';
  const {baseline,read}=f;
  const after=await capture({baseline,read,before});
  const report=compare({baseline,before,after});
  assert.deepEqual(report.coverage,{mods:538,downloads:798,local:37});
  assert.equal(report.addedModIds.length,5);
  assert.equal(report.mods.length,1);
  assert.equal(report.mods[0].id,'m537');
  assert.equal(report.mods[0].topLevel[0].key,'attributes');
  assert.deepEqual(report.mods[0].attributes.map(r=>r.key),['author',null]);
  assert.equal(report.mods[0].attributes[0].beforeSHA256,null);
  assert.equal(report.mods[0].attributes[0].afterSHA256,hash(['string','sensitive-value']));
  assert.equal(report.downloads.length,22);
  assert.equal(report.downloads.filter(r=>r.fields?.some(k=>k.key==='modInfo.meta.expires')).length,17);
  assert.doesNotMatch(JSON.stringify({before,after,report}),/sensitive-value|untrusted-custom-name|\.zip/);
  for(const item of [before,after,report]){
    assert.equal(item.settlementAllowed,false);
    assert.equal(item.retryAllowed,false);
    assert.equal(item.nativeEffects,false);
  }
});

test('native install Date and persisted ISO can differ only in the tagged domain',async()=>{
  const f=fixture(2,3,1,true);
  const {baseline,read}=f;
  const instant=new Date('2026-01-01T00:00:00Z');
  f.mods.m1.attributes.installTime=instant;
  baseline.state=read('read_collection_release_state',{...context,localDownloadIds:['d0']});
  baseline.stateSHA256=hash(baseline.state);
  const before=await capture({baseline,read});
  f.mods.m1.attributes.installTime=instant.toISOString();
  const after=await capture({baseline,read,before});
  const report=compare({baseline,before,after});
  assert.equal(report.coverage.local,1);
  assert.equal(report.mods[0].attributes[0].key,'installTime');
  assert.equal(report.mods[0].release.beforeSHA256,report.mods[0].release.afterSHA256);
  assert.notEqual(report.mods[0].tagged.beforeSHA256,report.mods[0].tagged.afterSHA256);
});

test('no change remains diagnostic, profile changes are visible and owner losses fail closed',async()=>{
  const {read,baseline,mods,store}=fixture();
  const before=await capture({baseline,read});
  let after=await capture({baseline,read,before});
  let report=compare({baseline,before,after});
  assert.deepEqual(report.mods,[]);
  assert.equal(report.coverage.local,0);
  assert.equal(report.settlementAllowed,false);
  store.persistent.profiles.other={gameId};
  after=await capture({baseline,read,before});
  report=compare({baseline,before,after});
  assert.equal(report.contextChanged,true);
  delete mods.m1;
  await assert.rejects(capture({baseline,read,before}),/TRACKED_METADATA_COVERAGE/);
});

test('rejects baseline or profile mismatch, stale captures and incomplete field bindings',async()=>{
  for(const mutate of [
    f=>f.mods.m1.attributes.author='drift',
    f=>f.baseline.state.profileId='other',
    f=>f.baseline.context.profileId='other',
    f=>f.localDownloadIds=[],
    f=>f.localDownloadIds.push('d0'),
    f=>f.localDownloadIds.push('absent'),
  ]){
    const f=fixture(2,3,1,true);
    mutate(f);
    await assert.rejects(capture(f),/TRACKED_METADATA/);
    assert.ok(!f.calls.some(c=>c.args.modIds));
  }
  for(const corrupt of [
    result=>result.records.pop(),
    result=>result.records.reverse(),
    result=>result.records[0].attributeFields.push(result.records[0].attributeFields[0]),
    result=>result.records[0].topLevelFields[0].valueDigest='private',
    result=>result.profileId='other',
    result=>result.nativeEffects=true,
    (_,f)=>f.files.d2.size=100,
  ]){
    const f=fixture();
    await assert.rejects(capture({...f,read:(name,args)=>{
      const result=f.read(name,args);
      if(args.modIds)corrupt(result,f);
      return result;
    }}),/TRACKED_METADATA/);
  }
});

test('late batch change, altered fingerprint or missing download aborts the entire observation',async()=>{
  for(const mutate of [
    x=>x.localDownloadFingerprints.rows.pop(),
    x=>x.localDownloadFingerprints.rows[0].fieldSHA256.size='9'.repeat(64),
    x=>x.raw.downloads.pop(),
    x=>x.automation.deploy=true,
  ]){
    const f=fixture(34,36,33);
    await assert.rejects(capture({...f,read:(name,args)=>{
      const result=f.read(name,args);
      if(args.localDownloadIds?.length===1)mutate(result);
      return result;
    }}),/TRACKED_(METADATA|DRIFT)/);
  }
});

test('offline comparison requires original context, manifest and exact BEFORE pairing',async()=>{
  const f=fixture();
  const {baseline,read}=f;
  const before=await capture(f);
  const after=await capture({baseline,read,before});
  for(const mutate of [
    x=>x.baseline.deploymentManifestSHA256='d'.repeat(64),
    x=>x.baseline.context.stagingPath='F:/Other',
    x=>x.after.records.pop(),
    x=>x.before.snapshotSHA256=x.after.snapshotSHA256,
    x=>x.after=x.before,
    x=>x.after.local[0].fieldSHA256.size='not-a-hash',
  ]){
    const input=structuredClone({baseline,before,after});
    mutate(input);
    assert.throws(()=>compare(input),/TRACKED_METADATA/);
  }
});

test('rehashed snapshots cannot smuggle local fields, reorder IDs or substitute a different row',async()=>{
  const f=fixture(36,40,35);
  const {baseline,read}=f;
  f.localDownloadIds.reverse();
  const before=await capture(f);
  assert.deepEqual(before.local.map(r=>r.downloadId),[...f.localDownloadIds].sort());
  const after=await capture({baseline,read,before});
  function repin(snapshot){
    const {snapshotSHA256,...body}=snapshot;
    snapshot.snapshotSHA256=hash(body);
  }
  for(const mutate of [
    rows=>rows[0].raw='hidden',
    rows=>rows[0].fieldSHA256.custom='a'.repeat(64),
    rows=>delete rows[0].fieldSHA256.fileMD5,
    rows=>[rows[31],rows[32]]=[rows[32],rows[31]],
    rows=>rows[0]=rows[1],
    rows=>rows[0].recordSHA256=rows[1].recordSHA256,
  ]){
    for(const phase of ['before','after']){
      const input=structuredClone({baseline,before,after});
      mutate(input[phase].local);
      repin(input.before);
      input.after.beforeSHA256=input.before.snapshotSHA256;
      repin(input.after);
      assert.throws(()=>compare(input),/TRACKED_METADATA_LOCAL_(COVERAGE|SELECTION)/);
    }
  }
});

test('pinned CLI inputs, read-only capture and offline comparison without a host',async t=>{
  const dir=fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'metadata-');
  const pin=async(name,value)=>{
    const file=join(dir,name);
    await fs.writeFile(file,JSON.stringify(value),{flag:'wx'});
    return [file,hash(value)];
  };
  const f=fixture(),base=await pin('base.json',{baseline:f.baseline});
  const ids=await pin('local.json',f.localDownloadIds);
  await assert.rejects(inspectMetadataArgs(['--before',base[0],ids[1]],f.read),/METADATA_PIN/);
  await assert.rejects(inspectMetadataArgs(['--after',...base],f.read),/METADATA_USAGE/);
  assert.equal(f.calls.length,0);
  const first=await pin('pre.json',await inspectMetadataArgs(['--before',...base,...ids],f.read));
  f.mods.m1.attributes.version='do-not-print-me';
  const last=await pin('post.json',await inspectMetadataArgs(['--after',...base,...first],f.read));
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./tracked-metadata-cli.mjs',import.meta.url)),
    '--compare',...base,...first,...last],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout,/do-not-print-me/);
  const diff=JSON.parse(result.stdout);
  assert.equal(diff.coverage.local,1);
  assert.equal(diff.mods[0].attributes[0].key,'version');
  assert.equal(diff.settlementAllowed,false);
});

test('physical context must match on both sides of the metadata capture',async()=>{
  for(const sample of [1,2]){
    const f=fixture();
    let seen=0;
    await assert.rejects(capture({...f,read:(name,args)=>{
      const result=f.read(name,args);
      if(name==='health' && ++seen===sample)result.filesystemIds.gamePath='1:42';
      return result;
    }}),/TRACKED_MARKER_CONTEXT_CHANGED/);
    assert.equal(seen,sample);
  }
});

test('oversized CLI payloads are refused before emitting an unreadable snapshot',()=>{
  assert.throws(()=>metadataOutput({records:Array(1000001).fill(0)}),/TRACKED_METADATA_SNAPSHOT_LIMIT/);
});
