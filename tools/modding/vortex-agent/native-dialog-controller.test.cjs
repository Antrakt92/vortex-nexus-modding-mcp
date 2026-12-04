'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createNativeDialogController}=require('./native-dialog-controller.cjs'),{QUESTION_TEXT}=require('./collection-dialog-policy.cjs');
const DEPENDENCY_TEXT="You're updating a mod that others depend upon and the update doesn't seem to be compatible (according to the dependency information). If you continue we have to disable these dependencies, otherwise you'll continually get warnings about it.";
function dialog(family='dependency',id='first'){return{id,type:'question',title:family==='dependency'?'Updating may break dependencies':'Existing mod',defaultAction:undefined,content:{text:family==='dependency'?DEPENDENCY_TEXT:QUESTION_TEXT,options:{wrap:true},checkboxes:[{id:'remember',value:false,text:'Remember my choice'}]},actions:family==='dependency'?['Cancel','Ignore']:['Cancel','Update all profiles','Update current profile']};}
function fixture({queue=[dialog()],close,admit,onRead}={}){let clock=100,globalHeld=false,readCalls=0;const state={persistent:{profiles:{profile:{gameId:'game'}}},settings:{profiles:{nextProfileId:'profile'}},session:{notifications:{dialogs:queue}}},calls=[],scopeCalls=[];
 const api={getState:()=>state,closeDialog(id,label,input){calls.push({id,label,input});if(close)return close(state,id,label,input);state.session.notifications.dialogs=state.session.notifications.dialogs.filter(d=>d.id!==id);}};
 const selectors={activeGameId:()=> 'game',activeProfileId:()=> 'profile'};
 const controller=createNativeDialogController(api,{selectors,now:()=>clock,sleep:async ms=>{clock+=ms;},transitionTimeoutMs:10,pollMs:1,assertRead:()=>{readCalls++;return onRead?.(state,readCalls);},async assertRespond(a,ctx,scope){scopeCalls.push(scope);assert.equal(ctx,'owned');if(globalHeld&&!scope.abortOnly)throw Error('GLOBAL_UNRESOLVED');if(admit)await admit(state,a,scope,scopeCalls.length);}});
 return{controller,api,state,selectors,calls,scopeCalls,get readCalls(){return readCalls;},held(){globalHeld=true;},tick(ms){clock+=ms;},async read(){return controller.read({gameId:'game',profileId:'profile'});},args(r,action){return{gameId:'game',profileId:'profile',dialogId:r.dialogId,fingerprint:r.fingerprint,action};}};
}
test('reads only actual front among three and offers typed safe choices, never all-profiles',async()=>{const f=fixture({queue:[dialog(),dialog('version','second'),dialog('dependency','third')]});const r=await f.read();assert.equal(r.queueSize,3);assert.deepEqual(r.eligibleActions,['cancel','ignore_dependencies']);assert.equal(r.callbackOriginVerified,false);assert.equal(r.targetArchiveIdentityVerified,false);assert.equal(r.dialogDismissalOnly,true);
 const result=await f.controller.respond(f.args(r,'ignore_dependencies'),'owned');assert.equal(result.nativeDialogDismissalVerified,true);assert.equal(result.installationCompleted,false);assert.deepEqual(f.calls,[{id:'first',label:'Ignore',input:{remember:false}}]);const next=await f.read();assert.equal(next.dialogId,'second');assert.deepEqual(next.eligibleActions,['cancel','update_current_profile']);assert(!JSON.stringify(next).includes('Update all profiles'));});
