import paths from './paths.cjs';
import receipts, { OPERATION_NAMES } from './receipts.cjs';
// Execute the actual built CommonJS artifact with a modeled Vortex API and an
// ephemeral HTTP port. No live Vortex endpoint or active plugin is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import { createRequire, isBuiltin } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { handler, remote, clientRemote, runStdio } from './bridge.mjs';
import {canonicalPlanId} from './plan-journal.mjs';
import {RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL, INSPECT_PLAN_TOOL, INSPECT_QUEUE_TOOL, RUN_COLLECTION_WIZARD_TOOL} from './plan-tool.mjs';
import {PassThrough} from 'node:stream';
import {batchInventory, registerDispatchBoundaryTests} from './dispatch-boundary-fixture.mjs';
import credential from './credential.cjs';
import {main as sessionCLI} from './session.mjs';
import {waitForServerListening, closeOwnedTestServer} from './http-startup-test-support.mjs';
import fixtureDirectories from './test-fixture-directory.cjs';
const artifact = process.env.VORTEX_ADAPTER_TEST_ARTIFACT || paths.build + '/upstream/adapted-dist/index.js';
const realRequire = createRequire(artifact);
const nativeDialogFixture = [
  {asar: process.env.VORTEX_NATIVE_DIALOG_2120_APP_ASAR, version: '2.12.0'},
  {asar: process.env.VORTEX_NATIVE_DIALOG_2110_APP_ASAR, version: '2.11.0'},
  {asar: process.env.VORTEX_NATIVE_DIALOG_2101_APP_ASAR, version: '2.10.1'},
  {asar: process.env.VORTEX_NATIVE_APP_ASAR, version: '2.9.1'},
].find(fixture => fixture.asar);

function wireFixture(t, prefix, getListener) {
  return fixtureDirectories.fixtureDirectory({
    after(cleanup) {
      t.after(async () => {
        const listener = getListener();
        if (listener) await closeOwnedTestServer(listener);
        cleanup();
      });
    },
  }, paths.build + '/tests', prefix);
}

test('tracked archive receipts and acknowledgements cannot cross formats', async () => {
  const args={gameId:'cyberpunk2077',profileId:'fixture',requestId:'tracked_1234',downloadId:'tracked',
    gamePath:path.resolve('game'),stagingPath:path.resolve('stage'),downloadPath:path.resolve('downloads'),
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'},nexusModId:17,nexusFileId:18,
    modId:'Unclaimed',size:1200,sha256:'a'.repeat(64),reviewSHA256:'b'.repeat(64)};
  const {requestId,gameId,profileId,modId,downloadId,nexusModId,nexusFileId,reviewSHA256}=args;
  for (const [format,other] of [['zip','rar5'],['rar5','zip']]) {
    const operation='install_tracked_nexus_'+format, wrong='install_tracked_nexus_'+other;
    const common={protocol:'vortex-agent/1',operation,requestId};
    const internal={gameId,profileId,receiptVersion:receipts.VERSION,at:'2026-01-01T00:00:00.000Z'};
    const attempt={...common,...internal,parameters:args};
    const ack={...common,operationCompleted:true,diskDeploymentVerified:false,verificationRequired:receipts.VERIFICATION,
      modId,downloadId,nexusModId,nexusFileId,reviewSHA256,installedRecordVerified:true,enabled:false,
      archiveSha256Verified:true,payloadFilesVerified:34,documentFiles:1};
    const completion={...internal,...ack};
    assert.ok(receipts.validAttempt(attempt));
    assert.ok(receipts.validCompletion(completion,attempt));
    const max=format==='rar5'?2048:4096;
    const archiveGenerationSHA256='1'.repeat(64);
    const valid=format==='rar5'?receipts.validTrackedRar5Acknowledgement:receipts.validTrackedZipAcknowledgement;
    for (const [stateSHA256,expected] of [['c'.repeat(64),true],['C'.repeat(64),false],['a'.repeat(63),false],
      [undefined,false],[null,false],[['c'.repeat(64)],false],[123,false]]) {
      assert.equal(valid({...ack,stateSHA256,archiveGenerationSHA256},args),expected);
      assert.equal(valid({...ack,stateSHA256},args),false);
      assert.equal(valid({...ack,stateSHA256:archiveGenerationSHA256,archiveGenerationSHA256:stateSHA256},args),expected);
      assert.equal(receipts.validCompletion({...completion,stateSHA256,archiveGenerationSHA256},attempt),expected);
    }
    for(const n of [max-1,max]) {
      assert.equal(receipts.validCompletion({...completion,payloadFilesVerified:n},attempt),n<max);
      assert.equal(valid({...ack,payloadFilesVerified:n},args),n<max);
    }
    assert.equal(receipts.validAttempt({...attempt,parameters:{...args,fileList:[]}}),false);
    for (const delta of [{operation:wrong},{reviewSHA256:args.sha256},{enabled:true},{payloadFilesVerified:0}])
      assert.equal(receipts.validCompletion({...completion,...delta},attempt),false);

    let calls=0;
    const send=result=>remote('tools/call',{name:operation,arguments:args},async()=>{
      calls++;
      return result ? Response.json({jsonrpc:'2.0',id:1,result}) : new Response(null,{status:503});
    },async()=>'synthetic');
    const reply=value=>({content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value});
    assert.deepEqual(await send(reply(ack)),reply(ack));
    const pinned=reply({...ack,stateSHA256:'d'.repeat(64),archiveGenerationSHA256});
    assert.deepEqual(await send(pinned),pinned);
    const uncertain=new RegExp('reconcile_operation.*original requestId.*Do not retry '+operation);
    await assert.rejects(send(reply({...ack,stateSHA256:null})),uncertain);
    await assert.rejects(send(reply({...ack,operation:wrong})),uncertain);
    await assert.rejects(send(),uncertain);
    const refusal=await send({isError:true,content:[{type:'text',text:
      'Input validation error: Invalid arguments for tool '+operation+': invalid'}]});
    assert.equal(JSON.parse(refusal.content[0].text).error,'INVALID_TRACKED_'+format.toUpperCase()+'_ARGUMENTS');
    assert.equal(calls,6);
    // Keep only the verified result and text. Envelope extras must never
    // be reflected, for either a receipt or a structured refusal.
    const refused={isError:true,content:[{type:'text',text:'{"error":"HELD"}'}]};
    for (const safe of [reply(ack),{...reply(pinned.structuredContent),isError:false},refused]) {
      const decorated={...safe,secretDetail:'synthetic',error:'synthetic',
        content:[{...safe.content[0],extra:'synthetic'}]};
      assert.deepEqual(await send(decorated),safe);
    }
  }
});

test('tracked archive tools refuse an older adapter before any call', async () => {
  for (const format of ['zip','rar5']) {
    for (const name of ['read_tracked_nexus_'+format+'_plan','install_tracked_nexus_'+format]) {
      const calls=[];
      const result=await clientRemote('tools/call',{name,arguments:{}},async method=>{
        calls.push(method);
        return {tools:[{name:'read_tracked_nexus_install_readiness'},{name:'install_download'}]};
      });
      assert.deepEqual(calls,['tools/list']);
      assert.equal(JSON.parse(result.content[0].text).error,'TRACKED_'+format.toUpperCase()+'_ADAPTER_UPDATE_REQUIRED');
    }
  }
});

