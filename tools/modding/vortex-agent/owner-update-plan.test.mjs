import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import lifecycle from './lifecycle-inspection.cjs';
import release from './collection-release-state.cjs';
import {planQueue} from './plan-contract.mjs';
import {previewOwnerUpdate, previewOwnerRollback, previewInterruptedUpdate} from './owner-update-plan.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const gameId = 'cyberpunk2077', profileId = 'active';
const context = {gameId, profileId, gamePath:'F:\\Game', stagingPath:'F:\\Mods', downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'1:2', stagingPath:'1:3', downloadPath:'2:4'}};

function fixture(count=2, edit=()=>{}, interrupted=false) {
  const pairs = Array.from({length:count}, (_,i) => ({priorId:'Old '+i, nextId:'New '+i}));
  const mods = {}, files = {}, modState = {}, modIds = [];
  for (const [i,{priorId,nextId}] of pairs.entries()) {
    for (const id of [priorId,nextId]) {
      modIds.push(id);
      const archiveId = 'archive-'+modIds.length;
      files[archiveId] = {game:[gameId], state:'finished', size:42};
      mods[id] = {id, archiveId, state:'installed', type:'', attributes:{modId:i+1, fileId:modIds.length,
        downloadGame:gameId, source:'nexus'}};
    }
    modState[priorId] = {enabled:true};
  }
  const profiles = {active:{id:profileId, gameId, modState}, dev:{id:'dev', gameId, modState:structuredClone(modState)}};
  const automation = {deploy:false, install:false, enable:true, start:false, minimized:true};
  const native = {persistent:{profiles, mods:{[gameId]:mods}, downloads:{files}}, settings:{automation}};
  const api = {getState:()=>native};
  const selectors = {activeGameId:()=>gameId, activeProfileId:()=>profileId};
  const util = {testModReference:(mod,ref)=>mod.id === ref.id};
  function snapshot() {
    const state = release.readCollectionReleaseState(api, selectors, {gameId,profileId});
    return {state, stateSHA256:digest(state), context:structuredClone(context), deploymentManifestSHA256:digest('manifest'),
      lifecycle:lifecycle.readModLifecycle(api, selectors, util, {modIds,expectedStateSHA256:digest(state)})};
  }
  edit({mods, files, modState, automation, pairs, modIds, profiles, native});
  const before = snapshot();
  for (const {priorId,nextId} of pairs) {
    modState[priorId].enabled = false;
    if (!interrupted) modState[nextId] = {enabled:true};
  }
  return {before, pairs, requestPrefix:'request-01', after:snapshot()};
}

test('durable stop after disable only permits a new review of restoring original flags', async () => {
  const x = fixture(10,undefined,true);
  x.reviewed = previewOwnerUpdate(x);
  const {planId,plan} = x.reviewed;
  const [a,b] = plan.steps;
  const {runPlan,inspectPlan}=await import('./session.mjs');
  const {createPlanJournal}=await import('./plan-journal.mjs');
  const {default:schema}=await import('./receipts.cjs');
  const {default:fs}=await import('node:fs');
  const {default:os}=await import('node:os');
  const {default:path}=await import('node:path');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'interrupted-update-'));
  const journal=createPlanJournal({root:path.join(temp,'plans')});
  const controller=new AbortController();
  const protocol='vortex-agent/1';
  const empty={protocol,attempt:null,completion:null,failure:null,interlock:null,receiptIssues:[],
    incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,terminalOperationVerified:false};
  let receipt;
  async function call(operation,args) {
    if(operation==='health') return {protocol,...context};
    const {requestId}=args;
    if(operation==='reconcile_operation') return requestId===a.requestId && receipt ? receipt : empty;
    assert.equal(operation,'set_mods_enabled');
    assert.equal(requestId,a.requestId);
    assert.equal(receipt,undefined);
    controller.abort();
    const ack={protocol,operation,requestId,operationCompleted:true,diskDeploymentVerified:false,
      modIds:args.modIds,enabled:false,enabledFlagsVerified:true};
    const identity={protocol,operation,requestId,gameId,profileId,receiptVersion:schema.VERSION,at:new Date().toISOString()};
    receipt={...empty,terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
      enabledFlags:args.modIds.map(modId=>({modId,installed:true,requested:false,enabled:false,requestedFlagObserved:true})),
      attempt:{...identity,parameters:args},completion:{...ack,...identity,verificationRequired:schema.VERIFICATION}};
    return ack;
  }
  try {
    x.completion=await runPlan(plan,{apply:true,journal,call,signal:controller.signal});
    x.history=await inspectPlan(planId,{journal,call});
    assert.equal(x.completion.code,'PLAN_CANCELLED');
    assert.equal(x.history.journalState,'stopped');
  } finally { fs.rmSync(temp,{recursive:true}); }
  const restore=previewInterruptedUpdate(x);
  assert.deepEqual(restore.plan.steps,[{...a,enabled:true,requestId:x.requestPrefix+'-restore'}]);
  assert.equal(restore.nativeEffects,false);
  assert.equal(restore.plan.deploy,null);
  const bytes=Buffer.from(JSON.stringify(x));
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  assert.deepEqual(await reviewOwnerInput(['interrupted',digest(x)],[bytes]),restore);
  Object.assign(x.completion,{operation:b.operation,requestId:b.requestId,invocationAttempted:false});
  assert.deepEqual(previewInterruptedUpdate(x),restore);
  for(const mutate of [
    y=>y.history.journalUsable=false,y=>y.history.code='ERROR',y=>y.history.retryAllowed=true,
    y=>y.completion.code='REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN',y=>delete y.completion.code,
    y=>y.history.journalAdvanced=true,y=>y.history.journalState='running',
    y=>y.history.steps[1].state='uncertain',y=>y.history.steps[0].remoteChecked=false,
    y=>y.completion.invocationAttempted=true,y=>y.completion.journalIssue='ERROR',
    y=>y.completion.requestId=a.requestId,y=>y.completion.completed=[],
    y=>y.after=fixture(10).after,y=>y.after.deploymentManifestSHA256=digest('other'),
    y=>y.after=fixture(10,z=>{z.files['archive-1'].size=43;},true).after,
  ]) {
    const y=structuredClone(x);
    mutate(y);
    assert.throws(()=>previewInterruptedUpdate(y),/OWNER_UPDATE/);
  }
});

function completed(count) {
  const input = fixture(count);
  const reviewed = previewOwnerUpdate(input);
  const completion = {status:'completed', planId:reviewed.planId, diskDeploymentVerified:false,
    completed:reviewed.plan.steps.map(({operation,requestId}) => ({operation,requestId,adapterReceiptVerified:true}))};
  return {...input,reviewed,completion};
}

for (const count of [1,2,10]) test('flags-only v1 preview and verified inverse for '+count+' pair(s)', () => {
  const input = completed(count);
  const original = structuredClone(input);
  const inverse = previewOwnerRollback(input);
  const forward = planQueue(input.reviewed.plan), reverse = planQueue(inverse.plan);
  assert.equal(inverse.status,'review_required');
  assert.equal(inverse.nativeEffects,false);
  assert.equal(inverse.plan.deploy,null);
  assert.notEqual(input.reviewed.planId, inverse.planId);
  assert.equal(new Set([...forward,...reverse].map(step => step.args.requestId)).size,4);
  for (const queue of [forward,reverse]) {
    assert.deepEqual(queue.map(step => step.operation),['set_mods_enabled','set_mods_enabled']);
    assert.deepEqual(queue.map(step => step.args.enabled),[false,true]);
    assert.deepEqual(queue[0].args.modIds,input.pairs.map(row => queue === forward ? row.priorId : row.nextId));
    assert.deepEqual(queue[1].args.modIds,input.pairs.map(row => queue === forward ? row.nextId : row.priorId));
  }
  assert.deepEqual(input,original);
});

test('rejects unsafe owner selection, active consumers and source drift', () => {
  for (const [edit,code] of [
    [x => x.automation.deploy = true, /CONTEXT/],
    [x => x.mods['New 0'].attributes.modId = 42, /LINEAGE/],
    [x => x.mods['New 0'].type = 'collection', /OWNER/],
    [x => x.files['archive-2'].state = 'failed', /SOURCE/],
    [x => x.modState['New 0'] = {enabled:true}, /OWNER/],
    [x => x.mods['Old 0'].fileOverrides = ['file'], /OWNER/],
    [x => {
      x.mods.consumer = {id:'consumer', state:'installed', type:'collection', rules:[{type:'requires',reference:{id:'Old 0'}}]};
      x.modState.consumer = {enabled:true};
    }, /DEPENDENCY/],
    [x => {
      x.mods.third = {id:'third', state:'installed', type:'', attributes:{modId:1}};
      x.modState.third = {enabled:true};
    }, /EXTRA_PROVIDER/],
  ]) assert.throws(() => previewOwnerUpdate(fixture(1, edit)),code);
});

test('reject invalid stage leaves and overlapping selected owners even in disabled records', () => {
  for (const leaf of ['../Old 0', 'sub\\New', 'Old 0.', 'Old 0 ', 'NUL.txt', 'CON .log', 'COM²',
    'NEWVER~1', 'C:Old', 'NUL', 'Old:stream', 'X\x00', 'nEw 1', 'OLD 0']) {
    const input = fixture(2, x => { x.mods['New 0'].installationPath = leaf; });
    assert.throws(() => previewOwnerUpdate(input), /STAGE/, leaf);
  }
  for (const enabled of [false,true]) {
    const input = fixture(1, x => {
      x.mods.third = {id:'third', state:'installed', type:'', installationPath:'neW 0'};
      x.modState.third = {enabled};
    });
    assert.throws(() => previewOwnerUpdate(input), /STAGE/);
  }
});

