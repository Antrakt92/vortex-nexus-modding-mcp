'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {readDownloadRetirementReadiness,MAX_RETIREMENT_PATH_LENGTH,downloadRetirementPaths,
  assertDownloadRetirementPathLength} = require('./download-retirement-readiness.cjs');
const {safe} = require('./serialization.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vortex-download-readiness-'));
  const gameId='cyberpunk2077',profileId='active',downloadId='tracked-original';
  const args={gameId,profileId,downloadId,nexusModId:11,nexusFileId:22};
  const payload=Buffer.from('fixture archive');
  const file=path.join(root,'Synthetic Nexus Archive.zip');
  fs.writeFileSync(file,payload);
  t.after(()=>{
    for (const name of fs.readdirSync(root)) fs.unlinkSync(path.join(root,name));
    fs.rmdirSync(root);
  });
  const item={size:payload.length,state:'finished',game:[gameId],localPath:path.basename(file),fileMD5:createHash('md5').update(payload).digest('hex'),
    modInfo:{nexus:{ids:{gameId,modId:11,fileId:22}},referenceTags:['asset-tag'],unsafe:'https://fixture.invalid/token'}};
  const state={settings:{profiles:{nextProfileId:profileId}},
    session:{notifications:{dialogs:[]},collections:{},base:{activity:{},toolsRunning:{}}},
    persistent:{profiles:{active:{gameId,modState:{}},other:{gameId:'skyrimse',modState:{}}},
      mods:{[gameId]:{},skyrimse:{}},downloads:{files:{[downloadId]:item},checkpoints:{}}}};
  const api={getState:()=>state};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,downloadPathForGame:()=>root};
  const util={findDownloadByRef:(ref,files)=>ref.repo?.fileId===22?Object.keys(files)[0]:undefined,getVortexPath:()=>root};
  return {state,api,args,item,root,file,payload,read:signal=>readDownloadRetirementReadiness(api,selectors,util,args,undefined,signal)};
}

test('pins the finished tracked archive without disclosing native download metadata',async t=>{
  const f=fixture(t), result=await f.read();
  assert.equal(result.file,f.file);
  assert.equal(result.sha256,createHash('sha256').update(f.payload).digest('hex'));
  assert.match(result.archiveGenerationSHA256,/^[a-f0-9]{64}$/);
  assert.equal(result.trackedConsumersAbsent,true);
  assert.equal(result.nativeRemovalSupported,false);
  assert.equal(result.nativeEffects,false);
  assert.equal(result.trackedMD5Verified,true);
  assert.deepEqual(safe(result,f.api,'read_download_retirement_readiness'),result);
  assert.deepEqual(fs.readFileSync(f.file),f.payload);
});

