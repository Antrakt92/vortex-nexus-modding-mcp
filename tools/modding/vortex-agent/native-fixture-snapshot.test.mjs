import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { storedZip } from './stored-zip-test-fixture.mjs';
import receipts from './receipts.cjs';
import {readInventorySnapshot} from './session.mjs';
import { ORDINARY_MOD_LIMIT, ordinaryModProof, assertOrdinaryModSnapshot, assertPauseRound, hasGracefulFixtureClose, observeFixtureTerminal,
  assertIsolatedSupportCopy, residentFixtureSource, isolatedEnvironment, isolatedFixtureMode, isolatedHostSnapshot,
  verifyOwnerSwitch, verifyTrackedBatch, verifyTrackedRemainder, verifyTrackedFixtureDisk,
  inventoryDiagnostic, remainingFixturePids, observeOrdinaryHold, ordinaryProcessesPreserved, stoppedOrdinaryCohort } from './native-fixture-snapshot.mjs';

const isolatedSupport = 'F:/test/local-state/vortex-agent-native-fixture/native_20261201072130156/userdata/plugins/Cyberpunk 2077 Support for Vortex copy';
const isolatedArgs = ['--run', '--isolated-only', '--tracked-zip-probe', '--mcp-local-archive', '--host-version', '2.12.0',
  '--vortex-exe-sha256', 'a'.repeat(64), '--support-extension', isolatedSupport, '--support-index-sha256', 'b'.repeat(64)];
const rarArgs = isolatedArgs.map(item => item === '--tracked-zip-probe' ? '--tracked-rar5-probe' : item);
test('cleanup probe uses only the isolated 2.12 archive fixture',()=>{
  const args=isolatedArgs.map(k=>k==='--tracked-zip-probe'?'--cleanup-batch-probe':k);
  assert.equal(isolatedFixtureMode(args),true);
  for(const key of ['--isolated-only','--mcp-local-archive','--support-index-sha256','--vortex-exe-sha256'])
    assert.throws(()=>isolatedFixtureMode(args.filter(v=>v!==key)),/ISOLATED_FIXTURE_OPTIONS/);
  for(const key of ['--with-existing-mod','--ordinary-workspace','--tracked-zip-probe','--download-retirement-probe'])
    assert.throws(()=>isolatedFixtureMode([...args,key]),/ISOLATED_FIXTURE_OPTIONS/);
});

const batchArgs = isolatedArgs.map(item => item === '--tracked-zip-probe' ? '--tracked-batch-probe' : item);
const remainderArgs = isolatedArgs.map(item => item === '--tracked-zip-probe' ? '--tracked-remainder-probe' : item);
const switchArgs = isolatedArgs.map(item => item === '--tracked-zip-probe' ? '--owner-switch-probe' : item);

test('tracked switch is one exclusive 2.12 fixture with no outside journal or profile',()=>{
  const args=switchArgs.map(item=>item==='--owner-switch-probe'?'--tracked-switch-probe':item);
  assert.equal(isolatedFixtureMode(args),true);
  for(const key of ['--isolated-only','--mcp-local-archive','--support-index-sha256','--vortex-exe-sha256'])
    assert.throws(()=>isolatedFixtureMode(args.filter(item=>item!==key)),/ISOLATED_FIXTURE_OPTIONS/);
  for(const key of ['--owner-switch-probe','--tracked-switch-probe','--tracked-batch-probe','--tracked-remainder-probe',
    '--tracked-zip-probe','--tracked-rar5-probe','--journal','--plan-client-root','--ordinary-workspace','--wizard-runner'])
    assert.throws(()=>isolatedFixtureMode([...args,key]),/ISOLATED_FIXTURE_OPTIONS/);
  assert.throws(()=>isolatedFixtureMode(args.map(key=>key==='2.12.0'?'2.11.0':key)),/ISOLATED_FIXTURE_OPTIONS/);
});

test('switch fixture requires its own isolated 2.12 host, archived inputs and private journal', () => {
  assert.equal(isolatedFixtureMode(switchArgs), true);
  for (const arg of ['--isolated-only','--mcp-local-archive','--support-index-sha256','--vortex-exe-sha256'])
    assert.throws(() => isolatedFixtureMode(switchArgs.filter(key => key !== arg)), /ISOLATED_FIXTURE_OPTIONS/);
  for (const arg of ['--owner-switch-probe','--tracked-batch-probe','--tracked-zip-probe','--tracked-rar5-probe',
    '--journal','--plan-client-root','--ordinary-workspace','--stopped-ordinary','--wizard-runner'])
    assert.throws(() => isolatedFixtureMode([...switchArgs,arg]), /ISOLATED_FIXTURE_OPTIONS/);
});

test('mixed batch requires a fresh isolated fixture and excludes every other probe and path override', () => {
  assert.equal(isolatedFixtureMode(batchArgs), true);
  assert.equal(isolatedFixtureMode([...batchArgs, '--with-existing-mod']), true);
  assert.throws(() => isolatedFixtureMode(batchArgs.filter(arg => arg !== '--isolated-only')), /ISOLATED_FIXTURE_OPTIONS/);
  for (const extra of ['--tracked-zip-probe', '--tracked-rar5-probe', '--tracked-batch-probe',
    '--own-local-plan', '--plan-client-root', '--journal', '--ordinary-workspace', '--stopped-ordinary'])
    assert.throws(() => isolatedFixtureMode([...batchArgs, extra]), /ISOLATED_FIXTURE_OPTIONS/);
});

test('a stopped batch and its remainder require one exclusive isolated 2.12 fixture', () => {
  assert.equal(isolatedFixtureMode(remainderArgs),true);
  assert.equal(isolatedFixtureMode([...remainderArgs,'--with-existing-mod']),true);
  for (const key of remainderArgs)
    assert.throws(()=>isolatedFixtureMode(remainderArgs.filter(arg=>arg!==key)),/ISOLATED_FIXTURE_OPTIONS/);
  assert.throws(()=>isolatedFixtureMode(remainderArgs.map(k=>k==='2.12.0'?'2.11.0':k)),/ISOLATED_FIXTURE_OPTIONS/);
  for (const key of ['--tracked-zip-probe','--tracked-rar5-probe','--tracked-batch-probe','--tracked-remainder-probe',
    '--owner-switch-probe','--journal','--plan-client-root','--ordinary-workspace','--stopped-ordinary','--own-local-plan'])
    assert.throws(()=>isolatedFixtureMode([...remainderArgs,key]),/ISOLATED_FIXTURE_OPTIONS/);
});

test('isolated tracked fixture is exclusive to reviewed 2.12 stock and test support sources', () => {
  assert.equal(isolatedFixtureMode(isolatedArgs), true);
  assert.equal(isolatedFixtureMode([...isolatedArgs, '--with-existing-mod']), true);
  assert.equal(isolatedFixtureMode(rarArgs), true);
  for (const extra of ['--tracked-zip-probe', '--tracked-rar5-probe', '--ordinary-workspace', '--stopped-ordinary'])
    assert.throws(() => isolatedFixtureMode([...rarArgs, extra]), /ISOLATED_FIXTURE_OPTIONS/);
  assert.throws(() => isolatedFixtureMode(rarArgs.filter(arg => arg !== '--isolated-only')), /ISOLATED_FIXTURE_OPTIONS/);
  assert.equal(isolatedFixtureMode(['--run', '--stopped-ordinary']), false);
  for (const key of ['--isolated-only', '--tracked-zip-probe', '--mcp-local-archive', '2.12.0', '--support-extension'])
    assert.throws(() => isolatedFixtureMode(isolatedArgs.filter(item => item !== key)), /ISOLATED_FIXTURE_OPTIONS/);
  for (const key of ['--isolated-only', '--stopped-ordinary', '--ordinary-workspace', '--ordinary-manifest',
    '--wizard-runner', '--input-loader-archive', '--required-wizard-probe', '--download-retirement-probe', 'unexpected'])
    assert.throws(() => isolatedFixtureMode([...isolatedArgs, key]), /ISOLATED_FIXTURE_OPTIONS/);
  assert.throws(() => isolatedFixtureMode(isolatedArgs.map(item => item === '2.12.0' ? '2.11.0' : item)), /ISOLATED_FIXTURE_OPTIONS/);
  assertIsolatedSupportCopy(path.win32.normalize(isolatedSupport));
  for (const folder of ['C:/ordinary/plugins/Cyberpunk 2077 Support for Vortex 1', isolatedSupport.replace('F:', '//server'),
    isolatedSupport.replace('native_20261201072130156', '..'), isolatedSupport.replace('/test/', '/test/../')])
    assert.throws(() => assertIsolatedSupportCopy(folder), /ISOLATED_FIXTURE_SUPPORT_COPY_REQUIRED/);
});

test('isolated launcher preflight uses only the test support copy, official binaries, process census and fixture port', async () => {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function main()'), source.indexOf("  const runId = 'native_'"));
  const calls = [], support = path.win32.normalize(isolatedSupport);
  const exe = 'C:\\Program Files\\Vortex\\Vortex.exe';
  const inventory = [{ pid: 3 }, { pid: 1 }];
  const deny = () => { throw Error('ordinary access forbidden'); };
  const scope = {
    process: { argv: ['node', 'runner', ...isolatedArgs], platform: 'win32' },
    path: path.win32, paths: { workspace: 'F:\\test', absolute: path.win32.normalize }, base: 'F:\\test\\local-state\\fixture',
    must: (ok, code) => { if (!ok) throw Error(code); }, isolatedFixtureMode, assertIsolatedSupportCopy,
    loadFixtureAdmission: () => ({admission:{provenance:{vortexExeSha256:'a'.repeat(64)}, appAsarSha256:'c'.repeat(64)}}),
    reviewedFixtureExtensions: () => ({}), sha: () => 'b'.repeat(64),
    fs: { existsSync: () => true, lstatSync: () => ({isSymbolicLink: () => false}),
      readFileSync(file) { calls.push(file); return '{"name":"Cyberpunk 2077"}'; } },
    net: {createServer: () => ({once() {}, listen(port, address, cb) { calls.push([port, address]); cb(); }, close(cb) { cb(); }})},
    pinOrdinaryFile: file => calls.push(file),
    isolatedHostSnapshot: (config, census) => isolatedHostSnapshot(config, census, file => {
      calls.push(file); return {file, sha256:file === exe ? 'a'.repeat(64) : 'c'.repeat(64)};
    }),
    processes: allowEmpty => { assert.equal(allowEmpty, true); return [...inventory]; },
    snapshot: deny, pairedSnapshot: deny, stoppedSnapshot: deny, tool: deny, observeOrdinaryHold: deny,
    absentOrdinaryListener: deny, spawn: deny,
  };
  const run = () => vm.runInNewContext(body + '\nreturn before; }\nmain()', scope);
  const expected = [path.win32.join(support, 'info.json'), path.win32.join(support, 'index.js')];
  const first = await run();
  assert.deepEqual(calls, [...expected, ...expected, [3702, '127.0.0.1'], exe, path.join(path.dirname(exe), 'resources/app.asar')]);
  assert.deepEqual(first.processes, [{pid:1}, {pid:3}]);
  assert.equal(first.mode, 'isolated-only');
  inventory.length = 0;
  for (const args of [rarArgs, batchArgs, remainderArgs, switchArgs]) {
    scope.process.argv = ['node', 'runner', ...args];
    calls.length = 0;
    assert.deepEqual((await run()).processes, []);
    assert.deepEqual(calls, [...expected, ...expected, [3702, '127.0.0.1'], exe, path.join(path.dirname(exe), 'resources/app.asar')]);
  }
  calls.length = 0;
  scope.process.argv = scope.process.argv.map(item => item === isolatedSupport ? 'C:\\ordinary\\plugins\\support' : item);
  await assert.rejects(run(), /ISOLATED_FIXTURE_SUPPORT_COPY_REQUIRED/);
  assert.deepEqual(calls, []);
});

