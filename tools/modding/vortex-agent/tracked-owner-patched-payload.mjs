import {settleReviewReads} from './settle-review-reads.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reviewedCodec, runOfflineCollectionHdiff, verifiedHdiffReceiptSHA256 } from './collection-hdiff.mjs';
import { generation, identity } from './immutable-records.mjs';
import ownZip from './own-zip.cjs';
import strictJSON from './strict-json.cjs';
import { withTrackedNativePayload, withReviewedArchive212 } from './tracked-native-payload.mjs';

const SHA = /^[a-f0-9]{64}$/;
const MD5 = /^[a-f0-9]{32}$/;
const CRC = /^[A-F0-9]{8}$/;
const maxFile = 64 * 1024 ** 2;
// Match checkedTrackedPatchSpec in the admitted Vortex renderer.
const maxNativePatchEntries = 64;
const maxNativeFileListEntries = 256;
const localState = fileURLToPath(new URL('../../../local-state/', import.meta.url));
const digest = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex');
const need = (valid, error) => { if (!valid) throw Error('TRACKED_PATCHED_' + error); };
const whole = value => Number.isSafeInteger(value) && value >= 0;
const pinned = (pattern, value) => typeof value === 'string' && pattern.test(value);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, fields) => {
  const keys = fields.split(' ');
  return plainObject(value) && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value,key));
};
const memberPath = value => typeof value === 'string' && value.length <= 512
  && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..' && !/[\\:\x00-\x1f]/.test(part));
const absolute = file => typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file;
const parse = data => strictJSON.parseStrictJSON(data, { maxBytes:1024 * 1024, maxTokens:100000 });

