'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createCollectionWizardController,getCollectionWizardController}=require('./collection-wizard-controller.cjs');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {fixtureDirectory}=require('./test-fixture-directory.cjs');

async function trackedFixture(t,version='2.11.0'){
 const root=fixtureDirectory(t,path.join(require('./paths.cjs').workspace,'local-state','vortex-agent-tests'),'tracked-wizard-');
 const f=fixture(version,{reviewRoot:root,transitionTimeoutMs:200});
 const {gameId}=f.args,tag='reviewed',modId=112,fileId=394,destination='r6/scripts/test.reds';
 const archiveSHA='a'.repeat(64),memberSHA='b'.repeat(64),originalMD5='c'.repeat(32),originalCRC32='1234ABCD';
 const write=(name,bytes)=>{
  const file=path.join(root,...name.split('/'));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,bytes);
  return {file,hash:createHash('sha256').update(bytes).digest('hex')};
 };
 const recipe=write('collection-owner/collection.json','{}');
 const assetPath='patches/exact-owner/'+destination+'.diff';
 const asset=write('collection-owner/'+assetPath,'delta');
 const target=write('exact-owner/'+destination,'patched');
 const review={schema:'required-nexus-collection-review/1',candidateArchiveSHA256:archiveSHA,candidateArchiveBytes:12,
  recipeSHA256:recipe.hash,stagedRootFiles:{'collection.json':recipe.hash,[assetPath]:asset.hash},
  required:[{index:0,tag,modId,fileId,archiveBytes:345,originalSHA256:memberSHA,originalMD5,fileList:[]}],
  patches:[{tag,modId,fileId,destination,assetPath,originalCRC32,assetSHA256:asset.hash,targetSHA256:target.hash}]};
 const bytes=JSON.stringify(review);
 const trackedReviewSHA256=createHash('sha256').update(bytes).digest('hex');
 write(trackedReviewSHA256+'.json',bytes);
 f.owner.installationPath='collection-owner';
 f.owner.rules=[{type:'requires',phase:0,reference:{gameId,tag,versionMatch:'1.2.3',fileMD5:originalMD5,fileSize:345,
  repo:{repository:'nexus',campaign:'collection',gameId,modId,fileId}},extra:{},patches:{[destination]:originalCRC32}}];
 f.s.persistent.mods[gameId][tag]={state:'installed',archiveId:'member-archive',installationPath:'exact-owner'};
 f.s.persistent.downloads.files['member-archive']={state:'finished',game:[gameId],size:345,fileMD5:originalMD5,
  localPath:'member.7z',modInfo:{nexus:{ids:{gameId,modId,fileId}}}};
 const requests=[];
 const prove=async arg=>{requests.push(arg);return ()=>{};};
 const start={...f.args,trackedReviewSHA256,stagingPath:root};
 const done={...start,requestId:'done_request',action:'done'};
 await f.c.initialized;f.install();
 return {f,start,done,prove,requests,target,asset,archiveSHA,memberSHA};
}

for(const version of ['2.11.0','2.12.0'])test(version+' tracked wizard binds one review across Start and Done and verifies native owners and patched bytes',async t=>{
 const {f,start,done,prove,requests,target,archiveSHA,memberSHA}=await trackedFixture(t,version);
 await f.c.prepare(start,prove);
 assert.deepEqual(requests,[{downloadId:'archive',size:12,sha256:archiveSHA},{downloadId:'member-archive',size:345,sha256:memberSHA}]);
 f.c.click(start);
 f.c.verifyTransition(start,await f.c.waitForTransition(start));
 f.mode='finish';
 assert.equal((await f.c.readiness()).status,'ready');
 await assert.rejects(f.c.prepare({...done,trackedReviewSHA256:undefined},prove),/TRACKED_REVIEW_CHANGED/);
 f.s.persistent.mods.cyberpunk2077.reviewed.archiveId='other';
 await assert.rejects(f.c.prepare(done,prove),/TRACKED_SESSION_UNVERIFIED/);
 f.s.persistent.mods.cyberpunk2077.reviewed.archiveId='member-archive';
 fs.writeFileSync(target.file,'wrong');
 await assert.rejects(f.c.prepare(done,prove),/TRACKED_REVIEW_STAGED_CHANGED/);
 assert.equal(f.clicks,1);
 fs.writeFileSync(target.file,'patched');
 await f.c.prepare(done,prove);
 f.c.click(done);
 assert.equal(f.c.verifyTransition(done,await f.c.waitForTransition(done)),true);
 assert.equal(f.clicks,2);
});

