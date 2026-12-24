import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTrackedWindowReader, inspectTrackedOwnerWindow } from './tracked-owner-preflight.mjs';
import { clientRemote } from './bridge.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');

test('an older adapter never receives an unknown cross-game flag or a weaker retry', async () => {
  const name = 'read_tracked_nexus_original';
  for (const properties of [{}, {requireUnclaimed:{const:false}}, {requireUnclaimed:{enum:[true,false]}}]) {
    const calls = [];
    const read = createTrackedWindowReader(async method => {
      calls.push(method);
      return {tools:[{name,inputSchema:{properties}}]};
    });
    await assert.rejects(read(name,{requireUnclaimed:true}), /TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE/);
    assert.deepEqual(calls, ['tools/list']);
  }
});

test('window and client require the same unambiguous cross-game guard before the first call',async ()=>{
  const name='read_tracked_nexus_original',args={requireUnclaimed:true};
  const tool=claims=>({name,inputSchema:{properties:{requireUnclaimed:claims}}});
  const valid=tool({type:'boolean',enum:[true]});
  for (const [inventory,allowed] of [
    [{tools:[valid]},true],
    [{tools:[valid,valid]},false],
    [{tools:[valid],nextCursor:'more'},false],
    [{tools:[tool({const:true,enum:[false]})]},false],
    [{tools:[tool({const:false,enum:[true]})]},false],
    [{tools:[tool({const:true,type:'string'})]},false],
    [{tools:[tool({const:true,not:{const:true}})]},false],
  ]) {
    const calls=[];
    const send=async method=>{
      calls.push(method);
      if (method==='tools/list') return inventory;
      return {structuredContent:{unclaimedAcrossGames:true}};
    };
    const window=createTrackedWindowReader(send);
    const client=await clientRemote('tools/call',{name,arguments:args},send);
    if (allowed) {
      assert.equal(client.structuredContent.unclaimedAcrossGames,true);
      assert.equal((await window(name,args)).unclaimedAcrossGames,true);
      assert.deepEqual(calls,['tools/list','tools/call','tools/list','tools/call']);
    } else {
      assert.deepEqual(calls,['tools/list']);
      assert.equal(JSON.parse(client.content[0].text).error,'TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE');
      await assert.rejects(window(name,args),/TRACKED_WINDOW_CROSS_GAME_PROOF_UNAVAILABLE/);
      assert.deepEqual(calls,['tools/list','tools/list']);
    }
  }
});

