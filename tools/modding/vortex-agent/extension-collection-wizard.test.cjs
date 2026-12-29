'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const {LOCAL_DOWNLOAD} = require('./collection-release-state.cjs');
const {safe} = require('./serialization.cjs');

// Execute the maintained registration/start code with explicit MCP, schema and
// host collaborators. This checks wiring, not Zod implementation or native UI.
function fixture() {
  const calls = [], tools = new Map(), controllers = new WeakMap(), dialogs = new WeakMap(), privateDialogs = new WeakMap(), prompts = new WeakMap();
  function schema(kind, value) {
    const node = {kind, value, constraints: {}};
    for (const key of ['min', 'max', 'regex', 'default']) node[key] = v => {node.constraints[key] = v; return node;};
    for (const key of ['int', 'positive', 'nonnegative', 'optional']) node[key] = () => {node.constraints[key] = true; return node;};
    return node;
  }
  const z = Object.fromEntries(['string', 'number', 'boolean', 'strictObject', 'enum', 'literal', 'array', 'record']
    .map(kind => [kind, value => schema(kind, value)]));
  const selectors = {}, util = {}, api = {};
  let operationsOptions;
  const operations = {advance_collection_update_prompt:async args=>{calls.push(['prompt',args]);return {operation:'advance_collection_update_prompt',...args};},respond_collection_dialog:async args=>{calls.push(['respond',args]);return {operation:'respond_collection_dialog',...args};},
    read_tracked_nexus_install_readiness: async (args, signal) => {
      calls.push(['trackedZip', args, signal]);
      return { nativeInstallSupported: false, effectsAllowed: false };
    },
    read_tracked_nexus_batch_plan: async (args, signal) => {
      calls.push(['trackedBatch',args,signal]);
      return {version:2,context:args.context,initialStateSHA256:'e'.repeat(64),deploy:null,
        steps:args.sources.map((row,i)=>({...row,modId:'Fixture '+i,sourceSHA256:String(i).repeat(64),archiveGenerationSHA256:String(i+2).repeat(64)}))};
    },
    respond_private_collection_dialog:async args=>{calls.push(['respondPrivate',args]);return {operation:'respond_private_collection_dialog',...args};},
    advance_collection_wizard: async args => {calls.push(['advance', args]); return {operation:'advance_collection_wizard', ...args};}};
  for (const name of ['read_tracked_nexus_zip_plan','install_tracked_nexus_zip',
    'read_tracked_nexus_rar5_plan','install_tracked_nexus_rar5']) {
    operations[name] = async (args, signal) => {
      calls.push([name, args, signal]);
      return name.startsWith('read_') ? {modId:'fixture'} : {operation:name,enabled:false};
    };
  }
  const modules = {
    'node:http': {createServer() {calls.push(['createServer']); return {on(){}, listen(){calls.push(['listen']);}};}},
    '@modelcontextprotocol/server': {McpServer: class {}},
    '@modelcontextprotocol/node': {localhostHostValidation:()=>()=>true, localhostOriginValidation:()=>()=>true},
    zod: {z}, '@nexusmods/vortex-api': {selectors, util, actions:{}, log(){}},
    './guard.cjs': {createOperations(_api, _actions, _selectors, options) {operationsOptions=options; return operations;},
      safe:(value,api,kind,credentials)=>kind==='read_tracked_nexus_batch_plan' ? safe(value,api,kind,credentials) : value},
    './collection-wizard-host.cjs': {createWizardHostAdmission:()=>()=>({})},
    './collection-release-state.cjs': {LOCAL_DOWNLOAD, readCollectionReleaseState(owner, selected, args) {
      assert.equal(owner,api); assert.equal(selected,selectors);
      calls.push(['releaseState',args]);
      return {nativeEffects:false};
    }},
    './private-collection-activation.cjs': {readReleaseWithPrivateRoots(owner,selected,args) {
      assert.equal(owner,api); assert.equal(selected,selectors);
      calls.push(['rootReleaseState',args]);
      return {nativeEffects:false,privateRootMatches:['fixture']};
    }},
    './private-collection-stage.cjs': {createPrivateCollectionStage:()=>()=>({})},
    './collection-wizard-controller.cjs': {getCollectionWizardController(owner, options) {
      assert.equal(options.selectors, selectors); assert.equal(options.util, util);
      calls.push(['controller', owner]);
      if (!controllers.has(owner)) controllers.set(owner, {dialogBinding:()=>({epochReady:true}),readiness:async()=>({status:'idle', nativeTransitionVerified:false})});
      return controllers.get(owner);
    }},
    './collection-dialog-controller.cjs': {createCollectionDialogController(owner, options) {
      const isPrivate=typeof options.authorizePrivateTarget==='function';
      calls.push([isPrivate?'privateDialog':'dialog',owner]);
      assert.equal(options.selectors,selectors);assert.equal(options.util,util);
      const d={readiness:async()=>({status:'held',sourceAdmitted:false}),getBinding:options.getBinding};
      (isPrivate?privateDialogs:dialogs).set(owner,d);return d;
    }},
    './collection-update-prompt.cjs': {getCollectionUpdatePromptController(owner){calls.push(['updateController',owner]);if(!prompts.has(owner))prompts.set(owner,{readiness:async()=>({status:'idle',nativePromptDismissalVerified:false})});return prompts.get(owner);}},
    './download-identity.cjs': {...require('./download-identity.cjs'),catalogFromDisk:()=>({})},
    './download-retirement-readiness.cjs': require('./download-retirement-readiness.cjs'),
    './installed-candidate-assessment.cjs': {LIMITS:{comparisons:20}},
    './local-install-binding.cjs': {localInstallAdmission:()=>async()=>({})},
    './http-ingress.cjs': {acquire:()=>()=>{}},
    './serialization.cjs': {publicErrorCode:e=>e.message},
    './receipts.cjs': require('./receipts.cjs'),
    './install-diagnostics.cjs': {PHASES:[], STATES:[], REASONS:[], WAITS:[], METRICS:[]},
  };
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/extension.cjs', 'utf8'), {
    module, require:name=>modules[name]??{}, AbortController, setTimeout, clearTimeout,
  }, {timeout:1000});
  const server={registerTool(name, config, handler) {assert.ok(!tools.has(name)); tools.set(name,{config,handler});}};
  return {api, calls, tools, server, extension:module.exports, controllers, dialogs, privateDialogs, prompts, options:()=>operationsOptions};
}