test('a changed staged patch prevents the prepared native Install Now click',async t=>{
 const {f,start,prove,asset}=await trackedFixture(t);
 await f.c.prepare(start,prove);
 fs.writeFileSync(asset.file,'changed');
 assert.throws(()=>f.c.click(start),/TRACKED_REVIEW_STAGED_CHANGED/);
 assert.equal(f.clicks,0);
});
function fixture(hostVersion,extraOptions={},awaitUI=async()=>{}){
 const gameId='cyberpunk2077',profileId='profile';
 const s={persistent:{profiles:{profile:{gameId,name:'DEV'}},mods:{[gameId]:{}},downloads:{files:{}},nexus:{userInfo:{userId:1}}},
 settings:{profiles:{nextProfileId:profileId}},session:{collections:{sessionHistory:{}},notifications:{dialogs:[]}}};
 const owner={state:'installed',type:'collection',archiveId:'archive',rules:[],attributes:{collectionId:123,revisionId:456,revisionNumber:13,version:'13',customFileName:'Our Collection'}};
 const revision={id:456,revisionNumber:13,collection:{id:123,slug:'ours',game:{domainName:gameId}},gameVersions:[{reference:'2.31'}],modFiles:[]};
 let mode='idle',clicks=0,version='2.31',source=true,changeDuringFetch=()=>{};
 const api={events:new EventEmitter(),getState:()=>s,awaitUI,translate:(key,opts)=>key.replace(/\{\{(\w+)\}\}/g,(_,k)=>opts.replace[k]),
 ext:{nexusGetCollectionRevision:async()=>{changeDuringFetch();return revision;}}};
 let emitClose=true;
 const session=()=>{
  const rules=['2.11.0','2.12.0'].includes(hostVersion)?owner.rules:[];
  const mods=['2.11.0','2.12.0'].includes(hostVersion)?Object.fromEntries(rules.map(rule=>[
   rule.type+'_'+rule.reference.tag, rule.type==='requires'
    ?{type:rule.type,status:'installed',modId:rule.reference.tag,rule:structuredClone(rule)}
    :{type:rule.type,status:'ignored',rule:structuredClone(rule)},
  ])):{r:{type:'requires',status:'installed'}};
  return {sessionId:'session-new',collectionId:'owner',profileId,gameId,
   totalRequired:Object.values(mods).filter(row=>row.type==='requires').length,
   totalOptional:Object.values(mods).filter(row=>row.type==='recommends').length,mods};
 };
 const element={click(){clicks++;if(mode==='start'){
  s.session.collections.activeSession=session();
  if(['2.11.0','2.12.0'].includes(hostVersion))owner.rules=owner.rules.map(rule=>rule.type==='recommends'?{...rule,ignored:true}:rule);
  mode='working';
 }else if(mode==='finish'||mode==='optionalFinish'){
  const c=s.session.collections;
  if(['2.11.0','2.12.0'].includes(hostVersion)&&emitClose)api.events.emit('did-install-collection',gameId,'owner');
  c.sessionHistory[c.activeSession.sessionId]=c.activeSession;c.lastActiveSessionId=c.activeSession.sessionId;c.activeSession=undefined;mode='idle';
 }}};
 const modal={};
 const admit=async()=>{assert.equal(source,true);return {sourceAdmitted:true,hostVersion};};admit.revalidate=()=>{assert.equal(source,true);};
 const admitRead=async()=>({hostVersion});admitRead.revalidate=()=>true;
 const options={admitRead,selectors:{activeGameId:()=>gameId,activeProfileId:()=>profileId,discoveryByGame:()=>({path:'game'})},
 util:{findModByRef:()=>undefined,renderModName:m=>m.attributes.customFileName,getGame:()=>({getInstalledVersion:async()=>{changeDuringFetch();return version;}})},admit,pollMs:1,transitionTimeoutMs:5,
 inspectDOM:()=>mode==='idle'?{status:'idle',candidate:null}:mode==='working'?{status:'idle',candidate:null}:
 {status:'observed',phase:mode==='start'?'start':'finish',name:'Our Collection',revisionLabel:'Revision 13',selectedProfileLabel:mode==='start'?'DEV (Current)':null,
 buttons:mode==='start'?[{action:'later',enabled:true},{action:'install_now',enabled:true}]:mode==='optionalFinish'
 ?['no_thanks','view_optionals','install_optionals'].map(action=>({action,enabled:true}))
 :[{action:'done',enabled:true}],candidate:{element,modal}},...extraOptions};
 const args={requestId:'wizard_request_1',gameId,profileId,modId:'owner',archiveId:'archive',collectionId:123,revisionId:456,revisionNumber:13,action:'install_now'};
 const c=createCollectionWizardController(api,options);
 function install(){s.persistent.mods[gameId].owner=owner;s.persistent.downloads.files.archive={state:'finished',modInfo:{nexus:{revisionInfo:revision,ids:{collectionId:123,revisionId:456,revisionNumber:13,collectionSlug:'ours'}}}};mode='start';api.events.emit('did-install-mod',gameId,'archive','owner');}
 return {s,api,options,c,args,owner,revision,element,install,session,get clicks(){return clicks;},set mode(v){mode=v;},set emitClose(v){emitClose=v;},set version(v){version=v;},set source(v){source=v;},set changeDuringFetch(v){changeDuringFetch=v;}};
}
test('observed new owner starts and finishes via exact native session, one click each',async()=>{
 const f=fixture();await f.c.initialized;assert.equal((await f.c.readiness()).status,'idle');f.install();
 const observed=await f.c.readiness();assert.equal(observed.status,'ready');assert.equal(observed.modId,'owner');assert.equal(observed.sourceAdmitted,true);await f.c.prepare(f.args);f.c.validate(f.args);f.c.click(f.args);
 const result=await f.c.waitForTransition(f.args);assert.equal(result.transition,'started');f.c.verifyTransition(f.args,result);assert.equal(f.clicks,1);
 const done={...f.args,requestId:'wizard_request_2',action:'done'};f.mode='finish';assert.equal((await f.c.readiness()).status,'ready');await f.c.prepare(done);f.c.click(done);
 const finished=await f.c.waitForTransition(done);assert.equal(finished.transition,'finished');f.c.verifyTransition(done,finished);assert.equal(f.clicks,2);
});
for(const [label,change,pattern] of [
 ['version mismatch',f=>{f.version='2.30';},/GAME_VERSION_MISMATCH/],
 ['unknown version',f=>{f.version='0.0.0';},/GAME_VERSION_UNAVAILABLE/],
 ['metadata identity',f=>{f.revision.id=999;},/REVISION_METADATA_CHANGED/],
 ['missing embedded revision',f=>{delete f.s.persistent.downloads.files.archive.modInfo.nexus.revisionInfo;},/EMBEDDED_REVISION_REQUIRED/],
 ['download drift during version read',f=>{f.changeDuringFetch=()=>{f.revision.gameVersions=[];};},/DOWNLOAD_METADATA_CHANGED/],
 ['logout',f=>{f.s.persistent.nexus.userInfo=null;},/NEXUS_AUTH_REQUIRED/],
 ['dialog',f=>{f.s.session.notifications.dialogs.push({});},/NATIVE_DIALOG_PENDING/],
 ['rules before preparation',f=>{f.owner.rules=[{type:'requires',reference:{id:'new'}}];},/RULES_CHANGED/],
 ['context drift during metadata request',f=>{f.changeDuringFetch=()=>{f.s.settings.profiles.nextProfileId='other';};},/ACTIVE_CONTEXT_CHANGED/],
 ['owner drift during metadata request',f=>{f.changeDuringFetch=()=>{f.owner.attributes.collectionId=999;};},/NATIVE_DOWNLOAD_IDENTITY_CONFLICT/],
])test(`refuses ${label} before click`,async()=>{const f=fixture();await f.c.initialized;f.install();change(f);await assert.rejects(f.c.prepare(f.args),pattern);assert.equal(f.clicks,0);});
test('a late native game-version observation cannot prepare Install Now',async t=>{
 let elapsed=1000;
 t.mock.method(require('node:perf_hooks').performance,'now',()=>elapsed);
 const f=fixture();await f.c.initialized;f.install();
 f.changeDuringFetch=()=>{elapsed+=5000;};
 await assert.rejects(f.c.prepare(f.args),/GAME_VERSION_TIMEOUT/);
 assert.equal(f.clicks,0);
});
test('late UI initialization cannot bind a newly installed owner',async t=>{
 let elapsed=1000;
 t.mock.method(require('node:perf_hooks').performance,'now',()=>elapsed);
 const f=fixture(undefined,{},async()=>{elapsed+=180000;});
 await f.c.initialized;f.install();
 await assert.rejects(f.c.prepare(f.args),/BINDING_UNAVAILABLE/);
 assert.equal(f.clicks,0);
});
test('same event twice invalidates rather than rebinding',async()=>{const f=fixture();await f.c.initialized;f.install();f.api.events.emit('did-install-mod','cyberpunk2077','archive','owner');await assert.rejects(f.c.prepare(f.args),/BINDING_UNAVAILABLE/);});
test('resume cannot manufacture query binding',async()=>{const f=fixture();await f.c.initialized;f.install();f.api.events.emit('resume-collection','cyberpunk2077','owner');await assert.rejects(f.c.prepare(f.args),/BINDING_UNAVAILABLE/);});
test('preexisting owner is not a new installation even after same ID event',async()=>{const f=fixture();f.s.persistent.mods.cyberpunk2077.owner=f.owner;await f.c.initialized;f.install();await assert.rejects(f.c.prepare(f.args),/BINDING_UNAVAILABLE/);});
test('consumed click cannot repeat after native callback throws',async()=>{const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.element.click=()=>{throw Error('native-failure');};assert.throws(()=>f.c.click(f.args),/native-failure/);assert.throws(()=>f.c.click(f.args),/PREPARATION_REQUIRED/);await assert.rejects(f.c.prepare({...f.args,requestId:'other_request'}),/ACTION_ALREADY_CONSUMED/);});
test('no native transition is not success and cannot be retried',async()=>{const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.element.click=()=>{};f.c.click(f.args);await assert.rejects(f.c.waitForTransition(f.args),/TRANSITION_TIMEOUT/);await assert.rejects(f.c.prepare(f.args),/ACTION_ALREADY_CONSUMED/);});
test('a delayed poll cannot certify a wizard transition at the deadline',async t=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);
 f.element.click=()=>{};f.c.click(f.args);
 let elapsed=1000,wall=1000;const timers=[];
 t.mock.method(require('node:perf_hooks').performance,'now',()=>elapsed);
 t.mock.method(Date,'now',()=>wall);
 t.mock.method(globalThis,'setTimeout',(run,ms)=>{timers.push({run,ms});});
 const result=f.c.waitForTransition(f.args);
 assert.equal(timers.length,1);
 f.s.session.collections.activeSession=f.session();f.mode='working';
 elapsed=wall=1005;timers.shift().run();
 await assert.rejects(result,/COLLECTION_WIZARD_TRANSITION_TIMEOUT/);
 await assert.rejects(f.c.prepare(f.args),/ACTION_ALREADY_CONSUMED/);
});
test('another native session is not completion',async()=>{const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);f.s.session.collections.activeSession.collectionId='other';await assert.rejects(f.c.waitForTransition(f.args),/SESSION_IDENTITY_CHANGED/);});
test('Install Now retains the first matching native session through transition verification',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 const result=await f.c.waitForTransition(f.args);
 f.s.session.collections.activeSession.sessionId='replacement-session';
 assert.throws(()=>f.c.verifyTransition(f.args,result),/SESSION_IDENTITY_CHANGED/);
});
test('a queued question does not invalidate proof that the observed collection session started',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 f.s.session.notifications.dialogs.push({id:'member-question'});
 const result=await f.c.waitForTransition(f.args);
 assert.equal(result.transition,'started');
 assert.equal(f.c.verifyTransition(f.args,result),true);
 assert.equal(f.c.dialogBinding().sessionId,'session-new');
 assert.equal(f.clicks,1);
});
test('a question before any session starts leaves Install Now unverified',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);
 f.element.click=()=>{f.s.session.notifications.dialogs.push({id:'pre-session-question'});};
 f.c.click(f.args);
 await assert.rejects(f.c.waitForTransition(f.args),/NATIVE_DIALOG_PENDING/);
});
test('a question still blocks Done acknowledgement after clicking the finish modal',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 f.c.verifyTransition(f.args,await f.c.waitForTransition(f.args));
 const done={...f.args,requestId:'done_request',action:'done'};f.mode='finish';await f.c.prepare(done);f.c.click(done);
 f.s.session.notifications.dialogs.push({id:'finish-question'});
 await assert.rejects(f.c.waitForTransition(done),/NATIVE_DIALOG_PENDING/);
});
test('source generation change between prepare and click refuses',async()=>{const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.source=false;assert.throws(()=>f.c.click(f.args));assert.equal(f.clicks,0);});
test('controller registration is per API, not per HTTP request',async()=>{const f=fixture();const a=getCollectionWizardController(f.api,f.options),b=getCollectionWizardController(f.api,f.options);assert.equal(a,b);await a.initialized;});
test('dialog binding observes the consumed new session before the transition poll',async()=>{
 const f=fixture();await f.c.initialized;f.install();
 assert.throws(()=>f.c.dialogBinding(),/SESSION_IDENTITY_CHANGED/);
 await f.c.prepare(f.args);f.c.click(f.args);
 const b=f.c.dialogBinding();assert.equal(b.sessionId,'session-new');assert.equal(b.modId,'owner');assert.equal(b.collectionId,123);
 f.s.session.collections.activeSession.profileId='foreign';assert.throws(()=>f.c.dialogBinding(),/SESSION_IDENTITY_CHANGED/);
});
test('dialog binding cannot adopt a session before its Install Now effect',async()=>{
 const f=fixture();await f.c.initialized;f.install();
 f.s.session.collections.activeSession={sessionId:'unrequested',collectionId:'owner',gameId:'cyberpunk2077',profileId:'profile',totalRequired:0,totalOptional:0,mods:{}};
 assert.throws(()=>f.c.dialogBinding(),/SESSION_NOT_OBSERVED/);
});
test('Done does not rebase changed rules after started acceptance',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);const r=await f.c.waitForTransition(f.args);f.c.verifyTransition(f.args,r);
 f.owner.rules=[{type:'requires',reference:{id:'foreign'}}];f.mode='finish';
 const readiness=await f.c.readiness();
 assert.equal(readiness.status,'held');assert.equal(readiness.reason,'COLLECTION_WIZARD_RULES_CHANGED');
 await assert.rejects(f.c.prepare({...f.args,requestId:'done_request',action:'done'}),/RULES_CHANGED/);assert.equal(f.clicks,1);
});
test('equivalent duplicate references refuse before SDK could replace the wrong rule',async()=>{
 const f=fixture();f.owner.rules=[{type:'requires',reference:{repo:{modId:1,fileId:2}}},{type:'recommends',reference:{repo:{modId:1,fileId:2},idHint:'other'}}];
 await f.c.initialized;f.install();
 const readiness=await f.c.readiness();
 assert.equal(readiness.status,'held');assert.equal(readiness.reason,'COLLECTION_WIZARD_DUPLICATE_RULE_REFERENCE');
 await assert.rejects(f.c.prepare(f.args),/DUPLICATE_RULE_REFERENCE/);assert.equal(f.clicks,0);
});
test('Done requires an observed session in readiness and preparation',async()=>{
 for(const sessionId of [undefined,'unobserved-session']){
  const f=fixture();await f.c.initialized;f.install();f.mode='finish';
  f.s.session.collections.activeSession={...f.session(),sessionId};
  const readiness=await f.c.readiness();
  assert.equal(readiness.status,'held');assert.equal(readiness.reason,'COLLECTION_WIZARD_SESSION_NOT_OBSERVED');
  const done={...f.args,requestId:'done_request',action:'done'};
  await assert.rejects(f.c.prepare(done),/SESSION_NOT_OBSERVED/);assert.equal(f.clicks,0);
 }
});
test('Done refuses a replacement session between preparation and click',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 const started=await f.c.waitForTransition(f.args);f.c.verifyTransition(f.args,started);
 const done={...f.args,requestId:'done_request',action:'done'};f.mode='finish';await f.c.prepare(done);
 f.s.session.collections.activeSession.sessionId='replacement-session';
 assert.throws(()=>f.c.click(done),/SESSION_NOT_OBSERVED/);assert.equal(f.clicks,1);
});
test('pending stock optional decisions hold before Install Now can rewrite collection rules',async()=>{
 const f=fixture();f.owner.rules=[{type:'recommends',reference:{id:'optional'}}];
 await f.c.initialized;f.install();
 const readiness=await f.c.readiness();
 assert.equal(readiness.status,'held');assert.equal(readiness.reason,'COLLECTION_WIZARD_OPTIONAL_DECISIONS_UNREVIEWED');
 await assert.rejects(f.c.prepare(f.args),/OPTIONAL_DECISIONS_UNREVIEWED/);assert.equal(f.clicks,0);
});
test('an existing optional decision does not block Install Now',async()=>{
 const f=fixture();f.owner.rules=[{type:'recommends',reference:{id:'optional'},ignored:true}];
 await f.c.initialized;f.install();
 assert.equal((await f.c.readiness()).status,'ready');
 await f.c.prepare(f.args);f.c.click(f.args);assert.equal(f.clicks,1);
});
test('a committed Done arms the next new collection without restarting Vortex',async()=>{
 const f=fixture();await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);let r=await f.c.waitForTransition(f.args);f.c.verifyTransition(f.args,r);
 const done={...f.args,requestId:'done_request',action:'done'};f.mode='finish';await f.c.prepare(done);f.c.click(done);r=await f.c.waitForTransition(done);f.c.verifyTransition(done,r);f.c.committed(done);
 assert.equal((await f.c.readiness()).status,'idle');
 f.s.persistent.mods.cyberpunk2077['next-owner']=structuredClone(f.owner);f.owner.attributes.customFileName='Previous';
 f.mode='start';f.api.events.emit('did-install-mod','cyberpunk2077','archive','next-owner');
 const ready=await f.c.readiness();assert.equal(ready.modId,'next-owner');assert.equal(ready.status,'ready');
});
test('readiness verifies sources with a separate issuer and cannot invalidate a prepared action',async()=>{
 const f=fixture();let admissions=0,readAdmissions=0,proof,readProof;
 f.options.admit=async()=>{admissions++;proof={};return proof;};f.options.admit.revalidate=p=>assert.equal(p,proof);
 f.options.admitRead=async()=>{readAdmissions++;readProof={};return readProof;};f.options.admitRead.revalidate=p=>assert.equal(p,readProof);
 const c=createCollectionWizardController(f.api,f.options);await c.initialized;f.install();
 await c.readiness();assert.equal(admissions,0);await c.prepare(f.args);await Promise.all([c.readiness(),c.readiness()]);
 assert.equal(admissions,1);assert.equal(readAdmissions,3);c.click(f.args);assert.equal(f.clicks,1);
});
test('idle source admission failure holds before any collection action can start',async()=>{
 const f=fixture();f.options.admitRead=async()=>{throw Error('COLLECTION_WIZARD_UNREVIEWED_EXTENSION');};f.options.admitRead.revalidate=()=>{throw Error('must not run');};
 const c=createCollectionWizardController(f.api,f.options);await c.initialized;
 const result=await c.readiness();assert.equal(result.status,'held');assert.equal(result.sourceAdmitted,false);assert.equal(result.reason,'COLLECTION_WIZARD_UNREVIEWED_EXTENSION');assert.equal(f.clicks,0);
});
test('source reads during the game-version await preserve the prepared writer proof',async()=>{
 const f=fixture();let writeProof,readProof,entered,release;
 const inVersion=new Promise(resolve=>{entered=resolve;});
 f.options.admit=async()=>{writeProof={};return writeProof;};f.options.admit.revalidate=p=>assert.equal(p,writeProof);
 f.options.admitRead=async()=>{readProof={};return readProof;};f.options.admitRead.revalidate=p=>assert.equal(p,readProof);
 f.options.util.getGame=()=>({getInstalledVersion:()=>{entered();return new Promise(resolve=>{release=resolve;});}});
 const c=createCollectionWizardController(f.api,f.options);await c.initialized;f.install();
 const preparing=c.prepare(f.args);await inVersion;await Promise.all([c.readiness(),c.readiness()]);release('2.31');await preparing;c.click(f.args);assert.equal(f.clicks,1);
});