test('isolated host pin drift refuses the fixture and child workspace does not inherit caller overrides', () => {
  const pins = {exe: path.resolve('synthetic.exe'), expectedExe:'a', expectedAsar:'b'};
  for (const [exe, asar] of [['c','b'],['a','c']])
    assert.throws(() => isolatedHostSnapshot(pins, () => [], file => ({sha256:file === pins.exe ? exe : asar})),
      /ISOLATED_FIXTURE_HOST_CHANGED/);
  const root = path.resolve('owned'), child = isolatedEnvironment(root, {
    SystemRoot:'Windows', Path:'system', APPDATA:'ordinary', USERPROFILE:'ordinary', HOME:'ordinary',
    NEXUS_RUNTIME_WORKSPACE:'ordinary', NEXUS_WORKSPACE:'ordinary', ELECTRON_USERDATA:'ordinary', NODE_OPTIONS:'ordinary',
    NEXUS_CONTEXT_ROOT:'ordinary', VORTEX_AGENT_FIXTURE_RESTART_PLAN_SHA256:'ordinary',
    ELECTRON_RUN_AS_NODE:'1', TEMP:'ordinary', TMP:'ordinary', LOCALAPPDATA:'ordinary',
  });
  assert.equal(child.SystemRoot, 'Windows'); assert.equal(child.Path, 'system');
  assert.equal(child.NEXUS_RUNTIME_WORKSPACE, root);
  assert.equal(child.NEXUS_WORKSPACE, root);
  assert.equal(child.VORTEX_AGENT_NATIVE_FIXTURE, root);
  assert.equal(child.ELECTRON_USERDATA, path.join(root, 'early-userdata'));
  assert.equal(child.APPDATA, path.join(root, 'appdata'));
  assert.equal(child.ELECTRON_APPDATA, child.APPDATA);
  assert.equal(child.TEMP, path.join(root, 'temp'));
  assert.equal(child.TMP, child.TEMP);
  for (const key of ['NEXUS_CONTEXT_ROOT','ELECTRON_RUN_AS_NODE','VORTEX_AGENT_FIXTURE_RESTART_PLAN_SHA256','NODE_OPTIONS'])
    assert.ok(!Object.hasOwn(child,key),key);
  assert.equal(child.USERPROFILE, path.join(root, 'home'));
  assert.ok(!Object.values(child).includes('ordinary'));
});

function stagedScripts(t) {
  const { root } = holdFixture(t), modId = 'Fixture Scripts-990001-1-0';
  const input = { stage: path.join(root, 'staging'), game: path.join(root, 'game'), downloads: path.join(root, 'downloads') };
  for (const dir of Object.values(input)) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(input.game, 'vortex.deployment.json'), '{"files":[]}');
  const dst = path.join(input.stage, modId, 'r6/scripts/McpFixture');
  fs.mkdirSync(dst, {recursive:true});
  const entries = Array.from({length:34}, (_, i) => {
    const data = Buffer.from('// synthetic fixture member ' + i + '\n');
    fs.writeFileSync(path.join(dst, 'file' + i + '.reds'), data);
    return ['r6/scripts/McpFixture/file' + i + '.reds', data];
  });
  entries.push(['ReadMe.txt', Buffer.from('Synthetic archive-only document\n')]);
  return {input, modId, entries, dst};
}

test('fixture RPC preserves a typed stop without copying response text into journals', async () => {
  const source = fs.readFileSync(new URL('./native-fixture-worker.cjs', import.meta.url), 'utf8');
  const start = source.indexOf('function rpc(');
  const body = source.slice(start,source.indexOf('module.exports = context',start));
  let text;
  const http = {request:(_url,_options,receive)=>({
    setTimeout(){},on(){},end(){
      receive({statusCode:200,on(event,cb){
        if(event==='data') cb(JSON.stringify({result:{isError:true,content:[{text}]}}));
        if(event==='end') cb();
      }});
    }
  })};
  const rpc = vm.compileFunction(body+'return rpc;', ['http','must'])(http,(ok,code)=>{if(!ok)throw Error(code);});
  text=JSON.stringify({error:'GAME_RUNNING',detail:'not for journals'});
  await assert.rejects(rpc('','health'),{message:'GAME_RUNNING'});
  assert.deepEqual(await rpc('','health',{},['GAME_RUNNING']),{refused:'GAME_RUNNING'});
  for(text of ['not json',JSON.stringify({error:'message with private details'})])
    await assert.rejects(rpc('','health'),{message:'FIXTURE_TOOL_ERROR'});
});

function trackedWorker(bindings = {}) {
  const source = fs.readFileSync(new URL('./native-fixture-worker.cjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function scriptsZip('), source.indexOf('function rpc('));
  const scope = {
    Buffer, require: name => { assert.equal(name, 'node:zlib'); return { crc32, deflateRawSync }; },
    must: (ok, code) => { if (!ok) throw Error(code); }, ...bindings,
  };
  const helpers=bindings.input?.trackedBatchProbe || bindings.input?.trackedRemainderProbe || bindings.input?.ownerSwitchProbe || bindings.input?.trackedSwitchProbe
    ? source.slice(source.indexOf('const norm = p =>'),source.indexOf('const wait = async')) : '';
  return vm.compileFunction(helpers+body+'\nreturn {scriptsRar5,trackedArchiveProbe,trackedBatchProbe,ownerSwitchProbe};',
    Object.keys(scope))(...Object.values(scope));
}