const batchRead='read_tracked_nexus_batch_plan';
function batchFixture() {
  const context={gameId:'cyberpunk2077',profileId:'fixture',gamePath:'C:\\Game',stagingPath:'C:\\Stage',
    downloadPath:'C:\\Downloads',filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
  const sources=['zip','rar5'].map((format,i)=>({operation:'install_tracked_nexus_'+format,requestId:'request_'+i,
    downloadId:'archive_'+i,nexusModId:11+i,nexusFileId:73+i,size:300+i,sha256:(i?'a':'b').repeat(64)}));
  const plan={version:2,context,initialStateSHA256:'e'.repeat(64),deploy:null,
    steps:sources.map((source,i)=>({...source,modId:'owner'+i,sourceSHA256:String(i).repeat(64),archiveGenerationSHA256:String(i+2).repeat(64)}))};
  return {plan,context,sources};
}

registerDispatchBoundaryTests(batchInventory,batchFixture);

test('plan admission preserves identity when capabilities cannot be read, even before a journal exists',async()=>{
  const {plan}=batchFixture(),planId=canonicalPlanId(plan);
  for(const [name,args] of [['run_mod_plan',{plan,apply:true}],['preflight_mod_plan',{plan}],
    ['inspect_mod_plan',{planId,reviewRemaining:true}]]){
    for (const inventory of [null,{tools:[{}]}]){
      const methods=[];
      const reply=await clientRemote('tools/call',{name,arguments:args},async method=>{
        methods.push(method);
        if (inventory===null) throw Error('private transport symptom');
        return inventory;
      },{journal:{begin:()=>assert.fail('journal opened before admission')}});
      assert.deepEqual(methods,['tools/list']);
      assert.deepEqual(reply.structuredContent,{status:name==='run_mod_plan'?'stopped':'blocked',
        code:'PLAN_ADAPTER_INVENTORY_UNAVAILABLE',planId,applied:false,nativeEffects:false,diskDeploymentVerified:false});
      assert.doesNotMatch(JSON.stringify(reply),/private transport/);
    }
  }
});

test('a late writer incompatible with a mixed plan stops before any receipt or journal',async()=>{
  for(const [key,change] of [
    ['size',{maximum:300}],['sha256',{pattern:'^e{64}$'}],['reviewSHA256',{pattern:'^f{64}$'}],
    ['requestId',{pattern:'^[0-9]+$'}],['nexusModId',{maximum:5}],['modId',{maxLength:1}],
    ['downloadId',{minLength:60}],['profileId',{enum:['other']}],['gamePath',{const:'wrong'}],
  ])for(const name of ['run_mod_plan','preflight_mod_plan']){
    const inventory=batchInventory(),{plan}=batchFixture(),calls=[];
    const fields=inventory.tools.at(-1).inputSchema.properties;
    fields[key]={...fields[key],...change};
    const result=await clientRemote('tools/call',{name,arguments:{plan,...(name==='run_mod_plan'?{apply:true}:{})}},
      async method=>{calls.push(method);return inventory;},
      {journal:{begin(){calls.push('begin');},read(){calls.push('read');}}});
    assert.deepEqual(calls,['tools/list'],key);
    assert.equal(result.structuredContent.code,'TRACKED_BATCH_ADAPTER_UPDATE_REQUIRED',key);
  }
});

for(const format of ['zip','rar5'])for(const action of ['cancel','eof','settle']){
  test('tracked '+format+' stops only before direct dispatch on '+action,async t=>{
    const gate=Promise.withResolvers(),waiting=Promise.withResolvers(),calls=[];
    const name='install_tracked_nexus_'+format;
    const run=handler(async(method,params)=>{
      if(method==='tools/list'){
        calls.push('list');
        if(action!=='settle'){waiting.resolve();await gate.promise;}
        return batchInventory();
      }
      if(params.name==='health')return {content:[{type:'text',text:'{"protocol":"vortex-agent/1"}'}]};
      calls.push(params.name);
      if(action==='settle'){waiting.resolve();await gate.promise;}
      return {content:[{type:'text',text:'settled'}]};
    });
    const input=new PassThrough(), output=new PassThrough();
    let data='';
    output.on('data',x=>{data+=x;});
    t.after(()=>{gate.resolve();input.destroy();output.destroy();});
    assert.ok((await run({jsonrpc:'2.0',id:1,method:'initialize'})).result);
    const complete=runStdio(input,output,run);
    const line=body=>input.write(JSON.stringify({jsonrpc:'2.0',...body})+'\n');
    line({id:2,method:'tools/call',params:{name,arguments:{requestId:'synthetic-01'}}});
    await waiting.promise;
    if(action!=='eof')line({method:'notifications/cancelled',params:{requestId:2}});
    input.end();
    await new Promise(resolve=>setImmediate(resolve));
    gate.resolve();
    await complete;
    assert.deepEqual(calls,action==='settle'?['list',name]:['list']);
    const result=JSON.parse(data).result;
    if(action==='settle')assert.equal(result.content[0].text,'settled');
    else {
      assert.equal(result.structuredContent.code,'TRACKED_INSTALL_CANCELLED_BEFORE_DISPATCH');
      assert.equal(result.structuredContent.nativeEffects,false);
    }
  });
}

for (const format of ['zip','rar5']) {
  test('tracked '+format+' checks cancellation after obtaining a transport credential',async t=>{
    const stop=new AbortController(),name='install_tracked_nexus_'+format,requests=[];
    let authCalls=0;
    t.mock.method(credential,'readToken',async()=>{
      if(++authCalls===2)stop.abort();
      return 'synthetic';
    });
    t.mock.method(globalThis,'fetch',async(_,options)=>{
      const {method}=JSON.parse(options.body);requests.push(method);
      return Response.json({jsonrpc:'2.0',id:1,result:batchInventory()});
    });
    const result=await clientRemote('tools/call',{name,arguments:{}},remote,{signal:stop.signal});
    assert.equal(authCalls,2);
    assert.deepEqual(requests,['tools/list']);
    assert.equal(result.structuredContent.code,'TRACKED_INSTALL_CANCELLED_BEFORE_DISPATCH');
    assert.equal(result.structuredContent.nativeEffects,false);
  });
}

test('direct installs require a compatible acknowledgement, accepting the legacy unchained pair only together',async()=>{
  for(const name of ['install_tracked_nexus_zip','install_tracked_nexus_rar5']) {
    for(const alter of [
      schema=>{delete schema.properties.enabled;},
      schema=>{delete schema.properties.payloadFilesVerified;},
      schema=>{delete schema.properties.stateSHA256;},
      schema=>{schema.type='array';},
      schema=>{schema.required.push('other');},
      schema=>{schema.properties.operation.enum=['another'];},
    ]){
      const inventory=batchInventory(),calls=[];
      alter(inventory.tools.find(tool=>tool.name===name).outputSchema);
      const result=await clientRemote('tools/call',{name,arguments:{}},
        async method=>{calls.push(method);return inventory;});
      assert.deepEqual(calls,['tools/list']);
      assert.match(JSON.parse(result.content[0].text).error,/ADAPTER_UPDATE_REQUIRED/);
    }
    const inventory=batchInventory();
    const props=inventory.tools.find(tool=>tool.name===name).outputSchema.properties;
    delete props.archiveGenerationSHA256;
    delete props.stateSHA256;
    assert.deepEqual(await clientRemote('tools/call',{name,arguments:{}},
      async method=>method==='tools/list'?inventory:{accepted:true}),{accepted:true});
  }
});

test('CLI refuses a missing RAR5 writer before opening a journal or dispatching a ZIP', async () => {
  const {plan}=batchFixture(),inventory=batchInventory(),calls=[];
  inventory.tools.pop();
  let stopped;
  const exit=await sessionCLI(['plan','synthetic','--apply'],{
    read:async()=>plan,output:value=>{stopped=value;},
    transport:async method=>{calls.push(method);return inventory;},
    journal:{begin:()=>assert.fail('unsupported journal')}
  });
  assert.equal(exit,1);
  assert.equal(stopped.code,'TRACKED_BATCH_ADAPTER_UPDATE_REQUIRED');
  assert.equal(stopped.planId,canonicalPlanId(plan));
  assert.deepEqual(calls,['tools/list']);
});

test('CLI detects an older adapter before reserving any version switch ID', async () => {
  const {context}=batchFixture(),calls=[];
  const switchGuard={requestPrefix:'switch-01',pairs:[{priorId:'Old',nextId:'New'}],
    stateSHA256:'a'.repeat(64),lifecycleSHA256:'b'.repeat(64),manifestSHA256:'c'.repeat(64),filesSHA256:'d'.repeat(64)};
  const plan={version:1,context,deploy:null,steps:[false,true].map(enabled=>({enabled,switchGuard,
    operation:'set_mods_enabled',requestId:'switch-01-'+(enabled?'enable':'disable'),modIds:[enabled?'New':'Old']}))};
  let result;
  const exit=await sessionCLI(['plan','synthetic','--apply'],{
    read:async()=>plan,output:value=>{result=value;},
    transport:async method=>{calls.push(method);return batchInventory();},
    journal:{begin:()=>assert.fail('unsupported journal')},
  });
  assert.equal(exit,1);
  assert.equal(result.code,'OWNER_SWITCH_ADAPTER_UPDATE_REQUIRED');
  assert.equal(result.planId,canonicalPlanId(plan));
  assert.deepEqual(calls,['tools/list']);
});

async function checkBatchPreflight(inventory) {
  const {plan,context,sources}=batchFixture(), calls=[];
  const result=await clientRemote('tools/call',{name:'preflight_mod_plan',arguments:{plan}},async (method,params)=>{
    calls.push(params.name??method);
    if (method==='tools/list') return inventory;
    if (params.name==='health') return {structuredContent:{protocol:'vortex-agent/1',...context}};
    if (params.name==='reconcile_operation') return {structuredContent:{protocol:'vortex-agent/1',receiptIssues:[],
      incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,terminalOperationVerified:false,
      attempt:null,completion:null,failure:null,interlock:null}};
    assert.deepEqual(params,{name:batchRead,arguments:{context,sources}});
    return {content:[{type:'text',text:JSON.stringify(plan)}]};
  },{journal:{read:()=>null}});
  assert.equal(result.structuredContent.status,'ready',JSON.stringify(result));
  assert.deepEqual(calls,['tools/list','health','reconcile_operation','reconcile_operation',batchRead,'health']);
}

test('tracked batch checks a single complete adapter inventory before preflight or apply, never for offline validation', async () => {
  const {plan,context,sources}=batchFixture();
  await checkBatchPreflight(batchInventory());
  const direct={name:batchRead,arguments:{context,sources}},calls=[];
  await clientRemote('tools/call',direct,async (method,params)=>{
    calls.push(params.name??method);
    return method==='tools/list'?batchInventory():{content:[]};
  });
  assert.deepEqual(calls,['tools/list',batchRead]);
  const reason=Error('cancelled');
  await assert.rejects(clientRemote('tools/call',direct,async()=>assert.fail(),{readSignal:AbortSignal.abort(reason)}),e=>e===reason);
  const offline=await clientRemote('tools/call',{name:'run_mod_plan',arguments:{plan}},async()=>assert.fail());
  assert.equal(offline.structuredContent.status,'validated');
  const controller=new AbortController(),cancelledCalls=[];
  const cancelled=await clientRemote('tools/call',{name:'run_mod_plan',arguments:{plan,apply:true}},async method=>{
    cancelledCalls.push(method);controller.abort();return batchInventory();
  },{signal:controller.signal,journal:{begin:()=>cancelledCalls.push('begin')}});
  assert.deepEqual(cancelledCalls,['tools/list']);
  assert.equal(cancelled.structuredContent.code,'PLAN_CANCELLED');
  assert.equal(cancelled.structuredContent.planId,canonicalPlanId(plan));
  for (const alter of [
    ({tools})=>tools.shift(),({tools})=>tools.push(tools[0]),inventory=>{inventory.nextCursor='more';},
    ({tools})=>{tools[0].annotations.readOnlyHint=false;},
    (_,schema)=>{schema.sources.minItems=1;},(_,schema)=>{schema.sources.maxItems=9;},
    (_,schema)=>{schema.sources.items.additionalProperties=true;},
    (_,schema)=>{schema.sources.items.properties.operation.enum.push('install_download');},
    (_,schema)=>{schema.sources.items.properties.sha256.type='integer';},
    (_,schema)=>{delete schema.sources.items.properties.sha256.pattern;},
    (_,schema)=>{schema.sources.items.properties.size.maximum=1;},
    (_,schema)=>{delete schema.context.properties.filesystemIds.properties.downloadPath;},
    ...[1,2,3,4].map(i=>({tools})=>tools.splice(i,1)),
    ({tools})=>{delete tools[2].outputSchema.properties.stateSHA256;},
    ({tools})=>{delete tools[4].outputSchema.properties.archiveGenerationSHA256;},
    ({tools})=>{tools[4].outputSchema.properties.stateSHA256.type='boolean';},
    ({tools})=>{tools[4].outputSchema.properties.operation.enum=[];},
    ({tools})=>{delete tools[4].outputSchema.properties.enabled;},
    ({tools})=>{tools[4].outputSchema.required.push('unexpected');},
    ({tools})=>{tools[4].outputSchema.type='array';},
  ]) {
    const inventory=batchInventory();
    alter(inventory,inventory.tools[0].inputSchema.properties);
    for (const name of ['run_mod_plan','preflight_mod_plan']) {
      const observed=[];
      const args=name==='run_mod_plan'?{plan,apply:true}:{plan};
      const result=await clientRemote('tools/call',{name,arguments:args},async method=>{
        observed.push(method);return inventory;
      },{journal:{read(){observed.push('read');},begin(){observed.push('begin');}}});
      assert.deepEqual(observed,['tools/list']);
      assert.equal(result.structuredContent.code,'TRACKED_BATCH_ADAPTER_UPDATE_REQUIRED');
      assert.equal(result.structuredContent.nativeEffects,false);
    }
  }
});

test('built native-dialog observation survives separate HTTP requests and current authentication',
  {skip:!nativeDialogFixture},async t=>{
  let listener;
  const modelDir=wireFixture(t,'native-dialog-http-',()=>listener),receiptDir=modelDir+'/local-state/vortex-agent-build/receipts';
  const exe=path.join(path.dirname(path.dirname(nativeDialogFixture.asar)),'Vortex.exe');
  const sourceRequire=createRequire(import.meta.url),{QUESTION_TEXT}=sourceRequire('./collection-dialog-policy.cjs');
  const question=(id,version=false)=>({id,type:'question',title:version?'Existing version':'Updating may break dependencies',defaultAction:undefined,
    content:{text:version?QUESTION_TEXT:"You're updating a mod that others depend upon and the update doesn't seem to be compatible (according to the dependency information). If you continue we have to disable these dependencies, otherwise you'll continually get warnings about it.",
      options:{wrap:true},checkboxes:[{id:'remember',value:false,text:'Remember my choice'}]},
    actions:version?['Cancel','Update all profiles','Update current profile']:['Cancel','Ignore']});
  const state={app:{appVersion:nativeDialogFixture.version},settings:{profiles:{activeProfileId:'p',nextProfileId:'p'},gameMode:{discovered:{cyberpunk2077:{path:modelDir}}}},
    persistent:{profiles:{p:{id:'p',gameId:'cyberpunk2077',modState:{}}},mods:{cyberpunk2077:{}},downloads:{files:{}}},
    session:{base:{toolsRunning:{}},notifications:{dialogs:[question('cancel-one'),question('ignore-two'),question('version-three',true)]}}};
  const calls=[],disk=realRequire('node:fs');let token='7'.repeat(64);
  const api={getState:()=>state,getPath:name=>{assert.equal(name,'exe');return exe;},store:{getState:()=>state},ext:{},events:new EventEmitter(),onAsync(){},awaitUI:async()=>{},translate:key=>key,
    closeDialog(id,label,input){assert.equal(state.session.notifications.dialogs[0].id,id);assert.deepEqual(input,{remember:false});
      const held=disk.readFileSync(receiptDir+'/unresolved.json','utf8');
      if(label==='Cancel')assert.equal(held,'fixture retained installation');else assert.equal(JSON.parse(held).operation,'respond_native_dialog');
      calls.push({id,label});state.session.notifications.dialogs.shift();}};
  const vortex={actions:{},selectors:{activeGameId:()=> 'cyberpunk2077',activeProfileId:()=> 'p',knownGames:()=>[{id:'cyberpunk2077'}],
    activeProfile:()=>state.persistent.profiles.p,installPathForGame:()=>modelDir,downloadPathForGame:()=>modelDir},
    util:{getVortexPath:name=>{assert.equal(name,'userData');return modelDir;},getGame:()=>({getModPaths:()=>({'':modelDir})}),renderModName:mod=>mod.id},fs:{},log(){}};
  const fakeHttp={...http,createServer:fn=>{listener=http.createServer(fn);const listen=listener.listen.bind(listener);listener.listen=()=>listen(0,'127.0.0.1');return listener;}};
  const child=realRequire('node:child_process'),refuseProcess=()=>{throw Error('NO_NATIVE_PROCESS_IN_HTTP_MODEL');};
  const fakeChild={...child,spawn:refuseProcess,exec:refuseProcess,execFile:refuseProcess,execSync:refuseProcess,execFileSync:refuseProcess,
    spawnSync:(file,args)=>{assert.match(file,/WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);assert.ok(args.includes('-EncodedCommand'));
      return{status:0,signal:null,stderr:'',stdout:JSON.stringify({schema:1,complete:true,count:1,names:['Vortex.exe']})};}};
  const module={exports:{}},workspace=process.env.NEXUS_WORKSPACE,creation=Object.getOwnPropertyDescriptor(process,'getCreationTime');
  try{
    process.env.NEXUS_WORKSPACE=modelDir;Object.defineProperty(process,'getCreationTime',{configurable:true,value:()=>12345});
    const sandboxRequire=id=>id==='@nexusmods/vortex-api'?vortex:['node:http','http'].includes(id)?fakeHttp:
      ['node:child_process','child_process'].includes(id)?fakeChild:realRequire(id);
    vm.runInThisContext('(function(require,module,exports,__dirname,__filename){'+await fs.readFile(artifact,'utf8')+'\n})')(sandboxRequire,module,module.exports,path.dirname(artifact),artifact);
    if(workspace===undefined)delete process.env.NEXUS_WORKSPACE;else process.env.NEXUS_WORKSPACE=workspace;
    module.exports.start(api,0,{tokenProvider:async()=>token});
    await waitForServerListening(listener);
    const endpoint=`http://127.0.0.1:${listener.address().port}/mcp`,localFetch=(_url,options)=>fetch(endpoint,options);
    const call=(name,args={})=>remote('tools/call',{name,arguments:args},localFetch,async()=>token);
    const health=JSON.parse((await call('health')).content[0].text),pins=Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'].map(k=>[k,health[k]]));
    await fs.mkdir(receiptDir,{recursive:true});await fs.writeFile(receiptDir+'/unresolved.json','fixture retained installation');
    for(const [index,action]of ['cancel','ignore_dependencies','update_current_profile'].entries()){
      const observed=await call('read_native_dialog',{gameId:'cyberpunk2077',profileId:'p'});assert.notEqual(observed.isError,true,JSON.stringify(observed));
      const ready=JSON.parse(observed.content[0].text);assert.equal(ready.queueSize,3-index);
      token=index%2?'7'.repeat(64):'8'.repeat(64);
      const requestId='native_http_request_'+index,args={...pins,requestId,dialogId:ready.dialogId,fingerprint:ready.fingerprint,action};
      const response=await call('respond_native_dialog',args);assert.notEqual(response.isError,true,JSON.stringify(response));
      const result=JSON.parse(response.content[0].text);assert.equal(result.nativeDialogDismissalVerified,true);assert.equal(result.installationCompleted,false);
      assert.equal(result.abortOnly,index===0);assert.equal(calls.length,index+1);
      const ledger=await call('read_native_dialog_operation',{requestId});assert.equal(JSON.parse(ledger.content[0].text).status,'complete');
      if(index===0){assert.equal(await fs.readFile(receiptDir+'/unresolved.json','utf8'),'fixture retained installation');await fs.unlink(receiptDir+'/unresolved.json');}
      else await assert.rejects(fs.access(receiptDir+'/unresolved.json'),{code:'ENOENT'});
    }
    assert.deepEqual(calls.map(x=>x.label),['Cancel','Ignore','Update current profile']);
  }finally{
    if(workspace===undefined)delete process.env.NEXUS_WORKSPACE;else process.env.NEXUS_WORKSPACE=workspace;
    if(creation)Object.defineProperty(process,'getCreationTime',creation);else delete process.getCreationTime;
  }
});

// Read the unfiltered adapter response. remote() hides the disabled historical
// writer and adds guidance to three descriptions before returning tools/list.
async function rawToolList(endpoint, token) {
  const response = await fetch(endpoint, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
    headers:{'content-type':'application/json', accept:'application/json, text/event-stream', authorization:'Bearer '+token},
    body:JSON.stringify({jsonrpc:'2.0', id:'raw', method:'tools/list', params:{}}),
  });
  assert.equal(response.status, 200);
  const type = response.headers.get('content-type').split(';')[0].trim();
  const body = await response.text();
  let reply;
  if (type === 'text/event-stream') {
    const data = body.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/)
      .filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')).filter(Boolean);
    assert.equal(data.length, 1);
    reply = JSON.parse(data[0]);
  } else {
    assert.equal(type, 'application/json');
    reply = JSON.parse(body);
  }
  assert.equal(reply.jsonrpc, '2.0');
  assert.equal(reply.id, 'raw');
  assert.equal(reply.error, undefined);
  assert.equal(reply.result.nextCursor, undefined);
  return reply.result.tools;
}