test('partial operations, foreign receipts and changed review never produce a rollback', () => {
  for (const edit of [
    x => x.completion.status = 'failed',
    x => x.completion.planId = digest('other'),
    x => x.completion.completed.pop(),
    x => x.completion.completed.reverse(),
    x => x.completion.completed[0].adapterReceiptVerified = false,
    x => x.reviewed.plan.steps[0].enabled = true,
    x => x.after.context.profileId = 'dev',
    x => x.after.deploymentManifestSHA256 = digest('changed'),
    x => x.after.lifecycle.mods[0].profiles.pop(),
  ]) {
    const input = completed();
    edit(input);
    assert.throws(() => previewOwnerRollback(input), /OWNER_UPDATE_/);
  }
});

test('recomputed state digests cannot hide unexpected exposed state changes', () => {
  for (const edit of [
    raw => raw.profiles[1].modState['Old 0'].enabled = false,
    raw => raw.mods[0].recordSHA256 = digest('drift'),
    raw => raw.downloads[0].recordSHA256 = digest('drift'),
    raw => raw.profiles[0].modState.extra = {enabled:true},
    raw => raw.profiles[0].modState['Old 0'].enabled = true,
  ]) {
    const input = completed();
    edit(input.after.state.raw);
    input.after.stateSHA256 = digest(input.after.state);
    input.after.lifecycle.stateSHA256 = input.after.stateSHA256;
    assert.throws(() => previewOwnerRollback(input), /OWNER_UPDATE_/);
  }
});

test('offline review command requires exact bytes, strict keys and a distinct rollback request', async () => {
  const {reviewOwnerInput} = await import('./owner-review.mjs');
  const input = completed(2);
  const {before,pairs,requestPrefix}=input;
  const forward={before,pairs,requestPrefix};
  const command=(mode,value,pin,extra='')=>{
    const bytes=Buffer.from(JSON.stringify(value).replace(/}$/,extra+'}'));
    return reviewOwnerInput([mode,pin??createHash('sha256').update(bytes).digest('hex')],[bytes]);
  };
  assert.deepEqual(await command('update',forward),input.reviewed);
  assert.deepEqual(await command('rollback',input),previewOwnerRollback(input));
  await assert.rejects(command('update',forward,'a'.repeat(64)),/CHANGED/);
  await assert.rejects(command('update',{...forward,apply:true}),/FIELDS/);
  await assert.rejects(command('update',forward,undefined,',"pairs":[]'),/STRICT_JSON/);
  await assert.rejects(command('apply',forward),/USAGE/);
});

test('reject stale lifecycle data and aliased context before suggesting any flag changes',()=>{
  const consumer=requires=>fixture(1,x=>{
    x.mods.consumer={id:'consumer',state:'installed',type:'collection',
      rules:requires?[{type:'requires',reference:{id:'Old 0'}}]:[]};
    x.modState.consumer={enabled:true};
  });
  const drift=consumer(true);
  drift.before.lifecycle=consumer(false).before.lifecycle;
  assert.throws(()=>previewOwnerUpdate(drift),/COVERAGE/);
  const alias=fixture(1);
  alias.before.context.filesystemIds.stagingPath=alias.before.context.filesystemIds.gamePath;
  assert.throws(()=>previewOwnerUpdate(alias),/CONTEXT/);
  for (const root of ['F:/','F:/Mods.','F:/Mods /nested','F:/../Other','F:/Mods/nested','F:/CON','F:/NUL.txt','F:/Game/COM1/old','F:/COM²','F:/OLDGAM~1']) {
    const bad=fixture(1);
    bad.before.context.gamePath=root;
    assert.throws(()=>previewOwnerUpdate(bad),/CONTEXT/);
  }
  const stray=fixture(1,x=>{x.modState['new 0']={enabled:true};});
  assert.throws(()=>previewOwnerUpdate(stray),/FLAG_ALIAS/);
  const twin=fixture(1);
  twin.before.context.downloadPath='f:/mods/';
  assert.throws(()=>previewOwnerUpdate(twin),/CONTEXT/);
  const pending=fixture(1,x=>{x.mods['New 0'].installationPath='New 0.installing';});
  assert.throws(()=>previewOwnerUpdate(pending),/STAGE/);
});

test('review refuses ambiguous profile writes, consumer aliases and pending stage siblings',()=>{
  for(const name of ['Next#','Owner###special','toString']){
    const x=fixture(1,({mods,pairs,modIds})=>{
      const row=mods['New 0'];
      delete mods['New 0'];
      mods[name]={...row,id:name};
      pairs[0].nextId=modIds[1]=name;
    });
    assert.throws(()=>previewOwnerUpdate(x),/PERSISTENCE_KEY/);
  }
  for(const profile of ['active','dev']) {
    const x=fixture(1,({mods,profiles})=>{
      mods.consumer={id:'consumer',state:'installed',type:'',rules:[{type:'requires',reference:{id:'Old 0'}}]};
      profiles[profile].modState.Consumer={enabled:true};
    });
    assert.throws(()=>previewOwnerUpdate(x),/FLAG_ALIAS/);
  }
  const pending=fixture(1,({mods})=>{
    mods.left={id:'left',state:'installed',type:'',installationPath:'Old 0.installing'};
  });
  assert.throws(()=>previewOwnerUpdate(pending),/STAGE/);
});

test('a different rule reference invalidates a lifecycle observation even at equal counts',()=>{
  const withRef=id=>fixture(1,x=>{
    x.mods.consumer={id:'consumer',state:'installed',type:'collection',rules:[{type:'requires',reference:{id}}]};
    x.modState.consumer={enabled:true};
  });
  const a=withRef('Other'),b=withRef('Old 0');
  assert.equal(a.before.lifecycle.ruleCount,b.before.lifecycle.ruleCount);
  b.before.lifecycle=a.before.lifecycle;
  assert.throws(()=>previewOwnerUpdate(b),/LIFECYCLE_GENERATION/);
});

test('lifecycle rejects an incorrect release digest on the same Redux root',()=>{
  const game={persistent:{profiles:{active:{gameId,modState:{}}},mods:{[gameId]:{
    old:{id:'old',state:'installed',type:''}}},downloads:{files:{}}},
    settings:{automation:{deploy:false,install:false,enable:false,start:false,minimized:true}}};
  let reads=0;
  const api={getState(){reads++;return game;}};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  assert.throws(()=>lifecycle.readModLifecycle(api,selectors,{testModReference:()=>false},
    {gameId,modIds:['old'],expectedStateSHA256:'a'.repeat(64)}),/LIFECYCLE_STATE_CHANGED/);
  assert.equal(reads,1);
});

test('pre-switch reviews ten replacements together including project transfers and excluded log links',
  {skip:process.platform!=='win32'},async()=>{
    const {win32}=await import('node:path');
    const {previewSwitchConflicts}=await import('./owner-conflict-review.mjs');
    const {before,pairs,requestPrefix}=fixture(10);
    const c=before.context, hash=s=>createHash('sha256').update(s).digest('hex');
    const roots=['bin/x64/plugins/cyber_engine_tweaks/mods','red4ext/plugins'].map(p=>win32.join(c.gamePath,p));
    const atUTC='2026-01-01T00:00:00.000Z';
    const setting=win32.join(roots[1],'keep.ini');
    const excludedLogLinks=[{path:win32.join(roots[1],'ArchiveXL','ArchiveXL.log'),nodeId:'1:99',
      bytes:'0',links:'1',mtimeNs:'1',ctimeNs:'1',linkTextSHA256:digest('link'),fileAttributes:1024}];
    const owners=[],files=[],records=[];
    let n=100;
    for(const [i,pair] of pairs.entries()) {
      const relPath='scripts/file'+i;
      for(const directory of [pair.priorId,pair.nextId]) {
        const links=directory===pair.priorId?2:1, nodeId='1:'+ ++n;
        const row={bytes:1,links,nodeId,sha256:digest(relPath),generation:nodeId+':1:'+links+':123:456'};
        owners.push({directory,nodeId:'1:'+ ++n,files:[{relativePath:relPath,...row}]});
        if(links===2) {
          files.push({relPath,source:directory});
          records.push({game:win32.join(c.gamePath,relPath),stage:win32.join(c.stagingPath,directory,relPath),...row});
        }
      }
    }
    const manifestText=JSON.stringify({gameId,deploymentMethod:'hardlink_activator',targetPath:c.gamePath,
      stagingPath:c.stagingPath,files});
    const manifestSHA256=before.deploymentManifestSHA256=hash(manifestText);
    const sourceText=JSON.stringify({schema:'read-capture-disk-input/1',health:c,manifestSHA256,
      observedAtUTC:atUTC,preferenceCandidates:[setting],excludedLogLinks});
    const trees={schema:'owner-staging-trees/1',health:c,owners,manifestSHA256,atUTC,noManagedWrites:true};
    const disk={schema:'root-current-physical-ledger/1',health:c,noManagedWrites:true,effectsAllowed:false,
      records,atUTC,observedAtUTC:atUTC,manifestSHA256,sourceProofSHA256:hash(sourceText),
      settings:[{path:setting,nodeId:'1:88',bytes:1,sha256:digest('keep'),links:1}],
      preferenceDiscovery:{schema:'read-capture-preference-discovery/1',roots,extensions:['.db','.ini','.json','.sqlite3'],
        excludedLogLinks,files:[setting.replaceAll('\\','/').toLowerCase()]}};
    const check=()=>previewSwitchConflicts({before,pairs,requestPrefix,proof:{disk,trees,manifestText,sourceText}});
    assert.equal(check().unchanged,10);
    const first=owners[1].files[0];
    const original={...first};
    for(const nodeId of ['1:88','1:99']) {
      Object.assign(first,{nodeId,generation:nodeId+':1:1:123:456'});
      assert.throws(check,/ALIAS/);
      Object.assign(first,original);
    }
    first.relativePath='scripts/file9';
    assert.deepEqual(check().reasons,['CROSS_PROJECT_PATH','COMPETING_OWNERS']);
    owners[19].files[0].relativePath='scripts/file0';
    assert.deepEqual(check().reasons,['CROSS_PROJECT_PATH']);
    owners[19].files[0].relativePath='scripts/file9';
    for(const suffix of ['','/child']) {
      first.relativePath='red4ext/plugins/archivexl/ArchiveXL.LOG'+suffix;
      assert.deepEqual(check().reasons,['RESERVED_PATH','DESTINATIONS_NOT_OBSERVED']);
    }
    first.relativePath='scripts/new';
    const r=check();
    assert.equal(r.added,1);
    assert.equal(r.removed,1);
    assert.equal(r.unmanagedPathsVerified,false);
  });