test('stock 2.11 holds empty, optional and customized bundled dependencies before any click',async()=>{
 const bundled={type:'requires',reference:{fileExpression:'own.zip',tag:'owned'},extra:{localPath:'bundled\\own.zip'}};
 for(const rules of [[],[{...bundled,type:'recommends',ignored:false}],[{...bundled,type:'recommends',ignored:true}],
  [{...bundled,reference:{repo:{modId:1,fileId:2}}}],[bundled,{type:'recommends',ignored:true,reference:{id:'other'}}],
  [{...bundled,patches:{}}],[{...bundled,extra:{...bundled.extra,patches:{}}}],
  [{...bundled,installerChoices:[]}],[{...bundled,fileList:[]}],
  [{...bundled,extra:{...bundled.extra,fileOverrides:[]}}],[{...bundled,phase:1}]]){
  const f=fixture('2.11.0');f.owner.rules=rules;
  await f.c.initialized;f.install();
  assert.equal((await f.c.readiness()).reason,'COLLECTION_WIZARD_REQUIRED_BUNDLE_NOT_REVIEWED');
  await assert.rejects(f.c.prepare(f.args),/REQUIRED_BUNDLE_NOT_REVIEWED/);assert.equal(f.clicks,0);
 }
 const f=fixture('2.11.0',{transitionTimeoutMs:1000});f.owner.rules=[bundled];await f.c.initialized;f.install();
 assert.equal((await f.c.readiness()).status,'ready');await f.c.prepare(f.args);f.c.click(f.args);
 const started=await f.c.waitForTransition(f.args);assert.equal(started.transition,'started');assert.equal(f.clicks,1);
});