function assertAdapterInventory(raw, exposed) {
  assert.equal(raw.length, 70);
  const registry=JSON.parse(fsSync.readFileSync(new URL('../references/mcp-capabilities.json',import.meta.url),'utf8'));
  for(const tool of raw.filter(t=>t.name.includes('cleanup') || t.name==='retire_local_dev')){
    const card=registry.tools.find(t=>t.name===tool.name);
    assert.deepEqual(tool.inputSchema,card.inputSchema);
    assert.deepEqual(tool.outputSchema,registry.outputs[card.output]);
    assert.deepEqual(tool.annotations,card.annotations);
  }
  assert.deepEqual(raw.map(t=>t.name).sort(), [...exposed.map(t=>t.name), 'install_download'].sort());
  const tools = new Map(raw.map(t=>[t.name,t]));
  assert.equal(tools.size, raw.length);
  for (const tool of exposed) {
    const original = tools.get(tool.name);
    if (['list_mods','list_downloads'].includes(tool.name)) {
      const expected = 'Filtered sample only (default 100, maximum 500). For a complete inventory use inspect_session and check status, or read_inventory_page. A missing row in a sample does not prove absence.';
      assert.deepEqual(tool,{...original,description:[original.description,expected].filter(Boolean).join(' ')});
    } else if (['health','read_deployment_automation','read_native_host_activity'].includes(tool.name)) {
      assert.ok(tool.description.startsWith(original.description));
      assert.deepEqual({...tool,description:original.description}, original, tool.name);
    } else assert.deepEqual(tool, original, tool.name);
  }
  const legacy = tools.get('install_download');
  const {inputSchema:write,outputSchema,annotations} = tools.get('deploy_mods');
  const {size,sha256} = tools.get('install_local_archive').inputSchema.properties;
  assert.deepEqual(legacy.inputSchema, {...write,
    required:[...write.required,'size','sha256','downloadId'],
    properties:{...write.properties,size,sha256,downloadId:write.properties.gameId}});
  assert.deepEqual(legacy.outputSchema, outputSchema);
  assert.deepEqual(legacy.annotations, annotations);
}

