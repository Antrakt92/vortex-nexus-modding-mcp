'use strict';

const { supportsPrivateCollection } = require('./collection-wizard-host.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {build} = require('./paths.cjs');
const {validDownloadId} = require('./download-identity.cjs');
const {matchesPrivateOrigin} = require('./private-collection-activation.cjs');
const {verifyRootInventory} = require('./private-collection-stage.cjs');
const {readTrackedReview, reviewedTrackedPins, proveStagedReview} = require('./collection-wizard-tracked.cjs');

const hexDigest = /^[a-f0-9]{64}$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const asSpec = row => ({
  installerChoices: row.choices ?? null, fileList: row.hashes ?? null, patches: row.patches ?? null,
});
const need = (condition, code) => { if (!condition) throw Error('COLLECTION_INSTALL_SPECS_' + code); };

// The verifier hashes compact UTF-8 JSON with sorted object keys. Preserve the
// order of native file lists and installer choices.
function canonicalJSON(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  if (value !== null && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJSON(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function selectedMembers(recipe, expected, mods, flags, findModByRef) {
  need(Array.isArray(recipe?.mods) && recipe.mods.length === expected.length
    && Object.keys(mods).length <= 12000, 'INVENTORY');
  const enabled = new Map(), ids = new Set(), tags = new Map();
  for (const [id, owner] of Object.entries(mods)) {
    if (owner?.state !== 'installed' || owner.type === 'collection' || flags[id]?.enabled !== true) continue;
    const {modId, fileId, fileMD5} = owner.attributes ?? {};
    if (typeof fileMD5 !== 'string') continue;
    const key = `${Number(modId)}:${Number(fileId)}:${fileMD5.toLowerCase()}`;
    const group = enabled.get(key) ?? [];
    group.push({id, owner});
    enabled.set(key, group);
  }
  const rows = recipe.mods.map((row, index) => {
    const {source} = row ?? {}, original = expected[index];
    need(source?.type === 'nexus' && row.optional !== true
      && source.tag === original.tag && source.modId === original.modId
      && source.fileId === original.fileId && source.md5 === original.originalMD5
      && !tags.has(source.tag), 'RECIPE_IDENTITY');
    const providers = enabled.get(`${source.modId}:${source.fileId}:${source.md5}`);
    need(providers?.length === 1, 'ENABLED_OWNER_NOT_UNIQUE');
    const {id, owner} = providers[0];
    need(owner.id === id && validDownloadId(id) && !ids.has(id), 'OWNER_REUSED_OR_INVALID');
    const spec = asSpec(row);
    // Omit source: native findModByRef can otherwise write an idHint.
    const match = findModByRef({id}, {[id]:owner}, undefined, structuredClone(spec));
    need(match === owner, 'NATIVE_MATCH_FAILED');
    ids.add(id);
    tags.set(source.tag, owner);
    return {index, sourceTag:source.tag, modId:source.modId, fileId:source.fileId,
      md5:source.md5, nativeId:id, recipeSpecSHA256:sha(canonicalJSON(spec)), matched:true};
  });
  return {rows, tags};
}

function observedOrdering(recipe, tags, findModByRef) {
  const rules = recipe.modRules ?? [];
  need(Array.isArray(rules) && rules.length <= 512, 'ORDER_LIMIT');
  const matches = (owner, type, other) => {
    const stored = owner.rules ?? [];
    need(Array.isArray(stored) && stored.length <= 4096, 'ORDER_LIMIT');
    return stored.filter(rule => rule?.type === type && !rule.ignored && rule.reference
      && findModByRef(structuredClone(rule.reference), {[other.id]:other}) === other).length;
  };
  return rules.map((rule, index) => {
    const source = tags.get(rule?.source?.tag), target = tags.get(rule?.reference?.tag);
    const type = rule?.type;
    need(source && target && source !== target && ['before','after'].includes(type), 'ORDER_EDGE_UNSUPPORTED');
    const opposite = type === 'before' ? 'after' : 'before';
    const matchingCount = matches(source,type,target) + matches(target,opposite,source);
    const reverseCount = matches(source,opposite,target) + matches(target,type,source);
    return {index, type, sourceId:source.id, targetId:target.id,
      matchingCount, reverseCount, matched:matchingCount === 1 && reverseCount === 0};
  });
}

async function prepareNativeInstallSpecs(api, selectors, util, args, admit, reviewRoot = path.join(build, 'collection-review')) {
  const admission = await admit();
  const adapter = admission?.sources?.find(row => typeof row?.path === 'string'
    && path.relative(path.join(__dirname,'index.js'), row.path) === '');
  need(supportsPrivateCollection(admission?.hostVersion) && admission.sourceAdmitted === true
    && hexDigest.test(admission.appAsarSha256) && adapter && hexDigest.test(adapter.sha256), 'SOURCE_UNVERIFIED');
  const review = readTrackedReview(reviewRoot, args.trackedReviewSHA256);
  const initial = api.getState(), {gameId, profileId, modId, downloadId} = args;
  const profile = initial.persistent?.profiles?.[profileId];
  const mods = initial.persistent?.mods?.[gameId], download = initial.persistent?.downloads?.files?.[downloadId];
  const matcher = util.findModByRef;
  need(mods && Object.values(mods).every(owner => owner?.state !== 'installing'), 'CONTEXT_CHANGED_OR_BUSY');
  function verifyContext(state) {
    need(matchesPrivateOrigin(state, selectors, args) && profile?.modState?.[modId]?.enabled === true
      && state.persistent.mods[gameId] === mods && state.persistent.profiles[profileId] === profile
      && state.persistent.downloads.files[downloadId] === download
      && state.session?.collections?.activeSession === undefined
      && state.session?.notifications?.dialogs?.length === 0
      && typeof matcher === 'function' && util.findModByRef === matcher, 'CONTEXT_CHANGED_OR_BUSY');
  }
  verifyContext(initial);
  const root = path.join(args.stagingPath, modId), recipePath = path.join(root, 'collection.json');
  reviewedTrackedPins(review, mods[modId].rules);
  const verifyRoot = await proveStagedReview(args.stagingPath, modId, review);
  const handle = await fs.open(recipePath, 'r');
  let bytes;
  try {
    const stat = await handle.stat();
    need(stat.isFile() && stat.size > 0 && stat.size <= 4 * 1024 * 1024, 'RECIPE_LIMIT');
    bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      need(bytesRead > 0, 'RECIPE_DIGEST');
      offset += bytesRead;
    }
    need((await handle.stat()).size === stat.size
      && sha(bytes) === review.recipeSHA256, 'RECIPE_DIGEST');
  } finally { await handle.close(); }
  const recipe = JSON.parse(bytes.toString('utf8')), findModByRef = matcher.bind(util);
  const {rows, tags} = selectedMembers(recipe, review.required, mods, profile.modState, findModByRef);
  const ordering = observedOrdering(recipe, tags, findModByRef);
  const grouped = new Map();
  const stagedPatchTargets = review.patches.map(patch => {
    const owner = tags.get(patch.tag), rel = patch.destination.replaceAll('\\', '/');
    need(owner, 'PATCH_OWNER_MISSING');
    if (!grouped.has(owner)) grouped.set(owner, Object.create(null));
    const targets = grouped.get(owner);
    need(!Object.hasOwn(targets, rel), 'PATCH_TARGET_REPEATED');
    targets[rel] = patch.targetSHA256;
    return {assetPath:patch.assetPath, nativeId:owner.id,
      path:path.join(args.stagingPath, owner.installationPath, ...rel.split('/')), sha256:patch.targetSHA256};
  });
  const patchProofs = [];
  for (const [owner, stagedRootFiles] of grouped)
    patchProofs.push(await proveStagedReview(args.stagingPath, owner.installationPath, {stagedRootFiles}));
  function verifyProofs() {
    verifyRootInventory(root, review.stagedRootFiles);
    verifyRoot();
    patchProofs.forEach(verify => verify());
    admit.revalidate(admission);
  }
  function revalidate() {
    verifyProofs();
    verifyContext(api.getState());
  }
  revalidate();
  const result = {...args, candidateArchiveSHA256:review.candidateArchiveSHA256,
    installedRecipe:{path:recipePath, sha256:review.recipeSHA256},
    nativeInstallSpecs:{schemaVersion:1, asarSHA256:admission.appAsarSha256, helperSHA256:adapter.sha256, rows},
    stagedPatchTargets, ordering, nativeEffects:false, diskDeploymentVerified:false};
  need(Buffer.byteLength(JSON.stringify(result)) <= 2 * 1024 * 1024, 'OUTPUT_LIMIT');
  return {result, revalidate, verifyProofs};
}

async function readNativeInstallSpecs(...args) {
  return (await prepareNativeInstallSpecs(...args)).result;
}

module.exports = {readNativeInstallSpecs, prepareNativeInstallSpecs};