test('stock 2.11 reports a tracked Nexus holding reason before any native effect', async () => {
 const f=fixture('2.11.0'), gameId=f.args.gameId, fileMD5='a'.repeat(32);
 f.owner.rules=[{type:'requires',phase:0,extra:{},reference:{
  gameId,tag:'tracked',versionMatch:'1.0.1',fileSize:42,fileMD5,
  repo:{repository:'nexus',campaign:'collection',gameId,modId:'34592',fileId:'163740'},
 }}];
 await f.c.initialized;f.install();
 assert.equal((await f.c.readiness()).reason,'COLLECTION_WIZARD_REQUIRED_TRACKED_DOWNLOAD_MISSING');
 f.s.persistent.downloads.files.original={state:'finished',game:[gameId],size:42,fileMD5,
  modInfo:{nexus:{ids:{gameId,modId:34592,fileId:163740}}}};
 const held=await f.c.readiness();
 assert.equal(held.status,'held');
 assert.equal(held.reason,'COLLECTION_WIZARD_REQUIRED_TRACKED_DISK_PROOF_REQUIRED');
 assert.equal(held.writesAvailable,false);
 await assert.rejects(f.c.prepare(f.args),/REQUIRED_TRACKED_DISK_PROOF_REQUIRED/);
 assert.equal(f.clicks,0);
});