// The public client template launches the source distribution's bridge. Copy
// only shipped modules and data, so an untracked dependency cannot mask a gap.
async function isolatedClient(root, endpoint, token) {
  const manifest = JSON.parse(await fs.readFile(new URL('../../../recovery-manifest.json', import.meta.url), 'utf8'));
  const cwd = path.join(root, 'release/tools/modding/vortex-agent');
  await fs.mkdir(cwd, {recursive:true});
  const files = manifest.files.map(row => /^tools\/modding\/vortex-agent\/([\w.-]+\.(?:[cm]js|json))$/.exec(row.path)?.[1])
    .filter(name => name && !name.includes('.test.'));
  assert.ok(files.includes('bridge.mjs') && files.includes('session.mjs'));
  const copy = name => fs.copyFile(new URL(name, import.meta.url), path.join(cwd,name), fsSync.constants.COPYFILE_EXCL);
  for (const name of files) if (name !== 'session.mjs') await copy(name);
  const preload = path.join(root, 'redirect-fetch.mjs');
  await fs.writeFile(preload, `
    import {registerHooks, isBuiltin} from 'node:module';
    const base = new URL('./release/tools/modding/vortex-agent/', import.meta.url);
    registerHooks({resolve(name, context, next) {
      const result = next(name, context);
      if (!isBuiltin(result.url) && !result.url.startsWith(base.href)) throw Error('Client loaded outside its distribution');
      return result;
    }});
    const {default:credential} = await import(new URL('credential.cjs', base));
    credential.readToken = async () => ${JSON.stringify(token)};
    const original = globalThis.fetch;
    globalThis.fetch = (_url, options) => original(${JSON.stringify(endpoint)}, {...options, redirect:'error'});
  `, {flag:'wx'});
  const args = ['--import', pathToFileURL(preload).href, path.join(cwd, 'bridge.mjs')];
  const options = {cwd, windowsHide:true, timeout:15000, env:{
    NEXUS_WORKSPACE:root, NEXUS_RUNTIME_WORKSPACE:root, NEXUS_CONTEXT_ROOT:path.join(root, 'local-state/upstream-sources'),
  }};
  const missing = spawnSync(process.execPath, args, {...options, input:'', encoding:'utf8'});
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /ERR_MODULE_NOT_FOUND.*session\.mjs/);
  await copy('session.mjs');
  // Exercise the trusted controller's lazy stock-session import. Stop on
  // synthetic invalid scope before opening a ledger or observing a host.
  const smoke = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, '--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import {captureInterruptedCheckpoint,prepareInterruptedReturn,reviewInterruptedSession} from './tracked-interrupted-update.mjs';
    await assert.rejects(captureInterruptedCheckpoint({approvedPlan:{}}, {}), {message:'TRACKED_INTERRUPTED_SCOPE'});
    await assert.rejects(prepareInterruptedReturn({approvedPlan:{}}, '', {}), {message:'TRACKED_INTERRUPTED_SCOPE'});
    const denied = () => assert.fail('Unexpected stock observation');
    await assert.rejects(reviewInterruptedSession({approvedPlan:{}}, {transport:denied,observeHost:denied}),
      {message:'TRACKED_INTERRUPTED_SCOPE'});
    assert.equal(typeof (await import('./tracked-stock-session.mjs')).stockSession, 'function');
  `], {...options, input:'', encoding:'utf8'});
  assert.equal(smoke.status, 0, smoke.stderr);
  assert.equal(smoke.stdout, '');
  return (...extra) => spawn(process.execPath, [...args,...extra], options);
}

function assertClientInventory(adapter, client) {
  assert.equal(adapter.nextCursor, undefined);
  assert.equal(client.nextCursor, undefined);
  assert.equal(adapter.tools.length, 69);
  const names = ['inspect_session','find_collection_downloads','run_mod_plan','preflight_mod_plan','inspect_mod_plan','inspect_agent_queue','run_collection_wizard'];
  assert.deepEqual(client.tools.map(t=>t.name).sort(), [...adapter.tools.map(t=>t.name), ...names].sort());
  const tools = new Map(client.tools.map(t=>[t.name,t]));
  assert.equal(tools.size, 76);
  for (const tool of [...adapter.tools, RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL, INSPECT_PLAN_TOOL, INSPECT_QUEUE_TOOL, RUN_COLLECTION_WIZARD_TOOL])
    assert.deepEqual(tools.get(tool.name), tool, tool.name);
  for (const name of ['inspect_session','find_collection_downloads']) {
    assert.equal(tools.get(name).outputSchema, undefined);
    assert.deepEqual(tools.get(name).annotations, {readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false});
  }
  assert.deepEqual(tools.get('inspect_session').inputSchema, {type:'object', additionalProperties:false,
    properties:{diagnostics:{type:'boolean',default:false}}});
  const id = {type:'integer', minimum:1, maximum:Number.MAX_SAFE_INTEGER};
  assert.deepEqual(tools.get('find_collection_downloads').inputSchema, {
    type:'object', required:['gameId','files'], additionalProperties:false, properties:{
      gameId:{type:'string',pattern:'^[a-z0-9_-]{1,200}$'},
      files:{type:'array',minItems:1,maxItems:100,items:{type:'object',additionalProperties:false,
        required:['nexusModId','nexusFileId'],properties:{nexusModId:id,nexusFileId:id}}},
    },
  });
}

test('built extension wire: allowlist, SDK2 HTTP, legacy bridge, schemas and browser protection', async t => {
  let listener;
  const token = '7'.repeat(64);
  const modelDir = wireFixture(t, 'wire-', () => listener);
  const fakeHttp = { ...http, createServer: fn => {
    listener = http.createServer(fn); const listen = listener.listen.bind(listener);
    listener.listen = () => listen(0, '127.0.0.1'); return listener;
  } };
  const state = { app:{extensions:{wire:{path:modelDir,version:'1.0.0',remove:true}}}, confidential: { apiKey: 'unit-private-credential' }, settings: { profiles: { activeProfileId: 'p' }, gameMode: { discovered: { cyberpunk2077: { path: modelDir } } } },
    persistent: { nexus: { userInfo: { username: 'wire', accountLabel: 'vortex-agent', accountVersion: '1.1.0', displayName: 'cyberpunk' } },
      profiles: { p: { id: 'p', name: 'modeled', gameId: 'cyberpunk2077', modState: {} } }, mods: { cyberpunk2077: {} }, downloads: { files: {} } },
    session: { base: {}, notifications: { dialogs: [{ id: 'dialog', title: 'Modeled dialog', content: { message: 'nxm://game/files/1?key=private-nxm-value', input: [{ id: 'ordinary', label: 'field', value: 'unknown-sensitive-value', defaultValue: 'unknown-default' }] } }] } } };
  // Native API lifecycle collaborators only; this wire fixture has no real DOM
  // and therefore cannot acquire wizard admission or click a native action.
  const subscriptions = new Set();
  let subscriptionStarted, subscriptionEnded;
  const api = { getState: () => state, getLoadedExtensions:()=>[{name:'wire',path:modelDir,dynamic:true}], store: {
    getState: () => state,
    subscribe(wake) {
      subscriptions.add(wake); subscriptionStarted?.();
      return () => { subscriptions.delete(wake); subscriptionEnded?.(); };
    },
  }, ext: {},
    events: new EventEmitter(), onAsync() {}, closeDialog() { throw Error('NO_NATIVE_RESPONSE_IN_WIRE_MODEL'); }, awaitUI: async () => {}, translate: key => key };
  const vortex = { actions: {}, selectors: { activeProfileId: () => 'p', activeGameId: () => 'cyberpunk2077',
    profiles: () => state.persistent.profiles,
    knownGames: () => [{ id: 'cyberpunk2077' }], activeProfile: () => state.persistent.profiles.p,
    installPathForGame: () => modelDir, downloadPathForGame: () => modelDir }, util: {}, fs: {}, log: () => {} };
  let nativeVersion = '2.9.1', nativeUpdaterFailure = false, nativeGetterCalls = 0;
  vortex.util.renderModName = mod => mod.id;
  vortex.util.getVortexPath = name => { assert.ok(['userData','temp'].includes(name)); return modelDir; };
  vortex.util.getGame = () => ({getModPaths: () => ({'': modelDir, own_alias: modelDir})});
  const nativePreflightWindow = () => ({api: {
    app: {async getVersion() {nativeGetterCalls++; return nativeVersion;}},
    updater: {async getStatus() {nativeGetterCalls++;
      if (nativeUpdaterFailure) throw Error('https://private.invalid/private-updater-error');
      return {seq:9,snapshot:{state:{type:'idle',releaseNotes:'unknown-private-release-notes',message:'unknown-private-updater-message'}},
        changes:[{state:{type:'staged',version:'unknown-private-version'}}]};
    }},
  }});
  const module = { exports: {} };
  const sandboxRequire = id => {
    if (id === '@nexusmods/vortex-api') return vortex;
    if (['http', 'node:http'].includes(id)) return fakeHttp;
    assert.ok(isBuiltin(id), 'Packaged extension unexpectedly needs unbundled dependency: ' + id);
    return realRequire(id);
  };
  vm.runInThisContext('(function(require,module,exports,__dirname,__filename){' + await fs.readFile(artifact, 'utf8') + '\n})')(sandboxRequire, module, module.exports, new URL('.', 'file:///' + artifact).pathname, artifact);
  assert.equal(typeof module.exports, 'function', 'Vortex entrypoint must be directly callable');
  if (module.exports.start) module.exports.start(api, 0, { tokenProvider: async () => token, nativePreflightWindow });
  else module.exports({ api, once: callback => callback() }); // baseline regression against old package
  await waitForServerListening(listener);
  const endpoint = `http://127.0.0.1:${listener.address().port}/mcp`;
  const localFetch = (_url, options) => fetch(endpoint, options);
  const call = (method, params) => remote(method, params, localFetch, async () => token);
  {
    for (const authorization of [undefined, 'Bearer wrong-user-token']) {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(authorization ? { authorization } : {}) }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
      assert.equal(response.status, 401, 'All endpoints require valid bearer authentication');
    }
    const handle = handler(call);
    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.ok(init.result, JSON.stringify(init));
    const raw = await rawToolList(endpoint, token);
    const list = await call('tools/list', {});
    assert.deepEqual(list.tools.map(tool => tool.name).sort(), [
      'health', 'read_native_preflight', 'read_native_host_activity', 'reconcile_operation', 'list_profiles', 'list_mods', 'list_downloads', 'read_inventory_page', 'read_download_retirement_readiness', 'read_tracked_nexus_original', 'retire_download', 'retire_local_dev', 'read_cleanup_inventory', 'read_cleanup_batch', 'apply_cleanup_batch',
      'list_mod_rules', 'find_mod_dependents', 'read_mod_lifecycle', 'assess_installed_candidates', 'list_file_conflicts', 'list_known_mod_conflicts',
      'list_unsolved_conflicts', 'read_collection_health', 'read_collection_release_state', 'diagnose_collection_install', 'wait_for_collection_activity', 'read_collection_wizard', 'stage_reviewed_collection', 'start_reviewed_private_collection', 'finish_reviewed_private_collection', 'refresh_private_collection_conflicts', 'advance_collection_wizard', 'read_collection_dialog', 'respond_collection_dialog', 'read_private_collection_dialog', 'respond_private_collection_dialog', 'read_collection_update_prompt', 'advance_collection_update_prompt', 'list_dialogs', 'list_external_changes',
      'set_mods_enabled', 'deploy_mods', 'download_nexus', 'install_local_archive', 'read_local_install_readiness',
      'read_native_dialog', 'respond_native_dialog', 'read_native_dialog_operation',
      'read_mod_record_fingerprints', 'read_tracked_nexus_install_readiness', 'read_tracked_nexus_zip_plan', 'install_tracked_nexus_zip',
      'read_tracked_nexus_rar5_plan', 'install_tracked_nexus_rar5', 'read_tracked_nexus_batch_plan',
      'read_installed_switch_plan', 'read_private_collection_install_specs',
      'rebind_private_collection_ordering','read_reviewed_after_rule','add_reviewed_after_rule',
      'retire_reviewed_collection', 'pause_collection_install', 'dismiss_incomplete_private_collection', 'clone_active_cyberpunk_profile', 'read_profile_clone_readiness', 'read_deployment_automation', 'set_deployment_automation', 'read_private_collection_start', 'read_private_collection_patch_readiness',
    ].sort());
    assert.equal(list.tools.some(tool => tool.name === 'install_download'), false);
    assertAdapterInventory(raw, list.tools);
    await assert.rejects(call('tools/call', {name:'install_download',arguments:{}}), /Native installation is unsupported by this adapter/);
    t.diagnostic('authenticated HTTP: 70 tools, only disabled install_download filtered by the bridge');
    // Exercise every tool's closed input contract against the real HTTP
    // endpoint. Invalid requests must stop before any API operation.
    for (const tool of list.tools) {
      const bad=await call('tools/call',{name:tool.name,arguments:{unexpectedFixtureKey:true}});
      assert.equal(bad.isError,true,tool.name);
      if (tool.inputSchema.required?.length) {
        const empty=await call('tools/call',{name:tool.name,arguments:{}});
        assert.equal(empty.isError,true,tool.name);
      }
    }
    t.diagnostic('closed schemas: '+list.tools.length+' tools, '+list.tools.filter(t=>t.inputSchema.required?.length).length+' with required arguments');
    await checkBatchPreflight(list);
    const switchReader='read_installed_switch_plan';
    const switchReady=await clientRemote('tools/call',{name:switchReader,arguments:{}},
      async method=>method==='tools/list'?list:{recognized:true});
    assert.deepEqual(switchReady,{recognized:true});
    for(const alter of [
      (w)=>{delete w.inputSchema.properties.enabled;},
      (w)=>{delete w.inputSchema.properties.filesystemIds;},
      (w)=>{w.inputSchema.properties.modIds.maxItems=0;},
      (w)=>{w.inputSchema.properties.modIds.items.type='boolean';},
      (w)=>{w.inputSchema.properties.requestId.pattern='^a$';},
      (w)=>{w.outputSchema.properties.stateSHA256.type='integer';},
      (w)=>{delete w.outputSchema.properties.enabledFlagsVerified;},
      (w)=>{w.outputSchema.required.push('impossible');},
      (w)=>{w.outputSchema.properties.operation.enum=['unknown'];},
      (w)=>{w.outputSchema.type='array';},
      (_,r)=>{r.inputSchema.properties.pairs.type='string';},
      (_,r)=>{r.inputSchema.properties.requestPrefix.type='integer';},
      (_,__,l)=>{delete l.inputSchema.properties.expectedStateSHA256;},
      (_,__,l)=>{l.inputSchema.properties.modIds.maxItems=10;},
      (_,__,l)=>{l.annotations.readOnlyHint=false;},
    ]) {
      const inventory=structuredClone(list);
      alter(inventory.tools.find(t=>t.name==='set_mods_enabled'),inventory.tools.find(t=>t.name===switchReader),
        inventory.tools.find(t=>t.name==='read_mod_lifecycle'));
      const response=await clientRemote('tools/call',{name:switchReader,arguments:{}},
        async method=>{assert.equal(method,'tools/list');return inventory;});
      assert.equal(JSON.parse(response.content[0].text).error,'OWNER_SWITCH_ADAPTER_UPDATE_REQUIRED');
    }
    const direct=await clientRemote('tools/call',{name:'set_mods_enabled',arguments:{switchGuard:{}}},
      async method=>{assert.equal(method,'tools/list');return list;});
    assert.equal(JSON.parse(direct.content[0].text).error,'OWNER_SWITCH_PLAN_REQUIRED');
    for(const method of [switchReader,'set_mods_enabled']) {
      const inventory=structuredClone(list);
      const writer=inventory.tools.find(t=>t.name==='set_mods_enabled');
      delete writer.inputSchema.properties.switchGuard;
      const response=await clientRemote('tools/call',{name:method,arguments:method===switchReader?{}:{switchGuard:{}}},
        async method=>{assert.equal(method,'tools/list');return inventory;});
      assert.equal(JSON.parse(response.content[0].text).error,'OWNER_SWITCH_ADAPTER_UPDATE_REQUIRED');
    }
    assert.ok(Object.isFrozen(OPERATION_NAMES));
    const writers=list.tools.filter(tool=>tool.annotations.readOnlyHint===false).map(tool=>tool.name);
    // The disabled legacy tool is still a valid historical receipt kind.
    // The composite has only retire_download child receipts.
    assert.deepEqual([...OPERATION_NAMES,'apply_cleanup_batch'].sort(),[...writers,'install_download'].sort());
    // Exercise routing with a stub only. A read cancellation must never
    // short-circuit a write, even if a future tool has a read-like name.
    for(const {name,annotations} of list.tools){
      const reason=new Error('read cancelled');
      const readSignal=AbortSignal.abort(reason);
      let calls=0, inventories=0;
      const result=clientRemote('tools/call',{name,arguments:{}},async method=>{
        if(method==='tools/list') { inventories++;return list; }
        return ++calls;
      },{readSignal});
      if(annotations.readOnlyHint){
        await assert.rejects(result,error=>error===reason,name);
        assert.equal(calls,0,name);
      }else{
        assert.equal(await result,1,name);
        assert.equal(calls,1,name);
      }
      assert.equal(inventories,['install_tracked_nexus_zip','install_tracked_nexus_rar5'].includes(name)?1:0,name);
    }
    const reviewAfter = list.tools.find(tool => tool.name === 'read_reviewed_after_rule');
    const addAfter = list.tools.find(tool => tool.name === 'add_reviewed_after_rule');
    assert.equal(reviewAfter.annotations.readOnlyHint, true);
    assert.equal(addAfter.annotations.destructiveHint, true);
    for (const key of ['installRequestId','ruleOwnerId','priorId','targetId','conflictPath','requestId','reviewSHA256'])
      assert(addAfter.inputSchema.required.includes(key));
    const originalTool = list.tools.find(tool => tool.name === 'read_tracked_nexus_original');
    const readiness = list.tools.find(tool => tool.name === 'read_tracked_nexus_install_readiness');
    assert.equal(readiness.annotations.readOnlyHint, true);
    assert.equal(readiness.annotations.destructiveHint, false);
    assert.deepEqual(readiness.inputSchema.required, originalTool.inputSchema.required);
    assert.equal(readiness.inputSchema.properties.size.maximum, 64 * 1024 ** 2);
    assert.equal(originalTool.annotations.readOnlyHint, true);
    assert.equal(originalTool.inputSchema.properties.requireUnclaimed.const, true);
    assert.deepEqual(originalTool.inputSchema.required.toSorted(), ['gameId','profileId','gamePath','stagingPath','downloadPath',
      'filesystemIds','downloadId','nexusModId','nexusFileId','size','sha256'].sort());
    for (const format of ['zip','rar5']) {
      const plan='read_tracked_nexus_'+format+'_plan',install='install_tracked_nexus_'+format;
      for (const [name,write] of [[plan,false],[install,true]]) {
        const tool=list.tools.find(tool=>tool.name===name);
        assert.equal(tool.annotations.readOnlyHint,!write);
        assert.equal(tool.annotations.destructiveHint,write);
        const required=[...originalTool.inputSchema.required,...(write?['modId','requestId','reviewSHA256']:[])].sort();
        assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),required);
        assert.deepEqual(tool.inputSchema.required.toSorted(),required);
        assert.equal(tool.inputSchema.additionalProperties,false);
      }
      for (const change of [
        (inventory,write)=>{inventory.nextCursor='more';},
        (inventory,write)=>inventory.tools.push(write),
        inventory=>{inventory.tools=inventory.tools.filter(tool=>tool.name!==plan);},
        inventory=>{inventory.tools=inventory.tools.filter(tool=>tool.name!==install);},
        (_inventory,write)=>{write.annotations.readOnlyHint=true;},
        (_inventory,write)=>{write.inputSchema.additionalProperties=true;},
        (_inventory,write)=>{delete write.inputSchema.properties.modId;},
        (_inventory,write)=>{write.inputSchema.properties.reviewSHA256.type='boolean';},
        (_inventory,write)=>{write.inputSchema.properties.nexusFileId.type='boolean';},
        (_inventory,write)=>{write.inputSchema.properties.filesystemIds.type='boolean';},
        (_inventory,write)=>{delete write.inputSchema.properties.filesystemIds.properties.downloadPath;},
        (inventory)=>{inventory.tools.find(tool=>tool.name===plan)
          .inputSchema.properties.filesystemIds.properties.stagingPath.type='boolean';},
        (_inventory,write)=>{write.inputSchema.required=write.inputSchema.required.filter(key=>key!=='reviewSHA256');},
      ]) {
        const inventory=structuredClone(list),name=install,calls=[];
        change(inventory,inventory.tools.find(tool=>tool.name===name));
        const blocked=await clientRemote('tools/call',{name,arguments:{}},async method=>{
          calls.push(method);return inventory;
        });
        assert.deepEqual(calls,['tools/list']);
        assert.equal(JSON.parse(blocked.content[0].text).error,'TRACKED_'+format.toUpperCase()+'_ADAPTER_UPDATE_REQUIRED');
      }
    }
    const finishSchema = list.tools.find(tool => tool.name === 'finish_reviewed_private_collection').inputSchema;
    assert.equal(finishSchema.properties.reuseReviewSHA256.type, 'string');
    assert.equal(finishSchema.required.includes('reuseReviewSHA256'), false);
    const pauseTool = list.tools.find(tool => tool.name === 'pause_collection_install');
    const pauseSchema = pauseTool.inputSchema;
    assert.equal(Object.hasOwn(pauseSchema.properties, 'reuseReviewSHA256'), false);
    assert.equal(pauseSchema.required.includes('earlyPause'), false);
    assert.deepEqual(pauseSchema.properties.earlyPause.required.toSorted(),['acceptNativePostprocess','pendingMemberKeys']);
    assert.equal(pauseTool.outputSchema.properties.deploymentManifestPreserved.type,'boolean');
    assert.equal(pauseTool.outputSchema.properties.nativeToolDiscoveryTimestampRefreshed.type,'boolean');
    const dismissTool = list.tools.find(tool => tool.name === 'dismiss_incomplete_private_collection');
    assert.equal(dismissTool.annotations.readOnlyHint,false);
    for (const key of ['startRequestId','sessionId','failedMemberKeys','manifestSHA256'])
      assert.ok(dismissTool.inputSchema.required.includes(key));
    assert.deepEqual(dismissTool.outputSchema.properties.installationCompleted.const,false);
    const stagedStart = list.tools.find(tool => tool.name === 'read_private_collection_start');
    assert.equal(stagedStart.annotations.readOnlyHint, true);
    assert.equal(stagedStart.inputSchema.required.includes('stageRequestId'), true);
    const startSchema = list.tools.find(tool => tool.name === 'start_reviewed_private_collection').inputSchema;
    assert.equal(startSchema.properties.stageRequestId.type, 'string');
    assert.equal(startSchema.required.includes('stageRequestId'), false);
    const observe = async args => JSON.parse((await call('tools/call',
      {name:'wait_for_collection_activity', arguments:{gameId:'cyberpunk2077',profileId:'p',...args}})).content[0].text);
    const snapshot = await observe({});
    assert.equal(snapshot.status, 'snapshot');
    assert.equal(snapshot.nativeDialog.count, 1);
    let subscribed = new Promise(resolve => { subscriptionStarted = resolve; });
    const waiting = observe({afterCursor:snapshot.cursor,timeoutMs:3000});
    await subscribed;
    // Same queue depth but different front challenge.
    const previous = state.session.notifications.dialogs[0].id;
    state.session.notifications.dialogs[0].id = 'replacement-wire-dialog';
    for (const wake of [...subscriptions]) wake();
    const changed = await waiting;
    assert.equal(changed.status, 'changed');
    assert.equal(changed.nativeDialog.count, 1);
    assert.equal(subscriptions.size, 0);
    state.session.notifications.dialogs[0].id = previous;
    const nextCursor = (await observe({})).cursor;
    const abort = new AbortController();
    subscribed = new Promise(resolve => { subscriptionStarted = resolve; });
    const disconnected = new Promise(resolve => { subscriptionEnded = resolve; });
    const pending = remote('tools/call',{name:'wait_for_collection_activity',
      arguments:{gameId:'cyberpunk2077',profileId:'p',afterCursor:nextCursor,timeoutMs:5000}},
      localFetch,async()=>token,abort.signal);
    const refused = assert.rejects(pending);
    await subscribed;
    abort.abort();
    await refused;
    await disconnected;
    assert.equal(subscriptions.size, 0);
    const dependents = list.tools.find(tool => tool.name === 'find_mod_dependents');
    assert.equal(dependents.annotations.readOnlyHint, true);
    assert.match(dependents.description, /explicitly.*ID hint.*read_mod_lifecycle/);
    const conflictRules = list.tools.find(tool => tool.name === 'list_known_mod_conflicts');
    assert.equal(conflictRules.annotations.readOnlyHint, true);
    assert.match(conflictRules.description, /rules recorded.*list_unsolved_conflicts/);
    state.session.base = {toolsRunning:{'private-exe-path':{}},activity:{mods:['deployment_pending']}};
    const activityResult = await call('tools/call', {name:'read_native_host_activity',
      arguments:{gameId:'cyberpunk2077',profileId:'p'}});
    assert.notEqual(activityResult.isError,true);
    const activityRead = JSON.parse(activityResult.content[0].text);
    assert.deepEqual(activityRead.activity, {available:true,runningToolCount:1,modActivityCount:1,otherActivityCount:0,
      deploying:false,deploymentPending:true,purging:false});
    assert.equal(activityRead.nativeTemp.path, fsSync.realpathSync.native(modelDir));
    assert.equal(activityRead.shutdownPermit, false);
    assert.doesNotMatch(JSON.stringify(activityRead), /private-exe-path/);
    state.session.base = {};
    const fingerprints=list.tools.find(tool=>tool.name==='read_mod_record_fingerprints');
    assert.equal(fingerprints.annotations.readOnlyHint,true);
    assert.equal(fingerprints.inputSchema.additionalProperties,false);
    assert.equal(fingerprints.inputSchema.properties.modIds.maxItems,20);
    state.settings.profiles.nextProfileId='p';
    state.persistent.mods.cyberpunk2077.fingerprint_model={state:'installed',
      attributes:{note:'raw-metadata-must-not-leak',installTime:new Date('2026-11-05T03:04:05.006Z')},rules:[{type:'after',reference:{id:'a'}},{type:'after',reference:{id:'b'}}]};
    try {
      const raw=await call('tools/call',{name:'read_mod_record_fingerprints',arguments:{gameId:'cyberpunk2077',profileId:'p',modIds:['fingerprint_model']}});
      assert.notEqual(raw.isError,true,JSON.stringify(raw));
      const result=JSON.parse(raw.content[0].text);
      assert.equal(result.nativeEffects,false);assert.equal(result.compatibilityVerified,false);
      assert.match(result.records[0].recordDigest,/^[a-f0-9]{64}$/);
      assert.ok(!raw.content[0].text.includes('raw-metadata-must-not-leak'));
      const reconstructed=await call('tools/call',{name:'read_mod_record_fingerprints',arguments:{gameId:'cyberpunk2077',profileId:'p',modIds:['fingerprint_model'],
        ruleOrderBaselines:[{modId:'fingerprint_model',ruleElementDigests:result.records[0].rules.orderedElementDigests.slice().reverse()}]}});
      assert.notEqual(reconstructed.isError,true,JSON.stringify(reconstructed));
      const comparison=JSON.parse(reconstructed.content[0].text).records[0].baselineRuleOrder;
      assert.equal(comparison.matched,true);assert.notEqual(comparison.recordDigest,result.records[0].recordDigest);
      assert.ok(!raw.content[0].text.includes('2026-11-05'));
      state.persistent.mods.cyberpunk2077.fingerprint_model.attributes.installTime='2026-11-05T03:04:05.006Z';
      const persisted=await call('tools/call',{name:'read_mod_record_fingerprints',arguments:{gameId:'cyberpunk2077',profileId:'p',modIds:['fingerprint_model']}});
      assert.notEqual(persisted.isError,true,JSON.stringify(persisted));assert.notEqual(JSON.parse(persisted.content[0].text).records[0].recordDigest,result.records[0].recordDigest);
    } finally { delete state.persistent.mods.cyberpunk2077.fingerprint_model;delete state.settings.profiles.nextProfileId; }
    const localInstallTool = list.tools.find(tool => tool.name === 'install_local_archive');
    assert.equal(localInstallTool.inputSchema.additionalProperties, false);
    assert.equal(localInstallTool.annotations.readOnlyHint, false);
    assert.equal(localInstallTool.annotations.destructiveHint, true);
    assert.equal(list.tools.find(tool => tool.name === 'read_local_install_readiness').annotations.readOnlyHint, true);
    const wizardTool=list.tools.find(tool=>tool.name==='advance_collection_wizard');
    assert.equal(wizardTool.annotations.destructiveHint,true);
    assert.deepEqual(wizardTool.inputSchema.properties.action.enum,['install_now','done','finish_without_optionals']);
    const promptTool=list.tools.find(tool=>tool.name==='advance_collection_update_prompt');
    assert.equal(promptTool.annotations.destructiveHint,true);
    assert.equal(promptTool.inputSchema.properties.revisionId,undefined);
    assert.equal(promptTool.inputSchema.properties.archiveId,undefined);
    const dialogTool=list.tools.find(tool=>tool.name==='respond_collection_dialog');
    assert.equal(dialogTool.annotations.destructiveHint,true);
    assert.deepEqual(dialogTool.inputSchema.properties.action,{type:'string',const:'update_current_profile'});
    const badDialog=await call('tools/call',{name:'respond_collection_dialog',arguments:{action:'update_all_profiles'}});
    assert.equal(badDialog.isError,true);
    const nativeDialogTool=list.tools.find(tool=>tool.name==='respond_native_dialog');
    assert.equal(nativeDialogTool.inputSchema.additionalProperties,false);
    assert.deepEqual(nativeDialogTool.inputSchema.properties.action.enum,
      ['cancel','ignore_dependencies','update_current_profile']);
    assert.equal(nativeDialogTool.outputSchema.properties.status.const,'complete');
    assert.equal(nativeDialogTool.outputSchema.properties.dialogDismissalOnly.const,true);
    assert.equal(list.tools.find(tool=>tool.name==='read_native_dialog_operation').annotations.readOnlyHint,true);
    const unsafeNativeDialog=await call('tools/call',{name:'respond_native_dialog',arguments:{action:'update_all_profiles'}});
    assert.equal(unsafeNativeDialog.isError,true);
    const missingPins = await call('tools/call', {name: 'install_local_archive', arguments: {archivePath: 'own.zip'}});
    assert.equal(missingPins.isError, true, 'Installation cannot omit context and package pins');
    const nativeTool = list.tools.find(tool => tool.name === 'read_native_preflight');
    assert.equal(nativeTool.inputSchema.additionalProperties, false);
    assert.equal(nativeTool.annotations.readOnlyHint, true);
    assert.equal(nativeTool.annotations.destructiveHint, false);
    const nativeResult = await call('tools/call', {name:'read_native_preflight',arguments:{}});
    assert.notEqual(nativeResult.isError,true,JSON.stringify(nativeResult));
    const native = JSON.parse(nativeResult.content[0].text);
    assert.equal(native.status,'ok'); assert.equal(native.appVersion.value,'2.9.1');
    assert.deepEqual(native.updater,{available:true,state:'idle',sequence:9});
    assert.deepEqual(native.deploymentTargets.map(row=>row.typeId),['','own_alias']);
    assert.equal(native.deploymentTargets[0].path,await fs.realpath(modelDir));
    assert.equal(native.shutdownPermit,false); assert.equal(native.sourceAdmissionVerified,false);
    assert.equal(native.extensions.complete,true);assert.equal(native.extensions.pendingRemovalCount,1);
    assert.deepEqual(native.extensions.pendingRemovalKeys,['wire']);
    assert.equal(native.extensions.stateRows[0].stateKey,'wire');assert.equal(native.extensions.loadedRows[0].effectiveId,'wire');
    assert.equal(native.staging.tagStatus,'missing');assert.equal(native.staging.nativeInitializationRequired,true);
    assert.equal(native.staging.readinessVerified,false);
    await fs.writeFile(modelDir+'/__vortex_staging_folder','own-invalid-content');
    const tagged=JSON.parse((await call('tools/call',{name:'read_native_preflight',arguments:{}})).content[0].text);
    assert.equal(tagged.staging.tagStatus,'present');assert.equal(tagged.staging.nativeInitializationRequired,null);
    assert.equal(tagged.staging.readinessVerified,false);
    delete state.app.extensions;
    const missingExtensions=JSON.parse((await call('tools/call',{name:'read_native_preflight',arguments:{}})).content[0].text);
    assert.equal(missingExtensions.status,'partial');assert.equal(missingExtensions.extensions.pendingRemovalCount,null);
    assert.equal(missingExtensions.extensions.pendingRemovalKeys,undefined);
    state.app.extensions={wire:{remove:true}};
    for (const marker of ['unknown-private','private-updater-error','private.invalid']) assert.ok(!nativeResult.content[0].text.includes(marker));
    const gettersBeforeInvalid=nativeGetterCalls;
    const invalidNative=await call('tools/call',{name:'read_native_preflight',arguments:{dispatch:'anything'}});
    assert.equal(invalidNative.isError,true); assert.equal(nativeGetterCalls,gettersBeforeInvalid);
    nativeVersion='';nativeUpdaterFailure=true;
    const partialNative=await call('tools/call',{name:'read_native_preflight',arguments:{}});
    const partial=JSON.parse(partialNative.content[0].text);
    assert.equal(partial.status,'partial');assert.equal(partial.appVersion.available,false);assert.equal(partial.updater.available,false);
    assert.equal(Object.hasOwn(partial.appVersion,'value'),false);
    assert.ok(!partialNative.content[0].text.includes('private.invalid'));
    nativeVersion='2.9.1';nativeUpdaterFailure=false;
    const writeSchema = list.tools.find(tool => tool.name === 'deploy_mods').outputSchema;
    assert.equal(writeSchema.properties.diskDeploymentVerified.const, false);
    assert.equal(writeSchema.properties.operationCompleted.const, true);
    const downloadSchema = list.tools.find(tool => tool.name === 'download_nexus').inputSchema;
    assert.equal(downloadSchema.properties.reuseOnly.default, false);
    for (const name of ['vortex_dispatch', 'vortex_query', 'launch_game', 'switch_profile', 'clone_profile', 'check_nexus_mod_updates', 'restart_vortex']) {
      assert.ok(!list.tools.some(tool => tool.name === name));
      const result = await call('tools/call', { name, arguments: {} }).catch(() => ({ isError: true }));
      assert.equal(result.isError, true);
    }
    const health = await call('tools/call', { name: 'health', arguments: {} });
    const healthInfo = JSON.parse(health.content[0].text);
    assert.equal(healthInfo.protocol, 'vortex-agent/1'); assert.equal(healthInfo.extensionVersion, '1.1.0');
    assert.equal(healthInfo.gameId, 'cyberpunk2077'); assert.equal(healthInfo.gamePath, await fs.realpath(modelDir));
    assert.ok(!Object.hasOwn(healthInfo, 'userInfo'));
    state.confidential.apiKey = (await fs.realpath(modelDir)).split(/[\\/]/).at(-1);
    const blockedHealth = await call('tools/call', { name: 'health', arguments: {} });
    assert.equal(blockedHealth.isError, true);
    assert.equal(JSON.parse(blockedHealth.content[0].text).error, 'OPERATIONAL_SECRET_OVERLAP');
    assert.ok(!blockedHealth.content[0].text.includes(state.confidential.apiKey));
    state.confidential.apiKey = 'unit-private-credential';
    state.persistent.mods.cyberpunk2077.m = { id: 'm', state: 'downloaded', type: '', attributes: {} };
    vortex.util.renderModName = mod => mod.id;
    const inventory = await call('tools/call', { name: 'list_mods', arguments: { gameId: 'cyberpunk2077' } });
    assert.equal(JSON.parse(inventory.content[0].text)[0].installed, false);
    assert.equal(JSON.parse(inventory.content[0].text)[0].installationState, 'downloaded');
    // Native inactive DEV records can legitimately have an unknown, empty version.
    state.persistent.mods.cyberpunk2077.inactive = { id: 'inactive', state: 'installed',
      installationPath: 'inactive', type: '', attributes: { version: '' } };
    const withUnknownVersion = await call('tools/call', { name: 'list_mods', arguments: { gameId: 'cyberpunk2077' } });
    assert.notEqual(withUnknownVersion.isError, true, JSON.stringify(withUnknownVersion));
    const unknown = JSON.parse(withUnknownVersion.content[0].text).find(row => row.id === 'inactive');
    assert.equal(unknown.version, ''); assert.equal(unknown.enabled, false); assert.equal(unknown.installed, true);
    vortex.util.testModReference = (mod, reference) => mod.id === reference.id
      || mod.attributes?.fileId === reference.repo?.fileId;
    state.persistent.mods.cyberpunk2077.inactive.attributes.fileId = 42;
    state.persistent.mods.cyberpunk2077.collection = {id: 'collection', state: 'installed', type: 'collection',
      rules: [{type: 'requires', reference: {repo: {repository: 'nexus', fileId: 42}}}]};
    state.persistent.profiles.other = {id: 'other', gameId: 'cyberpunk2077', pendingRemove: true,
      modState: {inactive: {enabled: true}}};
    const lifecycleResult = await call('tools/call', {name: 'read_mod_lifecycle', arguments: {modIds: ['inactive']}});
    assert.notEqual(lifecycleResult.isError, true, JSON.stringify(lifecycleResult));
    const lifecycle = JSON.parse(lifecycleResult.content[0].text);
    assert.equal(lifecycle.effectsAllowed, false); assert.equal(lifecycle.diskDeploymentVerified, false);
    assert.equal(lifecycle.mods[0].incomingRequires[0].ownerId, 'collection');
    assert.equal(lifecycle.mods[0].incomingRequires[0].exactFileId, 42);
    assert.equal(lifecycle.mods[0].profiles.find(p => p.id === 'other').enabled, true);
    assert.equal(lifecycle.mods[0].profiles.find(p => p.id === 'other').pendingRemove, true);
    const invalidLifecycle = await call('tools/call', {name: 'read_mod_lifecycle', arguments: {modIds: ['inactive'], remove: true}});
    assert.equal(invalidLifecycle.isError, true);
    vortex.util.modRuleId = rule => rule.type + '_' + rule.reference.tag;
    vortex.util.ruleInstallSpec = () => ({});
    vortex.util.findModByRef = (reference, mods, source) => {
      assert.equal(source,undefined);
      return Object.values(mods).find(mod => vortex.util.testModReference(mod,reference));
    };
    state.persistent.mods.cyberpunk2077.collection.attributes = {collectionId:10,revisionId:20,revisionNumber:1};
    state.persistent.mods.cyberpunk2077.collection.rules[0].reference.tag = 'own-wire-member';
    state.persistent.mods.cyberpunk2077.candidate = {id:'candidate',state:'installed',type:'',
      attributes:{fileId:42,version:'1.0'}};
    state.persistent.profiles.other.pendingRemove = false;
    const assessmentArgs = {gameId:'cyberpunk2077',profileId:'p',collectionModId:'collection',expectedRevisionId:20,
      comparisons:[{oldModId:'inactive',candidateModId:'candidate'}]};
    const stateBeforeAssessment = JSON.stringify(state);
    const assessmentResult = await call('tools/call', {name:'assess_installed_candidates',arguments:assessmentArgs});
    assert.notEqual(assessmentResult.isError,true,JSON.stringify(assessmentResult));
    const assessment = JSON.parse(assessmentResult.content[0].text);
    assert.equal(assessment.schema,'installed-candidate-assessment/1');
    assert.equal(assessment.effectsAllowed,false); assert.equal(assessment.migrationReady,false);
    assert.equal(assessment.comparisons[0].status,'compatible_installed_variant');
    assert.equal(assessment.comparisons[0].incomingRequires[0].identityMatches,true);
    assert.equal(assessment.comparisons[0].incomingRequires[0].installSpecMatches,true);
    assert.equal(JSON.stringify(state),stateBeforeAssessment);
    assert.equal(list.tools.find(tool => tool.name === 'assess_installed_candidates').annotations.readOnlyHint,true);
    const invalidAssessment = await call('tools/call', {name:'assess_installed_candidates',arguments:{...assessmentArgs,apply:true}});
    assert.equal(invalidAssessment.isError,true);
    state.persistent.downloads.files.d = { state: 'finished', localPath: 'synthetic.zip', size: 12, modInfo: { nexus: { ids: { gameId: 'cyberpunk2077', modId: 42, fileId: 43 } } } };
    const downloads = await call('tools/call', { name: 'list_downloads', arguments: {} });
    const projected = JSON.parse(downloads.content[0].text)[0]; assert.equal(projected.nexusModId, 42); assert.equal(projected.identityVerified, true);
    const read = async (name, args = {}) => {
      const reply = await call('tools/call', {name, arguments: args});
      assert.notEqual(reply.isError, true, name + ': ' + JSON.stringify(reply));
      return JSON.parse(reply.content[0].text);
    };
    assert.equal((await read('health')).inventoryPageVersion,1);
    state.app.appVersion='2.12.0';
    const versioned=await read('health');
    assert.equal(versioned.rendererAppVersion,'2.12.0');
    assert.equal(versioned.inventoryMaxPageSize,2000);
    assert.equal(versioned.installSupported,false);
    assert.equal(versioned.targetVortexVersion,'2.7.2.0');
    assert.match(list.tools.find(tool=>tool.name==='health').description,/read_local_install_readiness/);
    delete state.app.appVersion;
    assert.equal(list.tools.find(tool => tool.name === 'read_inventory_page').annotations.readOnlyHint,true);
    const originalFiles = state.persistent.downloads.files;
    originalFiles.redirected={...originalFiles.d,state:'redirect'};
    assert.deepEqual((await read('list_downloads')).map(d=>d.state).sort(),['finished','redirect']);
    assert.deepEqual((await read('list_downloads',{states:['finished']})).map(d=>d.state),['finished']);
    delete originalFiles.redirected;
    try {
      state.persistent.downloads.files = Object.fromEntries(Array.from({length:605},(_,i)=>
        ['item'+i,{...originalFiles.d,startTime:i}]));
      state.persistent.downloads.files.item0.state='redirect';
      const request = {gameId:'cyberpunk2077',kind:'list_downloads',offset:0};
      const first = await read('read_inventory_page',request);
      assert.equal(first.total,605);
      assert.equal(first.rows.length,500);
      assert(!Object.hasOwn(first,'pageSize'));
      const expanded=await read('read_inventory_page',{...request,pageSize:2000});
      assert.equal(expanded.generationSHA256,first.generationSHA256);
      assert.equal(expanded.pageSize,2000);
      assert.equal(expanded.rows.length,605);
      const next = {...request,offset:500,generationSHA256:first.generationSHA256};
      const secondPage = await read('read_inventory_page',next);
      assert.equal(secondPage.rows.length,105);
      assert.equal(secondPage.rows.at(-1).state,'redirect');
      state.persistent.downloads.files.item604.size++;
      const changed = await call('tools/call',{name:'read_inventory_page',arguments:next});
      assert.equal(changed.isError,true);
      assert.match(changed.content[0].text,/INVENTORY_GENERATION_CHANGED/);
      const joined = await handle({jsonrpc:'2.0',id:'large',method:'tools/call',
        params:{name:'inspect_session',arguments:{}}});
      assert.equal(joined.result.structuredContent.results.list_downloads.length,605);
      for(const total of [500,501,2000,2001,10000]){
        state.persistent.downloads.files=Object.fromEntries(Array.from({length:total},(_,i)=>
          ['item'+i,{...originalFiles.d,startTime:i}]));
        const large=await read('read_inventory_page',{...request,pageSize:2000});
        assert.equal(large.total,total);
        assert.equal(large.rows.length,Math.min(2000,total));
        if(total>2000){
          const cursor={...request,pageSize:2000,offset:2000,generationSHA256:large.generationSHA256};
          const page=await read('read_inventory_page',cursor);
          assert.equal(page.rows.length,Math.min(2000,total-2000));
          state.persistent.downloads.files.item0.size++;
          const drift=await call('tools/call',{name:'read_inventory_page',arguments:cursor});
          assert.equal(drift.isError,true);
          assert.match(drift.content[0].text,/INVENTORY_GENERATION_CHANGED/);
        }
      }
      const longName='"'.repeat(1100);
      state.persistent.downloads.files=Object.fromEntries(Array.from({length:2001},(_,i)=>
        ['item'+i,{...originalFiles.d,startTime:i,localPath:longName}]));
      const small=await read('read_inventory_page',{...request,pageSize:2000});
      assert.equal(small.pageSize,500);
      assert.equal(small.rows.length,500);
      const continuation=await read('read_inventory_page',{...request,offset:500,generationSHA256:small.generationSHA256});
      assert.equal(continuation.rows[0].id,'item1500');
      for(const row of Object.values(state.persistent.downloads.files))row.localPath='"'.repeat(4300);
      const oversized=await call('tools/call',{name:'read_inventory_page',arguments:request});
      assert.equal(oversized.isError,true);
      assert.equal(JSON.parse(oversized.content[0].text).error,'INSPECTION_RESPONSE_TOO_LARGE');
      assert.equal(joined.result.structuredContent.status,'ok');
    } finally {state.persistent.downloads.files=originalFiles;}
    const profile = state.persistent.profiles.p;
    profile.lastActivated = 10;
    profile.modState.inactive = {enabled: true};
    profile.modState.candidate = {enabled: true};
    state.persistent.profiles.other.pendingRemove = true;
    assert.deepEqual(await read('list_profiles', {gameId: 'cyberpunk2077'}), [
      {id: 'p', name: 'modeled', gameId: 'cyberpunk2077', active: true, modCount: 2, enabledModCount: 2, lastActivated: 10},
    ]);
    assert.deepEqual(await read('list_profiles', {gameId: 'skyrimse'}), []);

    const candidate = state.persistent.mods.cyberpunk2077.candidate;
    candidate.installationPath = 'candidate';
    candidate.rules = [{type: 'conflicts', reference: {id: 'inactive'}}];
    assert.deepEqual(await read('list_mod_rules', {modId: 'candidate'}), [
      {type: 'conflicts', targetId: 'inactive', targetName: 'inactive'},
    ]);
    assert.deepEqual(await read('find_mod_dependents', {modId: 'inactive'}), [
      {modId: 'candidate', modName: 'candidate', ruleType: 'conflicts', enabled: true},
    ]);
    assert.deepEqual(await read('list_known_mod_conflicts'), [
      {modId: 'candidate', modName: 'candidate', targetId: 'inactive', targetName: 'inactive', targetEnabled: true},
    ]);
    const missingMod = await call('tools/call', {name: 'list_mod_rules', arguments: {modId: 'missing'}});
    assert.equal(missingMod.isError, true);

    for (const dir of ['inactive', 'candidate']) {
      await fs.mkdir(path.join(modelDir, dir));
      await fs.writeFile(path.join(modelDir, dir, 'shared.txt'), dir);
    }
    const observedFiles = await read('list_file_conflicts');
    assert.deepEqual(observedFiles, {
      conflicts: [{path: 'shared.txt', modIds: ['inactive', 'candidate']}],
      totalCount: 1, truncated: false, entriesScanned: 2, winnerVerified: false,
    });
    assert.deepEqual((await read('list_file_conflicts', {nameFilter: 'absent'})).conflicts, []);

    state.session.dependencies = {unsolvedConflictsCount: 0, hasUnsolvedConflicts: false, conflicts: {}};
    state.session.collections = {activeSession: {gameId: 'cyberpunk2077', profileId: 'p', installedCount: 2,
      collectionId: 'wire-collection', sessionId: 'wire-install', totalRequired: 3, totalOptional: 0,
      mods: {
        first: {type: 'requires', status: 'installed', modId: 'inactive'},
        second: {type: 'requires', status: 'installed', modId: 'candidate'},
        final: {type: 'requires', status: 'downloaded', rule: {type: 'requires', extra: {name: 'Last required archive'}}},
      }}};
    assert.equal(list.tools.find(tool => tool.name === 'diagnose_collection_install').annotations.readOnlyHint, true);
    const diagnosis = await read('diagnose_collection_install', {gameId:'cyberpunk2077', profileId:'p',
      collectionModId:'wire-collection'});
    assert.equal(diagnosis.installationCompleted, false);
    assert.deepEqual(diagnosis.issues.map(row => [row.nativeStatus, row.label]), [['downloaded', 'Last required archive']]);
    state.session.mods = {changes: [{filePath: path.join(modelDir, 'changed.txt'), type: 'changed', ignoredField: 'unpublished detail'}]};
    assert.deepEqual(await read('list_unsolved_conflicts'), []);
    assert.deepEqual(await read('list_external_changes'), [{filePath: path.join(modelDir, 'changed.txt'), type: 'changed'}]);
    const inspected = await handle({jsonrpc: '2.0', id: 'inspect', method: 'tools/call',
      params: {name: 'inspect_session', arguments: {diagnostics: true}}});
    assert.equal(inspected.result?.structuredContent.status, 'ok', JSON.stringify(inspected));
    assert.equal(inspected.result.structuredContent.results.read_collection_health.collectionSession.counters.installedCount, 2);
    assert.equal(inspected.result.structuredContent.results.read_collection_health.diskDeploymentVerified, false);
    assert.equal(inspected.result.structuredContent.results.read_collection_health.collectionSession.stalled, false);
    state.session.collections.activeSession.profileId = 'other';
    const foreign = (await read('read_collection_health')).collectionSession;
    assert.equal(foreign.available, false); assert.equal(foreign.present, null);
    assert.equal(foreign.counters.installedCount, null);
    const lookup = await handle({jsonrpc: '2.0', id: 'lookup', method: 'tools/call',
      params: {name: 'find_collection_downloads', arguments: {gameId: 'cyberpunk2077',
        files: [{nexusModId: 42, nexusFileId: 43}, {nexusModId: 42, nexusFileId: 44}]}}});
    assert.deepEqual(lookup.result?.structuredContent.files.map(file => file.availability),
      ['finished', 'not_observed'], JSON.stringify(lookup));
    const receipts = await read('reconcile_operation', {requestId: 'own-wire-unobserved-request'});
    assert.equal(receipts.adapterTerminalReceiptObserved, false);
    assert.equal(receipts.attempt, null);
    assert.equal(receipts.completion, null);
    assert.equal(receipts.failure, null);
    const dialogResult = await call('tools/call', { name: 'list_dialogs', arguments: {} });
    assert.ok(!JSON.stringify(dialogResult).includes('unknown-sensitive-value'));
    assert.ok(!JSON.stringify(dialogResult).includes('unknown-default'));
    assert.ok(!JSON.stringify(dialogResult).includes('private-nxm-value'));
    const badWrite = await call('tools/call', { name: 'set_mods_enabled', arguments: { modIds: ['m'], enabled: 'true' } });
    assert.equal(badWrite.isError, true);
    const extra = await call('tools/call', { name: 'health', arguments: { path: ['confidential'] } });
    assert.equal(extra.isError, true);
    const [one, two] = await Promise.all([call('tools/call', { name: 'health', arguments: {} }), call('tools/list', {})]);
    assert.ok(one.content); assert.ok(two.tools);
    for (const headers of [{ origin: 'http://localhost' }, { origin: 'https://attacker.test' }, { host: 'attacker.test' }]) {
      const status = await new Promise((resolve, reject) => {
        const request = http.request(endpoint, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
        request.on('error', reject); request.end('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
      });
      assert.equal(status, 403, JSON.stringify(headers));
    }
    const launch = await isolatedClient(modelDir, endpoint, token);
    const child = launch();
    const closed = new Promise((resolve, reject) => child.once('close', resolve).once('error', reject));
    let output = '', error = ''; child.stdout.on('data', data => output += data); child.stderr.on('data', data => error += data);
    child.stdin.write('{bad-json}\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
    await new Promise((resolve, reject) => {
      child.stdout.on('data', () => { if (output.includes('"id":"init"')) resolve(); });
      closed.then(() => reject(new Error('stdio closed before initialize: ' + output + ' STDERR ' + error)), reject);
    });
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'
      + JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }) + '\n'
      + JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params:{name:'read_native_preflight',arguments:{}} }) + '\n'
      + JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params:{name:'inspect_session',arguments:{}} }) + '\n'
      + JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params:{name:'inspect_agent_queue',arguments:{}} }) + '\n');
    const exit = await closed;
    assert.equal(exit, 0, error);
    const messages = output.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(messages.length, 6); assert.equal(messages[0].error.code, -32700);
    assertClientInventory(list, messages.find(item => item.id === 5).result);
    const stdioInspection = messages.find(item => item.id === 7).result;
    assert.ok(!stdioInspection.isError);
    const inspection = stdioInspection.structuredContent;
    assert.equal(inspection.status, 'ok');
    assert.equal(inspection.results.health.profileId, 'p');
    assert.ok(inspection.results.list_mods.some(row => row.id==='candidate' && row.enabled));
    assert.deepEqual(messages.find(item => item.id === 8).result.structuredContent, {active:[],recent:[]});
    t.diagnostic('isolated stdio: 69 adapter + 7 local tools, schemas, session and queue reads, missing session.mjs checked');
    const stdioNative=JSON.parse(messages.find(item=>item.id===6).result.content[0].text);
    assert.deepEqual(stdioNative.deploymentTargets.map(row=>row.typeId),['','own_alias']);
    assert.equal(stdioNative.updater.state,'idle');assert.equal(stdioNative.shutdownPermit,false);
    assert.equal(stdioNative.staging.tagStatus,'present');assert.equal(stdioNative.staging.readinessVerified,false);
    for (const args of [['--health'], ['--call', 'list_dialogs', '{}']]) {
      const cli = launch(...args);
      let stdout = '', stderr = ''; cli.stdout.on('data', data => stdout += data); cli.stderr.on('data', data => stderr += data);
      assert.equal(await new Promise(resolve => cli.on('close', resolve)), 0, stderr);
      assert.ok(JSON.parse(stdout).content);
    }
  }
});

