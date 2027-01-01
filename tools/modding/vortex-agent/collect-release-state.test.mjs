import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {readPinnedReleaseFile, collectReleaseState, finalizeReleaseCapture, inspectReleaseCapture, recoverReleaseCapture,
  reviewApprovedDownloadBaseline, runReleaseInstallation} from './collect-release-state.mjs';
import receipts from './receipts.cjs';
import releaseProjection from './collection-release-state.cjs';
import {readReleaseWithPrivateRoots} from './private-collection-activation.cjs';
import {diagnoseCollectionInstall,waitForCollectionActivity} from './inspection.cjs';
import {createToolCaller} from './session.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
function completedReceipt(operation, parameters, at, result, completedAt = at) {
  const {requestId,gameId,profileId} = parameters;
  const identity = {protocol:'vortex-agent/1',receiptVersion:receipts.VERSION,operation,requestId,gameId,profileId};
  return {
    attempt:{...identity,at,parameters},
    completion:{...identity,at:completedAt,operationCompleted:true,diskDeploymentVerified:false,
      verificationRequired:receipts.VERIFICATION,...result},
  };
}
const staged = {enabled:false,installedRecordVerified:true,payloadFilesVerified:1};
const started = {started:true,sessionId:'session',rejectedUnaddressableVote:true,requiredCount:1,
  installationCompleted:false};
function releaseState(context, modId='same', downloads={}) {
  const {gameId,profileId}=context;
  const state={
    settings:{automation:{deploy:true,install:false,enable:false,start:false,minimized:true}},
    persistent:{
      mods:{[gameId]:{[modId]:{id:modId,state:'installed'}},other:{}},
      profiles:{[profileId]:{gameId,modState:{[modId]:{enabled:true}}},other:{gameId:'other',modState:{}}},
      downloads:{files:downloads},
    },
  };
  return releaseProjection.readCollectionReleaseState({getState:()=>state},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId});
}
function installedSnapshot(snapshot,{modId,downloadId},atUTC,change=()=>{}) {
  const {gameId,profileId}=snapshot.context;
  const native={settings:{automation:snapshot.state.automation},persistent:{
    profiles:{[profileId]:{gameId,modState:{same:{enabled:true},[modId]:{enabled:true}}},
      other:{gameId:'other',modState:{}}},
    mods:{[gameId]:{same:{id:'same',state:'installed'},
      [modId]:{id:modId,state:'installed',type:'collection',installationPath:modId,archiveId:downloadId}},other:{}},
    downloads:{files:{[downloadId]:{game:[gameId],state:'finished',localPath:modId+'.zip',installed:{gameId,modId}}}},
  }};
  change(native.persistent);
  const {privateRootMatches,...state}=readReleaseWithPrivateRoots({getState:()=>native},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId,includePrivateRoots:true});
  return {...snapshot,atUTC,state,privateRootMatches,stateSHA256:sha(JSON.stringify(state))};
}
function withDownloads(snapshot,...ids) {
  const rows=Object.fromEntries(ids.map(id=>[id,{game:[snapshot.gameId],state:'finished',localPath:id+'.zip'}]));
  const {downloads,gameDownloads}=releaseState(snapshot,'same',rows).raw;
  return {...snapshot,raw:{...snapshot.raw,downloads,gameDownloads}};
}

async function fixture(t, drift, payload = 'x') {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'release-capture-'));
  t.after(() => fs.rm(temp,{recursive:true,force:true}));
  const context = {
    gameId:'cyberpunk2077', profileId:'active', gamePath:temp,
    stagingPath:path.join(temp,'stage'), downloadPath:path.join(temp,'downloads'),
    filesystemIds:{},
  };
  await fs.mkdir(path.join(context.stagingPath,'owner'),{recursive:true});
  await fs.mkdir(context.downloadPath);
  for (const key of ['gamePath','stagingPath','downloadPath']) {
    const info = await fs.lstat(context[key],{bigint:true});
    context.filesystemIds[key] = `${info.dev}:${info.ino}`;
  }
  const game = path.join(temp,'managed'), stage = path.join(context.stagingPath,'owner','managed');
  await fs.writeFile(stage,payload);
  await fs.link(stage,game);
  const managed = await fs.lstat(game,{bigint:true});
  const manifest = path.join(temp,'vortex.deployment.json');
  await fs.writeFile(manifest,'test manifest');
  const packagePath = path.join(temp,'candidate.zip');
  await fs.writeFile(packagePath,'candidate bytes');
  const output = path.join(temp,'evidence');
  const input = path.join(temp,'disk-input.json');
  const packet = JSON.stringify({schema:'read-capture-disk-input/1',health:context,observedAtUTC:new Date().toISOString(),
    manifestSHA256:sha('test manifest'),preferenceCandidates:[path.join(temp,'prefs.json')]});
  await fs.writeFile(input,packet);
  const inputSHA256 = sha(packet);
  let reads = 0;
  return {output,game,args:{
    output, input, inputSHA256, candidate:{path:packagePath,sha256:sha('candidate bytes')},
    async call(tool,params) {
      if (tool === 'health') return {...context,protocol:'vortex-agent/1',privateRootCheckVersion:1};
      if (tool === 'wait_for_collection_activity') return {
        collectionSession:{available:true,present:false},nativeDialog:{available:true,count:0},
        renderer:{available:true,prompts:{installNow:false,done:false,downloadUpdate:false}},
      };
      assert.equal(tool,'read_collection_release_state');
      if (++reads === 2 && drift === 'manifest') await fs.writeFile(manifest,'replacement');
      const state=releaseState(context,reads>1 && drift==='state'?'changed':'same');
      return params?.includePrivateRoots ? {...state,privateRootMatches:[]} : state;
    },
    async capture() {
      await fs.mkdir(output);
      const file = path.join(output,'ROOT-DISK-BEFORE.json');
      const data = JSON.stringify({schema:'root-current-physical-ledger/1',health:context,
        manifestSHA256:sha('test manifest'),records:[{game,stage,nodeId:`${managed.dev}:${managed.ino}`,
          bytes:Buffer.byteLength(payload),sha256:sha(payload),links:2}],noManagedWrites:true,settings:[],
        preferenceDiscovery:{schema:'read-capture-preference-discovery/1',files:[]},
        sourceProof:input,sourceProofSHA256:inputSHA256});
      await fs.writeFile(file,data);
      return {file,sha256:sha(data),status:'captured',noManagedWrites:true,health:context,manifestPairs:1};
    },
  }};
}

test('download successor keeps the same disk evidence and accepts only exact added finished rows', async t => {
  const {args} = await fixture(t);
  const proof = await collectReleaseState(args);
  const original = JSON.parse(await fs.readFile(proof.file,'utf8'));
  const before = {path:proof.file,sha256:proof.sha256};
  const newRow = {id:'approved-archive',state:'finished'};
  const added = withDownloads(original.state,newRow.id);
  const capture = (state,updateDisk) => async ({output}) => {
    await fs.mkdir(output);
    let disk = original.disk;
    if (updateDisk) {
      const current = JSON.parse(await fs.readFile(disk.path,'utf8'));
      const data = JSON.stringify({...current,...updateDisk});
      const updated = path.join(output,'ROOT-DISK-BEFORE.json');
      await fs.writeFile(updated,data);
      disk = {...disk,path:updated,sha256:sha(data)};
    }
    const file = path.join(output,'RELEASE-STATE-AND-DISK.json');
    const data = JSON.stringify({...original,disk,state,stateSHA256:sha(JSON.stringify(state))});
    await fs.writeFile(file,data);
    return {file,sha256:sha(data)};
  };
  const options = {before,workflowId:sha('approved workflow'),createdDownloadIds:[newRow.id],call:args.call};
  assert.equal(await reviewApprovedDownloadBaseline(options),null);
  const latest = await reviewApprovedDownloadBaseline({...options,apply:true,takeSnapshot:capture(added)});
  assert.deepEqual(await reviewApprovedDownloadBaseline(options),latest);
  assert.notEqual(latest.path,before.path);
  for (const [label,state,disk] of [
    ['changed mod',withDownloads(releaseState(original.context,'collateral-mod'),newRow.id)],
    ['unrelated download',withDownloads(original.state,newRow.id,'stray')],
    ['unfinished',{...added,raw:{...added.raw,downloads:[{...added.raw.downloads[0],state:'started'}]}}],
    ...[[],['game','state'],['game','localPath'],['state','localPath']].map(recordKeys=>['missing download key '+recordKeys.join(),
      {...added,raw:{...added.raw,downloads:[{...added.raw.downloads[0],recordKeys}]}}]),
    ['foreign marker',{...added,raw:{...added.raw,downloads:[{...added.raw.downloads[0],installedForOtherGame:true}]}}],
    ['changed preference',added,{settings:[{path:'protected.ini',sha256:sha('changed')}]}],
    ['newly discovered preference',added,{preferenceDiscovery:{schema:'read-capture-preference-discovery/1',files:['new.ini']}}],
  ]) {
    const trial = {...options,workflowId:sha(label)};
    await assert.rejects(reviewApprovedDownloadBaseline({...trial,apply:true,takeSnapshot:capture(state,disk)}),
      /DOWNLOAD_BASELINE_COLLATERAL_CHANGED/);
    assert.equal(await reviewApprovedDownloadBaseline(trial),null);
  }
});