test('version update uses actual closeDialog once and explicitly remember false',async()=>{const f=fixture({queue:[dialog('version')]});const r=await f.read();await f.controller.respond(f.args(r,'update_current_profile'),'owned');assert.deepEqual(f.calls,[{id:'first',label:'Update current profile',input:{remember:false}}]);assert(f.scopeCalls.every(s=>s.abortOnly===false));});
test('Cancel remains abort-only under held GLOBAL; Ignore and update do not bypass ownership',async()=>{for(const family of['dependency','version']){const f=fixture({queue:[dialog(family)]});const r=await f.read();f.held();await assert.rejects(f.controller.respond(f.args(r,family==='dependency'?'ignore_dependencies':'update_current_profile'),'owned'),/GLOBAL_UNRESOLVED/);assert.equal(f.calls.length,0);const result=await f.controller.respond(f.args(r,'cancel'),'owned');assert.equal(result.abortOnly,true);assert.deepEqual(f.calls,[{id:'first',label:'Cancel',input:{remember:false}}]);}});
test('unknown/mutated native content, actions, remembered choices and dialog types are refused',async()=>{for(const change of[d=>{d.title='Unknown';},d=>{d.content.text+=' ';},d=>{d.actions.reverse();},d=>{d.content.checkboxes[0].value=true;},d=>{d.content.extra=true;},d=>{d.type='warning';},d=>{d.defaultAction='Ignore';}]){const d=dialog();change(d);const f=fixture({queue:[d]});await assert.rejects(f.read(),/NATIVE_DIALOG_/);assert.equal(f.calls.length,0);}});
test('descriptor/proxy/cycle inputs are refused without evaluating accessors',async()=>{let calls=0;const d=dialog();Object.defineProperty(d.content,'text',{enumerable:true,get(){calls++;return DEPENDENCY_TEXT;}});await assert.rejects(fixture({queue:[d]}).read(),/ACCESSOR/);assert.equal(calls,0);await assert.rejects(fixture({queue:[new Proxy(dialog(),{get(){calls++;}})]}).read(),/INVALID/);assert.equal(calls,0);const cycle=dialog();cycle.content.cycle=cycle;await assert.rejects(fixture({queue:[cycle]}).read(),/VALUE_INVALID/);});
test('stale/front/context/API drift and wrong family refuse before effect',async()=>{for(const change of[f=>f.tick(30001),f=>{f.state.session.notifications.dialogs.unshift(dialog('dependency','new'));},f=>{f.state.settings.profiles.nextProfileId='other';},f=>{f.state.persistent.profiles.profile.gameId='other';},f=>{f.api.closeDialog=()=>{};}]){const f=fixture(),r=await f.read();change(f);await assert.rejects(f.controller.respond(f.args(r,'cancel'),'owned'),/NATIVE_DIALOG_/);assert.equal(f.calls.length,0);}const f=fixture(),r=await f.read();await assert.rejects(f.controller.respond(f.args(r,'update_current_profile'),'owned'),/FAMILY/);assert.equal(f.calls.length,0);});
test('asynchronous admission cannot permit a changed front; no blind replay after uncertain effect',async()=>{const f=fixture({admit(s,_a,_scope,n){if(n===2)s.session.notifications.dialogs[0].content.text='changed';}}),r=await f.read();await assert.rejects(f.controller.respond(f.args(r,'cancel'),'owned'),/FRONT_CHANGED/);assert.equal(f.calls.length,0);
 const g=fixture({close(){throw Error('callback failure');}}),q=await g.read();await assert.rejects(g.controller.respond(g.args(q,'cancel'),'owned'),/EFFECT_UNCERTAIN/);const again=await g.read();await assert.rejects(g.controller.respond(g.args(again,'cancel'),'owned'),/REPLAY_REFUSED/);assert.equal(g.calls.length,1);});
test('dismissal is bounded and verifies retained tail; timeout never repeats a callback',async()=>{const f=fixture({close(){}}),r=await f.read();await assert.rejects(f.controller.respond(f.args(r,'cancel'),'owned'),/EFFECT_UNCERTAIN/);assert.equal(f.calls.length,1);const q=await f.read();await assert.rejects(f.controller.respond(f.args(q,'cancel'),'owned'),/REPLAY_REFUSED/);assert.equal(f.calls.length,1);
 const g=fixture({queue:[dialog(),dialog('dependency','tail')],close(s){s.session.notifications.dialogs=[];}}),v=await g.read();await assert.rejects(g.controller.respond(g.args(v,'cancel'),'owned'),/EFFECT_UNCERTAIN/);assert.equal(g.calls.length,1);});
