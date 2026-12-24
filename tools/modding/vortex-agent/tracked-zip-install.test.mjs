import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {storedRar5} from './stored-rar5-test-fixture.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {createOperations} from './guard.cjs';
import receipts from './receipts.cjs';
import {clientRemote,remote} from './bridge.mjs';
import {inspectTrackedZip} from './own-zip.cjs';

const gameId='cyberpunk2077', profileId='fixture', downloadId='original-1', modId='Fixture One-123-456';
const script='r6/scripts/Fixture/file.reds';
const hash=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
const entries=[[script,Buffer.from('test')],['ReadMe.txt',Buffer.from('docs')]];
function fixture(t, rows=entries, attr=0x01a40000,format='zip') {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tracked-zip-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dirs=Object.fromEntries(['gamePath','stagingPath','downloadPath'].map(key=>{
    const dir=path.join(root,key);fs.mkdirSync(dir);return [key,fs.realpathSync(dir)];
  }));
  const rar=format==='rar5';
  const bytes=rar?storedRar5(rows.map(([path,data])=>({path,data}))):storedZip(rows);
  if(!rar){
    for(let i=bytes.readUInt32LE(bytes.length-6);i<bytes.length-22;i+=46+bytes.readUInt16LE(i+28))
      bytes.writeUInt32LE(attr,i+38);
  }
  const localPath=modId+(rar?'.rar':'.zip'), file=path.join(dirs.downloadPath,localPath);
  fs.writeFileSync(file,bytes);
  const args={gameId,profileId,downloadId,nexusModId:123,nexusFileId:456,size:bytes.length,sha256:hash(bytes),...dirs,
    filesystemIds:Object.fromEntries(Object.entries(dirs).map(([k,p])=>{
      const s=fs.statSync(p,{bigint:true});return [k,s.dev+':'+s.ino];
    }))};
  const ids={gameId,modId:123,fileId:456};
  const record={game:[gameId],state:'finished',localPath,fileMD5:hash(bytes,'md5'),size:bytes.length,
    modInfo:{source:'nexus',nexus:{ids,modInfo:{mod_id:123},fileInfo:{file_id:456}}}};
  const state={app:{appVersion:'2.12.0'},settings:{profiles:{nextProfileId:profileId},automation:{deploy:false},
    gameMode:{discovered:{[gameId]:{path:dirs.gamePath}}}},session:{base:{activity:{},toolsRunning:{}},
    collections:{},notifications:{dialogs:[]}},persistent:{deployment:{needToDeploy:{}},mods:{[gameId]:{},other:{}},
    profiles:{[profileId]:{gameId,modState:{}},other:{gameId,modState:{}}},downloads:{checkpoints:{},files:{[downloadId]:record}}}};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,installPathForGame:()=>args.stagingPath,
    downloadPathForGame:()=>args.downloadPath};
  const events=new EventEmitter();
  const api={getState:()=>state,events,lookupModMeta:async()=>[]};
  const options={stopped:()=>{},receipts:path.join(root,'receipts'),admitLocalInstallHost:async()=>({hostVersion:'2.12.0'}),
    util:{findDownloadByRef:()=>undefined,findModByRef:()=>undefined}};
  const f={ops:createOperations(api,{},selectors,options),state,api,args,record,file,options,
    mods:state.persistent.mods[gameId],dispatches:0};
  events.on('import-downloads',()=>assert.fail('never reimport'));
  events.on('start-install-download',(id,opts,done)=>{
    f.dispatches++;
    assert.equal(id,downloadId);assert.equal(opts.profileId,profileId);assert.equal(opts.allowAutoEnable,false);
    assert.deepEqual(opts.fileList.map(r=>r.path.replaceAll('\\','/')),rows.map(r=>r[0]).filter(p=>p.includes('/')));
    if (f.intercept) return f.intercept(done);
    const info={download:record,profileId};
    f.during?.();
    events.emit('will-install-mod',gameId,id,modId,info);
    assert.equal(info.download,record);
    if(f.meta)info.meta=f.meta;
    const dest=path.join(dirs.stagingPath,modId);
    for(const entry of opts.fileList){
      const data=rows.find(([p])=>p===entry.path.replaceAll('\\','/'))[1];
      assert.equal(entry.md5,hash(data,'md5'));
      const target=path.join(dest,entry.path);
      fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,data);
    }
    f.mods[modId]={id:modId,state:'installed',installationPath:modId,archiveId:id,
      attributes:{modSize:rows.reduce((n,[p,data])=>n+(p.includes('/')?data.length:0),0),modId:123,fileId:456,fileMD5:record.fileMD5,source:'nexus'}};
    state.persistent.downloads.files[id]={...record,installed:{gameId,modId}};
    f.after?.(dest,done);
    done(null,modId);
    events.emit('did-install-mod',gameId,id,modId);
  });
  f.plan=()=>f.ops['read_tracked_nexus_'+format+'_plan'](args);
  f.write=async (plan,extras={},signal)=>f.ops['install_tracked_nexus_'+format]({...args,modId,reviewSHA256:plan.reviewSHA256,
    requestId:'tracked_test_01',...extras},signal);
  f.status=()=>f.ops.reconcile_operation({requestId:'tracked_test_01'});
  return f;
}

