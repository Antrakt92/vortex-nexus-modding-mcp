import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import fs from 'node:fs/promises';
import fixtureDirectories from './test-fixture-directory.cjs';
import { COLLECTION_HDIFF_PROVENANCE } from './collection-hdiff.mjs';
import { validatePatchedOwnerEvidence, verifyPriorReplays } from './tracked-owner-patched-payload.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const md5 = value => createHash('md5').update(value).digest('hex');
const fixtureRoot = path.resolve('local-state', 'patched-owner-evidence-fixture');

function packageEvidence(nexusModId, nexusFileId, version, format, memberCount, patchCount, includeFileList) {
  const label = `fixture-${nexusModId}-${nexusFileId}`;
  const archiveFilename = `${label} ${version}.${format}`;
  const replayReport = path.join(fixtureRoot, label, 'native', 'NATIVE-HDIFF.json');
  const originalAndFinalFullTree = Array.from({ length:memberCount }, (_, index) => {
    const leaf = `member-${String(index).padStart(3, '0')}.reds`;
    const originalSHA256 = digest(`${label}:${leaf}:original`);
    return {
      path:`r6/scripts/${label}/${leaf}`,
      originalSHA256,
      originalBytes:256 + index,
      expectedSHA256:index < patchCount ? digest(`${label}:${leaf}:patched`) : originalSHA256,
    };
  });
  const binaryPatches = originalAndFinalFullTree.slice(0, patchCount).map((member, index) => ({
    tag:label,
    modId:nexusModId,
    fileId:nexusFileId,
    destination:member.path,
    originalCRC32:(0x1234abcd + index).toString(16).toUpperCase(),
    assetPath:`patches/${label}/${member.path}.diff`,
    assetSHA256:digest(`${label}:${member.path}:patch`),
    targetSHA256:member.expectedSHA256,
    originalSHA256:member.originalSHA256,
    originalBytes:member.originalBytes,
    postimageBytes:member.originalBytes + 1,
    nativeReplayReport:replayReport,
    nativeReplayReportSHA256:digest(`${label}:native replay report`),
  }));
  const collectionInstallSpec = {
    patches:Object.fromEntries(binaryPatches.map(patch => [patch.destination, patch.originalCRC32])),
    fileList:includeFileList ? originalAndFinalFullTree.map(member => ({
      path:member.path, md5:md5(`${label}:${member.path}:original`),
    })) : [],
  };
  return {
    nexusModId, nexusFileId, version,
    canonicalArchive:path.join(fixtureRoot, 'downloads', archiveFilename),
    archiveSHA256:digest(`${label}:archive`),
    archiveMD5:md5(`${label}:archive`),
    archiveBytes:1024 * memberCount,
    originalAndFinalFullTree, binaryPatches, collectionInstallSpec,
  };
}

function reviewed() {
  return {
    schema:'ptn-native-patch-review-input/1',
    reviewSHA256:digest('independent patch review fixture'),
    proofScope:'offline-review-only',
    nativeEffects:false,
    packages:[
      packageEvidence(25552, 189000, '3.07', 'rar', 56, 3, false),
      packageEvidence(19747, 189084, '3.1.3', 'zip', 38, 13, true),
    ],
  };
}

test('validates full RAR and ZIP tree shapes with empty or complete collection file lists', () => {
  const input = reviewed();
  assert.doesNotThrow(() => validatePatchedOwnerEvidence(input));
});

test('refuses partial native file lists because this compiler stages the full tree', () => {
  const input = reviewed();
  input.packages[1].collectionInstallSpec.fileList = input.packages[1].collectionInstallSpec.fileList.slice(0, 20);
  assert.throws(() => validatePatchedOwnerEvidence(input));
});

test('enforces native patch-count and explicit file-list limits during offline review', () => {
  const input = reviewed();
  input.packages = [packageEvidence(100, 200, '1.0', 'zip', 256, 64, true)];
  assert.doesNotThrow(() => validatePatchedOwnerEvidence(input));
  input.packages = [packageEvidence(100, 200, '1.0', 'zip', 257, 64, false)];
  assert.doesNotThrow(() => validatePatchedOwnerEvidence(input));
  input.packages = [packageEvidence(100, 200, '1.0', 'zip', 257, 64, true)];
  assert.throws(() => validatePatchedOwnerEvidence(input), /TRACKED_PATCHED_NATIVE_SPEC/);
  input.packages = [packageEvidence(100, 200, '1.0', 'zip', 256, 65, true)];
  assert.throws(() => validatePatchedOwnerEvidence(input), /TRACKED_PATCHED_PACKAGE/);
});

test('requires bounded packages and preserves the offline-only evidence scope', () => {
  for (const change of [
    input => { input.nativeEffects = true; },
    input => { input.proofScope = 'live'; },
    input => { delete input.reviewSHA256; },
    input => { input.packages = []; },
    input => {
      input.packages = Array.from({ length:9 }, (_, index) =>
        packageEvidence(100 + index, 200 + index, '1.0', 'zip', 2, 1, false));
    },
  ]) {
    const input = reviewed();
    change(input);
    assert.throws(() => validatePatchedOwnerEvidence(input));
  }
});

test('rejects tree hashes not explained by that destination’s reviewed native delta', () => {
  const wrongPostimage = reviewed();
  wrongPostimage.packages[0].originalAndFinalFullTree[0].expectedSHA256 = digest('incorrect staged result');
  assert.throws(() => validatePatchedOwnerEvidence(wrongPostimage));
  const wrongOriginal = reviewed();
  wrongOriginal.packages[0].binaryPatches[0].originalSHA256 = digest('stale original pin');
  assert.throws(() => validatePatchedOwnerEvidence(wrongOriginal));
  const unlistedChange = reviewed();
  unlistedChange.packages[1].originalAndFinalFullTree.at(-1).expectedSHA256 = digest('unlisted postimage');
  assert.throws(() => validatePatchedOwnerEvidence(unlistedChange));
});

