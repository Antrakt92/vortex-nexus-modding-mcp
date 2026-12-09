import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'url';
import { isDeepStrictEqual } from 'node:util';
import { generation, identity } from './immutable-records.mjs';
import strictJSON from './strict-json.cjs';
import { assertTrackedOwnerRoots } from './tracked-owner-host.mjs';

const maintainedLocalState = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../local-state');
const maxReceipt = 1024 ** 2;
const maxMember = 64 * 1024 ** 2;
const maxTotal = 256 * 1024 ** 2;
// Match checkedTrackedPatchSpec in the admitted Vortex renderer.
const maxNativePatchEntries = 64;
const maxNativeFileListEntries = 256;
const SHA = /^[a-f0-9]{64}$/;
const MD5 = /^[a-f0-9]{32}$/;
const CRC = /^[0-9A-F]{8}$/;
const require = (condition, code) => { if (!condition) throw Error('TRACKED_PATCHED_BIND_' + code); };
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const ordinaryAbsolute = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value;
const samePath = (left, right) => path.relative(left, right) === '';
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (object, fields) => plain(object) && Reflect.ownKeys(object).length === fields.length
  && fields.every(field => Object.hasOwn(object, field));
const positive = value => Number.isSafeInteger(value) && value > 0;
const packageKey = (modId, fileId) => `${modId}:${fileId}`;
const fileFields = ['path','bytes','sha256'];

