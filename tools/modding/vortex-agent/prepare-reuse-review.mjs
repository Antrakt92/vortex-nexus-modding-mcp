#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { readStableInputFile } from './bridge.mjs';
import { createImmutableRecordIO, identity } from './immutable-records.mjs';
import { CONTEXT_KEYS } from './plan-contract.mjs';
import { createToolCaller, validateContext } from './session.mjs';
import downloadIdentity from './download-identity.cjs';
import paths from './paths.cjs';
import activation from './private-collection-activation.cjs';
import tracked from './collection-wizard-tracked.cjs';
import ownZip from './own-zip.cjs';
import receipts from './receipts.cjs';

const protocol = 'vortex-agent/1';
const maxMembers = 20;
const maxFiles = 4096;
const maxDifferences = 20;
const maxDiagnosticFiles = 128;
const maxDiagnosticEntries = maxFiles * 2;
const io = createImmutableRecordIO({
  maxBytes: 4 * 1024 * 1024, prefix: 'REUSE_PREPARE_RECORD_', maxTokens: 1_000_000, maxDepth: 64,
});
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requestId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, wanted) => object(value) && Object.keys(value).sort().join(',') === wanted.slice().sort().join(',');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const scopedContext = value => validateContext(Object.fromEntries(CONTEXT_KEYS.map(key => [key, value[key]])));

function need(ok, code) {
  if (!ok) throw Error(code);
}

function workspaceDefault() {
  return paths.absolute(process.env.NEXUS_RUNTIME_WORKSPACE ?? paths.workspace, 'NEXUS_RUNTIME_WORKSPACE');
}

