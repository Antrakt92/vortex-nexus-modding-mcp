import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {join,win32} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import hosts from './official-vortex-hosts.cjs';
import {inspectTrackedWindowCounts} from './tracked-window-counts.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const cli=fileURLToPath(new URL('./tracked-window-counts.mjs',import.meta.url));
const id=n=>({schema:'win-file-id128/1',volumeSerialNumber:'763',fileId:String(n)});
const generation=utc=>String((BigInt(Date.parse(utc))+11644473600000n)*10000n);
const official=hosts.officialLocalInstallHost('2.12.0');

// Only sibling JSON records exist. No process, archive or installation is required.
async function fixture(t,count,{patched=false,edit=()=>{}}={}) {
  const root=fixtures.fixtureDirectory(t,fileURLToPath(new URL('../../../local-state/',import.meta.url)),'count-');
  await fs.mkdir(join(root,'restore'));
  const emit=async(name,value)=>{
    const row=structuredClone(value);
    edit(name,row);
    const bytes=row===undefined?'':JSON.stringify(row)+'\n';
    await fs.writeFile(join(root,name),bytes,{flag:'wx'});
    return hash(bytes);
  };
  const sessionId='a'.repeat(32),profileId='profile-test',gameId='cyberpunk2077';
  const stage='D:\\Synthetic\\Stage',runtimeWorkspace='D:\\Synthetic\\Workspace';
  const receipts=win32.join(runtimeWorkspace,'local-state','vortex-agent-build','receipts');
  const ordinaryLock=win32.join(receipts,'mutation.lock'),dialogLock=win32.join(receipts,'native-dialog-control','mutation.lock');
  const rows=Array.from({length:count},(_,i)=>{
    const row={selection:{profileId,ownerId:'Owner '+i,downloadId:'download-'+i,nexusModId:101+i,nexusFileId:997+i,
        fileName:'Owner '+i+'.zip',size:100+i,md5:hash('md5'+i).slice(0,32),version:'1.0',installTime:'2026-01-01T00:00:00.000Z'},
      format:'zip',archiveSHA256:hash('zip'+i),archiveGenerationSHA256:hash('generation'+i),
      files:[{path:'r6/a.reds',bytes:i+1,sha256:hash('file'+i)}]};
    edit('request',row);
    return {...row,requestSHA256:hash(JSON.stringify(row))};
  });
  const deploymentManifestSHA256=hash('manifest'),bundle=hash('bundle');
  const game='D:\\Synthetic\\Game',downloads='D:\\Synthetic\\Downloads';
  const filesystemIds={gamePath:'763:10',stagingPath:'763:11',downloadPath:'763:12'};
  const context={gameId,profileId,gamePath:game,stagingPath:stage,downloadPath:downloads,filesystemIds};
  const exe='D:\\Synthetic\\Candidate\\Vortex.exe',stockExecutable='C:\\Program Files\\Vortex\\Vortex.exe';
  const exeSHA256=official.provenance.vortexExeSha256,appAsarSHA256=hash('candidate');
  const main=(pid,exe,creationCim)=>({name:'Vortex.exe',pid,parent:12,role:'main',exe,creationCim,generation:generation(creationCim)});
  const original=main(313,stockExecutable,'2025-12-31T23:59:49.000Z');
  const candidate=main(325,exe,'2026-01-01T00:00:05.000Z');
  const restored=main(421,stockExecutable,'2026-01-01T00:01:04.000Z');
  const launchSHA256=await emit('LAUNCH.json',{schema:patched?'tracked-owner-patched-launch/1':'tracked-owner-launch/1',
    approved:true,exclusiveWindow:true,sessionId,gameId,profileId,appVersion:'2.12.0',stage,runtimeWorkspace,
    game,downloads,filesystemIds,rows,deploymentManifestSHA256,exe,exeSHA256,appAsarSHA256});
  const scope={launchSHA256,sessionId};
  async function close(prefix,process,beforeNativeSHA256,extra={},restoreReview={}) {
    const role=prefix?'candidate-to-stock':'stock-to-candidate';
    const atUTC=prefix?'2026-01-01T00:01:00.000Z':'2026-01-01T00:00:00.000Z';
    const queueReaderSHA256=hash('reader');
    const close={priorMainPid:process.pid,priorMainCreationTime:process.generation,mode:'reviewed-native-normal-close'};
    const evidence={beforeNativeSHA256,retainedBundleSHA256:bundle,hostSHA256:hash('host')};
    const rootReviewSHA256=await emit(prefix+'ROOT-RESTART-REVIEW.json',{...evidence,queueReaderSHA256,close,
      schema:'vortex-private-driver-restart-close-review/1',nativeCloseApproved:true,restartOnly:true,
      exclusiveWindowConfirmed:true,updaterUpgradeAuthorized:false,runtimeWorkspace,trackedOwnerSessionId:sessionId,
      trackedOwnerLedger:root,trackedOwnerLaunchSHA256:launchSHA256,trackedOwnerRole:role,
      issuedAtUTC:atUTC,expiresAtUTC:'2026-01-01T00:05:00.000Z',...restoreReview});
    const common={...close,...evidence,rootReviewSHA256};
    const closeIntentSHA256=await emit(prefix+'RESTART-CLOSE-INTENT.json',{...common,
      schema:'vortex-private-driver-restart-close-intent/1',atUTC,windows:[1],logOffset:32,logPrefixTailSHA256:hash('log'),
      queueReaderSHA256,hostExeSHA256:exeSHA256,hostAsarSHA256:prefix?appAsarSHA256:official.appAsarSha256});
    const closeDispatchSHA256=await emit(prefix+'RESTART-CLOSE-DISPATCH.json',{posted:1,atUTC,forceUsed:false});
    const closeResultSHA256=await emit(prefix+'RESTART-CLOSE-RESULT.json',{...common,forceUsed:false,
      allVortexProcessesExited:true,schema:'vortex-private-driver-restart-close-result/1',
      observedAtUTC:prefix?'2026-01-01T00:01:02.500Z':'2026-01-01T00:00:02.000Z'});
    return emit(prefix+'close-binding.json',{...scope,schema:'tracked-owner-close-binding/1',closeIntentSHA256,
      closeResultSHA256,closeDispatchSHA256,role,...extra});
  }
  const initial=await emit('before-native.json',{scope:{gameId,profileId},context,main:original,
    bundle,stateSHA:hash('before'),manifest:deploymentManifestSHA256});
  const {pid:mainPid,generation:mainGeneration}=candidate;
  const startSHA256=await emit('start-observed.json',{...scope,mainPid,mainGeneration,retainedBundleSHA256:bundle,
    mainCreationCim:candidate.creationCim,stockExeSHA256:exeSHA256,stockAppAsarSHA256:official.appAsarSha256,
    closeBindingSHA256:await close('',original,initial)});
  const trackedOwnerWindowIntentSHA256=await emit('window-intent.json',{schema:'tracked-owner-window-intent/1',
    ...scope,startSHA256,ordinaryLock,dialogLock,rendererPid:329,rendererGeneration:generation('2026-01-01T00:00:06.000Z'),
    atUTC:'2026-01-01T00:00:10.000Z'});
  const results=[],installed=[],owners=[];
  for(const [index,{selection,files,requestSHA256}] of rows.entries()){
    const {ownerId,downloadId,nexusModId,nexusFileId}=selection,operationId='op_'+String(index+1).repeat(32);
    const binding={operationId,requestSHA256},parentIdentity=id(11),directoryIdentity=id(100+index);
    const heldFiles=files.map(f=>({...f,destinationIdentity:id(200+index)}));
    await emit(operationId+'.intent.json',{schema:'tracked-owner-custody/1',...binding,ownerId,parentIdentity,
      destinationParent:stage,files:files.map(f=>({...f,sourceRelative:'member-0000'}))});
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
    const registrationReceiptSHA256=await emit(operationId+'.registration.json',{...registration,nativeReceiptSHA256});
    const control={...binding,action:'release',registrationReceiptSHA256};
    await emit(operationId+'.release-intent.json',control);
    const terminal={phase:'released',...control};
    await emit(operationId+'.released.json',terminal);
    results.push({fileId:nexusFileId,operationId,terminal});
    installed.push({ownerId,downloadId,nexusModId,nexusFileId,enabled:false,...(patched?{recordSHA256:hash(ownerId)}:{})});
    owners.push({ownerId,files:1,bytes:files[0].bytes,destinationIdentity:directoryIdentity});
  }
  const windowSHA256=await emit('window-dispatched.json',{schema:'tracked-owner-window-dispatched/1',...scope,
    results,persistenceVerified:false,retainedMutationLock:ordinaryLock,retainedDialogLock:dialogLock});
  const capture=main=>({
    snapshot:{main,bundle,stateSHA:hash('after'),manifest:deploymentManifestSHA256,context,inventoryCount:200},
    comparison:{schema:'tracked-owner-persisted-readback/1',gameId,profileId,installed,profilesUnchanged:true,
      beforeStateSHA256:hash('before'),afterStateSHA256:hash('after'),deploymentManifestSHA256,
      existingModsAndRulesUnchanged:true,otherDownloadsUnchanged:true,nativeEffects:false},
    staging:{schema:'tracked-owner-staging-readback/1',owners,stagedPayloadsVerified:true,nativeEffects:false},
  });
  const before=await emit('restore/before-native.json',capture(candidate));
  const lockSHA256=hash('lock'),dialogLockSHA256=hash('dialog');
  const closeBindingSHA256=await close('restore/',candidate,before,{startSHA256,windowSHA256,lockSHA256,dialogLockSHA256},
    {trackedOwnerWindowIntentSHA256,trackedOwnerStartSHA256:startSHA256,trackedOwnerWindowDispatchedSHA256:windowSHA256,
      trackedOwnerOrdinaryLockSHA256:lockSHA256,trackedOwnerDialogLockSHA256:dialogLockSHA256,
      trackedOwnerOrdinaryLockGeneration:'1:2:3:4',trackedOwnerDialogLockGeneration:'1:5:3:5'});
  const stockSHA256=await emit('restore/stock-start-observed.json',{...scope,closeBindingSHA256,
    schema:'tracked-owner-stock-start-observed/1',mainPid:restored.pid,mainGeneration:restored.generation,
    mainCreationCim:restored.creationCim,observedAtUTC:'2026-01-01T00:01:03.000Z',stockExecutable,
    approved:false,persistenceVerified:false,heldLockSHA256:lockSHA256,heldDialogLockSHA256:dialogLockSHA256,
    previousMainPid:mainPid,previousMainGeneration:mainGeneration});
  const readbackSHA256=await emit('restore/PERSISTED-READBACK.json',capture(restored));
  const baselineSHA256=await emit('PROTECTED-DEPLOY-BASELINE.json',{manifestSHA256:deploymentManifestSHA256,
    files:{'existing.dat':{owner:'Existing',sha256:hash('example'),bytes:7,device:1,fileIndex:22}}});
  const deploymentSHA256=await emit('restore/PROTECTED-DEPLOYMENT-READBACK.json',{schema:'tracked-owner-protected-deployment/1',
    profileId,baselineSHA256,manifestSHA256:deploymentManifestSHA256,files:1,bytes:7,
    hardlinkIdentityAndBytesMatch:true,newOwnersDeployed:false,nativeEffects:false});
  return {file:join(root,'LAUNCH.json'),launchSHA256,stockSHA256,readbackSHA256,deploymentSHA256};
}

