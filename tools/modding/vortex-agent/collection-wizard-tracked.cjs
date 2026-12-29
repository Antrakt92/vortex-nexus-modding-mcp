'use strict';

const { isDeepStrictEqual } = require('node:util');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { matchingDownloadIndex, positiveId, validDownloadId, catalogFromDisk } = require('./download-identity.cjs');
const { LIMITS, inspectCollectionZip, relativePayloadPath } = require('./own-zip.cjs');

const gameId = 'cyberpunk2077';
const md5 = /^[a-f0-9]{32}$/i;
const crc = /^[A-F0-9]{8}$/;
const tagPattern = /^[A-Za-z0-9_-]{1,200}$/;
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function exactNativeVersion(versionMatch, declaredVersion) {
  if (versionMatch === undefined) return true;
  if (typeof versionMatch !== 'string' || versionMatch.endsWith('+prefer')) return false;
  if (exactVersion.test(versionMatch)) return true;
  // Stock normalizes a final dot in the declared version to a bare hyphen.
  return /^\d+\.\d+\.\d+-$/.test(versionMatch)
    && declaredVersion === versionMatch.slice(0, -1) + '.';
}

function normalizedTarget(value) {
  if (typeof value !== 'string' || value.includes('/\\') || value.includes('\\/')) return null;
  // A path in the collection spec may use either supported separator. Use
  // the same path restrictions for list targets and patch destinations.
  try { return relativePayloadPath(value.replaceAll('\\', '/').replace(/[!#&'()—]/g, 'x')); }
  catch { return null; }
}

function pathSet(rows) {
  const names = new Set();
  for (const path of rows) {
    if (!normalizedTarget(path)) return false;
    const key = path.replaceAll('\\', '/').toLowerCase();
    if (names.has(key)) return false;
    names.add(key);
  }
  return true;
}

function trackedRules(rules) {
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 512) return null;
  const tags = new Set();
  const identities = new Set();
  const result = [];
  for (const rule of rules) {
    const ref = rule?.reference, repo = ref?.repo, extra = rule?.extra;
    if (rule?.type !== 'requires' || rule.phase !== 0 || !(rule.ignored === undefined || rule.ignored === false)
      || !record(ref) || ref.gameId !== gameId || !record(repo) || repo.repository !== 'nexus'
      || repo.gameId !== gameId || repo.campaign !== 'collection' || !tagPattern.test(ref.tag ?? '')
      // Stock omits versionMatch for non-semver file versions. Exact Nexus
      // IDs, archive size and digest remain mandatory for that native shape.
      || !exactNativeVersion(ref.versionMatch, extra?.version)
      || !md5.test(ref.fileMD5 ?? '')
      || !Number.isSafeInteger(ref.fileSize) || ref.fileSize <= 0
      || ['id', 'idHint', 'archiveId', 'md5Hint'].some(key => ref[key] !== undefined)
      || !record(extra) || ['fileOverrides', 'onlyIfFulfillable', 'localPath', 'rules', 'patches'].some(key => extra[key] !== undefined)
      || rule.downloadHint !== undefined || rule.installerChoices !== undefined) return null;
    const modId = positiveId(repo.modId), fileId = positiveId(repo.fileId);
    if (modId === null || fileId === null || tags.has(ref.tag) || identities.has(modId + ':' + fileId)) return null;
    const fileList = rule.fileList;
    if (fileList !== undefined && (!Array.isArray(fileList) || fileList.length > 4096
      || fileList.some(row => !record(row) || Object.keys(row).sort().join(',') !== 'md5,path' || !md5.test(row.md5 ?? ''))
      || !pathSet(fileList.map(row => row.path)))) return null;
    const patches = rule.patches;
    if (patches !== undefined && (!record(patches) || Object.keys(patches).length > 4096
      || Object.values(patches).some(value => typeof value !== 'string' || !crc.test(value))
      || !pathSet(Object.keys(patches)))) return null;
    tags.add(ref.tag);
    identities.add(modId + ':' + fileId);
    result.push({ tag: ref.tag, modId, fileId, size: ref.fileSize, md5: ref.fileMD5.toLowerCase() });
  }
  return result;
}

function bindTrackedDownloads(rules, state, selectors, util) {
  const expected = trackedRules(rules);
  if (!expected) return { reason: null };
  const files = state.persistent?.downloads?.files;
  if (!record(files) || Object.keys(files).length > 5000) return { reason: 'REQUIRED_TRACKED_DOWNLOAD_STATE_UNAVAILABLE' };
  const readCatalog = typeof util?.getVortexPath === 'function' ? catalogFromDisk(util) : () => [];
  const matchDownloads = matchingDownloadIndex(files, state, selectors, readCatalog);
  const bindings = [];
  for (const row of expected) {
    let matches;
    try {
      matches = matchDownloads({ gameId, nexusModId: row.modId, nexusFileId: row.fileId });
    } catch (error) {
      if (!['AMBIGUOUS_DOWNLOAD_IDENTITY', 'AMBIGUOUS_EXISTING_DOWNLOAD'].includes(error?.message)) throw error;
      return { reason: 'REQUIRED_TRACKED_DOWNLOAD_AMBIGUOUS' };
    }
    const [match] = matches;
    if (!match) return { reason: 'REQUIRED_TRACKED_DOWNLOAD_MISSING' };
    const [id, download] = match;
    if (!validDownloadId(id) || download.state !== 'finished') return { reason: 'REQUIRED_TRACKED_DOWNLOAD_NOT_FINISHED' };
    const info = download.modInfo;
    // The native matcher can prefer cached modmeta IDs. A Nexus record cannot
    // qualify if any alternate field names a different original.
    const variants = [info?.ids, info?.meta?.details];
    if (variants.some(meta => (meta?.modId !== undefined && positiveId(meta.modId) !== row.modId)
      || (meta?.fileId !== undefined && positiveId(meta.fileId) !== row.fileId)))
      return { reason: 'REQUIRED_TRACKED_DOWNLOAD_AMBIGUOUS' };
    if (!Array.isArray(download.game) || download.game.length !== 1 || download.game[0] !== gameId
      || download.size !== row.size || typeof download.fileMD5 !== 'string' || download.fileMD5.toLowerCase() !== row.md5)
      return { reason: 'REQUIRED_TRACKED_DOWNLOAD_RECORD_MISMATCH' };
    bindings.push({ ...row, downloadId: id, localPath: download.localPath });
  }
  return { reason: 'REQUIRED_TRACKED_DISK_PROOF_REQUIRED', bindings };
}

function trackedDownloadReadiness(rules, state, selectors, util) {
  return bindTrackedDownloads(rules, state, selectors, util).reason;
}

const sha256 = /^[a-f0-9]{64}$/;
const requireProof = (value, reason) => { if (!value) throw Error('COLLECTION_WIZARD_' + reason); };
const maxReviewBytes = 4 * 1024 * 1024;

function readTrackedReview(reviewRoot, digest) {
  requireProof(typeof digest === 'string' && sha256.test(digest), 'TRACKED_REVIEW_DIGEST_INVALID');
  const root = path.resolve(reviewRoot);
  const file = path.join(root, digest + '.json');
  requireProof(fs.lstatSync(file, { throwIfNoEntry: false }), 'TRACKED_REVIEW_UNAVAILABLE');
  const pin = () => {
    requireProof(path.relative(root, fs.realpathSync(root)) === ''
      && path.relative(file, fs.realpathSync(file)) === '', 'TRACKED_REVIEW_PATH_CHANGED');
    const info = fs.lstatSync(file, { bigint: true });
    requireProof(info.isFile() && info.ino !== 0n, 'TRACKED_REVIEW_PATH_CHANGED');
    return fileStamp(info);
  };
  const stamp = pin();
  const fd = fs.openSync(file, 'r');
  let bytes;
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    requireProof(info.isFile() && fileStamp(info) === stamp, 'TRACKED_REVIEW_CHANGED');
    requireProof(info.size > 0n && info.size <= BigInt(maxReviewBytes), 'TRACKED_REVIEW_SIZE_INVALID');
    bytes = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      requireProof(read > 0, 'TRACKED_REVIEW_CHANGED');
      offset += read;
    }
    requireProof(fs.readSync(fd, Buffer.alloc(1), 0, 1, offset) === 0
      && fileStamp(fs.fstatSync(fd, { bigint: true })) === stamp && pin() === stamp
      && createHash('sha256').update(bytes).digest('hex') === digest, 'TRACKED_REVIEW_CHANGED');
  } finally { fs.closeSync(fd); }
  let review;
  try { review = JSON.parse(bytes.toString('utf8')); }
  catch { throw Error('COLLECTION_WIZARD_TRACKED_REVIEW_INVALID'); }
  requireProof(record(review) && review.schema === 'required-nexus-collection-review/1'
    && typeof review.candidateArchiveSHA256 === 'string' && sha256.test(review.candidateArchiveSHA256)
    && Number.isSafeInteger(review.candidateArchiveBytes) && review.candidateArchiveBytes > 0
    && typeof review.recipeSHA256 === 'string' && sha256.test(review.recipeSHA256)
    && Array.isArray(review.required) && review.required.length > 0 && review.required.length <= 512
    && Array.isArray(review.patches) && review.patches.length <= 4096
    && record(review.stagedRootFiles) && review.stagedRootFiles['collection.json'] === review.recipeSHA256
    && Object.keys(review.stagedRootFiles).length <= 4097
    && pathSet(Object.keys(review.stagedRootFiles))
    && Object.entries(review.stagedRootFiles).every(([name, hash]) => (name === 'collection.json' || name.startsWith('patches/') && !name.includes('\\'))
      && typeof hash === 'string' && sha256.test(hash)), 'TRACKED_REVIEW_INVALID');
  return review;
}

function fileStamp(info) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

function verifyPrivateRecipeSources(content, required) {
  const reason = 'PRIVATE_RECIPE_SOURCE_CHANGED';
  requireProof(content.length <= LIMITS.evidenceBytes, reason);
  let recipe;
  try { recipe = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)); }
  catch { throw Error('COLLECTION_WIZARD_' + reason); }
  requireProof(Array.isArray(recipe?.mods) && recipe.mods.length === required.length, reason);
  // Stock collectionModToRule carries these recipe fields into the native
  // rule. Validate the known projection before import and keep the native
  // post-check for generated tags, versions and the complete install spec.
  for (const [index, mod] of recipe.mods.entries()) {
    const source = mod?.source, member = required[index];
    requireProof(source?.type === 'nexus' && member && mod.domainName === gameId
      && positiveId(source.modId) === member.modId && positiveId(source.fileId) === member.fileId
      && Number.isSafeInteger(source.fileSize) && source.fileSize > 0 && source.fileSize === member.archiveBytes
      && typeof source.md5 === 'string' && md5.test(source.md5) && source.md5.toLowerCase() === member.originalMD5
      && typeof member.tag === 'string' && tagPattern.test(member.tag) && (source.tag == null || source.tag === member.tag)
      && !['latest', 'prefer'].includes(source.updatePolicy) && !mod.optional && (mod.phase ?? 0) === 0
      && mod.choices === undefined && mod.fileOverrides === undefined, reason);
  }
}