test('existing download, archive-only document, no UI, no replay even when an acknowledgement is lost', async t=>{
  const f=fixture(t),plan=await f.plan();
  assert.equal(plan.modId,modId);assert.equal(plan.documentFiles,1);assert.equal(plan.payloadFilesVerified,1);
  assert.equal(plan.archiveFiles,2);assert.equal(plan.nativeEffects,false);
  const result=await f.write(plan);
  assert.equal(result.installedRecordVerified,true);assert.equal(result.enabled,false);
  assert.equal(result.downloadId,downloadId);assert.equal(result.payloadFilesVerified,1);
  await assert.rejects(f.write(plan));
  const status=await f.status();
  assert.equal(status.terminalOperationVerified,true);assert.equal(status.interlock,null);
  assert.deepEqual(status.trackedInstall,{installed:true,disabled:true,archiveVerified:true,soleOwnerVerified:true,payloadFiles:1,documentFiles:1,
    stagedBytesVerified:true,replayAllowed:false});
  assert.ok(receipts.validTrackedZipAcknowledgement(result,status.attempt.parameters));
  assert.equal(receipts.validTrackedZipAcknowledgement({...result,modId:'different'},status.attempt.parameters),false);
  assert.equal(status.trackedInstall.replayAllowed,false);assert.equal(f.dispatches,1);
  assert.equal(receipts.validCompletion({...status.completion,downloadId:'wrong'},status.attempt),false);
  assert.equal(receipts.validCompletion({...status.completion,enabled:true},status.attempt),false);
  assert.equal(receipts.validCompletion({...status.completion,reviewSHA256:'e'.repeat(64)},status.attempt),false);
  await assert.rejects(f.plan(),/IN_USE|ASSOCIATED/);
  fs.appendFileSync(path.join(f.args.stagingPath,modId,script),'drift');
  assert.equal((await f.status()).trackedInstall.stagedBytesVerified,false);
  f.mods[modId].archiveId='someone-else';
  assert.equal((await f.status()).trackedInstall.installed,false);
});

test('a synchronous error after a positive callback cannot commit a completion',async t=>{
  const f=fixture(t);
  f.api.events.on('did-install-mod',()=>{throw Error('late stock error');});
  await assert.rejects(f.write(await f.plan()),/TRACKED_ZIP_NATIVE_RESULT/);
  const status=await f.status();
  assert.ok(status.interlock);assert.equal(status.completion,null);assert.equal(f.dispatches,1);
});

for (const phase of ['settling','flushing']) test('second callback while '+phase+' prevents completion',async t=>{
  const f=fixture(t),plan=await f.plan();
  let callback;
  f.after=(_dir,done)=>{
    callback=()=>done(Error('duplicate'));
    if (phase==='settling') setImmediate(callback);
  };
  if (phase==='flushing') {
    const open=fs.promises.open;
    t.mock.method(fs.promises,'open',async (file,...rest)=>{
      const handle=await open(file,...rest);
      if (String(file).includes('.completion.json.pending-')) {
        const sync=handle.sync.bind(handle);
        handle.sync=async()=>{await sync();callback();};
      }
      return handle;
    });
  }
  await assert.rejects(f.write(plan),/TRACKED_ZIP_DUPLICATE_CALLBACK/);
  const status=await f.status();
  assert.equal(status.terminalOperationVerified,false);assert.equal(status.completion,null);
  assert.equal(status.interlock.requestId,'tracked_test_01');assert.equal(status.failure.effectsMayHaveOccurred,true);
  assert.equal(status.trackedInstall.replayAllowed,false);assert.equal(f.dispatches,1);
  assert.deepEqual(f.api.events.eventNames().sort(),['import-downloads','start-install-download']);
});

test('loss of archive proof during or before reconciliation leaves only the current owner facts',async t=>{
  const f=fixture(t);
  await f.write(await f.plan());
  const open=fs.opendirSync;
  const hook=t.mock.method(fs,'opendirSync',(...args)=>{
    if (hook.mock.callCount()===1) fs.appendFileSync(f.file,'changed');
    return open(...args);
  });
  const drift=await f.status();
  assert.ok(hook.mock.callCount()>0);
  hook.mock.restore();
  fs.unlinkSync(f.file);
  const missing=await f.status();
  for (const status of [drift,missing]) {
    assert.equal(status.terminalOperationVerified,true);
    const facts=status.trackedInstall;
    assert.equal(facts.installed,true);assert.equal(facts.disabled,true);
    assert.equal(facts.archiveVerified,false);assert.equal(facts.stagedBytesVerified,false);
    assert.equal(Object.hasOwn(facts,'payloadFiles'),false);assert.equal(Object.hasOwn(facts,'documentFiles'),false);
    assert.equal(facts.replayAllowed,false);
  }
  assert.equal(f.dispatches,1);
});