for(const count of [1,3,8])test('all released rows counted after stock readback: '+count,async t=>{
  const input=await fixture(t,count,{patched:count===3});
  const result=await inspectTrackedWindowCounts(input);
  for(const key of ['planned','dispatched','released','installedDisabled','stagedOwners','stagedFiles'])
    assert.equal(result[key],count,key);
  for(const key of ['nativeEffects','settlementAllowed','retryAllowed'])assert.equal(result[key],false,key);
  assert.deepEqual(result.durationsMs,{stockClose:2000,stockClosedToWindowIntent:8000,
    windowIntentToCandidateCloseIntent:50000,candidateClose:2500});
  assert.doesNotMatch(JSON.stringify(result),/Owner |download-|profile-test|Synthetic|\.reds/);
});

test('read-only CLI requires all four pins and leaves the ledger unchanged',async t=>{
  const input=await fixture(t,3,{patched:true}),dir=join(input.file,'..');
  const args=Object.values(input);
  const names=await fs.readdir(dir,{recursive:true});
  const run=args=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  const result=run(args);
  assert.equal(result.status,0,result.stderr+result.stdout);
  assert.equal(JSON.parse(result.stdout).installedDisabled,3);
  assert.deepEqual(await fs.readdir(dir,{recursive:true}),names);
  for(const key of Object.keys(input).slice(1))
    await assert.rejects(inspectTrackedWindowCounts({...input,[key]:hash('wrong')}),/PIN/);
  const bad=run(args.slice(0,-1));
  assert.equal(bad.status,1);
  assert.doesNotMatch(bad.stdout+bad.stderr,/installedDisabled|Synthetic|LAUNCH\.json/);
});