test('one capability read covers the parallel originals in this window only', async () => {
  const name = 'read_tracked_nexus_original', calls = [];
  const transport = async (method,params) => {
    calls.push([method,params.arguments]);
    if (method === 'tools/list') return {tools:[{name,inputSchema:{properties:{requireUnclaimed:{const:true}}}}]};
    return {structuredContent:{unclaimedAcrossGames:params.arguments.requireUnclaimed===true}};
  };
  const read = createTrackedWindowReader(transport);
  await read(name,{downloadId:'single'});
  assert.deepEqual(calls,[['tools/call',{downloadId:'single'}]]);
  const rows = ['one','two'].map(downloadId => ({downloadId,requireUnclaimed:true}));
  const proofs = await Promise.all(rows.map(args => read(name,args)));
  assert.ok(proofs.every(p => p.unclaimedAcrossGames));
  assert.deepEqual(calls.slice(1), [['tools/list',undefined], ...rows.map(args => ['tools/call',args])]);
  await createTrackedWindowReader(transport)(name,rows[0]);
  assert.equal(calls.filter(([method]) => method === 'tools/list').length,2);
});

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tracked-preflight-')));
  const gamePath = path.join(root, 'game');
  const stagingPath = path.join(root, 'staging');
  const downloadPath = path.join(root, 'downloads');
  const archiveFilename = 'Nexus Original.zip';
  const file = path.join(downloadPath, archiveFilename);
  const archive = 'ordinary fixture archive';
  t.after(async () => {
    for (const entry of await fs.readdir(downloadPath)) await fs.unlink(path.join(downloadPath, entry));
    await fs.unlink(path.join(gamePath, 'vortex.deployment.json'));
    for (const dir of [gamePath, stagingPath, downloadPath, root]) await fs.rmdir(dir);
  });
  await Promise.all([gamePath, stagingPath, downloadPath].map(dir => fs.mkdir(dir)));
  await fs.writeFile(path.join(gamePath, 'vortex.deployment.json'), '{}');
  await fs.writeFile(file, archive);
  const {dev, ino, size, mtimeNs, ctimeNs} = await fs.stat(file, {bigint: true});
  const packageRow = {archiveFilename, downloadId:'exact-download', modId:100, fileId:200,
    format:'zip', bytes:archive.length, sha256:digest(archive), manifestSHA256:digest('fixture manifest')};
  const archiveGenerationSHA256 = digest([dev, ino, size, mtimeNs, ctimeNs].join(':'));
  const context = {gameId:'cyberpunk2077', profileId:'exact-profile', gamePath, stagingPath, downloadPath,
    filesystemIds:{}};
  const answers = {
    health: context,
    read_collection_release_state: {raw:{mods:[]}, automation:{deploy:false}},
    read_native_host_activity: {activity:{}},
    read_collection_health: {collectionSession:{present:false}},
    read_native_preflight: {appVersion:{available:true,value:'2.11.0'},updater:{available:true,state:'idle',sequence:0}},
    read_deployment_automation: {enabled:false, pendingDeployment:false},
    read_tracked_nexus_original: {format:'zip', archiveSha256Verified:true, archiveGenerationSHA256,
      archiveFilenameSHA256:digest(archiveFilename)},
  };
  const inspect = (row, after = {}) => {
    const reads = new Map();
    return inspectTrackedOwnerWindow([row], context.profileId, async name => {
      const repeat = reads.has(name);
      reads.set(name, true);
      return repeat && Object.hasOwn(after,name) ? after[name] : answers[name];
    });
  };
  return {downloadPath, archive, packageRow, archiveGenerationSHA256, inspect, answers};
}

test('preflight joins the supplied filename to the exact tracked archive generation', async t => {
  const {packageRow, archiveGenerationSHA256, inspect} = await fixture(t);
  const result = await inspect(packageRow, {read_native_preflight:{
    appVersion:{available:true,value:'2.11.0'},updater:{available:true,state:'idle',sequence:0},
    observedAtUTC:'2026-12-09T12:00:00.000Z',
  }});
  assert.equal(result.planned[0].archiveName, packageRow.archiveFilename);
  assert.equal(result.planned[0].archiveGenerationSHA256, archiveGenerationSHA256);
  assert.equal(result.planned[0].occupied, false);
  assert.equal(result.approved, false);
});

test('preflight rejects a missing file and a different physical generation with identical archive bytes', async t => {
  const {downloadPath, archive, packageRow, inspect} = await fixture(t);
  const file = path.join(downloadPath, packageRow.archiveFilename);
  await fs.rename(file, file + '.old');
  await assert.rejects(inspect(packageRow), /TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED/);
  await fs.writeFile(file, archive);
  await assert.rejects(inspect(packageRow), /TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED/);
});

test('preflight requires literal tracked filename spelling even for the same Windows file',
  {skip: process.platform !== 'win32'}, async t => {
    const {downloadPath, packageRow, inspect} = await fixture(t);
    const archiveFilename = packageRow.archiveFilename.toLowerCase();
    const names = [packageRow.archiveFilename, archiveFilename];
    const [tracked, alternate] = await Promise.all(names.map(name =>
      fs.stat(path.join(downloadPath, name), {bigint: true})));
    assert.equal(alternate.ino, tracked.ino);
    await assert.rejects(inspect({...packageRow, archiveFilename}), /TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED/);
  });