test('source qualification is mandatory and a read never authorizes native effects',async()=>{assert.throws(()=>createNativeDialogController({getState(){},closeDialog(){}},{selectors:{activeGameId(){},activeProfileId(){}}}),/ADMISSION_REQUIRED/);const f=fixture();await f.read();assert.equal(f.calls.length,0);await assert.rejects(f.controller.respond({gameId:'game',profileId:'profile',dialogId:'first',fingerprint:'a'.repeat(64),action:'cancel'},'owned'),/OBSERVATION/);});
test('dismissal accepts a new follow-up ahead of the retained queue',async()=>{
 const tail=[dialog('dependency','second'),dialog('version','third')];
 const close=s=>{s.session.notifications.dialogs=[dialog('version','follow-up'),...tail];};
 const f=fixture({queue:[dialog(),...tail],close}),r=await f.read();
 const response=await f.controller.respond(f.args(r,'ignore_dependencies'),'owned');
 assert.equal(response.nativeDialogDismissalVerified,true);
 assert.equal(response.remember,false);
 assert.equal((await f.read()).dialogId,'follow-up');
 assert.equal(f.calls.length,1);
 const reordered=fixture({queue:[dialog(),...tail],close:s=>{
  s.session.notifications.dialogs=[dialog('version','follow-up'),...tail.slice().reverse()];
 }});
 await assert.rejects(reordered.controller.respond(reordered.args(await reordered.read(),'ignore_dependencies'),'owned'),/EFFECT_UNCERTAIN/);
});

test('empty queue does not create a usable observed target',async()=>{const f=fixture({queue:[]}),r=await f.read();assert.equal(r.status,'empty');assert.deepEqual(r.eligibleActions,[]);assert.equal(f.calls.length,0);});

test('read tolerates new tail questions while holding the exact front and existing tail order', async () => {
  const f = fixture({queue: [dialog(), dialog('version', 'tail')], onRead(state, n) {
    if (n === 2) state.session.notifications.dialogs.push(dialog('version', 'new-tail'));
  }});
  const ready = await f.read();
  assert.equal(ready.dialogId, 'first');
  assert.equal(ready.queueSize, 3);
  assert.equal((await f.controller.respond(f.args(ready, 'cancel'), 'owned')).nativeDialogDismissalVerified, true);
  assert.deepEqual(f.state.session.notifications.dialogs.map(row => row.id), ['tail', 'new-tail']);

  const changed = fixture({queue: [dialog(), dialog('version', 'tail')], onRead(state, n) {
    if (n === 2) state.session.notifications.dialogs.unshift(dialog('version', 'new-front'));
  }});
  await assert.rejects(changed.read(), /READ_CHANGED/);
  assert.equal(changed.calls.length, 0);
});

test('dismissal retains questions queued during admission',async()=>{
 const later=dialog('version','queued-during-admission');
 for(const retain of [false,true]){
  const f=fixture({
   admit(state,_args,_scope,n){if(n===2)state.session.notifications.dialogs.push(later);},
   close(state){state.session.notifications.dialogs=retain?[later]:[];},
  });
  const r=await f.read();
  const response=f.controller.respond(f.args(r,'cancel'),'owned');
  if(retain)assert.equal((await response).nativeDialogDismissalVerified,true);
  else await assert.rejects(response,/EFFECT_UNCERTAIN/);
  assert.equal(f.calls.length,1);
 }
});

test('a question already observed in the tail cannot disappear before dispatch',async()=>{
 const tail=dialog('version','tail');
 const f=fixture({queue:[dialog(),tail],admit(state,_args,_scope,n){
  if(n===2)state.session.notifications.dialogs.pop();
 }});
 const r=await f.read();
 await assert.rejects(f.controller.respond(f.args(r,'cancel'),'owned'),/OTHER_DIALOG_CHANGED/);
 assert.equal(f.calls.length,0);
});

test('a pending read blocks an answer based on an earlier observation',async()=>{
 const f=fixture();
 let gate;
 const controller=createNativeDialogController(f.api,{selectors:f.selectors,assertRead(){
  const pending=gate;gate=undefined;return pending?.promise;
 },assertRespond(){}});
 const args={gameId:'game',profileId:'profile'};
 const first=await controller.read(args);
 const pending=Promise.withResolvers();
 gate=pending;
 const read=controller.read(args);
 try{
  await assert.rejects(controller.respond(f.args(first,'cancel'),'owned'),/ACTION_PENDING/);
  assert.equal(f.calls.length,0);
 }finally{
  gate=undefined;
  pending.resolve();
 }
 const fresh=await read;
 const response=await controller.respond(f.args(fresh,'cancel'),'owned');
 assert.equal(response.nativeDialogDismissalVerified,true);
 assert.equal(f.calls.length,1);
});

