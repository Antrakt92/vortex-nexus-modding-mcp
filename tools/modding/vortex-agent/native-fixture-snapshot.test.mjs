import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';
import { storedZip } from './stored-zip-test-fixture.mjs';
import { ORDINARY_MOD_LIMIT, assertOrdinaryModSnapshot, assertPauseRound, hasGracefulFixtureClose, observeFixtureTerminal,
  assertIsolatedSupportCopy, isolatedEnvironment, isolatedFixtureMode, isolatedHostSnapshot, verifyTrackedFixtureDisk,
  observeOrdinaryHold, ordinaryProcessesPreserved, stoppedOrdinaryCohort } from './native-fixture-snapshot.mjs';

const isolatedSupport = 'F:/test/local-state/vortex-agent-native-fixture/native_20261201072130156/userdata/plugins/Cyberpunk 2077 Support for Vortex copy';
const isolatedArgs = ['--run', '--isolated-only', '--tracked-zip-probe', '--mcp-local-archive', '--host-version', '2.12.0',
  '--vortex-exe-sha256', 'a'.repeat(64), '--support-extension', isolatedSupport, '--support-index-sha256', 'b'.repeat(64)];
const rarArgs = isolatedArgs.map(item => item === '--tracked-zip-probe' ? '--tracked-rar5-probe' : item);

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
  scope.process.argv = ['node', 'runner', ...rarArgs];
  calls.length = 0;
  assert.deepEqual((await run()).processes, []);
  assert.deepEqual(calls, [...expected, ...expected, [3702, '127.0.0.1'], exe, path.join(path.dirname(exe), 'resources/app.asar')]);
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
  });
  assert.equal(child.SystemRoot, 'Windows'); assert.equal(child.Path, 'system');
  assert.equal(child.NEXUS_RUNTIME_WORKSPACE, root);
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

function trackedWorker(bindings = {}) {
  const source = fs.readFileSync(new URL('./native-fixture-worker.cjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function scriptsZip('), source.indexOf('function rpc('));
  const scope = {
    Buffer, require: name => { assert.equal(name, 'node:zlib'); return { crc32, deflateRawSync }; },
    must: (ok, code) => { if (!ok) throw Error(code); }, ...bindings,
  };
  return vm.compileFunction(body + '\nreturn {scriptsRar5, trackedArchiveProbe};', Object.keys(scope))(...Object.values(scope));
}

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

function runnerSnapshot(count) {
  const source = fs.readFileSync(new URL('./native-fixture.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function snapshot()'), source.indexOf('async function main()'));
  const mods = Array.from({ length: count }, (_, index) => ({ id: 'mod_' + index }));
  const context = {
    tool: async name => name === 'health' ? { gamePath: 'C:/synthetic-game' }
      : name === 'list_mods' ? mods : [],
    fs: { readFileSync: () => Buffer.from('synthetic manifest') }, path,
    sha: () => 'synthetic hash', processes: () => [],
    ORDINARY_MOD_LIMIT, assertOrdinaryModSnapshot,
  };
  return vm.runInNewContext(body + '; snapshot()', context);
}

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
  const verify = vm.compileFunction(source.slice(start, end), ['assert', 'read', 'result', 'path', 'root', 'input', 'before', 'after']);
  const check = (launch = record, result = {fixturePid: 128}) => verify(assert, () => launch, result, path, root, input, before, after);
  assert.doesNotThrow(() => check());
  assert.throws(() => verify(assert, () => {throw Error('missing launch');}, {}, path, root, input, before, after), /missing launch/);
  assert.throws(() => check({...record, pid: 129}), /Fixture PID evidence changed/);
  assert.throws(() => check({...record, pid: 64}, {}), /Fixture PID aliases an ordinary process/);
  assert.throws(() => check({...record, args: ['--user-data', 'another-profile', '--start-minimized']}), /Expected values to be strictly deep-equal/);
  assert.throws(() => check({...record, executable: 'another.exe'}), /Fixture executable differs from the admitted host/);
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
  const start = source.indexOf('  const readTerminal = observeFixtureTerminal(child);');
  const end = source.indexOf('  const deadline = ', start);
  assert.ok(start >= 0 && end > start);
  const infos = [];
  const child = Object.assign(new EventEmitter(), {pid: 257});
  const fixture = {observeFixtureTerminal, child, path, root: 'fixture', log: 2, vortexExe: 'fixture.exe', args: [],
    before: {processes: [{pid: 5, type: ''}, {pid: 6, type: 'renderer'}]},
    fs: {closeSync() {}}, console: {log(line) {infos.push(JSON.parse(line));}},
    write() {throw Object.assign(Error('private fixture path'), {code: 'ENOSPC'});},
  };
  const finalize = vm.compileFunction(source.slice(start, end) + '\nreturn {readTerminal, fixtureProcessRecordError};', Object.keys(fixture));
  const result = finalize(...Object.values(fixture));
  assert.deepEqual(infos, [{root: 'fixture', fixturePid: child.pid, ordinaryMainPids: [5]}]);
  assert.equal(result.fixtureProcessRecordError, 'FIXTURE_PROCESS_RECORD_UNAVAILABLE');
  child.emit('exit', 0, null);
  assert.deepEqual(result.readTerminal(), {event: 'exit', code: 0, signal: null});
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
      hasGracefulFixtureClose, ordinaryProcessesPreserved, must, before: {processes: []},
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
    child: {pid: 100}, hasGracefulFixtureClose, ordinaryProcessesPreserved, before,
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