test('partial profile or download inventories cannot turn into a verified disabled owner',async t=>{
  const f=fixture(t);
  await f.write(await f.plan());
  const {profiles,downloads}=f.state.persistent;
  for (const flags of [null,[],{[modId.toUpperCase()]:{enabled:true}}]) {
    profiles.other.modState=flags;
    const {trackedInstall}=await f.status();
    assert.equal(trackedInstall.disabled,false);
    assert.equal(trackedInstall.stagedBytesVerified,false);
  }
  profiles.other.modState={};
  delete downloads.files;
  const status=await f.status();
  assert.equal(status.terminalOperationVerified,true);
  assert.equal(status.trackedInstall.installed,false);
  assert.equal(status.trackedInstall.archiveVerified,false);
  assert.equal(f.dispatches,1);
});

test('staged files are rechecked if they change while the ZIP is being rehashed',async t=>{
  const f=fixture(t);
  await f.write(await f.plan());
  const file=path.join(f.args.stagingPath,modId,script);
  let seen=false,modified=false;
  const open=fs.openSync;
  t.mock.method(fs,'openSync',(name,mode,...rest)=>{
    if (name===file && mode==='r') seen=true;
    if (seen && !modified && name===f.file && mode==='r') {
      modified=true;
      fs.writeFileSync(file,'edit');
    }
    return open(name,mode,...rest);
  });
  const result=await f.status();
  assert.ok(modified);
  assert.equal(result.terminalOperationVerified,true);
  assert.equal(result.trackedInstall.archiveVerified,true);
  assert.equal(result.trackedInstall.soleOwnerVerified,true);
  assert.equal(result.trackedInstall.stagedBytesVerified,false);
  assert.equal(f.dispatches,1);
});

test('the last archive check cannot mix an old ownership proof with new owner data',async t=>{
  const f=fixture(t);
  await f.write(await f.plan());
  const open=fs.opendirSync;
  let observed=false;
  t.mock.method(fs,'opendirSync',(...args)=>{
    observed=true;
    f.state.persistent.mods.other.alias={...previous,attributes:{fileMD5:f.record.fileMD5}};
    return open(...args);
  });
  const result=await f.status();
  assert.ok(observed);
  assert.equal(result.terminalOperationVerified,true);
  assert.equal(result.trackedInstall.archiveVerified,true);
  assert.equal(result.trackedInstall.soleOwnerVerified,false);
  assert.equal(result.trackedInstall.stagedBytesVerified,false);
  assert.equal(f.dispatches,1);
});

test('reconciliation distinguishes the installed record from exclusive ownership across games',async t=>{
  const f=fixture(t);
  await f.write(await f.plan());
  const owners=f.state.persistent.mods.other;
  for (const claim of [{...previous,archiveId:downloadId},
    {...previous,attributes:{fileMD5:f.record.fileMD5.toUpperCase()}},f.mods[modId]]) {
    owners[modId]=claim;
    const status=await f.status(),facts=status.trackedInstall;
    assert.equal(status.terminalOperationVerified,true);
    assert.equal(facts.installed,true);assert.equal(facts.disabled,true);assert.equal(facts.archiveVerified,true);
    assert.equal(facts.soleOwnerVerified,false);assert.equal(facts.stagedBytesVerified,false);
    assert.equal(facts.replayAllowed,false);
  }
  delete owners[modId];
  f.mods.alias=f.mods[modId];
  assert.equal((await f.status()).trackedInstall.soleOwnerVerified,false);
  delete f.mods.alias;
  assert.equal((await f.status()).trackedInstall.soleOwnerVerified,true);
  f.state.persistent.profiles.other.modState[modId]={enabled:true};
  assert.equal((await f.status()).trackedInstall.disabled,false);
  f.mods[modId].attributes.fileMD5='a'.repeat(32);
  assert.equal((await f.status()).trackedInstall.installed,false);
  assert.equal(f.dispatches,1);
});

function withAttributes(host,attr) {
  const zip=storedZip(entries);
  for (let offset=zip.readUInt32LE(zip.length-6);offset<zip.length-22;offset+=46+zip.readUInt16LE(offset+28)) {
    zip[offset+5]=host;
    zip.writeUInt32LE(attr,offset+38);
  }
  return zip;
}
test('reconciliation compares receipt counts to the original archive',async t=>{
  const f=fixture(t);
  await f.write(await f.plan());
  const {completion}=await f.status();
  const file=path.join(f.options.receipts,completion.requestId+'.completion.json');
  fs.writeFileSync(file,JSON.stringify({...completion,payloadFilesVerified:2,documentFiles:0}));
  const status=await f.status();
  assert.equal(status.terminalOperationVerified,false);
  assert.deepEqual(status.receiptIssues,['TRACKED_ZIP_RECEIPT_COUNT_MISMATCH']);
  assert.equal(f.dispatches,1);
});