function provePrivateCollectionRoot(inbox, modId, review) {
  requireProof(typeof modId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(modId),
    'PRIVATE_ROOT_ID_INVALID');
  relativePayloadPath(modId + '.zip');
  const root = path.resolve(inbox);
  const file = path.join(root, modId + '.zip');
  const observe = () => {
    const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    requireProof(info?.isFile() && info.ino !== 0n && info.nlink === 1n
      && path.relative(root, fs.realpathSync(root)) === '' && path.relative(file, fs.realpathSync(file)) === '',
    'PRIVATE_ROOT_PATH_CHANGED');
    return info;
  };
  const before = observe();
  const pinned = fileStamp(before);
  requireProof(before.size === BigInt(review.candidateArchiveBytes) && before.size <= BigInt(LIMITS.archiveBytes),
    'PRIVATE_ROOT_SIZE_INVALID');
  const revalidate = () => requireProof(fileStamp(observe()) === pinned, 'PRIVATE_ROOT_ARCHIVE_CHANGED');
  const fd = fs.openSync(file, 'r');
  try {
    requireProof(fileStamp(fs.fstatSync(fd, { bigint: true })) === pinned, 'PRIVATE_ROOT_ARCHIVE_CHANGED');
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      requireProof(read > 0, 'PRIVATE_ROOT_ARCHIVE_CHANGED');
      offset += read;
    }
    requireProof(fileStamp(fs.fstatSync(fd, { bigint: true })) === pinned, 'PRIVATE_ROOT_ARCHIVE_CHANGED');
    const verified = inspectCollectionZip(bytes, recipe => verifyPrivateRecipeSources(recipe, review.required));
    requireProof(verified.sha256 === review.candidateArchiveSHA256
      && isDeepStrictEqual({ ...verified.payload }, review.stagedRootFiles), 'PRIVATE_ROOT_REVIEW_MISMATCH');
  } finally { fs.closeSync(fd); }
  revalidate();
  return { file, revalidate };
}