test('deployed recovery joins two real ledgers, archived manifest bytes, staged versions and three receipts', {skip:process.platform!=='win32'}, async t=>{
  const {default:fs}=await import('node:fs');
  const {default:path}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const {default:fixtures}=await import('./test-fixture-directory.cjs');
  const {default:schema}=await import('./receipts.cjs');
  const {captureOwnerTrees,captureDiskBaseline}=await import('./capture-disk-baseline.mjs');
  const {previewDeployedRollback}=await import('./owner-deployed-rollback.mjs');
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const root=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'owner-flip-');
  function addExternal({mods,modState}) {
    mods.Shared={id:'Shared',type:'',state:'installed',installationPath:'Shared'};
    modState.Shared={enabled:true};
  }
  const x=fixture(1,addExternal);
  const c=x.before.context;
  const hash=s=>createHash('sha256').update(s).digest('hex');
  for(const key of Object.keys(c.filesystemIds)) {
    c[key]=path.join(root,key);
    fs.mkdirSync(c[key]);
    const stat=fs.statSync(c[key],{bigint:true});
    c.filesystemIds[key]=stat.dev+':'+stat.ino;
  }
  x.after.context=structuredClone(c);
  const dirs=['Old 0','New 0'];
  const rel='payload.archive',game=path.join(c.gamePath,rel);
  for(const name of ['bin/x64/plugins/cyber_engine_tweaks/mods','red4ext/plugins'])
    fs.mkdirSync(path.join(c.gamePath,name),{recursive:true});
  const setting=path.join(c.gamePath,'red4ext/plugins/custom.ini');
  fs.writeFileSync(setting,'keep');
  for(const dir of dirs) {
    fs.mkdirSync(path.join(c.stagingPath,dir));
    fs.writeFileSync(path.join(c.stagingPath,dir,rel),dir);
  }
  fs.mkdirSync(path.join(c.stagingPath,'Shared'));
  const other=path.join(c.stagingPath,'Shared','other.archive');
  fs.writeFileSync(other,'protected');
  fs.linkSync(other,path.join(c.gamePath,'other.archive'));
  function capture(index) {
    const source=dirs[index%2];
    fs.linkSync(path.join(c.stagingPath,source,rel),game);
    const manifestText=JSON.stringify({gameId,deploymentMethod:'hardlink_activator',targetPath:c.gamePath,
      stagingPath:c.stagingPath,files:[{relPath:rel,source},{relPath:"other.archive",source:"Shared"}]});
    fs.writeFileSync(path.join(c.gamePath,'vortex.deployment.json'),manifestText);
    const manifestSHA256=hash(manifestText);
    const text=JSON.stringify({schema:'read-capture-disk-input/1',health:c,manifestSHA256,
      observedAtUTC:new Date().toISOString().replace('Z','0000Z'),preferenceCandidates:[setting]});
    const input=path.join(root,'proof'+index+'.json');
    fs.writeFileSync(input,text);
    const result=captureDiskBaseline({input,inputSHA256:hash(text),output:path.join(root,'out'+index),apply:true});
    return {sourceText:text,disk:JSON.parse(fs.readFileSync(result.file)),manifestText,trees:captureOwnerTrees(c,dirs,manifestSHA256)};
  }
  x.priorProof=capture(0);
  const recapture=(label,proof=x.priorProof)=>{
    const {manifestText}=proof;
    const manifestSHA256=hash(manifestText);
    const sourceText=JSON.stringify({schema:'read-capture-disk-input/1',health:c,manifestSHA256,
      observedAtUTC:new Date().toISOString(),preferenceCandidates:[setting]});
    const input=path.join(root,label+'.json');
    fs.writeFileSync(input,sourceText,{flag:'wx'});
    const result=captureDiskBaseline({input,inputSHA256:hash(sourceText),output:path.join(root,label),apply:true});
    return {manifestText,sourceText,disk:JSON.parse(fs.readFileSync(result.file)),trees:captureOwnerTrees(c,dirs,manifestSHA256)};
  };
  x.before.deploymentManifestSHA256=x.after.deploymentManifestSHA256=x.priorProof.disk.manifestSHA256;
  const {captureSwitchTrees}=await import('./capture-disk-baseline.mjs');
  const {previewSwitchConflicts}=await import('./owner-conflict-review.mjs');
  const large=Array.from({length:21},(_,i)=>'Stage'+i);
  for(const dir of large) {
    fs.mkdirSync(path.join(c.stagingPath,dir));
    fs.writeFileSync(path.join(c.stagingPath,dir,'file'),dir);
  }
  const pin=x.before.deploymentManifestSHA256;
  assert.throws(()=>captureOwnerTrees(c,large,pin),/OWNER_SELECTION/);
  assert.equal(captureSwitchTrees(c,large,pin).owners.length,21);
  assert.throws(()=>captureSwitchTrees(c,[...large,'stage0'],pin),/OWNER_SELECTION/);
  assert.throws(()=>captureSwitchTrees(c,Array.from({length:511},(_,i)=>'d'+i),pin),/OWNER_SELECTION/);
  const proof={...x.priorProof,trees:captureSwitchTrees(c,[...dirs,'Shared'],x.before.deploymentManifestSHA256)};
  const packet={before:x.before,pairs:x.pairs,requestPrefix:x.requestPrefix,proof};
  const scan=previewSwitchConflicts(packet);
  assert.equal(scan.status,'review_required');
  assert.equal(scan.changed,1);
  assert.equal(scan.candidates,1);
  assert.equal(scan.flagsAuthorized,false);
  assert.equal(scan.deploymentAuthorized,false);
  assert.equal(scan.projectedOwners,2);
  const {captureSwitchReview}=await import('./owner-conflict-review.mjs');
  const base={before:x.before,pairs:x.pairs,requestPrefix:x.requestPrefix};
  const select=arg=>reviewOwnerInput(['switch-selection',digest(arg)],[Buffer.from(JSON.stringify(arg))]);
  const {selection,selectionSHA256}=await select(base);
  assert.deepEqual(selection.directories,[...dirs,'Shared']);
  assert.equal(selectionSHA256,digest(selection));
  assert.equal(selection.lifecycleSHA256,digest(base.before.lifecycle));
  await assert.rejects(select({...base,runtime:{}}),/REVIEW_FIELDS/);
  const control={context:c,directories:[...dirs,'Shared'],selectionSHA256,diskSHA256:digest(proof.disk)};
  const captureInput={...base,sourceText:proof.sourceText,manifestText:proof.manifestText,disk:proof.disk};
  for(const override of [{directories:[...dirs]}, {directories:[...dirs].reverse().concat('Shared')},
    {context:{...c,profileId:'changed'}}, {selectionSHA256:digest('other')}])
    assert.throws(()=>captureSwitchReview(captureInput,{...control,...override}),/CONFLICT_SELECTION/);
  assert.throws(()=>captureSwitchReview({...captureInput,requestPrefix:'request-02'},control),/CONFLICT_SELECTION/);
  assert.throws(()=>captureSwitchReview({...captureInput,sourceText:'{}'},control),/CONFLICT_LEDGER/);
  assert.throws(()=>captureSwitchReview({...captureInput,manifestText:'{}'},control),/CONFLICT_LEDGER/);
  assert.throws(()=>captureSwitchReview(captureInput,{...control,diskSHA256:undefined}),/CONFLICT_LEDGER/);
  const altered={...proof.disk,atUTC:'2025-01-01T00:00:00Z'};
  assert.throws(()=>captureSwitchReview({...captureInput,disk:altered},control),/CONFLICT_LEDGER/);
  const captured=captureSwitchReview(captureInput,control);
  assert.deepEqual(captured.review,previewSwitchConflicts(captured.packet));
  assert.equal(captured.review.status,'review_required');
  assert.equal(digest(captured.priorProof),captured.review.rollbackProofSHA256);
  assert.equal(captured.priorProof.trees.owners.length,2);
  assert.notEqual(captured.priorProof.trees.owners[0],captured.packet.proof.trees.owners[0]);
  const stale=fixture(1,input=>{
    addExternal(input);
    input.mods.shadow={id:'shadow',state:'installed',type:'',installationPath:'Shared.installing'};
  }).before;
  stale.context=c;
  stale.deploymentManifestSHA256=pin;
  await assert.rejects(select({...base,before:stale}),/OWNER_DEPLOY_TREE/);
  assert.throws(()=>previewSwitchConflicts({...packet,before:stale}),/OWNER_DEPLOY_TREE/);
  for(const [delta,reason] of [
    [{rules:[{type:'after',reference:{id:'New 0'}}]},'UNRESOLVED_ORDER'],
    [{rules:[{type:'after',reference:{id:'Old 0'}}]},'UNRESOLVED_ORDER'],
    [{rules:[{type:'after',reference:{id:'missing'}}]},'UNRESOLVED_ORDER'],
    [{id:'different'},'NATIVE_ID_MISMATCH'],
  ]) {
    const before=fixture(1,input=>{
      addExternal(input);
      Object.assign(input.mods.Shared,delta);
    }).before;
    before.context=c;
    before.deploymentManifestSHA256=pin;
    const review=previewSwitchConflicts({...packet,before});
    assert.equal(review.status,'held',JSON.stringify(delta));
    assert.deepEqual(review.reasons,[reason]);
    assert.equal(review.nativeEffects,false);
  }
  assert.equal(scan.projectedPaths,2);
  assert.equal(scan.rollbackProofSHA256,digest({...proof,trees:{...proof.trees,owners:proof.trees.owners.slice(0,2)}}));
  assert.deepEqual(await reviewOwnerInput(['pre-switch',digest(packet)],[Buffer.from(JSON.stringify(packet))]),scan);
  for(const [relativePath,reason] of [['OTHER.archive','COMPETING_OWNERS'],['other.archive/child','FILE_DIRECTORY_COLLISION'],
    ['red4ext/plugins/custom.ini','PROTECTED_SETTING'],['red4ext/plugins','PROTECTED_DIRECTORY'],
    ['BIN','PROTECTED_DIRECTORY'],['Vortex.Deployment.json','RESERVED_PATH'],
    ['vortex.deployment.json/child','RESERVED_PATH'],
    ['payload.archive/child','FILE_DIRECTORY_COLLISION'],
    ['PAYLOAD.archive','PATH_SPELLING_CHANGED']]) {
    const changed=structuredClone(packet);
    changed.proof.trees.owners[1].files[0].relativePath=relativePath;
    const result=previewSwitchConflicts(changed);
    assert.equal(result.status,'held');
    assert.ok(result.reasons.includes(reason),reason);
    assert.equal(JSON.stringify(result).includes(relativePath),false);
  }
  const stray=structuredClone(packet);
  stray.proof.trees.owners[2].files.push({relativePath:'red4ext/plugins/custom.ini',nodeId:'1:77',links:1,
    bytes:1,sha256:digest('stray'),generation:'1:77:1:1:1:1'});
  assert.deepEqual(previewSwitchConflicts(stray).reasons,['PROTECTED_SETTING','DESTINATIONS_NOT_OBSERVED']);
  // A local file outside the manifest must stop an otherwise clean switch.
  const untracked=path.join(c.gamePath,'custom.reds');
  fs.writeFileSync(untracked,'user data');
  const staged=path.join(c.stagingPath,'New 0','custom.reds');
  fs.writeFileSync(staged,'replacement');
  const inspectDestination=(runtime)=>previewSwitchConflicts({...packet,proof:{...proof,
    trees:captureSwitchTrees(c,[...dirs,'Shared'],pin,runtime)}});
  assert.deepEqual(inspectDestination().reasons,['DESTINATIONS_NOT_OBSERVED']);
  const {execFileSync}=await import('node:child_process');
  const python=JSON.parse(execFileSync('python',['-I','-S','-B','-c','import json,sys; print(json.dumps(sys.executable))'],
    {encoding:'utf8',windowsHide:true}));
  const runtime={python,pythonSHA256:hash(fs.readFileSync(python))};
  const blocked=captureSwitchReview(captureInput,{...control,runtime});
  assert.deepEqual(blocked.review.reasons,['UNMANAGED_DESTINATION']);
  assert.ok(blocked.packet.proof.trees.destinationProbe);
  assert.ok(!Object.hasOwn(blocked.priorProof.trees,'destinationProbe'));
  assert.equal(digest(blocked.priorProof),blocked.review.rollbackProofSHA256);
  const held=inspectDestination(runtime);
  assert.deepEqual(held.reasons,['UNMANAGED_DESTINATION']);
  assert.deepEqual(held.destinations.occupied,[{index:0,depth:1,kind:'file'}]);
  assert.ok(!JSON.stringify(held).includes('custom.reds'));
  assert.equal(fs.readFileSync(untracked,'utf8'),'user data');
  assert.throws(()=>inspectDestination({...runtime,pythonSHA256:'0'.repeat(64)}),/DESTINATION_READ|PYTHON_CHANGED/);
  fs.renameSync(untracked,path.join(root,'user-retained'));
  const vacant=inspectDestination(runtime);
  assert.equal(vacant.status,'review_required');
  assert.equal(vacant.destinations.observed,true);
  assert.equal(vacant.flagsAuthorized,false);
  fs.mkdirSync(untracked);
  assert.equal(inspectDestination(runtime).destinations.occupied[0].kind,'directory');
  fs.renameSync(untracked,path.join(root,'directory-retained'));
  const sample={...proof,trees:captureSwitchTrees(c,[...dirs,'Shared'],pin,runtime)};
  for(const change of [
    p=>p.rows.pop(),p=>p.rows.push([1,'missing']),p=>p.rows[0][0]=2,p=>p.rows[0][1]='unknown',
    p=>p.scopeSHA256=digest('other'),p=>p.components--,
  ]) {
    const bad=structuredClone(sample);
    change(bad.trees.destinationProbe);
    assert.throws(()=>previewSwitchConflicts({...packet,proof:bad}),/DESTINATION_PROOF/);
  }
  for(const change of [
    p=>p.atUTC=new Date(Date.parse(p.atUTC)-1).toISOString(),
    p=>p.owners[1].files.find(f=>f.relativePath==='custom.reds').sha256=digest('replaced'),
  ]) {
    const bad=structuredClone(sample);
    change(bad.trees);
    assert.throws(()=>previewSwitchConflicts({...packet,proof:bad}),/DESTINATION_PROOF|CHRONOLOGY/);
  }
  fs.renameSync(staged,path.join(root,'candidate-retained'));
  // The disabled update and a different enabled mod both carry this file.
  // It is absent from the deployment manifest, so checking winners alone misses it.
  for(const dir of ['Shared','New 0']) fs.writeFileSync(path.join(c.stagingPath,dir,'shadow.reds'),'same');
  const more={...proof,trees:captureSwitchTrees(c,[...dirs,'Shared'],pin)};
  const conflict=previewSwitchConflicts({...packet,proof:more});
  assert.equal(conflict.status,'held');
  assert.deepEqual(conflict.reasons,['COMPETING_OWNERS','DESTINATIONS_NOT_OBSERVED']);
  assert.deepEqual(conflict.overlaps[0].ownerIndices,[1,2]);
  assert.ok(!JSON.stringify(conflict).includes('shadow.reds'));
  for(const dir of ['Shared','New 0']) fs.renameSync(path.join(c.stagingPath,dir,'shadow.reds'),path.join(root,dir+'-held'));
  for(const change of [
    p=>p.trees.owners.pop(),p=>p.trees.owners.reverse(),
    p=>p.trees.owners[2].files[0].sha256=digest('other'),
    p=>p.trees.owners[2].files[0].nodeId=p.trees.owners[0].files[0].nodeId,
    p=>p.trees.owners[2].files[0].relativePath='missing',
    p=>p.trees.atUTC='2099-12-01T00:00:00Z',
  ]) {
    const bad=structuredClone(packet);
    change(bad.proof);
    assert.throws(()=>previewSwitchConflicts(bad),/OWNER_DEPLOY_/);
  }
  x.reviewed=previewOwnerUpdate(x);
  x.completion=completed(1).completion;
  x.completion.planId=x.reviewed.planId;
  let variant;
  const makeReceipts=(plan,prefix)=>planQueue({...plan,deploy:{requestId:prefix+'-deploy'}}).map(({operation,args})=>{
    const {enabled,modIds,requestId}=args;
    const protocol='vortex-agent/1';
    const common={operation,requestId,gameId,profileId,protocol,receiptVersion:schema.VERSION,at:new Date().toISOString()};
    const result=modIds?{modIds,enabled,enabledFlagsVerified:true}:{deploymentPromiseResolved:true};
    return {protocol,attempt:{...common,parameters:args},completion:{...common,...result,operationCompleted:true,
      diskDeploymentVerified:false,verificationRequired:schema.VERIFICATION},failure:null,interlock:null,interlockCleared:false,receiptIssues:[],
      terminalOperationVerified:true,adapterTerminalReceiptObserved:true,incompleteCompletionObserved:false,
      enabledFlags:modIds?.map(modId=>({modId,installed:true,requested:enabled,enabled,requestedFlagObserved:true}))??[],
      deployment:modIds?null:{needToDeploy:false,diskDeploymentVerified:false}};
  });
  // Cancel after disable, then restore the old flag without touching hardlinks.
  {
    const {captureInterruptedReceipts}=await import('./owner-deployed-rollback.mjs');
    const {before,pairs,requestPrefix}=x;
    const after=fixture(1,addExternal,true).after;
    Object.assign(after,{context:c,deploymentManifestSHA256:before.deploymentManifestSHA256});
    const forward={before,pairs,requestPrefix,after,reviewed:x.reviewed};
    const [first,second]=forward.reviewed.plan.steps;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
    const priorProof=recapture('original');
    await pause();
    const {createOperations,safe}=await import('./guard.cjs');
    const {runPlan,inspectPlan}=await import('./session.mjs');
    const {createPlanJournal}=await import('./plan-journal.mjs');
    const journal=createPlanJournal({root:path.join(root,'plans')});
    const controller=new AbortController();
    let state;
    fixture(1,z=>{addExternal(z);state=z.native;},true);
    state.settings.gameMode={discovered:{[gameId]:{path:c.gamePath}}};
    const flags=state.persistent.profiles[profileId].modState;
    flags['Old 0'].enabled=true;
    const api={getState:()=>state};
    const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId,
      installPathForGame:()=>c.stagingPath,downloadPathForGame:()=>c.downloadPath};
    const changes=[];
    const ops=createOperations({getState:()=>state},{setModsEnabled:async(api,id,mods,enabled)=>{
      assert.equal(id,profileId);
      assert.deepEqual(mods,['Old 0']);
      changes.push(enabled);
      flags['Old 0'].enabled=enabled;
      if(!enabled)controller.abort();
    }},selectors,{receipts:path.join(root,'receipts'),stopped:()=>{}});
    const calls=[];
    const rawRead=async(name,args)=>{
      if(name==='health')return {...c,protocol:'vortex-agent/1'};
      if(name==='read_collection_release_state')return release.readCollectionReleaseState(api,selectors,args);
      if(name==='read_mod_lifecycle')return lifecycle.readModLifecycle(api,selectors,
        {testModReference:(mod,ref)=>mod.id===ref.id},args);
      assert.equal(name,'reconcile_operation');
      calls.push(args.requestId);
      return ops.reconcile_operation(args);
    };
    const read=async(name,args)=>JSON.parse(JSON.stringify(safe(await rawRead(name,args),api,name)));
    const call=(name,args)=>name==='set_mods_enabled'?ops.set_mods_enabled(args):read(name,args);
    forward.completion=await runPlan(forward.reviewed.plan,{apply:true,journal,call,signal:controller.signal});
    forward.history=await inspectPlan(forward.reviewed.planId,{journal,call});
    assert.deepEqual(changes,[false]);
    const restore=previewInterruptedUpdate(forward);
    calls.length=0;
    const {snapshot,receipts}=await captureInterruptedReceipts(read,forward);
    assert.deepEqual(snapshot,after);
    assert.deepEqual(calls,[first.requestId,second.requestId,restore.plan.steps[0].requestId]);
    await pause();
    const stoppedProof=recapture('stopped');
    const check={forward,priorProof,stoppedProof,receipts};
    const review=(mode,input)=>reviewOwnerInput([mode,digest(input)],[Buffer.from(JSON.stringify(input))]);
    const proposal=await review('interrupted-check',check);
    assert.deepEqual(proposal.plan,restore.plan);
    assert.equal(proposal.retryAllowed,false);
    for(const mutate of [
      y=>y.receipts.rows[1].response.attempt=receipts.rows[0].response.attempt,
      y=>y.receipts.rows[2].response.interlock={},
      y=>y.receipts.rows.reverse(),
      y=>y.receipts.rows[0].response.enabledFlags[0].enabled=true,
      y=>y.stoppedProof=y.priorProof,
      y=>y.stoppedProof.disk.settings[0].sha256=digest('other'),
      y=>y.stoppedProof.trees.owners[1].files[0].sha256=digest('other'),
      y=>y.forward.history.journalState='running',
    ]){
      const changed=structuredClone(check);
      mutate(changed);
      await assert.rejects(review('interrupted-check',changed),/OWNER_/);
    }
    await pause();
    const completion=await runPlan(proposal.plan,{apply:true,journal,call});
    assert.equal(completion.status,'completed');
    assert.deepEqual(changes,[false,true]);
    assert.deepEqual(flags,before.state.raw.profiles.find(p=>p.id===profileId).modState);
    const {snapshot:restoredNow,receipts:finalReceipts}=await captureInterruptedReceipts(read,forward);
    await pause();
    const restoredProof=recapture('returned');
    const final={check,proposal,restored:restoredNow,restoredProof,receipts:finalReceipts};
    const dev=state.persistent.profiles.dev.modState['Old 0'];
    await assert.rejects(captureInterruptedReceipts(async(name,args)=>{
      if(name==='reconcile_operation')dev.enabled=false;
      return read(name,args);
    },forward),/OWNER_DEPLOY_STATE/);
    const drifted=await captureInterruptedReceipts(read,forward);
    await assert.rejects(review('interrupted-restored',{...final,receipts:drifted.receipts}),/OWNER_DEPLOY_CAPTURE/);
    dev.enabled=true;
    await assert.rejects(captureInterruptedReceipts(async(name,args)=>{
      if(name==='health')return {...c,protocol:'vortex-agent/1',profileId:'other'};
      return read(name,args);
    },forward),/OWNER_DEPLOY_CONTEXT/);
    assert.equal((await review('interrupted-restored',final)).status,'evidence_matched');
    for(const mutate of [
      y=>y.proposal.plan.steps[0].modIds=['Other'],
      y=>y.receipts.rows[0].response.enabledFlags[0].requestedFlagObserved=true,
      y=>y.receipts.rows[1].response.incompleteCompletionObserved=true,
      y=>y.receipts.rows[2].response.failure={},
      y=>y.receipts.stateSHA256=digest('other'),
      y=>y.receipts.lifecycleSHA256=digest('other'),
      y=>y.receipts.observedAtUTC=y.check.receipts.observedAtUTC,
      y=>y.restored=y.check.forward.after,
      y=>y.restoredProof.disk.records[0].sha256=digest('other'),
      y=>y.restoredProof=y.check.stoppedProof,
    ]){
      const changed=structuredClone(final);
      mutate(changed);
      await assert.rejects(review('interrupted-restored',changed),/OWNER_/);
    }
    // A second independent plan on the restored baseline. Cancellation
    // occurs *after* the final invocation and both receipts must survive.
    const {captureParkedReceipts}=await import('./owner-deployed-rollback.mjs');
    const cancel=new AbortController();
    const switched=createOperations(api,{setModsEnabled:async(_,id,mods,enabled)=>{
      assert.equal(id,profileId);
      assert.equal(mods.length,1);
      const [mod]=mods;
      assert.ok(['New 0','Old 0'].includes(mod));
      flags[mod]={enabled};
      if(mod==='New 0' && enabled)cancel.abort();
    }},selectors,{receipts:path.join(root,'parked-receipts'),stopped:()=>{}});
    const {readDeploymentAutomation}=await import('./deployment-automation.cjs');
    state.persistent.deployment={needToDeploy:{[gameId]:true}};
    state.session={base:{toolsRunning:{},activity:{}},notifications:{dialogs:[]},collections:{}};
    const parkedRead=async(name,args)=>{
      if(name==='read_deployment_automation')return safe(readDeploymentAutomation(api,selectors,{},args),api,name);
      if(name==='reconcile_operation')return JSON.parse(JSON.stringify(safe(await switched.reconcile_operation(args),api,name)));
      return read(name,args);
    };
    const invoke=(name,args)=>name==='set_mods_enabled'?switched.set_mods_enabled(args):parkedRead(name,args);
    const parked={before:restoredNow,pairs,requestPrefix:'parked-001',after:x.after};
    parked.reviewed=previewOwnerUpdate(parked);
    await pause();
    parked.completion=await runPlan(parked.reviewed.plan,{apply:true,journal,call:invoke,signal:cancel.signal});
    parked.history=await inspectPlan(parked.reviewed.planId,{journal,call:invoke});
    assert.equal(parked.completion.code,'PLAN_CANCELLED');
    assert.equal(parked.history.status,'completed');
    assert.equal(parked.history.journalState,'stopped');
    state.session.collections.activeSession='busy';
    await assert.rejects(captureParkedReceipts(parkedRead,parked),/OWNER_DEPLOY_AUTOMATION/);
    delete state.session.collections.activeSession;
    state.session.notifications.dialogs.push({id:'busy'});
    await assert.rejects(captureParkedReceipts(parkedRead,parked),/OWNER_DEPLOY_AUTOMATION/);
    state.session.notifications.dialogs.pop();
    await assert.rejects(captureParkedReceipts(async(name,args)=>{
      if(name==='reconcile_operation')state.persistent.deployment.needToDeploy[gameId]=false;
      return parkedRead(name,args);
    },parked),/OWNER_DEPLOY_AUTOMATION/);
    state.persistent.deployment.needToDeploy[gameId]=true;
    const captured=await captureParkedReceipts(parkedRead,parked);
    assert.deepEqual(captured.snapshot,parked.after);
    assert.deepEqual(captured.receipts.rows.map(r=>r.requestId),['disable','enable','deploy','undo-disable','undo-enable',
      'undo-deploy'].map(id=>parked.requestPrefix+'-'+id));
    await pause();
    const packet={forward:parked,priorProof:restoredProof,parkedProof:recapture('parked'),receipts:captured.receipts};
    const undo=await review('parked-check',packet);
    assert.equal(undo.plan.deploy,null);
    assert.equal(undo.deploymentAuthorized,false);
    for(const mutate of [
      y=>y.forward.history.journalState='completed',
      y=>y.forward.completion.invocationAttempted=false,
      y=>y.forward.history.steps[1].remoteChecked=false,
      y=>y.receipts.rows[2].response.attempt={},
      y=>y.receipts.rows[3].response.failure={},
      y=>y.receipts.rows[4].response.interlock={},
      y=>y.receipts.rows[5].requestId='wrong',
      y=>y.receipts.automation.pendingDeployment=false,
      y=>y.parkedProof=y.priorProof,
      y=>y.parkedProof.trees.owners[1].files[0].sha256=digest('other'),
    ]){
      const changed=structuredClone(packet);
      mutate(changed);
      await assert.rejects(review('parked-check',changed),/OWNER_/);
    }
    await pause();
    const completedUndo=await runPlan(undo.plan,{apply:true,journal,call:invoke});
    const undoHistory=await inspectPlan(undo.planId,{journal,call:invoke});
    assert.equal(undoHistory.journalState,'completed');
    const back=await captureParkedReceipts(parkedRead,parked);
    await pause();
    const done={check:packet,proposal:undo,completion:completedUndo,history:undoHistory,restored:back.snapshot,
      receipts:back.receipts,restoredProof:recapture('parked-returned')};
    const result=await review('parked-restored',done);
    assert.equal(result.status,'evidence_matched');
    assert.equal(result.pendingDeployment,true);
    assert.equal(result.retryAllowed,false);
    for(const mutate of [
      y=>y.history.journalAdvanced=true,
      y=>y.receipts.rows[0].response.completion.at=y.receipts.atUTC,
      y=>y.receipts.rows[1].response.enabledFlags[0].requestedFlagObserved=true,
      y=>y.receipts.rows[2].response.interlock={},
      y=>y.receipts.rows[3].response.failure={},
      y=>y.receipts.rows[4].response.enabledFlags[0].enabled=false,
      y=>y.receipts.rows[5].response.completion={},
      y=>y.restored.deploymentManifestSHA256=digest('changed'),
      y=>y.restoredProof.disk.settings[0].sha256=digest('other'),
      y=>y.restoredProof=y.check.parkedProof,
      y=>y.receipts.automation.enabled=true,
    ]){
      const changed=structuredClone(done);
      mutate(changed);
      await assert.rejects(review('parked-restored',changed),/OWNER_/);
    }
    // Cancel during the first inverse action, after a fresh ordinary switch.
    const {captureStoppedUndoReceipts}=await import('./owner-deployed-rollback.mjs');
    const flow={before:back.snapshot,pairs,requestPrefix:'z'.repeat(60),after:x.after};
    flow.reviewed=previewOwnerUpdate(flow);
    await pause();
    flow.completion=await runPlan(flow.reviewed.plan,{apply:true,journal,call:invoke});
    flow.history=await inspectPlan(flow.reviewed.planId,{journal,call:invoke});
    const observed=await captureParkedReceipts(parkedRead,flow);
    assert.deepEqual(observed.snapshot,flow.after);
    await pause();
    const baseline={forward:flow,priorProof:done.restoredProof,parkedProof:recapture('again'),receipts:observed.receipts};
    const inverse=await review('parked-check',baseline);
    const stopUndo=new AbortController();
    await pause();
    const partial=await runPlan(inverse.plan,{apply:true,journal,signal:stopUndo.signal,call:async(name,args)=>{
      const result=await invoke(name,args);
      if(name==='set_mods_enabled')stopUndo.abort();
      return result;
    }});
    const partialHistory=await inspectPlan(inverse.planId,{journal,call:invoke});
    assert.equal(partial.code,'PLAN_CANCELLED');
    assert.equal(partial.completed.length,1);
    assert.deepEqual([flags['Old 0'].enabled,flags['New 0'].enabled],[false,false]);
    const bothOff=await captureStoppedUndoReceipts(parkedRead,baseline);
    await pause();
    const stop={check:baseline,proposal:inverse,completion:partial,history:partialHistory,stopped:bothOff.snapshot,
      stoppedProof:recapture('both-disabled'),receipts:bothOff.receipts};
    const {previewStoppedUndo}=await import('./owner-update-plan.mjs');
    const foreign=structuredClone(inverse);
    foreign.plan.steps[1].modIds=['Shared'];
    assert.throws(()=>previewStoppedUndo(flow,foreign,partial,partialHistory,stop.stopped),/OWNER_UPDATE_REVIEW/);
    const recovery=await review('undo-stopped',stop);
    assert.deepEqual(recovery.plan.steps,[{operation:'set_mods_enabled',enabled:true,modIds:['Old 0'],
      requestId:flow.requestPrefix+'-recover'}]);
    assert.equal(recovery.plan.deploy,null);
    assert.equal(recovery.deploymentAuthorized,false);
    for(const mutate of [
      y=>y.history.steps[1].state='uncertain',
      y=>y.history.journalState='running',
      y=>y.completion.invocationAttempted=true,
      y=>y.receipts.rows[0].response.enabledFlags[0].enabled=true,
      y=>y.receipts.rows[1].response.completion.at=y.receipts.atUTC,
      y=>y.receipts.rows[2].response.attempt={},
      y=>y.receipts.rows[3].response.failure={},
      y=>y.receipts.rows[4].response.interlock={},
      y=>y.receipts.rows[5].response.completion={},
      y=>y.receipts.rows[6].response.attempt={},
      y=>y.receipts.rows[6].requestId='wrong',
      y=>y.stoppedProof=y.check.parkedProof,
      y=>y.stoppedProof.disk.settings[0].sha256=digest('other'),
      y=>y.stopped=y.check.forward.after,
    ]){
      const changed=structuredClone(stop);
      mutate(changed);
      await assert.rejects(review('undo-stopped',changed),/OWNER_/);
    }
    await pause();
    const repaired=await runPlan(recovery.plan,{apply:true,journal,call:invoke});
    const repairedHistory=await inspectPlan(recovery.planId,{journal,call:invoke});
    const oldOn=await captureStoppedUndoReceipts(parkedRead,baseline);
    await pause();
    const recovered={stop,recovery,completion:repaired,history:repairedHistory,restored:oldOn.snapshot,
      restoredProof:recapture('old-enabled'),receipts:oldOn.receipts};
    assert.deepEqual([flags['Old 0'].enabled,flags['New 0'].enabled],[true,false]);
    const evidence=await review('undo-recovered',recovered);
    assert.equal(evidence.status,'evidence_matched');
    assert.equal(evidence.pendingDeployment,true);
    for(const mutate of [
      y=>y.recovery.plan.steps[0].modIds=['New 0'],
      y=>y.history.journalAdvanced=true,
      y=>y.receipts.rows[0].response.enabledFlags[0].requestedFlagObserved=true,
      y=>y.receipts.rows[3].response.completion.at=y.receipts.atUTC,
      y=>y.receipts.rows[4].response.attempt={},
      y=>y.receipts.rows[6].response.failure={},
      y=>y.restoredProof=y.stop.stoppedProof,
      y=>y.receipts.automation.pendingDeployment=false,
    ]){
      const changed=structuredClone(recovered);
      mutate(changed);
      await assert.rejects(review('undo-recovered',changed),/OWNER_/);
    }

    // A disabled sibling of the old owner is active only in DEV. Use the
    // real plan executor and adapter guard with modeled Redux flag writes.
    const {prepareSwitchScope,verifyRestoredSelection}=await import('./owner-update-plan.mjs');
    const {prepareSwitchSelection}=await import('./owner-conflict-review.mjs');
    const {mods}=state.persistent;
    const gameMods=mods[gameId];
    sharedOriginal({mods:gameMods,profiles:state.persistent.profiles,modIds:[]});
    const devBefore=structuredClone(state.persistent.profiles.dev);
    const protectedMods=structuredClone(gameMods);
    const variantView=async()=>{
      const state=await read('read_collection_release_state',{gameId,profileId});
      const stateSHA256=digest(state);
      const scope=prepareSwitchScope({state,stateSHA256,pairs});
      const lifecycle=await read('read_mod_lifecycle',scope.arguments);
      return {state,stateSHA256,lifecycle,context:c,deploymentManifestSHA256:pin};
    };
    variant={before:await variantView(),pairs,requestPrefix:'variant-001'};
    {
      const {selection,selectionSHA256}=prepareSwitchSelection(variant);
      const dormant='Legacy Variant';
      assert.deepEqual(selection.directories,[...dirs,dormant,'Shared']);
      const folder=path.join(c.stagingPath,dormant);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder,rel),'DEV variant');
      fs.writeFileSync(path.join(folder,'dev-only.archive'),'Only in DEV');
      const variantDisk=recapture('variant');
      const captureVariant=()=>captureSwitchReview({...variant,...variantDisk},{
        context:c,directories:selection.directories,selectionSHA256,diskSHA256:digest(variantDisk.disk)});
      const captured=captureVariant();
      assert.equal(captured.review.status,'review_required');
      assert.equal(captured.review.projectedOwners,2);
      assert.equal(captured.review.destinations.count,0);
      variant.priorProof=captured.priorProof;
      assert.equal(variant.priorProof.trees.owners.length,3);
      const partial=structuredClone(captured.packet);
      partial.proof.trees.owners.splice(2,1);
      assert.throws(()=>previewSwitchConflicts(partial),/OWNER_DEPLOY_/);
    }
    variant.reviewed=previewOwnerUpdate(variant);
    variant.completion=await runPlan(variant.reviewed.plan,{apply:true,journal,call:invoke});
    variant.after=await variantView();
    assert.equal(variant.completion.status,'completed');
    assert.deepEqual(state.persistent.profiles.dev,devBefore);
    variant.receipts=makeReceipts(variant.reviewed.plan,variant.requestPrefix);
    const reverse=previewOwnerRollback(variant);
    const reversed=await runPlan(reverse.plan,{apply:true,journal,call:invoke});
    assert.equal(reversed.status,'completed');
    verifyRestoredSelection(variant.after,await variantView(),pairs);
    assert.deepEqual(gameMods,protectedMods);
    assert.deepEqual(state.persistent.profiles.dev,devBefore);
    assert.equal(Object.hasOwn(flags,'legacy'),false);
  }
  x.receipts=makeReceipts(x.reviewed.plan,x.requestPrefix);
  fs.unlinkSync(game);
  x.currentProof=capture(1);
  x.deployed={...structuredClone(x.after),deploymentManifestSHA256:x.currentProof.disk.manifestSHA256};
  variant.deployed={...structuredClone(variant.after),deploymentManifestSHA256:x.currentProof.disk.manifestSHA256};
  const deployedVariant=()=>previewDeployedRollback({...variant,currentProof:{...x.currentProof,
    trees:captureOwnerTrees(c,[...dirs,'Legacy Variant'],variant.deployed.deploymentManifestSHA256)}});
  assert.equal(deployedVariant().deploymentAuthorized,false);
  const devFile=path.join(c.stagingPath,'Legacy Variant',rel);
  const alias=path.join(root,'unrelated-link');
  fs.linkSync(devFile,alias);
  assert.throws(deployedVariant,/OWNER_DEPLOY_FILE/);
  fs.unlinkSync(alias);
  assert.throws(deployedVariant,/OWNER_DEPLOY_DRIFT/);
  fs.writeFileSync(devFile,'DEV changed');
  assert.throws(deployedVariant,/OWNER_DEPLOY_DRIFT/);
  const proposed=previewDeployedRollback(x);
  assert.equal(proposed.deploymentAuthorized,false);
  assert.equal(proposed.plan.deploy,null);
  assert.equal(proposed.deploymentManifestSHA256,x.deployed.deploymentManifestSHA256);
  assert.deepEqual(proposed.plan.steps.map(s=>s.modIds),[['New 0'],['Old 0']]);
  assert.deepEqual(await reviewOwnerInput(['deployed',digest(x)],[Buffer.from(JSON.stringify(x))]),proposed);
  const {captureDeployedReceipts}=await import('./owner-deployed-rollback.mjs');
  const flagPlan={...base,reviewed:x.reviewed,completion:x.completion,after:x.after};
  const {createOperations}=await import('./guard.cjs');
  const journalDir=path.join(root,'deployment-receipts');
  fs.mkdirSync(journalDir);
  function seed(rows){
    for(const row of rows) for(const key of ['attempt','completion'])
      fs.writeFileSync(path.join(journalDir,row.attempt.requestId+'.'+key+'.json'),JSON.stringify(row[key]),{flag:'wx'});
  }
  seed(x.receipts);
  const observe=(view,pending=false)=>async(name,args)=>{
    if(name==='health')return {...c,protocol:'vortex-agent/1'};
    if(name==='read_deployment_automation')return {gameId,profileId,enabled:false,pendingDeployment:pending,
      idle:true,globalSetting:true,nativeEffects:false};
    if(name==='read_collection_release_state')return view.state;
    if(name==='read_mod_lifecycle'){
      assert.equal(args.expectedStateSHA256,view.stateSHA256);
      return view.lifecycle;
    }
    assert.equal(name,'reconcile_operation');
    const {mods,profiles}=view.state.raw;
    const index=rows=>Object.fromEntries(rows.map(row=>[row.id,row]));
    const state={persistent:{profiles:index(profiles),mods:{[gameId]:index(mods)},deployment:{needToDeploy:{[gameId]:pending}}}};
    return createOperations({getState:()=>state},{},{},{receipts:journalDir}).reconcile_operation(args);
  };
  const joined=(mode,input)=>reviewOwnerInput([mode,digest(input)],[Buffer.from(JSON.stringify(input))]);
  const firstRead=observe(x.deployed);
  await assert.rejects(captureDeployedReceipts(observe(x.deployed,true),flagPlan,x.deployed.deploymentManifestSHA256),/AUTOMATION/);
  await assert.rejects(captureDeployedReceipts(firstRead,flagPlan),/MANIFEST/);
  await assert.rejects(captureDeployedReceipts(firstRead,flagPlan,pin),/MANIFEST/);
  const deployedCapture=await captureDeployedReceipts(firstRead,flagPlan,x.deployed.deploymentManifestSHA256);
  assert.deepEqual(deployedCapture.snapshot,x.deployed);
  const pre={forward:flagPlan,priorProof:x.priorProof,currentProof:recapture('postdeploy',x.currentProof),capture:deployedCapture};
  const undoProposal=await joined('deployed-check',pre);
  assert.equal(undoProposal.deploymentAuthorized,false);
  assert.deepEqual(undoProposal.plan,proposed.plan);
  for(const change of [
    p=>p.forward.completion.journalIssue='PLAN_JOURNAL_ERROR',
    p=>p.forward.completion.code='PLAN_CANCELLED',
    p=>p.priorProof.trees.atUTC='2000-01-01T00:00:00.000Z',
    p=>p.currentProof.trees.atUTC=p.capture.receipts.rows[2].response.completion.at,
    p=>p.capture.receipts.rows[3].response.attempt={},
    p=>p.capture.receipts.rows[4].response.interlock={},
    p=>p.capture.receipts.rows[5].response.failure={},
    p=>p.capture.receipts.rows.reverse(),
    p=>p.capture.receipts.automation.pendingDeployment=true,
    p=>p.capture.receipts.observedAtUTC='2000-01-01T00:00:00.000Z',
    p=>p.capture.snapshot.lifecycle.mods.pop(),
    p=>p.capture.snapshot.deploymentManifestSHA256=pin,
  ]){
    const changed=structuredClone(pre); change(changed);
    await assert.rejects(joined('deployed-check',changed),/OWNER_/);
  }
  const receipts=makeReceipts(proposed.plan,x.requestPrefix+'-undo');
  fs.unlinkSync(game);
  const restoredProof=capture(2);
  const restored=fixture(1,z=>{addExternal(z);z.modState['New 0']={enabled:false};}).before;
  restored.context=c;
  restored.deploymentManifestSHA256=restoredProof.disk.manifestSHA256;
  seed(receipts);
  const lastRead=observe(restored);
  const returned=await captureDeployedReceipts(lastRead,flagPlan,restored.deploymentManifestSHA256);
  const post={check:pre,proposal:undoProposal,capture:returned,restoredProof:recapture('postrestore',restoredProof)};
  assert.equal((await joined('redeployed-check',post)).status,'evidence_matched');
  for(const change of [
    p=>p.capture.receipts.rows[0].response.enabledFlags[0].enabled=false,
    p=>p.capture.receipts.rows[2].response.attempt.at='2000-01-01T00:00:00.000Z',
    p=>p.capture.receipts.rows[3].response.completion=null,
    p=>p.capture.receipts.rows[5].response.deployment.needToDeploy=true,
    p=>p.capture.receipts.automation.idle=false,
    p=>p.proposal.proofSHA256=digest('other'),
    p=>p.restoredProof=p.check.currentProof,
  ]){
    const changed=structuredClone(post); change(changed);
    await assert.rejects(joined('redeployed-check',changed),/OWNER_/);
  }
  const check={forward:x,proposal:proposed,restored,restoredProof,receipts};
  const read=y=>reviewOwnerInput(['restored',digest(y)],[Buffer.from(JSON.stringify(y))]);
  assert.equal((await read(check)).status,'evidence_matched');
  for(const mutate of [
    y=>y.receipts=y.forward.receipts,
    y=>y.restoredProof.disk.records[0].links=1,
    y=>y.restoredProof.trees.owners[1].files[0].sha256=digest('other'),
    y=>y.restored.state.raw.profiles[1].recordSHA256=digest('other'),
    y=>y.proposal.plan.steps[0].enabled=true,
  ]) {
    const bad=structuredClone(check); mutate(bad);
    await assert.rejects(read(bad),/OWNER_/);
  }
  for(const edit of [
    y=>y.currentProof.trees.owners[0].files[0].sha256=digest('other'),
    y=>y.currentProof.trees.owners[1].files[0].links=1,
    y=>y.currentProof.disk.settings=[],
    y=>y.receipts[0].interlockCleared=true,
    y=>y.currentProof.sourceText+=' ',
    y=>{
      const proof=y.currentProof;
      const source=JSON.parse(proof.sourceText);
      source.preferenceCandidates.push(source.preferenceCandidates[0]);
      proof.sourceText=JSON.stringify(source);proof.disk.sourceProofSHA256=hash(proof.sourceText);
    },
    y=>{
      const proof=y.currentProof;
      proof.manifestText=proof.manifestText.replace('Shared','Absent');
      proof.disk.records[1].stage=proof.disk.records[1].stage.replace('Shared','Absent');
      proof.disk.manifestSHA256=proof.trees.manifestSHA256=y.deployed.deploymentManifestSHA256=hash(proof.manifestText);
      proof.sourceText=JSON.stringify({...JSON.parse(proof.sourceText),manifestSHA256:proof.disk.manifestSHA256});
      proof.disk.sourceProofSHA256=hash(proof.sourceText);
    },
    y=>y.currentProof.trees.atUTC='2099-01-01T00:00:00.000Z',
    y=>{y.priorProof.disk.preferenceDiscovery.files=[];y.currentProof.disk.preferenceDiscovery.files=[];},
    y=>{
      const proof=y.currentProof;
      proof.sourceText=JSON.stringify({...JSON.parse(proof.sourceText),excludedLogLinks:[{path:'x'}]});
      proof.disk.sourceProofSHA256=hash(proof.sourceText);
    },
    y=>{y.currentProof.disk.settings=[];y.priorProof.disk.settings=[];},
    y=>y.currentProof.disk.records[0].stage=y.priorProof.disk.records[0].stage,
    y=>y.currentProof.manifestText+=' ',
    y=>y.receipts[0].enabledFlags[0].enabled=true,
    y=>y.receipts[2].deployment.needToDeploy=true,
    y=>y.receipts[1].attempt.parameters.modIds=['Other'],
    y=>y.receipts[0].interlock={},
    y=>y.currentProof.disk.observedAtUTC='2000-01-01T00:00:00.000Z',
    y=>y.deployed.state.profileId='other',
  ]) {
    const bad=structuredClone(x);edit(bad);
    assert.throws(()=>previewDeployedRollback(bad),/OWNER_DEPLOY/);
  }
});