test('a stale matching stock process in both receipts still predates the shutdown',async t=>{
  const input=await fixture(t,1,{edit(name,row){
    const creationCim='2025-12-31T23:59:49.000Z';
    if(name==='restore/stock-start-observed.json')Object.assign(row,{mainGeneration:generation(creationCim),mainCreationCim:creationCim});
    if(name==='restore/PERSISTED-READBACK.json')Object.assign(row.snapshot.main,{generation:generation(creationCim),creationCim});
  }});
  await assert.rejects(inspectTrackedWindowCounts(input),/TRACKED_COUNTS_/);
});

test('missing timestamp omits only dependent intervals',async t=>{
  const input=await fixture(t,1,{edit(name,row){if(name==='window-intent.json')delete row.atUTC;}});
  assert.deepEqual((await inspectTrackedWindowCounts(input)).durationsMs,{stockClose:2000,candidateClose:2500});
});

test('historical Windows timestamp and large file ID fields are read without a new identity claim',async t=>{
  const input=await fixture(t,1,{edit(name,row){
    if(name==='RESTART-CLOSE-INTENT.json')row.atUTC=row.atUTC.replace('.000Z','.0000000Z');
    if(name==='PROTECTED-DEPLOY-BASELINE.json')row.files['existing.dat'].fileIndex=2**57;
  }});
  const r=await inspectTrackedWindowCounts(input);
  assert.equal(r.durationsMs.stockClose,2000);
  assert.equal(r.status,'evidence_only');
});