test('wizard controller exists before listener and is reused by operation registration', () => {
  const f=fixture(); f.extension.start(f.api);
  assert.deepEqual(f.calls.slice(0,5).map(([name])=>name),['controller','dialog','privateDialog','updateController','createServer']);
  f.extension.register(f.server, f.api);
  assert.equal(f.options().wizard, f.controllers.get(f.api));
  const other={}; const server={registerTool(){}}; f.extension.register(server,other);
  assert.notEqual(f.options().wizard, f.controllers.get(f.api));
});

test('tracked ZIP readiness keeps the full original context and no mutation authority', async () => {
  const f = fixture();
  f.extension.register(f.server, f.api);
  const tool = f.tools.get('read_tracked_nexus_install_readiness');
  const schema = tool.config.inputSchema;
  assert.equal(schema.kind, 'strictObject');
  assert.deepEqual(Object.keys(schema.value).sort(),
    ['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds',
      'downloadId','nexusModId','nexusFileId','size','sha256'].sort());
  assert.equal(schema.value.size.constraints.max, 64 * 1024 ** 2);
  assert.equal(tool.config.annotations.readOnlyHint, true);
  assert.equal(tool.config.annotations.destructiveHint, false);
  const signal = new AbortController().signal;
  const args = { downloadId: 'original' };
  const reply = await tool.handler(args, { signal });
  assert.deepEqual(JSON.parse(reply.content[0].text), {nativeInstallSupported:false,effectsAllowed:false});
  assert.deepEqual(f.calls.at(-1), ['trackedZip', args, signal]);
});