function reviewedTrackedPins(review, rules) {
  const expected = trackedRules(rules);
  requireProof(expected && expected.length === review.required.length, 'TRACKED_REVIEW_MEMBERS_CHANGED');
  const requiredPatches = new Map();
  const cleanPath = name => name.replaceAll('\\', '/');
  const pins = review.required.map((row, index) => {
    const rule = expected[index];
    requireProof(record(row) && row.index === index && row.tag === rule.tag
      && row.modId === rule.modId && row.fileId === rule.fileId && row.archiveBytes === rule.size
      && row.originalMD5 === rule.md5 && typeof row.originalSHA256 === 'string' && sha256.test(row.originalSHA256),
    'TRACKED_REVIEW_MEMBERS_CHANGED');
    const files = rules[index].fileList ?? [];
    requireProof(Array.isArray(row.fileList) && row.fileList.length === files.length
      && files.every((file, i) => record(row.fileList[i]) && typeof row.fileList[i].path === 'string'
        && cleanPath(row.fileList[i].path) === cleanPath(file.path)
        && row.fileList[i].md5 === file.md5), 'TRACKED_REVIEW_FILE_LIST_CHANGED');
    for (const [destination, checksum] of Object.entries(rules[index].patches ?? {})) {
      requiredPatches.set(rule.tag + ':' + cleanPath(destination), { ...rule, checksum });
    }
    return { tag: rule.tag, modId: rule.modId, fileId: rule.fileId, size: rule.size, sha256: row.originalSHA256 };
  });
  const assets = new Set();
  for (const patch of review.patches) {
    requireProof(record(patch) && typeof patch.destination === 'string' && typeof patch.assetPath === 'string',
      'TRACKED_REVIEW_PATCHES_CHANGED');
    const key = patch.tag + ':' + cleanPath(patch.destination);
    const rule = requiredPatches.get(key);
    requireProof(rule && patch.modId === rule.modId && patch.fileId === rule.fileId
      && patch.originalCRC32 === rule.checksum && typeof patch.targetSHA256 === 'string' && sha256.test(patch.targetSHA256)
      && typeof patch.assetSHA256 === 'string' && sha256.test(patch.assetSHA256)
      && patch.assetPath.endsWith('/' + cleanPath(patch.destination) + '.diff')
      && Object.hasOwn(review.stagedRootFiles, patch.assetPath)
      && review.stagedRootFiles[patch.assetPath] === patch.assetSHA256 && !assets.has(patch.assetPath),
    'TRACKED_REVIEW_PATCHES_CHANGED');
    assets.add(patch.assetPath);
    requiredPatches.delete(key);
  }
  requireProof(requiredPatches.size === 0 && assets.size + 1 === Object.keys(review.stagedRootFiles).length,
    'TRACKED_REVIEW_PATCHES_CHANGED');
  return pins;
}