test('preflight rejects unsafe and colliding derived owner IDs before consulting MCP', async t => {
  const {packageRow} = await fixture(t);
  const remote = async () => { throw Error('UNEXPECTED_MCP_READ'); };
  for (const archiveFilename of ['Nexus Original .zip', 'Nexus Original..zip', 'Nexus Original.installing.zip']) {
    await assert.rejects(inspectTrackedOwnerWindow([{...packageRow,archiveFilename}], 'exact-profile', remote),
      /TRACKED_WINDOW_OWNER_NAME/);
  }
  const duplicate = {...packageRow,archiveFilename:'NEXUS ORIGINAL.7z',format:'7z',downloadId:'second-download',fileId:201};
  await assert.rejects(inspectTrackedOwnerWindow([packageRow,duplicate], 'exact-profile', remote),
    /TRACKED_WINDOW_DUPLICATE_OWNER/);
});

test('preflight refuses newly active host, collection or updater state after proving archives', async t => {
  const {packageRow,inspect} = await fixture(t);
  for (const after of [
    {read_native_host_activity:{activity:{available:true,otherActivityCount:1}}},
    {read_collection_health:{collectionSession:{present:true}}},
    {read_native_preflight:{appVersion:{available:true,value:'2.11.0'},updater:{available:true,state:'downloaded',sequence:1}}},
  ]) await assert.rejects(inspect(packageRow,after), /TRACKED_WINDOW_NATIVE_DRIFT/);
});

test('failed archive drains outstanding reads, preserves the first error and skips later groups',async t=>{
  const {packageRow,answers}=await fixture(t);
  const rows=Array.from({length:8},(_,i)=>({...packageRow,fileId:200+i,downloadId:'download-'+i,
    archiveFilename:'Archive '+i+'.zip'}));
  const calls=[];
  let outstanding=0;
  const read=async(name,args)=>{
    if(name!=='read_tracked_nexus_original')return answers[name];
    calls.push(args.downloadId);
    if(args.nexusFileId===201)throw Error('SECOND_ORIGINAL_FAILED');
    outstanding++;
    await new Promise(resolve=>setImmediate(resolve));
    outstanding--;
    throw Error('SLOW_FAILURE');
  };
  await assert.rejects(inspectTrackedOwnerWindow(rows,'exact-profile',read),/SECOND_ORIGINAL_FAILED/);
  assert.equal(outstanding,0);
  assert.deepEqual(calls,['download-0','download-1','download-2']);
});

test('failed native observation drains nested host and metadata reads before returning',async t=>{
  const {packageRow,answers}=await fixture(t);
  const done=[];
  const read=async name=>{
    if(name==='read_native_host_activity')throw Error('HOST_READ_FAILED');
    if(name!=='health'){
      await new Promise(resolve=>setImmediate(resolve));
      done.push(name);
    }
    return answers[name];
  };
  await assert.rejects(inspectTrackedOwnerWindow([packageRow],'exact-profile',read),/HOST_READ_FAILED/);
  assert.deepEqual(done.sort(),['read_collection_health','read_collection_release_state','read_deployment_automation','read_native_preflight']);
});

test('caller cancellation before and during archive review prevents follow-up observations',async t=>{
  const {packageRow,answers}=await fixture(t);
  for(const early of [true,false]){
    const controller=new AbortController();
    const calls=[];
    if(early)controller.abort(new Error('STOP_REVIEW'));
    const read=async name=>{
      calls.push(name);
      if(name==='read_tracked_nexus_original')controller.abort(new Error('STOP_REVIEW'));
      return answers[name];
    };
    await assert.rejects(inspectTrackedOwnerWindow([packageRow],'exact-profile',read,{signal:controller.signal}),/STOP_REVIEW/);
    assert.equal(calls.filter(n=>n==='health').length,early?0:1);
    assert.equal(calls.at(-1),early?undefined:'read_tracked_nexus_original');
  }
});