test('tracked archive plans and writes dispatch to the matching guarded method only', async () => {
  const f=fixture();
  f.extension.register(f.server,f.api);
  const signal=new AbortController().signal;
  for (const format of ['zip','rar5']) {
    for (const write of [false,true]) {
      const name=write ? 'install_tracked_nexus_'+format : 'read_tracked_nexus_'+format+'_plan';
      const {config,handler}=f.tools.get(name);
      assert.equal(config.inputSchema.kind,'strictObject');
      const fields=config.inputSchema.value;
      assert.deepEqual(Object.keys(fields).sort(),['gameId','profileId','gamePath','stagingPath','downloadPath',
        'filesystemIds','downloadId','nexusModId','nexusFileId','size','sha256',
        ...(write ? ['modId','requestId','reviewSHA256'] : [])].sort());
      assert.equal(fields.size.constraints.max,64*1024**2);
      assert.equal(config.annotations.readOnlyHint,!write);
      assert.equal(config.annotations.destructiveHint,write);
      if (write) assert.equal(config.outputSchema.value.stateSHA256.constraints.optional,true);
      const args={downloadId:'fixture'};
      const before=f.calls.length;
      const result=await handler(args,{signal});
      assert.deepEqual(f.calls.slice(before),[[name,args,signal]]);
      if (write) assert.equal(result.structuredContent.operation,name);
      else assert.equal(result.structuredContent,undefined);
    }
  }
});

test('tracked batch read uses bounded strict sources and returns exact operational pins or a refusal', async () => {
  const f=fixture(), signal=new AbortController().signal;
  f.api.getState=()=>({persistent:{nexus:{userInfo:{name:'Fixture'}}}});
  f.extension.register(f.server,f.api);
  const name='read_tracked_nexus_batch_plan', {config,handler}=f.tools.get(name);
  assert.equal(config.annotations.readOnlyHint,true);
  assert.equal(config.annotations.destructiveHint,false);
  const {context,sources}=config.inputSchema.value;
  assert.equal(config.inputSchema.kind,'strictObject');
  assert.deepEqual(Object.keys(config.inputSchema.value).sort(),['context','sources']);
  assert.equal(context.kind,'strictObject');
  assert.equal(context.value.gameId.value,'cyberpunk2077');
  assert.equal(context.value.filesystemIds.kind,'strictObject');
  assert.equal(sources.kind,'array');
  assert.deepEqual(sources.constraints,{min:2,max:8});
  assert.equal(sources.value.kind,'strictObject');
  assert.deepEqual(Object.keys(sources.value.value).sort(),
    ['operation','requestId','downloadId','nexusModId','nexusFileId','size','sha256'].sort());
  const operations=['install_tracked_nexus_zip','install_tracked_nexus_rar5'];
  assert.deepEqual(sources.value.value.operation.value,operations);
  assert.equal(sources.value.value.size.constraints.max,64*1024**2);
  const args={context:{gameId:'cyberpunk2077',profileId:'profile',gamePath:'C:\\Fixture\\game',
    stagingPath:'C:\\stage',downloadPath:'C:\\downloads',filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}},
    sources:operations.map((operation,i)=>({operation,requestId:'request_'+i,downloadId:'archive_'+i,
      nexusModId:i+1,nexusFileId:i+3,size:200+i,sha256:(i?'a':'b').repeat(64)}))};
  const reply=await handler(args,{signal});
  assert.deepEqual(f.calls.at(-1),['trackedBatch',args,signal]);
  const plan=JSON.parse(reply.content[0].text);
  assert.deepEqual(plan,{version:2,context:args.context,initialStateSHA256:'e'.repeat(64),deploy:null,
    steps:args.sources.map((row,i)=>({...row,modId:'Fixture '+i,sourceSHA256:String(i).repeat(64),archiveGenerationSHA256:String(i+2).repeat(64)}))});
  for (const corrupt of [
    p=>{p.unexpected='extra';},p=>{p.deploy={};},p=>{p.version=1;},p=>{p.context.gameId='other';},
    p=>{p.context.filesystemIds.extra='1:5';},p=>{p.context.profileId=['profile'];},
    p=>{p.context.stagingPath='C:\\stage\\https://example.invalid';},p=>{p.initialStateSHA256=['a'.repeat(64)];},
    p=>{p.initialStateSHA256='short';},p=>{p.steps[0].operation='deploy_mods';},p=>{p.steps[1].size=0;},
    p=>{p.steps[0].sourceSHA256=null;},p=>{p.steps[1].raw='arbitrary';},p=>{p.steps.pop();}
  ]) {
    const invalid=structuredClone(plan);
    corrupt(invalid);
    assert.throws(()=>safe(invalid,f.api,name));
  }
  for(const token of ['archive_0',plan.steps[1].sourceSHA256,plan.steps[0].archiveGenerationSHA256,plan.initialStateSHA256,'Fixture 0','request_1']) {
    f.api.getState=()=>({confidential:{token}});
    const blocked=await handler(args,{signal});
    assert.equal(blocked.isError,true);
    assert.equal(JSON.parse(blocked.content[0].text).error,'OPERATIONAL_SECRET_OVERLAP');
    assert.ok(!blocked.content[0].text.includes(token));
  }
});

