import {settleReviewReads} from './settle-review-reads.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import * as zlib from 'node:zlib';
import strictJSON from './strict-json.cjs';
import { createImmutableRecordIO } from './immutable-records.mjs';

// Official Vortex 2.11.0, upstream source 9c785f8ae3741def2421d6a1ed66cf52b1035414.
// 2.12.0 (a1de492abd5e1a6a93c3ff53fe042023e1537167) ships the identical WASM.
// bsdiff-worker.cjs wraps the WASI program. Only the pinned WASM runs here.
const HOST = Object.freeze({
  appAsar: 'C:/Program Files/Vortex/resources/app.asar',
  appAsarSHA256: '5b9e9d725775e1c7f507680fc89840cbad7e8a4c83e410b7be22ef66009c7e4d',
  wasmSHA256: '5b474e58a1f9c60aa2f0163ae626052734d3a259ce2c9be3fac9e472cc1dfb1e',
  wasmBytes: 509447,
});
export const COLLECTION_HDIFF_PROVENANCE = Object.freeze({
  appAsarSHA256:HOST.appAsarSHA256, wasmSHA256:HOST.wasmSHA256,
});
const reviewedContainers = new Set([HOST.appAsarSHA256,
  '3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a']);
export function reviewedCodec(container, wasm) {
  return reviewedContainers.has(container) && wasm === HOST.wasmSHA256;
}
const SHA = /^[a-f0-9]{64}$/;
const CRC = /^[A-F0-9]{8}$/;
const MAX_INPUT_BYTES = 2 ** 31;
const MAX_PLAN_BYTES = 1024 * 1024;
const MAX_ASAR_BYTES = 512 * 1024 * 1024;
const receiptIO = createImmutableRecordIO({ maxBytes:MAX_PLAN_BYTES, prefix:'COLLECTION_HDIFF_RECEIPT_' });
const IO_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const own = (value, key) => Object.hasOwn(value, key);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ordinaryName = name => typeof name === 'string'
  && /^[^\\/:\x00-\x1f\x7f*?"<>|]+$/.test(name) && !/[. ]$/.test(name)
  && /[^ ]/.test(name) && name !== '..' && name !== '.'
  && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i.test(name);
const operationId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value) && ordinaryName(value);

function need(condition, reason) {
  if (!condition) throw Error('COLLECTION_HDIFF_' + reason);
}

function failureCode(error) {
  return /^COLLECTION_HDIFF_[A-Z_0-9]+$/.test(error?.message)
    ? error.message : 'COLLECTION_HDIFF_INPUT_OR_IO_FAILURE';
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => own(value, key));
}