test('pinned native question expressions and actual notification callbacks resolve each typed action',
 {skip:!process.env.VORTEX_NATIVE_APP_ASAR||!process.env.VORTEX_TYPESCRIPT},async()=>{
 const fs=require('node:fs'),crypto=require('node:crypto'),H=b=>crypto.createHash('sha256').update(b).digest('hex');
 assert.equal(H(fs.readFileSync(process.env.VORTEX_TYPESCRIPT)),'3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');const ts=require(process.env.VORTEX_TYPESCRIPT),bytes=fs.readFileSync(process.env.VORTEX_NATIVE_APP_ASAR);
 assert.equal(H(bytes),'ba2d8017558beabdd804aeaec182c0b949b2ce425b924e38c4807c8c29023060');const hdr=JSON.parse(bytes.subarray(16,16+bytes.readUInt32LE(12))),e=hdr.files['renderer.js.map'],o=8+bytes.readUInt32LE(4)+Number(e.offset),map=JSON.parse(bytes.subarray(o,o+e.size));
 function source(suffix){const ids=map.sources.flatMap((s,i)=>s.endsWith(suffix)?[i]:[]);assert.equal(ids.length,1);return ts.createSourceFile(suffix,map.sourcesContent[ids[0]],ts.ScriptTarget.Latest,true);}
 function find(ast,p){const hits=[];function walk(n){if(p(n))hits.push(n);ts.forEachChild(n,walk);}walk(ast);assert.equal(hits.length,1);return hits[0];}
 const manager=source('/src/extensions/mod_management/InstallManager.ts'),notifications=source('/src/actions/notifications.ts'),compile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const questions=[find(manager,n=>ts.isCallExpression(n)&&n.expression.getText(manager)==='showDialog'&&n.arguments[1]?.text==='Updating may break dependencies'),find(manager,n=>ts.isCallExpression(n)&&n.expression.getText(manager)==='showDialog'&&n.arguments[1]?.getText(manager)==='modName(oldMod)')];
 const fn=name=>find(notifications,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(notifications).replace(/^export /,'');
 for(const [family,q]of questions.entries())for(const action of family?['cancel','update_current_profile']:['cancel','ignore_dependencies']){
  const shape=new Function('showDialog','modName','oldMod','REPLACE_ACTION','INSTALL_ACTION',compile('const value='+q.getText(manager))+';return value;')((...a)=>a,()=> 'Native oldmod',{},'Update all profiles','Update current profile');
  const registry={},f=fixture({queue:[]}),dispatch=v=>{if(v.op==='add')f.state.session.notifications.dialogs.push(v.dialog);else if(v.op==='dismiss')f.state.session.notifications.dialogs=f.state.session.notifications.dialogs.filter(d=>d.id!==v.id);else throw Error('UNPLANNED_DISPATCH');};
  const show=new Function('PromiseBB','shortid','addDialog','DialogCallbacks','dismissDialog','log',compile(fn('showDialog'))+';return showDialog;')(Promise,()=> 'native-front',(id,type,title,content,defaultAction,actions)=>({op:'add',dialog:{id,type,title,content,defaultAction,actions}}),{instance:()=>registry},id=>({op:'dismiss',id}),()=>{});
  const close=new Function('DialogCallbacks','dismissDialog','log',compile(fn('closeDialog'))+';return closeDialog;')({instance:()=>registry},id=>({op:'dismiss',id}),()=>{});
  // Construct a fresh controller after installing the native thunk adapter.
  f.api.closeDialog=(id,label,input)=>close(id,label,input)(dispatch);
  const controller=createNativeDialogController(f.api,{selectors:f.selectors,assertRead(){},assertRespond(){}});
  const promise=show(...shape)(dispatch),r=await controller.read({gameId:'game',profileId:'profile'});
  const result=await controller.respond(f.args(r,action),'owned'),native=await promise;
  assert.equal(native.action,action==='cancel'?'Cancel':action==='ignore_dependencies'?'Ignore':'Update current profile');assert.deepEqual(native.input,{remember:false});assert.equal(result.nativeDialogDismissalVerified,true);assert.equal(result.callbackOriginVerified,false);assert.equal(registry['native-front'],undefined);
 }
});


test('post-effect source admission that never settles cannot defeat dismissal deadline',async()=>{
 const f=fixture();let effect=false;const close=f.api.closeDialog;f.api.closeDialog=(...a)=>{effect=true;return close(...a);};
 const controller=createNativeDialogController(f.api,{selectors:f.selectors,assertRead(){if(effect)return new Promise(()=>{});},assertRespond(){},transitionTimeoutMs:5,pollMs:1});
 const r=await controller.read({gameId:'game',profileId:'profile'});await assert.rejects(controller.respond(f.args(r,'cancel'),'owned'),/EFFECT_UNCERTAIN/);assert.equal(f.calls.length,1);
});

test('source admission finishing at the deadline cannot certify native dismissal',async()=>{
 const f=fixture(),request={gameId:'game',profileId:'profile'};let clock=100;
 const controller=createNativeDialogController(f.api,{selectors:f.selectors,now:()=>clock,
   assertRead(){if(f.calls.length)clock=110;},assertRespond(){},transitionTimeoutMs:10,pollMs:1});
 const read=await controller.read(request);
 await assert.rejects(controller.respond(f.args(read,'cancel'),'owned'),/EFFECT_UNCERTAIN_RECONCILE/);
 assert.equal(f.calls.length,1);
});


test('guarded effect arms first then synchronously checks and invokes the fixed callback exactly once',async()=>{
 const f=fixture(),events=[];const controller=createNativeDialogController(f.api,{selectors:f.selectors,assertRead(){},assertRespond(){},async performResponse(invoke,eligible,context,scope){assert.equal(context,'owned');assert.equal(scope.abortOnly,false);events.push('durable-intent');await Promise.resolve();eligible();events.push('eligible');invoke();events.push('invoked');}});
 const r=await controller.read({gameId:'game',profileId:'profile'});await controller.respond(f.args(r,'ignore_dependencies'),'owned');assert.deepEqual(events,['durable-intent','eligible','invoked']);assert.deepEqual(f.calls,[{id:'first',label:'Ignore',input:{remember:false}}]);
});
test('guard refusal before invocation does not consume fingerprint; late or repeated delegated calls never replay',async()=>{
 for(const kind of ['reject','no-invoke','drift']){const f=fixture();let reject=true,late;const controller=createNativeDialogController(f.api,{selectors:f.selectors,assertRead(){},assertRespond(){},performResponse(invoke,eligible){if(!reject)return invoke();late=invoke;if(kind==='reject')throw Error('GUARD_REFUSED');if(kind==='no-invoke')return;if(kind==='drift'){f.state.session.notifications.dialogs[0].title='changed';eligible();}}});const r=await controller.read({gameId:'game',profileId:'profile'});await assert.rejects(controller.respond(f.args(r,'cancel'),'owned'),/GUARD_REFUSED|NOT_INVOKED|FRONT_CHANGED/);assert.equal(f.calls.length,0);assert.throws(()=>late(),/NOT_ELIGIBLE/);assert.equal(f.calls.length,0);if(kind==='drift')f.state.session.notifications.dialogs[0].title='Updating may break dependencies';reject=false;const fresh=await controller.read({gameId:'game',profileId:'profile'});await controller.respond(f.args(fresh,'cancel'),'owned');assert.equal(f.calls.length,1);}
 const f=fixture();const controller=createNativeDialogController(f.api,{selectors:f.selectors,assertRead(){},assertRespond(){},performResponse(invoke){invoke();try{invoke();}catch{/* source wrapper must not hide a second invocation attempt */}}});const r=await controller.read({gameId:'game',profileId:'profile'});await assert.rejects(controller.respond(f.args(r,'cancel'),'owned'),/EFFECT_UNCERTAIN/);assert.equal(f.calls.length,1);
});