test('missing finished record compares exact captures without inferring quarantine or retrying', async () => {
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const {before:{state}}=fixture();
  const afterState=structuredClone(state);
  const {id:downloadId,recordSHA256}=afterState.raw.downloads.shift();
  afterState.raw.gameDownloads--;
  function packet(state,second) {
    const atUTC=new Date(second*1000).toISOString();
    const disk={schema:'root-current-physical-ledger/1',health:context,manifestSHA256:digest('manifest'),
      records:[{game:'F:\\Game\\file',stage:'F:\\Mods\\mod\\file',nodeId:'1:10',generation:'1:10:4:2:1:1',
        links:2,bytes:4,sha256:digest('file')}],atUTC,settings:[],noManagedWrites:true,effectsAllowed:false,
      preferenceDiscovery:{schema:'read-capture-preference-discovery/1',files:[]}};
    return [{schema:'collection-release-state-and-disk/1',context,state,nativeEffects:false,atUTC,
      disk:{manifestSHA256:disk.manifestSHA256}},disk];
  }
  const [before,beforeDisk]=packet(state,1),[after,afterDisk]=packet(afterState,2);
  const input={before,after,beforeDisk,afterDisk,downloadId};
  function inspect(x,recompute=true) {
    if(recompute) for(const key of ['before','after']) {
      x[key].stateSHA256=digest(x[key].state);
      x[key].disk.sha256=createHash('sha256').update(JSON.stringify(x[key+'Disk'],null,2)+'\n').digest('hex');
    }
    return reviewOwnerInput(['missing-download',digest(x)],[Buffer.from(JSON.stringify(x))]);
  }
  assert.deepEqual(await inspect(input),{status:'held',code:'OWNER_MISSING_FINISHED_RECORD',downloadId,
    recordSHA256,manifestSHA256:beforeDisk.manifestSHA256,matchingLedgerRows:1,otherGameReferences:'unknown',targetGameArchiveIdMatches:1,
    archiveOnDisk:'unknown',cause:'unknown',nativeEffects:false,retryAllowed:false});
  for(const change of [
    x=>x.before.state.raw.downloads[0].state='started',
    x=>x.after.state.raw.downloads.pop(),
    x=>x.after.state.raw.gameDownloads++,
    x=>x.after.state.raw.mods.pop(),
    x=>x.after.state.raw.profiles[0].modState={},
    x=>x.after.state.automation.deploy=true,
    x=>x.afterDisk.records[0].sha256=digest('other'),
    x=>x.afterDisk.settings.push({}),
    x=>x.before.context.downloadPath=x.before.context.gamePath,
    x=>x.beforeDisk.records[0].generation=x.afterDisk.records[0].generation='1:10:4:2:',
    x=>x.before.state.tags=x.after.state.tags=[],
    x=>{for(const view of [x.before,x.after]) delete view.state.raw.mods[0].archiveId;},
    x=>x.afterDisk.preferenceDiscovery.files.push('new'),
    x=>x.afterDisk.atUTC=x.before.atUTC,
    x=>x.cause='quarantine',
  ]) {
    const altered=structuredClone(input);
    change(altered);
    await assert.rejects(inspect(altered),/OWNER_/);
  }
  const sha=text=>createHash('sha256').update(text).digest('hex');
  const archive={gameId,profileId,downloadId,nexusModId:1,nexusFileId:1,size:42,sha256:sha('archive'),
    format:'zip',md5:'a'.repeat(32),trackedMD5Verified:true,archiveFilesystemId:'2:9',
    archiveGenerationSHA256:sha('generation'),archiveFilenameSHA256:sha('Example.zip'),
    archiveSha256Verified:true,archivePayloadVerified:false,nativeEffects:false,installSupported:false};
  const detection={ThreatStatusID:3,ThreatStatusErrorCode:0,ActionSuccess:true,
    InitialDetectionTime:'1970-01-01T00:00:01.100Z',RemediationTime:'1970-01-01T00:00:01.210Z',
    Resources:['file:_D:\\Downloads\\Example.zip']};
  afterDisk.observedAtUTC='1970-01-01T00:00:01.8000000Z';
  await inspect(input);
  const evidence={...input,archive,detection};
  const correlate=x=>reviewOwnerInput(['missing-download-defender',digest(x)],[Buffer.from(JSON.stringify(x))]);
  const result=await correlate(evidence);
  assert.deepEqual(result,{...await inspect(input),defender:{status:'quarantined_at_archive_path',
    remediationUTC:detection.RemediationTime,fileGenerationMatched:false,reviewedArchiveSHA256:archive.sha256,detectionSHA256:digest(detection)}});
  for (const change of [
    ...['COM0.zip','LPT0 .zip','x'.repeat(194)+'.zip'].map(name=>x=>{
      x.archive.archiveFilenameSHA256=sha(name);
      x.detection.Resources[0]='file:_D:\\Downloads\\'+name;
    }),
    x=>x.detection.RemediationTime='1970-01-01T00:00:01.800Z',
    x=>x.detection.RemediationTime='1970-01-01T00:00:01.900Z',
    x=>x.archive.extra=true, x=>x.archive.nexusFileId++, x=>x.archive.nexusModId++,
    x=>x.archive.downloadId+='2', x=>x.archive.profileId='other', x=>x.archive.archiveFilesystemId='1:9',
    x=>x.archive.archiveFilesystemId='2:4', x=>x.archive.archiveSha256Verified=false,
    x=>x.archive.archiveFilenameSHA256=digest('other'), x=>x.archive.archiveGenerationSHA256=null,
    x=>x.archive.format='rar5', x=>x.detection.ActionSuccess=false, x=>x.detection.ThreatStatusErrorCode=1,
    x=>x.detection.ThreatStatusID=102, x=>x.detection.ThreatStatusID=4,
    x=>x.detection.Resources.push(x.detection.Resources[0]), x=>x.detection.DomainUser='secret',
    x=>x.detection.Resources[0]+=':other', x=>x.detection.Resources[0]='file:_F:\\Game\\Example.zip',
    x=>x.detection.InitialDetectionTime=x.before.atUTC, x=>x.detection.RemediationTime=x.afterDisk.atUTC,
    x=>x.detection.InitialDetectionTime='1970-01-01T00:00:01.300Z',
    x=>x.afterDisk.settings.push({}), x=>x.after.state.raw.downloads.push(x.before.state.raw.downloads[0]),
  ]) {
    const altered=structuredClone(evidence);
    change(altered);
    await assert.rejects(correlate(altered),/OWNER_/);
  }
  beforeDisk.records[0].bytes++;
  await assert.rejects(inspect(input,false),/OWNER_MISSING_DISK/);
});