async function registerSourceTools(api, {fakeOperations, selectors = {}, util = {}}) {
  const sourceFile=fileURLToPath(new URL('./extension.cjs',import.meta.url));
  const sourceRequire=createRequire(sourceFile);
  const vendor=process.env.VORTEX_ADAPTER_TEST_VENDOR
    || path.join(paths.build, 'upstream/package.json');
  const vendorRequire=createRequire(vendor);
  const {z}=vendorRequire('zod');
  const registered=new Map();
  const inert=()=>({});
  const mockedRequire=id=>{
    if(id==='zod')return{z};
    if(id==='./vortexControl')return new Proxy({}, {get:()=>inert});
    if(id==='@modelcontextprotocol/server')return{McpServer:class{}};
    if(id==='@modelcontextprotocol/node')return{};
    if(id==='@nexusmods/vortex-api')return{actions:{},selectors,util,log(){}};
    if(id==='./guard.cjs')return{createOperations:()=>fakeOperations ?? {},safe:value=>value};
    if(id==='./collection-wizard-controller.cjs')return{getCollectionWizardController:inert};
    if(id==='./collection-dialog-controller.cjs')return{createCollectionDialogController:inert};
    if(id==='./collection-update-prompt.cjs')return{getCollectionUpdatePromptController:inert};
    if(id==='./download-identity.cjs')return{...sourceRequire(id),catalogFromDisk:inert};
    if(id==='./local-install-binding.cjs')return{localInstallAdmission:()=>inert};
    if(id==='./http-ingress.cjs')return{acquire:()=>()=>{}};
    return sourceRequire(id);
  };
  const module={exports:{}};
  vm.runInThisContext('(function(require,module,exports,__dirname,__filename){'+await fs.readFile(sourceFile,'utf8')+'\n})')(mockedRequire,module,module.exports,fileURLToPath(new URL('.',import.meta.url)),sourceFile);
  module.exports.register({registerTool(name,definition,handler){registered.set(name,{definition,handler});}},api);
  return {registered, sourceRequire};
}