for(const [name,target,edit] of [
  ['archive without hash','request',r=>delete r.archiveSHA256],
  ['archive without generation','request',r=>delete r.archiveGenerationSHA256],
  ['member without installation time','request',r=>delete r.selection.installTime],
  ['member timestamp after stock close began','request',r=>r.selection.installTime='2026-01-01T00:00:00.001Z'],
  ['substituted archive under prior request','LAUNCH.json',r=>r.rows[0].archiveSHA256=hash('other')],
  ['missing deployment identity','PROTECTED-DEPLOY-BASELINE.json',r=>delete r.files['existing.dat'].fileIndex],
  ['invalid protected path','PROTECTED-DEPLOY-BASELINE.json',r=>r.files={'../other':r.files['existing.dat']}],
  ['short dispatch','window-dispatched.json',r=>r.results.pop()],
  ['missing installed owner','both',r=>r.comparison.installed.pop()],
  ['reordered installed owners','both',r=>r.comparison.installed.reverse()],
  ['duplicate installed owner','both',r=>r.comparison.installed[2]=r.comparison.installed[1]],
  ['enabled owner','both',r=>r.comparison.installed[0].enabled=true],
  ['missing patched fingerprint','both',r=>delete r.comparison.installed[0].recordSHA256],
  ['wrong staged files','both',r=>r.staging.owners[1].files++],
  ['changed staging identity','both',r=>r.staging.owners[1].destinationIdentity=id(999)],
  ['stock generation','restore/PERSISTED-READBACK.json',r=>r.snapshot.main.generation='134410178000000000'],
  ['forced stock dispatch','RESTART-CLOSE-DISPATCH.json',r=>r.forceUsed=true],
  ['forced candidate dispatch','restore/RESTART-CLOSE-DISPATCH.json',r=>r.forceUsed=true],
  ['no dispatch proof','close-binding.json',r=>delete r.closeDispatchSHA256],
  ['bad dispatch hash','restore/close-binding.json',r=>r.closeDispatchSHA256=hash('other')],
  ['unapproved first close','ROOT-RESTART-REVIEW.json',r=>r.nativeCloseApproved=false],
  ['approval later in the same millisecond','ROOT-RESTART-REVIEW.json',r=>r.issuedAtUTC='2026-01-01T00:00:00.0000001Z'],
  ['expired return review','restore/ROOT-RESTART-REVIEW.json',r=>r.expiresAtUTC='2026-01-01T00:01:01.000Z'],
  ['unrelated lock','restore/ROOT-RESTART-REVIEW.json',r=>r.trackedOwnerOrdinaryLockSHA256=hash('other')],
  ['both lock generations claim the same file','restore/ROOT-RESTART-REVIEW.json',r=>r.trackedOwnerDialogLockGeneration='1:2:3:5'],
  ['other stock lock','restore/stock-start-observed.json',r=>r.heldDialogLockSHA256=hash('other')],
  ['missing stock executable','restore/stock-start-observed.json',r=>delete r.stockExecutable],
  ['wrong original ASAR','start-observed.json',r=>r.stockAppAsarSHA256=hash('other')],
  ['inconsistent process creation','restore/stock-start-observed.json',r=>r.mainCreationCim='2026-01-01T00:01:05.000Z'],
  ['missing stock observation','restore/stock-start-observed.json',r=>delete r.observedAtUTC],
  ['missing approval field','restore/stock-start-observed.json',r=>delete r.approved],
  ['premature persistence claim','restore/stock-start-observed.json',r=>r.persistenceVerified=true],
  ['wrong before-state in both captures','both',r=>r.comparison.beforeStateSHA256=hash('other')],
  ['wrong before process','before-native.json',r=>r.main.pid++],
  ['changed patched fingerprint','restore/PERSISTED-READBACK.json',r=>r.comparison.installed[0].recordSHA256=hash('other')],
  ['protected download drift','both',r=>r.comparison.otherDownloadsUnchanged=false],
  ['deployment changed','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.newOwnersDeployed=true],
  ['missing deployment count','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>delete r.files],
  ['zero deployment count','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.files=0],
  ['extra deployment count','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.files++],
  ['wrong deployed bytes','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.bytes++],
  ['bad deployment baseline','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.baselineSHA256=hash('other')],
  ['newly installed owner already deployed','PROTECTED-DEPLOY-BASELINE.json',r=>r.files['existing.dat'].owner='OWNER 1'],
  ['cross-session evidence','restore/close-binding.json',r=>r.sessionId='f'.repeat(32)],
  ['different roots in both captures','both',r=>r.snapshot.context.filesystemIds.stagingPath='763:99'],
  ['explicit strict hold','both',r=>r.comparison.strictReadbackRefused=true],
  ['reversed timestamps','window-intent.json',r=>r.atUTC='2026-01-01T00:00:01.000Z'],
])test('refuses '+name,async t=>{
  const input=await fixture(t,3,{patched:true,edit(file,row){
    if(file===target || target==='both' && ['restore/before-native.json','restore/PERSISTED-READBACK.json'].includes(file))
      edit(row);
  }});
  await assert.rejects(inspectTrackedWindowCounts(input),/^Error: TRACKED_(BATCH|COUNTS|START)_/);
});
