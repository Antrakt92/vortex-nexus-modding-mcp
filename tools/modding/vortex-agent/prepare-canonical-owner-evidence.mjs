#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32 } from 'node:zlib';
import { createImmutableRecordIO, generation } from './immutable-records.mjs';
import { COLLECTION_HDIFF_PROVENANCE, patchFitsNativeCap } from './collection-hdiff.mjs';
import strictJSON from './strict-json.cjs';
import ownZip from './own-zip.cjs';

const { LIMITS, inspectPlainCyberpunkZip, relativePayloadPath } = ownZip;
const MAX_JSON = 1024 * 1024;
const MAX_REVIEW = 4 * MAX_JSON;
const MAX_MEMBERS = 20;
const MAX_OPERATIONS = 512;
const SHA = /^[a-f0-9]{64}$/;
const MD5 = /^[a-f0-9]{32}$/i;
const CRC = /^[A-F0-9]{8}$/;
const TAG = /^[A-Za-z0-9_-]{1,200}$/;
const OPERATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const OWNER_ID = /^[^\x00-\x1f\x7f\\/<>:]{1,512}$/;
const DEFAULT_ROOTS = ['D:/Modding/Nexus/local-state', 'F:/GitHub/Nexus-Modding-Tools/local-state',
  fileURLToPath(new URL('../../../local-state/', import.meta.url))];
const io = createImmutableRecordIO({maxBytes:MAX_JSON,prefix:'CANONICAL_OWNER_EVIDENCE_RECORD_',
  maxTokens:1_000_000,maxDepth:64});

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const crc = bytes => crc32(bytes).toString(16).toUpperCase().padStart(8, '0');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const keys = (value, expected) => record(value) && Object.keys(value).length === expected.length
  && expected.every(key => Object.hasOwn(value,key));
const positive = value => Number.isSafeInteger(value) && value > 0;
const withinLimit = (value, limit) => Number.isSafeInteger(value) && value >= 0 && value <= limit;

function need(value, reason) {
  if (!value) throw Error('CANONICAL_OWNER_EVIDENCE_' + reason);
}

function inside(root, file) {
  const relative = path.relative(root,file);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function openInputs(task) {
  const pins = io.ancestry(task);
  need(pins && path.relative(task,fs.realpathSync(task)) === '', 'TASK_PATH_INVALID');
  const observed = new Map();
  function resolve(name) {
    relativePayloadPath(name);
    const file = path.resolve(task,...name.split('/'));
    need(inside(task,file), 'INPUT_OUTSIDE_TASK');
    return file;
  }
  function observe(file) {
    const stat = fs.lstatSync(file,{bigint:true});
    need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.ino !== 0n
      && path.relative(file,fs.realpathSync(file)) === '', 'INPUT_PATH_INVALID');
    return stat;
  }
  function read(file, limit, exactSize) {
    io.sameAncestry(task,pins);
    const before = observe(file), stamp = generation(before);
    need(before.size <= BigInt(limit) && (exactSize === undefined || before.size === BigInt(exactSize)),
      'INPUT_SIZE_DIFFERS');
    need(!observed.has(file) || observed.get(file) === stamp, 'INPUT_CHANGED');
    const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
      | (fs.constants.O_NONBLOCK ?? 0));
    try {
      need(generation(fs.fstatSync(fd,{bigint:true})) === stamp, 'INPUT_CHANGED');
      const buffer = Buffer.allocUnsafe(Number(before.size) + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const got = fs.readSync(fd,buffer,offset,buffer.length - offset,offset);
        if (got === 0) break;
        offset += got;
      }
      need(offset === Number(before.size) && generation(fs.fstatSync(fd,{bigint:true})) === stamp
        && generation(observe(file)) === stamp, 'INPUT_CHANGED');
      observed.set(file,stamp);
      return buffer.subarray(0,offset);
    } finally { fs.closeSync(fd); }
  }
  function readJSON(file, digest, maxBytes) {
    need(matches(digest,SHA), 'INPUT_SHA_REQUIRED');
    const bytes = read(file,maxBytes);
    need(sha(bytes) === digest, 'INPUT_SHA_DIFFERS');
    try { return strictJSON.parseStrictJSON(bytes,{maxBytes,maxTokens:1_000_000,maxDepth:64}); }
    catch { throw Error('CANONICAL_OWNER_EVIDENCE_INVALID_JSON'); }
  }
  function revalidate() {
    io.sameAncestry(task,pins);
    for (const [file,stamp] of observed) need(generation(observe(file)) === stamp,'INPUT_CHANGED');
  }
  return {resolve,read,readJSON,revalidate,pins};
}

