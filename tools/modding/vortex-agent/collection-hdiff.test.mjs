import fs from 'node:fs';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { Worker } from 'node:worker_threads';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewedCodec, COLLECTION_HDIFF_PROVENANCE, patchFitsNativeCap, runOfflineCollectionHdiff, verifiedHdiffReceiptSHA256 } from './collection-hdiff.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const installed = fs.existsSync('C:/Program Files/Vortex/resources/app.asar');
const FAILURE_RECEIPT = 'NATIVE-HDIFF-FAILED.json';

test('codec receipts bind an exact container and the reviewed WASM together', () => {
  const {appAsarSHA256,wasmSHA256} = COLLECTION_HDIFF_PROVENANCE;
  for (const container of [appAsarSHA256, '3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a']) {
    assert.equal(reviewedCodec(container,wasmSHA256),true);
    assert.equal(reviewedCodec(container,'0'.repeat(64)),false);
  }
  assert.equal(reviewedCodec('0'.repeat(64),wasmSHA256),false);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-hdiff-test-'));
  t.after(() => fs.rmSync(root, { recursive:true }));
  const task = path.join(root, 'task');
  fs.mkdirSync(task);
  const old = Buffer.alloc(8192, 0x61);
  const next = Buffer.from(old);
  next.write('edited', 400);
  fs.writeFileSync(path.join(task, 'original.bin'), old);
  fs.writeFileSync(path.join(task, 'target.bin'), next);
  const original = { path:'original.bin', sha256:sha(old), crc32:crc32(old).toString(16).toUpperCase().padStart(8, '0') };
  const make = (output, operations) => {
    const planPath = path.join(task, output + '.json');
    const bytes = Buffer.from(JSON.stringify({ schema:'collection-hdiff-plan/1', output, operations }));
    fs.writeFileSync(planPath, bytes, { flag:'wx' });
    return { planPath, planSHA256:sha(bytes), allowedRoots:[root] };
  };
  return { root, task, old, next, original, make,
    create: { id:'base', action:'create', original, target:{ path:'target.bin', sha256:sha(next) } } };
}

test('size cap follows the Vortex 2.11 strict greater-than test', () => {
  assert.equal(patchFitsNativeCap(200, 170), true);
  assert.equal(patchFitsNativeCap(200, 171), false);
  assert.equal(patchFitsNativeCap(0, 130), true);
  assert.equal(patchFitsNativeCap(3, 131), false);
});

test('plan digest, task boundary, traversal and duplicate IDs fail before writes', async t => {
  const f = fixture(t);
  const plan = f.make('no-effects', [f.create]);
  for (const concurrency of [0,3,1.5,'2']) {
    await assert.rejects(runOfflineCollectionHdiff({...plan,concurrency}), /COLLECTION_HDIFF_CONCURRENCY/);
  }
  await assert.rejects(runOfflineCollectionHdiff({ ...plan, planSHA256:'0'.repeat(64) }), /PLAN_DIGEST_CHANGED/);
  await assert.rejects(runOfflineCollectionHdiff({ ...plan, allowedRoots:[f.task] }), /TASK_OUTSIDE_LOCAL_STATE/);
  await assert.rejects(runOfflineCollectionHdiff(f.make('outside', [
    { ...f.create, original:{ ...f.original, path:'nested/../original.bin' } },
  ])), /INPUT_RELATIVE_PATH/);
  await assert.rejects(runOfflineCollectionHdiff(f.make('duplicates', [f.create, { ...f.create, id:'Base' }])),
    /OPERATION_INVALID/);
  for (const name of ['no-effects','outside','duplicates']) assert.equal(fs.existsSync(path.join(f.task, name)), false);
});

test('high-bit aliases of BSDIFF40 fail before native replay', {skip:!installed}, async t => {
  const f = fixture(t);
  const bytes = Buffer.alloc(32);
  bytes.write('BSDIFF40');
  bytes[0] |= 0x80;
  bytes.writeBigInt64LE(BigInt(f.next.length),24);
  fs.writeFileSync(path.join(f.task,'alias.diff'),bytes);
  const apply = {id:'alias', action:'apply', original:f.original, target:{sha256:sha(f.next),bytes:f.next.length},
    patch:{path:'alias.diff',sha256:sha(bytes)}};
  await assert.rejects(runOfflineCollectionHdiff(f.make('alias',[apply])), /COLLECTION_HDIFF_PATCH_FORMAT/);
  assert.deepEqual(fs.readdirSync(path.join(f.task,'alias')), [FAILURE_RECEIPT]);
});

test('installed stock WASI creates BSDIFF40 and applies exact bytes', { skip:!installed }, async t => {
  const f = fixture(t);
  const create = f.make('generated', [f.create]);
  const result = await runOfflineCollectionHdiff(create);
  assert.equal(result.appAsarSHA256, sha(fs.readFileSync('C:/Program Files/Vortex/resources/app.asar')));
  const patch = fs.readFileSync(path.join(f.task, 'generated/base.diff'));
  assert.equal(patch.subarray(0,8).toString(), 'BSDIFF40');
  assert.equal(result.operations[0].original.crc32, f.original.crc32);
  assert.equal(result.operations[0].patch.sha256, sha(patch));
  assert.equal(result.operations[0].postimage.sha256, sha(f.next));
  assert.equal(result.operations[0].nativeSizeValidatorPassed, true);
  assert.equal(result.nativeEffects, false);
  const apply = { id:'verify', action:'apply', original:f.original, target:{ sha256:sha(f.next), bytes:f.next.length },
    patch:{ path:'generated/base.diff', sha256:sha(patch) } };
  const replay = await runOfflineCollectionHdiff(f.make('replayed', [apply]));
  assert.equal(replay.operations[0].replaySHA256Matched, true);
  assert.deepEqual(fs.readFileSync(path.join(f.task, 'replayed/verify.patched')), f.next);
  assert.deepEqual(fs.readdirSync(path.join(f.task, 'generated')).sort(), ['NATIVE-HDIFF.json','base.diff']);
  const receipt = fs.readFileSync(path.join(f.task, 'replayed/NATIVE-HDIFF.json'));
  assert.deepEqual(JSON.parse(receipt), replay);
  assert.equal(verifiedHdiffReceiptSHA256(replay,receipt),sha(receipt));
  assert.throws(() => verifiedHdiffReceiptSHA256(replay,
    fs.readFileSync(path.join(f.task,'generated/NATIVE-HDIFF.json'))), /COLLECTION_HDIFF_RECEIPT_CHANGED/);
  await assert.rejects(runOfflineCollectionHdiff(create), { code:'EEXIST' });
  assert.equal(sha(fs.readFileSync(path.join(f.task, 'generated/base.diff'))), sha(patch));
  await assert.rejects(runOfflineCollectionHdiff(f.make('wrong-target', [
    { ...apply, target:{ sha256:sha(f.old), bytes:f.old.length } },
  ])), /PATCH_REPLAY_MISMATCH/);
  assert.deepEqual(fs.readdirSync(path.join(f.task, 'wrong-target')), [FAILURE_RECEIPT]);
  await assert.rejects(runOfflineCollectionHdiff(f.make('wrong-size', [
    { ...apply, target:{ ...apply.target, bytes:1 } },
  ])), /PATCH_HEADER/);
  assert.deepEqual(fs.readdirSync(path.join(f.task, 'wrong-size')), [FAILURE_RECEIPT]);
});

test('stock codec refuses the wrong original CRC, over-cap input and hardlink alias', { skip:!installed }, async t => {
  const f = fixture(t);
  await assert.rejects(runOfflineCollectionHdiff(f.make('wrong-crc', [
    { ...f.create, original:{ ...f.original, crc32:'00000000' } },
  ])), /ORIGINAL_PIN_CHANGED/);
  const oversized = Buffer.alloc(f.old.length);
  fs.writeFileSync(path.join(f.task, 'oversize.diff'), oversized);
  await assert.rejects(runOfflineCollectionHdiff(f.make('oversize', [
    { id:'oversized', action:'apply', original:f.original, target:{ sha256:sha(f.next), bytes:f.next.length },
      patch:{ path:'oversize.diff', sha256:sha(oversized) } },
  ])), /NATIVE_PATCH_CAP/);
  fs.linkSync(path.join(f.task, 'original.bin'), path.join(f.task, 'alias.bin'));
  await assert.rejects(runOfflineCollectionHdiff(f.make('hardlink', [f.create])), /FILE_UNSAFE_OR_TOO_LARGE/);
  for (const name of ['wrong-crc','oversize','hardlink'])
    assert.deepEqual(fs.readdirSync(path.join(f.task, name)), [FAILURE_RECEIPT]);
});

test('a later cap refusal retains completed outputs and a separate failure receipt', { skip:!installed }, async t => {
  const f = fixture(t);
  const oversized = Buffer.alloc(f.old.length);
  fs.writeFileSync(path.join(f.task, 'oversize.diff'), oversized);
  const plan = f.make('partial', [
    f.create,
    { id:'too-large', action:'apply', original:f.original, target:{ sha256:sha(f.next), bytes:f.next.length },
      patch:{ path:'oversize.diff', sha256:sha(oversized) } },
    { ...f.create, id:'never-started' },
  ]);
  await assert.rejects(runOfflineCollectionHdiff(plan), /NATIVE_PATCH_CAP/);
  const output = path.join(f.task, 'partial');
  assert.deepEqual(fs.readdirSync(output).sort(), [FAILURE_RECEIPT, 'base.diff']);
  const receiptPath = path.join(output, FAILURE_RECEIPT);
  const originalReceipt = fs.readFileSync(receiptPath);
  const failure = JSON.parse(originalReceipt);
  assert.equal(failure.schema, 'collection-hdiff-failure/1');
  assert.equal(failure.planSHA256, plan.planSHA256);
  assert.equal(failure.batchCompleted, false);
  assert.equal(failure.nativeEffects, false);
  assert.deepEqual(failure.failedOperation, {
    id:'too-large', action:'apply', originalBytes:f.old.length, targetBytes:f.next.length,
    patchBytes:oversized.length, nativeMaximumPatchBytes:1768, errorCode:'COLLECTION_HDIFF_NATIVE_PATCH_CAP',
  });
  assert.equal(failure.completedOperations.length, 1);
  assert.equal(failure.completedOperations[0].id, 'base');
  assert.equal(failure.completedOperations[0].patch.sha256, sha(fs.readFileSync(path.join(output, 'base.diff'))));
  await assert.rejects(runOfflineCollectionHdiff(plan), { code:'EEXIST' });
  assert.deepEqual(fs.readFileSync(receiptPath), originalReceipt);
});

test('paired workers finish in plan order and a failed first row never publishes its peer', {skip:!installed}, async t => {
  const f = fixture(t);
  const rows = ['z','y','x','w','v'].map(id => ({...f.create,id}));
  let peak = 0;
  const scratch = new Set();
  const make = fs.mkdtempSync, remove = fs.rmdirSync;
  t.mock.method(fs, 'mkdtempSync', (prefix, ...args) => {
    const dir = make(prefix, ...args);
    if (path.basename(prefix) === '.operation-') scratch.add(dir);
    peak = Math.max(peak, scratch.size);
    return dir;
  });
  t.mock.method(fs, 'rmdirSync', (dir, ...args) => {
    remove(dir, ...args);
    scratch.delete(dir);
  });
  const result = await runOfflineCollectionHdiff(f.make('parallel', rows));
  assert.equal(peak, 2);
  assert.equal(scratch.size, 0);
  assert.deepEqual(result.operations.map(row => row.id), rows.map(row => row.id));
  peak = 0;
  const serial = await runOfflineCollectionHdiff({...f.make('serial',rows), concurrency:1});
  assert.equal(peak, 1);
  assert.deepEqual(result.operations, serial.operations);

  const patch = fs.readFileSync(path.join(f.task, 'serial/z.diff'));
  const invalid = {id:'mismatch', action:'apply', original:f.original,
    target:{sha256:sha(f.old),bytes:f.next.length},patch:{path:'serial/z.diff',sha256:sha(patch)}};
  await assert.rejects(runOfflineCollectionHdiff(f.make('abort',[invalid,...rows])), /PATCH_REPLAY_MISMATCH/);
  assert.equal(scratch.size, 0);
  assert.deepEqual(fs.readdirSync(path.join(f.task,'abort')), [FAILURE_RECEIPT]);
  const failure = JSON.parse(fs.readFileSync(path.join(f.task,'abort', FAILURE_RECEIPT)));
  assert.equal(failure.failedOperation.id, 'mismatch');
  assert.deepEqual(failure.completedOperations, []);

  const dependent = {...invalid,id:'replay',target:{sha256:sha(f.next),bytes:f.next.length},
    patch:{...invalid.patch,path:'dependent/z.diff'}};
  peak = 0;
  const replay = await runOfflineCollectionHdiff(f.make('dependent',[rows[0],dependent]));
  assert.equal(peak, 1);
  assert.equal(replay.operations[1].replaySHA256Matched,true);

  // The oversized row reaches the second input check under the serial limit.
  // Stop there to avoid running a high-memory suffix sort as part of this test.
  peak = 0;
  const data = Buffer.alloc(8 * 1024 * 1024 + 1, 0x61);
  fs.writeFileSync(path.join(f.task, 'large.bin'), data);
  const large = {...f.create, id:'large',
    original:{path:'large.bin', sha256:sha(data), crc32:crc32(data).toString(16).toUpperCase().padStart(8,'0')},
    target:{...f.create.target, sha256:sha(f.old)}};
  await assert.rejects(runOfflineCollectionHdiff(f.make('oversize-serial',[rows[0],large])), /SECOND_INPUT_PIN_CHANGED/);
  assert.equal(peak, 1);
  assert.equal(scratch.size, 0);
  const held = JSON.parse(fs.readFileSync(path.join(f.task, 'oversize-serial', FAILURE_RECEIPT)));
  assert.equal(held.failedOperation.originalBytes, data.length);
  assert.deepEqual(held.completedOperations.map(row => row.id), ['z']);
});

test('paired timeout drains both WASI workers before reporting the earliest failure', {skip:!installed}, async t => {
  const f = fixture(t);
  const plan = f.make('timeout', ['first','second','third'].map(id => ({...f.create,id})));
  const terminated = [];
  const terminate = Worker.prototype.terminate;
  t.mock.method(Worker.prototype, 'terminate', async function () {
    await terminate.call(this);
    terminated.push(this.threadId);
  });
  t.mock.timers.enable({apis:['setTimeout']});
  const pending = runOfflineCollectionHdiff({...plan,timeoutMs:1000});
  // Advance both worker deadlines before the event loop can dispatch any exits.
  t.mock.timers.tick(1000);
  await assert.rejects(pending, /COLLECTION_HDIFF_NATIVE_TIMEOUT/);
  assert.deepEqual(terminated, [-1,-1]);
  const output = path.join(f.task,'timeout');
  assert.deepEqual(fs.readdirSync(output), [FAILURE_RECEIPT]);
  const held = JSON.parse(fs.readFileSync(path.join(output, FAILURE_RECEIPT)));
  assert.equal(held.failedOperation.id, 'first');
  assert.equal(held.failedOperation.errorCode, 'COLLECTION_HDIFF_NATIVE_TIMEOUT');
  assert.deepEqual(held.completedOperations, []);
});

test('CLI reports elapsed time separately from the durable patch receipt', {skip:!installed}, t => {
  const local = fileURLToPath(new URL('../../../local-state/',import.meta.url));
  const task = fixtures.fixtureDirectory(t,local,'hdiff-time-');
  const f = fixture(t);
  const input = f.make('measured',[f.create]);
  for (const leaf of ['original.bin','target.bin','measured.json'])
    fs.copyFileSync(path.join(f.task,leaf),path.join(task,leaf));
  const entry = fileURLToPath(new URL('./collection-hdiff.mjs',import.meta.url));
  const run = flag => spawnSync(process.execPath,[entry,'--plan',path.join(task,'measured.json'),
    '--sha256',input.planSHA256,flag],{encoding:'utf8',windowsHide:true,timeout:30000});
  assert.equal(run('--unknown').status,1);
  assert(!fs.existsSync(path.join(task,'measured')));
  const result = run('--report');
  assert.equal(result.status,0,result.stderr);
  assert(JSON.parse(result.stdout).report.elapsedMs >= 0);
  const receipt = JSON.parse(fs.readFileSync(path.join(task,'measured','NATIVE-HDIFF.json')));
  assert.equal(Object.hasOwn(receipt,'report'),false);
  assert.equal(receipt.operations[0].replaySHA256Matched,true);
});