function contains(root, child) {
  const relative = path.relative(root, child);
  return relative !== '' && !path.isAbsolute(relative)
    && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function stableDirectory(directory) {
  const identity = [];
  for (let cursor = directory; ; cursor = path.dirname(cursor)) {
    const stat = fs.lstatSync(cursor, { bigint:true });
    need(stat.isDirectory() && !stat.isSymbolicLink() && stat.ino !== 0n, 'DIRECTORY_UNSAFE');
    identity.push([cursor, stat.dev, stat.ino]);
    if (path.dirname(cursor) === cursor) break;
  }
  need(path.relative(directory, fs.realpathSync.native(directory)) === '', 'DIRECTORY_UNSAFE');
  return () => {
    for (const [cursor, device, inode] of identity) {
      const current = fs.lstatSync(cursor, { bigint:true });
      need(current.isDirectory() && !current.isSymbolicLink() && current.dev === device && current.ino === inode,
        'DIRECTORY_CHANGED');
    }
    need(path.relative(directory, fs.realpathSync.native(directory)) === '', 'DIRECTORY_CHANGED');
  };
}

function fileStamp(stat) {
  return [stat.dev, stat.ino, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function consume(file, limit, consumeFd) {
  const revalidateParent = stableDirectory(path.dirname(file));
  function observe() {
    const stat = fs.lstatSync(file, { bigint:true });
    need(stat.isFile() && !stat.isSymbolicLink() && stat.ino !== 0n && stat.nlink === 1n
      && stat.size <= BigInt(limit) && path.relative(file, fs.realpathSync.native(file)) === '', 'FILE_UNSAFE_OR_TOO_LARGE');
    return stat;
  }
  const stat = observe();
  const stamp = fileStamp(stat);
  const fd = fs.openSync(file, IO_FLAGS);
  try {
    need(fileStamp(fs.fstatSync(fd,{ bigint:true })) === stamp, 'FILE_CHANGED');
    const result = consumeFd(fd, Number(stat.size));
    need(fileStamp(fs.fstatSync(fd,{ bigint:true })) === stamp && fileStamp(observe()) === stamp, 'FILE_CHANGED');
    revalidateParent();
    return result;
  } finally { fs.closeSync(fd); }
}

function readBounded(file, limit) {
  return consume(file, limit, (fd, size) => {
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const count = fs.readSync(fd, bytes, offset, size - offset, offset);
      need(count > 0, 'FILE_CHANGED');
      offset += count;
    }
    return bytes;
  });
}

function measure(file, destination, limit = MAX_INPUT_BYTES) {
  return consume(file, limit, (fd, size) => {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    const digest = createHash('sha256');
    const copy = destination === undefined ? undefined : fs.openSync(destination, 'wx', 0o600);
    let offset = 0;
    let crc = 0;
    try {
      while (offset < size) {
        const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
        need(count > 0, 'FILE_CHANGED');
        const chunk = buffer.subarray(0, count);
        digest.update(chunk);
        crc = zlib.crc32(chunk, crc);
        if (copy !== undefined) {
          for (let written = 0; written < count;) {
            const added = fs.writeSync(copy, chunk, written, count - written);
            need(added > 0, 'COPY_FAILED');
            written += added;
          }
        }
        offset += count;
      }
    } finally { if (copy !== undefined) fs.closeSync(copy); }
    return { sha256:digest.digest('hex'), crc32:crc.toString(16).toUpperCase().padStart(8, '0'), bytes:size };
  });
}

// Preserve Vortex's actual arithmetic and rejection predicate, including its rounding behavior.
export function patchFitsNativeCap(originalBytes, patchBytes) {
  return !(patchBytes - 130 > originalBytes * 0.2);
}

function verifyPatchHeader(filename, expectedBytes) {
  consume(filename, MAX_INPUT_BYTES, (fd, size) => {
    const header = Buffer.alloc(32);
    for (let offset = 0; offset < header.length;) {
      const count = fs.readSync(fd, header, offset, header.length - offset, offset);
      need(count > 0, 'PATCH_HEADER');
      offset += count;
    }
    need(header.subarray(0, 8).equals(Buffer.from('BSDIFF40')), 'PATCH_FORMAT');
    // BSDIFF40 encodes signed magnitudes. These three header fields are nonnegative.
    const control = header.readBigInt64LE(8);
    const difference = header.readBigInt64LE(16);
    const postimage = header.readBigInt64LE(24);
    need(control >= 0n && difference >= 0n && control + difference <= BigInt(size - header.length)
      && postimage === BigInt(expectedBytes), 'PATCH_HEADER');
  });
}

function codec(asar) {
  const archive = readBounded(path.resolve(asar), MAX_ASAR_BYTES);
  const appAsarSHA256 = hash(archive);
  need(reviewedContainers.has(appAsarSHA256), 'ASAR_NOT_REVIEWED');
  const headerSize = archive.readUInt32LE(12);
  const dataOffset = 8 + archive.readUInt32LE(4);
  need(headerSize > 0 && 16 + headerSize <= dataOffset && dataOffset < archive.length, 'ASAR_HEADER');
  const entry = JSON.parse(archive.subarray(16, 16 + headerSize)).files['hdiffz.wasm'];
  need(entry?.size === HOST.wasmBytes && entry.unpacked !== true && /^(0|[1-9]\d*)$/.test(entry.offset), 'WASM_NOT_REVIEWED');
  const start = dataOffset + Number(entry.offset);
  need(Number.isSafeInteger(start) && start >= dataOffset && start + entry.size <= archive.length, 'ASAR_MEMBER_RANGE');
  const wasm = archive.subarray(start, start + entry.size);
  need(reviewedCodec(appAsarSHA256, hash(wasm)), 'WASM_NOT_REVIEWED');
  const module = new WebAssembly.Module(wasm);
  need(WebAssembly.Module.imports(module).every(entry => entry.module === 'wasi_snapshot_preview1')
    && WebAssembly.Module.exports(module).some(entry => entry.name === '_start' && entry.kind === 'function'), 'WASM_INTERFACE');
  return {module, appAsarSHA256};
}

function safeInput(task, name) {
  need(typeof name === 'string' && name.length <= 2048 && name.split('/').every(ordinaryName), 'INPUT_RELATIVE_PATH');
  const filename = path.resolve(task, ...name.split('/'));
  need(contains(task, filename), 'INPUT_RELATIVE_PATH');
  return filename;
}

function validatePlan(plan, task) {
  need(exactKeys(plan, ['schema','output','operations']) && plan.schema === 'collection-hdiff-plan/1'
    && operationId(plan.output) && Array.isArray(plan.operations)
    && plan.operations.length >= 1 && plan.operations.length <= 512, 'PLAN_INVALID');
  const seen = new Set();
  return plan.operations.map(row => {
    const create = row?.action === 'create';
    need(exactKeys(row, create ? ['id','action','original','target'] : ['id','action','original','target','patch'])
      && (create || row.action === 'apply') && operationId(row.id) && !seen.has(row.id.toLowerCase()), 'OPERATION_INVALID');
    seen.add(row.id.toLowerCase());
    need(exactKeys(row.original, ['path','sha256','crc32']) && typeof row.original.sha256 === 'string'
      && SHA.test(row.original.sha256) && typeof row.original.crc32 === 'string' && CRC.test(row.original.crc32)
      && exactKeys(row.target, create ? ['path','sha256'] : ['sha256','bytes'])
      && typeof row.target.sha256 === 'string' && SHA.test(row.target.sha256)
      && (create || (Number.isSafeInteger(row.target.bytes) && row.target.bytes >= 0 && row.target.bytes <= MAX_INPUT_BYTES
        && exactKeys(row.patch, ['path','sha256']) && typeof row.patch.sha256 === 'string'
        && SHA.test(row.patch.sha256))), 'OPERATION_PINS');
    return { ...row, originalPath:safeInput(task, row.original.path),
      secondPath:safeInput(task, create ? row.target.path : row.patch.path) };
  });
}

// The worker gets only an isolated operation directory containing fixed private copies.
async function wasiWorker(module, directory, action, timeoutMs) {
  const worker = new Worker(new URL(import.meta.url), { workerData:{ module, directory, action }, stdout:true, stderr:true,
    resourceLimits:{ maxOldGenerationSizeMb:128 } });
  worker.stdout.resume();
  worker.stderr.resume();
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('COLLECTION_HDIFF_NATIVE_TIMEOUT')), timeoutMs);
      worker.once('exit', code => code === 0 ? resolve() : reject(Error('COLLECTION_HDIFF_NATIVE_FAILED')));
      worker.once('error', () => reject(Error('COLLECTION_HDIFF_NATIVE_FAILED')));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function invokeWorker({ module, directory, action }) {
  const { WASI } = await import('node:wasi');
  const create = action === 'create';
  need(create || action === 'apply', 'WORKER_ACTION');
  const flags = create ? ['-s','-BSD','-f'] : ['--patch','-s-8m','-f'];
  const files = create ? ['original','target','patch'] : ['original','patch','postimage'];
  const log = fs.openSync(path.join(directory, 'native.log'), 'wx', 0o600);
  try {
    const wasi = new WASI({ version:'preview1', args:['hdiffz', ...flags, ...files.map(name => '/work/' + name)],
      env:{}, preopens:{ '/work':directory }, stdout:log, stderr:log, returnOnExit:true });
    need(wasi.start(new WebAssembly.Instance(module, { wasi_snapshot_preview1:wasi.wasiImport })) === 0, 'NATIVE_FAILED');
  } finally {
    fs.closeSync(log);
    fs.unlinkSync(path.join(directory, 'native.log'));
  }
  parentPort.close();
}

function receiptBytes(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}

// Bind the exact bytes retained by the payload compiler to this run's result.
export function verifiedHdiffReceiptSHA256(result, bytes) {
  need(Buffer.isBuffer(bytes) && bytes.equals(receiptBytes(result)), 'RECEIPT_CHANGED');
  return hash(bytes);
}

function responseFile(output, name, value, revalidateOutput) {
  revalidateOutput();
  const ancestry = receiptIO.ancestry(output);
  const bytes = receiptBytes(value);
  receiptIO.publish(output, name, bytes, ancestry, revalidateOutput);
}

// A large input can consume most of a WASM instance's memory on its own.
// Probe without copying. Unknown sizes and references to prior outputs stay serial.
const PAIR_LIMIT = 8 * 1024 * 1024;
function canOverlap(row, output) {
  if (row.target.bytes > PAIR_LIMIT) return false;
  try {
    return [row.originalPath, row.secondPath].every(file =>
      !contains(output, file) && consume(file, PAIR_LIMIT, () => true));
  } catch { return false; }
}

async function processOperation({ row, output, revalidateOutput, module, timeoutMs, diagnostics, previous, paired }) {
  revalidateOutput();
  const directory = fs.mkdtempSync(path.join(output, '.operation-'));
  const revalidateDirectory = stableDirectory(directory);
  const created = new Set();
  function local(name) {
    revalidateDirectory();
    const file = path.join(directory, name);
    created.add(file);
    return file;
  }
  try {
    // Enforce the probe limit on open, before reading or copying either file.
    const inputLimit = paired ? PAIR_LIMIT : MAX_INPUT_BYTES;
    const original = measure(row.originalPath, local('original'), inputLimit);
    diagnostics.originalBytes = original.bytes;
    diagnostics.nativeMaximumPatchBytes = Math.floor(original.bytes * 0.2 + 130);
    need(original.sha256 === row.original.sha256 && original.crc32 === row.original.crc32, 'ORIGINAL_PIN_CHANGED');
    const create = row.action === 'create';
    const second = measure(row.secondPath, local(create ? 'target' : 'patch'), inputLimit);
    const expectedBytes = create ? second.bytes : row.target.bytes;
    diagnostics.targetBytes = expectedBytes;
    if (!create) diagnostics.patchBytes = second.bytes;
    need(second.sha256 === (create ? row.target.sha256 : row.patch.sha256), 'SECOND_INPUT_PIN_CHANGED');
    const patchPath = local('patch');
    if (create) await wasiWorker(module, directory, 'create', timeoutMs);
    const patch = create ? measure(patchPath) : second;
    diagnostics.patchBytes = patch.bytes;
    need(patch.bytes > 0 && patchFitsNativeCap(original.bytes, patch.bytes), 'NATIVE_PATCH_CAP');
    verifyPatchHeader(patchPath, expectedBytes);
    const postimagePath = local('postimage');
    await wasiWorker(module, directory, 'apply', timeoutMs);
    const postimage = measure(postimagePath);
    need(postimage.sha256 === row.target.sha256 && postimage.bytes === expectedBytes, 'PATCH_REPLAY_MISMATCH');
    // No export until the preceding operation has published and cleaned up.
    if (previous) await previous;
    revalidateOutput();
    revalidateDirectory();
    const filename = row.id + (create ? '.diff' : '.patched');
    const destination = path.join(output, filename);
    fs.copyFileSync(create ? patchPath : postimagePath, destination, fs.constants.COPYFILE_EXCL);
    need(measure(destination).sha256 === (create ? patch.sha256 : postimage.sha256), 'PUBLISHED_COPY_CHANGED');
    return { id:row.id, action:row.action, original, patch, postimage, output:filename,
      nativeSizeValidatorPassed:true, replaySHA256Matched:true };
  } finally {
    // Only remove this invocation's exclusive scratch leaves, never a caller's existing path.
    revalidateDirectory();
    created.add(path.join(directory, 'native.log'));
    for (const file of created) {
      const stat = fs.lstatSync(file, { throwIfNoEntry:false });
      if (!stat) continue;
      need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'SCRATCH_FILE_CHANGED');
      fs.unlinkSync(file);
    }
    fs.rmdirSync(directory);
  }
}