async function proveStagedReview(stagingRoot, installationPath, review, memberMD5) {
  requireProof(typeof installationPath === 'string' && normalizedTarget(installationPath.replace(/[+,]/g, 'x'))
    && !/[\\/]/.test(installationPath), 'TRACKED_REVIEW_OWNER_PATH_INVALID');
  const root = path.resolve(stagingRoot, installationPath);
  const expected = Object.entries(review.stagedRootFiles);
  const proofs = [];
  for (const [relative, hash] of expected) {
    requireProof(normalizedTarget(relative) && !relative.includes('\\'), 'TRACKED_REVIEW_STAGED_PATH_CHANGED');
    const file = path.join(root, ...relative.split('/'));
    const stamp = () => {
      requireProof(path.relative(root, fs.realpathSync(root)) === ''
        && path.relative(file, fs.realpathSync(file)) === '', 'TRACKED_REVIEW_STAGED_PATH_CHANGED');
      const info = fs.lstatSync(file, { bigint: true });
      requireProof(info.isFile() && info.ino !== 0n, 'TRACKED_REVIEW_STAGED_PATH_CHANGED');
      return fileStamp(info);
    };
    const pinned = stamp();
    const handle = await fs.promises.open(file, 'r');
    try {
      const info = await handle.stat({ bigint: true });
      requireProof(fileStamp(info) === pinned, 'TRACKED_REVIEW_STAGED_CHANGED');
      requireProof(info.size <= 2n * 1024n * 1024n * 1024n, 'TRACKED_REVIEW_STAGED_SIZE_INVALID');
      const digest = createHash('sha256');
      const secondary = memberMD5 && createHash('md5');
      if (info.size > 0n) {
        const stream = handle.createReadStream({ autoClose: false, start: 0, end: Number(info.size) - 1 });
        for await (const chunk of stream) { digest.update(chunk); secondary?.update(chunk); }
      }
      requireProof(!secondary || secondary.digest('hex') === memberMD5.get(relative), 'TRACKED_REVIEW_STAGED_MEMBER_CHANGED');
      requireProof(digest.digest('hex') === hash && fileStamp(await handle.stat({ bigint: true })) === pinned,
        'TRACKED_REVIEW_STAGED_CHANGED');
    } finally { await handle.close(); }
    proofs.push(() => requireProof(stamp() === pinned, 'TRACKED_REVIEW_STAGED_CHANGED'));
  }
  const verify = () => { for (const revalidate of proofs) revalidate(); };
  verify();
  return verify;
}