for (const [label,edit,code] of [
  ['active download',f=>{f.item.state='started';},'TARGET_NOT_FINISHED'],
  ['another active download',f=>{f.state.persistent.downloads.files.sibling={state:'finalizing'};},'DOWNLOAD_ACTIVITY'],
  ['changed next profile',f=>{f.state.settings.profiles.nextProfileId='other';},'CONTEXT_CHANGED'],
  ['Nexus file mismatch',f=>{f.item.modInfo.nexus.ids.fileId=33;},'IDENTITY_CHANGED'],
  ['native metadata identity mismatch',f=>{f.item.modInfo.meta={details:{fileId:33}};},'IDENTITY_CHANGED'],
  ['native file details mismatch',f=>{f.item.modInfo.nexus.fileInfo={file_id:33};},'IDENTITY_CHANGED'],
  ['native file project mismatch',f=>{f.item.modInfo.nexus.fileInfo={mod_id:77,file_id:22};},'IDENTITY_CHANGED'],
  ['native mod details mismatch',f=>{f.item.modInfo.nexus.modInfo={mod_id:77};},'IDENTITY_CHANGED'],
  ['native detail-only duplicate',f=>{f.state.persistent.downloads.files.sibling={state:'finished',
    modInfo:{nexus:{modInfo:{mod_id:11},fileInfo:{file_id:22}}}};},'IDENTITY_CHANGED'],
  ['native metadata duplicate',f=>{f.state.persistent.downloads.files.sibling={state:'finished',modInfo:{ids:{modId:11,fileId:22}}};},'IDENTITY_CHANGED'],
  ['conflicting game hint',f=>{f.item.modInfo.game='skyrimse';},'IDENTITY_CHANGED'],
  ['unrelated source',f=>{f.item.modInfo.source='manual';},'IDENTITY_CHANGED'],
  ['mixed root and file identity',f=>{f.item.modInfo.nexus.ids.type=1;},'TARGET_IN_USE'],
  ['cached revision',f=>{f.item.modInfo.nexus.revisionInfo={id:123};},'TARGET_IN_USE'],
  ['cached collection',f=>{f.item.modInfo.nexus.collectionInfo={id:123};},'TARGET_IN_USE'],
  ...['collectionId','collectionSlug','revisionNumber','revisionId'].flatMap(field=>[
    ['lookup collection field '+field,f=>{f.item.modInfo.meta={[field]:'unexpected'};},'TARGET_IN_USE'],
    ['collection field '+field,f=>{f.item.modInfo[field]='unexpected';},'TARGET_IN_USE'],
    ['nested collection field '+field,f=>{f.item.modInfo.nexus.ids[field]='unexpected';},'TARGET_IN_USE'],
    ['installer collection field '+field,f=>{f.item.modInfo.ids={[field]:'unexpected'};},'TARGET_IN_USE'],
  ]),
  ['download checkpoint',f=>{f.state.persistent.downloads.checkpoints[f.args.downloadId]={};},'CHECKPOINT_PRESENT_OR_UNAVAILABLE'],
  ['native installed link',f=>{f.item.installed={gameId:f.args.gameId,modId:'old'};},'INSTALLED_LINK_PRESENT'],
  ['foreign installed owner',f=>{f.state.persistent.mods.skyrimse.owner={archiveId:f.args.downloadId,state:'installed'};},'TARGET_IN_USE'],
  ['foreign profile entry',f=>{f.state.persistent.profiles.other.modState[f.args.downloadId]={enabled:false};},'TARGET_IN_USE'],
  ['cross-game watcher alias',f=>{f.state.persistent.downloads.files.sibling={state:'finished',game:['skyrimse'],localPath:f.item.localPath.toUpperCase()};},'ARCHIVE_NAME_SHARED'],
  ['native required file',f=>{f.state.persistent.mods.cyberpunk2077.owner={state:'installed',rules:[{type:'requires',reference:{repo:{fileId:22}}}]};},'TARGET_IN_USE'],
  ['native installer tag fallback',f=>{f.state.persistent.mods.cyberpunk2077.owner={state:'installed',rules:[{type:'recommends',reference:{tag:'asset-tag'}}]};},'TARGET_IN_USE'],
  ['native MD5 hint',f=>{f.state.persistent.mods.cyberpunk2077.owner={state:'installed',rules:[{type:'requires',reference:{md5Hint:f.item.fileMD5}}]};},'TARGET_IN_USE'],
  ['archive traversal',f=>{f.item.localPath='../Synthetic Nexus Archive.zip';},'ARCHIVE_UNSUPPORTED'],
  ['hardlink alias',f=>{fs.linkSync(f.file,path.join(f.root,'other.zip'));},'ARCHIVE_CHANGED'],
  ['active collection',f=>{f.state.session.collections.activeSession={};},'HOST_BUSY'],
]) {
  test(`holds ${label}`,async t=>{
    const f=fixture(t);
    edit(f);
    await assert.rejects(f.read(),new RegExp(`^Error: DOWNLOAD_RETIRE_${code}$`));
    assert.deepEqual(fs.readFileSync(f.file),f.payload);
  });
}

test('ordinary long archive paths report the exact request ID budget',async t=>{
  const f=fixture(t);
  const overhead=downloadRetirementPaths(f.root,path.join(f.root,'x.zip'),'').heldArchivePath.length-'x.zip'.length;
  const name='x'.repeat(MAX_RETIREMENT_PATH_LENGTH-overhead-8-'.zip'.length)+'.zip';
  const file=path.join(f.root,name);
  assert(file.length>200);
  fs.renameSync(f.file,file);
  f.item.localPath=name;
  const result=await f.read();
  assert.equal(result.file,file);
  assert.equal(result.maxRequestIdLength,8);
  const fits=downloadRetirementPaths(f.root,file,'exact-01');
  assert.equal(fits.heldArchivePath.length,MAX_RETIREMENT_PATH_LENGTH);
  assert.doesNotThrow(()=>assertDownloadRetirementPathLength(fits.heldArchivePath));
  assert.throws(()=>assertDownloadRetirementPathLength(downloadRetirementPaths(f.root,file,'exact-001').heldArchivePath),
    {message:'DOWNLOAD_RETIRE_ARCHIVE_PATH_TOO_LONG'});
});