export async function runOfflineCollectionHdiff({ planPath, planSHA256,
  allowedRoots = ['D:/Modding/Nexus/local-state',
    'F:/GitHub/Nexus-Modding-Tools/local-state',
    fileURLToPath(new URL('../../../local-state/', import.meta.url))],
  appAsar = HOST.appAsar, timeoutMs = 120000, concurrency = 2 } = {}) {
  need(concurrency === 1 || concurrency === 2, 'CONCURRENCY');
  need(typeof planPath === 'string' && path.isAbsolute(planPath) && ordinaryName(path.basename(planPath))
    && typeof planSHA256 === 'string' && SHA.test(planSHA256) && typeof zlib.crc32 === 'function'
    && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 120000, 'INPUT_ARGUMENTS_OR_NODE_VERSION');
  const filename = path.resolve(planPath);
  const task = path.dirname(filename);
  need(allowedRoots.some(root => contains(path.resolve(root), task)), 'TASK_OUTSIDE_LOCAL_STATE');
  const revalidateTask = stableDirectory(task);
  const bytes = readBounded(filename, MAX_PLAN_BYTES);
  need(hash(bytes) === planSHA256, 'PLAN_DIGEST_CHANGED');
  const plan = strictJSON.parseStrictJSON(bytes, { maxBytes:MAX_PLAN_BYTES });
  const operations = validatePlan(plan, task);
  const {module, appAsarSHA256} = codec(appAsar);
  revalidateTask();
  const output = path.join(task, plan.output);
  fs.mkdirSync(output, { mode:0o700 });
  const revalidateOutput = stableDirectory(output);
  const evidence = { planSHA256, appAsarSHA256, wasmSHA256:HOST.wasmSHA256, nativeEffects:false };
  const results = [];
  for (let i = 0; i < operations.length;) {
    const paired = concurrency === 2 && i + 1 < operations.length
      && canOverlap(operations[i], output) && canOverlap(operations[i + 1], output);
    const jobs = [], diagnostics = [];
    for (const row of operations.slice(i, i + (paired ? 2 : 1))) {
      const details = { id:row.id, action:row.action, originalBytes:null, targetBytes:null,
        patchBytes:null, nativeMaximumPatchBytes:null };
      diagnostics.push(details);
      jobs.push(processOperation({row, output, revalidateOutput, module, timeoutMs,
        diagnostics:details, previous:jobs[0], paired}));
    }
    // Drain both workers before returning or emitting a failure receipt, even on timeout.
    const settled = await settleReviewReads(jobs);
    for (const [index, outcome] of settled.entries()) {
      if (outcome.status === 'fulfilled') {
        results.push(outcome.value);
        continue;
      }
      responseFile(output, 'NATIVE-HDIFF-FAILED.json', {
        schema:'collection-hdiff-failure/1', ...evidence, batchCompleted:false,
        failedOperation:{ ...diagnostics[index], errorCode:failureCode(outcome.reason) }, completedOperations:results,
      }, revalidateOutput);
      throw outcome.reason;
    }
    i += jobs.length;
  }
  const result = { schema:'collection-hdiff-result/1', ...evidence, operations:results };
  responseFile(output, 'NATIVE-HDIFF.json', result, revalidateOutput);
  return result;
}

if (!isMainThread) {
  await invokeWorker(workerData);
} else if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [option, planPath, digestOption, planSHA256, flag] = process.argv.slice(2);
    const started = performance.now();
    need((process.argv.length === 6 || (process.argv.length === 7 && flag === '--report')) && option === '--plan' && digestOption === '--sha256', 'USAGE_PLAN_AND_SHA256');
    const result = await runOfflineCollectionHdiff({ planPath, planSHA256 });
    console.log(JSON.stringify({ status:'completed', operations:result.operations.length, nativeEffects:false,
      ...(flag && {report:{elapsedMs:Math.round(performance.now()-started)}}) }));
  } catch (error) {
    console.error(failureCode(error));
    process.exitCode = 1;
  }
}