test('stock 2.11 admits two distinct required bundled ZIPs',async()=>{
 const f=fixture('2.11.0');
 const bundled=(file,tag)=>({type:'requires',reference:{fileExpression:file,tag},extra:{localPath:'bundled/'+file}});
 f.owner.rules=[bundled('one.zip','first'),bundled('two.zip','second')];
 await f.c.initialized;f.install();
 assert.equal((await f.c.readiness()).status,'ready');await f.c.prepare(f.args);
 f.c.click(f.args);assert.equal((await f.c.waitForTransition(f.args)).transition,'started');
 assert.equal(f.clicks,1);
});
test('stock 2.11 holds case aliases and duplicate tags before starting multiple required bundles',async()=>{
 const bundled=(file,tag)=>({type:'requires',reference:{fileExpression:file,tag},extra:{localPath:'bundled/'+file}});
 for(const second of [bundled('ONE.zip','second'),bundled('two.zip','first')]){
  const f=fixture('2.11.0');f.owner.rules=[bundled('one.zip','first'),second];
  await f.c.initialized;f.install();
  assert.equal((await f.c.readiness()).reason,'COLLECTION_WIZARD_REQUIRED_BUNDLE_NOT_REVIEWED');
  await assert.rejects(f.c.prepare(f.args),/REQUIRED_BUNDLE_NOT_REVIEWED/);assert.equal(f.clicks,0);
 }
});