test('ordinary FAT, NTFS and Unix records, with or without permission bits',()=>{
  for (const [host,mode] of [[0,0],[0,32],[0,0x2020],[0,0x01800000],[0,0x01a40000],
    [0,0x81a40020],[3,0x81a40000],[10,32]]) {
    const zip=withAttributes(host,mode), proof=inspectTrackedZip(zip);
    assert.equal(proof.sha256,hash(zip));assert.equal(proof.crcVerified,true);
    assert.deepEqual(proof.fileList,[{path:script,md5:hash(entries[0][1],'md5')}]);
  }
  for(const [host,attr] of [[1,32],[0,0x400],[10,0x08],[0,0x10],[0,0x01a40400],
    [3,0xa1ff0000],[3,0x89a40000],[0,0x41a40000],[0,2]])
    assert.throws(()=>inspectTrackedZip(withAttributes(host,attr)),/TRACKED_ZIP_UNSUPPORTED_ATTRIBUTES/);
});

test('allowlisted companions remain only in the original ZIP and all get CRC checks',async t=>{
  const docs=['readme.MD','Read Me.TXT','LICENCE.md','Change-log.txt','credits.txt'].map(n=>[n,Buffer.from(n)]);
  const rows=[...docs,entries[0],['r6/tweaks/helper.yaml',Buffer.from('tweak')]];
  const f=fixture(t,rows), plan=await f.plan();
  assert.equal(plan.documentFiles,5);assert.equal(plan.archiveFiles,7);
  const bytes=fs.readFileSync(f.file);
  const installed=await f.write(plan);
  assert.equal(installed.payloadFilesVerified,2);assert.deepEqual(bytes,fs.readFileSync(f.file));
  assert.deepEqual(fs.readdirSync(path.join(f.args.stagingPath,modId)),['r6']);
  bytes[30+docs[0][0].length]^=1;
  assert.throws(()=>inspectTrackedZip(bytes),/ZIP_CONTENT_INVALID/);
});

test('unsafe layouts, unsupported extras, duplicate names and ambiguous stock checksum keys',()=>{
  const withFile=(name,data='more')=>storedZip([...entries,[name,Buffer.from(data)]]);
  for (const name of ['ReadMe.txt.exe','one.zip','docs/ReadMe.txt','r6/scripts/Fixture/file.dll',
    'r6/cache/inputContexts.xml','red4ext/plugins/native.dll','bin/x64/dxgi.dll'])
    assert.throws(()=>inspectTrackedZip(withFile(name)),/TRACKED_ZIP_UNSUPPORTED_MEMBER/);
  for(const name of ['r6/scripts/../outside.reds','r6/scripts/CON.reds','r6/scripts/com1 .reds',
    'r6/scripts/a:b.reds','/r6/scripts/a.reds','r6/scripts//x.reds','r6/scripts/a.reds.','r6/scripts/A\\b.reds'])
    assert.throws(()=>inspectTrackedZip(withFile(name)),/PATH/);
  for(const name of ['fomod/info.xml','vortex_override_instructions.json'])
    assert.throws(()=>inspectTrackedZip(withFile(name)),/UNSUPPORTED_INSTALLER/);
  assert.throws(()=>inspectTrackedZip(withFile('r6/scripts/Fixture/File.reds')),/DUPLICATE_ZIP_PATH/);
  assert.throws(()=>inspectTrackedZip(withFile('r6/scripts/B.reds','docs')),/AMBIGUOUS_MEMBER_DIGEST/);
  assert.throws(()=>inspectTrackedZip(withFile('credits.md','x'.repeat(1024**2+1))),/DOCUMENT_LIMIT/);
  assert.throws(()=>inspectTrackedZip(storedZip([entries[1]])),/EMPTY_LAYOUT/);
});