test('tracked archive state hashes remain exact only in their acknowledgements, receipts and reconciliation', () => {
  const stateSHA256='a'.repeat(64), account={getState:()=>({persistent:{nexus:{userInfo:{name:stateSHA256}}}})};
  for (const operation of ['install_tracked_nexus_zip','install_tracked_nexus_rar5']) {
    for (const kind of [operation,'operation_status','receipt','reconcile_operation']) {
      const result={operation,stateSHA256};
      const value=kind==='reconcile_operation'?{completion:result}:result;
      assert.deepEqual(safe(value,account,kind),value);
      assert.throws(()=>safe(value,account,kind,[stateSHA256]),/OPERATIONAL_SECRET_OVERLAP/);
      result.stateSHA256=[stateSHA256];
      assert.throws(()=>safe(value,account,kind),/OPERATIONAL_VALUE_NOT_CURATED/);
    }
  }
  assert.equal(safe({operation:'deploy_mods',stateSHA256},account,'receipt').stateSHA256,'[redacted]');
});

test('release state registers an optional bounded selection of exact local download IDs', async () => {
  const f=fixture(); f.extension.register(f.server,f.api);
  const tool=f.tools.get('read_collection_release_state');
  const schema=tool.config.inputSchema;
  assert.equal(schema.kind,'strictObject');
  assert.deepEqual(Object.keys(schema.value).sort(),['gameId','includePrivateRoots','localDownloadIds','profileId']);
  assert.equal(schema.value.gameId.value,'cyberpunk2077');
  assert.equal(tool.config.annotations.readOnlyHint,true);
  assert.equal(tool.config.annotations.destructiveHint,false);
  const roots=schema.value.includePrivateRoots;
  assert.equal(roots.kind,'literal');
  assert.equal(roots.value,true);
  assert.equal(roots.constraints.optional,true);
  const ids=schema.value.localDownloadIds;
  assert.equal(ids.kind,'array');
  assert.deepEqual(ids.constraints,{min:1,max:32,optional:true});
  assert.equal(ids.value.kind,'string');
  const pattern=ids.value.constraints.regex;
  assert.equal(pattern.test('dev_01-A'),true);
  assert.equal(pattern.test('a'.repeat(128)),true);
  for (const id of ['', '../other', 'a'.repeat(129)]) assert.equal(pattern.test(id),false);
  const scope={gameId:'cyberpunk2077',profileId:'active'};
  const scoped={...scope,includePrivateRoots:true};
  const reply=await tool.handler(scoped);
  assert.deepEqual(JSON.parse(reply.content[0].text),{nativeEffects:false,privateRootMatches:['fixture']});
  assert.deepEqual(f.calls.at(-1),['rootReleaseState',scoped]);
  for (const args of [scope,{...scope,localDownloadIds:['dev_01-A']}]) {
    const reply=await tool.handler(args);
    assert.deepEqual(JSON.parse(reply.content[0].text),{nativeEffects:false});
    assert.deepEqual(f.calls.at(-1),['releaseState',args]);
  }
});

test('read wizard is strict no-argument inspection routed to cached readiness', async () => {
  const f=fixture(); f.extension.register(f.server,f.api);
  const t=f.tools.get('read_collection_wizard');
  assert.equal(t.config.inputSchema.kind,'strictObject');
  assert.deepEqual(Object.keys(t.config.inputSchema.value),[]);
  assert.equal(t.config.annotations.readOnlyHint,true);
  assert.equal(t.config.annotations.destructiveHint,false);
  assert.equal(t.config.outputSchema,undefined);
  assert.deepEqual(JSON.parse((await t.handler({})).content[0].text),{status:'idle',nativeTransitionVerified:false});
  assert.equal(f.calls.some(c=>c[0]==='advance'),false);
});