const stockBundle=(type,tag)=>({type,reference:{fileExpression:tag+'.zip',tag},
 extra:{localPath:'bundled/'+tag+'.zip'}});
async function stockOptionalFixture(){
 const f=fixture('2.11.0');
 f.owner.rules=[stockBundle('requires','required'),stockBundle('recommends','extra')];
 await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 f.c.verifyTransition(f.args,await f.c.waitForTransition(f.args));
 assert.equal(f.owner.rules[1].ignored,true);
 f.mode='optionalFinish';
 return {f,finish:{...f.args,action:'finish_without_optionals',requestId:'wizard_finish_optional'}};
}
test('stock 2.11 acknowledges explicit No Thanks only after exact native close',async()=>{
 const {f,finish}=await stockOptionalFixture();
 assert.equal((await f.c.readiness()).action,'finish_without_optionals');
 await assert.rejects(f.c.prepare({...finish,action:'done'}),/DOM_FOOTER_UNREVIEWED/);
 await f.c.prepare(finish);f.c.click(finish);
 const outcome=await f.c.waitForTransition(finish);
 assert.equal(outcome.transition,'finished');
 assert.equal(f.c.verifyTransition(finish,outcome),true);
 f.c.committed(finish);
 assert.equal((await f.c.readiness()).status,'idle');
 assert.equal(f.clicks,2);
});
test('optional skip rejects native history without the positive close event',async()=>{
 const {f,finish}=await stockOptionalFixture();
 f.emitClose=false;await f.c.prepare(finish);f.c.click(finish);
 await assert.rejects(f.c.waitForTransition(finish),/BUNDLE_NATIVE_CLOSE_UNVERIFIED/);
});
test('optional finish revalidates the session member archive immediately before click',async()=>{
 const {f,finish}=await stockOptionalFixture();
 await f.c.prepare(finish);
 const row=f.s.session.collections.activeSession.mods.recommends_extra;
 row.rule.reference.fileExpression='replacement.zip';row.rule.extra.localPath='bundled/replacement.zip';
 assert.throws(()=>f.c.click(finish),/BUNDLE_SESSION_UNVERIFIED/);assert.equal(f.clicks,1);
});
test('optional finish revalidates the final history member archive',async()=>{
 const {f,finish}=await stockOptionalFixture();
 await f.c.prepare(finish);f.c.click(finish);
 const c=f.s.session.collections,row=c.sessionHistory[c.lastActiveSessionId].mods.recommends_extra;
 row.rule.reference.fileExpression='replacement.zip';row.rule.extra.localPath='bundled/replacement.zip';
 await assert.rejects(f.c.waitForTransition(finish),/BUNDLE_SESSION_UNVERIFIED/);
});
test('missing optional matcher and a newly present optional hold before Install Now',async()=>{
 for(const findMod of [undefined,()=>({id:'preexisting'})]){
  const f=fixture('2.11.0');f.options.util.findModByRef=findMod;
  f.owner.rules=[stockBundle('requires','required'),stockBundle('recommends','extra')];
  await f.c.initialized;f.install();
  await assert.rejects(f.c.prepare(f.args),/OPTIONAL_(MATCHER_UNAVAILABLE|MEMBER_ALREADY_PRESENT)/);
  assert.equal(f.clicks,0);
 }
});
test('stock 2.11 does not accept a partial or differently identified required session',async()=>{
 const f=fixture('2.11.0');
 f.owner.rules=[stockBundle('requires','one'),stockBundle('requires','two')];
 await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 const active=f.s.session.collections.activeSession;
 delete active.mods.requires_two;active.totalRequired=1;
 await assert.rejects(f.c.waitForTransition(f.args),/TRANSITION_TIMEOUT/);
});

