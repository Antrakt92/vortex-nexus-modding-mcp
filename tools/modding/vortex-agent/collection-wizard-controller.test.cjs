'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createCollectionWizardController,getCollectionWizardController}=require('./collection-wizard-controller.cjs');
function fixture(hostVersion){
 const gameId='cyberpunk2077',profileId='profile';
 const s={persistent:{profiles:{profile:{gameId,name:'DEV'}},mods:{[gameId]:{}},downloads:{files:{}},nexus:{userInfo:{userId:1}}},
 settings:{profiles:{nextProfileId:profileId}},session:{collections:{sessionHistory:{}},notifications:{dialogs:[]}}};
 const owner={state:'installed',type:'collection',archiveId:'archive',rules:[],attributes:{collectionId:123,revisionId:456,revisionNumber:13,version:'13',customFileName:'Our Collection'}};
 const revision={id:456,revisionNumber:13,collection:{id:123,slug:'ours',game:{domainName:gameId}},gameVersions:[{reference:'2.31'}],modFiles:[]};
 let mode='idle',clicks=0,version='2.31',source=true,changeDuringFetch=()=>{};
 const api={events:new EventEmitter(),getState:()=>s,awaitUI:async()=>{},translate:(key,opts)=>key.replace(/\{\{(\w+)\}\}/g,(_,k)=>opts.replace[k]),
 ext:{nexusGetCollectionRevision:async()=>{changeDuringFetch();return revision;}}};
 const session=()=>({sessionId:'session-new',collectionId:'owner',profileId,gameId,totalRequired:1,totalOptional:0,mods:{r:{type:'requires',status:'installed'}}});
 const element={click(){clicks++;if(mode==='start'){s.session.collections.activeSession=session();mode='working';}
 else if(mode==='finish'){const c=s.session.collections;c.sessionHistory[c.activeSession.sessionId]=c.activeSession;c.lastActiveSessionId=c.activeSession.sessionId;c.activeSession=undefined;mode='idle';}}};
 const modal={};
 const admit=async()=>{assert.equal(source,true);return {sourceAdmitted:true,hostVersion};};admit.revalidate=()=>{assert.equal(source,true);};
 const admitRead=async()=>({hostVersion});admitRead.revalidate=()=>true;
 const options={admitRead,selectors:{activeGameId:()=>gameId,activeProfileId:()=>profileId,discoveryByGame:()=>({path:'game'})},
 util:{renderModName:m=>m.attributes.customFileName,getGame:()=>({getInstalledVersion:async()=>{changeDuringFetch();return version;}})},admit,pollMs:1,transitionTimeoutMs:5,
 inspectDOM:()=>mode==='idle'?{status:'idle',candidate:null}:mode==='working'?{status:'idle',candidate:null}:
 {status:'observed',phase:mode==='start'?'start':'finish',name:'Our Collection',revisionLabel:'Revision 13',selectedProfileLabel:mode==='start'?'DEV (Current)':null,
 buttons:mode==='start'?[{action:'later',enabled:true},{action:'install_now',enabled:true}]:[{action:'done',enabled:true}],candidate:{element,modal}}};
 const args={requestId:'wizard_request_1',gameId,profileId,modId:'owner',archiveId:'archive',collectionId:123,revisionId:456,revisionNumber:13,action:'install_now'};
 const c=createCollectionWizardController(api,options);
 function install(){s.persistent.mods[gameId].owner=owner;s.persistent.downloads.files.archive={state:'finished',modInfo:{nexus:{revisionInfo:revision,ids:{collectionId:123,revisionId:456,revisionNumber:13,collectionSlug:'ours'}}}};mode='start';api.events.emit('did-install-mod',gameId,'archive','owner');}
 return {s,api,options,c,args,owner,revision,element,install,session,get clicks(){return clicks;},set mode(v){mode=v;},set version(v){version=v;},set source(v){source=v;},set changeDuringFetch(v){changeDuringFetch=v;}};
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

test('stock 2.11 requires exactly one reviewed bundled dependency before any click',async()=>{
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
 const f=fixture('2.11.0');f.owner.rules=[bundled];await f.c.initialized;f.install();
 assert.equal((await f.c.readiness()).status,'ready');await f.c.prepare(f.args);f.c.click(f.args);
 const started=await f.c.waitForTransition(f.args);assert.equal(started.transition,'started');assert.equal(f.clicks,1);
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
