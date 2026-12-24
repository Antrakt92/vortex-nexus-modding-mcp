'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {createOperations,identity,safe} = require('./guard.cjs');

const gameId = 'cyberpunk2077';
const profileId = 'profile';
const downloadId = 'exact-download';
const contents = header => Buffer.concat([Buffer.from(header,'hex'),Buffer.from('owned test data')]);

async function fixture(t, name, bytes) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'tracked-original-'));
  const archive = path.join(root,'original-data');
  const actual = name.replace(/^\.\.[/\\]/,'');
  const file = path.join(archive,actual);
  await fs.mkdir(archive);
  await fs.writeFile(file,bytes);
  t.after(async () => { await fs.unlink(file); await fs.rmdir(archive); await fs.rmdir(root); });
  const record = {game:[gameId],state:'finished',localPath:name,size:bytes.length,
    fileMD5:createHash('md5').update(bytes).digest('hex'),
    modInfo:{source:'nexus',nexus:{ids:{gameId,modId:800,fileId:900}}}};
  const state = {settings:{profiles:{nextProfileId:profileId},gameMode:{discovered:{[gameId]:{path:root}}}},persistent:{
    profiles:{[profileId]:{gameId}},downloads:{files:{[downloadId]:record}}}};
  const selectors = {activeGameId:()=>gameId,activeProfileId:()=>profileId,
    discoveryByGame:()=>({path:root}),installPathForGame:()=>root,downloadPathForGame:()=>archive};
  const api = {getState:()=>state};
  return {api,state,record,file,ops:createOperations(api,{},selectors),args:{gameId,profileId,downloadId,
    nexusModId:800,nexusFileId:900,gamePath:root,stagingPath:root,downloadPath:archive,
    filesystemIds:{gamePath:identity(root),stagingPath:identity(root),downloadPath:identity(archive)},
    size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}};
}

for (const [name,signature,format] of [
  ['Stock.zip','504b0304','zip'],['Stock.7z','377abcaf271c','7z'],
  ['Stock.rar','526172211a0700','rar4'],['Stock.RAR','526172211a070100','rar5'],
]) {
  test('exact tracked bytes and header: '+format,async t => {
    const {state,record,file,ops,args}=await fixture(t,name,contents(signature));
    const before=JSON.stringify(state);
    const physical=await fs.stat(file,{bigint:true});
    const stamp=[physical.dev,physical.ino,physical.size,physical.mtimeNs,physical.ctimeNs].join(':');
    assert.deepEqual(await ops.read_tracked_nexus_original(args),{
      gameId,profileId,downloadId,nexusModId:800,nexusFileId:900,size:args.size,sha256:args.sha256,
      format,md5:record.fileMD5,trackedMD5Verified:true,
      archiveFilesystemId:physical.dev+':'+physical.ino,
      archiveGenerationSHA256:createHash('sha256').update(stamp).digest('hex'),
      archiveFilenameSHA256:createHash('sha256').update(name).digest('hex'),
      archiveSha256Verified:true,archivePayloadVerified:false,nativeEffects:false,installSupported:false,
    });
    assert.equal(JSON.stringify(state),before);
  });
}

test('format mismatch and path traversal refuse independently of valid hashed bytes',async t=>{
  const wrong=await fixture(t,'Stock.rar',contents('504b0304'));
  await assert.rejects(wrong.ops.read_tracked_nexus_original(wrong.args),/TRACKED_ORIGINAL_ARCHIVE_FORMAT_MISMATCH/);
  const unsafe=await fixture(t,'../Stock.zip',contents('504b0304'));
  await assert.rejects(unsafe.ops.read_tracked_nexus_original(unsafe.args),/TRACKED_ORIGINAL_ARCHIVE_NAME_UNSUPPORTED/);
});

test('wrong hash, nonfinished state, extra Nexus metadata and canceled read fail closed',async t=>{
  const {record,ops,args}=await fixture(t,'Stock.rar',contents('526172211a0700'));
  await assert.rejects(ops.read_tracked_nexus_original({...args,sha256:'0'.repeat(64)}),/PACKAGE_PIN_MISMATCH/);
  await assert.rejects(ops.read_tracked_nexus_original(args,AbortSignal.abort()),/TRACKED_ORIGINAL_READ_CANCELLED/);
  record.modInfo.ids={fileId:901};
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  delete record.modInfo.ids;
  record.state='finalizing';
  await assert.rejects(ops.read_tracked_nexus_original(args),/DOWNLOAD_NOT_SINGLE_GAME/);
});