const previous={id:'old',installationPath:'old',state:'installed',attributes:{modId:987,fileId:765}};
function addOld(f,changes={}) {
  f.mods.old={...previous,...changes};
  fs.mkdirSync(path.join(f.args.stagingPath,'old'));
}
function put(root,rel) {
  const file=path.join(root,rel);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'present');
}
function manifest(f,relPath) {
  fs.writeFileSync(path.join(f.args.gamePath,'vortex.deployment.json'),JSON.stringify({
    gameId,deploymentMethod:'hardlink_activator',targetPath:f.args.gamePath,
    stagingPath:f.args.stagingPath,files:[{relPath,source:'old'}]}));
}
for(const [index,[reason,change]] of [
  ['TRACKED_ORIGINAL_IN_USE',f=>{f.state.persistent.mods.other.existing={...previous,archiveId:downloadId};}],
  ['TRACKED_ORIGINAL_IN_USE',f=>{f.state.persistent.mods.other.m={...previous,attributes:{fileMD5:f.record.fileMD5.toUpperCase()}};}],
  ['INSTALLED_LINK_PRESENT',f=>{f.record.installed=null;}],
  ['INSTALLED_LINK_PRESENT',f=>{f.record.installed={gameId,modId};}],
  ['DOWNLOAD_ACTIVITY',f=>{f.state.persistent.downloads.files.other={state:'started'};}],
  ['DUPLICATE_ARCHIVE',f=>{f.state.persistent.downloads.files.other={state:'finished',fileMD5:f.record.fileMD5};}],
  ['CHECKPOINT_PRESENT_OR_UNAVAILABLE',f=>{f.state.persistent.downloads.checkpoints[downloadId]={};}],
  ['PROFILE_OWNER_PRESENT',f=>{f.state.persistent.profiles.other.modState[modId]={enabled:false};}],
  ['PROFILE_STATE_UNVERIFIED',f=>{f.state.persistent.profiles.other.modState=null;}],
  ['PREVIOUS_PROVIDER',f=>addOld(f,{attributes:{modId:'123'}})],
  ['PREVIOUS_PROVIDER',f=>addOld(f,{attributes:{newestFileId:456}})],
  ['OWNER_NAME_COLLISION',f=>addOld(f,{id:modId.toLowerCase()})],
  ['REFERENCED_OWNER',f=>addOld(f,{rules:[{type:'after',reference:{id:modId}}]})],
  ['TARGET_IN_USE',f=>addOld(f,{type:'collection',rules:[{type:'requires',reference:{archiveId:downloadId}}]})],
  ['METADATA_CONFLICT',f=>{f.api.lookupModMeta=async()=>[{value:{rules:[{type:'requires'}]}}];}],
  ['METADATA_CONFLICT',f=>{f.api.lookupModMeta=async()=>[{value:{status:'revoked'}}];}],
  ['METADATA_AMBIGUOUS',f=>{f.api.lookupModMeta=async()=>[{value:{}},{value:{}}];}],
  ['UNSAFE_DOWNLOAD_METADATA',f=>{f.record.modInfo.custom={};}],
  ['GAME_PATH_CONFLICT',f=>put(f.args.gamePath,script)],
  ['STAGED_PATH_CONFLICT',f=>{addOld(f);put(f.args.stagingPath,'old/'+script);}],
  ['STAGED_PATH_CONFLICT',f=>put(f.args.stagingPath,'orphan/r6/scripts')],
  ['DEPLOYED_PATH_CONFLICT',f=>manifest(f,script.toUpperCase().replaceAll('/','\\'))],
  ['DEPLOYED_PATH_CONFLICT',f=>manifest(f,'r6/scripts')],
  ['DEPLOYED_PATH_CONFLICT',f=>manifest(f,script+'/below')],
  ['MANIFEST_PATH',f=>manifest(f,'unrelated/../other')],
  ['DIRECTORY_COLLISION',f=>fs.mkdirSync(path.join(f.args.stagingPath,modId+'.installing'))],
  ['HOST_BUSY',f=>{f.state.persistent.deployment.needToDeploy[gameId]=true;}],
  ['HOST_BUSY',f=>{f.state.session.notifications.dialogs.push({id:'busy'});}],
  ['HOST_VERSION',f=>{f.state.app.appVersion='2.11.0';}],
  ['PACKAGE_PIN_MISMATCH',f=>{f.args.sha256='b'.repeat(64);}],
  ['TRACKED_ORIGINAL_MD5_MISMATCH',f=>{f.record.fileMD5='b'.repeat(32);}],
  ['TRACKED_ORIGINAL_IDENTITY_MISMATCH',f=>{f.record.modInfo.nexus.fileInfo.file_id=111;}],
].entries()) {
  test('plan refuses '+reason+' #'+index+' before effects',async t=>{
    const f=fixture(t);
    change(f);
    await assert.rejects(f.plan(),new RegExp(reason));
    assert.equal(f.dispatches,0);assert.equal(fs.existsSync(f.options.receipts),false);
  });
}

test('unrelated games are allowed, matching claims are not, numeric game ID needs a unique catalogue',async t=>{
  const f=fixture(t);
  f.state.persistent.mods.other.existing={...previous,archiveId:'other'};
  f.record.modInfo.meta={gameId:8,details:{modId:'123',fileId:'456'}};
  f.ops=createOperations(f.api,{},{
    activeGameId:()=>gameId,activeProfileId:()=>profileId,installPathForGame:()=>f.args.stagingPath,
    downloadPathForGame:()=>f.args.downloadPath,
  },{...f.options,catalog:()=>[{id:8,domain_name:gameId}]});
  const plan=await f.plan();
  assert.equal(plan.unclaimedAcrossGames,true);
  f.state.persistent.mods.other.existing.archiveId=downloadId;
  await assert.rejects(f.write(plan),/TRACKED_ORIGINAL_IN_USE/);
  assert.equal(f.dispatches,0);
});