test('list_mods joins summaries and installation state from the same resident snapshot', async () => {
  const gameId = 'cyberpunk2077';
  const snapshot = (state, enabled) => ({gameId, profile: {gameId, modState: {modA: {enabled}}},
    persistent: {mods: {[gameId]: {modA: {id: 'modA', state, attributes: {name: 'Mod A'}}}}}});
  for (const explicitGame of [true, false]) {
    const initial = snapshot('installed', true), changed = snapshot('installing', false);
    let reads = 0;
    const getState = () => ++reads === 1 ? initial : changed;
    const api = {getState, store: {getState}};
    const {registered} = await registerSourceTools(api, {
      selectors: {activeGameId: current => current.gameId, activeProfile: current => current.profile, knownGames: () => [{id: gameId}]},
      util: {renderModName: mod => mod.attributes.name},
    });
    const reply = await registered.get('list_mods').handler(explicitGame ? {gameId} : {});
    assert.deepEqual(JSON.parse(reply.content[0].text), [
      {id: 'modA', name: 'Mod A', enabled: true, installationState: 'installed', installed: true},
    ]);
    assert.equal(reads, 1);
  }
});

test('list_mods projects canonical keys and fails closed on malformed active flags', async () => {
  const gameId = 'cyberpunk2077';
  const secondGameId = 'other-game';
  const rows = {
    m: {id: 'm', state: 'installed', type: '', attributes: {name: 'Mod A', version: '1.0'}},
    alias: {id: 'm', state: 'installing', type: '', attributes: {name: 'Mod B'}},
    z: {id: 'z', state: 'downloaded', type: '', attributes: {name: 'Unrelated'}},
  };
  const modState = {m: {enabled: true}, alias: {enabled: false}};
  const state = {profile: {gameId, modState}, persistent: {mods: {[gameId]: rows, [secondGameId]: {m: rows.m}}}};
  const renderModName = mod => mod.attributes.name;
  const {registered} = await registerSourceTools({getState: () => state, store: {getState: () => state}}, {
    selectors: {activeGameId: () => gameId, activeProfile: current => current.profile,
      knownGames: () => [{id: gameId}, {id: secondGameId}]},
    util: {renderModName},
  });
  const read = args => registered.get('list_mods').handler({gameId, ...args});
  const data = reply => JSON.parse(reply.content[0].text);
  assert.deepEqual(data(await read({nameFilter: 'moD', limit: 2})), [
    {id: 'm', name: 'Mod A', type: '', version: '1.0', enabled: true, installationState: 'installed', installed: true},
    {id: 'alias', name: 'Mod B', type: '', enabled: false, installationState: 'installing', installed: false},
  ]);
  assert.deepEqual(data(await read({nameFilter: 'b', limit: 1})).map(row => row.id), ['alias']);
  assert.deepEqual(data(await read({enabledOnly: true})).map(row => row.id), ['m']);
  assert.equal(data(await read({nameFilter: 'Unrelated'}))[0].enabled, false);
  assert.deepEqual(data(await read({gameId: secondGameId, enabledOnly: true})), []);
  const malformed = ['false', 1, null, undefined];
  for (const enabled of malformed) {
    modState.m.enabled = enabled;
    for (const enabledOnly of [false, true]) {
      const reply = await read({enabledOnly, limit: 1});
      assert.equal(reply.isError, true);
      assert.equal(data(reply).error, 'MOD_LIST_STATE_INVALID');
    }
  }
  delete state.persistent.mods;
  assert.deepEqual(data(await read({})), []);
  state.persistent.mods = [];
  assert.equal(data(await read({})).error, 'MOD_LIST_STATE_INVALID');
  assert.equal(data(await read({gameId: 'unknown-game'})).error, 'UNKNOWN_GAME');
});