// The caller supplies the same exact disk verifier as download_nexus. Bind
// pins by the recipe tag and full Nexus identity rather than array position.
async function proveTrackedDownloads({ rules, readState, selectors, util, pins, proveArchive }) {
  const bind = () => bindTrackedDownloads(rules, readState(), selectors, util);
  const observed = bind();
  requireProof(observed.bindings, observed.reason ?? 'REQUIRED_TRACKED_RULES_UNSUPPORTED');
  requireProof(Array.isArray(pins) && pins.length === observed.bindings.length
    && typeof proveArchive === 'function', 'REQUIRED_TRACKED_PINS_INVALID');
  const byTag = new Map();
  for (const pin of pins) {
    requireProof(record(pin) && Object.keys(pin).sort().join(',') === 'fileId,modId,sha256,size,tag'
      && typeof pin.tag === 'string' && tagPattern.test(pin.tag)
      && typeof pin.sha256 === 'string' && sha256.test(pin.sha256) && !byTag.has(pin.tag), 'REQUIRED_TRACKED_PINS_INVALID');
    byTag.set(pin.tag, { ...pin });
  }
  const pinned = JSON.stringify(observed.bindings);
  const snapshot = JSON.stringify(rules);
  const verifyBindings = () => {
    requireProof(JSON.stringify(rules) === snapshot, 'REQUIRED_TRACKED_RULES_CHANGED');
    requireProof(JSON.stringify(bind().bindings) === pinned, 'REQUIRED_TRACKED_BINDINGS_CHANGED');
  };
  const requests = observed.bindings.map(row => {
    const pin = byTag.get(row.tag);
    requireProof(pin && row.modId === pin.modId && row.fileId === pin.fileId && row.size === pin.size,
      'REQUIRED_TRACKED_PIN_IDENTITY_MISMATCH');
    requireProof(typeof row.localPath === 'string' && row.localPath.length > 0, 'REQUIRED_TRACKED_ARCHIVE_PATH_MISSING');
    return { downloadId: row.downloadId, sha256: pin.sha256, size: pin.size };
  });
  const proofs = [];
  for (const request of requests) {
    const verify = await proveArchive(request);
    requireProof(typeof verify === 'function', 'REQUIRED_TRACKED_FILE_PROOF_INVALID');
    proofs.push(verify);
  }
  function revalidate() {
    verifyBindings();
    for (const verify of proofs) requireProof(verify() !== false, 'REQUIRED_TRACKED_FILE_PROOF_INVALID');
    verifyBindings();
  }
  const memberProofs = new Map(observed.bindings.map((row,index) => [row.tag,proofs[index]]));
  function revalidateMember(tag) {
    const verify = memberProofs.get(tag);
    requireProof(verify, 'REQUIRED_TRACKED_PIN_IDENTITY_MISMATCH');
    verifyBindings();
    requireProof(verify() !== false, 'REQUIRED_TRACKED_FILE_PROOF_INVALID');
    verifyBindings();
  }
  revalidate();
  return { bindings: Object.freeze(observed.bindings.map(row => Object.freeze({ ...row }))), revalidate,revalidateMember };
}