test('capture binds one immutable archive, stable native reads and the exact physical proof', async t => {
  const {args} = await fixture(t);
  const proof = await collectReleaseState(args);
  const record = JSON.parse(await fs.readFile(proof.file,'utf8'));
  assert.equal(proof.sha256,sha(JSON.stringify(record,null,2)+'\n'));
  assert.equal(record.candidate.sha256,args.candidate.sha256);
  assert.deepEqual(record.privateRootMatches,[]);
  assert.equal(Object.hasOwn(record.state,'privateRootMatches'),false);
  assert.equal(sha(await fs.readFile(record.disk.path)),record.disk.sha256);
  assert.equal(proof.manifestPairs,1);
  assert.deepEqual(proof.releaseBaseline,{candidateSHA256:args.candidate.sha256,
    manifestSHA256:record.disk.manifestSHA256,stateSHA256:sha(JSON.stringify(record.state))});
  const readFile = fs.readFile;
  const reopen = t.mock.method(fs,'readFile',async (file,...rest) => {
    assert.ok(![proof.file,record.disk.path].includes(file),'recovery must parse bytes from the verified descriptor');
    return readFile(file,...rest);
  });
  assert.deepEqual(await recoverReleaseCapture(args), {...proof,recovered:true});
  reopen.mock.restore();
  await assert.rejects(recoverReleaseCapture({...args,inputSHA256:'e'.repeat(64)}), /RECOVERY_DIFFERS/);
});

test('large release capture preserves every row and recovers the exact compact receipt',async t=>{
  const {args}=await fixture(t);
  const context=await args.call('health');
  const fields=Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcde'].map(key=>[key,1]));
  const files=Object.fromEntries(Array.from({length:12000},(_,i)=>['x'+i,{
    game:[i<10000?context.gameId:'other'],state:'finished',...fields,
  }]));
  const state=releaseState(context,'same',files);
  const limit=8*1024**2;
  assert(Buffer.byteLength(JSON.stringify({state},null,2))>limit);
  const call=createToolCaller(async(_method,{name,arguments:params})=>{
    const result=name==='read_collection_release_state'?{...state,privateRootMatches:[]}:await args.call(name,params);
    return {content:[{type:'text',text:JSON.stringify(result)}]};
  });
  const proof=await collectReleaseState({...args,call});
  const bytes=await fs.readFile(proof.file);
  assert(bytes.length<=limit);
  assert.equal(sha(bytes),proof.sha256);
  const record=JSON.parse(bytes);
  assert.equal(sha(JSON.stringify(record)+'\n'),proof.sha256);
  assert.equal(record.state.raw.downloads.length,12000);
  assert.equal(record.state.raw.gameDownloads,10000);
  assert.equal(sha(JSON.stringify(record.state)),sha(JSON.stringify(state)));
  assert.deepEqual(await recoverReleaseCapture(args),{...proof,recovered:true});
  await fs.appendFile(proof.file,' ');
  await assert.rejects(recoverReleaseCapture(args),/RELEASE_CAPTURE_FILE_CHANGED/);
});

test('the release receipt size limit still applies without indentation',async t=>{
  const {args,output}=await fixture(t);
  const call=async(name,params)=>{
    const result=await args.call(name,params);
    if(name==='read_collection_release_state')result.tags[0].referenceTag='\u00e9'.repeat(4*1024**2);
    return result;
  };
  await assert.rejects(collectReleaseState({...args,call}),/RELEASE_CAPTURE_RECEIPT_INVALID_RECORD/);
  await assert.rejects(fs.stat(path.join(output,'RELEASE-STATE-AND-DISK.json')),{code:'ENOENT'});
});

for(const [kind, alter] of [
  ['missing advertised origin proof',state=>{delete state.privateRootMatches;}],
  ['unrelated private root',state=>{state.privateRootMatches=['same'];}],
  ['missing automation',state=>{delete state.automation;}],
  ['missing automation option',state=>{delete state.automation.minimized;}],
  ['invalid automation option',state=>{state.automation.start=1;}],
  ['missing other games',state=>{delete state.otherGames;}],
  ['array of games',state=>{state.otherGames=[];}],
  ['invalid foreign digest',state=>{state.otherGames.other='invalid';}],
  ['current game under foreign games',state=>{state.otherGames[state.gameId]=sha('self');}],
  ['inactive flag',({raw})=>{raw.profiles[1].modState.other={enabled:0};}],
  ['invalid tag',state=>{state.tags[0].referenceTag=false;}],
  ['invalid tag list',state=>state.tags[0].referenceTags.push(1)],
  ['duplicate owners',({raw})=>raw.mods.push(raw.mods[0])],
  ['duplicate tags',state=>state.tags.push(state.tags[0])],
  ['missing tag binding',state=>{state.tags[0].id='other';}],
  ['duplicate profiles',({raw})=>raw.profiles.push(raw.profiles[0])],
  ['missing active profile',({raw})=>raw.profiles.shift()],
  ['foreign active profile',({raw})=>{raw.profiles[0].gameId='other';}],
  ['contradictory flag',({raw})=>{raw.mods[0].enabled=false;}],
  ['invalid flag',({raw})=>{raw.profiles[0].modState.same.enabled=1;}],
  ['native owner mismatch',({raw})=>{raw.mods[0].nativeIdMismatch=true;}],
  ['missing record hash',({raw})=>{delete raw.profiles[0].recordSHA256;}],
  ['duplicate downloads',({raw})=>raw.downloads.push(raw.downloads[0])],
  ['impossible game total',({raw})=>{raw.gameDownloads=2;}],
  ['duplicate download keys',({raw})=>raw.downloads[0].recordKeys.push('state')],
]) test('consistent but invalid release state is refused before disk capture: '+kind,async t=>{
  const {args,output}=await fixture(t);
  const call=async (tool,...rest)=>{
    const value=await args.call(tool,...rest);
    if(tool!=='read_collection_release_state') return value;
    const state=withDownloads(value,'approved');
    alter(state);
    return state;
  };
  await assert.rejects(collectReleaseState({...args,call}),/RELEASE_CAPTURE_(NATIVE_DUPLICATE|NATIVE_STATE_UNAVAILABLE|PRIVATE_ROOT_PROOF_INVALID)/);
  await assert.rejects(fs.stat(output),{code:'ENOENT'});
});

test('legacy adapter never receives options it cannot parse, and a switch during capture is refused',async t=>{
  const legacy=await fixture(t);
  const old=async(name,args)=>{
    const value=await legacy.args.call(name,args);
    if(name==='health')delete value.privateRootCheckVersion;
    if(name==='read_collection_release_state')assert.equal(Object.hasOwn(args,'includePrivateRoots'),false);
    return value;
  };
  const proof=await collectReleaseState({...legacy.args,call:old});
  const stored=JSON.parse(await fs.readFile(proof.file,'utf8'));
  assert.equal(Object.hasOwn(stored,'privateRootMatches'),false);
  assert.deepEqual(await recoverReleaseCapture(legacy.args),{...proof,recovered:true});
  const latest=await fixture(t);
  let observations=0;
  await assert.rejects(collectReleaseState({...latest.args,call:async(name,args)=>{
    const value=await latest.args.call(name,args);
    if(name==='health' && observations++)delete value.privateRootCheckVersion;
    return value;
  }}),/RELEASE_CAPTURE_NATIVE_STATE_CHANGED/);
  await assert.rejects(fs.stat(path.join(latest.output,'RELEASE-STATE-AND-DISK.json')),{code:'ENOENT'});
});

test('release recovery rejects duplicate owners even with a recomputed state digest',async t=>{
  const {args}=await fixture(t);
  const proof=await collectReleaseState(args);
  const snapshot=JSON.parse(await fs.readFile(proof.file,'utf8'));
  snapshot.state.raw.mods.push(snapshot.state.raw.mods[0]);
  snapshot.stateSHA256=sha(JSON.stringify(snapshot.state));
  await fs.writeFile(proof.file,JSON.stringify(snapshot,null,2)+'\n');
  await assert.rejects(recoverReleaseCapture(args),/RELEASE_CAPTURE_NATIVE_DUPLICATE/);
});

for (const drift of ['state','manifest']) {
  test('no combined release receipt is created when '+drift+' changes', async t => {
    const {args,output} = await fixture(t,drift);
    await assert.rejects(collectReleaseState(args), /RELEASE_CAPTURE_(NATIVE_STATE|FILE)_CHANGED/);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-STATE-AND-DISK.json')), {code:'ENOENT'});
    await assert.rejects(recoverReleaseCapture(args), {code:'ENOENT'});
  });
}
for (const subject of ['candidate','ledger','input']) {
  test('no first combined receipt when '+subject+' changes during the final health read', async t => {
    const {args,output} = await fixture(t);
    let reads = 0;
    const file = {candidate:args.candidate.path,ledger:path.join(output,'ROOT-DISK-BEFORE.json'),input:args.input}[subject];
    const call = async (name,params) => {
      const response = await args.call(name,params);
      if (name === 'health' && ++reads === 2) await fs.appendFile(file,' ');
      return response;
    };
    await assert.rejects(collectReleaseState({...args,call}),/RELEASE_CAPTURE_FILE_CHANGED/);
    assert.equal(reads,2);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-STATE-AND-DISK.json')),{code:'ENOENT'});
  });
}