test('source registration accepts complete native-dialog success after modeled callback', async () => {
  // Validate the production registration's real Zod schema. Only lifecycle and
  // operation collaborators are modeled; no Vortex, HTTP listener or disk effect.
  let success;
  const fakeOperations = new Proxy({}, {get: (_target, key) => key === 'respond_native_dialog' ? async () => success : () => ({})});
  const {registered, sourceRequire} = await registerSourceTools({}, {fakeOperations});
  const {createNativeDialogController}=sourceRequire('./native-dialog-controller.cjs');
  const {QUESTION_TEXT}=sourceRequire('./collection-dialog-policy.cjs');
  const {VERIFICATION}=sourceRequire('./receipts.cjs');
  const tool=registered.get('respond_native_dialog');assert.ok(tool);
  for(const [family,action]of [['dependency','cancel'],['dependency','ignore_dependencies'],['version','update_current_profile']]){
    const question={id:'current-native-dialog',type:'question',title:family==='dependency'?'Updating may break dependencies':'Existing mod',defaultAction:undefined,
      content:{text:family==='dependency'?"You're updating a mod that others depend upon and the update doesn't seem to be compatible (according to the dependency information). If you continue we have to disable these dependencies, otherwise you'll continually get warnings about it.":QUESTION_TEXT,options:{wrap:true},checkboxes:[{id:'remember',value:false,text:'Remember my choice'}]},actions:family==='dependency'?['Cancel','Ignore']:['Cancel','Update all profiles','Update current profile']};
    const state={persistent:{profiles:{profile:{gameId:'game'}}},settings:{profiles:{nextProfileId:'profile'}},session:{notifications:{dialogs:[question]}}};
    let nativeCalls=0;
    const api={getState:()=>state,closeDialog(id,_label,input){nativeCalls++;assert.equal(id,question.id);assert.deepEqual(input,{remember:false});state.session.notifications.dialogs=[];}};
    const controller=createNativeDialogController(api,{selectors:{activeGameId:()=> 'game',activeProfileId:()=> 'profile'},assertRead(){},assertRespond(){}});
    const observed=await controller.read({gameId:'game',profileId:'profile'});
    const response=await controller.respond({gameId:'game',profileId:'profile',dialogId:observed.dialogId,fingerprint:observed.fingerprint,action},{});
    assert.equal(nativeCalls,1);
    success={protocol:'vortex-agent/1',requestId:'native-dialog-schema-'+action,operation:'respond_native_dialog',status:'complete',operationCompleted:true,diskDeploymentVerified:false,verificationRequired:VERIFICATION,...response,gameId:'game',profileId:'profile'};
    const result=await tool.handler({});assert.notEqual(result.isError,true);
    const accepted=tool.definition.outputSchema.safeParse(result.structuredContent);
    assert.equal(accepted.success,true,JSON.stringify(accepted.error?.issues));
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    assert.equal(tool.definition.outputSchema.omit({status:true}).safeParse(result.structuredContent).success,false,'prior strict schema rejects status only after callback effect');
  }
});