// Redux takes a rule snapshot before adding the revision's native fileName
// hints. Accept only those two versions of each reviewed rule.
function trackedSessionMismatch(session, plan, installedMods, { complete = false, reusedOwners, isEnabled } = {}) {
  if (!record(session?.mods) || session.totalRequired !== plan.bindings.length
    || session.totalOptional !== 0 || Object.keys(session.mods).length !== plan.bindings.length
    || (complete && session.stalled !== undefined && session.stalled !== false)) return 'SHAPE';

  const installedIds = new Set();
  for (const { tag, downloadId } of plan.bindings) {
    const key = 'requires_' + tag;
    const member = Object.hasOwn(session.mods, key) ? session.mods[key] : undefined;
    if (member?.type !== 'requires' || !record(member.rule)) return 'RULE';
    const snapshot = JSON.parse(JSON.stringify(member.rule));
    if (!isDeepStrictEqual(snapshot, plan.rules.get(tag))
      && !isDeepStrictEqual(snapshot, plan.augmentedRules.get(tag))) return 'RULE';
    if (member.status !== 'installed') {
      if (complete || !['pending', 'downloading', 'downloaded', 'installing'].includes(member.status)) return 'STATUS';
      continue;
    }
    if (typeof member.modId !== 'string' || !record(installedMods)
      || !Object.hasOwn(installedMods, member.modId) || installedIds.has(member.modId)) return 'OWNER';
    if (isEnabled && !isEnabled(member.modId)) return 'DISABLED';
    const owner = installedMods[member.modId];
    if (owner?.state !== 'installed' || owner.type === 'collection') return 'OWNER';
    if (owner.archiveId !== downloadId) {
      const reused = reusedOwners?.get(tag);
      if (reused?.modId !== member.modId || reused.archiveId !== owner.archiveId) return 'ARCHIVE';
    }
    installedIds.add(member.modId);
  }
  return null;
}

function verifyTrackedSession(session, plan, installedMods, options) {
  return trackedSessionMismatch(session, plan, installedMods, options) === null;
}

async function proveTrackedPatchTargets(stagingPath, session, plan, readInstalledMods, reusedOwners) {
  const installed = readInstalledMods();
  requireProof(verifyTrackedSession(session, plan, installed, { complete: true, reusedOwners }),
    'TRACKED_SESSION_UNVERIFIED');
  const owners = new Map();
  for (const patch of plan.patches) {
    const id = session.mods['requires_' + patch.tag].modId;
    const owner = installed[id];
    if (!owners.has(id)) owners.set(id, { installationPath: owner.installationPath,
      stagedRootFiles: Object.create(null) });
    owners.get(id).stagedRootFiles[patch.destination.replaceAll('\\', '/')] = patch.targetSHA256;
  }
  const proofs = [];
  for (const [id, owner] of owners) {
    const revalidate = await proveStagedReview(stagingPath, owner.installationPath, owner);
    proofs.push(current => {
      requireProof(current[id]?.installationPath === owner.installationPath,
        'TRACKED_REVIEW_OWNER_PATH_CHANGED');
      revalidate();
    });
  }
  return () => {
    if (proofs.length === 0) return;
    const current = readInstalledMods();
    proofs.forEach(revalidate => revalidate(current));
  };
}

module.exports = { trackedDownloadReadiness, proveTrackedDownloads, verifyTrackedSession, trackedSessionMismatch, readTrackedReview, reviewedTrackedPins, proveStagedReview, provePrivateCollectionRoot, proveTrackedPatchTargets };