for (const subject of ['already hashed candidate','returned metadata']) {
  test('no combined receipt when the '+subject+' changes during the last file read', async t => {
    const {args,output} = await fixture(t);
    let response, reads = 0;
    const call = async (name,params) => {
      const value = await args.call(name,params);
      if (name === 'read_collection_release_state') response = value;
      return value;
    };
    const open = fs.open;
    t.mock.method(fs,'open',async (file,...rest) => {
      if (path.basename(file) === 'vortex.deployment.json' && ++reads === 2) {
        if (subject === 'returned metadata') response.raw.mods[0].enabled = !response.raw.mods[0].enabled;
        else await fs.appendFile(args.candidate.path,' ');
      }
      return open(file,...rest);
    });
    await assert.rejects(collectReleaseState({...args,call}),
      subject === 'returned metadata' ? /RELEASE_CAPTURE_NATIVE_STATE_CHANGED/ : /RELEASE_CAPTURE_FILE_CHANGED/);
    assert.equal(reads,2);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-STATE-AND-DISK.json')),{code:'ENOENT'});
  });
}

for (const subject of ['before','ledger','expected']) {
  test('no Stage intent if '+subject+' changes during the last host check', async t => {
    const {args,output} = await fixture(t);
    const proof = await collectReleaseState(args);
    const before = {path:proof.file,sha256:proof.sha256};
    const root = {modId:'private',trackedReviewSHA256:'a'.repeat(64)};
    const requests = {stage:'stage-123',start:'start-123',finish:'finish-123',deploy:'deploy-123',conflicts:'conflict-123'};
    const data = JSON.stringify({schema:'collection-expected-deployment/1',candidateSHA256:args.candidate.sha256,
      files:[{path:'managed',owner:'owner',bytes:1,sha256:sha('x')}]});
    const expected = {path:path.join(output,'expected.json'),sha256:sha(data)};
    await fs.writeFile(expected.path,data);
    const file = {before:before.path,ledger:path.join(output,'ROOT-DISK-BEFORE.json'),expected:expected.path}[subject];
    let writes = 0;
    const call = async name => {
      if (name === 'health') {
        await fs.appendFile(file,' ');
        return args.call(name);
      }
      if (name === 'reconcile_operation') return {protocol:'vortex-agent/1',attempt:null,completion:null,
        failure:null,interlock:null,receiptIssues:[],incompleteCompletionObserved:false,
        adapterTerminalReceiptObserved:false,terminalOperationVerified:false};
      writes++;
      assert.fail('unexpected dispatch '+name);
    };
    await assert.rejects(runReleaseInstallation({before,requests,root,deployment:{expected},call}),
      /RELEASE_CAPTURE_FILE_CHANGED/);
    assert.equal(writes,0);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-INTENT-'+requests.stage+'.json')),{code:'ENOENT'});
  });
}

test('finalization requires the exact sequence and rejects mismatched conflict receipts', async t => {
  const {args,output} = await fixture(t);
  const proof = await collectReleaseState(args);
  const snapshot = JSON.parse(await fs.readFile(proof.file,'utf8'));
  const save = async (name, value) => {
    const file = path.join(output,name);
    const bytes = JSON.stringify(value);
    await fs.writeFile(file,bytes);
    return {path:file,sha256:sha(bytes)};
  };
  const time = i => new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString();
  const before = await save('before.json',{...snapshot,atUTC:time(0)});
  const root = {modId:'private',downloadId:'download1',trackedReviewSHA256:'a'.repeat(64)};
  const after = await save('after.json',installedSnapshot(snapshot,root,time(12)));
  const requests = {stage:'stage-123',start:'start-123',finish:'finish-123',deploy:'deploy-123',conflicts:'conflict-123'};
  const operations = {
    stage:['stage_reviewed_collection',{...root,...staged},{modId:root.modId,trackedReviewSHA256:root.trackedReviewSHA256,
      releaseBaseline:proof.releaseBaseline}],
    start:['start_reviewed_private_collection',{...root,...started},root],
    finish:['finish_reviewed_private_collection',{...root,transition:'finished',nativeTransitionVerified:true,sessionId:'session'},
      {...root,startRequestId:requests.start,sessionId:'session'}],
    deploy:['deploy_mods',{deploymentPromiseResolved:true},{}],
    conflicts:['refresh_private_collection_conflicts',{...root,recalculationVerified:true,count:0,hasUnsolvedConflicts:false,
      manifestSHA256:proof.releaseBaseline.manifestSHA256},{}],
  };
  let wrongManifest = true, malformedCompletion = {}, conflictCount = 0;
  let retained = Object.keys(requests), interlock = null;
  const call = async (name, {requestId}) => {
    assert.equal(name,'reconcile_operation');
    const key = Object.keys(requests).find(key=> requests[key]===requestId);
    const i = Object.keys(requests).indexOf(key);
    if (!retained.includes(key)) return {protocol:'vortex-agent/1',attempt:null,completion:null,failure:null,
      interlock,receiptIssues:[],incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,
      terminalOperationVerified:false};
    const [operation,status,params] = operations[key];
    const manifestSHA256 = wrongManifest ? 'b'.repeat(64) : proof.releaseBaseline.manifestSHA256;
    const observed = completedReceipt(operation,{...snapshot.context,requestId,...params,
      ...(key === 'conflicts' ? {...root,manifestSHA256} : {})},time(2*i+1),
    {...status,...(key === 'conflicts' ? {manifestSHA256,count:conflictCount,hasUnsolvedConflicts:conflictCount > 0} : {}),
      ...(key === 'deploy' ? malformedCompletion : {})},time(2*i+2));
    return {protocol:'vortex-agent/1',terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
      incompleteCompletionObserved:false,failure:null,interlock:null,receiptIssues:[],
      ...observed};
  };
  await assert.rejects(finalizeReleaseCapture({before,after,requests,call}),/CHAIN_DIFFERS/);
  await assert.rejects(fs.stat(path.join(output,'RELEASE-NATIVE-CHAIN.json')), {code:'ENOENT'});
  wrongManifest=false;
  retained = ['stage'];
  assert.deepEqual(await inspectReleaseCapture({before,requests,call}), {status:'awaiting_receipt',completed:['stage'],
    next:{step:'start',requestId:requests.start},root,sessionId:null,nativeEffects:false,replayAllowed:false});
  await assert.rejects(runReleaseInstallation({before,requests,root:{...root,modId:'wrong-root'},call}),
    /RELEASE_INSTALL_ROOT_CHANGED/);
  await assert.rejects(fs.stat(path.join(output,'RELEASE-INSTALL-PLAN.json')),{code:'ENOENT'});
  await assert.rejects(finalizeReleaseCapture({before,after,requests,call}),/OPERATION_UNVERIFIED/);
  interlock = {requestId:requests.start};
  await assert.rejects(inspectReleaseCapture({before,requests,call}),/OPERATION_UNVERIFIED/);
  interlock = null;
  retained = ['stage','finish'];
  await assert.rejects(inspectReleaseCapture({before,requests,call}),/OPERATION_UNVERIFIED_FINISH_GAP/);
  retained = Object.keys(requests);
  for (const mismatch of [{profileId:'other'}, {diskDeploymentVerified:true}, {operationCompleted:false}]) {
    malformedCompletion = mismatch;
    await assert.rejects(inspectReleaseCapture({before,requests,call}),/OPERATION_UNVERIFIED_DEPLOY_RECEIPT/);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-NATIVE-CHAIN.json')), {code:'ENOENT'});
  }
  malformedCompletion = {};
  conflictCount = 2;
  const unsettled = {requestId:requests.conflicts,count:2,manifestSHA256:proof.releaseBaseline.manifestSHA256};
  const inspected = await inspectReleaseCapture({before,requests,call});
  assert.equal(inspected.status,'unresolved_conflicts');
  assert.deepEqual(inspected.conflicts,unsettled);
  assert.equal(inspected.replayAllowed,false);
  await assert.rejects(finalizeReleaseCapture({before,after,requests,call}),/RELEASE_CAPTURE_UNRESOLVED_CONFLICTS/);
  await assert.rejects(fs.stat(path.join(output,'RELEASE-NATIVE-CHAIN.json')), {code:'ENOENT'});
  conflictCount = 0;
  assert.equal((await inspectReleaseCapture({before,requests,call})).status,'receipts_complete');
  const {gameId,profileId}=snapshot.context;
  for (const [kind,alter] of [
    ['missing-owner',p=>{delete p.mods[gameId][root.modId];}],
    ['disabled',p=>{p.profiles[profileId].modState[root.modId].enabled=false;}],
    ['missing-path',p=>{delete p.mods[gameId][root.modId].installationPath;}],
    ['null-path',p=>{p.mods[gameId][root.modId].installationPath=null;}],
    ['path',p=>{p.mods[gameId][root.modId].installationPath='other';}],
    ['no-local-path',p=>{delete p.downloads.files[root.downloadId].localPath;}],
    ['other-local-path',p=>{p.downloads.files[root.downloadId].localPath='other.zip';}],
    ['foreign-unmarked',p=>{
      const download=p.downloads.files[root.downloadId];
      delete download.installed;
      download.game=['other'];
      p.downloads.files.other={state:'finished',game:[gameId]};
    }],
    ['non-collection',p=>{p.mods[gameId][root.modId].type='';}],
    ['archive',p=>{p.mods[gameId][root.modId].archiveId='other';}],
    ['missing-download',p=>{delete p.downloads.files[root.downloadId];}],
    ['unfinished',p=>{p.downloads.files[root.downloadId].state='started';}],
  ]) {
    const wrong=await save(kind+'.json',installedSnapshot(snapshot,root,time(12),alter));
    await assert.rejects(finalizeReleaseCapture({before,after:wrong,requests,call}),/RELEASE_CAPTURE_ROOT_DIFFERS/);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-NATIVE-CHAIN.json')), {code:'ENOENT'});
  }
  const incomplete=installedSnapshot(snapshot,root,time(12));
  delete incomplete.privateRootMatches;
  const legacy=await save('missing-origin.json',incomplete);
  await assert.rejects(finalizeReleaseCapture({before,after:legacy,requests,call}),/RELEASE_CAPTURE_ROOT_DIFFERS/);
  // Changing even whitespace leaves the same parsed data but invalidates the pin.
  const otherDisk = await save('after-ledger.json',JSON.parse(await fs.readFile(snapshot.disk.path)));
  const distinct = await save('after-distinct.json',{...installedSnapshot(snapshot,root,time(12)),
    disk:{...snapshot.disk,...otherDisk}});
  const staleInspection = async (name,args) => {
    const result = await call(name,args);
    if (args.requestId === requests.conflicts) await fs.appendFile(before.path,' ');
    return result;
  };
  const beforeBytes = await fs.readFile(before.path);
  await assert.rejects(inspectReleaseCapture({before,requests,call:staleInspection}),/RELEASE_CAPTURE_FILE_CHANGED/);
  await fs.writeFile(before.path,beforeBytes);
  for (const target of [before,distinct,snapshot.disk,otherDisk]) {
    const original = await fs.readFile(target.path);
    let calls = 0;
    const drift = async (name,args) => {
      const result = await call(name,args);
      if (++calls === 5) await fs.appendFile(target.path,' ');
      return result;
    };
    await assert.rejects(finalizeReleaseCapture({before,after:distinct,requests,call:drift}),
      /RELEASE_CAPTURE_FILE_CHANGED/,path.basename(target.path));
    assert.equal(calls,5);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-NATIVE-CHAIN.json')),{code:'ENOENT'});
    await fs.writeFile(target.path,original);
  }
  const result = await finalizeReleaseCapture({before,after,requests,call});
  const chain = JSON.parse(await fs.readFile(result.file,'utf8'));
  assert.equal(chain.operations.conflicts.requestId,requests.conflicts);
  assert.equal(chain.before.sha256,before.sha256);
  assert.equal(chain.after.sha256,after.sha256);
  const saved = await fs.readFile(result.file);
  // Simulate independent transport latency. Do not rely on clock timings for safety assertions.
  const timed = process.env.VORTEX_RELEASE_TIMING === '1';
  async function measure(failId) {
    const ids = [];
    let pending = 0, peak = 0;
    async function read(name, params) {
      const {requestId} = params;
      if (requestId === requests.conflicts) assert.equal(pending,0);
      ids.push(requestId);
      peak = Math.max(peak, ++pending);
      try {
        if (failId === requestId) throw Error('RECEIPT_TRANSPORT_LOST');
        if (timed) await new Promise(resolve => setTimeout(resolve,12));
        else await new Promise(resolve => setImmediate(resolve));
        return await call(name,params);
      } finally { pending--; }
    }
    const start = performance.now();
    const promise = finalizeReleaseCapture({before,after,requests,call:read});
    if (failId) await assert.rejects(promise,/RECEIPT_TRANSPORT_LOST/);
    else await promise;
    assert.equal(pending,0);
    return {elapsed:performance.now()-start,peak,ids};
  }
  if (timed) {
    const times=[];
    for (let i=0;i<12;i++) {
      const row = await measure();
      if (i>=2) times.push(row.elapsed);
    }
    times.sort((a,b)=>a-b);
    t.diagnostic(JSON.stringify({medianMs:(times[4]+times[5])/2,times}));
  }
  // A renderer may not expose standard allSettled results.
  t.mock.method(Promise,'allSettled',()=>{ throw Error('NONSTANDARD_HOST_PROMISE'); });
  const done = await measure();
  assert.equal(done.peak,2);
  assert.deepEqual(done.ids,Object.values(requests));
  for (const id of [requests.stage,requests.start,requests.finish,requests.deploy]) {
    const stopped=await measure(id);
    assert.deepEqual(stopped.ids,Object.values(requests).slice(0,[requests.stage,requests.start].includes(id)?2:4));
  }
  assert.deepEqual(await finalizeReleaseCapture({before,after,requests,call}), result);
  const differentAfter = await save('other-after.json',installedSnapshot(snapshot,root,time(13)));
  await assert.rejects(finalizeReleaseCapture({before,after:differentAfter,requests,call}), /RECEIPT_CHANGED/);
  assert.deepEqual(await fs.readFile(result.file), saved);
  const badDisk = await save('bad-disk.json',{schema:'root-current-physical-ledger/1',health:snapshot.context,
    manifestSHA256:'b'.repeat(64),records:[{file:'managed'}],noManagedWrites:true});
  const mismatchedAfter = await save('wrong-disk-after.json',{...snapshot,atUTC:time(12),
    disk:{...snapshot.disk,...badDisk}});
  await assert.rejects(finalizeReleaseCapture({before,after:mismatchedAfter,requests,call}), /DISK_CONTEXT_DIFFERS/);
});