test('stock 2.11 required-only Done also requires the positive close event',async()=>{
 const f=fixture('2.11.0');
 f.owner.rules=[stockBundle('requires','one')];
 await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 f.c.verifyTransition(f.args,await f.c.waitForTransition(f.args));
 f.mode='finish';f.emitClose=false;
 const done={...f.args,action:'done',requestId:'stock_done_without_close'};
 await f.c.prepare(done);f.c.click(done);
 await assert.rejects(f.c.waitForTransition(done),/BUNDLE_NATIVE_CLOSE_UNVERIFIED/);
});
test('Done waits for the renderer to remove the finish modal after native history updates',async()=>{
 const f=fixture();f.options.transitionTimeoutMs=300;
 await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 f.c.verifyTransition(f.args,await f.c.waitForTransition(f.args));
 const done={...f.args,requestId:'done_delayed_renderer',action:'done'};
 f.mode='finish';await f.c.prepare(done);
 const click=f.element.click;
 f.element.click=()=>{click();f.mode='finish';};
 f.c.click(done);
 let settled=false;
 const pending=f.c.waitForTransition(done).then(result=>{settled=true;return result;});
 // Promise handlers settle before the next immediate on the old controller.
 const check=Promise.all([pending,new Promise(resolve=>setImmediate(()=>{
  assert.equal(settled,false);f.mode='idle';resolve();
 }))]);
 const [result]=await check;
 assert.equal(result.transition,'finished');assert.equal(f.c.verifyTransition(done,result),true);
 assert.equal(f.clicks,2);
});

test('Done stays uncertain when native history updates but the finish modal never leaves',async()=>{
 const f=fixture();f.options.transitionTimeoutMs=25;
 await f.c.initialized;f.install();await f.c.prepare(f.args);f.c.click(f.args);
 f.c.verifyTransition(f.args,await f.c.waitForTransition(f.args));
 const done={...f.args,requestId:'done_stuck_renderer',action:'done'};
 f.mode='finish';await f.c.prepare(done);
 const click=f.element.click;
 f.element.click=()=>{click();f.mode='finish';};
 f.c.click(done);
 await assert.rejects(f.c.waitForTransition(done),/TRANSITION_TIMEOUT/);
 assert.throws(()=>f.c.verifyTransition(done,{nativeTransitionVerified:true}),/TRANSITION_UNVERIFIED/);
 assert.equal(f.clicks,2);
});