test('readiness refuses an archive path with no room for even the shortest request ID',async t=>{
  const f=fixture(t);
  const overhead=downloadRetirementPaths(f.root,path.join(f.root,'x.zip'),'').heldArchivePath.length-'x.zip'.length;
  const name='x'.repeat(MAX_RETIREMENT_PATH_LENGTH-overhead-7-'.zip'.length)+'.zip';
  const file=path.join(f.root,name);
  fs.renameSync(f.file,file);
  f.item.localPath=name;
  await assert.rejects(f.read(),{message:'DOWNLOAD_RETIRE_ARCHIVE_PATH_TOO_LONG'});
  assert.deepEqual(fs.readFileSync(file),f.payload);
});

test('reads a steady profile without a scheduled next profile',async t=>{
  const f=fixture(t);
  delete f.state.settings.profiles.nextProfileId;
  assert.equal((await f.read()).profileId,f.args.profileId);
});

test('honors read cancellation during archive streaming',async t=>{
  const f=fixture(t), controller=new AbortController();
  const read=f.read(controller.signal);
  controller.abort();
  await assert.rejects(read,/DOWNLOAD_RETIRE_READ_CANCELLED/);
});

test('rejects bytes differing from the tracked archive MD5',async t=>{
  const f=fixture(t);
  fs.writeFileSync(f.file,Buffer.alloc(f.payload.length));
  await assert.rejects(f.read(),/DOWNLOAD_RETIRE_ARCHIVE_TRACKED_HASH_MISMATCH/);
});

test('rejects a same-size filename replacement during reading',async t=>{
  const f=fixture(t);
  let calls=0;
  f.api.getState=()=>{
    if (++calls===3) {
      fs.renameSync(f.file,path.join(f.root,'original.zip'));
      fs.writeFileSync(f.file,Buffer.alloc(f.payload.length));
    }
    return f.state;
  };
  await assert.rejects(f.read(),/DOWNLOAD_RETIRE_TARGET_CHANGED/);
});

const watcherSource=process.env.VORTEX_DOWNLOAD_WATCHER_FIXTURE_SOURCE;
test('stock 2.11 download watcher removes only the target record after an NTFS rename',
  {skip:watcherSource && process.platform==='win32' ? false : 'Supply VORTEX_DOWNLOAD_WATCHER_FIXTURE_SOURCE on Windows'},async t=>{
  const {execFileSync}=require('node:child_process');
  const {stripTypeScriptTypes}=require('node:module');
  const {runInNewContext}=require('node:vm');
  const commit='9c785f8ae3741def2421d6a1ed66cf52b1035414';
  const bytes=execFileSync('git',['-C',watcherSource,'show',`${commit}:src/renderer/src/extensions/download_management/index.ts`]);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'c76bf7f63fc73cb3f8251581cea81aeefe768fe501ff1481a7e434ae0e19b6c7');
  const source=bytes.toString('utf8');
  const start=source.indexOf('function genDownloadChangeHandler(');
  const end=source.indexOf('let currentWatch:',start);
  assert(start>=0&&end>start);
  const f=fixture(t), keys=f.state.persistent.downloads.files;
  const held=fs.mkdtempSync(path.join(os.tmpdir(),'vortex-download-held-'));
  const destination=path.join(held,path.basename(f.file));
  t.after(()=>{
    if (fs.existsSync(destination)) fs.unlinkSync(destination);
    fs.rmdirSync(held);
  });
  const other={state:'finished',localPath:'Different Archive.zip'};
  keys.sibling=other;
  const removals=[];
  const handler=runInNewContext(stripTypeScriptTypes(source.slice(start,end))+'\ngenDownloadChangeHandler;',{
    fs:{statAsync:file=>fs.promises.stat(file)},path,watchEnabled:true,knownArchiveExt:name=>name.endsWith('.zip'),
    addLocalInProgress:new Set(),PromiseBB:{delay:ms=>new Promise(resolve=>setTimeout(resolve,ms))},
    removeDownload:id=>({remove:id}),
  });
  const listener=handler({store:{getState:()=>f.state,dispatch(action){
    if (action.remove) {
      removals.push(action.remove);
      delete keys[action.remove];
    }
  }}},f.root,f.args.gameId,{},name=>name.toLowerCase());
  const watcher=fs.watch(f.root,listener);
  t.after(()=>watcher.close());
  fs.renameSync(f.file,destination);
  const expires=Date.now()+6500;
  while (removals.length===0 && Date.now()<expires) await new Promise(resolve=>setTimeout(resolve,50));
  assert.deepEqual(removals,[f.args.downloadId]);
  assert.equal(keys.sibling,other);
  assert.deepEqual(fs.readFileSync(destination),f.payload);
});