for (const mode of ['stage boundary','changed stage receipt','foreign start parameters','manual checkpoints','automatic checkpoints','empty managed file','pending deployment dialog',
  'unavailable deployment dialog queue','missing receipt','reviewed archive reuse','prior archive refusal',
  'same renderer start','staged start no-effect fallback','finish blockers','missing finish session',
  'unusable required owner','unresolved conflicts']) test(`release recovery with ${mode}`, async t => {
  const lostBeforeReceipt = mode === 'missing receipt';
  const payload = mode === 'empty managed file' ? '' : 'x';
  const {args,output,game} = await fixture(t,undefined,payload);
  const proof = await collectReleaseState(args);
  const before = {path:proof.file,sha256:proof.sha256};
  const {context,atUTC} = JSON.parse(await fs.readFile(before.path,'utf8'));
  const root = {modId:'private',trackedReviewSHA256:'a'.repeat(64)};
  const owner = {...root,downloadId:'download1'};
  const requests = {stage:'stage-123',start:'start-123',finish:'finish-123',deploy:'deploy-123',conflicts:'conflict-123'};
  const entries = {
    stage:['stage_reviewed_collection',{...owner,...staged}],
    start:['start_reviewed_private_collection',{...owner,...started}],
    finish:['finish_reviewed_private_collection',{...owner,sessionId:'session',transition:'finished',nativeTransitionVerified:true}],
    deploy:['deploy_mods',{deploymentPromiseResolved:true}],
    conflicts:['refresh_private_collection_conflicts',{...owner,recalculationVerified:true,
      count:mode === 'unresolved conflicts' ? 2 : 0,hasUnsolvedConflicts:mode === 'unresolved conflicts',
      manifestSHA256:proof.releaseBaseline.manifestSHA256}],
  };
  const recorded = new Map(), writes = [], reads = [];
  const reuseReviewSHA256 = 'b'.repeat(64);
  const finishRecovery = {requestId:'finish-recovery-123',reuseReviewSHA256};
  const startFallback = {requestId:'start-fallback-123'};
  const privateReview = {startRequestId:requests.start,archiveMismatchCount:1,
    doneControlReady:true,postprocessRequired:false,postprocessVerified:false,
    archiveMismatches:[{tag:'tag',installedModId:'owner',actualArchiveId:'previous',expectedArchiveId:'selected'}]};
  let membersReady = false;
  let stalePatch = false, patchReads = 0;
  let startReadiness = ['same renderer start','staged start no-effect fallback'].includes(mode) ? 'pending' : 'restart_required';
  let deployDialog = mode === 'pending deployment dialog' ? {available:true,count:1} : null;
  let activityOverride, diagnosisOverride;
  const memberIssues = [{type:'requires',issue:'failed',memberKey:'requires_exact'}];
  const memberSession = () => ({available:true,present:true,stalled:false,counters:{
    totalRequired:1,installedCount:membersReady ? 1 : 0,failedCount:0,ignoredCount:0,totalOptional:0}});
  const call = async (name, parameters) => {
    if (name === 'health') return args.call(name);
    if (name === 'read_private_collection_start') return {...parameters,status:startReadiness,nativeEffects:false};
    if (name === 'read_private_collection_patch_readiness') {
      patchReads++;
      return {...parameters,status:stalePatch ? 'held' : 'ready',nativeEffects:false,
        blockingTargets:stalePatch ? 1 : 0,rows:stalePatch ? [{status:'stale'}] : []};
    }
    if (name === 'diagnose_collection_install' && diagnosisOverride !== undefined) {
      assert.deepEqual(parameters,{gameId:context.gameId,profileId:context.profileId,collectionModId:root.modId,limit:20});
      if (diagnosisOverride === null) throw Error('diagnosis unavailable');
      return diagnosisOverride;
    }
    if (name === 'diagnose_collection_install') return {status:'observed',sessionId:'session',
      gameId:context.gameId,profileId:context.profileId,collectionModId:root.modId,nativeEffects:false,
      dialogQueue:{count:0},collectionSession:memberSession(),
      issueCount:0,requiredIssueCount:0,issuesTruncated:false,issues:[],
      privateReview: ['same renderer start','reviewed archive reuse','prior archive refusal','staged start no-effect fallback'].includes(mode)
        ? privateReview : {...privateReview,archiveMismatchCount:0}};
    if (name === 'wait_for_collection_activity') return {collectionSession:memberSession(),
    nativeDialog:writes.includes('finish') && deployDialog ? deployDialog : {available:true,count:0},
    renderer:{prompts:{done:membersReady}},...activityOverride};
    const empty = {protocol:'vortex-agent/1',attempt:null,completion:null,failure:null,interlock:null,receiptIssues:[],
      incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,terminalOperationVerified:false};
    const id = parameters.requestId;
    if (name === 'reconcile_operation') {
      reads.push(id);
      return recorded.get(id) ?? empty;
    }
    const step = Object.keys(entries).find(key => entries[key][0] === name);
    assert.ok(step);
    const expectedId = step === 'finish' && ['prior archive refusal','staged start no-effect fallback'].includes(mode) ? finishRecovery.requestId
      : step === 'start' && mode === 'staged start no-effect fallback' && writes.includes('start') ? startFallback.requestId
      : requests[step];
    assert.equal(id,expectedId);
    const intent = JSON.parse(await fs.readFile(path.join(output,`RELEASE-INTENT-${id}.json`),'utf8'));
    assert.equal(intent.step,step);
    writes.push(step);
    if (step === 'stage') assert.deepEqual(parameters.releaseBaseline,proof.releaseBaseline);
    if (step === 'start' && mode === 'same renderer start') {
      assert.equal(parameters.stageRequestId,requests.stage);
      assert.equal(intent.stageRequestId,requests.stage);
    }
    if (step === 'finish') {
      assert.equal(parameters.startRequestId,mode === 'staged start no-effect fallback' ? startFallback.requestId : requests.start);
      if (['reviewed archive reuse','prior archive refusal','staged start no-effect fallback'].includes(mode)) {
        assert.equal(intent.reuseReviewSHA256,reuseReviewSHA256);
        assert.equal(parameters.reuseReviewSHA256,reuseReviewSHA256);
      }
    }
    if (step === 'stage' && lostBeforeReceipt) throw Error('connection lost');
    const at = new Date(Date.parse(atUTC) + writes.length * 100).toISOString();
    if (step === 'start' && mode === 'changed stage receipt') {
      // Same request and root, still schema-valid, but no longer the observed receipt.
      const prior=recorded.get(requests.stage);
      prior.completion.at=new Date(Date.parse(prior.completion.at)+1).toISOString();
    }
    if (step === 'start' && mode === 'foreign start parameters') {
      parameters={...parameters,stageRequestId:requests.stage};
    }
    if (step === 'start' && mode === 'staged start no-effect fallback' && id === requests.start) {
      assert.equal(parameters.stageRequestId,requests.stage);
      const {attempt} = completedReceipt(name,parameters,at,{});
      const {parameters: ignored, ...header} = attempt;
      recorded.set(id,{...empty,attempt,adapterTerminalReceiptObserved:true,
        failure:{...header,operationCompleted:false,effectsMayHaveOccurred:false,inspectBeforeRetry:false,
          errorCode:'COLLECTION_WIZARD_PRIVATE_STAGED_CONTROL_CHANGED'}});
      throw Error('native query changed');
    }
    recorded.set(id,{...empty,adapterTerminalReceiptObserved:true,terminalOperationVerified:true,
      ...completedReceipt(name,parameters,at,{...entries[step][1],
        ...(step === 'start' && parameters.stageRequestId ? {stageRequestId:parameters.stageRequestId} : {}),
        ...(step === 'finish' && parameters.reuseReviewSHA256 ? {reuseReviewSHA256:parameters.reuseReviewSHA256} : {})})});
    if (mode === 'manual checkpoints') {
      const row=recorded.get(id);
      row.attempt.parameters=Object.fromEntries(Object.entries(row.attempt.parameters).reverse());
    }
    if (step === 'stage') throw Error('connection lost');
  };
  const options = {before,requests,root,call};
  if (mode === 'automatic checkpoints') {
    await assert.rejects(runReleaseInstallation({...options,call:async(name,parameters)=>{
      const result=await call(name,parameters);
      if(name==='health')delete result.privateRootCheckVersion;
      return result;
    }}),/RELEASE_CAPTURE_PRIVATE_ROOT_VERSION/);
    assert.deepEqual(writes,[]);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-INTENT-'+requests.stage+'.json')),{code:'ENOENT'});
  }
  if (mode === 'stage boundary') {
    startReadiness = 'ready';
    await assert.rejects(runReleaseInstallation({...options,stopAfterStage:'false'}),/STAGE_BOUNDARY_INVALID/);
    assert.deepEqual(writes,[]);
    const stage = () => runReleaseInstallation({...options,stopAfterStage:true,restartConfirmed:true});
    const result = await stage();
    assert.deepEqual(result,{status:'staged',completed:['stage'],next:{step:'start',requestId:requests.start},replayAllowed:false});
    assert.deepEqual(await stage(),result);
    assert.deepEqual(writes,['stage']);
    await assert.rejects(fs.stat(path.join(output,'RELEASE-INTENT-'+requests.start+'.json')),{code:'ENOENT'});
    return;
  }
  const first = await runReleaseInstallation(options);
  const rounds = count => Array.from({length:count},()=>Object.values(requests)).flat();
  if (mode === 'manual checkpoints') assert.deepEqual(reads,rounds(2));
  if (mode === 'changed stage receipt' || mode === 'foreign start parameters') {
    assert.equal(first.status,'restart_required');
    const result=await runReleaseInstallation({...options,restartConfirmed:true});
    assert.equal(result.status,'reconciliation_required');
    assert.equal(result.replayAllowed,false);
    await assert.rejects(runReleaseInstallation(options),/RELEASE_CAPTURE_INTENT_DIFFERS/);
    await assert.rejects(inspectReleaseCapture(options),/RELEASE_CAPTURE_INTENT_DIFFERS/);
    const intent=path.join(output,'RELEASE-INTENT-'+requests.start+'.json');
    await fs.rename(intent,intent+'.retained');
    await assert.rejects(runReleaseInstallation(options),/RELEASE_CAPTURE_INTENT_DIFFERS/);
    await assert.rejects(inspectReleaseCapture(options),/RELEASE_CAPTURE_INTENT_DIFFERS/);
    assert.deepEqual(writes,['stage','start']);
    return;
  }
  if (mode === 'missing finish session' || mode === 'unusable required owner') {
    const resume = () => runReleaseInstallation({...options,restartConfirmed:true});
    assert.equal((await resume()).status,'waiting_for_members');
    const {gameId,profileId} = context;
    const scope = {gameId,profileId}, selectors = {activeGameId:()=>gameId,activeProfileId:()=>profileId};
    const modState = {}, mods = {};
    const state = {persistent:{profiles:{[profileId]:{gameId,modState}},mods:{[gameId]:mods}},
      session:{notifications:{dialogs:[]},collections:{}}};
    const api = {getState:()=>state};
    if (mode === 'missing finish session') {
      activityOverride = waitForCollectionActivity(api,selectors,scope,undefined,null);
      assert.equal(activityOverride.collectionSession.available,true);
      assert.equal(activityOverride.collectionSession.present,false);
      assert.equal((await resume()).status,'finish_observation_unavailable');
    } else {
      membersReady = true;
      const session = state.session.collections.activeSession = {...scope,sessionId:'session',collectionId:root.modId,
        ...memberSession().counters,mods:{requires_test:{type:'requires',status:'installed',modId:'owner'}}};
      const binding = {requestId:requests.start,committed:true,matchesActiveSession:s=>s===session,
        prepared:{review:{}},plan:{bindings:[{tag:'test',downloadId:'original'}]},doneControlReady:()=>true};
      const diagnose = () => diagnoseCollectionInstall(api,selectors,{...scope,collectionModId:root.modId},null,binding);
      for (const issue of ['required_owner_unverified','required_flag_unknown','required_disabled']) {
        if (issue === 'required_flag_unknown') mods.owner = {state:'installed',archiveId:'original'};
        if (issue === 'required_disabled') modState.owner = {enabled:false};
        diagnosisOverride = diagnose();
        const stopped = await resume();
        assert.equal(stopped.status,'collection_members_need_review');
        assert.equal(stopped.diagnosis.issues[0].issue,issue);
      }
      const {requiredIssueCount,...withoutCount} = diagnosisOverride;
      assert.equal(requiredIssueCount,1);
      diagnosisOverride = withoutCount;
      assert.equal((await resume()).status,'collection_members_need_review');
      diagnosisOverride = {...withoutCount,requiredIssueCount,issues:[],issuesTruncated:true};
      assert.equal((await resume()).status,'collection_members_need_review');
      for (const issues of [undefined,[],[{}]]) {
        diagnosisOverride = {...withoutCount,issues,issuesTruncated:true};
        assert.equal((await resume()).status,'finish_observation_unavailable');
      }
      modState.owner = {enabled:true};
      const {collectionSession:one}=diagnose();
      session.totalRequired=session.installedCount=2;
      session.mods.requires_extra={...session.mods.requires_test,modId:'extra'};
      mods.extra={state:'installed',archiveId:'extra'};
      modState.extra={enabled:true};
      const changedCount=diagnose();
      assert.equal(changedCount.requiredIssueCount,0);
      assert.equal(changedCount.collectionSession.counters.totalRequired,2);
      diagnosisOverride=changedCount;
      assert.equal((await resume()).status,'finish_observation_unavailable');
      activityOverride={collectionSession:changedCount.collectionSession};
      diagnosisOverride={...changedCount,collectionSession:one};
      assert.equal((await resume()).status,'finish_observation_unavailable');
      activityOverride=undefined;
      session.totalRequired=session.installedCount=1;
      delete session.mods.requires_extra;
      for (const incomplete of [
        {issues:undefined}, {issues:[{}]}, {requiredIssueCount:undefined},
        {issueCount:1}, {issueCount:undefined}, {issuesTruncated:true},
        {next:{reason:'required_members_need_review'}},
      ]) {
        diagnosisOverride = {...diagnose(),...incomplete};
        assert.equal((await resume()).status,'finish_observation_unavailable');
      }
      diagnosisOverride = {...diagnose(),requiredIssueCount:-1};
      assert.equal((await resume()).status,'finish_observation_unavailable');
      diagnosisOverride = diagnose();
    }
    assert.deepEqual(writes,['stage','start']);
    for (const file of ['INTENT','PIN'])
      await assert.rejects(fs.stat(path.join(output,`RELEASE-${file}-${requests.finish}.json`)),{code:'ENOENT'});
    if (mode === 'unusable required owner') {
      assert.equal((await resume()).status,'deployment_receipt_ready');
      assert.deepEqual(writes,['stage','start','finish','deploy']);
    }
    return;
  }
  if (mode === 'finish blockers') {
    assert.equal(first.status,'restart_required');
    const resume = () => runReleaseInstallation({...options,restartConfirmed:true});
    const counters = {totalRequired:1,installedCount:0,failedCount:1,ignoredCount:0,totalOptional:0};
    const active = {available:true,present:true,stalled:false,counters};
    const healthyReview = {...privateReview,archiveMismatchCount:0};
    const exact = {gameId:context.gameId,profileId:context.profileId,collectionModId:root.modId,
      sessionId:'session',status:'observed',nativeEffects:false,collectionSession:active,issues:memberIssues,
      dialogQueue:{count:0},privateReview:healthyReview};
    assert.equal((await resume()).status,'waiting_for_members');
    activityOverride = {collectionSession:active};
    diagnosisOverride = {...exact,sessionId:'another-session'};
    let stopped = await resume();
    assert.equal(stopped.status,'finish_observation_unavailable');
    assert.equal(stopped.diagnosis,undefined);
    diagnosisOverride = null;
    assert.equal((await resume()).status,'finish_observation_unavailable');
    diagnosisOverride = {...exact,privateReview:undefined};
    assert.equal((await resume()).status,'finish_observation_unavailable');
    diagnosisOverride = exact;
    stopped = await resume();
    assert.equal(stopped.status,'collection_members_need_review');
    assert.deepEqual(stopped.diagnosis.issues,memberIssues);
    const stalled = {...active,stalled:true,counters:{...counters,failedCount:0}};
    activityOverride = {collectionSession:stalled};
    diagnosisOverride = {...exact,collectionSession:stalled,issues:[]};
    assert.equal((await resume()).status,'collection_session_stalled');
    const ignored = {...active,counters:{...counters,failedCount:0,ignoredCount:1}};
    activityOverride = {collectionSession:ignored};
    diagnosisOverride = {...exact,collectionSession:ignored};
    assert.equal((await resume()).status,'collection_members_need_review');
    assert.deepEqual(writes,['stage','start']);
    await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.finish}.json`)),{code:'ENOENT'});
    activityOverride = undefined;
    membersReady = true;
    const clean = {...exact,collectionSession:memberSession(),issueCount:0,requiredIssueCount:0,issuesTruncated:false,issues:[]};
    diagnosisOverride = {...clean,dialogQueue:{count:1}};
    assert.equal((await resume()).status,'dialog_pending');
    diagnosisOverride = {...clean,dialogQueue:{count:null}};
    assert.equal((await resume()).status,'finish_observation_unavailable');
    diagnosisOverride = {...clean,collectionSession:stalled};
    assert.equal((await resume()).status,'collection_session_stalled');
    diagnosisOverride = {...clean,collectionSession:active};
    assert.equal((await resume()).status,'collection_members_need_review');
    diagnosisOverride = {...clean,requiredIssueCount:1,issues:[{type:'requires',issue:'installing'}],
      collectionSession:{...clean.collectionSession,
      counters:{...clean.collectionSession.counters,installedCount:0}}};
    assert.equal((await resume()).status,'waiting_for_members');
    diagnosisOverride = {...clean,privateReview:{...healthyReview,postprocessRequired:true}};
    assert.equal((await resume()).status,'waiting_for_postprocess');
    assert.deepEqual(writes,['stage','start']);
    await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.finish}.json`)),{code:'ENOENT'});
    diagnosisOverride.privateReview.postprocessVerified = true;
    assert.equal((await resume()).status,'deployment_receipt_ready');
    assert.deepEqual(writes,['stage','start','finish','deploy']);
    return;
  }
  if (mode === 'staged start no-effect fallback') {
    assert.equal(first.status,'waiting_for_start_query');
    startReadiness = 'dialog_pending';
    assert.equal((await runReleaseInstallation(options)).status,'dialog_pending');
    for (startReadiness of ['source_unavailable','unavailable','REMOTE_TOOL_FAILED']) {
      const probe = async (name, args) => {
        if (name === 'read_private_collection_start' && startReadiness === 'REMOTE_TOOL_FAILED')
          throw Error('REMOTE_TOOL_FAILED');
        return call(name,args);
      };
      assert.equal((await runReleaseInstallation({...options,call:probe})).status,'start_source_unavailable');
      assert.deepEqual(writes,['stage']);
      assert.equal(patchReads,0);
    }
    startReadiness = 'ready';
    const refused = await runReleaseInstallation(options);
    assert.equal(refused.status,'start_query_refused');
    assert.equal(refused.startRefusal.originalRequestId,requests.start);
    assert.deepEqual(await runReleaseInstallation(options),refused);
    assert.deepEqual((await inspectReleaseCapture(options)).startRefusal,refused.startRefusal);
    const stageReply=recorded.get(requests.stage);
    const changed=structuredClone(stageReply);
    changed.completion.payloadFilesVerified++;
    recorded.set(requests.stage,changed);
    await assert.rejects(runReleaseInstallation({...options,startFallback,restartConfirmed:true}),/INTENT_DIFFERS/);
    await assert.rejects(inspectReleaseCapture(options),/INTENT_DIFFERS/);
    const originalIntent=path.join(output,'RELEASE-INTENT-'+requests.start+'.json');
    await fs.rename(originalIntent,originalIntent+'.retained');
    await assert.rejects(runReleaseInstallation({...options,startFallback,restartConfirmed:true}),/INTENT_DIFFERS/);
    await fs.rename(originalIntent+'.retained',originalIntent);
    assert.deepEqual(writes,['stage','start']);
    recorded.set(requests.stage,stageReply);
    const planFile=path.join(output,'RELEASE-INSTALL-PLAN.json');
    const original=await fs.readFile(planFile);
    const stageIntent=path.join(output,'RELEASE-INTENT-'+requests.stage+'.json');
    for (const file of [planFile,stageIntent,originalIntent]) await fs.rename(file,file+'.held');
    const resumeManual=()=>runReleaseInstallation({...options,startFallback,restartConfirmed:true});
    await assert.rejects(resumeManual,/INTENT_DIFFERS/);
    await fs.writeFile(originalIntent,JSON.stringify({schema:'collection-release-install-intent/1',
      before,root,step:'start',requestId:requests.start,stageRequestId:requests.stage}));
    await assert.rejects(resumeManual,/INTENT_DIFFERS/);
    await assert.rejects(fs.stat(planFile),{code:'ENOENT'});
    assert.deepEqual(writes,['stage','start']);
    await fs.rename(originalIntent,originalIntent+'.legacy');
    for (const file of [planFile,stageIntent,originalIntent]) await fs.rename(file+'.held',file);
    const different=JSON.parse(original);
    different.root.modId='other-root';
    await fs.writeFile(planFile,JSON.stringify(different));
    await assert.rejects(inspectReleaseCapture(options),/RECEIPT_CHANGED/);
    await fs.writeFile(planFile,original);
    const beforeFallback = await runReleaseInstallation({...options,startFallback});
    assert.equal(beforeFallback.status,'restart_required');
    assert.equal(beforeFallback.next.requestId,startFallback.requestId);
    const previous = recorded.get(requests.start);
    recorded.set(requests.start,{...previous,interlock:{requestId:requests.start}});
    await assert.rejects(runReleaseInstallation({...options,startFallback,restartConfirmed:true}),/START_FALLBACK_REFUSAL_UNVERIFIED/);
    recorded.set(requests.start,previous);
    assert.equal((await runReleaseInstallation({...options,startFallback,restartConfirmed:true})).status,'waiting_for_members');
    membersReady = true;
    privateReview.startRequestId = startFallback.requestId;
    privateReview.postprocessVerified = true;
    const at = new Date(Date.parse(atUTC) + 350).toISOString();
    const finishParams = {...context,...owner,requestId:requests.finish,startRequestId:startFallback.requestId,sessionId:'session'};
    const {attempt} = completedReceipt(entries.finish[0],finishParams,at,{});
    const {parameters: ignored, ...header} = attempt;
    const nativeFinishRefusal = {protocol:'vortex-agent/1',attempt,completion:null,interlock:null,receiptIssues:[],
      incompleteCompletionObserved:false,adapterTerminalReceiptObserved:true,terminalOperationVerified:false,
      failure:{...header,operationCompleted:false,effectsMayHaveOccurred:false,inspectBeforeRetry:false,
        errorCode:'COLLECTION_WIZARD_PRIVATE_FINISH_SESSION_UNVERIFIED_ARCHIVE'}};
    recorded.set(requests.finish,{...nativeFinishRefusal,attempt:{...attempt,parameters:{...finishParams,startRequestId:requests.start}}});
    await assert.rejects(runReleaseInstallation({...options,startFallback,finishRecovery}),/RECOVERY_REFUSAL_UNVERIFIED/);
    recorded.set(requests.finish,nativeFinishRefusal);
    assert.equal((await runReleaseInstallation({...options,startFallback,finishRecovery})).status,'deployment_receipt_ready');
    assert.deepEqual(writes,['stage','start','start','finish','deploy']);
    const fallbackRecord = JSON.parse(await fs.readFile(path.join(output,'RELEASE-START-FALLBACK.json'),'utf8'));
    assert.equal(fallbackRecord.originalFailureSHA256,sha(JSON.stringify(previous.failure)));
    assert.ok(recorded.has(requests.start) && recorded.has(startFallback.requestId));
    return;
  }
  if (mode === 'same renderer start') {
    assert.equal(first.status,'waiting_for_start_query');
    assert.equal((await runReleaseInstallation(options)).status,'waiting_for_start_query');
    assert.equal(patchReads,0);
    assert.deepEqual(writes,['stage']);
    await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.start}.json`)),{code:'ENOENT'});
    startReadiness = 'ready';
    stalePatch = true;
    assert.equal((await runReleaseInstallation(options)).status,'patch_targets_held');
    await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.start}.json`)),{code:'ENOENT'});
    stalePatch = false;
    assert.equal((await runReleaseInstallation(options)).status,'waiting_for_members');
    await assert.rejects(runReleaseInstallation({...options,stopAfterStage:true}),/ALREADY_BEYOND_STAGE/);
    membersReady = true;
    privateReview.archiveMismatchCount = 0;
    privateReview.doneControlReady = false;
    assert.equal((await runReleaseInstallation(options)).status,'waiting_for_done_control');
    await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.finish}.json`)),{code:'ENOENT'});
    privateReview.doneControlReady = true;
    assert.equal((await runReleaseInstallation(options)).status,'deployment_receipt_ready');
    assert.deepEqual(writes,['stage','start','finish','deploy']);
    return;
  }
  if (lostBeforeReceipt) {
    assert.equal(first.status,'reconciliation_required');
    assert.deepEqual(await runReleaseInstallation(options),first);
    assert.deepEqual(writes,['stage']);
    await assert.rejects(runReleaseInstallation({...options,requests:{...requests,stage:'other-123'}}), /RECEIPT_CHANGED/);
  } else {
    assert.equal(first.status,'restart_required');
    assert.deepEqual(await runReleaseInstallation(options),first);
    stalePatch = true;
    assert.equal((await runReleaseInstallation(options)).status,'patch_targets_held');
    await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.start}.json`)),{code:'ENOENT'});
    stalePatch = false;
    assert.equal((await runReleaseInstallation({...options,restartConfirmed:true})).status,'waiting_for_members');
    membersReady = true;
    if (mode === 'prior archive refusal') {
      const refusalAt = new Date(Date.parse(atUTC) + 250).toISOString();
      const parameters = {...context,...owner,requestId:requests.finish,startRequestId:requests.start,sessionId:'session'};
      const {attempt} = completedReceipt(entries.finish[0],parameters,refusalAt,{});
      const {parameters: ignored, ...attemptHeader} = attempt;
      const failure = {...attemptHeader,operationCompleted:false,effectsMayHaveOccurred:false,inspectBeforeRetry:false,
        errorCode:'COLLECTION_WIZARD_PRIVATE_FINISH_SESSION_UNVERIFIED_ARCHIVE'};
      const old = {protocol:'vortex-agent/1',attempt,failure,completion:null,interlock:null,receiptIssues:[],
        incompleteCompletionObserved:false,adapterTerminalReceiptObserved:true,terminalOperationVerified:false};
      const originalIntent = path.join(output,`RELEASE-INTENT-${requests.finish}.json`);
      const legacyIntent=JSON.stringify({schema:'collection-release-install-intent/1',before,root,
        requestId:requests.finish,step:'finish'});
      await fs.writeFile(originalIntent,legacyIntent, {flag:'wx'});
      const recoveryIntent = path.join(output,`RELEASE-INTENT-${finishRecovery.requestId}.json`);
      for (const unsafe of [
        {...old,adapterTerminalReceiptObserved:false},
        {...old,interlock:{requestId:requests.finish}},
        {...old,failure:{...failure,effectsMayHaveOccurred:true,inspectBeforeRetry:true}},
        {...old,failure:{...failure,errorCode:'COLLECTION_WIZARD_PRIVATE_FINISH_TIMEOUT'}},
        {...old,attempt:{...attempt,parameters:{...parameters,sessionId:'different-session'}}},
      ]) {
        recorded.set(requests.finish,unsafe);
        await assert.rejects(runReleaseInstallation({...options,finishRecovery}),/RECOVERY_REFUSAL_UNVERIFIED/);
        await assert.rejects(fs.stat(recoveryIntent),{code:'ENOENT'});
      }
      recorded.set(requests.finish,old);
      assert.equal((await runReleaseInstallation({...options,finishRecovery})).status,'waiting_for_postprocess');
      await assert.rejects(fs.stat(path.join(output,'RELEASE-FINISH-RECOVERY.json')),{code:'ENOENT'});
      privateReview.postprocessVerified = true;
      assert.equal((await runReleaseInstallation({...options,finishRecovery})).status,'deployment_receipt_ready');
      assert.deepEqual(writes,['stage','start','finish','deploy']);
      assert.equal(await fs.readFile(originalIntent,'utf8'),legacyIntent);
      assert.equal((await inspectReleaseCapture({...options,finishRecovery})).finishRecovery.originalRequestId,requests.finish);
      const report = JSON.parse(await fs.readFile(path.join(output,'RELEASE-FINISH-RECOVERY.json'),'utf8'));
      assert.equal(report.originalFailureSHA256,sha(JSON.stringify(failure)));
      assert.equal(report.reuseReviewSHA256,reuseReviewSHA256);
      assert.equal(report.requestId,finishRecovery.requestId);
      await assert.rejects(runReleaseInstallation({...options,finishRecovery:{...finishRecovery,requestId:'retry-another'}}),
        /OPERATION_UNVERIFIED|RECEIPT_CHANGED/);
      return;
    }
    if (mode === 'reviewed archive reuse') {
      const blocked = await runReleaseInstallation(options);
      assert.equal(blocked.status,'reuse_review_required');
      assert.deepEqual(blocked.privateReview,privateReview);
      assert.equal((await runReleaseInstallation({...options,reuseReviewSHA256})).status,'waiting_for_postprocess');
      await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.finish}.json`)),{code:'ENOENT'});
      privateReview.postprocessVerified = true;
      assert.equal((await runReleaseInstallation({...options,reuseReviewSHA256})).status,'deployment_receipt_ready');
      assert.deepEqual(writes,['stage','start','finish','deploy']);
      await assert.rejects(runReleaseInstallation({...options,reuseReviewSHA256:'c'.repeat(64)}),
        /REUSE_REVIEW_DIFFERS/);
      return;
    }
    if (mode === 'pending deployment dialog') {
      assert.deepEqual(await runReleaseInstallation(options),{status:'dialog_pending',completed:['stage','start','finish'],
        next:{step:'deploy',requestId:requests.deploy},replayAllowed:false});
      assert.deepEqual(writes,['stage','start','finish']);
      await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.deploy}.json`)),{code:'ENOENT'});
      const file=path.join(output,'RELEASE-INTENT-'+requests.finish+'.json');
      const original=recorded.get(requests.finish);
      const changed=structuredClone(original);
      changed.attempt.parameters.reuseReviewSHA256=changed.completion.reuseReviewSHA256=reuseReviewSHA256;
      recorded.set(requests.finish,changed);
      await assert.rejects(runReleaseInstallation(options),/INTENT_DIFFERS/);
      await fs.rename(file,file+'.retained');
      await assert.rejects(runReleaseInstallation(options),/INTENT_DIFFERS/);
      recorded.delete(requests.finish);
      assert.equal((await runReleaseInstallation(options)).status,'reconciliation_required');
      assert.deepEqual(writes,['stage','start','finish']);
      recorded.set(requests.finish,original);
      await fs.rename(file+'.retained',file);
      deployDialog = null;
    }
    if (mode === 'unavailable deployment dialog queue') {
      deployDialog = {available:false,count:null};
      const held = {status:'deployment_readiness_unavailable',completed:['stage','start','finish'],
        next:{step:'deploy',requestId:requests.deploy},replayAllowed:false};
      assert.deepEqual(await runReleaseInstallation(options),held);
      for (const count of [null, -1, 0.5, '0', '1']) {
        deployDialog = {available:true,count};
        assert.deepEqual(await runReleaseInstallation(options),held);
      }
      assert.deepEqual(writes,['stage','start','finish']);
      await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.deploy}.json`)),{code:'ENOENT'});
      deployDialog = null;
    }
    reads.length=0;
    assert.equal((await runReleaseInstallation(options)).status,'deployment_receipt_ready');
    if (mode === 'manual checkpoints') assert.deepEqual(reads,rounds(3));
    reads.length=0;
    assert.equal((await runReleaseInstallation(options)).next.step,'conflicts');
    assert.deepEqual(reads,rounds(1));
    assert.deepEqual(writes,['stage','start','finish','deploy']);
    const snapshot = JSON.parse(await fs.readFile(before.path,'utf8'));
    async function save(name,value) {
      const file = path.join(output,name), bytes = JSON.stringify(value);
      await fs.writeFile(file,bytes);
      return {path:file,sha256:sha(bytes)};
    }
    const expected = {schema:'collection-expected-deployment/1',candidateSHA256:proof.releaseBaseline.candidateSHA256,
      files:[{path:'managed',owner:'owner',bytes:Buffer.byteLength(payload),sha256:sha(payload)}]};
    const observed = offset => installedSnapshot(snapshot,owner,new Date(Date.parse(atUTC)+offset).toISOString());
    const deployed = await save('deployed.json',observed(450));
    const invalid = await save('wrong-owner.json',{...expected,files:[{...expected.files[0],owner:'other'}]});
    const reviewed = await save('reviewed.json',expected);
    await assert.rejects(runReleaseInstallation({...options,deployment:{snapshot:deployed,expected:invalid}}), /DEPLOYMENT_FILE_DIFFERS/);
    assert.deepEqual(writes,['stage','start','finish','deploy']);
    if (mode === 'unresolved conflicts') {
      const resume = () => runReleaseInstallation({...options,deployment:{snapshot:deployed,expected:reviewed}});
      const blocked = await resume();
      assert.equal(blocked.status,'unresolved_conflicts');
      assert.deepEqual(blocked.conflicts,{requestId:requests.conflicts,count:2,manifestSHA256:proof.releaseBaseline.manifestSHA256});
      assert.equal(blocked.replayAllowed,false);
      assert.deepEqual(await resume(),blocked);
      assert.deepEqual(writes,['stage','start','finish','deploy','conflicts']);
      await assert.rejects(fs.stat(path.join(output,'RELEASE-NATIVE-CHAIN.json')),{code:'ENOENT'});
      return;
    }
    if (mode === 'manual checkpoints') {
      const qualified = {...options,deployment:{snapshot:deployed,expected:reviewed}};
      // The same Vortex deployment manifest and hardlinks can remain while a
      // local mod file changes after the checkpoint was captured.
      await fs.writeFile(game,'y');
      await assert.rejects(runReleaseInstallation(qualified), /RELEASE_INSTALL_DEPLOYMENT_FILE_CHANGED/);
      assert.deepEqual(writes,['stage','start','finish','deploy']);
      await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.conflicts}.json`)),{code:'ENOENT'});
      await fs.writeFile(game,'x');
      // The final baseline read also yields. Neither the checkpoint nor the
      // files independently observed for the conflict scan may change then.
      const disk = await save('deployed-ledger.json',JSON.parse(await fs.readFile(snapshot.disk.path)));
      const current = await save('current.json',{...observed(450),disk:{...snapshot.disk,...disk}});
      const manifest = path.join(context.gamePath,'vortex.deployment.json');
      for (const target of [current.path,disk.path,manifest,game]) {
        const original = await fs.readFile(target), open = fs.open;
        let reads = 0;
        const hook = t.mock.method(fs,'open',async (file,...rest) => {
          if (file === before.path && ++reads === 2) await fs.appendFile(target,' ');
          return open(file,...rest);
        });
        try {
          await assert.rejects(runReleaseInstallation({...options,deployment:{snapshot:current,expected:reviewed}}),
            target === game ? /RELEASE_INSTALL_DEPLOYMENT_FILE_CHANGED/ : /RELEASE_CAPTURE_FILE_CHANGED/);
          assert.equal(reads,2);
          assert.deepEqual(writes,['stage','start','finish','deploy']);
          await assert.rejects(fs.stat(path.join(output,`RELEASE-INTENT-${requests.conflicts}.json`)),{code:'ENOENT'});
        } finally {
          hook.mock.restore();
          await fs.writeFile(target,original);
        }
      }
    }
    if (mode === 'automatic checkpoints') {
      let captures = 0;
      const auto = {...options,deployment:{expected:reviewed},async takeSnapshot({input,inputSHA256,candidate,output}) {
        const packet = await fs.readFile(input);
        assert.equal(sha(packet),inputSHA256);
        assert.deepEqual(candidate,snapshot.candidate);
        const plan = JSON.parse(packet);
        assert.deepEqual(plan.health,context);
        assert.equal(plan.manifestSHA256,snapshot.disk.manifestSHA256);
        assert.deepEqual(plan.preferenceCandidates,JSON.parse(await fs.readFile(args.input)).preferenceCandidates);
        if (++captures === 1) throw Error('interrupted snapshot');
        await fs.mkdir(output);
        const file = path.join(output,'RELEASE-STATE-AND-DISK.json');
        const bytes = JSON.stringify(observed(writes.length * 100 + 50));
        await fs.writeFile(file,bytes);
        return {file,sha256:sha(bytes)};
      }};
      await assert.rejects(runReleaseInstallation(auto), /interrupted snapshot/);
      const final = await runReleaseInstallation(auto);
      assert.equal(final.status,'native_chain_ready');
      assert.deepEqual(await runReleaseInstallation(auto),final);
      assert.equal(captures,3);
      assert.deepEqual(writes,['stage','start','finish','deploy','conflicts']);
      return;
    }
    const qualified = {...options,deployment:{snapshot:deployed,expected:reviewed}};
    assert.equal((await runReleaseInstallation(qualified)).status,'conflicts_verified');
    const after = await save('after-conflicts.json',observed(600));
    const final = await runReleaseInstallation({...qualified,after});
    assert.equal(final.status,'native_chain_ready');
    assert.deepEqual(await runReleaseInstallation({...qualified,after}),final);
    assert.deepEqual(writes,['stage','start','finish','deploy','conflicts']);
  }
});