function sharedOriginal(x){
  const old=x.mods['Old 0'];
  old.attributes.fileMD5='a'.repeat(32);
  x.mods.legacy={...structuredClone(old),id:'legacy',installationPath:'Legacy Variant'};
  x.modIds.push('legacy');
  x.profiles.dev.modState['Old 0'].enabled=false;
  x.profiles.dev.modState.legacy={enabled:true};
}

test('switch scope joins disabled variants from a shared archive without targeting the DEV owner',async()=>{
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const input=fixture(1,sharedOriginal);
  const {state,stateSHA256}=input.before;
  const scope={state,stateSHA256,pairs:input.pairs};
  const read=x=>reviewOwnerInput(['switch-scope',digest(x)],[Buffer.from(JSON.stringify(x))]);
  const result=await read(scope);
  assert.deepEqual(result.arguments,{gameId,modIds:['Old 0','New 0','legacy'],expectedStateSHA256:stateSHA256});
  assert.equal(result.nativeEffects,false);
  assert.equal(result.flagsAuthorized,false);
  assert.equal(result.additionalOwners,1);
  assert.equal(result.status,'review_required');
  const reviewed=previewOwnerUpdate(input);
  const completion={...completed(1).completion,planId:reviewed.planId};
  const inverse=previewOwnerRollback({...input,reviewed,completion});
  assert.deepEqual(reviewed.plan.steps.map(s=>s.modIds),[['Old 0'],['New 0']]);
  assert.deepEqual(inverse.plan.steps.map(s=>s.modIds),[['New 0'],['Old 0']]);
  for(const change of [
    x=>x.stateSHA256=digest('other'),
    x=>x.pairs[0].nextId='legacy',
    x=>x.pairs.push(x.pairs[0]),
    x=>x.pairs[0].priorId='unknown',
  ]){
    const changed=structuredClone(scope);
    change(changed);
    await assert.rejects(read(changed),/OWNER_UPDATE_/);
  }
  const drift=structuredClone(input);
  drift.after.lifecycle.mods.at(-1).profiles.pop();
  assert.throws(()=>previewOwnerRollback({...drift,reviewed,completion}),/OWNER_UPDATE_/);
});