test('advance keeps full guarded context and fixed wizard identities/actions', async () => {
  const f=fixture(); f.extension.register(f.server,f.api);
  const t=f.tools.get('advance_collection_wizard'), fields=t.config.inputSchema.value;
  assert.equal(t.config.inputSchema.kind,'strictObject');
  assert.deepEqual(Object.keys(fields).sort(), ['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds',
    'modId','archiveId','collectionId','revisionId','revisionNumber','action','trackedReviewSHA256'].sort());
  assert.equal(fields.trackedReviewSHA256.constraints.regex.test('a'.repeat(64)),true);
  assert.equal(fields.trackedReviewSHA256.constraints.regex.test('../wrong'),false);
  assert.equal(fields.filesystemIds.kind,'strictObject');
  assert.deepEqual(Object.keys(fields.filesystemIds.value).sort(),['downloadPath','gamePath','stagingPath']);
  for (const key of ['collectionId','revisionId','revisionNumber']) {
    assert.equal(fields[key].kind,'number'); assert.equal(fields[key].constraints.int,true);
    assert.equal(fields[key].constraints.positive,true); assert.equal(fields[key].constraints.max,Number.MAX_SAFE_INTEGER);
  }
  assert.deepEqual(Array.from(fields.action.value),['install_now','done','finish_without_optionals']);
  assert.equal(fields.modId.kind,'string'); assert.equal(fields.archiveId.kind,'string');
  assert.equal(fields.requestId.constraints.regex.test('request_123'),true);
  assert.equal(fields.requestId.constraints.regex.test('bad'),false);
  assert.equal(t.config.annotations.readOnlyHint,false); assert.equal(t.config.annotations.destructiveHint,true);
  const args={requestId:'request_123',action:'done'};
  const response=await t.handler(args);
  assert.equal(f.calls.find(c=>c[0]==='advance')[1],args);
  assert.equal(response.structuredContent.operation,'advance_collection_wizard');
  assert.equal(response.structuredContent.action,'done');
});

test('download retirement schema accepts ordinary archive paths above the generic ID limit', () => {
  const f=fixture();
  f.extension.register(f.server,f.api);
  const {config}=f.tools.get('retire_download');
  assert.equal(config.inputSchema.value.archivePath.constraints.max,248);
  assert.equal(config.inputSchema.value.downloadPath.constraints.max,248);
  assert.equal(f.tools.get('deploy_mods').config.inputSchema.value.downloadPath.constraints.max,200);
});

test('completion schema retains old operations and includes exact wizard transition fields', () => {
  const f=fixture(); f.extension.register(f.server,f.api);
  const status=f.tools.get('advance_collection_wizard').config.outputSchema;
  assert.equal(status.kind,'strictObject');
  assert.deepEqual(Array.from(status.value.operation.value),['install_download','install_local_archive','install_tracked_nexus_zip','install_tracked_nexus_rar5','set_mods_enabled','deploy_mods','download_nexus','advance_collection_wizard','respond_collection_dialog','respond_private_collection_dialog','advance_collection_update_prompt','respond_native_dialog','stage_reviewed_collection','start_reviewed_private_collection','finish_reviewed_private_collection','refresh_private_collection_conflicts','retire_reviewed_collection','pause_collection_install', 'dismiss_incomplete_private_collection','clone_active_cyberpunk_profile','set_deployment_automation','rebind_private_collection_ordering','add_reviewed_after_rule','retire_download','retire_local_dev']);
  for(const key of ['archiveId','collectionId','revisionId','revisionNumber','action','transition','nativeTransitionVerified']) {
    assert.equal(status.value[key].constraints.optional,true,key);
  }
  assert.deepEqual(Array.from(status.value.transition.value),['started','finished']);
  assert.equal(status.value.nativeTransitionVerified.value,true);
  const retirement=f.tools.get('retire_reviewed_collection').config;
  assert.equal(retirement.annotations.destructiveHint,true);
  for(const key of ['modId','expectedRootSHA256','keeperSHA256'])
    assert.equal(retirement.inputSchema.value[key].kind,'string');
  for(const key of ['rootRemoved','memberModsPreserved','memberDownloadsPreserved','profilesPreserved',
    'settingsPreserved','deploymentManifestPreserved'])
    assert.equal(status.value[key].value,true,key);
  assert.equal(status.value.diskDeploymentVerified.value,false);
  assert.equal(f.tools.get('deploy_mods').config.outputSchema,status);
  const rebind=f.tools.get('rebind_private_collection_ordering').config;
  assert.equal(rebind.outputSchema,status);
  assert.equal(rebind.annotations.readOnlyHint,false);
  assert.deepEqual(status.value.replacedCount.constraints,{int:true,min:2,max:3,optional:true});
  for (const key of ['edgeIndexes','oldTargetIds'])
    assert.deepEqual(rebind.inputSchema.value[key].constraints,{min:2,max:3});
  for(const key of ['ruleOwnerId','previousRulesSHA256','rulesSHA256','manifestSHA256'])
    assert.equal(status.value[key].constraints.optional,true,key);
});