test('rejects missing, extra or mismatched native patch CRC entries', () => {
  const invalidScenarios = [
    ({ patches }, destination) => { delete patches[destination]; },
    ({ patches }) => { patches['r6/scripts/extra.reds'] = 'DEADBEEF'; },
    ({ patches }, destination) => { patches[destination] = 'DEADBEEF'; },
  ];
  for (const change of invalidScenarios) {
    const input = reviewed(), packet = input.packages[0];
    change(packet.collectionInstallSpec, packet.binaryPatches[0].destination);
    assert.throws(() => validatePatchedOwnerEvidence(input));
  }
});

test('rejects repeated IDs, repeated destinations and case-insensitive aliases', () => {
  const duplicateFile = reviewed();
  duplicateFile.packages[1].nexusFileId = duplicateFile.packages[0].nexusFileId;
  for (const row of duplicateFile.packages[1].binaryPatches) row.fileId = duplicateFile.packages[1].nexusFileId;
  assert.throws(() => validatePatchedOwnerEvidence(duplicateFile));
  const duplicatePatch = reviewed(), packet = duplicatePatch.packages[0];
  packet.binaryPatches.push({ ...packet.binaryPatches[0] });
  assert.throws(() => validatePatchedOwnerEvidence(duplicatePatch));
  const duplicatePath = reviewed(), tree = duplicatePath.packages[0].originalAndFinalFullTree;
  tree.push({ ...tree.at(-1) });
  assert.throws(() => validatePatchedOwnerEvidence(duplicatePath));
  const alias = reviewed(), aliasedTree = alias.packages[0].originalAndFinalFullTree;
  aliasedTree.push({ ...aliasedTree.at(-1), path:aliasedTree.at(-1).path.toUpperCase() });
  assert.throws(() => validatePatchedOwnerEvidence(alias));
});

test('rejects invented or case-mismatched paths in the native file list', () => {
  for (const convertPath of [value => value.toUpperCase(), () => 'r6/scripts/unused.reds']) {
    const input = reviewed(), member = input.packages[1].collectionInstallSpec.fileList[0];
    member.path = convertPath(member.path);
    assert.throws(() => validatePatchedOwnerEvidence(input));
  }
});

test('rejects case-aliased parent directories and file-directory collisions', () => {
  const casedParent = reviewed(), tree = casedParent.packages[0].originalAndFinalFullTree;
  tree.at(-1).path = tree.at(-1).path.replace('/fixture-25552-189000/', '/Fixture-25552-189000/');
  assert.throws(() => validatePatchedOwnerEvidence(casedParent));
  const fileAsDirectory = reviewed(), collisionTree = fileAsDirectory.packages[0].originalAndFinalFullTree;
  collisionTree.at(-1).path = collisionTree.at(-2).path + '/child.reds';
  assert.throws(() => validatePatchedOwnerEvidence(fileAsDirectory));
});

async function priorFixture(t) {
  const root = fixtureDirectories.fixtureDirectory(t,path.dirname(fixtureRoot),'offline-replay-');
  const deltas = reviewed().packages.flatMap(pkg => pkg.binaryPatches);
  const paths = [];
  for (let i=0; i<deltas.length; i+=2) {
    const pair = deltas.slice(i,i+2);
    const operations = pair.map(d => ({
      original:{sha256:d.originalSHA256,crc32:d.originalCRC32,bytes:d.originalBytes},
      patch:{sha256:d.assetSHA256}, postimage:{sha256:d.targetSHA256,bytes:d.postimageBytes},
      nativeSizeValidatorPassed:true, replaySHA256Matched:true,
    }));
    const data = JSON.stringify({schema:'collection-hdiff-result/1',nativeEffects:false,
      ...COLLECTION_HDIFF_PROVENANCE,operations});
    const file = path.join(root,i+'.json');
    await fs.writeFile(file,data);
    paths.push(file);
    for (const delta of pair) Object.assign(delta,{nativeReplayReport:file,nativeReplayReportSHA256:digest(data)});
  }
  return {deltas,paths};
}

for (const mode of ['success','race','pin']) test('bounded prior replay validation: '+mode, async t => {
  const {deltas,paths} = await priorFixture(t);
  const open = fs.open, opened = [];
  let active=0, peak=0;
  const bothOpen = Promise.withResolvers();
  if (mode === 'pin') deltas[1].nativeReplayReportSHA256 = 'f'.repeat(64);
  t.mock.method(fs,'open',async (file,...args) => {
    const fd = await open(file,...args);
    opened.push(file);
    peak = Math.max(peak,++active);
    const close = fd.close.bind(fd);
    fd.close = async () => { await close(); active--; };
    if (opened.length === 2) bothOpen.resolve();
    if (opened.length === 1) {
      // The first reader must still be active when its peer opens.
      const timeout = setTimeout(bothOpen.resolve,2000);
      try { await bothOpen.promise; } finally { clearTimeout(timeout); }
    }
    if (mode === 'race' && file === paths[0]) await fs.appendFile(file,' ');
    if (file === paths[1]) await new Promise(resolve => setTimeout(resolve,20));
    return fd;
  });
  if (mode === 'success') {
    await verifyPriorReplays(deltas);
    assert.deepEqual(opened.sort(),paths.sort());
  } else {
    await assert.rejects(verifyPriorReplays(deltas),mode === 'pin' ? /PRIOR_REPLAY/ : /FILE_CHANGED/);
    assert.deepEqual(opened.sort(),paths.slice(0,2).sort());
  }
  assert.equal(active,0);
  assert.equal(peak,2);
});