function inside(parent, file) {
  const relative = path.relative(parent, file);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function ordinaryDirectory(dir, code) {
  const pins = io.ancestry(dir);
  need(pins && path.relative(dir, fs.realpathSync(dir)) === '', code);
  return pins;
}

async function loadProof(file, digestPin, approvedRoots) {
  need(typeof file === 'string' && path.isAbsolute(file) && digest(digestPin), 'REUSE_PREPARE_PROOF_PIN_REQUIRED');
  file = path.resolve(file);
  need(approvedRoots.some(root => inside(path.resolve(root), file)), 'REUSE_PREPARE_PROOF_OUTSIDE_SCRATCH');
  const dir = path.dirname(file), pins = ordinaryDirectory(dir, 'REUSE_PREPARE_PROOF_PATH_INVALID');
  const data = await readStableInputFile(file, { message:'REUSE_PREPARE_PROOF_FILE_INVALID' });
  need(sha(data) === digestPin, 'REUSE_PREPARE_PROOF_SHA_MISMATCH');
  const proof = io.readJSON(file, undefined, data);
  io.sameAncestry(dir, pins);
  need(keys(proof, ['schema','sourceReviewSHA256','exactCurrentSessionBindingVerified','activationPermitted','reuseProof'])
    && proof.schema === 'collection-historical-owner-evidence/1'
    && proof.exactCurrentSessionBindingVerified === false && proof.activationPermitted === false
    && Array.isArray(proof.reuseProof) && proof.reuseProof.length > 0 && proof.reuseProof.length <= maxMembers,
  'REUSE_PREPARE_PROOF_INVALID');
  return { proof, revalidate: () => { io.sameAncestry(dir, pins); io.readJSON(file, undefined, data); } };
}

async function readStart(call, original, receiptsDir, receiptsPins) {
  const read = await call('reconcile_operation', {requestId:original});
  const {attempt, completion} = read ?? {};
  need(read?.protocol === protocol && read.terminalOperationVerified === true
    && read.adapterTerminalReceiptObserved === true && read.incompleteCompletionObserved === false
    && read.failure === null && read.interlock === null && Array.isArray(read.receiptIssues) && read.receiptIssues.length === 0
    && attempt?.requestId === original && attempt.operation === 'start_reviewed_private_collection'
    && receipts.validAttempt(attempt) && receipts.validCompletion(completion, attempt), 'REUSE_PREPARE_START_UNVERIFIED');
  io.sameAncestry(receiptsDir, receiptsPins);
  for (const [phase, record] of Object.entries({attempt, completion})) {
    const local = io.readJSON(path.join(receiptsDir, original + '.' + phase + '.json'));
    need(isDeepStrictEqual(local, record), 'REUSE_PREPARE_RUNTIME_RECEIPT_MISMATCH');
  }
  io.sameAncestry(receiptsDir, receiptsPins);
  return {attempt, completion};
}

async function observeActive(call, start) {
  const health = await call('health');
  need(health?.protocol === protocol, 'REUSE_PREPARE_WRONG_PROTOCOL');
  const context = scopedContext(health), original = scopedContext(start.attempt.parameters);
  need(isDeepStrictEqual(context, original), 'REUSE_PREPARE_CONTEXT_CHANGED');
  const {gameId, profileId} = context;
  const {modId, downloadId, sessionId, requestId:originalId, requiredCount} = start.completion;
  const diagnosis = await call('diagnose_collection_install', {gameId,profileId,collectionModId:modId,limit:maxMembers});
  const review = diagnosis?.privateReview;
  const counts = diagnosis?.collectionSession?.counters;
  need(diagnosis?.status === 'observed' && diagnosis.gameId === gameId && diagnosis.profileId === profileId
    && diagnosis.nativeEffects === false && diagnosis.collectionModId === modId && diagnosis.sessionId === sessionId
    && diagnosis.dialogQueue?.count === 0 && diagnosis.collectionSession?.present === true
    && diagnosis.collectionSession?.stalled === false && review?.startRequestId === originalId
    && review.postprocessVerified === true && counts?.totalRequired === requiredCount
    && counts.installedCount === requiredCount && counts.totalOptional === 0
    && counts.failedCount === 0 && counts.ignoredCount === 0, 'REUSE_PREPARE_SESSION_NOT_SETTLED');
  need(review.archiveMismatchesTruncated === false && Array.isArray(review.archiveMismatches)
    && review.archiveMismatchCount === review.archiveMismatches.length
    && review.archiveMismatchCount > 0 && review.archiveMismatchCount <= maxMembers, 'REUSE_PREPARE_MISMATCHES_UNAVAILABLE');
  const mismatchRows = review.archiveMismatches;
  const metadata = await call('read_collection_release_state', {gameId, profileId});
  const mods = metadata?.raw?.mods, downloads = metadata?.raw?.downloads;
  need(metadata?.gameId === gameId && metadata.profileId === profileId && metadata.nativeEffects === false
    && Array.isArray(mods) && Array.isArray(downloads), 'REUSE_PREPARE_OWNER_STATE_UNAVAILABLE');
  const index = new Map(mods.map(row => [row?.id, row]));
  const downloadsById = new Map(downloads.map(row => [row?.id, row]));
  const root = index.get(modId), rootDownload = downloadsById.get(downloadId);
  need(index.size === mods.length && downloadsById.size === downloads.length && root?.type === 'collection'
    && root.enabled === true && root.state === 'installed' && root.archiveId === downloadId
    && rootDownload?.state === 'finished' && digest(root.recordSHA256) && digest(rootDownload.recordSHA256),
  'REUSE_PREPARE_OWNER_STATE_CHANGED');
  const owners = mismatchRows.map(row => {
    const owner = index.get(row?.installedModId), selected = downloadsById.get(row?.expectedArchiveId);
    need(keys(row, ['tag','installedModId','expectedArchiveId','actualArchiveId'])
      && typeof row.tag === 'string' && row.expectedArchiveId !== row.actualArchiveId
      && [row.installedModId,row.expectedArchiveId,row.actualArchiveId].every(downloadIdentity.validDownloadId)
      && owner?.enabled === true && owner.state === 'installed' && owner.type !== 'collection' && owner.archiveId === row.actualArchiveId
      && digest(owner.recordSHA256) && selected?.state === 'finished' && digest(selected.recordSHA256),
    'REUSE_PREPARE_OWNER_STATE_CHANGED');
    return {row, owner, selected};
  });
  return {context, owners, root, rootDownload};
}

function unexpectedInventory(stagingPath, owners, byTag) {
  const rows = [];
  let scanned = 0;
  for (const {row, owner} of owners) {
    const tag = row.tag;
    const installationPath = owner.installationPath;
    const seen = [];
    try {
      need(typeof installationPath === 'string' && !/[\\/]/.test(installationPath), 'REUSE_PREPARE_OWNER_PATH_INVALID');
      ownZip.relativePayloadPath(installationPath.replace(/[!#&'()—+,]/g, 'x'));
      const ownerDir = path.resolve(stagingPath, installationPath);
      const ownerPins = ordinaryDirectory(ownerDir, 'REUSE_PREPARE_OWNER_PATH_INVALID');
      const expected = byTag.get(tag);
      const directories = new Set();
      for (const name of Object.keys(expected)) {
        const parts = name.split('/');
        for (let index = 1; index < parts.length; index++) directories.add(parts.slice(0,index).join('/'));
      }
      const pending = [''];
      while (pending.length && scanned < maxDiagnosticEntries && rows.length + seen.length < maxDifferences) {
        const relative = pending.pop(), dir = path.join(ownerDir, relative);
        const pins = ordinaryDirectory(dir, 'REUSE_PREPARE_OWNER_PATH_INVALID');
        const handle = fs.opendirSync(dir);
        try {
          io.sameAncestry(dir, pins);
          let entry;
          while (scanned < maxDiagnosticEntries && rows.length + seen.length < maxDifferences
            && (entry = handle.readSync()) !== null) {
            scanned++;
            const name = entry.name;
            need(typeof name === 'string' && name !== '.' && name !== '..' && name.length <= 255
              && !/[\\/:\x00-\x1f\x7f]/.test(name), 'REUSE_PREPARE_OWNER_ENTRY_INVALID');
            const file = relative ? relative + '/' + name : name;
            if (entry.isDirectory() && directories.has(file)) pending.push(file);
            else if (!entry.isFile() || !Object.hasOwn(expected, file)) {
              const reason = entry.isSymbolicLink() ? 'unexpected_link' : entry.isDirectory() ? 'unexpected_directory' : 'unexpected';
              seen.push({tag,file,reason});
            }
          }
        } finally { handle.closeSync(); }
        io.sameAncestry(dir, pins);
      }
      io.sameAncestry(ownerDir, ownerPins);
      rows.push(...seen);
    } catch {
      rows.push({tag,file:null,reason:'inventory_unreadable'});
    }
    if (scanned >= maxDiagnosticEntries || rows.length >= maxDifferences)
      return {rows, limitReached:true, inventoryChanged:true};
  }
  return {rows, limitReached:false, inventoryChanged:true};
}

// Diagnostic rows never take the place of the complete stock-staging verifier.
async function boundedDifferences(stagingPath, owners, amendment, code) {
  const byTag = new Map(amendment.reusedOwners.map(row => [row.tag, row.files]));
  if (code === 'COLLECTION_WIZARD_PRIVATE_STAGED_INVENTORY_CHANGED') return unexpectedInventory(stagingPath, owners, byTag);
  const rows = [];
  let scanned = 0;
  for (const {row, owner} of owners) {
    for (const [name, hash] of Object.entries(byTag.get(row.tag))) {
      if (scanned++ >= maxDiagnosticFiles) return {rows, limitReached:true};
      try { await tracked.proveStagedReview(stagingPath, owner.installationPath, {stagedRootFiles:{[name]:hash}}); }
      catch (error) {
        rows.push({tag:row.tag, file:name, reason:error.code === 'ENOENT' ? 'missing' : 'different_or_unreadable'});
        if (rows.length === maxDifferences) return {rows, limitReached:true};
      }
    }
  }
  return {rows, limitReached:false};
}

function amendmentFrom(original, evidence, observed) {
  const byTag = new Map(observed.owners.map(row => [row.row.tag, row.row]));
  const required = new Map(original.required.map(row => [row.tag, row]));
  const old = original.reusedOwners ?? [];
  need(Array.isArray(old) && required.size === original.required.length && byTag.size === observed.owners.length
    && old.every(row => object(row) && typeof row.modId === 'string' && object(row.files))
    && old.length + evidence.length <= maxMembers && evidence.length === byTag.size,
  'REUSE_PREPARE_PROOF_COVERAGE_DIFFERS');
  const usedTags = new Set(old.map(row => row?.tag));
  const usedOwners = new Set(old.map(row => row?.modId.toLowerCase()));
  const additions = [];
  let totalFiles = old.reduce((total,row) => total + Object.keys(row.files).length, 0);
  for (const item of evidence) {
    const mismatch = byTag.get(item?.tag), pin = required.get(item?.tag);
    need(keys(item, ['tag','modId','archiveId','canonicalDownloadId','canonicalArchiveSHA256','files','patches'])
      && mismatch && pin && !usedTags.has(item.tag) && typeof item.modId === 'string'
      && !usedOwners.has(item.modId.toLowerCase())
      && mismatch.installedModId === item.modId && mismatch.actualArchiveId === item.archiveId
      && mismatch.expectedArchiveId === item.canonicalDownloadId && digest(item.canonicalArchiveSHA256)
      && pin.originalSHA256 === item.canonicalArchiveSHA256 && object(item.files),
    'REUSE_PREPARE_CANONICAL_OWNER_DIFFERS');
    const files = Object.entries(item.files), names = new Set();
    totalFiles += files.length;
    need(files.length > 0 && totalFiles <= maxFiles, 'REUSE_PREPARE_FILES_LIMIT');
    for (const [file, hash] of files) {
      // Reuse the stock path grammar and ensure aliases cannot enter the map.
      ownZip.relativePayloadPath(file.replace(/[!#&'()—]/g, 'x'));
      need(digest(hash) && !names.has(file.toLowerCase()), 'REUSE_PREPARE_CANONICAL_FILES_INVALID');
      names.add(file.toLowerCase());
    }
    const patches = original.patches.filter(row => row.tag === item.tag);
    need(isDeepStrictEqual(item.patches, patches)
      && patches.every(row => Object.hasOwn(item.files, row.destination.replaceAll('\\', '/'))
        && item.files[row.destination.replaceAll('\\', '/')] === row.targetSHA256), 'REUSE_PREPARE_PATCH_POSTIMAGE_DIFFERS');
    usedTags.add(item.tag);
    usedOwners.add(item.modId.toLowerCase());
    additions.push({tag:item.tag, modId:item.modId, archiveId:item.archiveId, files:item.files});
  }
  return {...original, reusedOwners:[...old, ...additions]};
}

export async function prepareReuseReview({proofFile, proofSHA256, startRequestId, call = createToolCaller(),
    workspace = workspaceDefault(), approvedRoots = [
      path.join(paths.sourceWorkspace,'local-state'), path.join(workspace,'local-state'),
      'D:/Modding/Nexus/local-state', 'F:/GitHub/Nexus-Modding-Tools/local-state',
    ]}) {
  need(requestId(startRequestId), 'REUSE_PREPARE_START_ID_REQUIRED');
  const source = await loadProof(proofFile, proofSHA256, approvedRoots);
  const build = path.join(workspace, 'local-state', 'vortex-agent-build');
  const reviewDir = path.join(build, 'collection-review'), receiptsDir = path.join(build, 'receipts');
  const reviewPins = ordinaryDirectory(reviewDir, 'REUSE_PREPARE_RUNTIME_PATH_INVALID');
  const receiptsPins = ordinaryDirectory(receiptsDir, 'REUSE_PREPARE_RUNTIME_PATH_INVALID');
  const start = await readStart(call, startRequestId, receiptsDir, receiptsPins);
  const reviewSHA256 = start.completion.trackedReviewSHA256;
  need(source.proof.sourceReviewSHA256 === reviewSHA256, 'REUSE_PREPARE_SOURCE_REVIEW_DIFFERS');
  const original = tracked.readTrackedReview(reviewDir, reviewSHA256);
  const before = await observeActive(call, start);
  const {stagingPath, filesystemIds} = before.context;
  const stagePins = ordinaryDirectory(stagingPath, 'REUSE_PREPARE_STAGING_PATH_INVALID');
  need(identity(fs.lstatSync(stagingPath,{bigint:true})) === filesystemIds.stagingPath,
    'REUSE_PREPARE_STAGING_ID_DIFFERS');
  const amendment = amendmentFrom(original, source.proof.reuseProof, before);
  const processed = new Set(before.owners.map(item => item.row.tag));
  const newRows = {...amendment, reusedOwners:amendment.reusedOwners.filter(row => processed.has(row.tag))};
  let owners = Object.fromEntries(before.owners.map(item => [item.owner.id, item.owner]));
  let physical;
  try { physical = await activation.provePrivateReusedOwners(stagingPath, newRows, () => owners); }
  catch (error) {
    const code = /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '') ? error.message : 'REUSE_PREPARE_STAGING_PROOF_FAILED';
    const differences = await boundedDifferences(stagingPath, before.owners, amendment, code);
    return {status:'staged_tree_differs', code, differences, nativeEffects:false};
  }
  const after = await observeActive(call, start);
  need(isDeepStrictEqual(before, after)
    && isDeepStrictEqual(start, await readStart(call, startRequestId, receiptsDir, receiptsPins)),
  'REUSE_PREPARE_SESSION_OR_OWNER_CHANGED');
  owners = Object.fromEntries(after.owners.map(item => [item.owner.id, item.owner]));
  const verify = () => {
    io.sameAncestry(reviewDir, reviewPins);
    io.sameAncestry(stagingPath, stagePins);
    source.revalidate();
    need(isDeepStrictEqual(original, tracked.readTrackedReview(reviewDir, reviewSHA256)),
      'REUSE_PREPARE_SOURCE_REVIEW_DIFFERS');
    physical.revalidate();
  };
  const bytes = Buffer.from(JSON.stringify(amendment, null, 2) + '\n');
  const reuseReviewSHA256 = sha(bytes), filename = reuseReviewSHA256 + '.json';
  const file = path.join(reviewDir, filename);
  verify();
  try { io.readJSON(file, undefined, bytes); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { io.publish(reviewDir, filename, bytes, reviewPins, verify); }
    catch (publishError) {
      if (publishError.code !== 'EEXIST') throw publishError;
      verify();
      io.readJSON(file, undefined, bytes);
    }
  }
  return {status:'prepared', file, reuseReviewSHA256, trackedReviewSHA256:reviewSHA256, startRequestId,
    sessionId:start.completion.sessionId, reusedOwnerCount:newRows.reusedOwners.length, nativeEffects:false};
}

async function main(args) {
  const flags = ['--proof','--proof-sha256','--start-request-id'];
  need(args.length === 2 * flags.length && flags.every((flag,index) => args[index * 2] === flag),
    'USAGE_PREPARE_REUSE_REVIEW_PROOF_SHA256_START_REQUEST_ID');
  return prepareReuseReview({proofFile:args[1],proofSHA256:args[3],startRequestId:args[5]});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result));
    if (result.status !== 'prepared') process.exitCode = 1;
  }).catch(error => {
    console.error(JSON.stringify({error:/^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '')
      ? error.message : 'REUSE_PREPARE_REFUSED'}));
    process.exitCode = 1;
  });
}