test('a shared payload prefix never hides conflicting siblings or a change after review',async t=>{
  const rows=Array.from({length:34},(_,n)=>['r6/scripts/Fixture/group'+(n%3)+'/item'+n+'.reds',Buffer.from('data'+n)]);
  const f=fixture(t,[...rows,entries[1]]);
  addOld(f);
  put(f.args.stagingPath,'old/r6/scripts/Fixture/group1/other.reds');
  manifest(f,'r6/scripts/Fixture/group0/unrelated.reds');
  const plan=await f.plan();
  assert.equal(plan.payloadFilesVerified,34);
  assert.equal(plan.documentFiles,1);
  put(f.args.stagingPath,'old/'+rows.at(-1)[0]);
  await assert.rejects(f.write(plan),/STAGED_PATH_CONFLICT/);
  assert.equal(f.dispatches,0);
});

test('native collection matcher sees lookup logical names and candidate before dispatch',async t=>{
  const f=fixture(t);
  addOld(f,{type:'collection',rules:[{type:'provides',reference:{logicalFileName:'alias'}}]});
  f.options.util.findModByRef=(ref,mods)=>mods[modId].attributes.logicalFileName===ref.logicalFileName?mods[modId]:undefined;
  f.api.lookupModMeta=async()=>[{value:{logicalFileName:'alias'}}];
  await assert.rejects(f.plan(),/TRACKED_ZIP_REFERENCED_OWNER/);
  assert.equal(f.dispatches,0);
});

test('changed staging root and fresh context pins cannot authorize an old plan',async t=>{
  const f=fixture(t),plan=await f.plan();
  f.args.stagingPath=path.join(path.dirname(f.file),'..','other-stage');
  fs.mkdirSync(f.args.stagingPath);
  const s=fs.statSync(f.args.stagingPath,{bigint:true});
  f.args.filesystemIds.stagingPath=s.dev+':'+s.ino;
  assert.notEqual((await f.plan()).reviewSHA256,plan.reviewSHA256);
  await assert.rejects(f.write(plan),/TRACKED_ZIP_REVIEW_CHANGED/);
  const status=await f.status();
  assert.equal(status.failure.effectsMayHaveOccurred,false);assert.equal(status.interlock,null);
  assert.equal(f.dispatches,0);
});

test('stale flags, host busy and cancellation refuse before effect, fresh plan can use a new request',async t=>{
  const f=fixture(t),plan=await f.plan();
  f.state.persistent.profiles.other.modState.old={enabled:true};
  await assert.rejects(f.write(plan),/REVIEW_CHANGED/);
  const fresh=await f.plan();
  await assert.rejects(f.write(fresh,{requestId:'tracked_test_02'},AbortSignal.abort()),/CANCELLED/);
  f.state.session.notifications.dialogs.push({id:'busy'});
  await assert.rejects(f.write(fresh,{requestId:'tracked_test_03'}),/HOST_BUSY/);
  assert.equal(f.dispatches,0);
  f.state.session.notifications.dialogs=[];
  const controller=new AbortController();
  f.during=()=>controller.abort();
  const result=await f.write(fresh,{requestId:'tracked_test_04'},controller.signal);
  assert.equal(result.enabled,false);assert.equal(f.dispatches,1);
});

for (const [phase,code,change] of [
  ['during','PROFILE_TRANSITION_PENDING',f=>{f.state.settings.profiles.nextProfileId='other';}],
  ['during','GAME_PATH_CONFLICT',f=>put(f.args.gamePath,script)],
  ['during','DOWNLOAD_ARCHIVE_CHANGED',f=>fs.appendFileSync(f.file,'changed')],
  ['after','STAGED_BYTES_UNVERIFIED',(_f,dir)=>fs.writeFileSync(path.join(dir,script),'drift')],
  ['after','STAGED_BYTES_UNVERIFIED',(_f,dir)=>put(dir,'ReadMe.txt')],
  ['after','STAGED_BYTES_UNVERIFIED',(f,dir)=>fs.linkSync(path.join(dir,script),path.join(f.args.gamePath,'alias'))],
  ['after','PROTECTED_STATE_CHANGED',f=>{f.state.persistent.profiles.other.modState.old={enabled:true};}],
  ['after','UNEXPECTED_ENABLE',f=>{f.state.persistent.profiles[profileId].modState[modId]={enabled:true};}],
  ['after','OWNER_MISMATCH',f=>{f.mods[modId].archiveId='someone-else';}],
  ['after','MANIFEST_CHANGED',f=>manifest(f,'r6/scripts/other.reds')],
  ['after','GAME_PATH_CONFLICT',f=>put(f.args.gamePath,script)],
  ['after','STAGED_PATH_CONFLICT',f=>put(f.args.stagingPath,'concurrent/'+script)],
]) test('partial install holds the original operation at '+phase+' '+code,async t=>{
  const f=fixture(t),plan=await f.plan();
  f[phase]=dir=>change(f,dir);
  await assert.rejects(f.write(plan),new RegExp(code));
  const status=await f.status();
  assert.ok(status.interlock);assert.equal(status.failure.effectsMayHaveOccurred,true);
  assert.equal(status.failure.inspectBeforeRetry,true);assert.equal(status.completion,null);
  assert.equal(status.trackedInstall.replayAllowed,false);
  if (code==='STAGED_BYTES_UNVERIFIED') assert.equal(status.trackedInstall.stagedBytesVerified,false);
  if (code==='OWNER_MISMATCH') assert.equal(status.trackedInstall.installed,false);
  await assert.rejects(f.write(plan,{requestId:'another_id'}),/UNRESOLVED_OPERATION_INTERLOCK/);
  assert.equal(f.dispatches,1);
});