test('distinct private and public dialog observers are created once per API before listening',()=>{
 const f=fixture();f.extension.start(f.api);const d=f.dialogs.get(f.api),privateDialog=f.privateDialogs.get(f.api);
 f.extension.register(f.server,f.api);f.extension.register({registerTool(){}},f.api);
 assert.notEqual(privateDialog,d);
 assert.equal(f.options().dialog,d);assert.equal(f.calls.filter(c=>c[0]==='dialog').length,1);assert.equal(d.getBinding().epochReady,true);
 assert.equal(f.options().privateDialog,privateDialog);assert.equal(f.calls.filter(c=>c[0]==='privateDialog').length,1);
 const other={};f.extension.register({registerTool(){}},other);
 assert.notEqual(f.options().dialog,d);assert.notEqual(f.options().privateDialog,privateDialog);
});
test('dialog tools expose only empty read and guarded fixed response schema',async()=>{
 const f=fixture();f.extension.register(f.server,f.api);const read=f.tools.get('read_collection_dialog'),write=f.tools.get('respond_collection_dialog');
 assert.deepEqual(Object.keys(read.config.inputSchema.value),[]);assert.equal(read.config.annotations.readOnlyHint,true);
 assert.deepEqual(JSON.parse((await read.handler({})).content[0].text),{status:'held',sourceAdmitted:false});
 assert.deepEqual(Object.keys(write.config.inputSchema.value).sort(),['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','modId','archiveId','collectionId','revisionId','revisionNumber','dialogId','action'].sort());
 assert.equal(write.config.inputSchema.value.action.value,'update_current_profile');assert.equal(write.config.annotations.destructiveHint,true);
 const args={requestId:'request_dialog_01',action:'update_current_profile'};const result=await write.handler(args);assert.equal(result.structuredContent.operation,'respond_collection_dialog');assert.equal(f.calls.find(c=>c[0]==='respond')[1],args);
});

test('private dialog schema requires exact original Start, member, Nexus pair, owner and fingerprint',async()=>{
  const f=fixture();f.extension.register(f.server,f.api);
  const read=f.tools.get('read_private_collection_dialog'),write=f.tools.get('respond_private_collection_dialog');
  assert.deepEqual(Object.keys(read.config.inputSchema.value),[]);assert.equal(read.config.annotations.readOnlyHint,true);
  const fields=write.config.inputSchema.value;
  assert.deepEqual(Object.keys(fields).sort(),[
    'gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds',
    'modId','archiveId','dialogId','startRequestId','trackedReviewSHA256','sessionId','memberKey',
    'downloadId','oldModId','nexusModId','nexusFileId','fingerprint','action',
  ].sort());
  assert.equal(fields.action.value,'update_current_profile');
  const args={requestId:'private_dialog_response',action:'update_current_profile'};
  assert.equal((await write.handler(args)).structuredContent.operation,'respond_private_collection_dialog');
  assert.equal(f.calls.find(c=>c[0]==='respondPrivate')[1],args);
});

test('update prompt observer is initialized before listener and reused as exact named guard controller',async()=>{const f=fixture();f.extension.start(f.api);f.extension.register(f.server,f.api);assert.equal(f.options().updatePrompt,f.prompts.get(f.api));const r=f.tools.get('read_collection_update_prompt'),w=f.tools.get('advance_collection_update_prompt');assert.deepEqual(Object.keys(r.config.inputSchema.value),[]);assert.equal(r.config.annotations.readOnlyHint,true);assert.deepEqual(JSON.parse((await r.handler({})).content[0].text),{status:'idle',nativePromptDismissalVerified:false});assert.deepEqual(Object.keys(w.config.inputSchema.value).sort(),['gameId','profileId','requestId','gamePath','stagingPath','downloadPath','filesystemIds','oldModId','collectionId','collectionSlug','revisionNumber','action'].sort());assert.equal(w.config.inputSchema.value.action.value,'download_update');const a={requestId:'prompt_request_01',action:'download_update'};assert.equal((await w.handler(a)).structuredContent.operation,'advance_collection_update_prompt');});