test('manual records cannot qualify with matching loose metadata',async t=>{
  const {record,ops,args}=await fixture(t,'Stock.rar',contents('526172211a0700'));
  record.modInfo={source:'manual',modId:800,fileId:900};
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
});

test('mixed collection metadata and contradictory stock installer IDs cannot qualify',async t=>{
  const {record,ops,args}=await fixture(t,'Stock.rar',contents('526172211a0700'));
  const info=record.modInfo;
  info.ids={};
  info.meta={};
  for (const target of [info,info.nexus.ids,info.ids,info.meta]) {
    for (const field of ['collectionId','collectionSlug','revisionId','revisionNumber']) {
      target[field]='unexpected';
      await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
      delete target[field];
    }
  }
  info.nexus.ids.type=1;
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  info.nexus.ids.type=0;
  info.nexus.fileInfo={file_id:901};
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  info.nexus.fileInfo.file_id=900;
  info.nexus.fileInfo.mod_id=args.nexusModId+1;
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  info.nexus.fileInfo.mod_id=String(args.nexusModId);
  assert.equal((await ops.read_tracked_nexus_original(args)).nexusFileId,900);
});

test('wire serialization keeps exact reported pins or refuses credential overlap',async t=>{
  const {api,state,ops,args}=await fixture(t,'Stock.rar',contents('526172211a0700'));
  state.persistent.nexus={userInfo:{name:downloadId}};
  const result=await ops.read_tracked_nexus_original(args);
  assert.deepEqual(safe(result,api,'read_tracked_nexus_original'),result);
  assert.equal(JSON.stringify(result).includes('Stock.rar'),false);
  assert.throws(()=>safe({...result,archiveFilenameSHA256:'invalid hash'},api,'read_tracked_nexus_original'),
    /OPERATIONAL_VALUE_NOT_CURATED/);
  assert.throws(()=>safe(result,api,'read_tracked_nexus_original',[downloadId]),/OPERATIONAL_SECRET_OVERLAP/);
});

test('active profile or identity drift during archive reads fails closed',async t=>{
  const {api,state,record,ops,args}=await fixture(t,'Stock.zip',contents('504b0304'));
  let reads=0;
  api.getState=()=>{
    if(++reads===3) record.modInfo.nexus.ids.fileId=901;
    return state;
  };
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_IDENTITY_MISMATCH/);
  record.modInfo.nexus.ids.fileId=900;
  state.settings.profiles.nextProfileId='another-profile';
  await assert.rejects(ops.read_tracked_nexus_original(args),/PROFILE_TRANSITION_PENDING/);
});

test('stale native MD5 and a physical archive alias each refuse',async t=>{
  const {record,file,ops,args}=await fixture(t,'Stock.rar',contents('526172211a0700'));
  const originalMD5=record.fileMD5;
  record.fileMD5='0'.repeat(32);
  await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_MD5_MISMATCH/);
  record.fileMD5=originalMD5;
  const alias=path.join(path.dirname(file),'shared-archive.rar');
  await fs.link(file,alias);
  try { await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_ARCHIVE_ALIAS/); }
  finally { await fs.unlink(alias); }
});

test('legacy record without a native MD5 retains an explicit unverified indicator',async t=>{
  const {record,ops,args}=await fixture(t,'Stock.rar',contents('526172211a0700'));
  const originalMD5=record.fileMD5;
  delete record.fileMD5;
  const proof=await ops.read_tracked_nexus_original(args);
  assert.equal(proof.md5,originalMD5);
  assert.equal(proof.trackedMD5Verified,false);
});

test('Windows devices and names with trailing control characters refuse before opening',async t=>{
  const {record,ops,args}=await fixture(t,'Owned.zip',contents('504b0304'));
  for(const name of ['CONIN$.zip','CONOUT$.zip','Owned.zip\n','Owned\x7f.zip']){
    record.localPath=name;
    await assert.rejects(ops.read_tracked_nexus_original(args),/TRACKED_ORIGINAL_ARCHIVE_NAME_UNSUPPORTED/);
  }
});
