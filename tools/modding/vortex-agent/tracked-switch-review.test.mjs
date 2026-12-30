import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import {join,win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';
import {guardedPreview} from './owner-switch.cjs';
import {previewSwitchConflicts} from './owner-conflict-review.mjs';
import {jinguji,ddr} from './tracked-update-fixture.mjs';
import {safe} from './serialization.cjs';
import {fixture,generation} from './tracked-window-fixture.mjs';
import {encodeSwitchRecovery} from './tracked-switch-review.mjs';
import {row as loader,record,caches} from './tracked-input-loader-fixture.mjs';
import {updateRequestSHA256,updateSchema} from './tracked-update-212.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const cli=fileURLToPath(new URL('./tracked-switch-review.mjs',import.meta.url));
const gameId='cyberpunk2077',profileId='profile-test',requestPrefix='chain-01';
const context={gameId,profileId,gamePath:'D:\\Synthetic\\Game',stagingPath:'D:\\Synthetic\\Stage',
  downloadPath:'D:\\Synthetic\\Downloads',filesystemIds:{gamePath:'763:10',stagingPath:'763:11',downloadPath:'763:12'}};
const atUTC='2026-01-02T00:00:00.000Z';
const rar=jinguji();
const decoderSHA256='9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9';
function inputLoader(){
  const {size,version,md5,nexusModId,nexusFileId}=loader.selection;
  const payloadText=JSON.stringify({packages:[{nexusModId,nexusFileId,archiveSHA256:loader.archiveSHA256,
    archiveBytes:size,archiveMD5:md5,version,files:[...caches,...loader.files]}]});
  return {kind:'zip',payloadText,packages:[{modId:nexusModId,fileId:nexusFileId,downloadId:'exact-loader',
    archiveFilename:'Input Loader.zip',format:'zip',version,bytes:size,sha256:loader.archiveSHA256,md5,
    manifestSHA256:hash(payloadText),requestId:'download-loader'}]};
}
function zip(i){
  const files=[{path:'r6/scripts/owner'+i+'.reds',bytes:3,sha256:hash('new'+i)}];
  const p={modId:101+i,fileId:997+i,downloadId:'download-'+i,archiveFilename:'Owner '+i+'.zip',format:'zip',
    version:'2.0',bytes:100+i,sha256:hash('zip'+i),md5:hash('md5'+i).slice(0,32),requestId:'download-'+i};
  const payloadText=JSON.stringify({packages:[{nexusModId:p.modId,nexusFileId:p.fileId,archiveSHA256:p.sha256,
    archiveBytes:p.bytes,archiveMD5:p.md5,version:p.version,files}]});
  return {kind:'zip',payloadText,packages:[{...p,manifestSHA256:hash(payloadText)}]};
}

function disk(owners){
  const files=[],records=[];
  for(const tree of owners)for(const f of tree.files)if(f.links===2){
    files.push({source:tree.directory,relPath:f.relativePath});
    records.push({...f,game:win32.join(context.gamePath,f.relativePath),
      stage:win32.join(context.stagingPath,tree.directory,f.relativePath)});
  }
  const manifestText=JSON.stringify({gameId,deploymentMethod:'hardlink_activator',targetPath:context.gamePath,
    stagingPath:context.stagingPath,files});
  const health=context, manifestSHA256=hash(manifestText),setting=win32.join(context.gamePath,'custom.ini');
  const sourceText=JSON.stringify({schema:'read-capture-disk-input/1',health,manifestSHA256,
    observedAtUTC:atUTC,preferenceCandidates:[setting]});
  const common={health,manifestSHA256,noManagedWrites:true,atUTC};
  return {sourceText,manifestText,disk:{...common,schema:'root-current-physical-ledger/1',effectsAllowed:false,
    observedAtUTC:atUTC,records,sourceProofSHA256:hash(sourceText),
    settings:[{path:setting,nodeId:'763:30',bytes:3,links:1,sha256:hash('ini')}],
    preferenceDiscovery:{schema:'read-capture-preference-discovery/1',files:[],excludedLogLinks:[],
      extensions:['.db','.ini','.json','.sqlite3'],roots:['bin/x64/plugins/cyber_engine_tweaks/mods','red4ext/plugins']
        .map(root=>win32.join(context.gamePath,root))}},
    trees:{...common,schema:'owner-staging-trees/1',owners}};
}

// Model native release and lifecycle projections. Only test-owned temporary
// ledgers are written. No Vortex process, active downloads or staging paths.
async function model(t,{sources=[zip(0)],late=false,edit,mutate=()=>{},local=false,update=false,stop=0,
  schema='tracked-single-window/1'}={}){
  const batch={...(update?{schema}:{}),profileId,sources};
  const {report,windows}=prepareTrackedUpdate(batch);
  const owners=[],pairs=[],files={},mods={},modState={},profiles={
    [profileId]:{id:profileId,gameId,modState},dev:{id:'dev',gameId,modState:{}}};
  const automation={deploy:false,install:false,enable:true,start:false,minimized:true};
  const api={getState:()=>({persistent:{profiles,mods:{[gameId]:mods},downloads:{files}},settings:{automation}})};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const original=()=>({state:'finished',game:[gameId]});
  const entries=windows.map((w,index)=>w.packages.map((p,i)=>{
    const priorId='Prior '+pairs.length,nextId=p.archiveFilename.slice(0,-4),archiveId='prior-'+p.fileId;
    pairs.push({priorId,nextId});
    const attrs={modId:p.modId,source:'nexus',downloadGame:gameId};
    mods[priorId]={id:priorId,archiveId,state:'installed',type:'',installationPath:priorId,
      attributes:{...attrs,fileId:p.fileId-100,version:'1.0'}};
    modState[priorId]={enabled:true};
    profiles.dev.modState[priorId]={enabled:true};
    files[archiveId]=original();
    files[p.downloadId]=original();
    const attributes={...attrs,fileId:p.fileId,fileMD5:p.md5,version:p.version};
    const spec=w.rows[i].collectionInstallSpec?{collectionInstallSpec:w.rows[i].collectionInstallSpec}:{};
    Object.assign(attributes,spec.collectionInstallSpec);
    const owner={id:nextId,archiveId:p.downloadId,state:'installed',type:'',installationPath:nextId,attributes};
    const payload=w.rows[i].files.map(({path,bytes,sha256})=>({path,bytes,sha256}));
    for(const [directory,links,shift] of [[priorId,2,3000],[nextId,1,0]]){
      const resumed=stop>0 && i>=stop;
      const base=(resumed?1:index)*10000+shift,slot=resumed?i-stop:i;
      owners.push({directory,nodeId:'763:'+(base+100+slot),files:payload.map(({path,bytes,sha256},j)=>{
        const nodeId='763:'+(base+200+slot*100+j);
        return {relativePath:path,nodeId,bytes,links,sha256:links===1?sha256:hash('prior'+path),
          generation:[nodeId,bytes,links,2,3].join(':')};
      })});
    }
    const installTime=new Date(Date.UTC(2026,0,1,0,2*index)).toISOString();
    const selection={profileId,downloadId:p.downloadId,ownerId:nextId,fileName:p.archiveFilename,
      nexusModId:p.modId,nexusFileId:p.fileId,size:p.bytes,md5:p.md5,version:p.version,installTime};
    if(update)Object.assign(attributes,{name:nextId,fileName:p.archiveFilename,fileSize:p.bytes,installTime});
    const archiveGenerationSHA256=hash('generation'+p.fileId);
    const row={selection,format:p.format,archiveSHA256:p.sha256,archiveGenerationSHA256,...spec,files:payload};
    return {owner,row:{...row,requestSHA256:digest(row)},planned:{ownerId:nextId,downloadId:p.downloadId,
      nexusModId:p.modId,nexusFileId:p.fileId,archiveName:p.archiveFilename,archiveBytes:p.bytes,
      archiveSHA256:p.sha256,archiveGenerationSHA256,manifestSHA256:p.manifestSHA256,
      occupied:false,expectedEnabled:false}};
  }));
  const reviews=[batch];
  if(stop && stop<entries[0].length){
    // Each synthetic source contains one archive. A new review changes
    // installation times, while keeping the original downloads and files.
    const child={...batch,sources:sources.slice(stop)};
    const next=prepareTrackedUpdate(child);
    reviews.push(child);
    windows.push(next.windows[0]);
    report.windows.push(next.report.windows[0]);
    const pending=structuredClone(entries[0].slice(stop));
    for(const entry of pending){
      entry.owner.attributes.installTime=entry.row.selection.installTime='2026-01-01T00:02:00.000Z';
    }
    entries.push(pending);
  }
  const proof=disk(owners),manifest=proof.disk.manifestSHA256;
  if(local){
    mods.Dev={id:'Dev',type:'',archiveId:'dev-id',state:'installed',installationPath:'Dev',
      attributes:{fileMD5:'e'.repeat(32),downloadGame:gameId}};
    files['dev-id']={state:'finished',game:[gameId],installed:{gameId,modId:'Dev'},
      urls:[],localPath:'Dev.zip',fileMD5:'e'.repeat(32),fileTime:1,size:17,received:17,
      modInfo:{source:'unknown',meta:{fileMD5:'e'.repeat(32),fileSizeBytes:17,gameId,fileVersion:'',sourceURI:'',expires:1}}};
  }
  const snapshot=(extend=local)=>{
    const state=readCollectionReleaseState(api,selectors,{gameId,profileId,...(extend?{localDownloadIds:['dev-id']}:{})});
    return {context,state,stateSHA256:digest(state),deploymentManifestSHA256:manifest};
  };
  mutate({files,mods,profiles,modState,entries,owners},-1);
  const initialStateSHA256=snapshot().stateSHA256;
  const pins=[],locations=[],locationsRaw=[];
  for(const [index,list] of entries.entries()){
    const w=report.windows[index],rows=list.map(x=>x.row);
    const routeReview={kind:w.kind,candidateAsarSHA256:w.candidateAsarSHA256,
      requestIds:windows[index].packages.map(p=>p.requestId),inputSHA256:w.requestSetSHA256,
      downloadReceiptsVerified:true,payloadFilesVerified:w.stagedFiles,installationApproved:false,nativeEffects:false};
    const projections=rows.map(({archiveSHA256})=>archiveSHA256===loader.archiveSHA256?record:null);
    routeReview.decoderSHA256=decoderSHA256;
    if(update){
      const win=windows[index];
      Object.assign(routeReview,{patchesReviewed:w.patches,manifestSHA256:w.payloadSHA256,
        ...(win.patched?{compiledFilesVerified:win.patched.rows.reduce((n,x)=>n+x.files.length,0)}:{}),
        archives:win.originals.map((files,i)=>({index:i,archiveSHA256:rows[i].archiveSHA256,
          filesVerified:files.length,bytesVerified:files.reduce((n,f)=>n+f.bytes,0),
          managedFiles:rows[i].files.length,proofSHA256:hash('proof'+i),decoderSHA256}))});
    }else if(w.kind==='plain-zip'){
      routeReview.manifestSHA256=w.payloadSHA256;
      routeReview.archives=rows.map(({archiveSHA256,files},i)=>({
        index:i,archiveSHA256,filesVerified:files.length+(projections[i]?.verifiedOnly.length??0),
        bytesVerified:projections[i]?.proof.total??files.reduce((total,x)=>total+x.bytes,0),
        managedFiles:files.length,verifiedOnly:projections[i]?.verifiedOnly??[],
        proofSHA256:projections[i]?digest(projections[i].proof):hash(archiveSHA256),decoderSHA256,
      }));
      routeReview.payloadFilesVerified=routeReview.archives.reduce((n,x)=>n+x.filesVerified,0);
    }else if(w.kind==='patched'){
      delete routeReview.decoderSHA256;
      Object.assign(routeReview,{patchesReviewed:w.patches,compiledFilesVerified:w.stagedFiles,manifestSHA256:w.payloadSHA256});
    }else routeReview.files=rows[0].files;
    const baseline={approved:false,liveTransportVerified:false,activeCollection:false,
      activity:{available:true,runningToolCount:0,modActivityCount:0,otherActivityCount:0,
        deploying:false,purging:false,deploymentPending:false},
      appVersion:{available:true,value:'2.12.0'},updater:{available:true,state:'idle'},schema:'tracked-side-by-side-window-observation/1',observedAtUTC:rows[0].selection.installTime,
      context,planned:list.map(x=>x.planned),deploymentManifestSHA256:manifest,autoDeploy:false,deploymentPending:false,
      protectedStateSHA256:snapshot().stateSHA256,routeReview,baseline:snapshot()};
    if(update){
      if(!stop)baseline.observedAtUTC=new Date(Date.parse(rows[0].selection.installTime)-1).toISOString();
      for(const row of rows){
        delete row.requestSHA256;
        row.requestSHA256=updateRequestSHA256(row,w.payloadSHA256,baseline.protectedStateSHA256,manifest);
      }
    }
    for(const planned of baseline.planned){
      planned.oldOwners=baseline.baseline.state.raw.mods
        .filter(m=>m.attributes.modId===planned.nexusModId)
        .map(m=>({modId:m.id,ruleHash:m.ruleHash,recordSHA256:m.recordSHA256}));
    }
    const interrupted=Boolean(stop && !index);
    for(const {owner} of interrupted?list.slice(0,stop):list){
      mods[owner.id]=owner;
      files[owner.archiveId].installed={gameId,modId:owner.id};
    }
    mutate({files,mods,profiles,modState,entries},index);
    const deployment=Object.fromEntries(proof.disk.records.map(({relativePath,stage,sha256,bytes,nodeId})=>[
      relativePath.toLowerCase(),{owner:win32.relative(context.stagingPath,stage).split('\\')[0],
        sha256,bytes,device:763,fileIndex:Number(nodeId.split(':')[1])},
    ]));
    const chain={index,rows,projections,baseline,deployment,after:snapshot().stateSHA256,manifest,candidate:w.candidateAsarSHA256,
      inventoryCount:Object.keys(files).length};
    if(interrupted)chain.interruption={count:stop,input:batch,after:snapshot(),records:proof.disk.records};
    const patched=w.kind==='patched';
    const result=await fixture(t,rows.length,{chain,patched,late:late===true || late===index,edit(name,r){
      if(patched && name==='LAUNCH.json')Object.assign(r,{patchedPayloadFile:windows[index].patchedPayloadFile,
        patchedPayloadSHA256:w.payloadSHA256});
      if(update && name==='LAUNCH.json')Object.assign(r,{schema:updateSchema,
        updateReviewSHA256:w.payloadSHA256,updateBaselineSHA256:baseline.protectedStateSHA256,
        ...(windows[index].patched?{patchedPayloadFile:windows[index].patched.patchedPayloadFile,
          patchedPayloadSHA256:windows[index].patched.payloadSHA256}:{}),...(local?{updateLocalDownloadIds:['dev-id']}:{})});
      if((patched||update) && r?.comparison)for(const item of r.comparison.installed){
        item.recordSHA256=snapshot().state.raw.mods.find(m=>m.id===item.ownerId).recordSHA256;
      }
      edit?.(name,r,index);
    }});
    if(update && !interrupted)await fs.writeFile(join(result.file,'..','UPDATE-REVIEW.json'),JSON.stringify(reviews[index]),{flag:'wx'});
    if(stop && index){
      const draft=prepareWindowRows(windows[index],baseline);
      if(local)draft.updateLocalDownloadIds=['dev-id'];
      Object.assign(pins[0],{nextInputSHA256:digest(reviews[index]),
        nextObservationSHA256:digest(baseline),nextDraftSHA256:digest(draft)});
    }
    if(!index)locations.push(result.runtimeWorkspace);
    pins.push(result.pins);
    locations.push(result.file);
    locationsRaw.push(result);
  }
  const current=snapshot(),base=snapshot(false),modIds=pairs.flatMap(p=>[p.priorId,p.nextId]);
  const lifecycle=readModLifecycle(api,selectors,{testModReference:()=>false},
    {modIds,expectedStateSHA256:base.stateSHA256});
  const before={...base,lifecycle,switchFilesSHA256:hash('adapter-observation')};
  const packet={before,pairs,requestPrefix,proof};
  const batchText=JSON.stringify(batch);
  const input={batchText,batchSHA256:hash(batchText),requestPrefix,initialStateSHA256,pins,current};
  if(stop)input.recovery=locationsRaw[0].recovery;
  return {input,locations,locationsRaw,packet};
}

function run(scope,mode='scope',data=scope.input){
  const input=JSON.stringify(data);
  const result=spawnSync(process.execPath,[cli,mode,hash(input),...scope.locations],{input,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr+result.stdout);
  return JSON.parse(result.stdout);
}

const check=(x,scope)=>{
  const {packet}=x;
  return {...x.input,packet,scopeSHA256:scope.scopeSHA256,
    adapterPreview:guardedPreview(packet.before,packet.pairs,requestPrefix)};
};

test('a pinned ZIP registration supplies the exact pair and the complete read-only rollback review',async t=>{
  const x=await model(t);
  const review=previewSwitchConflicts(x.packet);
  assert.equal(review.status,'review_required');
  const scope=run(x);
  assert.deepEqual(scope.pairs,x.packet.pairs);
  assert.deepEqual(scope.lifecycle.modIds,['Prior 0','Owner 0']);
  assert.deepEqual(scope.preview,{context,pairs:x.packet.pairs,requestPrefix});
  const done=run(x,'verify',check(x,scope));
  assert.equal(done.planId,review.planId);
  assert.equal(done.rollbackProofSHA256,review.rollbackProofSHA256);
  assert.equal(done.files,1);
  assert.equal(done.flagsAuthorized,false);
  assert.equal(done.deploymentAuthorized,false);
  assert.equal(done.nativeEffects,false);
  assert.equal(done.plan.deploy,null);
});

const inspect=async(x,mode='scope',data=x.input)=>
  (await import('./tracked-switch-review.mjs')).inspectTrackedSwitch(mode,data,x.locations);

test('count all seven Input Loader members but bind only the five staged entries',async t=>{
  const x=await model(t,{sources:[zip(0),inputLoader()]});
  const scope=await inspect(x);
  const review=await inspect(x,'verify',check(x,scope));
  assert.equal(review.files,6);
  assert.equal(review.status,'review_required');
});

test('three windows bind the same profile including exact RAR5 and a coalesced pair of ZIPs',async t=>{
  const x=await model(t,{sources:[zip(0),zip(1),rar,zip(2)]});
  const scope=await inspect(x);
  assert.equal(scope.history.length,3);
  assert.deepEqual(scope.pairs,x.packet.pairs);
  const review=await inspect(x,'verify',check(x,scope));
  assert.equal(review.files,5);
  assert.equal(review.plan.steps.length,2);
  assert.equal(review.plan.steps[1].modIds.length,4);
});

test('ten exact versions from two windows, including orderly readback of the DEV projection',async t=>{
  const x=await model(t,{sources:Array.from({length:10},(_,i)=>zip(i)),local:true});
  const scope=await inspect(x);
  assert.equal(scope.lifecycle.modIds.length,20);
  assert.notEqual(scope.lifecycle.expectedStateSHA256,scope.stateSHA256);
  assert.equal(scope.lifecycle.expectedStateSHA256,x.packet.before.stateSHA256);
  assert.equal((await inspect(x,'verify',check(x,scope))).files,10);
  delete x.input.current.state.localDownloadFingerprints;
  x.input.current.stateSHA256=digest(x.input.current.state);
  await assert.rejects(inspect(x),/FINGERPRINT|RECORDED_DELTA/);
});

test('reject omissions, reordered windows, unbound input, rollback prefixes and oversized atomic selections',async t=>{
  const x=await model(t,{sources:[zip(0),rar]});
  await assert.rejects(inspect({...x,locations:x.locations.slice(0,-1)}),/SWITCH_WINDOWS/);
  const other=[x.locations[0],x.locations[2],x.locations[1]];
  await assert.rejects(inspect({...x,locations:other}),/COUNTS_PIN/);
  const input={...x.input,pins:x.input.pins.toReversed()};
  await assert.rejects(inspect({...x,input,locations:other}),/TRACKED_RECOVERY_REQUESTS/);
  for(const [delta,err] of [
    [{initialStateSHA256:hash('earlier')},/SWITCH_INITIAL/],
    [{batchText:x.input.batchText+' '},/SWITCH_BATCH_PIN/],
    [{requestPrefix:'review-01-undo'},/SWITCH_PAIRS/],
    [{approved:true},/SWITCH_INPUT/],
  ])await assert.rejects(inspect(x,'scope',{...x.input,...delta}),err);
  const batchText=JSON.stringify({profileId,sources:Array.from({length:11},(_,i)=>zip(i))});
  await assert.rejects(inspect(x,'scope',{...x.input,batchText,batchSHA256:hash(batchText)}),/SWITCH_WINDOWS/);
});

for(const [title,key,alter,code] of [
  ['incorrect installed count','settled/COMPLETE.json',r=>r.installedDisabled++,/SWITCH_COMPLETE/],
  ['unconfirmed archive','settled/ordinary.result.json',r=>r.confirmed=false,/LOCK_ARCHIVE/],
  ['archive has a different source','settled/native-dialog.intent.json',r=>r.source='foreign',/LOCK_ARCHIVE/],
  ['archive changed generation','settled/native-dialog.intent.json',r=>r.generation='1:2:3:4',/LOCK_ARCHIVE/],
  ['reversed lock order at 100 ns','settled/native-dialog.intent.json',r=>r.atUTC='2026-01-01T00:01:21.0000001Z',/ARCHIVE_TIME/],
  ['early approval','ROOT-RESTART-REVIEW.json',r=>r.issuedAtUTC='2025-12-31T23:59:49.000Z',/SWITCH_TIME/],
  ['approval before installation','restore/ROOT-RESTART-REVIEW.json',r=>r.issuedAtUTC='2026-01-01T00:00:09.999Z',/STARTUP/],
  ['wrong startup log','window-dispatched.json',r=>r.lastPreDispatchStartup.sha256=hash('another'),/STARTUP/],
  ['overlong deadline','LAUNCH.json',r=>r.deadline++,/STARTUP/],
  ['pending launch','LAUNCH.json',r=>r.deploymentPending=true,/SWITCH_BASELINE/],
  ['active collection','baseline.json',r=>r.activeCollection=true,/WINDOW_BUSY/],
  ['unrelated previous provider','baseline.json',r=>r.planned[0].oldOwners[0].modId='Earlier 0',/SWITCH_BASELINE/],
  ['ZIP with contradictory patch counts','baseline.json',r=>r.routeReview.patchesReviewed=3,/SWITCH_ROUTE/],
  ['wrong stock version','baseline.json',r=>r.appVersion.value='2.11.0',/VERSION_UNSUPPORTED/],
  ['pending deployment','baseline.json',r=>r.deploymentPending=true,/SWITCH_BASELINE/],
  ['substituted packages','baseline.json',r=>r.routeReview.inputSHA256=hash('altered'),/SWITCH_BASELINE/],
  ['wrong renderer','LAUNCH.json',r=>r.appAsarSHA256=hash('altered'),/TRACKED_START_CLOSE_UNVERIFIED/],
  ['missing decoder proof','baseline.json',r=>delete r.routeReview.archives,/SWITCH_ROUTE/],
  ['different decoder','baseline.json',r=>r.routeReview.decoderSHA256=hash('foreign'),/SWITCH_DECODER/],
  ['incorrect ZIP bytes','baseline.json',r=>r.routeReview.archives[0].bytesVerified++,/SWITCH_ZIP/],
  ['unmanaged archive member','baseline.json',r=>r.routeReview.archives[0].verifiedOnly.push('extra.txt'),/SWITCH_ZIP/],
  ['changed archive','baseline.json',r=>r.planned[0].archiveSHA256=hash('other'),/RECOVERY_SELECTION/],
])test('no review for '+title,async t=>{
  const x=await model(t,{edit(name,r){if(name===key)alter(r);}});
  await assert.rejects(inspect(x),code);
});

test('retained archive move evidence is bound even if COMPLETE and locks remain unchanged',async t=>{
  const x=await model(t),scope=await inspect(x);
  const file=join(x.locationsRaw[0].settled,'ordinary.intent.json');
  const data=await fs.readFile(file,'utf8');
  await fs.writeFile(file,data.replace('21.0000000Z','21.0000001Z'));
  await assert.rejects(inspect(x,'verify',check(x,scope)),/SWITCH_SELECTION/);
});

test('a different full staging volume cannot match through a legacy volume DWORD',async t=>{
  const x=await model(t,{sources:[zip(0),rar],edit(name,r,index){
    if(index!==1)return;
    const change=pin=>pin.volumeSerialNumber=String(2**32+763);
    if(name.endsWith('.intent.json') && r.parentIdentity)change(r.parentIdentity);
    if(name.endsWith('.held.json')){
      change(r.destination.parentIdentity);
      change(r.destination.directoryIdentity);
      for(const file of r.files)change(file.destinationIdentity);
    }
    if(r?.staging)change(r.staging.owners[0].destinationIdentity);
  }});
  await assert.rejects(inspect(x),/SWITCH_STAGE/);
});

test('reject a hidden file reassignment to another game even with matching opaque hashes',async t=>{
  const x=await model(t,{mutate({files},i){
    const f=files['download-0'];
    f.game=[gameId,'skyrim'];
    if(i===0)f.installed.gameId='skyrim';
  }});
  await assert.rejects(inspect(x),/ARCHIVE_MARKER_MISMATCH/);
});

for(const [title,phase,edit,code] of [
  ['unexpected rule',0,({mods})=>{mods['Owner 0'].rules=[{type:'after',reference:{id:'Prior 0'}}];},/DISABLED_OWNER/],
  ['DEV flag',0,({profiles})=>{profiles.dev.modState['Prior 0'].enabled=false;},/PROFILES_CHANGED/],
  ['DEV metadata',0,({files})=>{files['dev-id'].modInfo.meta.expires++;},/OTHER_DOWNLOAD_CHANGED/],
  ['ambiguous prior',-1,({mods,modState})=>{
    mods.Alias={...mods['Prior 0'],id:'Alias',installationPath:'Alias'};
    modState.Alias={enabled:true};
  },/SWITCH_PRIOR/],
])test('no review for '+title,async t=>{
  const x=await model(t,{local:true,mutate(a,i){if(i===phase)edit(a);}});
  await assert.rejects(inspect(x),code);
});

function observeAt(proof,observedAtUTC) {
  proof.disk.observedAtUTC=observedAtUTC;
  proof.sourceText=JSON.stringify({...JSON.parse(proof.sourceText),observedAtUTC});
  proof.disk.sourceProofSHA256=hash(proof.sourceText);
}

test('disk and tree UTC stamps accept the full physical ledger precision',async t=>{
  const x=await model(t),scope=await inspect(x),review=check(x,scope);
  const proof=review.packet.proof;
  for(const fraction of ['','.0','.00','.000','.0000000','.0000001']){
    const stamp='2026-01-02T00:00:00'+fraction+'Z';
    observeAt(proof,stamp);
    proof.disk.atUTC=stamp;
    proof.trees.atUTC=stamp;
    assert.equal((await inspect(x,'verify',review)).status,'review_required');
  }
});

for(const part of ['disk','trees'])test('reject a '+part+' capture predating the source by 100ns',async t=>{
  const x=await model(t),scope=await inspect(x),review=check(x,scope);
  const proof=review.packet.proof;
  observeAt(proof,'2026-01-02T00:00:00.0000001Z');
  proof.disk.atUTC=proof.trees.atUTC='2026-01-02T00:00:00.001Z';
  proof[part].atUTC='2026-01-02T00:00:00.000Z';
  await assert.rejects(inspect(x,'verify',review),/SWITCH_PROOF_TIME/);
});

test('independent selection and content checks catch wrong version and changed bytes before activation',async t=>{
  const x=await model(t),scope=await inspect(x),good=check(x,scope);
  for(const [alter,expected] of [
    [r=>r.packet.pairs[0].nextId='Earlier version',/SWITCH_SELECTION/],
    [r=>delete r.packet.before.switchFilesSHA256,/SWITCH_SNAPSHOT/],
    [r=>delete r.adapterPreview.plan.steps[0].switchGuard,/SWITCH_PREVIEW/],
    [r=>r.adapterPreview.plan.steps.reverse(),/SWITCH_PREVIEW/],
    [r=>r.packet.proof.trees.atUTC='2025-12-01T00:00:00.000Z',/OWNER_DEPLOY_CHRONOLOGY/],
    [r=>observeAt(r.packet.proof,'2026-01-01T00:01:10.000Z'),/SWITCH_PROOF_TIME/],
    [r=>r.packet.proof.trees.owners[1].files[0].sha256=hash('changed'),/SWITCH_FILE/],
    [r=>{
      r.packet.proof.trees.owners[0].files[0].sha256=hash('changed');
      r.packet.proof.disk.records[0].sha256=hash('changed');
    },/SWITCH_DEPLOYMENT/],
    [r=>{
      const file=r.packet.proof.trees.owners[1].files[0];
      file.nodeId='763:909';
      file.generation='763:909:3:1:2:3';
    },/SWITCH_FILE/],
  ]){
    const test=structuredClone(good);
    alter(test);
    if(expected.source==='SWITCH_FILE'||expected.source==='SWITCH_DEPLOYMENT'){
      assert.equal(previewSwitchConflicts(test.packet).status,'review_required');
    }
    await assert.rejects(inspect(x,'verify',test),expected);
  }
});

test('unknown or changed private input leaves no plan, paths or identities on stdout',async t=>{
  const x=await model(t);
  const result=spawnSync(process.execPath,[cli,'scope',hash('wrong'),...x.locations],
    {input:JSON.stringify(x.input),encoding:'utf8'});
  assert.equal(result.status,1);
  assert.deepEqual(JSON.parse(result.stdout),{status:'held',code:'TRACKED_SWITCH_INPUT_PIN',
    nativeEffects:false,flagsAuthorized:false,deploymentAuthorized:false,retryAllowed:false});
  assert.equal(result.stderr,'');
});

test('archive-only members must retain the decoder proof receipt from preflight',async t=>{
  const x=await model(t,{sources:[inputLoader()],edit(name,r){
    if(name==='baseline.json')r.routeReview.archives[0].proofSHA256=hash('different proof');
  }});
  await assert.rejects(inspect(x),/SWITCH_PROJECTION/);
});

test('same-number replacement lock with a different creation time is not the archived file',async t=>{
  const x=await model(t,{edit(name,r){
    const shift=g=>g.split(':').map((n,i)=>i===2?String(BigInt(n)+1n):n).join(':');
    if(name==='restore/ROOT-RESTART-REVIEW.json')r.trackedOwnerOrdinaryLockGeneration=shift(r.trackedOwnerOrdinaryLockGeneration);
    if(name==='settled/ordinary.intent.json')r.generation=shift(r.generation);
  }});
  await assert.rejects(inspect(x),/LOCK_ARCHIVE/);
});

test('ZIP + Input Loader to patched DDR to RAR5 binds the postimage and the adapter wire shape',async t=>{
  const x=await model(t,{sources:[zip(0),inputLoader(),ddr(),rar]});
  const scope=await inspect(x);
  const review=check(x,scope);
  review.adapterPreview=safe(review.adapterPreview,null,'read_installed_switch_plan');
  const result=await inspect(x,'verify',review);
  assert.equal(result.files,10);
  assert.equal(result.status,'review_required');
  const tree=review.packet.proof.trees.owners[5];
  tree.files.find(f=>f.relativePath.endsWith('.reds')).sha256=hash('original');
  await assert.rejects(inspect(x,'verify',review),/TRACKED_SWITCH_FILE/);
});

test('reject a patched registration with conflicting output record digests',async t=>{
  const x=await model(t,{sources:[ddr()],edit(name,row){
    if(row?.comparison)row.comparison.installed[0].recordSHA256=hash('other spec');
  }});
  await assert.rejects(inspect(x),/RECORDED_DELTA/);
});

test('competing providers give a bounded conflict result without a switch plan',async t=>{
  const x=await model(t,{mutate({owners,mods,modState},i){
    if(i!==-1)return;
    const id='Other';
    mods[id]={id,state:'installed',type:'',installationPath:id};
    modState[id]={enabled:true};
    owners.push({directory:id,nodeId:'763:5000',files:[{relativePath:'r6/scripts/owner0.reds',nodeId:'763:5001',
      bytes:3,links:1,sha256:hash('shadowed'),generation:'763:5001:3:1:2:3'}]});
  }});
  const scope=await inspect(x);
  const review=await inspect(x,'verify',check(x,scope));
  assert.equal(review.status,'held');
  assert(review.conflicts.reasons.includes('COMPETING_OWNERS'));
  assert.equal(Object.hasOwn(review,'plan'),false);
  assert.equal(review.flagsAuthorized,false);
});

test('same Nexus page cannot substitute a previously installed inactive version',async t=>{
  const x=await model(t,{mutate({files,mods},i){
    if(i!==-1)return;
    const id='Archived';
    files.archive={state:'finished',game:[gameId]};
    mods[id]={...mods['Prior 0'],id,installationPath:id,archiveId:'archive',
      attributes:{...mods['Prior 0'].attributes,fileId:313}};
  }});
  const scope=await inspect(x);
  assert.equal(scope.pairs[0].nextId,'Owner 0');
  const review=check(x,scope);
  review.packet.pairs[0].nextId='Archived';
  await assert.rejects(inspect(x,'verify',review),/SWITCH_SELECTION/);
});

test('one reviewed ZIP, patch and RAR5 window joins the rollback plan and retains the DEV baseline',async t=>{
  const plain=zip(0),last=zip(1);
  plain.kind=last.kind='original';
  last.packages[0].format='rar5';
  last.packages[0].archiveFilename='Owner 1.rar';
  const x=await model(t,{sources:[plain,ddr(),last],local:true,update:true});
  const scope=await inspect(x);
  assert.equal(scope.history.length,1);
  assert.deepEqual(scope.pairs,x.packet.pairs);
  const review=check(x,scope);
  const result=await inspect(x,'verify',review);
  assert.equal(result.files,4);
  assert.equal(result.flagsAuthorized,false);
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.status,'review_required');
  review.packet.proof.trees.owners[3].files[0].sha256=hash('wrong owner');
  await assert.rejects(inspect(x,'verify',review),/TRACKED_SWITCH_FILE/);
});

function interrupted(t,stop=4,options={}){
  const sources=Array.from({length:8},(_,i)=>{
    if(i===2)return ddr();
    const item=zip(i);
    item.kind='original';
    if(i%2){
      item.packages[0].format='rar5';
      item.packages[0].archiveFilename='Owner '+i+'.rar';
    }
    return item;
  });
  return model(t,{sources,update:true,local:true,stop,...options});
}

const winRecovery={skip:process.platform!=='win32'};
test('recovered switch combines the sealed owner with the completed remainder once',winRecovery,async t=>{
  const x=await interrupted(t);
  const scope=await inspect(x);
  assert.deepEqual(scope.pairs,x.packet.pairs);
  assert.equal(scope.lifecycle.modIds.length,16);
  assert.equal(scope.history.length,2);
  assert.equal(scope.history[0].released,3);
  assert.equal(scope.history[0].registeredDisabled,4);
  assert.equal(scope.history[0].windowCompleted,false);
  assert(!Object.hasOwn(scope.history[0],'completeSHA256'));
  assert.equal(scope.history[1].completeSHA256,x.input.pins[1].completeSHA256);
  const mixed=structuredClone(x.input);
  mixed.pins[1].late=true;
  await assert.rejects(inspect(x,'scope',mixed),/TRACKED_SWITCH_PINS/);
  const review=check(x,scope);
  const result=await inspect(x,'verify',review);
  assert.equal(result.status,'review_required');
  assert.equal(result.files,9);
  assert.deepEqual(result.plan.steps[1].modIds,scope.pairs.map(row=>row.nextId));
  assert.equal(result.plan.deploy,null);
  for(const field of ['flagsAuthorized','deploymentAuthorized','retryAllowed','nativeEffects'])assert.equal(result[field],false);
  assert.deepEqual(run(x),scope);
  assert.deepEqual(run(x,'verify',review),result);
});
for(const stop of [1,8])test('recovered switch handles acknowledgement loss at row '+stop,winRecovery,async t=>{
  const x=await interrupted(t,stop,{local:false});
  const scope=await inspect(x);
  assert.deepEqual(scope.pairs,x.packet.pairs);
  assert.equal(scope.history.length,stop===8?1:2);
  assert.equal(scope.history[0].registeredDisabled,stop);
  assert.equal(scope.history[0].released,stop-1);
  assert.equal((await inspect(x,'verify',check(x,scope))).status,'review_required');
  if(stop===8){
    const changed=structuredClone(x.input);
    changed.current.state.raw.mods[0].recordSHA256=hash('different');
    changed.current.stateSHA256=digest(changed.current.state);
    await assert.rejects(inspect(x,'scope',changed),/SWITCH_RESUMED_STATE/);
  }
});

test('recovered switch requires both original inventories and every transition pin',winRecovery,async t=>{
  const x=await interrupted(t);
  for(const field of Object.keys(x.input.pins[0])){
    const input=structuredClone(x.input);
    input.pins[0][field]=hash('stale');
    await assert.rejects(inspect(x,'scope',input),/TRACKED_/);
  }
  for(const change of [
    i=>delete i.recovery.candidate,
    i=>i.recovery.stock.packet.inventoryPageSet.rows.pop(),
    i=>i.recovery.candidate.packet.after.state.raw.profiles.pop(),
    i=>i.recovery.stock=i.recovery.candidate,
    i=>i.recovery.candidate.packet.plan.rows.reverse(),
    i=>i.pins[0].completeSHA256=i.pins[1].completeSHA256,
    i=>i.initialStateSHA256=hash('wrong baseline'),
    i=>i.pins[1].completeSHA256=hash('not settled'),
  ]){
    const input=structuredClone(x.input);
    change(input);
    await assert.rejects(inspect(x,'scope',input),/TRACKED_/);
  }
  const input=structuredClone(x.input);
  input.pins.pop();
  for(const key of Object.keys(input.pins[0]))if(key.startsWith('next'))delete input.pins[0][key];
  await assert.rejects(inspect({...x,locations:x.locations.slice(0,2)},'scope',input),/SWITCH_INTERRUPTION/);
  const review=join(x.locations[2],'..','UPDATE-REVIEW.json');
  const reordered=JSON.parse(await fs.readFile(review,'utf8'));
  reordered.sources.reverse();
  await fs.writeFile(review,JSON.stringify(reordered));
  x.input.pins[0].nextInputSHA256=digest(reordered);
  await assert.rejects(inspect(x),/SWITCH_REMAINDER/);
});

test('recovered switch CLI checks every row of both 9817-download inventories',winRecovery,async t=>{
  // Two valid states together exceed the single-document token budget.
  const keys=Object.fromEntries(Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn',k=>[k,false]));
  const x=await interrupted(t,4,{schema:'tracked-single-window/2',mutate({files},index){
    if(index!==-1)return;
    for(let n=0;n<9800;n++)files['x'+n]={...keys,game:[gameId],state:'finished',size:1};
  }});
  const scope=await inspect(x);
  const review=check(x,scope);
  const {candidate,stock}=x.input.recovery;
  for(const capture of [candidate,stock]){
    assert.equal(capture.packet.after.state.raw.downloads.length,9817);
    assert.equal(capture.packet.inventoryPageSet.rows.length,9817);
    assert(Buffer.byteLength(JSON.stringify(capture.packet.after.state))>2*1024**2);
  }
  const recovery=encodeSwitchRecovery({candidate,stock});
  assert(recovery.candidateParts.length>1 && recovery.stockParts.length>1);
  assert.deepEqual(JSON.parse(recovery.stockParts.join('')),stock);
  assert.deepEqual(run(x,'scope',{...x.input,recovery}),scope);
  const verified=run(x,'verify',{...review,recovery});
  assert.equal(verified.status,'review_required');
  assert.equal(verified.files,9);
  const stale=structuredClone(stock);
  stale.packet.inventoryPageSet.rows.pop();
  await assert.rejects(inspect(x,'scope',{...x.input,recovery:encodeSwitchRecovery({candidate,stock:stale})}),
    /TRACKED_/);
  // A single unframed document still has the original token limit.
  const input=JSON.stringify(review);
  assert(Buffer.byteLength(input)<48*1024**2);
  const held=spawnSync(process.execPath,[cli,'verify',hash(input),...x.locations],{input,encoding:'utf8'});
  assert.equal(held.status,1);
  assert.equal(JSON.parse(held.stdout).code,'TRACKED_SWITCH_LIMIT');
});

test('recovered switch parses both retained texts strictly and never mixes capture formats',winRecovery,async t=>{
  const x=await interrupted(t,8);
  const {candidate,stock}=x.input.recovery;
  const valid=encodeSwitchRecovery({candidate,stock});
  for(const recovery of [{...valid,stockParts:['{"a":1,','"a":2}']},{...valid,candidateParts:['[] null']},
    {...valid,stockParts:stock},{...valid,candidate},{candidateParts:valid.candidateParts,stock},
    {...valid,stockParts:[]},{...valid,stockParts:[,'{}']},{...valid,stockParts:['x'.repeat(512*1024+1)]},
    {...valid,candidateParts:['\ud800']}]){
    await assert.rejects(inspect(x,'scope',{...x.input,recovery}),/STRICT_JSON|SWITCH_CAPTURES|HISTORY_INPUT/);
  }
});

test('switch capture fragments round-trip long strings and keep surrogate pairs together',()=>{
  const text='a'.repeat(512*1024-2)+'\u{1f4e6}'+'x'.repeat(8*1024**2);
  const {candidateParts}=encodeSwitchRecovery({candidate:text,stock:{}});
  assert.equal(candidateParts[0].length,512*1024-1);
  assert(candidateParts.every(part=>part.isWellFormed() && part.length<=512*1024));
  assert.equal(JSON.parse(candidateParts.join('')),text);
});

test('recovered switch rejects a renderer born 100ns after its own intent',winRecovery,async t=>{
  await assert.rejects(async()=>{
    const x=await interrupted(t,8,{edit(name,r){
      if(name==='window-intent.json')r.rendererGeneration=String(BigInt(generation(r.atUTC))+1n);
    }});
    await inspect(x);
  },/INTERRUPTED_RENDERER/);
});

test('recovered switch cannot join a different stock session to the same files',winRecovery,async t=>{
  const x=await interrupted(t,4,{edit(name,r,index){
    if(index && name==='before-native.json')r.main.parent++;
  }});
  await assert.rejects(inspect(x),/SWITCH_STOCK_RETURN/);
});

test('recovered switch checks deployment identity and custody on both sides of the break',winRecovery,async t=>{
  const x=await interrupted(t),scope=await inspect(x);
  for(const index of [0,3,7]){
    const review=structuredClone(check(x,scope));
    const file=review.packet.proof.trees.owners[index*2+1].files[0];
    file.sha256=hash('different owner');
    await assert.rejects(inspect(x,'verify',review),/SWITCH_FILE/);
  }
  const proof=x.packet.proof;
  for(const file of [proof.disk.records[0],proof.trees.owners[0].files[0]]){
    file.nodeId='763:99009';
    file.generation=[file.nodeId,file.bytes,file.links,2,3].join(':');
  }
  assert.equal(previewSwitchConflicts(x.packet).status,'review_required');
  await assert.rejects(inspect(x,'verify',check(x,scope)),/SWITCH_PHYSICAL/);
});

test('explicit late stock evidence reaches strict switch review only after both archived locks',async t=>{
  const x=await model(t,{late:true});
  await assert.rejects(inspect(x),/STOCK_JOURNAL/);
  const pin=x.input.pins[0];
  pin.late=true;
  const scope=run(x);
  assert.equal(scope.history[0].late,true);
  const result=run(x,'verify',check(x,scope));
  assert.equal(result.status,'review_required');
  for(const key of ['flagsAuthorized','deploymentAuthorized','retryAllowed','nativeEffects'])assert.equal(result[key],false);
  for(const invalid of [false,'true',null]){
    pin.late=invalid;
    await assert.rejects(inspect(x),/SWITCH_PINS/);
  }
  pin.late=true;
  pin.completeSHA256=hash('unknown');
  await assert.rejects(inspect(x),/SWITCH_PIN/);
});

test('late switch review rejects earlier lock archival',async t=>{
  const x=await model(t,{late:true,edit(name,row){
    if(name==='settled/native-dialog.intent.json')row.atUTC='2026-01-01T00:01:38.9999999Z';
  }});
  x.input.pins[0].late=true;
  await assert.rejects(inspect(x),/ARCHIVE_TIME/);
});

test('late switch review refuses a substituted ordinary observation',async t=>{
  const y=await model(t);
  y.input.pins[0].late=true;
  await assert.rejects(inspect(y),/STOCK_JOURNAL/);
});

test('mixed windows retain distinct stock evidence pins across a late first observation',async t=>{
  const x=await model(t,{sources:Array.from({length:9},(_,i)=>zip(i)),late:0});
  x.input.pins[0].late=true;
  const scope=await inspect(x);
  assert.deepEqual(scope.history.map(h=>h.late),[true,undefined]);
  const result=await inspect(x,'verify',check(x,scope));
  assert.equal(result.status,'review_required');
  assert.equal(result.files,9);
  delete x.input.pins[0].late;
  x.input.pins[1].late=true;
  await assert.rejects(inspect(x),/STOCK_JOURNAL/);
});
