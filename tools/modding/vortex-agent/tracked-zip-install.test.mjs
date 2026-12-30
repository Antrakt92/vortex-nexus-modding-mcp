import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {crc32,deflateRawSync} from 'node:zlib';
import {storedRar5} from './stored-rar5-test-fixture.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {createOperations} from './guard.cjs';
import receipts from './receipts.cjs';
import serialization from './serialization.cjs';
import {preflightPlan,runPlan,inspectPlan} from './session.mjs';
import {createPlanJournal} from './plan-journal.mjs';
import {planQueue} from './plan-contract.mjs';
import {clientRemote,remote} from './bridge.mjs';
import {inspectOwnZip,inspectTrackedZip} from './own-zip.cjs';

const gameId='cyberpunk2077', profileId='fixture', downloadId='original-1', modId='Fixture One-123-456';
const script='r6/scripts/Fixture/file.reds';
const hash=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
const entries=[[script,Buffer.from('test')],['ReadMe.txt',Buffer.from('docs')]];
function fixture(t, rows=entries, attr=0x01a40000,format='zip',zip=storedZip) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tracked-zip-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dirs=Object.fromEntries(['gamePath','stagingPath','downloadPath'].map(key=>{
    const dir=path.join(root,key);fs.mkdirSync(dir);return [key,fs.realpathSync(dir)];
  }));
  const rar=format==='rar5';
  const bytes=rar?storedRar5(rows.map(([path,data])=>({path,data}))):zip(rows);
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
    mods:state.persistent.mods[gameId],dispatches:0,members:new Map([[downloadId,{rows,record,modId}]])};
  events.on('import-downloads',()=>assert.fail('never reimport'));
  events.on('start-install-download',(id,opts,done)=>{
    f.dispatches++;
    assert.ok(f.members.has(id));
    const {rows,record,modId}=f.members.get(id);
    const {ids}=record.modInfo.nexus;
    assert.equal(opts.profileId,profileId);assert.equal(opts.allowAutoEnable,false);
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
      attributes:{modSize:rows.reduce((n,[p,data])=>n+(p.includes('/')?data.length:0),0),modId:ids.modId,fileId:ids.fileId,fileMD5:record.fileMD5,source:'nexus'}};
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
  assert.equal(Object.hasOwn(result,'stateSHA256'),false);
  assert.equal(Object.hasOwn(result,'archiveGenerationSHA256'),false);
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

// Append a directory record without including it in the installer's file list.
function deflatedDirectory(rows,name='r6/scripts/',data=Buffer.alloc(0),packed=deflateRawSync(data)){
  const bytes=storedZip([...rows,[name,packed]]);
  const central=bytes.length-22-46-Buffer.byteLength(name), local=bytes.readUInt32LE(central+42);
  bytes.writeUInt16LE(8,local+8);bytes.writeUInt16LE(8,central+10);
  bytes.writeUInt32LE(crc32(data),local+14);bytes.writeUInt32LE(crc32(data),central+16);
  bytes.writeUInt32LE(data.length,local+22);bytes.writeUInt32LE(data.length,central+24);
  return bytes;
}

test('tracked ZIP verifies deflated empty directory records without installing them as files',async t=>{
  const f=fixture(t,entries,0x01a40000,'zip',deflatedDirectory);
  const bytes=fs.readFileSync(f.file);
  assert.throws(()=>inspectOwnZip(bytes),/UNSUPPORTED_ZIP/);
  assert.deepEqual(inspectTrackedZip(bytes).payloadDirectories,['r6','r6/scripts','r6/scripts/Fixture']);
  const readiness=await f.ops.read_tracked_nexus_install_readiness(f.args);
  assert.equal(readiness.archiveCRCVerified,true);
  assert.equal(readiness.payloadFilesVerified,2);
  const plan=await f.plan();
  assert.equal(plan.archiveFiles,2);
  assert.equal((await f.write(plan)).payloadFilesVerified,1);
  assert.equal((await f.status()).trackedInstall.stagedBytesVerified,true);
  assert.throws(()=>inspectTrackedZip(deflatedDirectory(entries,'r6/unused/')),/EMPTY_DIRECTORY/);
  assert.throws(()=>inspectTrackedZip(deflatedDirectory(entries,'r6/',Buffer.from('x'))),/UNSUPPORTED_ZIP/);
  assert.throws(()=>inspectTrackedZip(deflatedDirectory(entries,'r6/',Buffer.alloc(0),Buffer.from([3,0,1]))),/ZIP_CONTENT_INVALID/);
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

// Real archive guards, session runner, local journal and durable adapter receipts.
// Only the Vortex event handlers and the state store are simulated.
function batchFixture(t,extra=['r6/scripts/Second/second.reds']) {
  const f=fixture(t);
  const {downloadId:original,nexusModId,nexusFileId,size,sha256,...context}=f.args;
  const operation='install_tracked_nexus_zip';
  const sources=[{operation,requestId:'tracked_batch_1',downloadId:original,nexusModId,nexusFileId,size,sha256}];
  for(const name of extra){
    const i=sources.length+1, id='original-'+i, modId='Fixture Extra '+i;
    const rows=[...[name].flat().map((p,j)=>[p,Buffer.from('next '+i+'/'+j)]),['ReadMe.txt',Buffer.from('doc '+i)]];
    const bytes=storedZip(rows);
    const record=structuredClone(f.record), ids=record.modInfo.nexus.ids;
    record.localPath=modId+'.zip'; record.fileMD5=hash(bytes,'md5'); record.size=bytes.length;
    record.modInfo.nexus.modInfo.mod_id=ids.modId=123+i;
    record.modInfo.nexus.fileInfo.file_id=ids.fileId=456+i;
    fs.writeFileSync(path.join(context.downloadPath,record.localPath),bytes,{flag:'wx'});
    f.state.persistent.downloads.files[id]=record;
    f.members.set(id,{rows,record,modId});
    sources.push({operation,requestId:'tracked_batch_'+i,downloadId:id,nexusModId:ids.modId,nexusFileId:ids.fileId,
      size:bytes.length,sha256:hash(bytes)});
  }
  const journal=createPlanJournal({root:path.join(path.dirname(f.options.receipts),'journal')});
  const call=async (name,args)=>name==='health'?{protocol:'vortex-agent/1',...context}:f.ops[name](args);
  const proposal=(signal)=>f.ops.read_tracked_nexus_batch_plan({context,sources},signal);
  return Object.assign(f,{context,sources,journal,call,proposal});
}

test('joint proposal scans staging once for eight archives and never dispatches',async t=>{
  const f=batchFixture(t,Array.from({length:7},(_,i)=>'r6/scripts/Extra'+i+'/file.reds'));
  const original=fs.readdirSync;
  let scans=0;
  t.mock.method(fs,'readdirSync',(dir,...rest)=>{
    if(path.resolve(dir)===f.context.stagingPath)scans++;
    return original(dir,...rest);
  });
  const plan=await f.proposal();
  assert.equal(plan.steps.length,8);
  assert.equal(scans,1);
  scans=0;
  for(const {operation,requestId,...pins} of f.sources) await f.ops.read_tracked_nexus_zip_plan({...f.context,...pins});
  assert.equal(scans,16);
  assert.equal(f.dispatches,0);
  assert.equal(fs.existsSync(f.options.receipts),false);
});

// Measure only the read proposal. Wall-clock thresholds are deliberately
// excluded from correctness checks. The scan-count test above always runs.
test('tracked proposal catalog benchmark',{skip:process.env.VORTEX_BENCH_TRACKED_PLAN!=='1'},async t=>{
  const f=batchFixture(t,Array.from({length:7},(_,i)=>'r6/scripts/Extra'+i+'/file.reds'));
  for(let i=0;i<500;i++){
    const id='old'+i;
    fs.mkdirSync(path.join(f.context.stagingPath,id,'r6/scripts'),{recursive:true});
    f.mods[id]={id,state:'installed',installationPath:id,archiveId:'old-download-'+i};
  }
  const times=[[],[]];
  for(let round=0;round<8;round++){
    for(let k=0;k<2;k++){
      const method=(round+k)%2,start=performance.now();
      if(method===1)assert.equal((await f.proposal()).steps.length,8);
      else for(const {operation,requestId,...pins} of f.sources){
        const result=await f.ops.read_tracked_nexus_zip_plan({...f.context,...pins});
        assert.equal(result.nativeEffects,false);
      }
      if(round)times[method].push(Math.round(performance.now()-start));
    }
  }
  assert.equal(f.dispatches,0);
  t.diagnostic(JSON.stringify({singleMs:times[0],jointMs:times[1],medianMs:times.map(t=>t.toSorted((a,b)=>a-b)[3])}));
});

for(const name of [script,script.toLowerCase(),script+'/sub.reds','r6/scripts/B/b.reds']) {
  test('batch refuses overlapping deployment paths before dispatch for '+name,async t=>{
    const f=batchFixture(t,name.endsWith('b.reds')?[name+'/file.reds',name]:[name]);
    await assert.rejects(f.proposal(),/TRACKED_BATCH_PATH_CONFLICT/);
    assert.equal(f.dispatches,0);
  });
}

test('batch holds on cross-source aliases, metadata drift or cancellation and keeps archives closed',async t=>{
  for(const cause of ['alias','drift','cancel','bytes']) {
    const f=batchFixture(t),controller=new AbortController();
    let lookups=0;
    f.api.lookupModMeta=async()=>{
      if(++lookups===2) {
        if(cause==='drift')f.state.persistent.profiles.other.name='renamed';
        if(cause==='cancel')controller.abort();
        if(cause==='bytes')fs.appendFileSync(f.file,'changed');
      }
      return cause==='alias'?[{value:{logicalFileName:'same'}}]:[];
    };
    const refusal={alias:/TRACKED_BATCH_OWNER_COLLISION/,drift:/STALE_STATE/,cancel:/CANCELLED/,bytes:/CHANGED|MISMATCH|STALE/};
    await assert.rejects(f.proposal(controller.signal),refusal[cause]);
    assert.equal(f.dispatches,0);
    fs.renameSync(f.file,f.file+'.closed');
  }
});

const windowsPlan={skip:process.platform!=='win32'};
test('joint review advances by verified state only, installs disabled, and remains inspectable',windowsPlan,async t=>{
  const f=batchFixture(t), plan=await f.proposal(),snapshot=structuredClone(plan);
  const queue=planQueue(plan);
  assert.notEqual(queue[0].args.reviewSHA256,(await f.plan()).reviewSHA256);
  assert.equal((await preflightPlan(plan,f)).status,'ready');
  assert.equal(f.dispatches,0);
  const result=await runPlan(plan,{...f,apply:true});
  assert.equal(result.status,'completed',JSON.stringify(result));
  assert.deepEqual(plan,snapshot);
  assert.equal(result.completed.length,2);
  assert.ok(result.completed.every(step=>step.installedRecordVerified && step.enabled===false && step.documentFiles===1));
  assert.equal(result.diskDeploymentVerified,false);
  const {events}=f.journal.read(result.planId);
  assert.notEqual(events[1].stateSHA256,plan.initialStateSHA256);
  assert.notEqual(events[2].args.reviewSHA256,queue[1].args.reviewSHA256);
  assert.equal(events[3].stateSHA256,result.completed[1].stateSHA256);
  assert.deepEqual(f.state.persistent.profiles[profileId].modState,{});
  f.state.persistent.profiles[profileId].modState[modId]={enabled:true};
  const inspected=await inspectPlan(result.planId,f);
  assert.equal(inspected.status,'completed');
  assert.equal(inspected.currentStateVerified,false);
  const status=await inspectPlan(result.planId,{...f,call:async(name,args)=>{
    const row=await f.call(name,args);
    if(args.requestId===plan.steps[1].requestId)row.completion.archiveGenerationSHA256='f'.repeat(64);
    return row;
  }});
  assert.equal(status.status,'partial');
  assert.equal(status.steps[1].code,'TRACKED_BATCH_RECEIPT_GENERATION_CHANGED');
  assert.equal((await runPlan(plan,{...f,apply:true})).status,'stopped');
  assert.equal(f.dispatches,2);
});

test('batch catches stale approval or an already-used later request before the first effect',windowsPlan,async t=>{
  for(const mode of ['stale','used','source','generation']){
    const f=batchFixture(t),plan=await f.proposal();
    const call=async (name,args)=>{
      if(mode==='used' && name==='reconcile_operation' && args.requestId===plan.steps[1].requestId)
        return {attempt:{},completion:null,failure:null,interlock:null};
      return f.call(name,args);
    };
    if(mode==='stale')f.state.persistent.profiles.other.name='modified';
    if(mode==='source')plan.steps[1].sourceSHA256='0'.repeat(64);
    if(mode==='generation')plan.steps[1].archiveGenerationSHA256='0'.repeat(64);
    assert.equal((await preflightPlan(plan,{...f,call})).status,'blocked');
    const result=await runPlan(plan,{...f,call,apply:true});
    assert.equal(result.status,'stopped');
    if(mode!=='used')assert.equal(result.code,'TRACKED_BATCH_PLAN_CHANGED');
    assert.equal(f.dispatches,0);
  }
});

test('batch stops before the next dispatch on profile drift or incomplete staged proof',windowsPlan,async t=>{
  for(const mode of ['external','partial']){
    const f=batchFixture(t),plan=await f.proposal();
    const call=async(name,args)=>{
      const value=await f.call(name,args);
      if(name==='reconcile_operation' && value.completion){
        if(mode==='external')f.state.persistent.profiles.other.name='drift after observation';
        else return {...value,trackedInstall:{...value.trackedInstall,stagedBytesVerified:false}};
      }
      return value;
    };
    const result=await runPlan(plan,{...f,call,apply:true});
    assert.equal(result.status,'stopped');
    assert.equal(result.code,'TRACKED_BATCH_OBSERVATION_UNCERTAIN');
    assert.equal(f.dispatches,1);
  }
});

test('lost second acknowledgement is reconciled, never replayed, and the third is not attempted',windowsPlan,async t=>{
  const f=batchFixture(t,['r6/scripts/B/b.reds','r6/scripts/C/c.reds']),plan=await f.proposal();
  const call=async(name,args)=>{
    const value=await f.call(name,args);
    if(name===plan.steps[1].operation && args.requestId===plan.steps[1].requestId) throw Error('LOST_RESPONSE');
    return value;
  };
  const result=await runPlan(plan,{...f,call,apply:true});
  assert.equal(result.status,'stopped');assert.equal(result.code,'LOST_RESPONSE');
  assert.equal(result.reconciliation.terminalOperationVerified,true);
  const inspected=await inspectPlan(result.planId,f);
  assert.equal(inspected.status,'partial');
  assert.deepEqual(inspected.steps.map(step=>step.state),['adapter_completed','adapter_completed','intent_not_recorded']);
  assert.equal((await runPlan(plan,{...f,apply:true})).status,'stopped');
  assert.equal(f.dispatches,2);
});

test('batch reserves room for every directory and every owner, including other games',async t=>{
  const f=batchFixture(t), list=fs.readdirSync;
  const extra={name:'file',isDirectory:()=>false,isSymbolicLink:()=>false};
  const fake=t.mock.method(fs,'readdirSync',(dir,...rest)=>path.resolve(dir)===f.context.stagingPath
    ? Array(9999).fill(extra) : list(dir,...rest));
  await assert.rejects(f.proposal(),/CONFLICT_SCAN_LIMIT/);
  fake.mock.restore();
  f.state.persistent.mods.other=Object.fromEntries(Array.from({length:9999},(_,i)=>[i,{state:'installed'}]));
  await assert.rejects(f.proposal(),/TRACKED_ORIGINAL_INVENTORY/);
  assert.equal(f.dispatches,0);
});

test('batch accounts for the cost of checking later trees against proposed owners',async t=>{
  // Existing owners cost 99 * 1001 probes in a merged review. Once A
  // occupies the same prefixes, B alone would cost 100 * 1000 plus game.
  const paths=Array.from({length:997},(_,i)=>'r6/scripts/Fixture/new'+i+'.reds');
  const f=batchFixture(t,[paths]),list=fs.readdirSync,stat=fs.lstatSync;
  const root=f.context.stagingPath;
  const folders=Array.from({length:99},(_,i)=>({name:'old'+i,isDirectory:()=>true,isSymbolicLink:()=>false}));
  t.mock.method(fs,'readdirSync',(dir,...rest)=>path.resolve(dir)===root?folders:list(dir,...rest));
  t.mock.method(fs,'lstatSync',(file,...rest)=>{
    if(!file.startsWith(root+path.sep+'old'))return stat(file,...rest);
    return file.endsWith('.reds')?undefined:{isSymbolicLink:()=>false,isDirectory:()=>true};
  });
  await assert.rejects(f.proposal(),/CONFLICT_SCAN_LIMIT/);
  assert.equal(f.dispatches,0);
});

test('batch includes alternate names from the download and identifies the failing input',async t=>{
  const f=batchFixture(t),second=f.members.get('original-2');
  second.record.modInfo.meta={additionalLogicalFileNames:[modId.toLowerCase()]};
  await assert.rejects(f.proposal(),/TRACKED_BATCH_OWNER_COLLISION/);
  second.record.modInfo.meta={logicalFileName:{}};
  await assert.rejects(f.proposal(),/TRACKED_BATCH_2_TRACKED_ZIP_METADATA_CONFLICT/);
  delete second.record.modInfo.meta;
  const bad={...f.sources[1],sha256:'f'.repeat(64)};
  await assert.rejects(f.ops.read_tracked_nexus_batch_plan({context:f.context,sources:[f.sources[0],bad]}),
    /TRACKED_BATCH_2_PACKAGE_PIN_MISMATCH/);
  assert.equal(f.dispatches,0);
});

test('batch stops if the previous payload or original changes between steps or at final review',windowsPlan,async t=>{
  for(const phase of ['original','identical','staged','final']) {
    const f=batchFixture(t),plan=await f.proposal();
    let altered=false;
    const call=async(name,args)=>{
      const value=await f.call(name,args);
      if(!altered && name==='reconcile_operation' && value.completion && f.dispatches===(phase==='final'?2:1)){
        if(phase==='identical'){
          fs.renameSync(f.file,f.file+'.held');
          fs.copyFileSync(f.file+'.held',f.file,fs.constants.COPYFILE_EXCL);
        } else fs.appendFileSync(phase==='original'?f.file:path.join(f.args.stagingPath,modId,script),'drift');
        altered=true;
      }
      return value;
    };
    const result=await runPlan(plan,{...f,call,apply:true});
    assert.equal(result.status,'stopped');
    assert.equal(result.code,'TRACKED_BATCH_OBSERVATION_UNCERTAIN');
    assert.equal(f.dispatches,phase==='final'?2:1);
    assert.equal(f.journal.read(result.planId).state,'stopped');
  }
});

test('missing or unchanged terminal state is never a verified batch step, even after losing its response',windowsPlan,async t=>{
  for(const mode of ['unchanged','lost','missing','generation']){
    const f=batchFixture(t),plan=await f.proposal();
    let prior;
    const call=async(name,args)=>{
      const value=await f.call(name,args);
      if(name===plan.steps[0].operation){
        if(f.dispatches===1)prior=value.stateSHA256;
        else if(mode!=='unchanged')throw Error('LOST_RESPONSE');
        else value.stateSHA256=prior;
      }
      if(name==='reconcile_operation' && args.requestId===plan.steps[1].requestId && value.completion){
        if(mode==='missing')delete value.completion.stateSHA256;
        else if(mode==='generation')value.completion.archiveGenerationSHA256='a'.repeat(64);
        else value.completion.stateSHA256=prior;
      }
      return value;
    };
    const result=await runPlan(plan,{...f,call,apply:true});
    assert.equal(result.status,'stopped');
    assert.equal(result.completed.length,1);
    assert.equal(result.reconciliation.terminalOperationVerified,false);
    const status=await inspectPlan(result.planId,{...f,call});
    assert.equal(status.status,'partial');
    assert.equal(status.steps[1].state,'uncertain');
    assert.equal(f.dispatches,2);
  }
});

test('a stopped tracked batch can review just its untouched last ZIP without changing the single install contract',windowsPlan,async t=>{
  const f=batchFixture(t),plan=await f.proposal();
  const controller=new AbortController();
  const call=async(name,args)=>{
    const value=await f.call(name,args);
    if(name===plan.steps[0].operation)controller.abort();
    return value;
  };
  const stop=await runPlan(plan,{...f,call,signal:controller.signal,apply:true});
  assert.equal(stop.code,'PLAN_CANCELLED');
  assert.equal(stop.completed.length,1);
  const {requestId,operation,...pins}=f.sources[1];
  const next=await f.ops.read_tracked_nexus_zip_plan({...f.context,...pins});
  assert.equal(next.sourceSHA256,plan.steps[1].sourceSHA256);
  assert.equal(next.archiveGenerationSHA256,plan.steps[1].archiveGenerationSHA256);
  assert.equal(next.stateSHA256,stop.completed[0].stateSHA256);
  const {reviewTrackedRemainder}=await import('./session.mjs');
  const review=await reviewTrackedRemainder(stop.planId,f);
  assert.equal(review.status,'review_required',JSON.stringify(review));
  assert.deepEqual(review.plan.steps,[plan.steps[1]]);
  assert.notEqual(planQueue(review.plan)[0].args.reviewSHA256,next.reviewSHA256);
  assert.equal(f.dispatches,1);
  assert.equal((await preflightPlan(review.plan,f)).status,'ready');
  const done=await runPlan(review.plan,{...f,apply:true});
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.planId,review.remainingPlanId);
  assert.deepEqual(done.completed.map(x=>x.requestId),[requestId]);
  assert.equal((await inspectPlan(done.planId,f)).status,'completed');
  assert.equal((await inspectPlan(stop.planId,f)).status,'partial');
  assert.equal((await reviewTrackedRemainder(stop.planId,f)).status,'blocked');
  assert.equal(f.dispatches,2);
});

test('single tracked reviews preserve exact digests and refuse non-string pins before serialization',()=>{
  const text='a'.repeat(64);
  for (const {plan} of receipts.TRACKED_ARCHIVES) {
    for(const key of ['reviewSHA256','sourceSHA256','stateSHA256','archiveGenerationSHA256']) {
      assert.deepEqual(serialization.safe({[key]:text},null,plan),{[key]:text});
      for (const bad of [false,null,0,[],[text],{unexpected:true},'invalid']) {
        assert.throws(()=>serialization.safe({[key]:bad},null,plan),/OPERATIONAL_VALUE_NOT_CURATED/);
      }
      assert.throws(()=>serialization.safe({[key]:text},null,plan,['aaa']),/OPERATIONAL_SECRET_OVERLAP/);
    }
  }
});