/** Separate offline evidence contract. This input cannot approve launch/1 or register a mod. */
export function validatePatchedOwnerEvidence(review) {
  need(exact(review,'schema reviewSHA256 proofScope nativeEffects packages')
    && review.schema === 'ptn-native-patch-review-input/1' && review.proofScope === 'offline-review-only'
    && review.nativeEffects === false && pinned(SHA,review.reviewSHA256)
    && Array.isArray(review.packages) && review.packages.length > 0 && review.packages.length <= 8,'EVIDENCE');
  const modIds = new Set(), fileIds = new Set(), archiveNames = new Set(), assets = new Set();
  for (const pkg of review.packages) {
    need(exact(pkg,'nexusModId nexusFileId version canonicalArchive archiveSHA256 archiveMD5 archiveBytes originalAndFinalFullTree binaryPatches collectionInstallSpec')
      && whole(pkg.nexusModId) && pkg.nexusModId > 0 && whole(pkg.nexusFileId) && pkg.nexusFileId > 0
      && pinned(/^[A-Za-z0-9.+_-]{1,64}$/,pkg.version) && absolute(pkg.canonicalArchive)
      && /\.(?:zip|rar|7z)$/i.test(pkg.canonicalArchive) && pinned(SHA,pkg.archiveSHA256) && pinned(MD5,pkg.archiveMD5)
      && whole(pkg.archiveBytes) && pkg.archiveBytes > 0 && pkg.archiveBytes <= maxFile
      && Array.isArray(pkg.originalAndFinalFullTree) && pkg.originalAndFinalFullTree.length > 0
      && pkg.originalAndFinalFullTree.length <= 2048 && Array.isArray(pkg.binaryPatches)
      && pkg.binaryPatches.length > 0 && pkg.binaryPatches.length <= maxNativePatchEntries
      && pkg.binaryPatches.length <= pkg.originalAndFinalFullTree.length,'PACKAGE');
    const archiveName = pkg.canonicalArchive.toLowerCase();
    need(!modIds.has(pkg.nexusModId) && !fileIds.has(pkg.nexusFileId) && !archiveNames.has(archiveName),'PACKAGE_DUPLICATE');
    modIds.add(pkg.nexusModId);
    fileIds.add(pkg.nexusFileId);
    archiveNames.add(archiveName);
    const members = new Map(), patched = new Map(), directories = new Map();
    let total = 0;
    for (const file of pkg.originalAndFinalFullTree) {
      need(exact(file,'path originalSHA256 originalBytes expectedSHA256') && memberPath(file.path)
        && pinned(SHA,file.originalSHA256) && pinned(SHA,file.expectedSHA256)
        && whole(file.originalBytes) && file.originalBytes <= maxFile && !members.has(file.path.toLowerCase()),'TREE');
      total += file.originalBytes;
      const leaf = file.path.toLowerCase(), segments = file.path.split('/');
      need(!directories.has(leaf),'TREE_ALIAS');
      for (let count=1;count<segments.length;count++) {
        const directory = segments.slice(0,count).join('/'), key = directory.toLowerCase();
        need(!members.has(key) && (!directories.has(key) || directories.get(key) === directory),'TREE_ALIAS');
        directories.set(key,directory);
      }
      members.set(leaf,file);
    }
    need(total <= 256 * 1024 ** 2,'TREE_LIMIT');
    for (const delta of pkg.binaryPatches) {
      need(exact(delta,'tag modId fileId destination originalCRC32 assetPath assetSHA256 targetSHA256 originalSHA256 originalBytes postimageBytes nativeReplayReport nativeReplayReportSHA256')
        && pinned(/^[A-Za-z0-9_-]{1,128}$/,delta.tag) && delta.modId === pkg.nexusModId && delta.fileId === pkg.nexusFileId
        && memberPath(delta.destination) && memberPath(delta.assetPath) && /^patches\/.+\.diff$/.test(delta.assetPath)
        && pinned(CRC,delta.originalCRC32) && pinned(SHA,delta.assetSHA256) && pinned(SHA,delta.targetSHA256)
        && whole(delta.postimageBytes) && delta.postimageBytes <= maxFile && absolute(delta.nativeReplayReport)
        && pinned(SHA,delta.nativeReplayReportSHA256),'DELTA');
      const key = delta.destination.toLowerCase(), asset = delta.assetPath.toLowerCase(), file = members.get(key);
      need(!patched.has(key) && !assets.has(asset) && file?.path === delta.destination
        && delta.originalSHA256 === file.originalSHA256 && delta.originalBytes === file.originalBytes
        && delta.targetSHA256 === file.expectedSHA256,'DELTA_TREE');
      patched.set(key,delta);
      assets.add(asset);
    }
    need([...members].every(([key,file]) => patched.has(key) || file.expectedSHA256 === file.originalSHA256),'UNLISTED_CHANGE');
    const finalSize = [...members].reduce((size,[key,file]) => size+(patched.get(key)?.postimageBytes ?? file.originalBytes),0);
    need(finalSize <= 256 * 1024 ** 2,'TREE_LIMIT');
    const spec = pkg.collectionInstallSpec;
    need(exact(spec,'patches fileList') && plainObject(spec.patches)
      && Object.keys(spec.patches).length === patched.size
      && [...patched.values()].every(delta => Object.hasOwn(spec.patches,delta.destination)
        && spec.patches[delta.destination] === delta.originalCRC32)
      && Array.isArray(spec.fileList) && spec.fileList.length <= maxNativeFileListEntries
      && (spec.fileList.length === 0 || spec.fileList.length === members.size),'NATIVE_SPEC');
    const listed = new Set();
    for (const file of spec.fileList) {
      need(exact(file,'path md5') && memberPath(file.path) && pinned(MD5,file.md5)
        && members.get(file.path.toLowerCase())?.path === file.path && !listed.has(file.path),'NATIVE_FILE_LIST');
      listed.add(file.path);
    }
  }
  return review;
}

async function ordinaryFile(file, limit) {
  need(absolute(file),'PATH');
  const before = await fs.lstat(file,{bigint:true});
  need(before.isFile() && before.ino > 0n && before.nlink === 1n && before.size <= BigInt(limit)
    && path.relative(await fs.realpath(file),file) === '','FILE');
  const fd = await fs.open(file,'r');
  const pin = generation(before);
  try {
    need(generation(await fd.stat({bigint:true})) === pin,'FILE_CHANGED');
    const data = Buffer.alloc(Number(before.size));
    for (let offset=0;offset<data.length;) {
      const {bytesRead} = await fd.read(data,offset,data.length-offset,offset);
      need(bytesRead > 0,'FILE_CHANGED');
      offset += bytesRead;
    }
    need(generation(await fd.stat({bigint:true})) === pin && generation(await fs.lstat(file,{bigint:true})) === pin
      && path.relative(await fs.realpath(file),file) === '','FILE_CHANGED');
    return data;
  } finally { await fd.close(); }
}