function selectedMembers(review) {
  need(review?.schema === 'required-nexus-collection-review/1'
    && matches(review.candidateArchiveSHA256,SHA) && positive(review.candidateArchiveBytes)
    && matches(review.recipeSHA256,SHA) && review.stagedRootFiles?.['collection.json'] === review.recipeSHA256
    && Array.isArray(review.required) && review.required.length > 0 && review.required.length <= 512
    && Array.isArray(review.patches) && review.patches.length <= LIMITS.entries, 'REVIEW_INVALID');
  const byTag = new Map(), nexusFiles = new Set();
  for (const [index,row] of review.required.entries()) {
    need(keys(row,['index','tag','modId','fileId','originalSHA256','originalMD5','archiveBytes','fileList'])
      && row.index === index && matches(row.tag,TAG) && positive(row.modId) && positive(row.fileId)
      && matches(row.originalSHA256,SHA) && matches(row.originalMD5,MD5) && positive(row.archiveBytes)
      && Array.isArray(row.fileList) && row.fileList.length <= LIMITS.entries && !byTag.has(row.tag)
      && !nexusFiles.has(row.modId + ':' + row.fileId), 'REVIEW_MEMBER_INVALID');
    byTag.set(row.tag,row);
    nexusFiles.add(row.modId + ':' + row.fileId);
  }
  return byTag;
}

function payloadPath(file) {
  need(typeof file === 'string' && !file.includes('/\\') && !file.includes('\\/'), 'REVIEW_PATH_INVALID');
  return relativePayloadPath(file.replaceAll('\\','/'));
}

function checkFullFileList(member, zip) {
  need(member.fileList.length === zip.payloadFiles && member.fileList.length !== 0, 'FULL_REVIEW_FILE_LIST_REQUIRED');
  const seen = new Set();
  for (const row of member.fileList) {
    need(keys(row,['path','md5']) && matches(row.md5,MD5), 'REVIEW_FILE_LIST_INVALID');
    const file = payloadPath(row.path), folded = file.toLowerCase();
    need(!seen.has(folded) && zip.fileDigests[file]?.md5 === row.md5.toLowerCase(), 'REVIEW_FILE_LIST_DIFFERS');
    seen.add(folded);
  }
}

function patchReceipts(input) {
  const cache = new Map();
  return ref => {
    need(keys(ref,['path','sha256']) && matches(ref.sha256,SHA), 'REPLAY_RECEIPT_PIN_REQUIRED');
    const file = input.resolve(ref.path);
    if (cache.has(file)) {
      const saved = cache.get(file);
      need(saved.sha256 === ref.sha256, 'REPLAY_RECEIPT_PIN_DIFFERS');
      return saved;
    }
    const receipt = input.readJSON(file,ref.sha256,MAX_JSON);
    need(keys(receipt,['schema','planSHA256','appAsarSHA256','wasmSHA256','nativeEffects','operations'])
      && receipt.schema === 'collection-hdiff-result/1' && matches(receipt.planSHA256,SHA)
      && receipt.appAsarSHA256 === COLLECTION_HDIFF_PROVENANCE.appAsarSHA256
      && receipt.wasmSHA256 === COLLECTION_HDIFF_PROVENANCE.wasmSHA256 && receipt.nativeEffects === false
      && Array.isArray(receipt.operations) && receipt.operations.length > 0
      && receipt.operations.length <= MAX_OPERATIONS, 'REPLAY_RECEIPT_INVALID');
    const byId = new Map();
    for (const op of receipt.operations) {
      need(matches(op?.id,OPERATION_ID) && !byId.has(op.id.toLowerCase()), 'REPLAY_OPERATION_AMBIGUOUS');
      byId.set(op.id.toLowerCase(),op);
    }
    const saved = {file,sha256:ref.sha256,byId};
    cache.set(file,saved);
    return saved;
  };
}

