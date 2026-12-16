// Explicit opt-in real extension/own-LevelDB fixture. Never INSTALL or download.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const inputs = JSON.parse(fs.readFileSync(path.join(directory, 'native-level-pivot-inputs.json'), 'utf8'));
const apiInput = process.env.VORTEX_NATIVE_DUCKDB_NODE_API;
const extensionInput = process.env.VORTEX_NATIVE_LEVEL_PIVOT_EXTENSION;
const skip = process.platform !== 'win32' || process.arch !== 'x64'
  ? 'Requires Windows AMD64' : !apiInput || !extensionInput
    ? 'Set VORTEX_NATIVE_DUCKDB_NODE_API and VORTEX_NATIVE_LEVEL_PIVOT_EXTENSION' : false;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const quote = s => "'" + s.replaceAll("'", "''") + "'";
const keySort = (a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
function extensionFooter(raw) {
  assert(raw.length >= 512);
  // Eight metadata slots precede the final 256-byte signature area.
  return Array.from({ length: 8 }, (_, i) => raw.subarray(raw.length - 512 + i * 32, raw.length - 480 + i * 32)
    .toString('utf8').replace(/\0+$/, ''));
}

test('fixed official level_pivot provenance and qualification limits', () => {
  assert.equal(inputs.schema, 'native-level-pivot-transaction-inputs/1');
  assert.equal(inputs.repository, 'https://github.com/Nexus-Mods/duckdb-level-pivot');
  assert.equal(inputs.sourceCommit, '329121d729dc40d303db304f945ca789754a0d06');
  assert.equal(inputs.pagesCommit, 'e00cbc4fef52e877c843d6186b558bdd0300483e');
  assert.equal(inputs.compressedGitBlob, '6a6fde6e19de2f390e5c985c610ec3a1cef71c54');
  assert.equal(inputs.rawSHA256, '61769a589fb9277fd70816816b6aa580ee4dde6d55f951c2423c14d72ae45fb7');
  assert.equal(inputs.rawBytes, 22611478);
  assert.deepEqual(inputs.footer, ['', '', '', 'CPP', '329121d', 'v1.5.1', 'windows_amd64', '4']);
  const synthetic = Buffer.alloc(512);
  inputs.footer.forEach((value, i) => synthetic.write(value, i * 32, 'ascii'));
  assert.deepEqual(extensionFooter(synthetic), inputs.footer);
  assert.throws(() => extensionFooter(Buffer.alloc(511)));
  assert.equal(inputs.nodeAPIVersion, '1.5.1-r.1');
  assert.equal(inputs.duckdbVersion, 'v1.5.1');
  assert.equal(inputs.license, 'MIT');
  for (const name of ['signatureAuthenticated', 'nativeCommitIOErrorInjected',
    'powerLossPersistenceVerified', 'installationPermit']) assert.equal(inputs[name], false);
});

function ordinary(target, file = false) {
  let cursor = path.resolve(target), leaf = true;
  for (;;) {
    const s = fs.lstatSync(cursor);
    assert(!s.isSymbolicLink());
    assert(leaf && file ? s.isFile() : s.isDirectory());
    const next = path.dirname(cursor);
    if (next === cursor) break;
    cursor = next; leaf = false;
  }
}
function absent(target) {
  try { fs.lstatSync(target); assert.fail('Expected absent own DB child'); }
  catch (e) { if (e?.code !== 'ENOENT') throw e; }
}
function pinnedFile(file) {
  const actual = fs.realpathSync(file);
  ordinary(actual, true);
  const s = fs.statSync(actual);
  runtimeFileSize(s.size);
  return { path: actual, bytes: s.size, sha256: sha(fs.readFileSync(actual)) };
}
function runtimeFileSize(bytes) {
  // Includes the existing 93,381,448-byte Windows Node executable.
  assert(Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= 128 * 1024 * 1024);
}
test('runtime input size guard admits Node.exe and rejects oversized inputs', () => {
  assert.doesNotThrow(() => runtimeFileSize(93381448));
  assert.doesNotThrow(() => runtimeFileSize(128 * 1024 * 1024));
  assert.throws(() => runtimeFileSize(128 * 1024 * 1024 + 1));
  for (const bytes of [-1, NaN, Infinity, 1.5]) assert.throws(() => runtimeFileSize(bytes));
});
function checkPins(rows) {
  for (const row of rows) assert.deepEqual(pinnedFile(row.path), row);
}
function write(file, value) {
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
async function closeResources(instance, c, failed = false, primary) {
  const capture = e => { if (!failed) { failed = true; primary = e; } };
  try { if (c) await c.run('DETACH fixture'); }
  catch (e) { capture(e); }
  finally {
    try { c?.closeSync(); }
    catch (e) { capture(e); }
    finally { try { instance.closeSync(); } catch (e) { capture(e); } }
  }
  if (failed) throw primary;
}
async function using(session, fn) {
  let failed = false, primary, result;
  try { result = await fn(session.c); }
  catch (e) { failed = true; primary = e; }
  finally { await session.close(failed, primary); }
  return result;
}

function prepare(t) {
  const apiRoot = fs.realpathSync(apiInput);
  assert(fs.statSync(apiRoot).isDirectory(), 'API input is a package directory');
  const pkg = JSON.parse(fs.readFileSync(path.join(apiRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@duckdb/node-api'); assert.equal(pkg.version, inputs.nodeAPIVersion);
  const apiEntry = path.join(apiRoot, 'lib', 'index.js');
  const bindingEntry = createRequire(apiEntry).resolve('@duckdb/node-bindings');
  const nativeEntry = createRequire(bindingEntry).resolve('@duckdb/node-bindings-win32-x64/duckdb.node');
  const extension = fs.realpathSync(extensionInput);
  const ext = pinnedFile(extension);
  assert.equal(ext.bytes, inputs.rawBytes); assert.equal(ext.sha256, inputs.rawSHA256);
  assert.deepEqual(extensionFooter(fs.readFileSync(extension)), inputs.footer);
  const pins = [ext, pinnedFile(process.execPath)];
  for (const root of [apiRoot, path.dirname(bindingEntry), path.dirname(nativeEntry)]) {
    const p = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(p.version, inputs.nodeAPIVersion);
    const walk = dir => {
      ordinary(dir);
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        assert(!entry.isSymbolicLink());
        if (entry.isDirectory()) walk(full);
        else if (/\.(?:js|json|node|dll)$/.test(entry.name)) pins.push(pinnedFile(full));
        assert(pins.length < 512);
      }
    };
    walk(root);
  }
  const project = path.resolve(directory, '../../..');
  ordinary(project);
  const base = path.join(project, 'local-state');
  if (!fs.existsSync(base)) fs.mkdirSync(base);
  ordinary(base);
  const run = fs.mkdtempSync(path.join(base, 'native-level-pivot-transaction-'));
  ordinary(run); t.diagnostic(`Retained own fixture: ${run}`);
  const meta = { schema: 'native-level-pivot-transaction-evidence/1', case: t.name,
    sourceCommit: inputs.sourceCommit, extension: ext, pins, node: process.version,
    testSHA256: sha(fs.readFileSync(fileURLToPath(import.meta.url))),
    nativeAdmission: false, installationPermit: false, powerLossPersistenceVerified: false,
    nativeCommitIOErrorInjected: false, processCrashVerified: false };
  write(path.join(run, 'INTENT.json'), meta);
  checkPins(pins);
  const { DuckDBInstance } = createRequire(import.meta.url)(apiEntry);
  async function open(db, create) {
    ordinary(run); assert.equal(path.dirname(db), run);
    if (create) absent(db); else ordinary(db);
    const extDir = fs.mkdtempSync(path.join(run, 'empty-extension-directory-'));
    const instance = await DuckDBInstance.create(':memory:', {
      allow_unsigned_extensions: 'true', autoload_known_extensions: 'false',
      autoinstall_known_extensions: 'false', extension_directory: extDir, threads: '1', memory_limit: '256MB',
    });
    let c;
    try {
      c = await instance.connect();
      assert.deepEqual((await c.runAndReadAll("SELECT current_setting('autoinstall_known_extensions'), current_setting('autoload_known_extensions'), version()" )).getRows()[0], [false, false, inputs.duckdbVersion]);
      checkPins(pins);
      await c.run(`LOAD ${quote(extension)}`);
      ordinary(run); if (create) absent(db); else ordinary(db);
      await c.run(`ATTACH ${quote(db.replaceAll('\\', '/'))} AS fixture (TYPE level_pivot, CREATE_IF_MISSING ${create ? 'true' : 'false'})`);
      ordinary(db);
      await c.run("CALL level_pivot_create_table('fixture', 'kv', NULL, ['key', 'value'], table_mode := 'raw')");
      return { c, close: (failed, primary) => closeResources(instance, c, failed, primary) };
    } catch (e) { await closeResources(instance, c, true, e); }
  }
  return { run, pins, meta, open };
}
function rows(count) {
  const result = [];
  for (let i = 0; i < count; i++) {
    const id = `own_fixture_${i}`;
    for (const [key, value] of Object.entries({ id, state: 'installed', type: '', installationPath: id }))
      result.push([`persistent###mods###own_fixture_game###${id}###${key}`, JSON.stringify(value)]);
  }
  result.push(['own_fixture###transaction_marker', JSON.stringify({ schema: 'own-transaction-marker/1', mods: count })]);
  return result.sort(keySort);
}
async function insert(c, values) {
  await c.run(`INSERT INTO fixture.kv VALUES ${values.map((_, i) => `($${2 * i + 1},$${2 * i + 2})`).join(',')}`, values.flat());
}
const read = async c => (await c.runAndReadAll('SELECT key,value FROM fixture.kv ORDER BY key')).getRows();
for (const [name, mode, count] of [ ['real LevelDB rollback/reopen has no mod or marker', 'rollback', 1],
  ['real LevelDB commit/reopen has exact mod and marker', 'commit', 1],
  ['real LevelDB commit/reopen joins three 256-row chunks', 'commit', 130],
  ['real SQL failure after first chunk rolls back all rows', 'query-error', 130],
  ['real commit remains recoverable after an injected lost acknowledgement', 'lost-ack', 1] ]) {
  test(name, { skip, timeout: 60000, concurrency: false }, async t => {
    const f = prepare(t), expected = rows(count), db = path.join(f.run, 'own-leveldb');
    let committed = false, commits = 0, chunks = 0, held = false;
    try {
      await using(await f.open(db, true), async c => {
        assert.deepEqual(await read(c), []); await c.run('BEGIN TRANSACTION');
        for (let i = 0; i < expected.length; i += 256) {
          await insert(c, expected.slice(i, i + 256)); chunks++;
          if (mode === 'query-error') {
            await assert.rejects(() => c.run('INSERT INTO fixture.own_missing_table VALUES (1)')); break;
          }
        }
        if (mode === 'rollback' || mode === 'query-error') await c.run('ROLLBACK');
        else {
          commits++; await c.run('COMMIT'); committed = true;
          if (mode === 'lost-ack') {
            try { throw new Error('OWN_FIXTURE_ACK_LOST_AFTER_ACTUAL_COMMIT'); } catch { held = true; }
          }
        }
      });
      const observed = await using(await f.open(db, false), async c => {
        const actual = await read(c); assert.deepEqual(actual, committed ? expected : []); return actual;
      });
      assert.equal(chunks, count === 130 && mode === 'commit' ? 3 : 1);
      assert.equal(commits, committed ? 1 : 0); assert.equal(held, mode === 'lost-ack');
      checkPins(f.pins);
      write(path.join(f.run, 'RESULT.json'), { ...f.meta, status: 'passed', committed, chunks, commits,
        held, replayAllowed: false, acknowledgementLossInjected: mode === 'lost-ack',
        reopenedRows: observed.length, exactReadback: true, rowDigest: sha(JSON.stringify(observed)) });
    } catch (e) {
      write(path.join(f.run, 'FAILED.json'), { ...f.meta, status: 'held', replayAllowed: false }); throw e;
    }
  });
}

const sourceCommit = 'a1de492abd5e1a6a93c3ff53fe042023e1537167';
async function stockLevel() {
  const { execFileSync } = await import('node:child_process');
  const { stripTypeScriptTypes } = await import('node:module');
  const { Script } = await import('node:vm');
  const repo = process.env.VORTEX_212_SOURCE_REPO;
  assert.ok(path.isAbsolute(repo));
  const raw = execFileSync('git', ['--no-replace-objects', '-C', repo, 'show',
    sourceCommit + ':src/main/src/store/LevelPersist.ts'], { windowsHide: true });
  assert.equal(sha(raw), '742929670876a79c7332a13d16381cf2098ee55f57f838e3e35668853d1455a1');
  const src = raw.toString('utf8');
  const ts = src.match(/const SEPARATOR: [^;]+;/)[0] + src.match(/const SLOW_WRITE_THRESHOLD_MS = [0-9]+;/)[0]
    + 'class LevelPersist {' + src.slice(src.indexOf('#mConnection: DuckDBConnection;'), src.indexOf('export default LevelPersist;'))
    + '\nLevelPersist';
  const Level = new Script(stripTypeScriptTypes(ts, { mode: 'transform' })).runInNewContext({
    traceWritesEnabled: () => false, log: () => {},
  }, { timeout: 1000 });
  return { Level, levelPin: sha(raw) };
}

// Storage-only boundary. Use the actual 2.12 methods against the synthetic
// database above. No renderer, global database or stock path resolution.
test('2.12 owner subtree roundtrip preserves siblings, flags and archive across reopens', {
  skip: skip || (!process.env.VORTEX_212_SOURCE_REPO && 'Set VORTEX_212_SOURCE_REPO'),
  timeout: 60000,
}, async t => {
  const { ownerFixture } = await import('./owner-restore-fixture.mjs');
  const { reconstructPlainOwner } = await import('./owner-record-restore.mjs');
  const { Level, levelPin } = await stockLevel();
  const { input, native, selection, fingerprints } = ownerFixture();
  const { gameId, profileId } = input.before.context;
  const { modId } = input;
  const key = ['persistent', 'mods', gameId, modId];
  const owner = native.persistent.mods[gameId][modId];
  const rebuilt = reconstructPlainOwner(input, selection, fingerprints);
  const item = (key, value) => ({ key, value: JSON.stringify(value) });
  const guard = [
    item(['persistent', 'profiles', profileId, 'modState', modId], native.persistent.profiles[profileId].modState[modId]),
    item(['persistent', 'downloads', 'files', owner.archiveId], native.persistent.downloads.files[owner.archiveId]),
    item(['persistent', 'mods', gameId, modId + '.1', 'id'], modId + '.1'),
  ];
  const f = prepare(t), db = path.join(f.run, 'own-leveldb');
  const snapshots = [];
  const visit = async (create, expected, writeRows) => using(await f.open(db, create), async c => {
    const store = new Level(c, 'fixture');
    const actual = structuredClone(await store.getAllKVs());
    const sorted = rows => rows.slice().sort((a,b) => keySort([a.key.join('###')], [b.key.join('###')]));
    assert.deepEqual(sorted(actual), sorted(expected));
    snapshots.push(sha(JSON.stringify(sorted(actual))));
    if (!writeRows) return;
    await store.beginTransaction();
    if (writeRows.length) await store.bulkSetItem(writeRows);
    else await store.bulkRemoveItem([key]);
    await store.commitTransaction();
  });
  const leaves = record => Object.entries(record).map(([field, value]) => item([...key, field], value));
  const initial = [...guard, ...leaves(owner)];
  try {
    await visit(true, [], initial);
    await visit(false, initial, []);
    await visit(false, guard, [item(key, rebuilt)]);
    await visit(false, [...guard, item(key, owner)], []);
    await visit(false, guard, leaves(rebuilt));
    await visit(false, initial);
    checkPins(f.pins);
    write(path.join(f.run, 'RESULT.json'), { ...f.meta, status: 'passed', snapshots,
      stockCommit: sourceCommit, levelPersistSHA256: levelPin, rendererVerified: false, replayAllowed: false });
  } catch (e) {
    write(path.join(f.run, 'FAILED.json'), { ...f.meta, status: 'held', snapshots, replayAllowed: false });
    throw e;
  }
});

// Run the stock diff, hive adapter, queue, transaction and hydration in a
// single JS realm. IPC transport and application shutdown are not started.
async function persistencePipeline(registration = "") {
  const { execFileSync } = await import('node:child_process');
  const { stripTypeScriptTypes } = await import('node:module');
  const { Script } = await import('node:vm');
  const reducers = 'renderer/src/extensions/mod_management/reducers/mods';
  const pins = {
    [reducers]: '45e6d0d9b1c1500d7ae3cfe0a08e63c9aedbcbe339aed65932128ee02e0db115',
    'main/src/store/ReduxPersistorIPC': '2a86c8e57e643172e8babf3474bd2e697a1cf8b3f3e3f3ea1f44934781a737e3',
    'main/src/store/SubPersistor': '96e52a20c93794893eced12735b156d122e4872e5773e0cef8cea059c1491929',
    'renderer/src/store/persistDiffMiddleware': 'd4dbc85a48739c30239bda2b6b091ef9631b5e9df6b3affcd935a4a3a5cf0262',
    'renderer/src/store/stateDiff': '3f7a243baa908f0fc1143d50df4ba1352dde33d445f19c24675bbdf4df6dd7e9',
  };
  const bodies = Object.entries(pins).map(([file, pin]) => {
    const raw = execFileSync('git', ['--no-replace-objects', '-C', process.env.VORTEX_212_SOURCE_REPO,
      'show', sourceCommit + ':src/' + file + '.ts'], { windowsHide: true });
    assert.equal(sha(raw), pin, file);
    if (file === reducers) {
      const src = raw.toString('utf8');
      return src.slice(src.indexOf('function withMod('), src.indexOf('export const modsReducer ='))
        + 'const reducers={' + src.slice(src.indexOf('    addMod: (state,'), src.indexOf('    setModArchiveId:')) + '};';
    }
    return raw.toString('utf8').replace(/^import .*;$/gm, '').replace(/^export default .*;$/gm, '').replace(/^export /gm, '');
  });
  const errors = [];
  // Preserve structural sharing as the mod reducer does. Two independent
  // JSON parses would also mark unchanged array references as writes.
  const script = bodies.join('\n') + `
    ;({ReduxPersistorIPC, SubPersistor, ${registration} diff:(state, nextText, game, id, together)=>{
      const next = JSON.parse(nextText), messages = [];
      const send = (hive, ops)=>messages.push({hive,ops});
      const middleware = createPersistDiffMiddleware(()=>({sendDiff:send,sendDiffSync:send}));
      let current = {persistent:state};
      const dispatch = middleware({getState:()=>current})(action=>{
        if(action.type==='__hydrate') return;
        const mods = action.type==='ADD_MOD'
          ? reducers.addMod(current.persistent.mods, {gameId:game, mod:next.mods[game][id]})
          : reducers.removeMod(current.persistent.mods, {gameId:game, modId:id});
        current = {persistent:{...current.persistent, mods}};
      });
      if (!state.mods) return {ops:computeStateDiff(state, next), updated:next};
      dispatch({type:'__hydrate'});
      if (together) dispatch({type:'REMOVE_MOD'});
      dispatch({type:Object.hasOwn(next.mods[game], id) ? 'ADD_MOD' : 'REMOVE_MOD'});
      if (messages.length) throw Error('unexpected immediate write');
      flushPendingDiffsSync();
      if (messages.length!==1 || messages[0].hive!=='persistent') throw Error('unexpected persist batch');
      return {ops:messages[0].ops, updated:current.persistent};
    }})
  `;
  const pipeline = new Script(stripTypeScriptTypes(script, { mode: 'transform' })).runInNewContext({
    nodeTypes: (await import('node:util')).types,
    setTimeout: (_fn, ms) => { assert.equal(ms, 100); return 1; },
    clearTimeout: timer => assert.equal(timer, 1),
    getErrorMessageOrDefault: e => e.message,
    unknownToError: e => e, terminate: e => { throw e; },
    log: (level, msg) => { if (level === 'error') errors.push(msg); },
  }, { timeout: 1000 });
  return { ...pipeline, pins, errors };
}

for (const last of [false, true]) test(last
  ? '2.12 last owner recovers both NTFS payload and original order after persistence rollback and reopen'
  : '2.12 persisted owner diff survives hydration and a failed restore is distinguishable from queue drain', {
  skip: skip || (!process.env.VORTEX_212_SOURCE_REPO && 'Set VORTEX_212_SOURCE_REPO'),
  timeout: 60000,
}, async t => {
  const { ownerFixture, ownerSnapshot, rehearsalFixture } = await import('./owner-restore-fixture.mjs');
  const { prepareRemovalRehearsal } = await import('./owner-removal-review.mjs');
  const { reconstructPlainOwner, reviewRecordReopen } = await import('./owner-record-restore.mjs');
  const { Level, levelPin } = await stockLevel();
  const { ReduxPersistorIPC, SubPersistor, diff, errors, pins } = await persistencePipeline();
  const { input, native, selection, fingerprints } = ownerFixture(true, (owner, state) => {
    if (!last) return;
    // Keep staging name Other, but use an ID that sorts before Original
    // both in memory and on hydration. Preserve the active deployment.
    const { mods, profiles } = state.persistent;
    const earlier = { ...mods.cyberpunk2077.Other, id: 'Earlier', installationPath: 'Other' };
    mods.cyberpunk2077 = { Earlier: earlier, [owner.id]: owner };
    for (const profile of Object.values(profiles)) {
      delete profile.modState.Other;
      profile.modState.Earlier = { enabled: true };
    }
  });
  const disk = last && rehearsalFixture(t, input);
  const { modId, before: { context: { gameId } } } = input;
  const before = native.persistent, absent = structuredClone(before);
  delete absent.mods[gameId][modId];
  const restored = structuredClone(absent);
  restored.mods[gameId][modId] = reconstructPlainOwner(input, selection, fingerprints);
  const f = prepare(t), db = path.join(f.run, 'own-leveldb'), observations = [];
  const snapshots = [];
  let immediate, physical;
  function keeperGeneration() {
    const folder = disk.proof.keeper.path;
    const data = path.join(folder, 'data');
    assert.deepEqual(fs.readdirSync(folder), ['data']);
    assert.deepEqual(fs.readdirSync(data), ['file.reds']);
    const pins = [folder, data, path.join(data, 'file.reds')].map((file, i) => {
      const stat = fs.lstatSync(file, { bigint: true });
      assert.ok(i === 2 ? stat.isFile() : stat.isDirectory());
      if (i === 2) {
        assert.equal(stat.nlink, 1n);
        assert.equal(sha(fs.readFileSync(file)), disk.entry.sha256);
      }
      return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs].map(String);
    });
    return sha(JSON.stringify(pins));
  }
  function activeDeployment() {
    const { gamePath, stagingPath } = input.before.context;
    const files = [path.join(gamePath, 'other.reds'), path.join(stagingPath, 'Other', 'other.reds')];
    const rows = files.map(file => {
      const stat = fs.lstatSync(file, { bigint: true });
      assert.ok(stat.isFile());
      assert.equal(stat.nlink, 2n);
      const digest = sha(fs.readFileSync(file));
      assert.equal(digest, sha('other'));
      return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, digest].map(String);
    });
    assert.deepEqual(rows[0], rows[1]);
    const manifest = sha(fs.readFileSync(path.join(gamePath, 'vortex.deployment.json')));
    assert.equal(manifest, input.before.deploymentManifestSHA256);
    return sha(JSON.stringify([manifest, rows]));
  }
  async function visit(expected, next, { inject = false, together = false } = {}) {
    await using(await f.open(db, observations.length === 0), async c => {
      const storage = new Level(c, 'fixture'), queue = new ReduxPersistorIPC();
      const notices = [];
      queue.setQueryInvalidator(storage, { notifyDirtyTables: rows => notices.push(rows.length) });
      const hive = new SubPersistor(storage, 'persistent');
      const hydrated = await queue.insertPersistor('persistent', hive);
      const state = structuredClone(hydrated);
      assert.deepEqual(state, expected);
      const order = Object.keys(state.mods?.[gameId] ?? {});
      assert.deepEqual(order, Object.keys(expected.mods?.[gameId] ?? {}));
      const sample = { stateSHA256: sha(JSON.stringify(state)), order };
      observations.push(sample);
      if (state.mods) snapshots.push(ownerSnapshot(input, { ...native, persistent: state }));
      if (disk) {
        sample.deploymentSHA256 = activeDeployment();
        assert.equal(sample.deploymentSHA256, observations[0].deploymentSHA256);
        sample.keeperSHA256 = keeperGeneration();
        assert.equal(sample.keeperSHA256, observations[0].keeperSHA256);
        if (physical?.rebuilt && expected === absent) {
          // No native record exists yet. Check the orphan directly on disk.
          const { captureDetachedOwnerTree } = await import('./capture-disk-baseline.mjs');
          const { ownerKey } = await import('./owner-context.mjs');
          const tree = captureDetachedOwnerTree(input.before.context, modId, disk.packet.deploymentManifestSHA256,
            new Map([[ownerKey(disk.entry.relativePath), disk.entry]]));
          sample.orphanTreeSHA256 = sha(JSON.stringify(tree));
          assert.equal(sample.orphanTreeSHA256, physical.rebuilt);
        } else if (physical?.rebuilt) {
          const checked = prepareRemovalRehearsal({ ...input, before: snapshots.at(-1) }, disk.reviewed, [disk.entry]);
          assert.equal(checked.payloadSHA256, disk.packet.payloadSHA256);
          assert.equal(checked.treeSHA256, physical.rebuilt);
          sample.restoredTreeSHA256 = checked.treeSHA256;
        }
      }
      if (!next) return;
      if (disk && next === absent) {
        const reopened = disk.recheck();
        assert.equal(reopened.treeSHA256, disk.packet.treeSHA256);
        assert.equal(reopened.receiptSHA256, sha(JSON.stringify(disk.proof)));
        physical = { reopened, original: disk.packet.treeSHA256 };
        fs.renameSync(path.join(input.before.context.stagingPath, modId), path.join(disk.root, 'retained-original'));
      }
      if (disk && expected === absent && inject) {
        assert.equal(fs.existsSync(disk.file), false);
        fs.mkdirSync(path.join(input.before.context.stagingPath, modId));
        assert.throws(() => prepareRemovalRehearsal(input, disk.reviewed, [disk.entry]), /DISK_BASELINE_OWNER_ENTRIES/);
        fs.mkdirSync(path.dirname(disk.file));
        fs.copyFileSync(path.join(disk.proof.restored.path, disk.entry.relativePath), disk.file, fs.constants.COPYFILE_EXCL);
        physical.rebuilt = prepareRemovalRehearsal(input, disk.reviewed, [disk.entry]).treeSHA256;
        assert.notEqual(physical.rebuilt, physical.original);
      }
      const { ops, updated } = diff(hydrated, JSON.stringify(next), gameId, modId, together);
      assert.deepEqual(structuredClone(updated), next);
      if (next === restored && !inject && !together) immediate = ownerSnapshot(input, { ...native, persistent: updated });
      assert.ok(ops.length > 0);
      if (together) {
        assert.equal(ops.length, observations[3].operations + 1);
        assert.equal(ops[0].type, 'remove');
        assert.equal(ops[0].path.length, 3);
        assert.ok(ops.slice(1).every(op => op.type === 'set'));
        sample.coalesced = true;
      }
      if (state.mods) assert.ok(ops.every(op => op.path[0] === 'mods' && op.path[1] === gameId && op.path[2] === modId));
      if (inject) {
        const set = hive.bulkSetItem;
        hive.bulkSetItem = async items => {
          await set(items);
          sample.injectedAfterWrite = true;
          throw Error('fixture write interrupted before commit');
        };
      }
      queue.applyDiffOperations('persistent', ops);
      await queue.finalizeWrite();
      assert.equal(storage.inTransaction, false);
      assert.deepEqual(errors.splice(0), inject ? ['Failed to process persistence operations'] : []);
      if (inject) {
        assert.equal(sample.injectedAfterWrite, true);
        assert.deepEqual(notices, []);
      } else assert.deepEqual(notices, [1]);
      sample.operations = ops.length;
      sample.notifications = notices;
    });
  }
  try {
    await visit({}, before);
    await visit(before, absent);
    await visit(absent, restored, { inject: true });
    // Reopen and prove rollback before a separately planned fixture write.
    await visit(absent, restored);
    // A remove and add sharing one debounce interval never prove a
    // persisted absence. Check their single batch and final state separately.
    await visit(before, restored, { together: true });
    await visit(before);
    assert.equal(observations[4].coalesced, true);
    assert.deepEqual(snapshots[3], snapshots[4]);
    assert.deepEqual(observations[1].stateSHA256, observations[4].stateSHA256);
    assert.deepEqual(observations[2].stateSHA256, observations[3].stateSHA256);
    assert.deepEqual(snapshots[0], snapshots[3]);
    assert.deepEqual(snapshots[1], snapshots[2]);
    const comparison = reviewRecordReopen({ input, selection, fingerprints, removed: snapshots[1],
      restored: immediate, reopened: snapshots[3] });
    assert.equal(comparison.immediateOrderPreserved, last);
    assert.equal(comparison.reopenedOrderPreserved, true);
    assert.equal(comparison.status, last ? 'review_required' : 'held');
    if (disk) {
      assert.ok(physical.rebuilt);
      assert.equal(observations[3].orphanTreeSHA256, physical.rebuilt);
      assert.deepEqual(observations.slice(4).map(row => row.restoredTreeSHA256), [physical.rebuilt, physical.rebuilt]);
      physical.payloadSHA256 = disk.packet.payloadSHA256;
      physical.reviewSHA256 = disk.packet.reviewSHA256;
      physical.nativeRestorationVerified = false;
    }
    checkPins(f.pins);
    write(path.join(f.run, 'RESULT.json'), { ...f.meta, status: 'passed', observations, pins, comparison, physical,
      stockCommit: sourceCommit, levelPersistSHA256: levelPin, rendererVerified: false, replayAllowed: false });
  } catch (e) {
    write(path.join(f.run, 'FAILED.json'), { ...f.meta, status: 'held', observations, replayAllowed: false });
    throw e;
  }
});

// Execute only pinned source-map routines in the same realm as the persistence
// middleware. No Electron, actual IPC, mailbox, custody or live database.
function registrationSource(file) {
  assert.ok(path.isAbsolute(file));
  ordinary(file,true);
  assert.equal(fs.statSync(file).size,281095002);
  const bytes=fs.readFileSync(file);
  const spec=JSON.parse(fs.readFileSync(path.join(directory,'native-patches/vortex-2.12.0/jinguji.json')));
  assert.equal(sha(bytes),spec.candidateAsarSHA256);
  const header=JSON.parse(bytes.subarray(16,16+bytes.readUInt32LE(12)));
  const entry=header.files['renderer.js.map'];
  const start=8+bytes.readUInt32LE(4)+Number(entry.offset);
  const raw=bytes.subarray(start,start+entry.size);
  assert.equal(sha(raw),spec.replacementSHA256['renderer.js.map']);
  const map=JSON.parse(raw);
  function source(name,from,to) {
    const matches=map.sources.flatMap((s,i)=>s.endsWith('/'+name+'.ts')?[i]:[]);
    assert.equal(matches.length,1,name);
    const text=map.sourcesContent[matches[0]], begin=text.indexOf(from);
    const end=to?text.indexOf(to,begin+from.length):text.length;
    assert.ok(begin>=0 && end>begin,name);
    return text.slice(begin,end).replace('export default testModReference;','').replace(/^export /gm,'');
  }
  const util='extensions/mod_management/util/';
  const code=[
    source(util+'isFuzzyVersion','const fuzzyVersionCache'),
    source(util+'testModReference','export function downloadReferenceTags'),
    source(util+'findModByRef','export function findModByRef'),
    source('util/storeHelper','export function setSafe<T extends object>','\n/**'),
    source('reducers/index','const trackedOwnerRegistrationType','function reducers(extensionReducers'),
  ].join('\n');
  return {spec,code};
}

const registrationAdapter=String.raw`
  const selection=JSON.parse(input);
  const settings={profiles:{activeProfileId:selection.profileId,nextProfileId:selection.profileId}};
  let state={settings,persistent};
  const read=()=>readTrackedNexusOwnerForCustody(state,selection).status;
  if (!binding) return read();
  const messages=[];
  const send=(hive,ops)=>messages.push({hive,ops});
  const middleware=createPersistDiffMiddleware(()=>({sendDiff:send,sendDiffSync:send}));
  const reduce=withTrackedNexusOwnerRegistration(s=>s);
  const getState=()=>state;
  const dispatch=middleware({getState})(action=>{
    if(action.type==='__background'){
      const background=Object.fromEntries(Array.from({length:254},(_,i)=>['row'+i,i]));
      state={...state,persistent:{...state.persistent,background}};
    }else state=reduce(state,action);
  });
  dispatch({type:'__hydrate'});
  if(coalesce) dispatch({type:'__background'});
  const receipt=registerTrackedNexusOwnerForCustody({getState,dispatch},selection,binding);
  if(messages.length) throw Error('unexpected immediate write');
  flushPendingDiffsSync();
  if(messages.length!==1 || messages[0].hive!=='persistent') throw Error('unexpected persist batch');
  return {receipt,status:read(),ops:messages[0].ops,updated:state.persistent};
`;

const candidate=process.env.VORTEX_JINGUJI_CANDIDATE_ASAR;
const archive=process.env.VORTEX_JINGUJI_RAR5_FIXTURE;
test('2.12 Jinguji RAR5 owner and marker require transaction wiring for rollback on reopen', {
  skip:skip || (!process.env.VORTEX_212_SOURCE_REPO || !candidate || !archive
    ? 'Set source, Jinguji candidate ASAR and RAR5 fixture paths' : false),
  timeout:60000,
},async t=>{
  const {row}=await import('./jinguji-test-fixture.mjs');
  const {withTrackedOwnerArchive}=await import('./tracked-native-payload.mjs');
  assert.ok(path.isAbsolute(archive));
  const {spec,code}=registrationSource(candidate);
  const {Level,levelPin}=await stockLevel();
  const registration='register:(persistent,input,binding,coalesce)=>{\n'+code+'\n'+registrationAdapter+'},';
  const {ReduxPersistorIPC,SubPersistor,diff,errors,pins,register}=await persistencePipeline(registration);
  const gameId='cyberpunk2077',profileId='primary',downloadId='fixture-rar',ownerId='Fixture Tracked 8318-139622';
  const selection={...row.selection,profileId,downloadId,ownerId,installTime:'2026-01-01T00:00:00.000Z'};
  const input=JSON.stringify(selection);
  const binding={operationId:'op_'+'1'.repeat(32),requestSHA256:sha(input),heldReceiptSHA256:sha('simulated')};
  const {nexusModId:modId,nexusFileId:fileId,size,md5,fileName}=selection;
  const profile=id=>({id,gameId,modState:{old:{enabled:true}}});
  const seed={profiles:{primary:profile(profileId),rollback:profile('rollback')},
    mods:{[gameId]:{old:{id:'old',state:'installed',attributes:{modId,fileId:111}},
      root:{id:'root',state:'installed',type:'collection',rules:[{type:'requires',reference:{id:'old'}}]}}},
    downloads:{files:{[downloadId]:{state:'finished',game:[gameId],size,fileMD5:md5,localPath:fileName,
      modInfo:{source:'nexus',nexus:{ids:{gameId,modId,fileId}}}}}}};
  const f=prepare(t),observations=[];
  const evidence={...f.meta,candidate:spec.candidateAsarSHA256,rendererMap:spec.replacementSHA256['renderer.js.map'],
    levelPin,sourcePins:pins,sourceCommit212:sourceCommit,observations,archiveSHA256:row.archiveSHA256,
    syntheticBackgroundRows:254,ipcTransportVerified:false,fixtureRowSHA256:sha(JSON.stringify(row)),
    syntheticCustody:true,rendererVerified:false,replayAllowed:false};
  // A separate synthetic Redux action in the same debounce interval fills
  // 254 slots. The marker fills two more. Stock IPC chooses the boundary.
  const background=Object.fromEntries(Array.from({length:254},(_,i)=>['row'+i,i]));
  let written;
  async function visit(phase,wired) {
    const db=path.join(f.run,wired?'wired':'unwired');
    await using(await f.open(db,phase==='seed'),async c=>{
      const storage=new Level(c,'fixture'),queue=new ReduxPersistorIPC(),hive=new SubPersistor(storage,'persistent');
      const notices=[];
      if(wired) queue.setQueryInvalidator(storage,{notifyDirtyTables:rows=>notices.push(rows.length)});
      const current=await queue.insertPersistor('persistent',hive);
      const sample={phase,wired,stateSHA256:sha(JSON.stringify(current))};
      observations.push(sample);
      if(phase==='partial'){
        const expected=structuredClone(seed);
        expected.background=background;
        expected.downloads.files[downloadId].installed={gameId,modId:ownerId};
        assert.deepEqual(structuredClone(current),expected);
        sample.readback=register(current,input);
        assert.equal(sample.readback,'conflict');
        return;
      }
      assert.deepEqual(structuredClone(current),phase==='seed'?{}:phase==='verify'?written:seed);
      if(phase==='verify'){
        assert.equal(register(current,input),'registered-disabled');
        for(const half of ['mods','downloads']){
          const partial=structuredClone(current);
          partial[half]=seed[half];
          assert.equal(register(partial,input),'conflict');
        }
        sample.readback='registered-disabled';
        sample.reopened=true;
        return;
      }
      let ops;
      if(phase==='seed') ({ops}=diff(current,JSON.stringify(seed)));
      else {
        assert.equal(register(current,input),'absent');
        const result=register(current,input,binding,phase==='interrupt');
        assert.equal(result.status,'registered-disabled');
        assert.equal(result.receipt.persistenceVerified,false);
        const updated=structuredClone(result.updated);
        const copy=structuredClone(updated);
        assert.deepEqual(copy.downloads.files[downloadId].installed,{gameId,modId:ownerId});
        delete copy.downloads.files[downloadId].installed;
        delete copy.mods[gameId][ownerId];
        if(phase==='interrupt'){
          assert.deepEqual(copy.background,background);
          delete copy.background;
        }
        assert.deepEqual(copy,seed);
        if(phase==='commit') written=updated;
        ops=result.ops;
        const groups=new Set();
        for(const op of ops){
          assert.equal(op.type,'set');
          if(phase==='interrupt' && op.path[0]==='background') continue;
          const expected=op.path[0]==='mods'?['mods',gameId,ownerId]:['downloads','files',downloadId,'installed'];
          assert.deepEqual(Array.from(op.path).slice(0,expected.length),expected);
          groups.add(op.path[0]);
        }
        assert.equal(groups.size,2);
      }
      if(phase==='interrupt'){
        const bulk=hive.bulkSetItem.bind(hive);
        sample.chunks=[];
        hive.bulkSetItem=async items=>{
          assert.equal(storage.inTransaction,wired);
          sample.chunks.push(items.length);
          if(sample.chunks.length===1){
            assert.equal(items.length,256);
            assert.ok(items.slice(0,254).every(item=>item.key[0]==='background'));
            assert.ok(items.slice(254).every(item=>item.key[0]==='downloads'));
            await bulk(items);
            sample.partialGroup='downloads';
            return;
          }
          assert.ok(items.every(item=>item.key[0]==='mods'));
          sample.injectedBeforeOwner=true;
          throw Error('interrupted before second IPC chunk');
        };
      }
      queue.applyDiffOperations('persistent',ops);
      await queue.finalizeWrite();
      assert.equal(storage.inTransaction,false);
      assert.deepEqual(errors.splice(0),phase==='interrupt'?['Failed to process persistence operations']:[]);
      if(phase==='interrupt'){
        assert.equal(sample.partialGroup,'downloads');
        assert.equal(sample.injectedBeforeOwner,true);
        assert.deepEqual(sample.chunks,[256,ops.length-256]);
      }
      assert.deepEqual(notices,wired && phase!=='interrupt'?[1]:[]);
      sample.operations=ops.length;
    });
  }
  try {
    await withTrackedOwnerArchive(archive,'2.12.0',row,async payload=>{
      assert.equal(payload.proof.archivePayloadVerified,true);
      assert.deepEqual(payload.files.map(({path,bytes,sha256})=>({path,bytes,sha256})),row.files);
      evidence.files=row.files;
      evidence.decoderSHA256=payload.proof.decoderSHA256;
    });
    for(const phase of ['seed','interrupt','partial']) await visit(phase,false);
    for(const phase of ['seed','interrupt','commit','verify']) await visit(phase,true);
    checkPins(f.pins);
    write(path.join(f.run,'RESULT.json'),{...evidence,status:'passed'});
  } catch(e) {
    write(path.join(f.run,'FAILED.json'),{...evidence,status:'held'});
    throw e;
  }
});

test('compiled Jinguji mailbox and reducer survive NTFS handoff and a fresh level_pivot reopen', {
  skip:skip || (!process.env.VORTEX_212_SOURCE_REPO || !candidate || !archive
    ? 'Set source, Jinguji candidate ASAR and RAR5 fixture paths' : false),
  timeout:60000,
},async t=>{
  const {compiledJinguji}=await import('./jinguji-compiled-fixture.mjs');
  const {row:original}=await import('./jinguji-test-fixture.mjs');
  const {withTrackedOwnerArchive}=await import('./tracked-native-payload.mjs');
  const {withTrackedOwnerCustody}=await import('./tracked-owner-custody.mjs');
  const {verifyTrackedOwnerPersistedStaging}=await import('./tracked-owner-persisted-readback.mjs');
  const {execFileSync}=await import('node:child_process');
  assert.ok(path.isAbsolute(candidate) && path.isAbsolute(archive));
  ordinary(candidate,true);
  ordinary(archive,true);
  assert.equal(fs.statSync(candidate).size,281095002);
  assert.equal(fs.statSync(archive).size,original.selection.size);
  const bytes=fs.readFileSync(archive);
  assert.equal(sha(bytes),original.archiveSHA256);
  const messages=[];
  const send=(hive,ops)=>messages.push({hive,ops});
  const asar=fs.readFileSync(candidate);
  const {host,startup,registration,loaded,rendererSHA256,middleware}=compiledJinguji(asar,
    {sendDiff:send,sendDiffSync:send});
  const {Level,levelPin}=await stockLevel();
  const pipeline=await persistencePipeline();
  const f=prepare(t),db=path.join(f.run,'compiled');
  const evidence={...f.meta,rendererSHA256,loaded,levelPin,sourcePins:pipeline.pins,candidate:sha(asar),
    adapterSHA256:sha(fs.readFileSync(path.join(directory,'jinguji-compiled-fixture.mjs'))),
    sourceCommit212:sourceCommit,syntheticState:true,rendererEntryExecuted:false,
    ipcTransportVerified:false,nativeValidated:false,replayAllowed:false};
  const gameId='cyberpunk2077',profileId='primary',downloadId='fixture-rar',ownerId='Fixture Tracked 8318-139622';
  const selection={...original.selection,profileId,downloadId,ownerId,installTime:'2026-01-01T00:00:00.000Z'};
  const {nexusModId:modId,nexusFileId:fileId,size,md5,fileName}=selection;
  const profile=id=>({id,gameId,modState:{old:{enabled:true}}});
  const seed={profiles:{primary:profile(profileId),rollback:profile('rollback')},
    deployment:{needToDeploy:{[gameId]:false}},
    mods:{[gameId]:{old:{id:'old',state:'installed',attributes:{modId,fileId:111}},
      root:{id:'root',state:'installed',type:'collection',rules:[{type:'requires',reference:{id:'old'}}]}}},
    downloads:{files:{[downloadId]:{state:'finished',game:[gameId],size,fileMD5:md5,localPath:fileName,
      modInfo:{source:'nexus',nexus:{ids:{gameId,modId,fileId}}}}}}};
  const mkdir=name=>{const folder=path.join(f.run,name);fs.mkdirSync(folder);return folder;};
  const stage=mkdir('stage'),game=mkdir('game'),downloads=mkdir('downloads'),ledger=mkdir('ledger');
  const actual={stage,game,downloads,userData:mkdir('user-data'),resources:mkdir('resources'),appVersion:'2.12.0'};
  const rar=path.join(downloads,fileName),manifest=path.join(game,'vortex.deployment.json');
  const fileHash=file=>sha(fs.readFileSync(file));
  const stat=file=>fs.lstatSync(file,{bigint:true});
  const id=file=>stat(file).dev+':'+stat(file).ino;
  fs.writeFileSync(rar,bytes,{flag:'wx',flush:true});
  write(manifest,{synthetic:true});
  const s=stat(rar),sessionId=crypto.randomBytes(16).toString('hex'),operationId='op_'+crypto.randomBytes(16).toString('hex');
  const requestSHA256=sha(JSON.stringify(selection));
  const row={...original,selection,requestSHA256,archiveGenerationSHA256:sha([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':'))};
  const py=(exe,script,...args)=>execFileSync(exe,['-I','-S','-B','-c',script,...args],
    {windowsHide:true,encoding:'utf8',timeout:8000}).trim();
  const python=py('python','import sys;print(sys.executable)');
  const plan={...actual,schema:'tracked-owner-launch/1',approved:true,exclusiveWindow:true,sessionId,
    rows:[row],gameId,profileId,deadline:Date.now()+30000,deploymentPending:false,python,pythonSHA256:fileHash(python),
    filesystemIds:{gamePath:id(game),stagingPath:id(stage),downloadPath:id(downloads)},deploymentManifestSHA256:fileHash(manifest)};
  const launchFile=path.join(ledger,'fixture-plan.json');
  write(launchFile,plan);
  const launchSHA256=fileHash(launchFile);
  const receipt=phase=>path.join(ledger,operationId+'.'+phase+'.json');
  const record=phase=>JSON.parse(fs.readFileSync(receipt(phase)));
  let state={settings:{profiles:{activeProfileId:profileId,nextProfileId:profileId},automation:{deploy:false}},
    session:{base:{activity:{},toolsRunning:{}},collections:{},notifications:{dialogs:[]}},persistent:seed};
  const getState=()=>state;
  const readback=input=>registration.readTrackedNexusOwnerForCustody(state,input);
  const reduce=registration.wrap(s=>s);
  const actions=[];
  const dispatch=middleware.persistDiffMiddleware({getState})(action=>{
    actions.push(action.type);
    state=reduce(state,action);
  });
  const register=(input,binding)=>{
    const response=registration.registerTrackedNexusOwnerForCustody({getState,dispatch},input,binding);
    assert.equal(messages.length,0);
    middleware.flushPendingDiffsSync();
    return response;
  };
  const options={launchFile,launchSHA256,actual:()=>actual,getState,readback,register};
  const before=structuredClone(state);
  try{
    startup.begin(profile(profileId),gameId);
    startup.finish(stage);
    await startup.wait(plan);
    dispatch({type:'__hydrate'});
    state.session.notifications.dialogs.push({id:'busy'});
    await assert.rejects(host.runTrackedOwnerHost(options),/TRACKED_HOST_BUSY_OR_PROFILE_CHANGED/);
    state.session.notifications.dialogs.pop();
    assert.deepEqual(fs.readdirSync(ledger),['fixture-plan.json']);
    assert.deepEqual(actions,['__hydrate']);
    assert.deepEqual(state,before);
    assert.equal(readback(selection).status,'absent');
    const result=await withTrackedOwnerArchive(rar,plan.appVersion,row,async({sourceRoot,files,proof})=>{
      evidence.decoderSHA256=proof.decoderSHA256;
      const [sourceIdentity,parentIdentity]=JSON.parse(py(python,
        'import json,sys; from pathlib import Path; print(json.dumps([{"schema":"win-file-id128/1","volumeSerialNumber":str(s.st_dev),"fileId":str(s.st_ino)} for s in (Path(x).stat() for x in sys.argv[1:])]))',
        sourceRoot,stage));
      return withTrackedOwnerCustody(python,ledger,{schema:'tracked-owner-custody/1',operationId,requestSHA256,
        sourceRoot,sourceIdentity,destinationParent:stage,parentIdentity,ownerId,
        files:files.map(({sourceRelative,path,bytes,sha256})=>({sourceRelative,path,bytes,sha256}))},async (held,signal)=>{
        signal.throwIfAborted();
        assert.equal(held.files.length,2);
        assert.deepEqual(record('held'),held);
        const heldReceiptSHA256=fileHash(receipt('held'));
        const command=path.join(ledger,'command-0.json');
        const binding={sessionId,index:0,operationId,requestSHA256,heldReceiptSHA256};
        write(command,binding);
        signal.throwIfAborted();
        assert.ok(Date.now()<plan.deadline);
        fs.writeFileSync(command+'.ready','',{flag:'wx',flush:true});
        const [response]=await host.runTrackedOwnerHost(options);
        signal.throwIfAborted();
        assert.deepEqual(record('dispatch-intent'),binding);
        assert.equal(fileHash(receipt('held')),heldReceiptSHA256);
        assert.deepEqual(response,{schema:'tracked-owner-renderer-registration/1',operationId,requestSHA256,
          heldReceiptSHA256,ownerId,downloadId,nexusModId:modId,nexusFileId:fileId,profileId,disabled:true,
          archiveMarkerMatched:true,protectedStateUnchanged:true,persistenceVerified:false});
        assert.deepEqual(record('renderer'),response);
        ordinary(receipt('renderer')+'.ready',true);
        assert.equal(fs.statSync(receipt('renderer')+'.ready').size,0);
        return {...response,nativeReceiptSHA256:fileHash(receipt('renderer'))};
      },{deadline:plan.deadline});
    });
    const control={operationId,requestSHA256,action:'release',registrationReceiptSHA256:fileHash(receipt('registration'))};
    assert.deepEqual(record('registration'),{operationId,requestSHA256,nativeReceiptSHA256:fileHash(receipt('renderer')),
      ownerId,disabled:true,archiveMarkerMatched:true});
    assert.deepEqual(record('release-intent'),control);
    assert.deepEqual(result.terminal,{phase:'released',...control});
    assert.deepEqual(record('released'),result.terminal);
    assert.deepEqual(actions,['__hydrate','VORTEX_INTERNAL_REGISTER_TRACKED_NEXUS_DISABLED_OWNER']);
    evidence.registrationActions=actions.length-1;
    assert.equal(readback(selection).status,'registered-disabled');
    assert.equal(messages.length,1);
    for(const op of messages[0].ops){
      const prefix=op.path[0]==='mods'?['mods',gameId,ownerId]:['downloads','files',downloadId,'installed'];
      assert.equal(op.type,'set');
      assert.ok(op.path.length>prefix.length);
      assert.deepEqual(op.path.slice(0,prefix.length),prefix);
    }
    assert.equal(messages[0].ops.length,17);
    assert.equal(new Set(messages[0].ops.map(op=>JSON.stringify(op.path))).size,17);
    evidence.leafWrites=messages[0].ops.length;
    assert.deepEqual(new Set(messages[0].ops.map(op=>op.path[0])),new Set(['downloads','mods']));
    assert.equal(messages[0].hive,'persistent');
    const expected=structuredClone(state),rest=structuredClone(state);
    delete rest.persistent.mods[gameId][ownerId];
    delete rest.persistent.downloads.files[downloadId].installed;
    assert.deepEqual(rest,before);
    for(const phase of ['seed','commit','reopen']){
      await using(await f.open(db,phase==='seed'),async c=>{
        const storage=new Level(c,'fixture'),queue=new pipeline.ReduxPersistorIPC();
        const notices=[];
        queue.setQueryInvalidator(storage,{notifyDirtyTables:rows=>notices.push(rows.length)});
        const current=await queue.insertPersistor('persistent',new pipeline.SubPersistor(storage,'persistent'));
        assert.deepEqual(structuredClone(current),phase==='seed'?{}:phase==='commit'?before.persistent:expected.persistent);
        if(phase==='reopen'){
          state={...state,persistent:structuredClone(current)};
          assert.equal(readback(selection).status,'registered-disabled');
          const fresh=compiledJinguji(asar).registration;
          assert.notEqual(fresh,registration);
          assert.equal(fresh.readTrackedNexusOwnerForCustody(state,selection).status,'registered-disabled');
          for(const half of ['mods','downloads']){
            const damaged=structuredClone(state);
            damaged.persistent[half]=before.persistent[half];
            assert.equal(fresh.readTrackedNexusOwnerForCustody(damaged,selection).status,'conflict');
          }
          evidence.freshReadback='registered-disabled';
          evidence.reopenedStateSHA256=sha(JSON.stringify(current));
          return;
        }
        const ops=phase==='seed'?pipeline.diff(current,JSON.stringify(before.persistent)).ops:messages[0].ops;
        queue.applyDiffOperations('persistent',ops);
        await queue.finalizeWrite();
        assert.equal(storage.inTransaction,false);
        assert.deepEqual(notices,[1]);
        assert.deepEqual(pipeline.errors,[]);
      });
    }
    const proof=await verifyTrackedOwnerPersistedStaging({plan,heldReceipts:[result.held]});
    assert.equal(proof.owners[0].files,2);
    assert.equal(fileHash(rar),original.archiveSHA256);
    assert.equal(fileHash(manifest),plan.deploymentManifestSHA256);
    checkPins(f.pins);
    write(path.join(f.run,'RESULT.json'),{...evidence,status:'passed',launchSHA256,operationId,
      files:proof.owners[0].files,archiveSHA256:fileHash(rar),rendererReceiptSHA256:fileHash(receipt('renderer')),
      releaseSHA256:fileHash(receipt('released')),busyRefused:true,existingStatePreserved:true});
  }catch(error){
    write(path.join(f.run,'FAILED.json'),{...evidence,status:'held'});
    throw error;
  }
});
