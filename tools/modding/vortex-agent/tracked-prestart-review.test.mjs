import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import hosts from './official-vortex-hosts.cjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {inspectTrackedPrestartReview as inspect} from './tracked-prestart-review.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import candidate from './native-patches/vortex-2.12.0/update.json' with {type:'json'};

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const iso=s=>new Date(Date.UTC(2026,0,1,0,0,s)).toISOString();
const generation=s=>String((BigInt(Date.parse(iso(s)))+11644473600000n)*10000n);
const cli=fileURLToPath(new URL('./tracked-prestart-review.mjs',import.meta.url));
const run=input=>spawnSync(process.execPath,[cli,'--check',...Object.values(input)],{encoding:'utf8',windowsHide:true});

async function fixture(t,edit=()=>{}){
  const dir=fixtures.fixtureDirectory(t,tmpdir(),'prestart-');
  const root=path.join(dir,'prior'),second=path.join(dir,'next');
  const gameId='cyberpunk2077',profileId='profile',mode='reviewed-native-normal-close';
  const context={gameId,profileId,gamePath:'D:\\Game',stagingPath:'D:\\Stage',downloadPath:'D:\\Downloads',
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
  const initial=readCollectionReleaseState({getState:()=>({
    settings:{automation:{deploy:false,install:false,enable:false,start:true,minimized:true}},
    persistent:{
      mods:{[gameId]:{old:{state:'installed',archiveId:'previous'}}},
      profiles:{[profileId]:{gameId,modState:{old:{enabled:true}}}},
      downloads:{files:{one:{state:'finished',game:[gameId],size:20,localPath:'one.zip'},
        two:{state:'finished',game:[gameId],size:20,localPath:'two.zip'}}},
    },
  })},{activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId});
  edit('projection',initial);
  const stock=hosts.officialLocalInstallHost('2.12.0');
  const hostExeSHA256=stock.provenance.vortexExeSha256,hostAsarSHA256=stock.appAsarSha256;
  const deploymentManifestSHA256=hash('deploy'),retainedBundleSHA256=hash('adapter');
  async function emit(folder,name,value){
    edit((folder===dir?'':path.basename(folder)+'/')+name,value);
    const bytes=typeof value==='string'?value:JSON.stringify(value);
    await fs.writeFile(path.join(folder,name),bytes,{flag:'wx'});
    return hash(bytes);
  }
  async function window(folder,offset,pid,session){
    await fs.mkdir(folder);
    const entry={sessionId:session.repeat(32),started:offset};
    edit(path.basename(folder),entry);
    const state=structuredClone(initial);
    edit(path.basename(folder)+'/state',state);
    const stateSHA256=hash(JSON.stringify(state)),observedAtUTC=iso(offset+10);
    const selection={profileId,ownerId:'one',nexusModId:12,nexusFileId:34,downloadId:'one',fileName:'one.zip',
      size:20,md5:'d'.repeat(32),version:'1.0',installTime:iso(offset+11)};
    const archiveSHA256=hash('one'),archiveGenerationSHA256=hash('file-id');
    const rows=[{selection,archiveSHA256,archiveGenerationSHA256,format:'zip',
      files:[{path:'r6/scripts/test.reds',bytes:12,sha256:hash('member')}]}];
    const planned=[{ownerId:'one',nexusModId:12,nexusFileId:34,downloadId:'one',archiveName:'one.zip',archiveBytes:20,
      archiveSHA256,archiveGenerationSHA256,occupied:false,expectedEnabled:false}];
    edit('members',{planned,rows});
    const preflightSHA256=await emit(folder,'baseline.json',{
      schema:'tracked-side-by-side-window-observation/1',autoDeploy:false,activeCollection:false,
      deploymentManifestSHA256,observedAtUTC,context,protectedStateSHA256:stateSHA256,
      baseline:{stateSHA256,state,deploymentManifestSHA256,context},
      planned,
    });
    const trackedOwnerLaunchSHA256=await emit(folder,'LAUNCH.json',{
      schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,sessionId:entry.sessionId,gameId,profileId,
      appVersion:'2.12.0',exeSHA256:hostExeSHA256,appAsarSHA256:hash('candidate'),runtimeWorkspace:'D:\\Workspace',
      game:context.gamePath,stage:context.stagingPath,downloads:context.downloadPath,filesystemIds:context.filesystemIds,
      deadline:Date.parse(iso(offset+100)),deploymentManifestSHA256,preflightSHA256,
      rows:rows.map(row=>({...row,requestSHA256:hash(JSON.stringify(row))})),
    });
    const main={name:'Vortex.exe',role:'main',pid,generation:generation(entry.started),exe:'C:\\Vortex\\Vortex.exe'};
    edit('main',main);
    const beforeNativeSHA256=await emit(folder,'before-native.json',{scope:{gameId,profileId},context,
      manifest:deploymentManifestSHA256,bundle:retainedBundleSHA256,stateSHA:stateSHA256,main});
    const pins={beforeNativeSHA256,retainedBundleSHA256,hostSHA256:await emit(folder,'close.ps1','inert'),
      queueReaderSHA256:await emit(folder,'read-state.mjs','inert')};
    const close={mode,priorMainPid:pid,priorMainCreationTime:main.generation};
    const rootReviewSHA256=await emit(folder,'ROOT-RESTART-REVIEW.json',{...pins,close,
      schema:'vortex-private-driver-restart-close-review/1',trackedOwnerRole:'stock-to-candidate',
      nativeCloseApproved:true,restartOnly:true,exclusiveWindowConfirmed:true,updaterUpgradeAuthorized:false,
      trackedOwnerSessionId:entry.sessionId,trackedOwnerLaunchSHA256,trackedOwnerLedger:folder,
      runtimeWorkspace:'D:/Workspace',issuedAtUTC:iso(offset+12),expiresAtUTC:iso(offset+120)});
    return {...pins,...close,rootReviewSHA256};
  }
  const prior=await window(root,0,123,'a'),next=await window(second,40,321,'b');
  const intentPin=await emit(root,'RESTART-CLOSE-INTENT.json',{...prior,
    schema:'vortex-private-driver-restart-close-intent/1',hostExeSHA256,hostAsarSHA256,atUTC:iso(14),
    logOffset:12,logPrefixTailSHA256:hash('prefix'),windows:[42]});
  const dispatch=await emit(root,'RESTART-CLOSE-DISPATCH.json',{atUTC:iso(15),posted:1,forceUsed:false});
  const holdSHA256=await emit(dir,'hold.json',{session:'a'.repeat(32),closedPID:123,intent:intentPin,dispatch,
    logSHA:hash('tail'),cleanAppEnd:true,duckDBMarkerMissing:true,closeAccepted:false,dispatchToCandidate:false});
  const recoveredSHA256=await emit(dir,'stock.json',{content:[{type:'text',text:JSON.stringify(initial)}]});
  const recovered=path.join(dir,'stock.json');
  await fs.utimes(recovered,new Date(iso(45)),new Date(iso(45)));
  return {intent:path.join(root,'RESTART-CLOSE-INTENT.json'),hold:path.join(dir,'hold.json'),holdSHA256,
    recovered,recoveredSHA256,nextReview:path.join(second,'ROOT-RESTART-REVIEW.json'),nextReviewSHA256:next.rootReviewSHA256};
}

test('update prestart compares each independently pinned review with its complete baseline',async t=>{
  const pkg={nexusModId:12,nexusFileId:34,version:'1.0',archiveSHA256:hash('one'),archiveMD5:'d'.repeat(32),
    archiveBytes:20,files:[{path:'r6/scripts/test.reds',bytes:12,sha256:hash('member')}]};
  const payloadText=JSON.stringify({packages:[pkg]});
  const review={schema:'tracked-single-window/1',profileId:'profile',sources:[{kind:'original',payloadText,
    packages:[{format:'zip',downloadId:'one',requestId:'download-request-one',archiveFilename:'owner.zip',
      version:pkg.version,bytes:pkg.archiveBytes,md5:pkg.archiveMD5,sha256:pkg.archiveSHA256,modId:pkg.nexusModId,
      fileId:pkg.nexusFileId,manifestSHA256:hash(payloadText)}]}]};
  const {windows:[window]}=prepareTrackedUpdate(review);
  let baseline;
  const input=await fixture(t,(name,record)=>{
    if(name==='members')Object.assign(record.planned[0],{ownerId:'owner',archiveName:'owner.zip'});
    if(name.endsWith('/baseline.json'))baseline=record;
    if(name.endsWith('/LAUNCH.json')){
      const {rows,updateReviewSHA256,updateBaselineSHA256}=prepareWindowRows(window,baseline);
      Object.assign(record,{schema:updateSchema,appAsarSHA256:candidate.candidateAsarSHA256,
        rows,updateReviewSHA256,updateBaselineSHA256});
    }
  });
  const files=[input.intent,input.nextReview].map(p=>path.join(path.dirname(p),'UPDATE-REVIEW.json'));
  for(const file of files)await fs.writeFile(file,JSON.stringify(review,null,2),{flag:'wx'});
  const report=await inspect(input);
  assert.equal(report.planned,1);
  assert.equal(report.retryAllowed,false);
  for(const file of files){
    await fs.writeFile(file,JSON.stringify({...review,profileId:'other'}));
    await assert.rejects(inspect(input),/REVIEW|PIN/);
    await fs.writeFile(file,JSON.stringify(review));
  }
});

test('prestart refuses an unbound review in either legacy window',async t=>{
  const input=await fixture(t);
  for(const anchor of [input.intent,input.nextReview]){
    const file=path.join(path.dirname(anchor),'UPDATE-REVIEW.json');
    await fs.writeFile(file,'{}',{flag:'wx'});
    await assert.rejects(inspect(input),/TRACKED_PRESTART_EXTRA_EVIDENCE/);
    await fs.unlink(file);
  }
});

test('a later stock match is evidence only and does not synthesize a close receipt',async t=>{
  const input=await fixture(t),root=path.dirname(input.intent);
  const before=await fs.readdir(root);
  const result=await inspect(input);
  assert.equal(result.status,'evidence_only');
  assert.equal(result.stockProjectionMatched,true);
  assert.notEqual(result.sessionId,result.nextSessionId);
  for(const key of ['priorStartEvidenceObserved','duckDBCloseVerified','closeAccepted','nativeEffects','diskDeploymentVerified',
    'launchAuthorized','retryAllowed','settlementAllowed'])assert.equal(result[key],false);
  const child=run(input);
  assert.equal(child.status,0,child.stdout+child.stderr);
  assert.deepEqual(JSON.parse(child.stdout),result);
  assert.deepEqual(await fs.readdir(root),before);
});

test('refuses any later candidate evidence in the old window, even empty or unrecognized files',async t=>{
  const input=await fixture(t),root=path.dirname(input.intent);
  await fs.mkdir(path.join(root,'restore'));
  for(const name of ['RESTART-CLOSE-RESULT.json','close-binding.json','start-intent.json','host-start.log',
    'start-observed.json','renderer-ready.json','window-intent.json','command-0.json','op_bad.held.json',
    'restore/stock-start-intent.json','other.json']){
    const file=path.join(root,name);
    await fs.writeFile(file,'',{flag:'wx'});
    await assert.rejects(inspect(input),/EXTRA_EVIDENCE/);
    await fs.unlink(file);
  }
});

for(const [name,target,edit,code] of [
  ['session reuse','next',x=>x.sessionId='a'.repeat(32),/REUSED_SESSION/],
  ['stale stock host','next',x=>x.started=1,/STALE_HOST/],
  ['freshly hashed state drift','next/state',x=>x.raw.mods[0].recordSHA256=hash('changed'),/DRIFT/],
  ['archive substitution','next/LAUNCH.json',x=>x.rows[0].archiveSHA256=hash('other'),/MEMBER/],
  ['different stock projection','stock.json',x=>x.content[0].text='{}',/STOCK_DRIFT/],
  ['expired close','prior/RESTART-CLOSE-DISPATCH.json',x=>x.atUTC=iso(121),/BINDING/],
  ['forced close','prior/RESTART-CLOSE-DISPATCH.json',x=>x.forceUsed=true,/CLOSE/],
  ['accepted close','hold.json',x=>x.closeAccepted=true,/HOLD/],
  ['candidate attempt','hold.json',x=>x.dispatchToCandidate=true,/HOLD/],
  ['wrong PID','hold.json',x=>x.closedPID=532,/CLOSE/],
])test('rejects '+name+' even under fresh file pins',async t=>{
  const input=await fixture(t,(key,x)=>{if(key===target)edit(x);});
  await assert.rejects(inspect(input),code);
});

test('identically incomplete state in all three snapshots cannot establish a stock match',async t=>{
  for(const edit of [
    x=>delete x.raw.serializationSchema, x=>{x.raw.mods=[];x.tags=[];}, x=>delete x.tags, x=>delete x.otherGames,
    x=>delete x.raw.gameDownloads,x=>x.raw.gameDownloads++,x=>delete x.raw.mods[0].recordSHA256,
    x=>delete x.raw.mods[0].fileOverridesSHA256,x=>delete x.raw.profiles[0].recordSHA256,
    x=>delete x.raw.downloads[0].recordSHA256,x=>delete x.raw.downloads[0].recordKeys,
    x=>delete x.raw.mods[0].state,x=>delete x.raw.mods[0].installationPath,x=>delete x.raw.downloads[1].state,
    x=>x.raw.downloads[0].recordKeys=[],x=>x.raw.downloads[0].recordKeys=['state'],
    x=>x.raw.downloads[0].recordKeys.push('installed'),
    x=>x.raw.downloads[0].state='paused',x=>x.raw.profiles[0].gameId='other',x=>x.automation.deploy=true,
    x=>x.raw.profiles[0].modState.old.enabled=false,x=>x.raw.downloads.push(x.raw.downloads[0]),
  ]){
    const input=await fixture(t,(key,x)=>{if(key==='projection')edit(x);});
    await assert.rejects(inspect(input),/TRACKED_(READBACK|PRESTART)_/,String(edit));
  }
});

test('retained captures cannot mask a pre-existing claim on the incoming owner or archive',async t=>{
  for(const edit of [
    x=>x.raw.mods[0].installationPath='ONE',
    x=>x.raw.mods[0].installationPath='one.installing',
    x=>x.raw.mods[0].attributes.fileMD5='D'.repeat(32),
    x=>x.raw.mods[0].state='installing',
    x=>x.raw.profiles[0].modState.ONE={enabled:true},
    x=>x.raw.profiles.push({...x.raw.profiles[0],id:'other',modState:{'oneXinstalling':{enabled:false}}}),
  ]){
    const input=await fixture(t,(key,x)=>{if(key==='projection')edit(x);});
    await assert.rejects(inspect(input),/TRACKED_PRESTART_(MEMBER|BASELINE)/,String(edit));
  }
});

test('preserve stock timestamp precision when ordering intent and dispatch',async t=>{
  for(const reversed of [false,true]){
    const input=await fixture(t,(key,row)=>{
      if(key==='prior/RESTART-CLOSE-INTENT.json') row.atUTC=iso(14).replace('.000Z','.0000010Z');
      if(key==='prior/RESTART-CLOSE-DISPATCH.json') row.atUTC=iso(14).replace('.000Z',reversed?'.0000009Z':'.0000011Z');
    });
    if(reversed)await assert.rejects(inspect(input),/PRESTART_CLOSE/);
    else assert.equal((await inspect(input)).launchAuthorized,false);
  }
});

test('invalid archive names, formats, member trees and missing pins fail under matching plans',async t=>{
  for(const edit of [
    (p,r)=>r.selection.fileName='changed.zip',(p,r)=>r.selection.size++, (p,r)=>r.format='rar5',
    (p,r)=>r.format='unknown', (p,r)=>{delete p.archiveSHA256;delete r.archiveSHA256;},
    (p,r)=>{delete p.archiveGenerationSHA256;delete r.archiveGenerationSHA256;},
    (p,r)=>delete r.selection.version,(p,r)=>r.selection.version=' ',
    (p,r)=>r.files.push({...r.files[0],path:'R6/Scripts'}),
    (p,r)=>r.files=[], (p,r)=>delete r.files[0].sha256, (p,r)=>r.files.push({...r.files[0],path:'R6/scripts/test.reds'}),
  ]){
    const input=await fixture(t,(key,x)=>{if(key==='members')edit(x.planned[0],x.rows[0]);});
    await assert.rejects(inspect(input),/TRACKED_PRESTART_MEMBER/,String(edit));
  }
});

test('two available downloads cannot mask duplicate owner, archive, file or download identities',async t=>{
  for(const field of ['none','ownerId','downloadId','nexusFileId','archiveSHA256','archiveGenerationSHA256','md5']){
    const input=await fixture(t,(key,{rows,planned})=>{
      if(key!=='members')return;
      const row=structuredClone(rows[0]),p=structuredClone(planned[0]);
      for(const [k,v] of Object.entries({ownerId:'two',downloadId:'two',nexusFileId:35}))
        if(k!==field)row.selection[k]=p[k]=v;
      row.selection.fileName=p.archiveName=p.ownerId+'.zip';
      for(const k of ['archiveSHA256','archiveGenerationSHA256'])if(k!==field)row[k]=p[k]=hash('two'+k);
      if(field!=='md5')row.selection.md5='e'.repeat(32);
      rows.push(row);
      planned.push(p);
    });
    if(field==='none')assert.equal((await inspect(input)).planned,2);
    else await assert.rejects(inspect(input),/TRACKED_PRESTART_DUPLICATE/,field);
  }
});

test('both main snapshots must identify an absolute local Vortex executable',async t=>{
  for(const exe of [undefined,'Vortex.exe','D:\\Vortex\\other.exe','D:\\Vortex\\..\\Vortex.exe','\\\\server\\app\\Vortex.exe']){
    const input=await fixture(t,(key,x)=>{if(key==='main')x.exe=exe;});
    await assert.rejects(inspect(input),/TRACKED_PRESTART_HOST/);
  }
});

test('rejects stale or missing recovery evidence and redacts paths on CLI failure',async t=>{
  const input=await fixture(t);
  for(const key of ['holdSHA256','recoveredSHA256','nextReviewSHA256'])
    await assert.rejects(inspect({...input,[key]:hash('other')}),/PIN/);
  await fs.utimes(input.recovered,new Date(iso(5)),new Date(iso(5)));
  await assert.rejects(inspect(input),/STOCK_CAPTURE/);
  await fs.unlink(input.recovered);
  const failed=run(input);
  assert.equal(failed.status,1);
  assert.deepEqual(JSON.parse(failed.stdout),{status:'held',code:'TRACKED_PRESTART_INVALID'});
  assert.equal(failed.stderr,'');
});

test('a late candidate intent cannot pass the final directory census',async t=>{
  const input=await fixture(t),root=path.dirname(input.intent);
  const readdir=fs.readdir;
  let visits=0;
  t.mock.method(fs,'readdir',async (file,options)=>{
    if(file===root && ++visits===2)await fs.writeFile(path.join(root,'start-intent.json'),'',{flag:'wx'});
    return readdir(file,options);
  });
  await assert.rejects(inspect(input),/EXTRA_EVIDENCE/);
  assert.equal(visits,2);
});

test('an identical copy replacing a pin during the review is a different file generation',async t=>{
  const input=await fixture(t);
  const open=fs.open;
  let visits=0;
  t.mock.method(fs,'open',async (file,flags)=>{
    if(file===input.recovered && ++visits===1){
      await fs.rename(input.hold,input.hold+'.prior');
      await fs.copyFile(input.hold+'.prior',input.hold);
    }
    return open(file,flags);
  });
  await assert.rejects(inspect(input),/PRESTART_CHANGED/);
});