function applyPostimages(member, review, planned, zip, input, getReceipt) {
  const approved = review.patches.filter(row => row?.tag === member.tag);
  need(Array.isArray(planned) && planned.length === approved.length, 'POSTIMAGE_COVERAGE_DIFFERS');
  const byPath = new Map(), files = {...zip.payload};
  let total = zip.expectedUncompressedBytes;
  for (const row of planned) {
    need(keys(row,['destination','receipt','operationId','postimage']) && matches(row.operationId,OPERATION_ID),
      'POSTIMAGE_PIN_INVALID');
    const file = payloadPath(row.destination);
    need(!byPath.has(file.toLowerCase()), 'POSTIMAGE_DUPLICATE');
    byPath.set(file.toLowerCase(),{file,row});
  }
  for (const patch of approved) {
    need(keys(patch,['tag','modId','fileId','destination','originalCRC32','assetPath','assetSHA256','targetSHA256'])
      && patch.modId === member.modId && patch.fileId === member.fileId && matches(patch.originalCRC32,CRC)
      && matches(patch.targetSHA256,SHA) && matches(patch.assetSHA256,SHA) && typeof patch.assetPath === 'string'
      && patch.assetPath.startsWith('patches/') && Object.hasOwn(review.stagedRootFiles,patch.assetPath)
      && review.stagedRootFiles[patch.assetPath] === patch.assetSHA256, 'REVIEW_PATCH_INVALID');
    const file = payloadPath(patch.destination), key = file.toLowerCase(), selection = byPath.get(key);
    need(selection?.file === file && patch.assetPath.endsWith('/' + file + '.diff')
      && Object.hasOwn(zip.fileDigests,file) && zip.fileDigests[file].crc32 === patch.originalCRC32,
    'REVIEW_PATCH_BOUNDARY_DIFFERS');
    byPath.delete(key);
    const {row} = selection, receipt = getReceipt(row.receipt);
    const op = receipt.byId.get(row.operationId.toLowerCase()), output = input.resolve(row.postimage);
    const original = op?.original, replayPatch = op?.patch, postimage = op?.postimage;
    need(op?.id === row.operationId && op.action === 'apply' && op.nativeSizeValidatorPassed === true
      && op.replaySHA256Matched === true && op.output === op.id + '.patched'
      && path.dirname(output) === path.dirname(receipt.file) && path.basename(output) === op.output
      && keys(original,['sha256','crc32','bytes']) && original.sha256 === zip.payload[file] && original.crc32 === patch.originalCRC32
      && original.bytes === zip.payloadSizes[file] && replayPatch?.sha256 === patch.assetSHA256
      && keys(replayPatch,['sha256','crc32','bytes']) && matches(replayPatch.crc32,CRC)
      && positive(replayPatch.bytes) && patchFitsNativeCap(original.bytes,replayPatch.bytes)
      && keys(postimage,['sha256','crc32','bytes']) && postimage.sha256 === patch.targetSHA256 && matches(postimage.crc32,CRC)
      && withinLimit(postimage.bytes,LIMITS.entryBytes), 'REPLAY_OPERATION_DIFFERS');
    const bytes = input.read(output,LIMITS.entryBytes,postimage.bytes);
    need(sha(bytes) === patch.targetSHA256 && crc(bytes) === postimage.crc32, 'POSTIMAGE_BYTES_DIFFER');
    files[file] = postimage.sha256;
    total += postimage.bytes - original.bytes;
  }
  need(byPath.size === 0 && total <= LIMITS.totalBytes, 'POSTIMAGE_COVERAGE_DIFFERS');
  return {files,patches:approved};
}