function fixtureClientSources() {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function planClientSources('), source.indexOf('async function tool('));
  const scope = {fs,path,here:fileURLToPath(new URL('.',import.meta.url)),
    must:(ok,code)=>{if(!ok)throw Error(code);},sha:bytes=>crypto.createHash('sha256').update(bytes).digest('hex')};
  return vm.compileFunction(body + '\nreturn {prepareBatchClient, planClientSources};',Object.keys(scope))(...Object.values(scope));
}

test('release capture pins the worker source even when the fixture is too small to start it',()=>{
  const {planClientSources}=fixtureClientSources();
  const pins=planClientSources(true,true);
  const name='disk-recheck-worker.mjs';
  const file=fileURLToPath(new URL('./'+name,import.meta.url));
  const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  assert.equal(pins[name]?.sha256,sha(file));
  const source=fs.readFileSync(new URL('./native-fixture-worker.cjs',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('function verifyPlanClientSources('),source.indexOf('function contained('));
  const input={planClientRoot:path.dirname(file),planClientSources:pins,
    wizardProbe:{releaseCaptureProbe:true,privateStage:{reuse:{recoverAfterRefusal:true}}}};
  const scope={input,fs,path,sha,must:(ok,code)=>{if(!ok)throw Error(code);}};
  const verify=vm.compileFunction(body+'\nverifyPlanClientSources();',Object.keys(scope));
  const run=()=>verify(...Object.values(scope));
  run();
  pins[name].sha256='0'.repeat(64);
  assert.throws(run,/FIXTURE_CLIENT_SOURCE_CHANGED/);
  delete pins[name];
  assert.throws(run,/FIXTURE_CLIENT_SOURCE_SCOPE/);
});

async function batchClient(root) {
  const {prepareBatchClient:prepare}=fixtureClientSources();
  const client = prepare(root);
  assert.equal(client.planClientRoot, path.join(root,'batch-client'));
  assert.throws(()=>prepare(root),/EEXIST/);
  for (const name of ['session.mjs','plan-journal.mjs','bridge.mjs','tracked-batch.cjs','receipts.cjs'])
    assert.ok(Object.hasOwn(client.planClientSources,name), name);
  const load = name => import(pathToFileURL(path.join(client.planClientRoot,name)).href);
  return {...client, planClient:await load('session.mjs'), planJournalClient:await load('plan-journal.mjs')};
}

test('isolated batch copies and loads the real session entry first, including its bridge cycle',async t=>{
  const {root}=holdFixture(t);
  const {planClient,planJournalClient}=await batchClient(root);
  assert.equal(typeof planClient.runPlan,'function');
  assert.equal(typeof planJournalClient.createPlanJournal,'function');
  assert.equal(typeof planJournalClient.canonicalPlanId,'function');
});

// Use the real session, journal and worker with a synthetic transport. There
// is no listener, subprocess, installed extension, game or external profile.
async function batchScenario(t,drift,split=false,combined) {
  const {root,parent}=combined??holdFixture(t),G='cyberpunk2077',P='native-agent-fixture',protocol='vortex-agent/1';
  const {planClient,planJournalClient,...pins}=combined??await batchClient(root);
  const worker=fileURLToPath(new URL('./native-fixture-worker.cjs',import.meta.url));
  const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
  const input=combined?.input??{...pins,root,runId:'native_20261201072130156',fixtureWorkerSha256:sha(fs.readFileSync(worker)),
    ...(split?{trackedRemainderProbe:true}:{trackedBatchProbe:true}),
    adapterReceipts:parent,downloads:path.join(root,'downloads'),game:path.join(root,'game'),stage:path.join(root,'staging')};
  if(!combined)for(const dir of [input.downloads,input.game,input.stage,path.join(root,'inbox')])fs.mkdirSync(dir);
  const health={gameId:G,profileId:P,gamePath:input.game,stagingPath:input.stage,downloadPath:input.downloads,
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'},protocol};
  const files=combined?.files??{}, mods=combined?.mods??{[G]:{old:{state:'installed'}}}, profiles=combined?.profiles??{[P]:{modState:{old:{enabled:true}}}};
  const api=combined?.api??{events:new EventEmitter(),getState:()=>({persistent:{mods,profiles,downloads:{files}},settings:{automation:{deploy:false}}}),
    store:{dispatch(){}}};
  const ids=[],calls=[],events={},observations={};
  const native=async(_,name,args)=>{
    assert.equal(name,'import-downloads');
    const [[file]]=args(()=>{});
    const id='download_'+ids.length,localPath=path.basename(file);
    files[id]={localPath,fileMD5:'known',state:'finished'};
    if(drift==='setup')profiles[P].modState.old.enabled=false;
    fs.copyFileSync(file,path.join(input.downloads,localPath));
    ids.push(id);
    return [id];
  };
  const generation=id=>{
    const stat=fs.lstatSync(path.join(input.downloads,files[id].localPath),{bigint:true});
    return sha([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'));
  };
  const rpc=async(token,tool,args,_errors,structured)=>{
    assert.equal(token,'synthetic');
    calls.push(tool);
    if(tool==='health')return health;
    if(tool==='read_deployment_automation')return {idle:true,pendingDeployment:false};
    if(tool==='read_tracked_nexus_batch_plan')return {
      version:2,context:args.context,initialStateSHA256:'a'.repeat(64),deploy:null,
      steps:args.sources.map((row,i)=>({...row,modId:files[row.downloadId].localPath.slice(0,-4),
        sourceSHA256:(i?'b':'c').repeat(64),archiveGenerationSHA256:generation(row.downloadId)}))};
    if(tool==='read_tracked_nexus_rar5_plan') {
      assert.equal(split,true);
      const {plan}=events['tracked-remainder-intent'];
      const {operation,requestId,modId,sourceSHA256,archiveGenerationSHA256,...pins}=plan.steps[1];
      assert.equal(operation,'install_tracked_nexus_rar5');
      assert.equal(archiveGenerationSHA256,generation(pins.downloadId));
      assert.deepEqual(args,{...plan.context,...pins});
      assert.equal(observations[requestId],undefined);
      const stateSHA256=observations[plan.steps[0].requestId].completion.stateSHA256;
      return {modId,downloadId:pins.downloadId,nexusModId:pins.nexusModId,nexusFileId:pins.nexusFileId,
        sourceSHA256:drift==='source'?'f'.repeat(64):sourceSHA256,archiveGenerationSHA256:generation(pins.downloadId),
        stateSHA256,reviewSHA256:'7'.repeat(64),archiveFiles:35,payloadFilesVerified:34,documentFiles:1,
        archiveSha256Verified:true,archiveCRCVerified:true,unclaimedAcrossGames:true,archiveOnlyDocuments:true,
        conflictsChecked:true,nativeEffects:false};
    }
    if(tool==='reconcile_operation')return {protocol,receiptIssues:[],incompleteCompletionObserved:false,
      adapterTerminalReceiptObserved:false,terminalOperationVerified:false,attempt:null,completion:null,
      failure:null,interlock:null,...observations[args.requestId]};
    assert.equal(structured,true);
    const {downloadId,requestId,modId,nexusModId,nexusFileId,reviewSHA256}=args;
    const rar5=tool==='install_tracked_nexus_rar5';
    assert.equal(tool,rar5?'install_tracked_nexus_rar5':'install_tracked_nexus_zip');
    if(split && rar5) {
      const {review}=events['tracked-remainder-reviewed'];
      const marker=path.join(root,'batch-journals','remaining-'+review.planId+'.json');
      assert.equal(JSON.parse(fs.readFileSync(marker)).planId,review.remainingPlanId);
    }
    api.events.emit('will-install-mod',G,downloadId,modId);
    const attributes={source:'nexus',modId:nexusModId,fileId:nexusFileId,downloadGame:G};
    if(combined && drift==='game' && rar5)delete attributes.downloadGame;
    mods[G][modId]={archiveId:downloadId,installationPath:modId,state:'installed',attributes};
    files[downloadId].installed={modId,gameId:G};
    const folder=path.join(input.stage,modId,rar5?'r6/tweaks/McpBatch':'r6/scripts/McpFixture');
    fs.mkdirSync(folder,{recursive:true});
    for(let i=0;i<34;i++)fs.writeFileSync(path.join(folder,'file'+i+(rar5?'.yaml':'.reds')),
      (rar5?'# synthetic batch member ':'// synthetic fixture member ')+i+'\n');
    if(combined)mods[G][modId].paths=fs.readdirSync(folder).map(f=>
      path.relative(input.stage,path.join(folder,f)).slice(modId.length+1).replaceAll('\\','/'));
    const archiveGenerationSHA256=generation(downloadId);
    const ack={protocol,operation:tool,requestId,modId,downloadId,nexusModId,nexusFileId,reviewSHA256,
      verificationRequired:receipts.VERIFICATION,operationCompleted:true,diskDeploymentVerified:false,installedRecordVerified:true,
      enabled:false,archiveSha256Verified:true,payloadFilesVerified:34,documentFiles:1,archiveGenerationSHA256,stateSHA256:combined
        ? sha(JSON.stringify({mods,profiles,files,automation:{deploy:false}})):(rar5?'d':'e').repeat(64)};
    const internal={gameId:G,profileId:P,at:new Date().toISOString(),receiptVersion:receipts.VERSION};
    const attempt={protocol,operation:tool,requestId,parameters:args,...internal},completion={...ack,...internal};
    for(const [suffix,record] of Object.entries({attempt,completion}))
      fs.writeFileSync(path.join(parent,requestId+'.'+suffix+'.json'),JSON.stringify(record),{flag:'wx'});
    for (const prior of Object.values(observations)) prior.trackedStateMatchesCompletion=false;
    observations[requestId]={attempt,completion,trackedStateMatchesCompletion:true,adapterTerminalReceiptObserved:true,terminalOperationVerified:true,
      trackedInstall:{generationVerified:true,installed:true,disabled:true,soleOwnerVerified:true,archiveVerified:true,
        stagedBytesVerified:true,replayAllowed:false,payloadFiles:34,documentFiles:1}};
    if(drift==='profile')profiles[P].modState.old.enabled=false;
    if(drift==='deploy')api.events.emit('deploy-mods');
    if(drift==='receipt')observations[requestId].trackedInstall.stagedBytesVerified=false;
    return ack;
  };
  if(combined)return rpc;
  const {trackedBatchProbe}=trackedWorker({input,root,stock212:true,__filename:worker,fs,path,crypto,G,P,
    process:{env:{NEXUS_RUNTIME_WORKSPACE:root,NEXUS_WORKSPACE:root}},isDeepStrictEqual,native,
    wait:check=>assert.ok(check()),actions:{setDownloadModInfo(){}},rpc});
  const run=()=>trackedBatchProbe(api,'synthetic',health,()=>{},(key,row)=>{
    events[key]=structuredClone(row);
    if(key==='tracked-remainder-preflight') {
      const {planId}=events['tracked-remainder-intent'];
      assert.deepEqual(fs.readdirSync(path.join(root,'batch-journals')),[planId]);
    }
    if(key==='tracked-remainder-stopped' && drift==='prior')
      observations[row.result.completed[0].requestId].trackedInstall.stagedBytesVerified=false;
    if(key==='tracked-remainder-reviewed' && drift==='occupied')
      observations[row.review.plan.steps[0].requestId]={failure:{errorCode:'FIXTURE_IN_USE'}};
    if(key==='tracked-remainder-preflight' && drift==='late')
      observations[events['tracked-remainder-stopped'].result.completed[0].requestId].trackedStateMatchesCompletion=false;
  },planClient,planJournalClient);
  const writes=()=>calls.filter(name=>name.startsWith('install_'));
  if(drift==='setup' || drift==='client') {
    if(drift==='client')fs.writeFileSync(path.join(input.planClientRoot,'extra.mjs'),'unexpected');
    await assert.rejects(run(),drift==='client'?/FIXTURE_BATCH_CLIENT_SCOPE/:/FIXTURE_BATCH_SETUP_DRIFT/);
    assert.deepEqual(writes(),[]);
    assert.equal(fs.existsSync(path.join(root,'batch-journals')),false);
  } else if(split && drift) {
    const refusal={receipt:/FIXTURE_REMAINDER_STOP/,source:/FIXTURE_REMAINDER_(PLAN|REVIEW_DRIFT)/,
      prior:/FIXTURE_REMAINDER_PLAN/,occupied:/FIXTURE_REMAINDER_PREFLIGHT/,late:/FIXTURE_BATCH_INCOMPLETE/};
    await assert.rejects(run(),refusal[drift]);
    assert.deepEqual(writes(),['install_tracked_nexus_zip']);
  } else if(drift) {
    await assert.rejects(run(),/FIXTURE_BATCH_INCOMPLETE/);
    assert.deepEqual(writes(),['install_tracked_nexus_zip']);
  } else {
    await run();
    assert.deepEqual(writes(),['install_tracked_nexus_zip','install_tracked_nexus_rar5']);
  }
  assert.deepEqual(api.events.eventNames(),[]);
  return {input,health,events};
}

test('real session and journal chain two modeled archives, refuse replay and expose post-exit drift',
  {skip:process.platform!=='win32'},async t=>{
    const {input,health,events}=await batchScenario(t);
    const intent=events['tracked-batch-intent'],done=events['tracked-batch-disabled'];
    const verify=()=>verifyTrackedBatch(input,health,intent,events['tracked-batch-result'].result,done);
    verify();
    for (const [object,key,value] of [[done,'replayCalls',1],[done,'imports',1],[done,'disabled',1],
      [intent.archives[0],'filesystemId','1:1'],[done.events[1],'stateSHA256','0'.repeat(64)]]) {
      const old=object[key];object[key]=value;
      assert.throws(verify);object[key]=old;
    }
    const item=intent.plan.steps[1],file=path.join(input.adapterReceipts,item.requestId+'.attempt.json');
    const before=fs.readFileSync(file),changed=JSON.parse(before);
    changed.parameters.reviewSHA256='0'.repeat(64);
    fs.writeFileSync(file,JSON.stringify(changed));assert.throws(verify);fs.writeFileSync(file,before);
    fs.writeFileSync(path.join(input.stage,item.modId,'r6/tweaks/McpBatch/file4.yaml'),'changed');
    assert.throws(verify);
  });
for(const drift of ['client','setup','profile','deploy','receipt'])
  test('isolated batch stops before step two on '+drift+' drift',{skip:process.platform!=='win32'},t=>batchScenario(t,drift));

test('real session and both disk journals bind only the untouched RAR5 to the confirmed ZIP',
  {skip:process.platform!=='win32'},async t=>{
    const {input,health,events}=await batchScenario(t,null,true);
    assert.deepEqual(Object.keys(events),['intent','stopped','reviewed','preflight','result','disabled']
      .map(phase=>'tracked-remainder-'+phase));
    const verify=()=>verifyTrackedRemainder(input,health,phase=>events[phase]);
    verify();
    const {plan,planId}=events['tracked-remainder-intent'];
    const stop=events['tracked-remainder-stopped'],done=events['tracked-remainder-disabled'];
    const {review,rarReview}=events['tracked-remainder-reviewed'];
    assert.deepEqual(review.plan.steps,[plan.steps[1]]);
    assert.equal(review.plan.remainingOf.planId,planId);
    assert.equal(review.plan.initialStateSHA256,stop.result.completed[0].stateSHA256);
    assert.equal(done.events[0].args.requestId,plan.steps[1].requestId);
    assert.deepEqual(done.events[0].reviewedCounts,{payloadFilesVerified:34,documentFiles:1});
    const root=path.join(input.root,'batch-journals'),lock=path.join(root,'remaining-'+planId+'.json');
    const link=fs.readFileSync(lock),record=JSON.parse(link);
    assert.deepEqual(record,{schema:'mod-plan-child/1',parentId:planId,planId:review.remainingPlanId,
      rootId:JSON.parse(fs.readFileSync(path.join(root,planId,'plan.json'))).rootId});
    for (const change of [{planId},{parentId:review.remainingPlanId},{rootId:'1:1'},{extra:true}]) {
      fs.writeFileSync(lock,JSON.stringify({...record,...change}));
      assert.throws(verify);
    }
    fs.renameSync(lock,path.join(input.root,'missing-link.json'));
    assert.throws(verify);
    fs.writeFileSync(lock,link,{flag:'wx'});
    verify();
    for(const [object,key,value] of [
      [stop.result,'code','SESSION_CALL_FAILED'],[stop.events[1],'stateSHA256','0'.repeat(64)],
      [review.plan.remainingOf,'evidenceSHA256','0'.repeat(64)],[review,'remainingPlanId',planId],
      [review,'retryAllowed',true],[review,'nativeEffects',true],
      [rarReview,'sourceSHA256','0'.repeat(64)],[review.plan.steps[0],'requestId','unexpected_id'],
      [events['tracked-remainder-preflight'].preflight,'nativeEffects',true],
      [done,'parentDuplicateCode','OTHER'],[done,'replayCalls',1],[done,'deploys',1],
    ]) {
      const old=object[key];object[key]=value;
      assert.throws(verify);object[key]=old;
    }
    // Both records remain individually valid after shifting the first
    // attempt back by 1ms. Only the persisted evidence hash detects this.
    const receipt=suffix=>path.join(input.adapterReceipts,plan.steps[0].requestId+'.'+suffix+'.json');
    const file=receipt('attempt'),original=fs.readFileSync(file),changed=JSON.parse(original);
    changed.at=new Date(Date.parse(changed.at)-1).toISOString();
    assert.ok(receipts.validCompletion(JSON.parse(fs.readFileSync(receipt('completion'))),changed));
    fs.writeFileSync(file,JSON.stringify(changed));
    assert.throws(verify);fs.writeFileSync(file,original);
    verify();
    const journal=path.join(root,review.remainingPlanId,'000001.json');
    const bad=JSON.parse(fs.readFileSync(journal));
    bad.args.requestId=plan.steps[0].requestId;
    fs.writeFileSync(journal,JSON.stringify(bad));
    assert.throws(verify);
  });
for(const drift of ['receipt','source','prior','occupied','late'])
  test('isolated remainder stops before RAR5 on '+drift+' drift',
    {skip:process.platform!=='win32'},t=>batchScenario(t,drift,true));

// The worker and copied client are real. Only synthetic temporary folders,
// transport and archive events model the host. No MCP connection is created.
async function switchScenario(t,drift,combined=false,empty=false) {
  const {root,parent}=holdFixture(t),G='cyberpunk2077',P='native-agent-fixture',protocol='vortex-agent/1';
  const {planClient,planJournalClient,...pins}=await batchClient(root);
  const worker=fileURLToPath(new URL('./native-fixture-worker.cjs',import.meta.url));
  const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
  const input={...pins,root,runId:'native_20261201072130156',...(combined?{trackedSwitchProbe:true}:{ownerSwitchProbe:true}),fixtureWorkerSha256:sha(fs.readFileSync(worker)),
    adapterReceipts:parent,downloads:path.join(root,'sources'),game:path.join(root,'links'),stage:path.join(root,'owners')};
  for(const dir of [input.downloads,input.game,input.stage,path.join(root,'inbox')])fs.mkdirSync(dir);
  const context={gameId:G,profileId:P,gamePath:input.game,stagingPath:input.stage,downloadPath:input.downloads,
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
  const health={...context,protocol},profiles={[P]:{modState:{}}}, owners={}, files={}, events={},observations={},writes=[];
  if(combined)Object.assign(health,{inventoryPageVersion:1,inventoryMaxPageSize:2000});
  const state={persistent:{profiles,mods:{[G]:owners},downloads:{files}},settings:{automation:{deploy:false},gameMode:{discovered:{}}}};
  const api={events:new EventEmitter(),getState:()=>state,store:{dispatch:run=>run()}};
  const actions={setModAttribute:(_,id,key,value)=>()=>{owners[id].attributes[key]=value;},
    setDownloadModInfo:(id,key,value)=>()=>{files[id][key]=value;},setProfile:row=>()=>{profiles[row.id]=row;}};
  const native=async(_,name,args)=>{
    const [arg,options]=args(()=>{});
    if(name==='import-downloads') {
      const file=arg[0],localPath=path.basename(file),id='synthetic'+Object.keys(files).length;
      const bytes=fs.readFileSync(file);
      fs.copyFileSync(file,path.join(input.downloads,localPath));
      files[id]={localPath,size:bytes.length,state:'finished',fileMD5:crypto.createHash('md5').update(bytes).digest('hex')};
      return [id];
    }
    assert.equal(name,'start-install-download');
    assert.deepEqual(options,{allowAutoEnable:false,profileId:P});
    const modId=files[arg].localPath.slice(0,-4), zip=fs.readFileSync(path.join(input.downloads,files[arg].localPath));
    const offset=30+zip.readUInt16LE(26), relative=zip.subarray(30,offset).toString();
    const data=inflateRawSync(zip.subarray(offset,offset+zip.readUInt32LE(18)));
    const mock=path.join(input.stage,modId,relative);
    fs.mkdirSync(path.dirname(mock),{recursive:true});fs.writeFileSync(mock,data,{flag:'wx'});
    owners[modId]={state:'installed',archiveId:arg,installationPath:modId,relative,attributes:{modSize:data.length}};
    profiles[P].modState[modId]={enabled:false};
    return modId;
  };
  const batchCall=combined && await batchScenario(t,drift,false,{root,parent,input,planClient,planJournalClient,
    files,mods:state.persistent.mods,profiles,api});
  const manifest=path.join(input.game,'vortex.deployment.json');
  if(combined) {
    events['independent-rollback-proof']={manifest:{files:[],manifestAbsent:true},emptyManifest:null,at:new Date().toISOString()};
    if(empty) {
      const model={gameId:G,deploymentMethod:'hardlink_activator',targetPath:input.game,stagingPath:input.stage,files:[]};
      const text=JSON.stringify(model);
      fs.writeFileSync(manifest,text,{flag:'wx'});
      const stat=fs.lstatSync(manifest,{bigint:true});
      const pin={path:manifest,size:Number(stat.size),sha256:sha(text),links:1,filesystemId:stat.dev+':'+stat.ino};
      Object.assign(events['independent-rollback-proof'],{manifest:model,emptyManifest:{...pin,text}});
    }
  }
  const current=()=>sha(JSON.stringify(state)), deployed=new Map();
  function deploy() {
    api.events.emit('deploy-mods');
    const rows=[];
    for(const [id,owner] of Object.entries(owners))if(profiles[P].modState[id]?.enabled)
      for(const relPath of owner.paths??[owner.relative])rows.push({source:id,relPath});
    for(const [file,source] of deployed)if(!rows.some(r=>r.relPath===file && r.source===source)){
      fs.unlinkSync(path.join(input.game,file));
      deployed.delete(file);
    }
    for(const {source,relPath} of rows)if(!deployed.has(relPath)){
      const link=path.join(input.game,relPath);
      fs.mkdirSync(path.dirname(link),{recursive:true});
      fs.linkSync(path.join(input.stage,source,relPath),link);
      deployed.set(relPath,source);
    }
    fs.writeFileSync(manifest,JSON.stringify({gameId:G,deploymentMethod:'hardlink_activator',
      targetPath:input.game,stagingPath:input.stage,files:rows}));
  }
  const rollbackReads=[],ownerReads=[];
  const rpc=async(token,tool,args,_errors,structured)=>{
    assert.equal(token,'synthetic');
    if(tool==='health')return health;
    if(tool==='read_mod_lifecycle'){
      assert.equal(args.gameId,G);
      assert.equal(args.expectedStateSHA256,current());
      ownerReads.push(writes.length);
      const mods=args.modIds.map(id=>({id,installationState:owners[id].state,
        activeEnabled:profiles[P].modState[id]?.enabled===true}));
      return {protocol,gameId:G,profileId:P,metadataOnly:true,effectsAllowed:false,mods,stateSHA256:current()};
    }
    if(combined && (tool.includes('tracked_nexus_') || args.requestId?.includes('_batch_')))
      return batchCall(token,tool,args,_errors,structured);
    if(tool==='read_deployment_automation')return {enabled:false,idle:true,pendingDeployment:false};
    if(tool==='reconcile_operation' && /-(restore|recover)$/.test(args.requestId))
      rollbackReads.push([args.requestId,writes.length]);
    if(tool==='reconcile_operation')return {protocol,receiptIssues:[],incompleteCompletionObserved:false,
      adapterTerminalReceiptObserved:false,terminalOperationVerified:false,attempt:null,completion:null,
      failure:null,interlock:null,...observations[args.requestId]};
    if(tool==='read_installed_switch_plan') {
      const {pairs,requestPrefix}=args;
      const switchGuard={pairs,requestPrefix,stateSHA256:current(),lifecycleSHA256:sha('fixture life'),
        manifestSHA256:sha(fs.readFileSync(manifest)),filesSHA256:sha('fixture files')};
      const steps=[false,true].map(enabled=>({operation:'set_mods_enabled',enabled,switchGuard,
        requestId:requestPrefix+(enabled?'-enable':'-disable'),modIds:pairs.map(pair=>enabled?pair.nextId:pair.priorId)}));
      const plan={version:1,context:args.context,steps,deploy:drift==='plan'?{requestId:'unexpected-deploy'}:null};
      return {plan,nativeEffects:false,status:'review_required',stateSHA256:switchGuard.stateSHA256,
        lifecycleSHA256:switchGuard.lifecycleSHA256,deploymentManifestSHA256:switchGuard.manifestSHA256,
        switchFilesSHA256:switchGuard.filesSHA256};
    }
    assert.equal(structured,true);
    const {requestId,modIds,enabled,switchGuard}=args,previousStateSHA256=current();
    writes.push(requestId);
    if(tool==='deploy_mods')deploy();
    else {
      assert.equal(tool,'set_mods_enabled');
      for(const id of modIds)profiles[P].modState[id]={enabled};
    }
    if(combined && requestId.endsWith('_switch_baseline')){
      const row=events['tracked-switch-installed'].owners[1];
      if(drift==='download')files[row.downloadId].renamed=true;
      if(drift==='owner')owners[row.modId].attributes.other='changed';
      if(drift==='unrelated')profiles[P].modState.other={enabled:false};
    }
    if(combined && requestId.endsWith('_switch_setup') && drift==='dev')profiles[P].modState['fixture-preserved-dev'].enabled=false;
    if(switchGuard && drift==='profile')profiles['fixture-switch-inactive'].modState[modIds[0]].enabled=true;
    if(switchGuard && drift==='deploy')api.events.emit('deploy-mods');
    const ack={protocol,operation:tool,requestId,verificationRequired:receipts.VERIFICATION,
      operationCompleted:true,diskDeploymentVerified:false,...(tool==='deploy_mods'?{deploymentPromiseResolved:true}
        :{enabledFlagsVerified:true,modIds,enabled,...(switchGuard?{previousStateSHA256,stateSHA256:current()}:{})})};
    const internal={gameId:G,profileId:P,at:new Date().toISOString(),receiptVersion:receipts.VERSION};
    const attempt={protocol,operation:tool,requestId,parameters:args,...internal},completion={...ack,...internal};
    for(const [suffix,record] of Object.entries({attempt,completion}))
      fs.writeFileSync(path.join(parent,requestId+'.'+suffix+'.json'),JSON.stringify(record),{flag:'wx'});
    observations[requestId]={attempt,completion,adapterTerminalReceiptObserved:true,terminalOperationVerified:true,
      enabledFlags:(modIds??[]).map(modId=>({modId,enabled,installed:true,requested:enabled,requestedFlagObserved:true}))};
    if(switchGuard && drift==='receipt')completion.stateSHA256='0'.repeat(64);
    return ack;
  };
  const {ownerSwitchProbe}=trackedWorker({input,root,stock212:true,__filename:worker,fs,path,crypto,G,P,
    process:{env:{NEXUS_RUNTIME_WORKSPACE:root,NEXUS_WORKSPACE:root}},isDeepStrictEqual,native,
    wait:check=>assert.ok(check()),actions,rpc});
  const client=drift ? planClient : {...planClient,async runPlan(plan,options) {
    if(!plan.steps[0]?.switchGuard)return planClient.runPlan(plan,options);
    const requestId=plan.steps[0].switchGuard.requestPrefix+'-restore';
    const inspect=args=>options.call('reconcile_operation',args);
    const modIds=plan.steps[0].switchGuard.pairs.flatMap(({priorId,nextId})=>[priorId,nextId]);
    const owners=(extra={})=>options.call('read_mod_lifecycle',{gameId:G,modIds,expectedStateSHA256:current(),...extra});
    await assert.rejects(owners(),/FIXTURE_SWITCH_ARGUMENTS/);
    await assert.rejects(inspect({requestId:'another-plan-restore'}),/FIXTURE_SWITCH_ARGUMENTS/);
    await assert.rejects(inspect({requestId,extra:true}),/FIXTURE_SWITCH_ARGUMENTS/);
    const result=await planClient.runPlan(plan,{...options,async call(name,args) {
      const value=await options.call(name,args);
      if(name==='set_mods_enabled' && !args.enabled)
        await assert.rejects(inspect({requestId}),/FIXTURE_SWITCH_ARGUMENTS/);
      if(name==='set_mods_enabled' && args.enabled){
        await assert.rejects(owners({modIds:modIds.slice(1)}),/FIXTURE_SWITCH_UNEXPECTED_CALL/);
        await assert.rejects(owners({expectedStateSHA256:'a'.repeat(64)}),/FIXTURE_SWITCH_UNEXPECTED_CALL/);
      }
      return value;
    }});
    await assert.rejects(inspect({requestId}),/FIXTURE_SWITCH_UNEXPECTED_CALL/);
    await assert.rejects(owners(),/FIXTURE_SWITCH_UNEXPECTED_CALL/);
    return result;
  }};
  const run=()=>ownerSwitchProbe(api,'synthetic',health,()=>{},(key,row={})=>{
    events[key]={at:new Date().toISOString(),...structuredClone(row)};
    if(drift==='joined' && key==='tracked-switch-installed')files[row.owners[1].downloadId].renamed=true;
  },client,planJournalClient);
  const base=input.runId+'_switch_';
  if(combined && drift) {
    const join=['game','joined'].includes(drift);
    await assert.rejects(run(),join?(drift==='game'?/FIXTURE_SWITCH_BATCH_SOURCE/:/FIXTURE_SWITCH_BATCH_STATE/)
      :/FIXTURE_SWITCH_SETUP_DRIFT/);
    assert.deepEqual(writes,join?[]:drift==='dev'?[base+'setup']:[base+'setup',base+'baseline']);
  } else if(drift) {
    await assert.rejects(run(),drift==='plan'?/FIXTURE_SWITCH_PLAN/:/FIXTURE_SWITCH_INCOMPLETE/);
    assert.deepEqual(writes,[base+'setup',base+'baseline',...(drift==='plan'?[]:[base+'forward-disable'])]);
  } else {
    await run();
    assert.deepEqual(writes,['setup','baseline','forward-disable','forward-enable','forward-deploy',
      'forward-undo-disable','forward-undo-enable','forward-undo-deploy'].map(id=>base+id));
    assert.deepEqual(rollbackReads,[[base+'forward-restore',2],[base+'forward-undo-restore',5],[base+'forward-recover',5]]);
    assert.deepEqual(ownerReads,[4,7]);
  }
  assert.deepEqual(api.events.eventNames(),[]);
  return {input,health,events};
}

for(const drift of ['game','joined','download','owner','unrelated','dev'])test('tracked switch stops before activation for batch drift '+drift,
  {skip:process.platform!=='win32'},async t=>switchScenario(t,drift,true));

test('tracked switch retains a present empty initial manifest only with its original byte and file pins',
  {skip:process.platform!=='win32'},async t=>{
    const {input,health,events}=await switchScenario(t,null,true,true);
    const verify=()=>verifyOwnerSwitch(input,health,phase=>events[phase]);
    const timing=verify();
    assert.equal(timing.pairs,2);
    assert.ok(Object.values(timing.phasesMs).every(v=>Number.isSafeInteger(v) && v>=0));
    assert.equal(timing.totalMs,Object.values(timing.phasesMs).reduce((a,b)=>a+b));
    const first=events['independent-rollback-proof'];
    const controls=events['tracked-switch-controls'];
    const copies=[first.emptyManifest,controls.manifest,events['tracked-switch-start'].manifest,
      events['tracked-switch-installed'].manifest];
    const original=first.emptyManifest.filesystemId;
    for(const alias of [controls.owners[1].archive,controls.owners[1].files[1],events['owner-switch-baseline'].rows[0].staged]){
      for(const pin of copies)pin.filesystemId=alias.filesystemId;
      assert.throws(verify);
      for(const pin of copies)pin.filesystemId=original;
    }
    first.emptyManifest.filesystemId='123:900';
    assert.throws(verify);
  });

test('tracked switch joins two modeled installations, both switch journals and both physical trees',
  {skip:process.platform!=='win32'},async t=>{
    const {input,health,events}=await switchScenario(t,null,true);
    const verify=()=>verifyOwnerSwitch(input,health,phase=>events[phase]);
    verify();
    const before=events['tracked-switch-installed'], controls=events['tracked-switch-controls'];
    const forward=events['owner-switch-forward-deployed'], undo=events['owner-switch-reverse-deployed'];
    assert.equal(forward.rows.filter(r=>r.game).length,69);
    assert.equal(undo.rows.filter(r=>r.game).length,3);
    for(const [obj,key,value] of [
      [before.owners[1],'downloadId',before.owners[0].downloadId],
      [controls,'stateSHA256','f'.repeat(64)],
      [forward.rows[50].game,'filesystemId','0:1'],
      [forward,'manifestText',undo.manifestText],
      [forward.inactive[before.owners[0].modId],'enabled',true],
      [undo.rows[0],'modId','substitute'],
    ]) {
      const was=obj[key];obj[key]=value;
      assert.throws(verify);obj[key]=was;
    }
    const manifest=JSON.parse(undo.manifestText), originalText=undo.manifestText;
    const setManifest=text=>{
      fs.writeFileSync(undo.manifest.path,text);
      undo.manifestText=text;
      undo.manifest.sha256=crypto.createHash('sha256').update(text).digest('hex');
      undo.manifest.size=Buffer.byteLength(text);
    };
    manifest.files[0].target='subdir';
    setManifest(JSON.stringify(manifest));
    assert.throws(verify);
    setManifest(originalText);
    const frames=[forward,events['owner-switch-reverse-intent'].start,events['owner-switch-reverse-flags'].flags];
    const originalIdentity=forward.manifest.filesystemId;
    for(const value of [undefined,forward.rows.find(row=>row.game).game.filesystemId,'1:0','unknown']){
      for(const row of frames)row.manifest.filesystemId=value;
      assert.throws(verify);
      for(const row of frames)row.manifest.filesystemId=originalIdentity;
    }
    for(const suffix of ['_batch_copy','_unexpected','_switch_duplicate']){
      const extra=path.join(input.adapterReceipts,input.runId+suffix+'.attempt.json');
      fs.writeFileSync(extra,'{}',{flag:'wx'});
      assert.throws(verify); fs.unlinkSync(extra);
    }
    for(const manifest of [undefined,forward.manifest]){
      before.manifest=controls.manifest=manifest;
      assert.throws(verify);
      before.manifest=controls.manifest=null;
    }
    for(const phase of ['tracked-batch-result','owner-switch-baseline','owner-switch-forward-result','owner-switch-reverse-deployed']) {
      const row=events[phase],was=row.at;
      row.at='2020-01-01T00:00:00.000Z';
      assert.throws(verify);row.at=was;
    }
    const stepFile=path.join(input.adapterReceipts,input.runId+'_switch_setup.attempt.json');
    const original=fs.readFileSync(stepFile);
    fs.writeFileSync(stepFile,JSON.stringify({...JSON.parse(original),at:'2020-01-01T00:00:00.000Z'}));
    assert.throws(verify); fs.writeFileSync(stepFile,original);
    verify();
    const orphan=forward.rows[23].game.path;
    fs.copyFileSync(forward.rows[23].staged.path,orphan,fs.constants.COPYFILE_EXCL);
    assert.throws(verify);
  });

test('two actual client plans and inspections preserve DEV links across modeled forward and reverse deployments',
  {skip:process.platform!=='win32'},async t=>{
    const {input,health,events}=await switchScenario(t);
    const verify=()=>verifyOwnerSwitch(input,health,phase=>events[phase]);
    verify();
    const forward=events['owner-switch-forward-flags'],step=forward.writes[1];
    for(const [object,key,value] of [[forward,'deployEvents',1],[step,'previousStateSHA256','0'.repeat(64)],
      [forward.inspection.steps[0],'state','uncertain'],[forward.flags.rows[2],'enabled',false],
      [events['owner-switch-reverse-deployed'],'protectedSHA256','a'.repeat(64)]]) {
      const old=object[key];object[key]=value;
      assert.throws(verify);object[key]=old;
    }
    const baseline=events['owner-switch-baseline'];
    delete baseline.toolTimestamp;
    assert.throws(verify,assert.AssertionError);
    baseline.toolTimestamp=null;
    const journalFile=path.join(input.root,'switch-journals',events['owner-switch-forward-intent'].planId,'000004.json');
    const original=fs.readFileSync(journalFile);
    const observed=forward.events[3],pin=observed.stateSHA256;
    observed.stateSHA256='e'.repeat(64);
    fs.writeFileSync(journalFile,JSON.stringify(observed));
    assert.throws(verify,assert.AssertionError);
    observed.stateSHA256=pin;
    fs.writeFileSync(journalFile,original);
    verify();
    const row=events['owner-switch-reverse-deployed'].rows[0];
    fs.unlinkSync(row.game.path);
    fs.copyFileSync(row.staged.path,row.game.path);
    assert.throws(verify);
  });
for(const drift of ['plan','profile','deploy','receipt'])
  test('isolated switch refuses '+drift+' drift before enabling the other version',{skip:process.platform!=='win32'},
    t=>switchScenario(t,drift));

test('stored RAR5 fixture proves every member and rejects header, body, tail, duplicate and staged drift', t => {
  const {input, modId, entries, dst} = stagedScripts(t);
  input.trackedRar5Probe = true;
  const {scriptsRar5} = trackedWorker();
  const rar = scriptsRar5(entries);
  const archive = path.join(input.downloads, modId + '.rar');
  const check = bytes => { fs.writeFileSync(archive, bytes); return verifyTrackedFixtureDisk(input); };
  assert.equal(check(rar).sha256, crypto.createHash('sha256').update(rar).digest('hex'));
  for (const [offset, error] of [[0, /signature/], [8, /header CRC/], [rar.length - 9, /member CRC/]]) {
    const changed = Buffer.from(rar); changed[offset] ^= 1;
    assert.throws(() => check(changed), error);
  }
  assert.throws(() => check(rar.subarray(0, -1)));
  assert.throws(() => check(Buffer.concat([rar, Buffer.from([0])])), /trailing bytes/);
  assert.throws(() => check(scriptsRar5([...entries.slice(0, -1), entries[0]])), /duplicate member/);
  assert.throws(() => check(scriptsRar5([...entries.slice(0, -1), ['ReadMe.txt','another document']])));
  fs.writeFileSync(path.join(dst, 'file0.reds'), 'changed');
  assert.throws(() => check(rar));
});

for (const format of ['zip', 'rar5']) test('tracked ' + format + ' probe refuses an acknowledgement for the other format', async () => {
  const root = path.resolve('synthetic'), modId = 'Fixture Scripts-990001-1-0', downloadId = 'synthetic';
  const input = {root, runId:'test', fixtureWorkerSha256:'worker', downloads:'downloads', game:'game', stage:'staging',
    [format === 'zip' ? 'trackedZipProbe' : 'trackedRar5Probe']:true};
  const name = modId + (format === 'zip' ? '.zip' : '.rar');
  const state = {downloads:{files:{[downloadId]:{state:'finished',fileMD5:'known',localPath:name}}}, mods:{game:{}}};
  const api = {events:new EventEmitter(), getState:()=>({persistent:state}), store:{dispatch(){}}};
  const requests = [];
  const plan = {modId, downloadId, reviewSHA256:'a'.repeat(64), archiveFiles:35, payloadFilesVerified:34, documentFiles:1,
    archiveOnlyDocuments:true, archiveCRCVerified:true, conflictsChecked:true, unclaimedAcrossGames:true, nativeEffects:false};
  const rpc = async (_token, tool, args) => {
    requests.push(tool);
    if (tool === 'read_deployment_automation') return {idle:true, pendingDeployment:false};
    if (tool === 'read_tracked_nexus_' + format + '_plan') return args.sha256 === '0'.repeat(64) ? {refused:'PACKAGE_PIN_MISMATCH'} : plan;
    if (tool === 'reconcile_operation') return {failure:{errorCode:'TRACKED_'+format.toUpperCase()+'_REVIEW_CHANGED', effectsMayHaveOccurred:false},
      completion:null, interlock:null, trackedInstall:{archiveVerified:true, installed:false, replayAllowed:false}};
    assert.equal(tool, 'install_tracked_nexus_' + format);
    if (args.reviewSHA256 === '0'.repeat(64)) return {refused:'TRACKED_'+format.toUpperCase()+'_REVIEW_CHANGED'};
    return {...plan, requestId:args.requestId, operationCompleted:true, enabled:false,
      operation:format === 'zip' ? 'install_tracked_nexus_rar5' : 'install_tracked_nexus_zip'};
  };
  const {trackedArchiveProbe} = trackedWorker({
    root, input, stock212:true, __filename:'worker', sha:file=>file==='worker'?'worker':'archive',
    process:{env:{NEXUS_RUNTIME_WORKSPACE:root,NEXUS_WORKSPACE:root}}, G:'game', P:'profile', path,
    fs:{writeFileSync(file) {assert.equal(path.basename(file),name);},existsSync:()=>false},
    diskProof:()=>({sha256:'archive'}), contained:file=>file, native:async()=>[downloadId], wait:check=>assert.ok(check()),
    actions:{setDownloadModInfo(){}}, rpc, isDeepStrictEqual,
  });
  await assert.rejects(trackedArchiveProbe(api,'test',{},()=>{},()=>{}), /FIXTURE_TRACKED_INSTALL/);
  assert.equal(requests.filter(tool=>tool.startsWith('install_')).length, 2);
  assert.ok(!requests.includes('set_mods_enabled'));
  assert.deepEqual(api.events.eventNames(), []);
});

test('tracked fixture post-exit proof rejects FAT metadata drift, a deployed document and a changed staged script', t => {
  const {input, modId, entries, dst} = stagedScripts(t);
  const zip = storedZip(entries.map(([name, data]) => [name, deflateRawSync(data)]));
  let cursor = zip.readUInt32LE(zip.length - 6), last;
  for (const [, data] of entries) {
    const local = zip.readUInt32LE(cursor + 42);
    zip.writeUInt16LE(8, local + 8); zip.writeUInt16LE(8, cursor + 10);
    zip.writeUInt32LE(crc32(data), local + 14); zip.writeUInt32LE(crc32(data), cursor + 16);
    zip.writeUInt32LE(data.length, local + 22); zip.writeUInt32LE(data.length, cursor + 24);
    zip.writeUInt32LE(0x01a40000, cursor + 38);
    last = cursor; cursor += 46 + zip.readUInt16LE(cursor + 28);
  }
  const archive = path.join(input.downloads, modId + '.zip');
  fs.writeFileSync(archive, zip);
  assert.equal(verifyTrackedFixtureDisk(input).bytes, zip.length);
  for (const [offset, error] of [[5, /FAT host/], [38, /0644 attributes/]]) {
    const changed = Buffer.from(zip); changed[last + offset] = 1;
    fs.writeFileSync(archive, changed);
    assert.throws(() => verifyTrackedFixtureDisk(input), error);
  }
  fs.writeFileSync(archive, zip);
  const manifest = path.join(input.game, 'vortex.deployment.json');
  fs.writeFileSync(manifest, '{"files":[{"source":"unexpected"}]}');
  assert.throws(() => verifyTrackedFixtureDisk(input));
  fs.unlinkSync(manifest);
  assert.equal(verifyTrackedFixtureDisk(input).bytes, zip.length);
  const leaked = path.join(input.game, 'ReadMe.txt');
  fs.writeFileSync(leaked, 'unexpected');
  assert.throws(() => verifyTrackedFixtureDisk(input));
  fs.unlinkSync(leaked);
  fs.appendFileSync(path.join(dst, 'file33.reds'), 'changed');
  assert.throws(() => verifyTrackedFixtureDisk(input));
});

test('2.12 deferred pause requires one exact dependency round, no deployment and unchanged disk proofs', () => {
  const round = { game: 'cyberpunk2077', mod: 'root', recommendations: false };
  const paused = { dependencyRounds: [round], postprocessCompleted: false, deploymentRequests: 0,
    pendingPayloadDeployed: false, manifestBefore: null, manifestAfter: null,
    targetBefore: { filesystemId: 'original' }, targetAfter: { filesystemId: 'original' } };
  assertPauseRound('2.12.0', 'root', paused);
  for (const drift of [
    { dependencyRounds: [] }, { dependencyRounds: [round, round] },
    { dependencyRounds: [{ ...round, recommendations: true }] },
    { dependencyRounds: [{ ...round, mod: 'other' }] },
    { deploymentRequests: 1 }, { postprocessCompleted: true }, { manifestAfter: {} },
    { targetAfter: { filesystemId: 'changed' } }, { pendingPayloadDeployed: true },
  ]) assert.throws(() => assertPauseRound('2.12.0', 'root', { ...paused, ...drift }));
  assert.throws(() => assertPauseRound('2.11.0', 'root', paused));
  assertPauseRound('2.11.0', 'root', { postprocessCompleted: true, deploymentRequests: 1 });
  assert.throws(() => assertPauseRound('2.12.1', 'root', paused));
});

function holdFixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'vortex-fixture-hold-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parent = path.join(root, 'receipts');
  fs.mkdirSync(parent);
  return { root, parent, file: path.join(parent, 'unresolved.json') };
}

test('absent ordinary operation marker is pinned, and appearance is visible', t => {
  const { file } = holdFixture(t);
  const absent = observeOrdinaryHold(file);
  assert.equal(absent.present, false);
  assert.deepEqual(observeOrdinaryHold(file), absent);
  fs.writeFileSync(file, '{"pending":true}');
  const present = observeOrdinaryHold(file);
  assert.deepEqual(Object.keys(present), ['file', 'generation', 'sha256']);
  assert.match(present.sha256, /^[0-9a-f]{64}$/);
  fs.writeFileSync(file, '{"pending":false}');
  assert.notDeepEqual(observeOrdinaryHold(file), present);
});

test('absence requires the same ordinary parent, and rejects missing or aliased parents', t => {
  const { root, parent, file } = holdFixture(t);
  const absent = observeOrdinaryHold(file);
  const moved = path.join(root, 'retired');
  fs.renameSync(parent, moved);
  assert.throws(() => observeOrdinaryHold(file), { code: 'ENOENT' });
  fs.symlinkSync(moved, parent, 'junction');
  assert.throws(() => observeOrdinaryHold(file), /STOPPED_ORDINARY_FILE_ALIAS/);
  if (process.platform === 'win32') fs.rmdirSync(parent);
  else fs.unlinkSync(parent);
  fs.mkdirSync(parent);
  assert.notDeepEqual(observeOrdinaryHold(file), absent);
});

test('an existing nonordinary marker does not count as absent', t => {
  const { file } = holdFixture(t);
  fs.mkdirSync(file);
  assert.throws(() => observeOrdinaryHold(file), /STOPPED_ORDINARY_FILE_REFUSED/);
});

test('ordinary process preservation rejects PID reuse, missing generations and changed identities', () => {
  const row = {pid:123,parent:1,exe:'C:/Vortex.exe',type:'',generation:'639000000000000000'};
  assert.equal(ordinaryProcessesPreserved([row],[{...row}]),true);
  for (const changed of [{generation:'639000000000000001'},{generation:undefined},{exe:'foreign'},
    {parent:2},{type:'helper'},{pid:124}]) assert.equal(ordinaryProcessesPreserved([row],[{...row,...changed}]),false);
  assert.equal(ordinaryProcessesPreserved([row],[row,row]),false);
  assert.equal(ordinaryProcessesPreserved([],[]),false);
});

function runnerSnapshot(count, paged=false) {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function snapshot()'), source.indexOf('async function main()'));
  const mods = Array.from({ length: count }, (_, index) => ({ id: 'mod_' + index }));
  const context = {
    tool: async (name,args) => {
      if(name==='health')return {gamePath:'C:/synthetic-game',...(paged?{
        gameId:'cyberpunk2077',profileId:'fixture',inventoryPageVersion:1,inventoryMaxPageSize:500}: {})};
      if(name==='list_mods')return mods;
      if(name!=='read_inventory_page')return [];
      const {kind,gameId,offset}=args;
      const rows=mods.map(mod=>({...mod,enabled:false,installed:true}));
      const generationSHA256=crypto.createHash('sha256').update(JSON.stringify([kind,gameId,'fixture',rows])).digest('hex');
      if(offset)assert.equal(args.generationSHA256,generationSHA256);
      // The generation includes private names that the response can redact.
      if(rows.length)rows[0].name='[redacted] DLC';
      return {kind,gameId,offset,total:count,generationSHA256,rows:rows.slice(offset,offset+500)};
    },
    fs: { readFileSync: () => Buffer.from('synthetic manifest') }, path,
    sha: () => 'synthetic hash', processes: () => [],
    ORDINARY_MOD_LIMIT, ordinaryModProof, assertOrdinaryModSnapshot, readInventorySnapshot,
  };
  return vm.runInNewContext(body + '; snapshot()', context);
}

test('paired fixture verifies the full mod inventory and rejects a different profile or truncated record', async () => {
  for(const count of [500,503,2001]){
    const {mods,health,modGeneration}=await runnerSnapshot(count,true);
    assert.equal(mods.length,count);
    assert.throws(()=>assertOrdinaryModSnapshot(mods.slice(0,1),{...health,inventoryPageVersion:2}),/CAPABILITIES_INVALID/);
    assert.throws(()=>assertOrdinaryModSnapshot(mods.slice(0,1),health),/GENERATION_CHANGED/);
    assert.throws(()=>assertOrdinaryModSnapshot(mods,health,{...modGeneration,generationSHA256:'b'.repeat(64)}));
    assert.throws(()=>assertOrdinaryModSnapshot(mods.toReversed(),health,modGeneration));
    assertOrdinaryModSnapshot(mods,health,modGeneration);
    assert.throws(()=>assertOrdinaryModSnapshot(mods,{...health,profileId:'other'},modGeneration));
    assert.throws(()=>assertOrdinaryModSnapshot(mods.slice(1),health,modGeneration));
  }
});

test('native fixture refuses capped ordinary inventories before claiming preservation', async () => {
  for (const count of [500, 501]) {
    await assert.rejects(runnerSnapshot(count), /ORDINARY_MOD_INVENTORY_INCOMPLETE/);
  }
});

test('empty and under-limit inventories remain usable for modeled preservation checks', async () => {
  for (const count of [0, 1, 499]) {
    const snapshot = await runnerSnapshot(count);
    assert.equal(snapshot.mods.length, count);
  }
});

test('malformed and duplicate identities cannot masquerade as a complete snapshot', () => {
  for (const mods of [undefined, null, {}, [null], [[]], [{}], [{ id: '' }],
    [{ id: 1 }], [{ id: 'same' }, { id: 'same' }]]) {
    assert.throws(() => assertOrdinaryModSnapshot(mods), /ORDINARY_MOD_INVENTORY_INVALID/);
  }
});

test('a capped legacy receipt is also refused by the independent verifier', () => {
  const source = fs.readFileSync(new URL('./native-fixture-verify.mjs', import.meta.url), 'utf8');
  const start = source.indexOf("const before = read('ordinary-before.json')");
  const end = source.indexOf('if (input.hostVersion) {', start);
  assert.ok(start >= 0 && end > start);
  const code = source.slice(start, end);
  const complete = { mods: [{ id: 'own' }], health: {}, profiles: [], manifestSha256: 'same' };
  for (const cappedSide of ['ordinary-before.json', 'ordinary-after.json']) {
    const context = { assert, assertOrdinaryModSnapshot, ordinaryProcessesPreserved,
      read: name => name === cappedSide ? { ...complete,
        mods: Array.from({ length: ORDINARY_MOD_LIMIT }, (_, index) => ({ id: 'mod_' + index })) } : complete };
    assert.throws(() => vm.runInNewContext(code, context), /ORDINARY_MOD_INVENTORY_INCOMPLETE/);
  }
});

test('independent verifier requires zero exit and the matching graceful close request', () => {
  const source = fs.readFileSync(new URL('./native-fixture-verify.mjs', import.meta.url), 'utf8');
  const start = source.indexOf("assert.equal(receipt.status, 'passed')");
  const end = source.indexOf('const event = phase', start);
  assert.ok(start >= 0 && end > start);
  const gate = vm.compileFunction(source.slice(start, end), ['assert', 'receipt', 'result', 'hasGracefulFixtureClose']);
  const check = (receipt, result) => gate(assert, receipt, result, hasGracefulFixtureClose);
  const close = { phase: 'graceful-fixture-window-close-request', windowId: 1 };
  const passed = { status: 'passed', events: [close] };
  const valid = { fixtureExited: true, ordinaryUnchanged: true, remainingFixturePids: [],
    fixtureTerminal: { event: 'exit', code: 0, signal: null } };
  assert.doesNotThrow(() => check(passed, valid));
  assert.throws(() => check(passed, {...valid, fixtureProcessRecordError: 'FIXTURE_PROCESS_RECORD_UNAVAILABLE'}), /recorded fixture process/);
  for (const terminal of [undefined, null, { event: 'exit', code: 3, signal: null },
    { event: 'exit', code: null, signal: 'SIGTERM' }, { event: 'error', code: 'ENOENT' }]) {
    assert.throws(() => check(passed, { ...valid, fixtureTerminal: terminal }), /clean fixture exit/);
  }
  for (const events of [[], [{...close, windowId: 0}], [close, close],
    [close, { phase: 'graceful-close-unavailable' }]]) {
    assert.throws(() => check({...passed, events}, valid), /graceful fixture close/);
  }
});

test('independent verifier reads and joins the launch record to the owned fixture and ordinary cohort', () => {
  const source = fs.readFileSync(new URL('./native-fixture-verify.mjs', import.meta.url), 'utf8');
  const start = source.indexOf("const fixtureProcess = read('process.json');");
  const end = source.indexOf('if (input.hostVersion)', start);
  assert.ok(start >= 0 && end > start);
  const root = path.resolve('synthetic-fixture'), input = {userData: path.join(root, 'userdata')};
  const before = {processes: [{pid: 64, exe: 'fixture.exe', type: ''}]}, after = structuredClone(before);
  const record = {pid: 128, executable: 'fixture.exe', args: ['--user-data', input.userData, '--start-minimized'], ordinaryPids: [64]};
  const verify = vm.compileFunction(source.slice(start, end), ['assert', 'read', 'result', 'path', 'root', 'input', 'before', 'after','hash']);
  const check = (launch = record, result = {fixturePid: 128}) => verify(assert, () => launch, result, path, root, input, before, after);
  assert.doesNotThrow(() => check());
  assert.throws(() => verify(assert, () => {throw Error('missing launch');}, {}, path, root, input, before, after), /missing launch/);
  assert.throws(() => check({...record, pid: 129}), /Fixture PID evidence changed/);
  assert.throws(() => check({...record, pid: 64}, {}), /Fixture PID aliases an ordinary process/);
  assert.throws(() => check({...record, args: ['--user-data', 'another-profile', '--start-minimized']}), /Expected values to be strictly deep-equal/);
  assert.throws(() => check({...record, executable: 'another.exe'}), /Fixture executable differs from the admitted host/);
  input.wizardProbe={privateStage:{restart:true}};
  const restarted=pid=>check(record,{fixturePid:128,restartResult:{pid}});
  assert.doesNotThrow(()=>restarted(129));
  for (const pid of [undefined,0,-1,'129',1.5,2**32,64,128])
    assert.throws(()=>restarted(pid),/fixture PID|Fixture PID/);
  input.wizardProbe.privateStage.restartLaunchRequired=true;
  const launchSHA256='b'.repeat(64), planSHA256='c'.repeat(64);
  const second={...record,pid:129,planSHA256};
  const current=(row=second, changed={})=>verify(assert, name=>{
    if(name==='process.json')return record;
    assert.equal(name,'restart-process.json');
    if(!row)throw Error('missing restart launch');
    return row;
  },{fixturePid:128,restartResult:{pid:129,launchSHA256,...changed}},path,root,input,before,after,
  file=>path.basename(file)==='restart-process.json'?launchSHA256:planSHA256);
  assert.doesNotThrow(()=>current());
  assert.throws(()=>current(second,{pid:130}),/Restart PID evidence changed/);
  assert.throws(()=>current(null),/missing restart launch/);
  for(const field of [{pid:130},{ordinaryPids:[]},{executable:'other.exe'},{args:[]},{planSHA256:'e'.repeat(64)}])
    assert.throws(()=>current({...second,...field}));
  for(const value of [undefined,'f'.repeat(64)])assert.throws(()=>current(second,{launchSHA256:value}));
});

test('fixture runner records the process exit or error without treating a signal as a clean exit', () => {
  for (const [event, args, expected] of [
    ['exit', [0, null], { event: 'exit', code: 0, signal: null }],
    ['exit', [3, null], { event: 'exit', code: 3, signal: null }],
    ['exit', [null, 'SIGTERM'], { event: 'exit', code: null, signal: 'SIGTERM' }],
    ['error', [{ code: 'ENOENT', message: 'Untrusted diagnostic' }], { event: 'error', code: 'ENOENT' }],
  ]) {
    const child = new EventEmitter();
    const read = observeFixtureTerminal(child);
    assert.equal(read(), null);
    child.emit(event, ...args);
    assert.deepEqual(read(), expected);
  }
});

test('fixture runner exposes owned PID and keeps observing after process record publication fails', () => {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('  const launchFixture = ');
  const end = source.indexOf('  const deadline = ', start);
  assert.ok(start >= 0 && end > start);
  const infos = [];
  const child = Object.assign(new EventEmitter(), {pid: 257});
  const fixture = {observeFixtureTerminal, spawn:()=>child, path, root: 'fixture', env:{}, vortexExe: 'fixture.exe', args: [],
    before: {processes: [{pid: 5, type: ''}, {pid: 6, type: 'renderer'}]},mains:[{pid:5}],
    fs: {openSync:()=>2,closeSync() {}}, console: {log(line) {infos.push(JSON.parse(line));}},
    write() {throw Object.assign(Error('private fixture path'), {code: 'ENOSPC'});},
  };
  const finalize = vm.compileFunction(source.slice(start, end) + '\nreturn {readTerminal, fixtureProcessRecordError};', Object.keys(fixture));
  const result = finalize(...Object.values(fixture));
  assert.deepEqual(infos, [{root: 'fixture', fixturePid: child.pid, ordinaryMainPids: [5]}]);
  assert.equal(result.fixtureProcessRecordError, 'FIXTURE_PROCESS_RECORD_UNAVAILABLE');
  child.emit('exit', 0, null);
  assert.deepEqual(result.readTerminal(), {event: 'exit', code: 0, signal: null});
});

test('a launched restart stays observed if closing its log fails and cannot alias another PID', async()=>{
  const source=fs.readFileSync(new URL('./native-fixture.mjs',import.meta.url),'utf8');
  const start=source.indexOf('  const launchFixture = ');
  const end=source.indexOf('\n}\nmain().catch',start);
  assert.ok(start>=0 && end>start);
  const before={processes:[{pid:8,parent:1,generation:'639000000000000001',type:''}]};
  const receipt={status:'passed',events:[
    {phase:'required-wizard-private-release-status',planSHA256:'a'.repeat(64)},
    {phase:'graceful-fixture-window-close-request',windowId:1}]};
  for(const [pid,closeError,expected,recordError] of [
    [300,true,'PRIVATE_RESTART_LOG_CLOSE_FAILED'],[100,false,'PRIVATE_RESTART_PID_INVALID'],
    [300,false,'PRIVATE_RESTART_PROCESS_RECORD_UNAVAILABLE',true],
    [8,false,'PRIVATE_RESTART_PID_INVALID'],[300,false,undefined],
  ]){
    const records=new Map(),children=[],exits=[];
    const fixture={root:'fixture',path,args:[],vortexExe:'fixture.exe',env:{},before,mains:before.processes,
      stopped:false,stockReview:true,privateRestartProbe:true,console:{log(){}},
      observeFixtureTerminal,hasGracefulFixtureClose,inventoryDiagnostic,remainingFixturePids,ordinaryProcessesPreserved,
      must:(ok,reason)=>{if(!ok)throw Error(reason);},
      fs:{openSync:file=>file,closeSync:file=>{
        if(closeError && file.endsWith('restart-process-output.log'))throw Error('private');
      },readFileSync:()=>JSON.stringify(receipt)},
      write:(file,v)=>{
        if(path.basename(file)==='restart-process.json'){
          assert.deepEqual(exits,[100]);
          if(recordError)throw Error('private');
        }
        records.set(path.basename(file),v);
      },pinOrdinaryFile:()=>({sha256:'a'.repeat(64)}),
      spawn:()=>{const child=Object.assign(new EventEmitter(),{pid:children.length?pid:100}); children.push(child);return child;},
      setTimeout:callback=>{exits.push(children.at(-1).pid);children.at(-1).emit('exit',0,null);callback();},
      readOrdinary:async()=>{assert.equal(exits.length,children.length);return before;},
    };
    const simulate=vm.compileFunction('return (async()=>{\n'+source.slice(start,end)+'\n})();',Object.keys(fixture));
    const result=simulate(...Object.values(fixture));
    if(expected)await assert.rejects(result,/NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS/);
    else await result;
    assert.deepEqual(exits,[100,pid]);
    const status=records.get('runner-result.json').restartResult;
    assert.equal(status.pid,pid);
    assert.deepEqual(status.terminal,{event:'exit',code:0,signal:null});
    assert.equal(status.error,expected);
    assert.equal(status.status,expected?'failed':'passed');
    if(!expected){
      assert.equal(status.launchSHA256,'a'.repeat(64));
      const {started,...second}=records.get('restart-process.json');
      assert.ok(Number.isFinite(Date.parse(started)));
      assert.deepEqual(second,{pid,executable:'fixture.exe',args:[],ordinaryPids:[8],planSHA256:'a'.repeat(64)});
    }
  }
});

test('fixture PID reporting follows both trees across restarts without assuming a complete read', () => {
  const rows = [[301,300],[103,102],[300,8],[3010,301],[30,1],[31,30],[102,101],[101,100]]
    .map(([pid,parent])=>({pid,parent}));
  assert.equal(remainingFixturePids([],null,100,300),null);
  assert.deepEqual(remainingFixturePids([],[],100,300),[]);
  assert.deepEqual(remainingFixturePids([],rows,100,undefined),[103,102,101]);
  assert.deepEqual(remainingFixturePids([],rows,100,300),[301,103,300,3010,102,101]);
});

test('a previous external parent PID reused for a fixture does not make the original Vortex a descendant',()=>{
  const ordinary=[{pid:8,parent:300,exe:'host',type:'',generation:'639000000000000001'},
    {pid:9,parent:8,exe:'host',type:'helper',generation:'639000000000000002'}];
  assert.deepEqual(remainingFixturePids(ordinary,structuredClone(ordinary),100,300),[]);
  const changed=structuredClone(ordinary);
  changed[0].generation='639000000000000003';
  assert.deepEqual(remainingFixturePids(ordinary,changed,100,300),[8]);
  assert.equal(ordinaryProcessesPreserved(ordinary,changed),false);
  assert.deepEqual(remainingFixturePids(ordinary,ordinary,100,8),[8]);
});

test('the paired runner drains only after a successful exit and does not retry the census', async () => {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const fragment = source.slice(source.indexOf('async function pairedSnapshot('),source.indexOf('async function snapshot('));
  const calls = [];
  const paired = vm.runInNewContext(fragment + ';pairedSnapshot', {
    setTimeout: (callback,ms)=>{ calls.push(ms);callback(); },
    snapshot: async()=>{calls.push('read');throw Error('FIXTURE_PROCESS_LIST_UNVERIFIABLE');},
  });
  for (const complete of [false,true]) await assert.rejects(paired({},complete),/FIXTURE_PROCESS_LIST_UNVERIFIABLE/);
  assert.deepEqual(calls,['read',300,'read']);
});

test('fixture runner retains terminal evidence when the ordinary after snapshot fails', async () => {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('  const cleanExit = ');
  const end = source.indexOf('\n}\nmain().catch', start);
  assert.ok(start >= 0 && end > start);
  const terminal = { event: 'exit', code: 0, signal: null };
  const receipt = { status: 'passed', events: [{ phase: 'graceful-fixture-window-close-request', windowId: 1 }] };
  const must = (ok, code) => { if (!ok) throw Error(code); };
  for (const stopped of [false, true]) {
    const records = new Map();
    const fixtures = {fixtureTerminal: terminal, fixtureProcessRecordError: undefined, path, root: 'fixture', stopped, stockReview: true,
      privateRestartProbe: false,
      child: {pid: 100}, fixtureObserved: true, stoppedObservationFailure: undefined,
      hasGracefulFixtureClose, ordinaryProcessesPreserved, inventoryDiagnostic, remainingFixturePids, must, before: {processes: []},
      fs: {existsSync: () => true, readFileSync: () => JSON.stringify(receipt)},
      readOrdinary: async () => { throw Error('ORDINARY_PROBE_UNAVAILABLE'); },
      write: (file, value) => records.set(path.basename(file), value), console: {log() {}},
    };
    const run = vm.compileFunction('return (async () => {\n' + source.slice(start, end) + '\n})();', Object.keys(fixtures));
    await assert.rejects(run(...Object.values(fixtures)), /NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS/);
    assert.deepEqual([...records.keys()], ['runner-result.json']);
    const result = records.get('runner-result.json');
    assert.deepEqual(result.fixtureTerminal, terminal);
    assert.equal(result.fixtureExited, true);
    assert.equal(result.nativeStatus, 'passed');
    assert.equal(result.ordinaryUnchanged, false);
    assert.equal(result.remainingFixturePids, null);
    assert.equal(result.ordinaryAfterSnapshotError, 'ORDINARY_PROBE_UNAVAILABLE');
    let calls = 0;
    for (const stage of ['ENUMERATION','UNREVIEWED','private']) {
      fixtures.readOrdinary = async afterExit=>{
        calls++;
        assert.equal(afterExit,true);
        throw Object.assign(Error('FIXTURE_PROCESS_LIST_UNVERIFIABLE'),{inventoryStage:stage});
      };
      records.clear();
      await assert.rejects(run(...Object.values(fixtures)),/NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS/);
      const held=records.get('runner-result.json');
      assert.equal(held.ordinaryAfterSnapshotError,'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
      assert.equal(held.processInventoryStage,stage==='ENUMERATION' ? stage : undefined);
      assert.equal(held.remainingFixturePids,null);
      assert.equal(held.ordinaryUnchanged,false);
    }
    assert.equal(calls,3);
  }
});

test('fixture runner records ordinary and terminal evidence even if the worker receipt is unreadable', async () => {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('  const cleanExit = ');
  const end = source.indexOf('\n}\nmain().catch', start);
  assert.ok(start >= 0 && end > start);
  const records = new Map(), terminal = {event: 'exit', code: 0, signal: null};
  const before = {manifestSha256: 'fixture', processes: [{pid: 2, generation: '123456789012345'}]};
  const fixtures = {fixtureTerminal: terminal, fixtureProcessRecordError: undefined, path, root: 'fixture', stopped: false, stockReview: true,
    privateRestartProbe: false,
    child: {pid: 100}, hasGracefulFixtureClose, ordinaryProcessesPreserved, inventoryDiagnostic, remainingFixturePids, before,
    must: (ok, code) => { if (!ok) throw Error(code); },
    fs: {existsSync: () => true, readFileSync: () => '{'},
    readOrdinary: async () => before,
    write: (file, value) => records.set(path.basename(file), value), console: {log() {}},
  };
  const run = vm.compileFunction('return (async () => {\n' + source.slice(start, end) + '\n})();', Object.keys(fixtures));
  await assert.rejects(run(...Object.values(fixtures)), /NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS/);
  assert.deepEqual([...records.keys()], ['ordinary-after.json', 'runner-result.json']);
  const result = records.get('runner-result.json');
  assert.deepEqual(result.fixtureTerminal, terminal);
  assert.equal(result.nativeStatus, 'invalid');
  assert.equal(result.nativeReceiptError, 'NATIVE_FIXTURE_WORKER_RECEIPT_UNREADABLE');
  assert.equal(result.ordinaryUnchanged, true);
  assert.equal(result.remainingFixturePids.length, 0);

  // A name can be redacted identically on both sides of a real change.
  before.mods=[{id:'one',name:'[redacted]'}];
  before.modGeneration={generationSHA256:'a'.repeat(64)};
  fixtures.readOrdinary=async()=>({...before,modGeneration:{generationSHA256:'b'.repeat(64)}});
  records.clear();
  await assert.rejects(run(...Object.values(fixtures)), /NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS/);
  assert.equal(records.get('runner-result.json').ordinaryUnchanged,false);

  fixtures.readOrdinary=async()=>({...before,processes:[...before.processes,
    {pid:103,parent:102},{pid:102,parent:101},{pid:101,parent:100}]});
  records.clear();
  await assert.rejects(run(...Object.values(fixtures)), /NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS/);
  assert.deepEqual(Array.from(records.get('runner-result.json').remainingFixturePids),[103,102,101]);
});

test('stopped ordinary admits only no host or the separately spawned fixture cohort', () => {
  const main = { pid: 100, type: '' };
  const helper = { pid: 101, type: 'helper' };
  const unexpected = { pid: 200, type: '' };
  assert.equal(stoppedOrdinaryCohort([]), true);
  assert.equal(stoppedOrdinaryCohort([], 100), false);
  assert.equal(stoppedOrdinaryCohort([main]), false);
  assert.equal(stoppedOrdinaryCohort([main, helper], 100), true);
  assert.equal(stoppedOrdinaryCohort([main, unexpected], 100), false);
  assert.equal(stoppedOrdinaryCohort([unexpected], 100), false);
  assert.equal(stoppedOrdinaryCohort(null), false);
});

test('fixture host admission is chosen from tracked versions and exhausts only the reviewed bundled sources', () => {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const helpers = source.slice(source.indexOf('function loadFixtureAdmission('), source.indexOf('async function stoppedSnapshot('));
  const files = [];
  const support = 'Cyberpunk 2077 Support for Vortex exact';
  const sourceCommit = 'a'.repeat(40), appAsarSha256 = 'b'.repeat(64), indexHash = 'c'.repeat(64);
  const manifest = { schema: 'stock-vortex-source-admission/1', vortexVersion: '2.10.1', appAsarSha256,
    provenance: { vortexSourceCommit: sourceCommit }, extensions: [
      { kind: 'bundled', folder: 'offered-by-stock', files: [{ path: 'index.cjs', sha256: indexHash }] },
      { kind: 'user', folder: support, files: [{ path: 'index.js', sha256: indexHash }] },
      { kind: 'user', folder: 'ordinary-profile-plugin', files: [{ path: 'index.js', sha256: indexHash }] },
    ] };
  const { loadFixtureAdmission, reviewedFixtureExtensions } = vm.runInNewContext(helpers
    + '; ({loadFixtureAdmission, reviewedFixtureExtensions})', {
    fs: { readFileSync: file => { files.push(file); return Buffer.from(JSON.stringify(manifest)); } },
    must: (ok, code) => { if (!ok) throw Error(code); },
    here: 'C:\\review', path: path.win32, sha: () => 'd'.repeat(64),
  });
  assert.throws(() => loadFixtureAdmission('..\\evil'), /FIXTURE_HOST_VERSION_UNREVIEWED/);
  assert.equal(files.length, 0);
  const review = loadFixtureAdmission('2.10.1');
  assert.equal(files[0], 'C:\\review\\stock-vortex-2.10.1-admission.json');
  const resolved = reviewedFixtureExtensions(review, path.win32.join('C:\\support', support), indexHash,
    'C:\\Program Files\\Vortex\\Vortex.exe');
  assert.equal(resolved.hostVersion, '2.10.1');
  assert.equal(resolved.appAsarSha256, appAsarSha256);
  assert.equal(resolved.supportIndexSha256, indexHash);
  assert.equal(resolved.dynamicSources.length, 1);
  assert.equal(resolved.dynamicSources[0].path,
    'C:\\Program Files\\Vortex\\resources\\app.asar.unpacked\\bundledPlugins\\offered-by-stock');
  assert.throws(() => reviewedFixtureExtensions(review, support, appAsarSha256, 'C:/Vortex.exe'),
    /FIXTURE_SUPPORT_NOT_STOCK_REVIEWED/);
  assert.throws(() => reviewedFixtureExtensions(review, 'ordinary-profile-plugin', indexHash, 'C:/Vortex.exe'),
    /FIXTURE_SUPPORT_NOT_STOCK_REVIEWED/);
  for (const version of ['2.11.0', '2.12.0']) {
    manifest.vortexVersion = version;
    manifest.provenance.vortexExeSha256 = 'f'.repeat(64);
    const stock = loadFixtureAdmission(version);
    assert.equal(files.at(-1), 'C:\\review\\stock-vortex-' + version + '-admission.json');
    assert.equal(stock.admission.vortexVersion, version);
    delete manifest.provenance.vortexExeSha256;
    assert.throws(() => loadFixtureAdmission(version), /FIXTURE_HOST_ADMISSION_INVALID/);
  }
  assert.throws(() => loadFixtureAdmission('2.12.1'), /FIXTURE_HOST_VERSION_UNREVIEWED/);
  manifest.vortexVersion = '2.10.1';
  delete manifest.provenance.vortexSourceCommit;
  assert.throws(() => loadFixtureAdmission('2.10.1'), /FIXTURE_HOST_ADMISSION_INVALID/);
});

test('fixture changes only the recognized bootstrap for both emitted local binding names',()=>{
  const build=id=>['module.exports = function('+id+') {','  initializePrivateCollectionActivation('+id+');',
    '  '+id+'.once(() => start('+id+'.api));','  return true;','};','module.exports.start = start;'].join('\n');
  for(const name of ['context','context2']){
    const source=build(name);
    assert.ok(!residentFixtureSource(source).includes('.once('));
    assert.ok(residentFixtureSource(source,true).includes('start('+name+'.api, port, options)'));
    for(const bad of [source+source,source.replace('return true','return false'),source.replace('start('+name,'start(other')])
      assert.throws(()=>residentFixtureSource(bad));
  }
  assert.throws(()=>residentFixtureSource(build('context3')));
});