for (const mode of ['stable','state changed','disk changed']) test(
  'fresh checkpoint rechecks both proofs and reuses the parsed successor only on matching hashes: ' + mode, async t => {
  const {args} = await fixture(t);
  const proof = await collectReleaseState(args);
  const original = JSON.parse(await fs.readFile(proof.file,'utf8'));
  const state = withDownloads(original.state,'added');
  const data = JSON.stringify({...original,state,stateSHA256:sha(JSON.stringify(state))});
  const read = fs.open, parse = JSON.parse;
  let successor, parses = 0, reads = 0, diskReads = 0;
  t.mock.method(JSON, 'parse', (bytes,...rest) => {
    if (Buffer.isBuffer(bytes) && bytes.toString() === data) parses++;
    return parse(bytes,...rest);
  });
  t.mock.method(fs, 'open', async (file,...rest) => {
    if (file === successor && ++reads === 2 && mode === 'state changed') await fs.appendFile(file,' ');
    if (successor && file === original.disk.path && ++diskReads === 2 && mode === 'disk changed') await fs.appendFile(file,' ');
    return read(file,...rest);
  });
  const result = reviewApprovedDownloadBaseline({
    before:{path:proof.file,sha256:proof.sha256},workflowId:sha(mode),createdDownloadIds:['added'],call:args.call,apply:true,
    async takeSnapshot({output}) {
      await fs.mkdir(output);
      successor = path.join(output,'RELEASE-STATE-AND-DISK.json');
      await fs.writeFile(successor,data);
      return {file:successor,sha256:sha(data)};
    },
  });
  if (mode !== 'stable') return assert.rejects(result,/RELEASE_CAPTURE_FILE_CHANGED/);
  assert.equal((await result).path,successor);
  assert.equal(reads,2);
  assert.equal(diskReads,2);
  assert.equal(parses,1);
});

test('multi-chunk pinned reads fill the exact buffer across short reads and fail on premature EOF', async t=>{
  const {args}=await fixture(t);
  const object={text:'é'.repeat(1100000)};
  const bytes=Buffer.from(JSON.stringify(object));
  await fs.writeFile(args.input,bytes);
  const ref={path:args.input,sha256:sha(bytes)};
  const open=fs.open.bind(fs);
  let stop=false,reads=0;
  t.mock.method(fs,'open',async (...args)=>{
    const file=await open(...args);
    const read=file.read.bind(file);
    file.read=(buffer,offset,length,position)=>{
      reads++;
      if(stop && position>0) return {bytesRead:0};
      assert.ok(length<=1024*1024);
      return read(buffer,offset,Math.min(length,32767),position);
    };
    return file;
  });
  assert.deepEqual(await readPinnedReleaseFile(ref,bytes.length),object);
  assert.ok(reads>2);
  stop=true;
  await assert.rejects(readPinnedReleaseFile(ref,bytes.length),/RELEASE_CAPTURE_FILE_CHANGED/);
});