test('synchronous cancellation inside a native read drains its siblings and starts no more MCP calls',async t=>{
  const {packageRow,answers}=await fixture(t);
  const controller=new AbortController();
  const calls=[];
  await assert.rejects(inspectTrackedOwnerWindow([packageRow],'exact-profile',name=>{
    calls.push(name);
    if(name==='read_native_host_activity')controller.abort(Error('STOP_NOW'));
    return answers[name];
  },{signal:controller.signal}),/STOP_NOW/);
  assert.deepEqual(calls,['health','read_collection_release_state','read_native_host_activity']);
  await new Promise(resolve=>setImmediate(resolve));
});

test('eight originals keep order, caller inputs and bounded in-flight hash reads',async t=>{
  const {packageRow,answers,downloadPath}=await fixture(t);
  const proofs=new Map();
  const rows=[];
  for(let i=0;i<8;i++){
    const archiveFilename='Review '+i+'.zip',downloadId='file-'+i;
    const bytes=Buffer.from('fixture '+i);
    const file=path.join(downloadPath,archiveFilename);
    await fs.writeFile(file,bytes,{flag:'wx'});
    const {dev,ino,size,mtimeNs,ctimeNs}=await fs.stat(file,{bigint:true});
    rows.push({...packageRow,fileId:200+i,modId:100+i,downloadId,archiveFilename,bytes:bytes.length,sha256:digest(bytes)});
    proofs.set(downloadId,{...answers.read_tracked_nexus_original,archiveFilenameSHA256:digest(archiveFilename),
      archiveGenerationSHA256:digest([dev,ino,size,mtimeNs,ctimeNs].join(':'))});
  }
  let active=0,peak=0;
  const ids=rows.map(row=>row.downloadId);
  const task=inspectTrackedOwnerWindow(rows,'exact-profile',async(name,args)=>{
    if(name!=='read_tracked_nexus_original')return answers[name];
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,8-ids.indexOf(args.downloadId)));
    active--;
    return proofs.get(args.downloadId);
  });
  rows.reverse();
  rows[0].archiveFilename='changed.zip';
  const observation=await task;
  assert.equal(peak,3);
  assert.equal(active,0);
  assert.deepEqual(observation.planned.map(row=>row.downloadId),ids);
  assert.equal(observation.approved,false);
});

test('ordinary manifest read receives cancellation and settles before the SDK rejects',async t=>{
  const {packageRow,answers}=await fixture(t);
  const controller=new AbortController();
  const readFile=fs.readFile;
  let observed=false;
  t.mock.method(fs,'readFile',async function(file,options){
    if(path.basename(file)==='vortex.deployment.json'){
      controller.abort(Error('MANIFEST_STOP'));
      observed=options?.signal?.aborted===true;
    }
    return readFile(file,options);
  });
  await assert.rejects(inspectTrackedOwnerWindow([packageRow],'exact-profile',name=>answers[name],
    {signal:controller.signal}),/MANIFEST_STOP/);
  assert.equal(observed,true);
});

test('explicit DEV monitoring cannot silently fall back to an older uninstrumented host',async t=>{
  const {packageRow,answers}=await fixture(t);
  const scopes=[];
  await assert.rejects(inspectTrackedOwnerWindow([packageRow],'exact-profile',(name,args)=>{
    if(name==='read_collection_release_state')scopes.push(args);
    return answers[name];
  },{localDownloadIds:['local-1']}),/TRACKED_(DRIFT|WINDOW|LOCAL)/);
  assert.deepEqual(scopes[0].localDownloadIds,['local-1']);
  for(const ids of [[],['broken','broken'],['exact-download'],['a'.repeat(129)]]){
    await assert.rejects(inspectTrackedOwnerWindow([packageRow],'exact-profile',
      ()=>assert.fail('read before validation'),{localDownloadIds:ids}),/TRACKED_WINDOW_LOCAL/);
  }
});