for(const mode of ['missing','unexpected','conflicting','equal']) test('native metadata '+mode,async t=>{
  const f=fixture(t),value={fileMD5:f.record.fileMD5,details:{fileId:456,modId:123}};
  if (mode!=='unexpected') f.api.lookupModMeta=async()=>[{value}];
  if (mode!=='missing') f.meta=structuredClone(value);
  if (mode==='conflicting') f.meta.details.fileId=111;
  const result=f.write(await f.plan());
  if (mode==='equal') assert.equal((await result).enabled,false);
  else await assert.rejects(result,/TRACKED_ZIP_NATIVE_METADATA_CHANGED/);
  assert.equal(f.dispatches,1);
});

test('a late callback is fenced only for the original download and releases the remaining listener',async t=>{
  const f=fixture(t),plan=await f.plan();
  const pending=Promise.withResolvers();
  f.intercept=done=>pending.resolve(done);
  t.mock.timers.enable({apis:['setTimeout']});
  const result=f.write(plan);
  const done=await pending.promise;
  t.mock.timers.tick(120001);
  await assert.rejects(result,/TIMEOUT_RECONCILE/);
  const events=f.api.events;
  assert.equal(events.listenerCount('will-install-mod'),1);
  assert.doesNotThrow(()=>events.emit('will-install-mod',gameId,'other','other',{}));
  assert.throws(()=>events.emit('will-install-mod',gameId,downloadId,modId,{download:f.record}),/EXPIRED_RECONCILE/);
  assert.doesNotThrow(()=>events.emit('did-install-mod',gameId,'other','other'));
  done(Error('late'));
  assert.equal(events.listenerCount('will-install-mod'),0);
  assert.deepEqual(events.eventNames().sort(),['import-downloads','start-install-download']);
  assert.ok((await f.status()).interlock);assert.equal(f.dispatches,1);
});

test('a synchronous rejection removes hooks and a foreign did notification never throws into Vortex',async t=>{
  for (const foreign of [false,true]) {
    const f=fixture(t),plan=await f.plan();
    let observed=false;
    if (foreign) f.after=()=>{
      f.api.events.emit('did-install-mod',gameId,'different','unrelated');
      observed=true;
    };
    else f.intercept=()=>{throw Error('SYNC_REFUSAL');};
    await assert.rejects(f.write(plan),foreign?/NATIVE_RESULT/:/SYNC_REFUSAL/);
    assert.equal(observed,foreign);
    assert.deepEqual(f.api.events.eventNames().sort(),['import-downloads','start-install-download']);
    assert.ok((await f.status()).interlock);
  }
});

test('legacy adapter never gets an unsupported key, weaker request, or write',async()=>{
  for (const name of ['read_tracked_nexus_original','read_tracked_nexus_zip_plan','install_tracked_nexus_zip']) {
    const calls=[];
    const result=await clientRemote('tools/call',{name,arguments:{requireUnclaimed:true}},async method=>{
      calls.push(method);
      return {tools:[{name:'read_tracked_nexus_original',inputSchema:{properties:{}}}]};
    });
    assert.deepEqual(calls,['tools/list']);
    assert.equal(JSON.parse(result.content[0].text).error,name==='read_tracked_nexus_original'
      ?'TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE':'TRACKED_ZIP_ADAPTER_UPDATE_REQUIRED');
  }
});

test('bridge distinguishes SDK input refusal and uncertain writes without replay',async t=>{
  const f=fixture(t),plan=await f.plan();
  const result=await f.write(plan), status=await f.status();
  const params={name:'install_tracked_nexus_zip',arguments:status.attempt.parameters};
  const ack=data=>({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data});
  let attempts=0;
  const send=data=>remote('tools/call',params,async()=>{
    attempts++;
    if (data===undefined) throw Error('offline');
    return Response.json({jsonrpc:'2.0',id:1,result:data});
  },async()=>'synthetic');
  assert.deepEqual(await send(ack(result)),ack(result));
  for (const data of [undefined,{},ack({...result,enabled:true}),ack({...result,modId:'other'})])
    await assert.rejects(send(data),/reconcile_operation.*original requestId.*Do not retry/);
  const refusal=await send({isError:true,content:[{type:'text',text:
    'Input validation error: Invalid arguments for tool install_tracked_nexus_zip: unknown'}]});
  assert.equal(JSON.parse(refusal.content[0].text).error,'INVALID_TRACKED_ZIP_ARGUMENTS');
  assert.equal(attempts,6);
});

