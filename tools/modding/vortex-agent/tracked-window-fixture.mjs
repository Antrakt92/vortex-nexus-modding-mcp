import {readCollectionReleaseState} from './collection-release-state.cjs';
import {inspectInitialCacheRegistration} from './tracked-metadata-review.mjs';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {VERIFICATION} from './receipts.cjs';
import {cleanupInventory} from './cleanup-batch.cjs';
import {dirname,join,resolve,win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import hosts from './official-vortex-hosts.cjs';
import {updateSchema} from './tracked-update-212.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
export const id=n=>({schema:'win-file-id128/1',volumeSerialNumber:'763',fileId:String(n)});
export const generation=utc=>String((BigInt(Date.parse(utc))+11644473600000n)*10000n);
export function cacheHost(stock=false){
  const exe=stock?'C:\\Program Files\\Vortex\\Vortex.exe':'D:\\Synthetic\\Candidate\\Vortex.exe';
  const process=(pid,parent,role,second)=>{
    const creationCim=new Date(Date.UTC(2026,0,1,0,0,second)).toISOString();
    return {name:'Vortex.exe',pid,parent,role,exe,creationCim,generation:generation(creationCim)};
  };
  const main=process(stock?421:325,12,'main',stock?64:5);
  return {main,renderer:process(stock?450:350,main.pid,'renderer',stock?65:6)};
}
const official=hosts.officialLocalInstallHost('2.12.0');

const workspaces=new WeakMap();
function workspace(t){
  if(!workspaces.has(t))workspaces.set(t,fixtures.fixtureDirectory(t,
    fileURLToPath(new URL('../../../local-state/',import.meta.url)),'count-workspace-'));
  return workspaces.get(t);
}

// Only sibling JSON records exist. No process, archive or installation is required.
export async function fixture(t,count,{patched=false,late=false,edit=()=>{},chain}={}) {
  const root=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'count-');
  const interrupted=chain?.interruption && await import('./tracked-interrupted-fixture.mjs');
  if(!interrupted)await fs.mkdir(join(root,'restore'));
  const write=async(file,bytes)=>{
    await fs.writeFile(file,bytes,{flag:'wx'});
    return hash(bytes);
  };
  let patchTask;
  const emit=async(name,value)=>{
    const row=structuredClone(value);
    edit(name,row);
    if(name==='LAUNCH.json' && row.schema===updateSchema && row.patchedPayloadFile)
      patchTask=dirname(row.patchedPayloadFile);
    const bytes=row===undefined?'':JSON.stringify(row)+'\n';
    return write(join(root,name),bytes);
  };
  const offset=chain?.index??0, base=offset*10000;
  const time=second=>new Date(Date.UTC(2026,0,1,0,2*offset,0,1000*second)).toISOString();
  const sessionId=chain?offset.toString(16).padStart(32,'a'):'a'.repeat(32),profileId='profile-test',gameId='cyberpunk2077';
  const stage='D:\\Synthetic\\Stage',runtimeWorkspace=chain?workspace(t):'D:\\Synthetic\\Workspace';
  const receipts=win32.join(runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const ordinaryLock=win32.join(receipts,'mutation.lock'),dialogLock=win32.join(receipts,'native-dialog-control','mutation.lock');
  const rows=chain?.rows??Array.from({length:count},(_,i)=>{
    const row={selection:{profileId,ownerId:'Owner '+i,downloadId:'download-'+i,nexusModId:101+i,nexusFileId:997+i,
        fileName:'Owner '+i+'.zip',size:100+i,md5:hash('md5'+i).slice(0,32),version:'1.0',installTime:time(0)},
      format:'zip',archiveSHA256:hash('zip'+i),archiveGenerationSHA256:hash('generation'+i),
      files:[{path:'r6/a.reds',bytes:i+1,sha256:hash('file'+i)}]};
    edit('request',row);
    return {...row,requestSHA256:hash(JSON.stringify(row))};
  });
  const deploymentManifestSHA256=chain?.manifest??hash('manifest'),bundle=hash('bundle');
  const game='D:\\Synthetic\\Game',downloads='D:\\Synthetic\\Downloads';
  const filesystemIds={gamePath:'763:10',stagingPath:'763:11',downloadPath:'763:12'};
  const context={gameId,profileId,gamePath:game,stagingPath:stage,downloadPath:downloads,filesystemIds};
  const exe='D:\\Synthetic\\Candidate\\Vortex.exe',stockExecutable='C:\\Program Files\\Vortex\\Vortex.exe';
  const exeSHA256=official.provenance.vortexExeSha256,appAsarSHA256=chain?.candidate??hash('candidate');
  const main=(pid,exe,creationCim)=>({name:'Vortex.exe',pid,parent:12,role:'main',exe,creationCim,generation:generation(creationCim)});
  const original=offset?main(420+offset,stockExecutable,time(-56)):main(313,stockExecutable,time(-11));
  const candidate=main(325+offset,exe,time(5));
  const restored=main(421+offset,stockExecutable,time(64));
  const preflightSHA256=chain?await emit('baseline.json',chain.baseline):undefined;
  const launchSHA256=await emit('LAUNCH.json',{schema:patched?'tracked-owner-patched-launch/1':'tracked-owner-launch/1',
    approved:true,exclusiveWindow:true,sessionId,gameId,profileId,appVersion:'2.12.0',stage,runtimeWorkspace,
    game,downloads,filesystemIds,rows,preflightSHA256,...chain?.interpreter,deploymentPending:false,deadline:Date.parse(time(125)),deploymentManifestSHA256,exe,exeSHA256,appAsarSHA256});
  const scope={launchSHA256,sessionId};
  async function close(prefix,process,beforeNativeSHA256,extra={},restoreReview={}) {
    const role=prefix?'candidate-to-stock':'stock-to-candidate';
    const atUTC=prefix?time(60):time(0);
    const queueReaderSHA256=hash('reader');
    const close={priorMainPid:process.pid,priorMainCreationTime:process.generation,mode:'reviewed-native-normal-close'};
    const evidence={beforeNativeSHA256,retainedBundleSHA256:bundle,hostSHA256:hash('host')};
    const rootReviewSHA256=await emit(prefix+'ROOT-RESTART-REVIEW.json',{...evidence,queueReaderSHA256,close,
      schema:'vortex-private-driver-restart-close-review/1',nativeCloseApproved:true,restartOnly:true,
      exclusiveWindowConfirmed:true,updaterUpgradeAuthorized:false,runtimeWorkspace,trackedOwnerSessionId:sessionId,
      trackedOwnerLedger:root,trackedOwnerLaunchSHA256:launchSHA256,trackedOwnerRole:role,
      issuedAtUTC:atUTC,expiresAtUTC:time(300),...restoreReview});
    const common={...close,...evidence,rootReviewSHA256};
    const closeIntentSHA256=await emit(prefix+'RESTART-CLOSE-INTENT.json',{...common,
      schema:'vortex-private-driver-restart-close-intent/1',atUTC,windows:[1],logOffset:32,logPrefixTailSHA256:hash('log'),
      queueReaderSHA256,hostExeSHA256:exeSHA256,hostAsarSHA256:prefix?appAsarSHA256:official.appAsarSha256});
    const closeDispatchSHA256=await emit(prefix+'RESTART-CLOSE-DISPATCH.json',{posted:1,atUTC,forceUsed:false});
    const closeResultSHA256=await emit(prefix+'RESTART-CLOSE-RESULT.json',{...common,forceUsed:false,
      allVortexProcessesExited:true,schema:'vortex-private-driver-restart-close-result/1',
      observedAtUTC:prefix?time(62.5):time(2)});
    return emit(prefix+'close-binding.json',{...scope,schema:'tracked-owner-close-binding/1',closeIntentSHA256,
      closeResultSHA256,closeDispatchSHA256,role,...extra});
  }
  const initial=await emit('before-native.json',{scope:{gameId,profileId},context,main:original,
    bundle,stateSHA:chain?.baseline.protectedStateSHA256??hash('before'),manifest:deploymentManifestSHA256});
  const {pid:mainPid,generation:mainGeneration}=candidate;
  const hostLogIdentity=chain?'1:10:11':undefined;
  const startup=chain?{mainPid,mainGeneration,hostLogIdentity,bytes:1024,sha256:hash('startup'),
    queryReadyUTC:time(8),setupCompleteUTC:time(7),persistenceVerified:false}:undefined;
  if(interrupted){
    await emit('UPDATE-REVIEW.json',chain.interruption.input);
    Object.assign(startup,await interrupted.startupLog(root,time));
  }
  const startSHA256=await emit('start-observed.json',{...scope,mainPid,mainGeneration,hostLogIdentity:startup?.hostLogIdentity,retainedBundleSHA256:bundle,
    mainCreationCim:candidate.creationCim,stockExeSHA256:exeSHA256,stockAppAsarSHA256:official.appAsarSha256,
    closeBindingSHA256:await close('',original,initial)});
  const trackedOwnerWindowIntentSHA256=await emit('window-intent.json',{schema:'tracked-owner-window-intent/1',
    ...scope,startSHA256,ordinaryLock,dialogLock,persistenceStartup:startup,rendererPid:350+offset,rendererGeneration:generation(time(6)),
    atUTC:time(10)});
  await emit('renderer-ready.json',{sessionId,pid:350+offset,count:rows.length});
  await emit('renderer-ready.json.ready');
  const results=[],installed=[],owners=[];
  let patchIndex=0;
  for(const [index,{selection,files,requestSHA256}] of rows.entries()){
    const {ownerId,downloadId,nexusModId,nexusFileId}=selection,operationId='op_'+(chain?String(base+index+1).padStart(32,'0'):String(index+1).repeat(32));
    const binding={operationId,requestSHA256},parentIdentity=id(11),directoryIdentity=id(base+100+index);
    if(chain?.projections?.[index])await emit(operationId+'.archive-proof.json',{
      ...binding,schema:'tracked-input-loader-projection/1',launchSHA256,...chain.projections[index]});
    const heldFiles=files.map((f,j)=>({...f,destinationIdentity:id(base+200+index*100+j)}));
    await emit(operationId+'.intent.json',{schema:'tracked-owner-custody/1',...binding,ownerId,parentIdentity,
      ...(patchTask && rows[index].collectionInstallSpec
        ?{sourceRoot:join(patchTask,'payload-'+patchIndex++),sourceIdentity:id(base+120+index)}:{}),
      destinationParent:stage,files:files.map((f,j)=>({...f,sourceRelative:'member-'+String(j).padStart(4,'0')}))});
    const heldReceiptSHA256=await emit(operationId+'.held.json',{...binding,phase:'held',files:heldFiles,
      destination:{parent:stage,parentIdentity,directoryIdentity,leaf:ownerId}});
    const command={sessionId,index,...binding,heldReceiptSHA256};
    await emit('command-'+index+'.json',command);
    await emit('command-'+index+'.json.ready');
    await emit(operationId+'.dispatch-intent.json',command);
    const registration={...binding,ownerId,disabled:true,archiveMarkerMatched:true};
    const nativeReceiptSHA256=await emit(operationId+'.renderer.json',{...registration,heldReceiptSHA256,
      schema:'tracked-owner-renderer-registration/1',downloadId,nexusModId,nexusFileId,profileId,
      protectedStateUnchanged:true,persistenceVerified:false});
    await emit(operationId+'.renderer.json.ready');
    if(interrupted && index+1===chain.interruption.count)
      return interrupted.finishInterruption({root,runtimeWorkspace,chain,launchSHA256,command,nativeReceiptSHA256,
        candidate,restored,time,emit,edit,write});
    const registrationReceiptSHA256=await emit(operationId+'.registration.json',{...registration,nativeReceiptSHA256});
    const control={...binding,action:'release',registrationReceiptSHA256};
    await emit(operationId+'.release-intent.json',control);
    const terminal={phase:'released',...control};
    await emit(operationId+'.released.json',terminal);
    results.push({fileId:nexusFileId,operationId,terminal});
    installed.push({ownerId,downloadId,nexusModId,nexusFileId,enabled:false,...(patched?{recordSHA256:hash(ownerId)}:{})});
    owners.push({ownerId,files:files.length,bytes:files.reduce((sum,f)=>sum+f.bytes,0),destinationIdentity:directoryIdentity});
  }
  if(interrupted)throw Error('Expected a nonempty prefix within the fixture window');
  const windowSHA256=await emit('window-dispatched.json',{schema:'tracked-owner-window-dispatched/1',...scope,
    lastPreDispatchStartup:startup,results,persistenceVerified:false,retainedMutationLock:ordinaryLock,retainedDialogLock:dialogLock});
  const capture=main=>({
    snapshot:{main,bundle,stateSHA:chain?.after??hash('after'),manifest:deploymentManifestSHA256,context,inventoryCount:chain?.inventoryCount??200},
    comparison:{schema:'tracked-owner-persisted-readback/1',gameId,profileId,installed,selectedDownloadOpaqueFieldsVerified:false,deployedFilesVerified:false,profilesUnchanged:true,
      beforeStateSHA256:chain?.baseline.protectedStateSHA256??hash('before'),afterStateSHA256:chain?.after??hash('after'),deploymentManifestSHA256,
      existingModsAndRulesUnchanged:true,otherDownloadsUnchanged:true,nativeEffects:false},
    staging:{schema:'tracked-owner-staging-readback/1',owners,stagedPayloadsVerified:true,nativeEffects:false},
  });
  const before=await emit('restore/before-native.json',capture(candidate));
  let lockSHA256=hash('lock'),dialogLockSHA256=hash('dialog');
  const settled=chain&&join(runtimeWorkspace,'local-state','vortex-agent-build','tracked-owners-settled-'+sessionId);
  const archive=async(name,value)=>{
    edit('settled/'+name,value);
    return write(join(settled,name),JSON.stringify(value)+'\n');
  };
  const lanes=[];
  if(chain){
    await fs.mkdir(chain.holdLocks?dirname(dialogLock):settled,{recursive:true});
    for(const lane of ['ordinary','native-dialog']){
      const name=lane+'.mutation.lock';
      const source=lane==='ordinary'?ordinaryLock:dialogLock;
      const lock={schema:'tracked-owner-window-lock/1',...scope,ledger:root,lane};
      const sha256=chain.holdLocks?await write(source,JSON.stringify(lock)+'\n'):await archive(name,lock);
      const destination=join(settled,name);
      const s=await fs.lstat(chain.holdLocks?source:destination,{bigint:true});
      const generation=[s.dev,s.ino,s.birthtimeNs,s.ctimeNs].join(':');
      lanes.push({lane,sha256,source,destination,generation});
    }
    [lockSHA256,dialogLockSHA256]=lanes.map(l=>l.sha256);
  }
  const closeBindingSHA256=await close('restore/',candidate,before,{startSHA256,windowSHA256,lockSHA256,dialogLockSHA256},
    {trackedOwnerWindowIntentSHA256,trackedOwnerStartSHA256:startSHA256,trackedOwnerWindowDispatchedSHA256:windowSHA256,
      trackedOwnerOrdinaryLockSHA256:lockSHA256,trackedOwnerDialogLockSHA256:dialogLockSHA256,
      trackedOwnerOrdinaryLockGeneration:lanes[0]?.generation??'1:2:3:4',trackedOwnerDialogLockGeneration:lanes[1]?.generation??'1:5:3:5'});
  const restore={...scope,closeBindingSHA256,observedAtUTC:time(63),stockExecutable,
    approved:false,persistenceVerified:false,heldLockSHA256:lockSHA256,heldDialogLockSHA256:dialogLockSHA256,
    previousMainPid:mainPid,previousMainGeneration:mainGeneration};
  const identity={mainPid:restored.pid,mainGeneration:restored.generation,mainCreationCim:restored.creationCim};
  let stockSHA256;
  if(late){
    const intent={...restore,schema:'tracked-owner-restore-observation/1',deadline:Date.parse(time(93))};
    const intentSHA256=await emit('restore/stock-start-intent.json',intent);
    const spawnSHA256=await emit('restore/stock-start-spawned.json',{schema:'tracked-owner-stock-spawn/1',
      sessionId,childPid:restored.pid,intentSHA256,spawnedAtUTC:time(64.1)});
    stockSHA256=await emit('restore/stock-start-late.json',{...intent,...identity,schema:'tracked-owner-stock-start-late/1',
      intentSHA256,spawnSHA256,lateObservation:true,lateObservedAtUTC:time(99),rendererPid:450,rendererGeneration:generation(time(65))});
  }else stockSHA256=await emit('restore/stock-start-observed.json',{...restore,...identity,
    schema:'tracked-owner-stock-start-observed/1'});
  const readbackSHA256=await emit('restore/PERSISTED-READBACK.json',capture(restored));
  const protectedFiles=chain?.deployment??{'existing.dat':{owner:'Existing',sha256:hash('example'),bytes:7,device:1,fileIndex:22}};
  const baselineSHA256=await emit('PROTECTED-DEPLOY-BASELINE.json',{manifestSHA256:deploymentManifestSHA256,
    files:protectedFiles});
  const deploymentSHA256=await emit('restore/PROTECTED-DEPLOYMENT-READBACK.json',{schema:'tracked-owner-protected-deployment/1',
    profileId,baselineSHA256,manifestSHA256:deploymentManifestSHA256,files:Object.keys(protectedFiles).length,
    bytes:Object.values(protectedFiles).reduce((total,f)=>total+f.bytes,0),
    hardlinkIdentityAndBytesMatch:true,newOwnersDeployed:false,nativeEffects:false});
  const pins={launchSHA256,stockSHA256,readbackSHA256,deploymentSHA256};
  const file=join(root,'LAUNCH.json');
  if(!chain || chain.holdLocks)return {file,...pins};
  for(const entry of [...lanes].reverse()){
    const {lane,sha256,destination}=entry;
    await archive(lane+'.intent.json',{schema:'tracked-owner-lock-archive-intent/1',sessionId,
      ...entry,readbackSHA256,deploymentSHA256,atUTC:time((late?20:0)+(lane==='ordinary'?81:80)).replace('Z','0000Z')});
    await archive(lane+'.result.json',{sessionId,lane,path:destination,sha256,confirmed:true});
  }
  pins.completeSHA256=await archive('COMPLETE.json',{...scope,readbackSHA256,deploymentSHA256,
    ordinaryLockArchived:true,dialogLockArchived:true,installedDisabled:count});
  return {pins,file,settled,runtimeWorkspace};
}

export function withLocalEvidence({input,observation,native},localIds,{includeInventory=true}={}){
  const context=input.before.context,{gameId,profileId}=context;
  const {before,after,downloadMarkers}=input;
  input.plan.filesystemIds=structuredClone(context.filesystemIds);
  Object.assign(downloadMarkers,{inventoryCount:after.state.raw.downloads.length,inventorySHA256:after.stateSHA256,
    source:'release-state+reconcile_operation+tracked-original+installed-markers'});
  const proofs=[],logs=[],localInstalls=[];
  for(const id of localIds){
    const pin=x=>x.state.raw.downloads.find(row=>row.id===id).recordSHA256;
    const {id:modId,enabled,attributes:{fileMD5:md5}}=before.state.raw.mods.find(mod=>mod.archiveId===id);
    const {size}=native.persistent.downloads.files[id];
    const item={id,owner:modId,md5,sha256:hash(id+'.zip'),files:3,
      differences:[],before:pin(before),after:pin(after)};
    proofs.push(item);
    const common={gameId,profileId,protocol:'vortex-agent/1',receiptVersion:2,requestId:'install-'+id,
      operation:'install_local_archive',at:'2026-01-01T10:00:00.000Z'};
    const localInstall={modId,downloadId:id,installed:true,enabled,replayAllowed:false};
    localInstalls.push({attempt:{...common,parameters:{...context,requestId:common.requestId,
      archivePath:resolve(modId+'.zip'),sha256:item.sha256,size}},
      completion:{...common,modId,downloadId:id,operationCompleted:true,installedRecordVerified:true,
        enabled:false,diskDeploymentVerified:false,verificationRequired:VERIFICATION,archiveSha256Verified:true,
        payloadFilesVerified:item.files},localInstall,terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
      incompleteCompletionObserved:false,receiptIssues:[],failure:null,interlock:null,
      download:[{id,state:'finished',terminalObserved:true}]});
    logs.push(common.at+' [INFO] [RENDERER] lookup mod meta info '+JSON.stringify({dlId:id,md5}));
  }
  const archiveProofText=JSON.stringify(proofs.reverse());
  if(includeInventory)input.inventory=cleanupInventory({getState:()=>native},
    {activeGameId:()=>gameId,activeProfileId:()=>profileId},{testModReference:()=>false},{gameId,profileId});
  return {native,observation,input:{...input,archiveProofText,
    archiveProofSHA256:hash(archiveProofText),
    rendererLog:logs.join('\n'),localInstalls}};
}

export function initialCacheFixture(gameId,profileId,{count=13,fingerprints=false,mutate=()=>{}}={}){
  const ids=Array.from({length:count},(_,i)=>'dev-'+String(i).padStart(2,'0'));
  return {
    localIds:ids,
    ids:fingerprints?ids:undefined,
    prepare({mods,downloads,profiles}){
      for(const [i,id] of ids.entries()){
        const modId='Fixture-DEV-'+i,fileMD5=hash(id).slice(0,32),size=100+i;
        mods[gameId][modId]={id:modId,archiveId:id,type:'',state:'installed',installationPath:modId,
          attributes:{fileMD5,downloadGame:gameId}};
        profiles[profileId].modState[modId]={enabled:i%2===0};
        downloads.files[id]={state:'finished',game:[gameId],installed:{gameId,modId},
          urls:[],localPath:modId+'.zip',fileMD5,fileTime:1,size,received:size,
          modInfo:i%2?{source:'unknown'}:{}};
      }
    },
    hydrate({downloads}){
      for(const id of ids){
        const file=downloads.files[id];
        file.modInfo={source:'unknown',meta:{fileMD5:file.fileMD5,fileSizeBytes:file.size,
          gameId,fileVersion:'',sourceURI:'',expires:1800000000000}};
      }
      mutate(downloads.files[ids.at(-1)]);
    }
  };
}

// Produce the two observations with the actual projection readers. The only
// older owner remains active while both new Nexus owners register disabled.
export function observations(plan,{scope,context,manifest},zip,count=1){
  const {gameId,profileId}=scope;
  const cache=initialCacheFixture(gameId,profileId,{count});
  const mods={},files={},profiles={[profileId]:{id:profileId,gameId,modState:{}}};
  const native={settings:{profiles:{nextProfileId:profileId},
    automation:{deploy:false,start:false,enable:false,install:false,minimized:true}},
    persistent:{profiles,mods:{[gameId]:mods},downloads:{files}}};
  const api={getState:()=>native},selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const observe=()=>{
    const state=readCollectionReleaseState(api,selectors,scope);
    return {context,state,deploymentManifestSHA256:manifest,
      stateSHA256:createHash('sha256').update(JSON.stringify(state)).digest('hex')};
  };
  for(const {selection:s} of plan.rows)
    files[s.downloadId]={state:'finished',game:[gameId],size:s.size,localPath:s.fileName};
  cache.prepare(native.persistent);
  if(zip){
    const file=files[cache.localIds[0]];
    file.fileMD5=mods[file.installed.modId].attributes.fileMD5=createHash('md5').update(zip).digest('hex');
    file.received=file.size=zip.length;
  }
  const before=observe();
  cache.hydrate(native.persistent);
  const markers=plan.rows.map(({selection:s})=>{
    const {ownerId,downloadId,nexusModId,nexusFileId,version,md5,size}=s;
    mods[ownerId]={id:ownerId,state:'installed',archiveId:downloadId,installationPath:ownerId,type:'',
      attributes:{modId:nexusModId,fileId:nexusFileId,version,fileMD5:md5,source:'nexus',downloadGame:gameId}};
    files[downloadId].installed={gameId,modId:ownerId};
    return {nexusModId,nexusFileId,availability:'finished',duplicateCandidates:false,
      candidates:[{downloadId,state:'finished',size,installedModId:ownerId}]};
  });
  const packet={plan,before,after:observe(),host:cacheHost(),
    downloadMarkers:{status:'ok',observationComplete:true,context,gameId,errors:[],files:markers}};
  const {input}=withLocalEvidence({input:packet,native},cache.localIds);
  // A prior local install, then a lookup inside the candidate's process window.
  for(const rec of input.localInstalls)rec.attempt.at=rec.completion.at='2025-12-31T12:00:00.000Z';
  input.rendererLog=input.rendererLog.replaceAll('2026-01-01T10:00:00.000Z','2026-01-01T00:00:15.000Z');
  return input;
}

export async function retained(t,edit=()=>{},stamp,late=false,chain){
  let plan,input,stock;
  const pins=await fixture(t,2,{late,chain,edit(name,row){
    if(name==='LAUNCH.json')plan=JSON.parse(JSON.stringify(row));
    if(name==='before-native.json'){
      input=observations(plan,row,undefined,chain?.cacheCount);
      if(stamp)input.rendererLog=stamp+input.rendererLog.slice(24);
      stock={...structuredClone(input),host:cacheHost(true)};
      row.stateSHA=input.before.stateSHA256;
    }
    if(row?.comparison){
      row.snapshot.stateSHA=input.after.stateSHA256;
      row.snapshot.inventoryCount=input.downloadMarkers.inventoryCount;
      row.comparison=inspectInitialCacheRegistration(name==='restore/PERSISTED-READBACK.json'?stock:input);
      row.ownerDigests=plan.rows.map(r=>input.after.state.raw.mods.find(m=>m.id===r.selection.ownerId).recordSHA256);
      edit(row);
    }
  }});
  return {pins,pair:{candidate:input,stock}};
}