test('shared originals require complete native references, consistent identities and separate staging',()=>{
  for(const change of [
    x=>x.modIds.pop(),
    x=>x.mods.legacy.attributes.fileMD5='b'.repeat(32),
    x=>delete x.mods.legacy.attributes.fileMD5,
    x=>x.mods.legacy.attributes.modId++,
    x=>x.mods.legacy.attributes.fileId++,
    x=>x.mods.legacy.installationPath='new 0',
    x=>x.mods.legacy.type='collection',
    x=>x.mods.legacy.fileOverrides=['file'],
    x=>x.modState.legacy={enabled:true},
    x=>x.profiles.dev.pendingRemove=true,
    x=>x.native.persistent.mods.other={foreign:{archiveId:'archive-1'}},
    x=>x.mods.legacy.archiveId='ARCHIVE-1',
    x=>{
      x.mods.consumer={id:'consumer',state:'installed',type:'collection',rules:[{type:'requires',reference:{id:'legacy'}}]};
      x.modState.consumer={enabled:true};
    },
  ]){
    const input=fixture(1,x=>{sharedOriginal(x);change(x);});
    assert.throws(()=>previewOwnerUpdate(input),/OWNER_UPDATE_/);
  }
  for(const change of [
    rows=>rows[0].archiveReferences.pop(),
    rows=>rows.at(-1).archiveReferences[1].modId='Old 0',
    rows=>rows.at(-1).profiles.pop(),
    rows=>rows.at(-1).activeEnabled=true,
  ]){
    const input=structuredClone(fixture(1,sharedOriginal));
    change(input.before.lifecycle.mods);
    assert.throws(()=>previewOwnerUpdate(input),/OWNER_UPDATE_/);
  }
});