export function prepareCanonicalOwnerEvidence({planPath, planSHA256, approvedRoots = DEFAULT_ROOTS}) {
  need(typeof planPath === 'string' && path.isAbsolute(planPath) && path.extname(planPath) === '.json', 'PLAN_PATH_REQUIRED');
  const file = path.resolve(planPath), task = path.dirname(file);
  need(approvedRoots.some(root => inside(path.resolve(root),task)), 'TASK_OUTSIDE_LOCAL_STATE');
  const input = openInputs(task);
  const plan = input.readJSON(file,planSHA256,MAX_JSON);
  need(keys(plan,['schema','layout','review','members']) && plan.schema === 'collection-canonical-owner-plan/1'
    && plan.layout === 'cyberpunk-direct-zip/1' && keys(plan.review,['path','sha256'])
    && Array.isArray(plan.members) && plan.members.length > 0 && plan.members.length <= MAX_MEMBERS,
  'PLAN_INVALID');
  const review = input.readJSON(input.resolve(plan.review.path),plan.review.sha256,MAX_REVIEW);
  const approved = selectedMembers(review), getReceipt = patchReceipts(input);
  const tags = new Set(), owners = new Set(), archiveIds = new Set(), canonicalIds = new Set(), archives = new Set();
  let archiveBytes = 0, expandedBytes = 0, fileCount = 0;
  const reuseProof = plan.members.map(row => {
    need(keys(row,['tag','modId','archiveId','canonicalDownloadId','archive','patches']) && matches(row.tag,TAG)
      && [row.modId,row.archiveId,row.canonicalDownloadId].every(id => matches(id,OWNER_ID))
      && row.archiveId.toLowerCase() !== row.canonicalDownloadId.toLowerCase(), 'PLAN_MEMBER_INVALID');
    const member = approved.get(row.tag), archive = input.resolve(row.archive), ownerKey = row.modId.toLowerCase();
    const archiveKey = row.archiveId.toLowerCase(), canonicalKey = row.canonicalDownloadId.toLowerCase();
    need(member && path.extname(archive).toLowerCase() === '.zip' && !tags.has(row.tag) && !owners.has(ownerKey)
      && !archiveIds.has(archiveKey) && !archiveIds.has(canonicalKey) && !canonicalIds.has(archiveKey)
      && !canonicalIds.has(canonicalKey) && !archives.has(archive.toLowerCase()),
    'PLAN_MEMBER_AMBIGUOUS');
    tags.add(row.tag); owners.add(ownerKey); archiveIds.add(archiveKey); canonicalIds.add(canonicalKey);
    archives.add(archive.toLowerCase());
    archiveBytes += member.archiveBytes;
    need(archiveBytes <= LIMITS.totalBytes, 'ARCHIVE_BATCH_LIMIT');
    const bytes = input.read(archive,LIMITS.archiveBytes,member.archiveBytes);
    // Apply the archive pin before parsing attacker-controlled ZIP structures.
    need(sha(bytes) === member.originalSHA256, 'REVIEW_ARCHIVE_SHA_DIFFERS');
    const zip = inspectPlainCyberpunkZip(bytes);
    need(zip.md5 === member.originalMD5.toLowerCase(), 'REVIEW_ARCHIVE_MD5_DIFFERS');
    checkFullFileList(member,zip);
    expandedBytes += zip.expectedUncompressedBytes;
    fileCount += zip.payloadFiles;
    need(expandedBytes <= LIMITS.totalBytes && fileCount <= LIMITS.entries, 'FILE_BATCH_LIMIT');
    return {tag:row.tag,modId:row.modId,archiveId:row.archiveId,canonicalDownloadId:row.canonicalDownloadId,
      canonicalArchiveSHA256:zip.sha256,...applyPostimages(member,review,row.patches,zip,input,getReceipt)};
  });
  const evidence = {schema:'collection-historical-owner-evidence/1',sourceReviewSHA256:plan.review.sha256,
    exactCurrentSessionBindingVerified:false,activationPermitted:false,reuseProof};
  const bytes = Buffer.from(JSON.stringify(evidence,null,2) + '\n'), proofSHA256 = sha(bytes);
  const filename = 'canonical-owner-evidence-' + proofSHA256 + '.json', output = path.join(task,filename);
  input.revalidate();
  try { io.readJSON(output,undefined,bytes); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { io.publish(task,filename,bytes,input.pins,input.revalidate); }
    catch (publishError) {
      if (publishError.code !== 'EEXIST') throw publishError;
      input.revalidate();
      io.readJSON(output,undefined,bytes);
    }
  }
  input.revalidate();
  need(fs.lstatSync(output,{bigint:true}).nlink === 1n,'OUTPUT_ALIASED');
  return {status:'prepared',file:output,proofSHA256,sourceReviewSHA256:plan.review.sha256,
    evidenceCount:reuseProof.length,nativeEffects:false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [option,planPath,digestOption,planSHA256] = process.argv.slice(2);
    need(process.argv.length === 6 && option === '--plan' && digestOption === '--sha256','USAGE_PLAN_AND_SHA256');
    process.stdout.write(JSON.stringify(prepareCanonicalOwnerEvidence({planPath,planSHA256})) + '\n');
  } catch (error) {
    const message = /^[A-Z][A-Z0-9_]{1,100}$/.test(error?.message ?? '') ? error.message : 'CANONICAL_OWNER_EVIDENCE_REFUSED';
    process.stderr.write(JSON.stringify({error:message}) + '\n');
    process.exitCode = 1;
  }
}