test('different game and domain with the same numeric Nexus pair still requires independent identity', async t=>{
  const f=fixture(t);
  const other=structuredClone(f.record);
  other.game=['fallout4'];other.modInfo.nexus.ids.gameId='fallout4';
  other.localPath='Another-123-456.zip';other.fileMD5='a'.repeat(32);
  f.state.persistent.downloads.files.alternate=other;
  assert.equal((await f.plan()).unclaimedAcrossGames,true);
  other.fileMD5=f.record.fileMD5;
  await assert.rejects(f.plan(),/DUPLICATE_ARCHIVE/);
  other.fileMD5='a'.repeat(32);
  other.localPath=f.record.localPath;
  await assert.rejects(f.plan(),/ARCHIVE_NAME_SHARED/);
  other.localPath='Another-123-456.zip';
  other.modInfo.ids={modId:900};
  await assert.rejects(f.plan(),/IDENTITY_CHANGED/);
  delete other.modInfo.ids;
  other.modInfo.nexus.ids.gameId=gameId;
  await assert.rejects(f.plan(),/AMBIGUOUS_DOWNLOAD_IDENTITY/);
  assert.equal(f.dispatches,0);
});

const stockRar={skip:process.platform!=='win32' || !process.env.VORTEX_TRACKED_RAR_DECODER_DIRECTORY};
const rarFixture=t=>fixture(t,entries,undefined,'rar5');

test('formats cannot cross before dispatch',async t=>{
  const zip=fixture(t),rar=rarFixture(t);
  await assert.rejects(zip.ops.read_tracked_nexus_rar5_plan(zip.args),/RAR5_REQUIRED/);
  await assert.rejects(rar.ops.read_tracked_nexus_zip_plan(rar.args),/ZIP_REQUIRED/);
  rar.record.fileMD5='0'.repeat(32);
  await assert.rejects(rar.plan(),/MD5_MISMATCH/);
  assert.equal(rar.dispatches+zip.dispatches,0);
});

test('direct RAR5 install is disabled, preserves the archive, verifies disk and never replays',stockRar,async t=>{
  const f=rarFixture(t),plan=await f.plan();
  assert.equal(plan.archiveFiles,2);
  assert.equal(plan.archiveCRCVerified,true);
  assert.equal(plan.payloadFilesVerified,1);
  assert.equal(plan.documentFiles,1);
  const result=await f.write(plan);
  assert.equal(result.enabled,false);
  const status=await f.status();
  assert.equal(status.terminalOperationVerified,true);
  assert.equal(status.interlock,null);
  assert.ok(receipts.validTrackedRar5Acknowledgement(result,status.attempt.parameters));
  assert.equal(receipts.validTrackedZipAcknowledgement(result,status.attempt.parameters),false);
  assert.deepEqual(status.trackedInstall,{installed:true,disabled:true,archiveVerified:true,soleOwnerVerified:true,
    payloadFiles:1,documentFiles:1,stagedBytesVerified:true,replayAllowed:false});
  assert.equal(fs.existsSync(path.join(f.args.stagingPath,modId,'ReadMe.txt')),false);
  assert.equal(hash(fs.readFileSync(f.file)),f.args.sha256);
  await assert.rejects(f.write(plan),/TRACKED_RAR5_REQUEST_EXISTS_RECONCILE/);
  fs.appendFileSync(path.join(f.args.stagingPath,modId,script),'drift');
  assert.equal((await f.status()).trackedInstall.stagedBytesVerified,false);
  assert.equal(f.dispatches,1);
});

test('RAR5 collision in another game and existing disk path block writes',stockRar,async t=>{
  const f=rarFixture(t),plan=await f.plan();
  f.state.persistent.mods.other.existing={archiveId:downloadId,id:'existing',state:'installed'};
  await assert.rejects(f.plan(),/CONSUMER|IN_USE|ASSOCIATED|OWNER/);
  delete f.state.persistent.mods.other.existing;
  const target=path.join(f.args.gamePath,script);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,'old');
  await assert.rejects(f.write(plan),/CONFLICT/);
  assert.equal(f.dispatches,0);
  assert.equal(fs.readFileSync(target,'utf8'),'old');
  assert.equal((await f.status()).failure.effectsMayHaveOccurred,false);
});

test('RAR5 mismatch after native registration retains interlock even if callback succeeds',stockRar,async t=>{
  const f=rarFixture(t),plan=await f.plan();
  f.after=dir=>fs.writeFileSync(path.join(dir,script),'bad!');
  await assert.rejects(f.write(plan),/TRACKED_RAR5_STAGED_BYTES_UNVERIFIED/);
  const status=await f.status();
  assert.equal(status.failure.effectsMayHaveOccurred,true);
  assert.ok(status.interlock);
  assert.equal(status.trackedInstall.installed,true);
  assert.equal(status.trackedInstall.stagedBytesVerified,false);
  assert.equal(status.completion,null);
  await assert.rejects(f.write(plan),/UNRESOLVED_OPERATION_INTERLOCK/);
  assert.equal(f.dispatches,1);
});