test('switch scope rejects case aliases and never truncates the native twenty-owner limit',async()=>{
  const {prepareSwitchScope}=await import('./owner-update-plan.mjs');
  const names=['\u0130','i\u0307'];
  const collision=fixture(1,({mods,modIds,pairs,modState})=>{
    for(const [i,name] of names.entries()){
      const old=modIds[i];
      mods[name]={...mods[old],id:name,installationPath:old};
      delete mods[old];
      modIds[i]=name;
    }
    delete modState['Old 0'];
    modState[names[0]]={enabled:true};
    pairs[0]={priorId:names[0],nextId:names[1]};
  });
  assert.throws(()=>previewOwnerUpdate(collision),/OWNER_UPDATE_(PAIR|AMBIGUOUS_ID)/);
  const x=fixture(9,z=>{
    sharedOriginal(z);
    z.mods.second={...z.mods.legacy,id:'second',installationPath:'second'};
    z.modIds.push('second');
  });
  const input={state:x.before.state,stateSHA256:x.before.stateSHA256,pairs:x.pairs};
  assert.equal(prepareSwitchScope(input).arguments.modIds.length,20);
  assert.equal(previewOwnerUpdate(x).plan.steps[0].modIds.length,9);
  const row=input.state.raw.mods.find(m=>m.id==='legacy');
  input.state.raw.mods.push({...row,id:'third',installationPath:'third'});
  input.stateSHA256=digest(input.state);
  assert.throws(()=>prepareSwitchScope(input),/OWNER_UPDATE_TARGETS/);
});