async function writeOnce(file, data) {
  const fd = await fs.open(file,'wx');
  try { await fd.writeFile(data); await fd.sync(); }
  finally { await fd.close(); }
}

async function guardDirectory(directory) {
  const read = async () => {
    const stat = await fs.lstat(directory,{bigint:true});
    need(stat.isDirectory() && stat.ino > 0n && path.relative(await fs.realpath(directory),directory) === '','OUTPUT_PATH');
    return identity(stat);
  };
  const expected = await read();
  return async () => need(await read() === expected,'OUTPUT_CHANGED');
}

function checkPriorReplay(delta, sha256, report) {
  need(sha256 === delta.nativeReplayReportSHA256 && report.schema === 'collection-hdiff-result/1'
    && report.nativeEffects === false && reviewedCodec(report.appAsarSHA256, report.wasmSHA256)
    && Array.isArray(report.operations),'PRIOR_REPLAY');
  const matches = report.operations.filter(row => row.original?.sha256 === delta.originalSHA256
    && row.original?.crc32 === delta.originalCRC32 && row.original?.bytes === delta.originalBytes
    && row.patch?.sha256 === delta.assetSHA256 && row.postimage?.sha256 === delta.targetSHA256
    && row.postimage?.bytes === delta.postimageBytes && row.nativeSizeValidatorPassed === true
    && row.replaySHA256Matched === true);
  need(matches.length === 1,'PRIOR_REPLAY_ROW');
}

// Verify each report once, including every delta's independent pin and row.
// Only a pair of parsed reports is resident, even for many distinct paths.
export async function verifyPriorReplays(deltas) {
  need(Array.isArray(deltas) && deltas.length > 0 && deltas.length <= 8 * maxNativePatchEntries,'DELTA');
  const groups = new Map();
  for (const delta of deltas) {
    const file = delta.nativeReplayReport;
    if (!groups.has(file)) groups.set(file,[]);
    groups.get(file).push(delta);
  }
  async function verify([file, rows]) {
    const raw = await ordinaryFile(file,1024 * 1024);
    const sha256 = digest(raw), report = parse(raw);
    for (const delta of rows) checkPriorReplay(delta,sha256,report);
  }
  const entries = [...groups];
  for (let i=0; i<entries.length; i+=2) {
    // Drain both readers before raising the first failure in report order.
    const pair = await settleReviewReads(entries.slice(i,i+2).map(verify));
    for (const result of pair) if (result.status === 'rejected') throw result.reason;
  }
}

function archiveFormat(data) {
  const head = data.subarray(0,8).toString('hex');
  if (head.startsWith('504b0304')) return 'zip';
  if (head.startsWith('526172211a070100')) return 'rar5';
  if (head.startsWith('526172211a0700')) return 'rar4';
  if (head.startsWith('377abcaf271c')) return '7z';
  throw Error('TRACKED_PATCHED_ARCHIVE_FORMAT');
}