function isWithin(parent, item) {
  const relative = path.relative(parent, item);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function memberPath(value) {
  if (typeof value !== 'string' || value.length > 512 || /[\\:<>?"|*~\x00-\x1f\x7f-\uffff]/.test(value)) return false;
  const parts = value.split('/');
  return parts.length <= 32 && parts.every(part => part.length > 0 && part.length <= 255
    && !/^ |[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(part));
}

async function observeDirectory(directory) {
  const stat = await fs.lstat(directory, {bigint:true});
  require(stat.isDirectory() && !stat.isSymbolicLink() && stat.ino > 0n
    && samePath(directory, await fs.realpath(directory)), 'UNSAFE_DIRECTORY');
  return identity(stat);
}

async function observeFile(file, limit) {
  const stat = await fs.lstat(file, {bigint:true});
  require(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.ino > 0n
    && stat.size <= BigInt(limit) && samePath(file, await fs.realpath(file)), 'UNSAFE_FILE');
  return stat;
}

async function readFile(file, limit, capture = false) {
  const before = await observeFile(file, limit);
  const expected = generation(before);
  const handle = await fs.open(file, 'r');
  try {
    require(generation(await handle.stat({bigint:true})) === expected, 'FILE_CHANGED');
    const bytes = Number(before.size);
    const buffer = Buffer.alloc(capture ? bytes : Math.min(bytes, 64 * 1024));
    const digest = createHash('sha256');
    for (let offset = 0; offset < bytes;) {
      const start = capture ? offset : 0;
      const {bytesRead} = await handle.read(buffer, start, Math.min(buffer.length - start, bytes - offset), offset);
      require(bytesRead > 0, 'FILE_CHANGED');
      digest.update(buffer.subarray(start, start + bytesRead));
      offset += bytesRead;
    }
    require(generation(await handle.stat({bigint:true})) === expected
      && generation(await observeFile(file, limit)) === expected, 'FILE_CHANGED');
    return {sha256:digest.digest('hex'),bytes,generation:expected,buffer:capture ? buffer : undefined};
  } finally { await handle.close(); }
}

function checkedFiles(files, receipt) {
  require(Array.isArray(files) && files.length > 0 && files.length <= 2048, 'FILE_INVENTORY');
  const folded = new Set(), parents = new Map(), directories = new Set();
  let total = 0;
  for (const [index,file] of files.entries()) {
    require(exact(file, receipt ? [...fileFields,'sourceRelative'] : fileFields)
      && memberPath(file.path) && matches(SHA,file.sha256)
      && Number.isSafeInteger(file.bytes) && file.bytes >= 0 && file.bytes <= maxMember
      && (!receipt || file.sourceRelative === 'member-' + String(index).padStart(4,'0')), 'FILE_ROW');
    const key = file.path.toLowerCase(), parts = file.path.split('/');
    require(!folded.has(key), 'FILE_ALIAS');
    folded.add(key);
    for (let count = 1; count <= parts.length; count++) {
      const exactPath = parts.slice(0,count).join('/'), prefix = exactPath.toLowerCase();
      require(!parents.has(prefix) || parents.get(prefix) === exactPath, 'FILE_ALIAS');
      parents.set(prefix, exactPath);
      if (count < parts.length) directories.add(prefix);
    }
    total += file.bytes;
  }
  require(total <= maxTotal && [...directories].every(parent => !folded.has(parent)), 'FILE_INVENTORY');
  return new Map(files.map(file => [file.path,file]));
}

function checkSpec(spec, files) {
  require(exact(spec,['patches','fileList']) && plain(spec.patches), 'SPEC');
  const patches = Object.entries(spec.patches);
  require(patches.length > 0 && patches.length <= maxNativePatchEntries
    && patches.length <= files.size && patches.every(([member,crc]) => files.has(member) && matches(CRC,crc))
    && Array.isArray(spec.fileList) && spec.fileList.length <= maxNativeFileListEntries
    && [0,files.size].includes(spec.fileList.length), 'SPEC');
  const listed = new Set();
  for (const entry of spec.fileList) {
    require(exact(entry,['path','md5']) && files.has(entry.path) && !listed.has(entry.path)
      && matches(MD5,entry.md5), 'SPEC');
    listed.add(entry.path);
  }
}

/** Verify approved compiled payload bytes. This helper reads files only. */
export async function bindTrackedPatchedPayload(input, {localStateRoot = maintainedLocalState} = {}) {
  const plan = structuredClone(input);
  require(plan?.schema === 'tracked-owner-patched-launch/1' && plan.approved === true
    && ordinaryAbsolute(localStateRoot) && ordinaryAbsolute(plan.patchedPayloadFile)
    && path.basename(plan.patchedPayloadFile) === 'PATCHED-PAYLOAD.json'
    && matches(SHA,plan.patchedPayloadSHA256) && Array.isArray(plan.rows)
    && plan.rows.length > 0 && plan.rows.length <= 8,'PLAN');
  const task = path.dirname(plan.patchedPayloadFile);
  require(samePath(path.dirname(task),localStateRoot)
    && [plan.game,plan.stage,plan.downloads].every(root => ordinaryAbsolute(root)
      && !isWithin(root,task) && !isWithin(task,root)), 'TASK_PATH');
  assertTrackedOwnerRoots(plan);
  const rootGeneration = await observeDirectory(localStateRoot);
  const taskGeneration = await observeDirectory(task);
  const observed = await readFile(plan.patchedPayloadFile,maxReceipt,true);
  require(observed.sha256 === plan.patchedPayloadSHA256, 'RECEIPT_SHA');
  let receipt;
  try { receipt = strictJSON.parseStrictJSON(observed.buffer,{maxBytes:maxReceipt,maxTokens:100000}); }
  catch { throw Error('TRACKED_PATCHED_BIND_RECEIPT_JSON'); }
  require(exact(receipt,['schema','evidenceSHA256','patchArchiveSHA256','nativeReplaySHA256','packages','nativeEffects'])
    && receipt.schema === 'tracked-owner-patched-payload/1' && receipt.nativeEffects === false
    && [receipt.evidenceSHA256,receipt.patchArchiveSHA256,receipt.nativeReplaySHA256].every(value => matches(SHA,value))
    && Array.isArray(receipt.packages) && receipt.packages.length === plan.rows.length, 'RECEIPT');
  const indexed = new Map(), modIds = new Set(), fileIds = new Set();
  for (const [index,pkg] of receipt.packages.entries()) {
    require(exact(pkg,['nexusModId','nexusFileId','version','archiveSHA256','archiveMD5','archiveBytes',
      'collectionInstallSpec','sourceRoot','files']) && positive(pkg.nexusModId) && positive(pkg.nexusFileId)
      && !modIds.has(pkg.nexusModId) && !fileIds.has(pkg.nexusFileId)
      && matches(/^[A-Za-z0-9.+_-]{1,64}$/,pkg.version) && matches(SHA,pkg.archiveSHA256) && matches(MD5,pkg.archiveMD5)
      && positive(pkg.archiveBytes) && pkg.archiveBytes <= maxMember
      && pkg.sourceRoot === path.join(task,'payload-'+index), 'PACKAGE');
    modIds.add(pkg.nexusModId); fileIds.add(pkg.nexusFileId);
    const files = checkedFiles(pkg.files,true);
    checkSpec(pkg.collectionInstallSpec,files);
    indexed.set(packageKey(pkg.nexusModId,pkg.nexusFileId),{pkg,files});
  }
  const joined = plan.rows.map(row => {
    const selection = row?.selection;
    require(positive(selection?.nexusModId) && positive(selection.nexusFileId), 'SELECTION');
    const key = packageKey(selection.nexusModId,selection.nexusFileId);
    const current = indexed.get(key);
    require(current && indexed.delete(key), 'SELECTION');
    const {pkg,files} = current;
    const reviewed = checkedFiles(row.files,false);
    checkSpec(row.collectionInstallSpec,reviewed);
    require(selection.version === pkg.version && selection.md5 === pkg.archiveMD5
      && selection.size === pkg.archiveBytes && row.archiveSHA256 === pkg.archiveSHA256
      && isDeepStrictEqual(row.collectionInstallSpec,pkg.collectionInstallSpec), 'PACKAGE_CHANGED');
    require(files.size === reviewed.size && [...files].every(([member,file]) => {
      const entry = reviewed.get(member);
      return entry?.bytes === file.bytes && entry.sha256 === file.sha256;
    }), 'FILES_CHANGED');
    return pkg;
  });
  const observations = [];
  for (const {sourceRoot,files} of joined) {
    const current = await observeDirectory(sourceRoot);
    const inventory = files.map(file => file.sourceRelative).sort();
    const verifyDirectory = async () => {
      require(await observeDirectory(sourceRoot) === current
        && isDeepStrictEqual((await fs.readdir(sourceRoot)).sort(),inventory), 'SOURCE_CHANGED');
    };
    await verifyDirectory();
    const sourcePins = [];
    for (const file of files) {
      const absolute = path.join(sourceRoot,file.sourceRelative);
      const verified = await readFile(absolute,file.bytes);
      require(verified.bytes === file.bytes && verified.sha256 === file.sha256, 'SOURCE_DIGEST');
      sourcePins.push({absolute,bytes:file.bytes,generation:verified.generation});
    }
    observations.push({verifyDirectory,sourcePins});
  }
  for (const {verifyDirectory,sourcePins} of observations) {
    await verifyDirectory();
    for (const pin of sourcePins)
      require(generation(await observeFile(pin.absolute,pin.bytes)) === pin.generation, 'SOURCE_CHANGED');
  }
  require(await observeDirectory(task) === taskGeneration
    && await observeDirectory(localStateRoot) === rootGeneration
    && generation(await observeFile(plan.patchedPayloadFile,maxReceipt)) === observed.generation, 'PROOF_CHANGED');
  assertTrackedOwnerRoots(plan);
  return joined.map(({sourceRoot,files}) => ({sourceRoot,files}));
}