/** Compile complete payloads offline under one new ordinary local-state directory. */
export async function compileTrackedPatchedPayload({evidencePath,evidenceSHA256,patchArchivePath,patchArchiveSHA256,
  output,update212=false}) {
  need(typeof update212==='boolean','INPUT');
  need(pinned(SHA,evidenceSHA256) && pinned(SHA,patchArchiveSHA256) && absolute(output)
    && path.relative(localState,path.dirname(output)) === '','OUTPUT_SCOPE');
  const checkScratch = await guardDirectory(path.dirname(output));
  const evidence = await ordinaryFile(evidencePath,1024 * 1024);
  const patchArchive = await ordinaryFile(patchArchivePath,maxFile);
  need(digest(evidence) === evidenceSHA256 && digest(patchArchive) === patchArchiveSHA256,'INPUT_DIGEST');
  const review = validatePatchedOwnerEvidence(parse(evidence));
  const nativeReview = await ordinaryFile(path.join(path.dirname(evidencePath),review.reviewSHA256+'.json'),1024 * 1024);
  need(digest(nativeReview) === review.reviewSHA256,'REVIEW_DIGEST');
  const deltas = review.packages.flatMap(pkg => pkg.binaryPatches);
  const reviewedAssets = new Map(deltas.map(row => [row.assetPath,row]));
  const patchBytes = new Map();
  const zip = ownZip.inspectCollectionZip(patchArchive);
  const zipEntries = Object.entries(zip.payload).map(([name,sha256]) => ({path:name,sha256,bytes:zip.payloadSizes[name]}));
  await withTrackedNativePayload(patchArchivePath,{format:'zip',bytes:zip.bytes,sha256:patchArchiveSHA256},zipEntries,
    async ({sourceRoot,files}) => {
      for (const file of files) {
        const row = reviewedAssets.get(file.path);
        if (!row) continue;
        const data = await ordinaryFile(path.join(sourceRoot,file.sourceRelative),maxFile);
        need(digest(data) === row.assetSHA256,'PATCH_DIGEST');
        patchBytes.set(file.path,data);
      }
    });
  need(patchBytes.size === reviewedAssets.size,'PATCH_INVENTORY');
  await verifyPriorReplays(deltas);
  await checkScratch();
  await fs.mkdir(output);
  const checkOutput = await guardDirectory(output);
  const operations = [], packages = [], payloadGuards = [];
  for (const [index,pkg] of review.packages.entries()) {
    const raw = await ordinaryFile(pkg.canonicalArchive,maxFile);
    need(raw.length === pkg.archiveBytes && digest(raw) === pkg.archiveSHA256
      && digest(raw,'md5') === pkg.archiveMD5,'ARCHIVE_DIGEST');
    const {canonicalArchive,originalAndFinalFullTree,binaryPatches,...scope} = pkg;
    const sourceRoot = path.join(output,'payload-'+index);
    const originalRoot = path.join(output,'original-'+index);
    await checkOutput();
    await fs.mkdir(originalRoot);
    await fs.mkdir(sourceRoot);
    const checkOriginal = await guardDirectory(originalRoot);
    const checkPayload = await guardDirectory(sourceRoot);
    payloadGuards.push(checkPayload);
    const files = [];
    const byPath = new Map(binaryPatches.map(delta => [delta.destination,delta]));
    const listMD5s = new Map(scope.collectionInstallSpec.fileList.map(row => [row.path,row.md5]));
    const entries = originalAndFinalFullTree.map(row => ({path:row.path,bytes:row.originalBytes,sha256:row.originalSHA256}));
    const format=archiveFormat(raw);
    // The opt-in 2.12 route also compares RAR5 headers to the decoder's
    // complete ordered inventory. Keep the 2.11 compiler contract intact.
    const inspect=update212?withReviewedArchive212:withTrackedNativePayload;
    await inspect(canonicalArchive,{bytes:pkg.archiveBytes,sha256:pkg.archiveSHA256,format},entries,
      async ({sourceRoot:decoded,files:members}) => {
        await checkOutput();
        for (const [position,member] of members.entries()) {
          const leaf = 'member-'+String(position).padStart(4,'0');
          const original = await ordinaryFile(path.join(decoded,member.sourceRelative),maxFile);
          need(original.length === member.bytes && digest(original) === member.sha256
            && (!listMD5s.has(member.path) || digest(original,'md5') === listMD5s.get(member.path)),'ORIGINAL_MEMBER');
          const delta = byPath.get(member.path), outputFile = path.join(sourceRoot,leaf);
          if (!delta) {
            await checkPayload();
            await writeOnce(outputFile,original);
            files.push({sourceRelative:leaf,path:member.path,bytes:member.bytes,sha256:member.sha256});
            continue;
          }
          const id = 'p'+index+'-'+position;
          const originalFile = path.join(originalRoot,leaf);
          const patchFile = path.join(originalRoot,id+'.diff');
          await checkOriginal();
          await writeOnce(originalFile,original);
          await checkOriginal();
          await writeOnce(patchFile,patchBytes.get(delta.assetPath));
          const relative = file => path.relative(output,file).split(path.sep).join('/');
          operations.push({id,action:'apply',
            original:{path:relative(originalFile),sha256:delta.originalSHA256,crc32:delta.originalCRC32},
            patch:{path:relative(patchFile),sha256:delta.assetSHA256},
            target:{sha256:delta.targetSHA256,bytes:delta.postimageBytes}});
          files.push({sourceRelative:leaf,path:member.path,bytes:delta.postimageBytes,sha256:delta.targetSHA256,replayId:id});
        }
      });
    packages.push({...scope,sourceRoot,files});
  }
  need(operations.length === deltas.length,'REPLAY_SCOPE');
  const codecPlan = Buffer.from(JSON.stringify({schema:'collection-hdiff-plan/1',output:'replay',operations})+'\n');
  const planPath = path.join(output,'NATIVE-REPLAY-PLAN.json');
  await checkOutput();
  await writeOnce(planPath,codecPlan);
  const result = await runOfflineCollectionHdiff({planPath,planSHA256:digest(codecPlan)});
  const replayRows = new Map(result.operations.map(row => [row.id,row]));
  need(replayRows.size === operations.length && result.nativeEffects === false,'REPLAY_RESULT');
  for (const [index,pkg] of packages.entries()) {
    await checkOutput();
    for (const file of pkg.files) {
      await payloadGuards[index]();
      const target = path.join(pkg.sourceRoot,file.sourceRelative);
      if (file.replayId) {
        const replay = replayRows.get(file.replayId), name = file.replayId+'.patched';
        need(replay?.output === name && replay.replaySHA256Matched === true,'REPLAY_RESULT');
        const data = await ordinaryFile(path.join(output,'replay',name),maxFile);
        need(data.length === file.bytes && digest(data) === file.sha256,'POSTIMAGE');
        await payloadGuards[index]();
        await writeOnce(target,data);
        delete file.replayId;
      }
      const confirmed = await ordinaryFile(target,maxFile);
      need(confirmed.length === file.bytes && digest(confirmed) === file.sha256,'FULL_TREE_DIGEST');
    }
    need((await fs.readdir(pkg.sourceRoot)).sort().join('\n')
      === pkg.files.map(row => row.sourceRelative).sort().join('\n'),'FULL_TREE_INVENTORY');
  }
  await checkOutput();
  const nativeReplay = await ordinaryFile(path.join(output,'replay','NATIVE-HDIFF.json'),1024 * 1024);
  const receipt = {schema:'tracked-owner-patched-payload/1',evidenceSHA256,patchArchiveSHA256,
    nativeReplaySHA256:verifiedHdiffReceiptSHA256(result,nativeReplay),packages,nativeEffects:false};
  await checkOutput();
  await writeOnce(path.join(output,'PATCHED-PAYLOAD.json'),JSON.stringify(receipt)+'\n');
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [mode,evidencePath,evidenceSHA256,patchArchivePath,patchArchiveSHA256,output,...extra] = process.argv.slice(2);
    const timed = extra.length === 1 && extra[0] === '--report';
    need(['--compile-offline','--compile-update-212'].includes(mode) && (timed || !extra.length),'USAGE');
    const started = performance.now();
    const result = await compileTrackedPatchedPayload({evidencePath,evidenceSHA256,patchArchivePath,patchArchiveSHA256,
      output,update212:mode==='--compile-update-212'});
    console.log(JSON.stringify({packages:result.packages.map(row => ({nexusFileId:row.nexusFileId,files:row.files.length})),
      nativeReplaySHA256:result.nativeReplaySHA256,nativeEffects:false,
      ...(timed && {report:{elapsedMs:Math.round(performance.now()-started)}})}));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
