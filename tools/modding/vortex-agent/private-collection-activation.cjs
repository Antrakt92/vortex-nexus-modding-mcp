'use strict';

const { supportsPrivateCollection } = require('./official-vortex-hosts.cjs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { inspect, normalizeLabel: normalize } = require('./collection-wizard-dom.cjs');
function privateRevisionLabel(t, owner) {
  return normalize(t('Revision {{number}}{{forceRevision}}', {
    replace:{number:owner.attributes?.version ?? '0',forceRevision:''},
  }));
}

// The card exposes only a rendered name and revision. Both must identify the
// requested installed collection uniquely after the same whitespace folding.
function matchesUniquePrivateCard(view, owners, modId, util, t) {
  if (!view.name || !view.revisionLabel || !Object.hasOwn(owners, modId)) return false;
  const matches = owner => owner?.type === 'collection' && owner.state === 'installed'
    && normalize(util.renderModName(owner, {version:false})) === view.name
    && privateRevisionLabel(t, owner) === view.revisionLabel;
  return matches(owners[modId]) && !Object.entries(owners).some(([id, owner]) => id !== modId && matches(owner));
}

const { completedSessionProof } = require('./collection-wizard-native.cjs');
const { build } = require('./paths.cjs');
const { validDownloadId } = require('./download-identity.cjs');
const { readCollectionReleaseState, fitsReleaseCapture, modRecordDigest } = require('./collection-release-state.cjs');
const {
  readTrackedReview, reviewedTrackedPins, proveStagedReview, proveTrackedPatchTargets,
  trackedSessionMismatch, proveTrackedDownloads,
} = require('./collection-wizard-tracked.cjs');
const { matchesPrivateRootDownload, verifyRootInventory } = require('./private-collection-stage.cjs');
const {assessPrivatePatchTargets} = require('./private-collection-patch-check.cjs');

const need = (condition, code) => { if (!condition) throw Error('COLLECTION_WIZARD_PRIVATE_' + code); };
const busyDownload = new Set(['started', 'init', 'finalizing', 'pending', 'queued']);

function privateRootDownloadProjection(state, args) {
  const download = state.persistent?.downloads?.files?.[args.downloadId];
  const owner = state.persistent?.mods?.[args.gameId]?.[args.modId];
  const exact = owner?.state === 'installed' && owner.type === 'collection' && owner.archiveId === args.downloadId
    && owner.installationPath === args.modId && matchesPrivateRootDownload(download, args.gameId, args.modId);
  return exact ? { state: download.state, localPath: download.localPath, gameId: args.gameId,
    ambiguous: false, ownerId: args.modId, archiveId: args.downloadId } : { ambiguous: true };
}

// The ordinary inventory is also hashed by the qualified update renderer.
// Keep the optional origin evidence separate and use one native state read.
function readReleaseWithPrivateRoots(api, selectors, args) {
  const state = api.getState();
  const result = readCollectionReleaseState({getState:()=>state}, selectors, args);
  const privateRootMatches = [];
  for (const mod of result.raw.mods) {
    if (mod.type !== 'collection' || !mod.enabled || !validDownloadId(mod.archiveId)) continue;
    const origin = privateRootDownloadProjection(state, {gameId:args.gameId,modId:mod.id,downloadId:mod.archiveId});
    if (origin.ambiguous === false) privateRootMatches.push(mod.id);
  }
  const response = {...result,privateRootMatches};
  need(fitsReleaseCapture(response), 'RELEASE_STATE_LIMIT');
  return response;
}

function matchesPrivateOrigin(state, selectors, args) {
  const { gameId, profileId } = args;
  const profile = state.persistent?.profiles?.[profileId];
  return gameId === 'cyberpunk2077' && selectors.activeGameId(state) === gameId
    && selectors.activeProfileId(state) === profileId && profile?.gameId === gameId
    && state.settings?.profiles?.nextProfileId === profileId
    && privateRootDownloadProjection(state, args).ambiguous === false;
}

async function provePrivateReusedOwners(stagingPath, review, readMods, memberDigests) {
  const rows = review.reusedOwners;
  if (rows === undefined) return { owners: new Map(), revalidate() {} };
  need(Array.isArray(rows) && rows.length > 0 && rows.length <= 20, 'REUSED_OWNERS_INVALID');
  const required = new Set(review.required.map(member => member.tag));
  const owners = new Map();
  const ids = new Set();
  const proofs = [];
  let files = 0;
  for (const row of rows) {
    need(row && typeof row === 'object' && Object.keys(row).length === 4
      && typeof row.tag === 'string' && required.has(row.tag) && !owners.has(row.tag)
      && typeof row.modId === 'string' && row.modId.length > 0 && row.modId.length <= 512
      && !ids.has(row.modId) && validDownloadId(row.archiveId)
      && row.files && typeof row.files === 'object' && !Array.isArray(row.files), 'REUSED_OWNER_INVALID');
    const names = Object.keys(row.files);
    files += names.length;
    need(names.length > 0 && files <= 4096
      && new Set(names.map(name => name.toLowerCase())).size === names.length
      && names.every(name => /^[a-f0-9]{64}$/.test(row.files[name])), 'REUSED_OWNER_FILES_INVALID');
    const readOwner = () => {
      const mods = readMods();
      const owner = Object.hasOwn(mods, row.modId) ? mods[row.modId] : undefined;
      need(owner?.state === 'installed' && owner.type !== 'collection' && owner.archiveId === row.archiveId,
        'REUSED_OWNER_CHANGED');
      return owner;
    };
    const { installationPath } = readOwner();
    const verifyFiles = await proveStagedReview(stagingPath, installationPath, { stagedRootFiles: row.files }, memberDigests?.get(row.tag));
    const verify = () => {
      need(readOwner().installationPath === installationPath, 'REUSED_OWNER_CHANGED');
      verifyFiles();
      verifyRootInventory(path.join(stagingPath, installationPath), row.files);
    };
    verify();
    proofs.push(verify);
    owners.set(row.tag, { modId: row.modId, archiveId: row.archiveId });
    ids.add(row.modId);
  }
  return { owners, revalidate: () => proofs.forEach(verify => verify()) };
}

// A retained variant is already off in the target profile. Its working
// counterpart (possibly a local patch on another archive) stays in rollback.
function validRetention(row) {
  const pin = row.retainedRollback;
  if (pin === undefined) return true;
  return row.rollbackRootId === undefined && row.rollbackTag === undefined && pin
    && Object.keys(pin).sort().join(',') === 'archiveId,files,modId,profileSHA256,recordSHA256'
    && validDownloadId(pin.modId) && validDownloadId(pin.archiveId)
    && [pin.profileSHA256,pin.recordSHA256].every(v=>typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
    && pin.files && typeof pin.files === 'object' && !Array.isArray(pin.files);
}

function checkRetention(row,mods,profiles,profileId) {
  const pin = row.retainedRollback;
  const rollback = profiles[row.rollbackProfileId];
  const owner = mods[pin.modId];
  const ids = [row.modId,...(row.legacyOwners ?? []).map(o=>o.modId)];
  const same = row.modId === pin.modId;
  // Stock 2.12 queryUserReplace may remove a disabled variant before Done.
  // A working copy on a different archive does not protect the canonical one.
  need(Object.entries(profiles).some(([id,p])=>id !== profileId && p?.id === id
    && p.gameId === profiles[profileId]?.gameId && ids.some(key=>p.modState?.[key]?.enabled === true)),
  'VARIANT_CANONICAL_RETENTION_UNPROVEN');
  need(profiles[profileId]?.gameId && rollback?.gameId === profiles[profileId].gameId
    && rollback.modState?.[pin.modId]?.enabled === true && modRecordDigest(rollback) === pin.profileSHA256
    && ids.every(id=>id === pin.modId || rollback.modState[id]?.enabled !== true),
  'VARIANT_RETAINED_PROFILE_CHANGED');
  need(owner?.id === pin.modId && owner.state === 'installed' && owner.type !== 'collection'
    && owner.archiveId === pin.archiveId && modRecordDigest(owner) === pin.recordSHA256
    && (same ? isDeepStrictEqual(row.files,pin.files)
      : !ids.includes(pin.modId) && owner.archiveId !== mods[row.modId]?.archiveId),
  'VARIANT_RETAINED_OWNER_CHANGED');
  const flags = profiles[profileId].modState;
  need(flags && [...ids,pin.modId].every(id=>!Object.hasOwn(flags,id) || flags[id]?.enabled === false),
    'VARIANT_RETAINED_OWNER_ACTIVE');
}

// A new variant may change the result of an otherwise unchanged requires
// rule. Keep the actual stock selection for every enabled rollback consumer.
function rollbackSelections(profile,mods,util) {
  const selections = [];
  for (const [id,flag] of Object.entries(profile.modState)) {
    if (!flag?.enabled) continue;
    need(Object.hasOwn(mods,id) && mods[id]?.state === 'installed','VARIANT_ROLLBACK_CONSUMER_CHANGED');
    for (const rule of mods[id].rules ?? []) {
      if (rule.type !== 'requires' || rule.ignored) continue;
      need(selections.length < 512,'VARIANT_ROLLBACK_RULE_LIMIT');
      const target = util.findModByRef(structuredClone(rule.reference),mods,undefined,util.ruleInstallSpec(rule));
      need(target && Object.hasOwn(mods,target.id) && mods[target.id] === target
        && profile.modState[target.id]?.enabled === true,'VARIANT_ROLLBACK_DEPENDENCY_UNRESOLVED');
      selections.push([id,structuredClone(rule),target.id]);
    }
  }
  return selections;
}

async function provePrivateVariantMigration(api,args,prepared,bindings,util) {
  const {review,rules,patchRows} = prepared;
  const planned = review.variantMigration === undefined ? [] : review.variantMigration;
  need(Array.isArray(planned) && (planned.length > 0 || review.variantMigration === undefined)
    && planned.length <= 9 && planned.every(row => row &&
    Object.keys(row).every(key=>['files','legacyOwners','modId','retainedRollback','rollbackProfileId','rollbackRootId','rollbackTag','tag'].includes(key))
    && validDownloadId(row.modId) && validDownloadId(row.tag) && row.files && typeof row.files === 'object'
    && validRetention(row) && validDownloadId(row.rollbackProfileId) && row.rollbackProfileId !== args.profileId
    && (row.rollbackRootId === undefined && row.rollbackTag === undefined
      || validDownloadId(row.rollbackRootId) && validDownloadId(row.rollbackTag))
    && (row.legacyOwners === undefined || Array.isArray(row.legacyOwners) && row.legacyOwners.length <= 8
      && row.legacyOwners.every(owner=>owner && Object.keys(owner).sort().join(',') === 'files,modId'))), 'VARIANT_PLAN_INVALID');
  const migrated = new Map(planned.map(row=>[row.tag,row]));
  need(migrated.size === planned.length, 'VARIANT_PLAN_INVALID');
  const newTags = new Set(patchRows.filter(row=>row.status === 'no_reuse').map(row=>row.tag));
  // Unpatched file lists are admitted only for an explicitly retained canonical
  // owner with a complete unchanged tree. Never infer eligibility from MD5 alone.
  const listOnly = new Map();
  for (const row of planned) {
    if (newTags.has(row.tag)) continue;
    const rule = rules.find(r=>r.reference.tag === row.tag);
    const list = rule?.fileList;
    need(row.retainedRollback?.modId === row.modId && !row.legacyOwners?.length
      && !patchRows.some(r=>r.tag === row.tag) && !review.patches?.some(p=>p.tag === row.tag)
      && !Object.keys(rule?.patches ?? {}).length && Array.isArray(list) && list.length > 0
      && list.length === Object.keys(row.files).length, 'VARIANT_FILE_LIST_REQUIRED');
    const digests = new Map(list.map(f=>[f.path.replaceAll('\\','/'),f.md5]));
    need(digests.size === list.length && Object.keys(row.files).every(k=>digests.has(k))
      && !review.reusedOwners?.some(o=>o.tag === row.tag), 'VARIANT_FILE_LIST_MISMATCH');
    listOnly.set(row.tag,digests);
    newTags.add(row.tag);
  }
  need(planned.length - listOnly.size <= 8, 'VARIANT_PLAN_INVALID');
  const readState = () => api.getState().persistent;
  const readMods = () => readState().mods[args.gameId];
  const rollbackRules = new Map(planned.filter(row=>row.rollbackRootId !== undefined).map(row=>{
    const root = readMods()[row.rollbackRootId];
    const rules = root?.rules?.filter(rule=>rule.type === 'requires' && !rule.ignored && rule.reference?.tag === row.rollbackTag);
    need(root?.type === 'collection' && root.state === 'installed' && rules?.length === 1,'VARIANT_ROLLBACK_ROOT_CHANGED');
    return [row.tag,structuredClone(rules[0])];
  }));
  const verifyRollback = (row,mods,profiles) => {
    if (row.retainedRollback) return checkRetention(row,mods,profiles,args.profileId);
    const expected = rollbackRules.get(row.tag);
    if (!expected) return;
    const root = mods[row.rollbackRootId];
    const current = root?.rules?.filter(rule=>rule.type === 'requires' && !rule.ignored && rule.reference?.tag === row.rollbackTag);
    need(root?.type === 'collection' && root.state === 'installed'
      && profiles[row.rollbackProfileId]?.modState?.[row.rollbackRootId]?.enabled === true
      && current?.length === 1 && isDeepStrictEqual(current[0],expected)
      && util.findModByRef(structuredClone(expected.reference),mods,undefined,util.ruleInstallSpec(expected))?.id === row.modId,
    'VARIANT_ROLLBACK_ROOT_CHANGED');
  };
  const checkCollision = binding => {
    const mods = readMods();
    const candidates = Object.entries(mods).filter(([,owner])=>owner.archiveId === binding.downloadId);
    const row = migrated.get(binding.tag);
    if (!row) {
      need(candidates.length === 0, 'VARIANT_REVIEW_REQUIRED');
      return;
    }
    const profiles = readState().profiles;
    const rule = rules.find(candidate=>candidate.reference.tag === row.tag);
    if (listOnly.has(row.tag)) {
      need(util.findModByRef(structuredClone(rule.reference),mods,undefined,util.ruleInstallSpec(structuredClone(rule))) === undefined,
        'VARIANT_FILE_LIST_OWNER_EXISTS');
    }
    const old = mods[row.modId];
    const oldList = old?.attributes?.fileList;
    const newList = rule?.fileList;
    const newSpec = util.ruleInstallSpec(rule);
    const ids = new Set([row.modId,...(row.legacyOwners ?? []).map(owner=>owner.modId)]);
    need(candidates.length === 1+(row.legacyOwners?.length ?? 0) && ids.size === candidates.length
      && candidates.every(([id,owner])=>{
        const singleton = {[id]:owner};
        return ids.has(id) && owner.id === id && owner.state === 'installed' && owner.type !== 'collection'
          && util.findModByRef({id},singleton) === owner
          && util.findModByRef({id},singleton,undefined,newSpec) === undefined
          && (id === row.modId || profiles[args.profileId]?.modState?.[id]?.enabled !== true);
      }), 'VARIANT_COLLISION_CHANGED');
    if (row.retainedRollback) {
      need(profiles[args.profileId]?.gameId === args.gameId, 'VARIANT_RETAINED_PROFILE_CHANGED');
      verifyRollback(row,mods,profiles);
      return;
    }
    need(old?.archiveId === binding.downloadId
      && profiles[args.profileId]?.modState?.[row.modId]?.enabled === true
      && profiles[row.rollbackProfileId]?.gameId === args.gameId
      && profiles[row.rollbackProfileId].modState?.[row.modId]?.enabled === true, 'VARIANT_COLLISION_CHANGED');
    if (rollbackRules.has(row.tag)) verifyRollback(row,mods,profiles);
    else need(Array.isArray(oldList) && oldList.length > 1 && Array.isArray(newList)
      && !isDeepStrictEqual(oldList,newList)
      && isDeepStrictEqual([...oldList].sort((a,b)=>a.path.localeCompare(b.path)),
        [...newList].sort((a,b)=>a.path.localeCompare(b.path)))
      && util.findModByRef(rule.reference,mods,undefined,util.ruleInstallSpec({...rule,fileList:oldList})) === old,
    'VARIANT_ROLLBACK_RULE_REQUIRED');
  };
  const selected = bindings.filter(binding=>newTags.has(binding.tag));
  need([...migrated.keys()].every(tag=>selected.some(binding=>binding.tag===tag)), 'VARIANT_PLAN_INVALID');
  if (selected.length === 0) return null;
  const requireManualDeployment = () => {
    need(api.getState().settings?.automation?.deploy === false, 'VARIANT_AUTODEPLOY_ENABLED');
  };
  const verifyCollisions = () => {
    if (planned.length > 0) requireManualDeployment();
    selected.forEach(checkCollision);
  };
  verifyCollisions();
  if (planned.length === 0) return {verifyBefore:verifyCollisions,ownerIds:[]};
  const bindingsByTag = new Map(selected.map(row=>[row.tag,row]));
  const proofs = planned.flatMap(row=>[row,...(row.legacyOwners ?? [])].map(owner=>({modId:owner.modId,files:owner.files,
    archiveId:bindingsByTag.get(row.tag).downloadId})));
  const retained = planned.filter(row=>row.retainedRollback);
  const rollbackId = retained[0]?.rollbackProfileId;
  need(!retained.length || planned.every(row=>row.rollbackProfileId === rollbackId),
    'VARIANT_COMMON_ROLLBACK_REQUIRED');
  const selections = () => rollbackSelections(readState().profiles[rollbackId],readMods(),util);
  const originalSelections = retained.length ? selections() : undefined;
  const verifySelections = () => {
    if (retained.length) need(isDeepStrictEqual(selections(),originalSelections),'VARIANT_ROLLBACK_SELECTION_CHANGED');
  };
  for (const {tag,modId,retainedRollback:pin} of retained) {
    const targets = review.patches?.filter(p=>p.tag === tag);
    const paths = new Set(Object.keys(pin.files).map(name=>name.toLowerCase()));
    if (!listOnly.has(tag)) need(targets?.length && targets.every(p=>paths.has(p.destination.replaceAll('\\','/').toLowerCase())),
      'VARIANT_RETAINED_TARGET_MISSING');
    if (modId !== pin.modId) {
      need(!bindings.some(b=>b.downloadId === pin.archiveId), 'VARIANT_RETAINED_ARCHIVE_SHARED');
      proofs.push({modId:pin.modId,files:pin.files,archiveId:pin.archiveId});
    }
  }
  const owners = new Map(proofs.map(row=>[row.modId,structuredClone(readMods()[row.modId])]));
  need(owners.size === proofs.length && proofs.length <= 20,'VARIANT_PLAN_INVALID');
  const proofRows = proofs.map((row,index)=>({...row,tag:`retained-${index}`}));
  const memberDigests = new Map();
  for (const {tag,modId} of planned) {
    if (listOnly.has(tag)) memberDigests.set(proofRows.find(row=>row.modId===modId).tag,listOnly.get(tag));
  }
  const oldReview = {required:proofRows.map(({tag})=>({tag})),reusedOwners:proofRows};
  const proveOld = async () => {
    const proof = await provePrivateReusedOwners(args.stagingPath,oldReview,readMods,memberDigests);
    const verify = () => {
      const mods = readMods();
      need([...owners].every(([id,owner])=>isDeepStrictEqual(mods[id],owner)), 'VARIANT_OWNER_CHANGED');
      planned.forEach(row=>verifyRollback(row,mods,readState().profiles));
      verifySelections();
      proof.revalidate();
    };
    verify();
    return verify;
  };
  const verifyRetained = await proveOld();
  const verifyBefore = () => { verifyCollisions(); verifyRetained(); };
  const ownerIds = [...owners.keys()];
  // Stock can timestamp a redundant disable on any canonical sibling,
  // including an absent prior flag. Never normalize a separate local ZIP.
  const disableIds = planned
    .flatMap(row=>[row.modId,...(row.legacyOwners ?? []).map(o=>o.modId)]);
  const verifyAfter = () => {
    requireManualDeployment();
    retained.forEach(row=>verifyRollback(row,readMods(),readState().profiles));
    verifySelections();
    const flags = readState().profiles[args.profileId]?.modState;
    need(flags && ownerIds.every(id=>flags[id]?.enabled !== true), 'VARIANT_OLD_OWNER_ENABLED');
  };
  verifyBefore();
  const proveNew = async session => {
    const rows = planned.filter(row=>listOnly.has(row.tag)).map(({tag,files,modId})=>{
      const id = session.mods['requires_'+tag].modId;
      need(id !== modId && !owners.has(id),'VARIANT_FILE_LIST_OLD_OWNER');
      return {tag,files,modId:id,archiveId:bindingsByTag.get(tag).downloadId};
    });
    if (!rows.length) return undefined;
    const proof = await provePrivateReusedOwners(args.stagingPath,{required:rows,reusedOwners:rows},readMods,listOnly);
    return proof.revalidate;
  };
  return {verifyBefore,verifyRetained,verifyAfter,proveOld,proveNew,ownerIds,disableIds};
}

function normalizeVariantDisables(current,before,profileId,ownerIds) {
  for (const id of ownerIds) {
    const flags = current[profileId].modState;
    const prior = before[profileId].modState?.[id];
    const row = flags?.[id];
    if (isDeepStrictEqual(row,prior)) continue;
    if (row?.enabled !== false || !Number.isSafeInteger(row.disabledTime) || row.disabledTime <= 0) continue;
    const {enabled,disabledTime,...remaining} = row;
    const {enabled:priorEnabled,disabledTime:priorTime,...priorRemaining} = prior ?? {};
    if (!isDeepStrictEqual(remaining,priorRemaining)) continue;
    if (prior === undefined) delete flags[id];
    else flags[id] = prior;
  }
}

const patchRowReady = row => row.status === 'verified' || row.status === 'no_reuse';
const privatePatchTargets = (api, args, review, rules, util) => assessPrivatePatchTargets({
  review,rules,stagingPath:args.stagingPath,util,
  readInstalledMods:() => api.getState().persistent.mods[args.gameId],
});

// Stock 2.12 InstallManager checks the first matching requires per owner.
// Final logical names are resolved at install time, so include all possible
// same-page predecessors when no newestFileId has priority.
function dependencyRisks(state, args, util, bindings, selection) {
  need(typeof util.lookupFromDownload === 'function' && typeof util.testModReference === 'function',
    'DEPENDENCY_MATCHER_UNAVAILABLE');
  const mods = Object.entries(state.mods[args.gameId]);
  const profiles = Object.values(state.profiles).filter(p=>p.gameId === args.gameId);
  const candidates = mods.map(([,m])=>m).filter(m=>m.type !== 'collection');
  const risks = [];
  let checks = 0;
  const matches = (item,ref) => {
    need(++checks <= 200000, 'DEPENDENCY_SCAN_LIMIT');
    const result = util.testModReference(item,structuredClone(ref));
    need(typeof result === 'boolean','DEPENDENCY_MATCHER_UNAVAILABLE');
    return result;
  };
  for (const [i,{modId,fileId,downloadId}] of bindings.entries()) {
    if (selection[i].existingOwner) continue;
    need(selection[i].nativeDownloadMatches,'DEPENDENCY_DOWNLOAD_MISMATCH');
    const lookup = util.lookupFromDownload(state.downloads.files[downloadId]);
    need(lookup && Number(lookup.modId) === modId && Number(lookup.fileId) === fileId,
      'DEPENDENCY_DOWNLOAD_MISMATCH');
    const newest = candidates.find(({attributes:a})=>a?.newestFileId === fileId && a.fileId !== fileId);
    const previous = newest ? [newest] : candidates.filter(({attributes:a})=>
      Number(a?.modId) === modId && a.fileId !== fileId);
    need(previous.length <= 64,'DEPENDENCY_SCAN_LIMIT');
    for (const old of previous) {
      for (const [ownerId,owner] of mods) {
        if (ownerId === args.modId) continue;
        const rules = owner.rules ?? [];
        const ruleIndex = rules.findIndex(rule=>rule.type === 'requires' && rule.ignored !== true
          && matches(old,rule.reference));
        if (ruleIndex < 0) continue;
        const ref = rules[ruleIndex].reference;
        if (ref.id !== undefined && Object.keys(ref).every(k=>['id','archiveId','versionMatch','idHint'].includes(k))) continue;
        if (matches(lookup,ref)) continue;
        need(risks.length < 100,'DEPENDENCY_RISK_LIMIT');
        const prior = Number(old.attributes?.fileId);
        risks.push({nexusFileId:fileId,previousFileId:Number.isSafeInteger(prior) && prior > 0 ? prior : null,
          byNewestFileId:!!newest,ownerId,ruleIndex,
          enabledProfiles:profiles.filter(p=>p.modState?.[ownerId]?.enabled === true).length,
          active:state.profiles[args.profileId].modState?.[ownerId]?.enabled === true});
      }
    }
  }
  return risks;
}

async function inspectSelection(api, selectors, args, util, rules, originals, review, proveArchive) {
  const ids = args.selectionFileIds;
  need(Array.isArray(ids) && ids.length > 0 && ids.length <= 16 && new Set(ids).size === ids.length
    && ids.every(id => Number.isSafeInteger(id) && id > 0), 'SELECTION_SCOPE');
  const selected = rules.filter(rule => ids.includes(originals.get(rule.reference.tag)?.fileId));
  const pins = selected.map(rule => originals.get(rule.reference.tag));
  need(selected.length === ids.length && new Set(pins.map(pin => pin.fileId)).size === ids.length, 'SELECTION_SCOPE');
  need(['findModByRef','ruleInstallSpec','findDownloadByRef'].every(key => typeof util[key] === 'function')
    && typeof proveArchive === 'function', 'SELECTION_UNAVAILABLE');
  const initial = api.getState().persistent;
  const rootProof = await proveArchive({downloadId:args.downloadId,size:review.candidateArchiveBytes,sha256:review.candidateArchiveSHA256});
  const staged = await proveStagedReview(args.stagingPath,args.modId,review);
  const proof = await proveTrackedDownloads({rules:selected,pins,readState:()=>api.getState(),selectors,util,proveArchive});
  const mods = initial.mods[args.gameId], files = initial.downloads.files;
  const selection = selected.map((rule,i) => {
    const ref = structuredClone(rule.reference);
    const download = util.findDownloadByRef(ref,files);
    const owner = util.findModByRef(ref,mods,undefined,util.ruleInstallSpec(structuredClone(rule)));
    const expected = proof.bindings[i];
    need(expected.tag === rule.reference.tag && (owner === undefined || (owner?.id && mods[owner.id] === owner)), 'SELECTION_INVALID');
    return {nexusFileId:expected.fileId,nativeDownloadMatches:download === expected.downloadId,
      existingOwner:owner !== undefined,existingUsesOriginal:owner?.archiveId === expected.downloadId};
  });
  const risks = args.checkDependencies ? dependencyRisks(initial,args,util,proof.bindings,selection) : undefined;
  proof.revalidate();
  rootProof();
  staged();
  verifyRootInventory(path.join(args.stagingPath,args.modId),review.stagedRootFiles);
  const current = api.getState().persistent;
  need(current.mods[args.gameId] === mods && current.downloads.files === files
    && current.profiles === initial.profiles, 'SELECTION_CHANGED');
  return {selection,...(risks && {dependencyRisks:risks}),selectionClear:selection.every(row=>row.nativeDownloadMatches && !row.existingOwner)};
}

async function readPrivateCollectionPatchTargets(api, selectors, args, admit, util, root = build, proveArchive) {
  const admission = await admit();
  need(supportsPrivateCollection(admission.hostVersion), 'HOST_UNREVIEWED');
  const review = readTrackedReview(path.join(root,'collection-review'),args.trackedReviewSHA256);
  const state = api.getState();
  need(matchesPrivateOrigin(state,selectors,args), 'LOCAL_ORIGIN_CHANGED');
  const rules = structuredClone(state.persistent.mods[args.gameId][args.modId].rules);
  const originals = new Map(reviewedTrackedPins(review,rules).map(row => [row.tag,row]));
  const proof = await privatePatchTargets(api,args,review,rules,util);
  if (args.checkDependencies) need(admission.hostVersion === '2.12.0' && args.selectionFileIds !== undefined,
    'DEPENDENCY_SELECTION_REQUIRED');
  const prediction = args.selectionFileIds === undefined ? {}
    : await inspectSelection(api,selectors,args,util,rules,originals,review,proveArchive);
  const current = api.getState();
  need(matchesPrivateOrigin(current,selectors,args)
    && isDeepStrictEqual(current.persistent.mods[args.gameId][args.modId].rules,rules), 'PATCH_PREFLIGHT_CONTEXT_CHANGED');
  admit.revalidate(admission);
  const blocked = proof.rows.filter(row => !patchRowReady(row));
  if (blocked.length === 0) proof.revalidate();
  const remediation = blocked.length === 0 ? undefined : blocked.every(row => row.status === 'stale')
    ? 'isolated_clean_install_required' : 'verify_candidate_owner';
  return {...prediction,status:blocked.length ? 'held' : 'ready',nativeEffects:false,
    checkedTargets:proof.rows.length,blockingTargets:blocked.length,truncated:proof.rows.length > 100,
    rows:[...blocked,...proof.rows.filter(patchRowReady)].slice(0,100).map(row => {
      const original = originals.get(row.tag);
      return {...row,nexusModId:original.modId,nexusFileId:original.fileId,
        canonicalArchiveBytes:original.size,canonicalArchiveSHA256:original.sha256};
    }),...(remediation && {remediation})};
}

async function preparePrivateCollectionActivation(api, selectors, args, admit, proveArchive, root = build, util) {
  need(typeof args.modId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(args.modId)
    && validDownloadId(args.downloadId), 'ACTIVATION_ID_INVALID');
  const admission = await admit();
  need(supportsPrivateCollection(admission.hostVersion), 'HOST_UNREVIEWED');
  const readReview = digest => readTrackedReview(path.join(root, 'collection-review'), digest);
  const review = readReview(args.trackedReviewSHA256);
  const initial = api.getState();
  need(matchesPrivateOrigin(initial, selectors, args), 'LOCAL_ORIGIN_CHANGED');
  const profilesBefore = structuredClone(initial.persistent.profiles);
  const votesBefore = structuredClone(initial.persistent.collections?.pendingVotes);
  const rules = structuredClone(initial.persistent.mods[args.gameId][args.modId].rules);
  const targets = reviewedTrackedPins(review, rules);
  const patchReadiness = await privatePatchTargets(api,args,review,rules,util);
  need(patchReadiness.rows.every(patchRowReady),'PATCH_TARGETS_HELD');
  const archive = await proveArchive({
    downloadId: args.downloadId, size: review.candidateArchiveBytes, sha256: review.candidateArchiveSHA256,
  });
  const staged = await proveStagedReview(args.stagingPath, args.modId, review);
  const proveReused = (ownerReview = review) => provePrivateReusedOwners(args.stagingPath, ownerReview,
    () => api.getState().persistent.mods[args.gameId]);
  const reused = await proveReused();

  const ownerPath = path.join(args.stagingPath, args.modId);
  function verifyFiles() {
    admit.revalidate(admission);
    archive();
    staged();
    verifyRootInventory(ownerPath, review.stagedRootFiles);
  }
  function validate() {
    verifyFiles();
    reused.revalidate();
    patchReadiness.revalidate();
    const state = api.getState();
    need(matchesPrivateOrigin(state, selectors, args), 'LOCAL_ORIGIN_CHANGED');
    need(state.persistent.nexus?.userInfo != null, 'NEXUS_AUTH_REQUIRED');
    const { session, persistent } = state;
    need(session?.collections && session.collections.activeSession === undefined
      && session.notifications?.dialogs?.length === 0
      && !Object.values(persistent.downloads.files).some(download => busyDownload.has(download.state))
      && !Object.values(persistent.mods[args.gameId]).some(mod => mod.state === 'installing'), 'HOST_BUSY');
    need(isDeepStrictEqual(persistent.profiles, profilesBefore)
      && Object.values(persistent.profiles).every(profile => profile.modState?.[args.modId]?.enabled !== true)
      && isDeepStrictEqual(persistent.collections?.pendingVotes, votesBefore), 'ACTIVATION_BASELINE_CHANGED');
    const flags = persistent.profiles[args.profileId].modState;
    need(!Object.entries(persistent.mods[args.gameId]).some(([id, mod]) =>
      mod.type === 'collection' && flags?.[id]?.enabled === true), 'COMPETING_COLLECTION_ENABLED');
    need(isDeepStrictEqual(persistent.mods[args.gameId][args.modId].rules, rules), 'ACTIVATION_RULES_CHANGED');
    return targets;
  }
  validate();
  return { hostVersion:admission.hostVersion, validate, verifyFiles, targets, rules, review, readReview, profilesBefore, votesBefore, proveReused, patchRows:patchReadiness.rows };
}

function finishReuseReview(prepared, digest, session, plan, installedMods) {
  const { reusedOwners: original = [], ...originalReview } = prepared.review;
  const amendment = prepared.readReview(digest);
  const { reusedOwners: reviewed, ...unchangedReview } = amendment;
  need(isDeepStrictEqual(unchangedReview, originalReview) && Array.isArray(reviewed)
    && reviewed.length > original.length && reviewed.length <= 20, 'FINISH_REUSE_REVIEW_SCOPE_CHANGED');
  const byTag = new Map(reviewed.map(row => [row?.tag, row]));
  need(byTag.size === reviewed.length && original.every(row => isDeepStrictEqual(byTag.get(row.tag), row)),
    'FINISH_REUSE_REVIEW_SCOPE_CHANGED');
  const originalTags = new Set(original.map(row => row.tag));
  const selected = new Map(plan.bindings.map(row => [row.tag, row.downloadId]));
  for (const [tag, row] of byTag) {
    if (originalTags.has(tag)) continue;
    const member = session?.mods?.['requires_' + tag];
    const owner = typeof member?.modId === 'string' && Object.hasOwn(installedMods, member.modId)
      ? installedMods[member.modId] : undefined;
    need(selected.has(tag) && member?.type === 'requires' && member.status === 'installed'
      && row.modId === member.modId && owner?.state === 'installed' && owner.type !== 'collection'
      && owner.archiveId === row.archiveId && owner.archiveId !== selected.get(tag), 'FINISH_REUSE_OWNER_MISMATCH');
  }
  return amendment;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForObservation(read, now, pause, timeoutMs, pollMs, timeoutCode) {
  const deadline = now() + timeoutMs;
  for (;;) {
    need(now() < deadline, timeoutCode);
    const result = read();
    const remaining = deadline - now();
    need(remaining > 0, timeoutCode);
    if (result !== undefined) return result;
    await pause(Math.min(pollMs, Math.ceil(remaining)));
  }
}

// Create this once at extension startup. Vortex 2.11 retains remote revision
// metadata on its InstallDriver between sessions, even after the wizard closes.
function createPrivateCollectionStart(api, selectors, voteGuard, {
  util, getDocument = () => typeof document === 'object' ? document : null, inspectDOM = inspect,
} = {}) {
  let fresh = true;
  let inFlight, postprocessTicket, staged;
  const t = (...values) => api.translate(...values);
  const sameStage = args => Boolean(staged && ['stageRequestId', 'gameId', 'profileId', 'modId',
    'downloadId', 'trackedReviewSHA256'].every(key => staged[key] === args[key]));
  const profileMatches = (state, args) => selectors.activeGameId(state) === args.gameId
    && selectors.activeProfileId(state) === args.profileId
    && state.settings?.profiles?.nextProfileId === args.profileId
    && selectors.lastActiveProfileForGame?.(state, args.gameId) === args.profileId;

  function stagedControl(args) {
    if (!voteGuard || !sameStage(args)) return {status:'restart_required'};
    const waitingForPrompt = () => staged.committedAt === undefined || performance.now() - staged.committedAt < 5000;
    const refuse = () => { staged = undefined; return {status:'restart_required'}; };
    if (staged.waitingForEnable && !waitingForPrompt()) return refuse();
    if (!staged.committed || !staged.observed) return waitingForPrompt() ? {status:'pending'} : refuse();
    const state = api.getState();
    if (!profileMatches(state, args) || !matchesPrivateOrigin(state, selectors, args)
      || state.session?.collections?.activeSession !== undefined
      || !Array.isArray(state.session?.notifications?.dialogs)
      || !state.persistent.nexus?.userInfo
      || Object.values(state.persistent.profiles).some(profile => profile.modState?.[args.modId]?.enabled === true))
      return refuse();
    if (state.session.notifications.dialogs.length) return {status:'dialog_pending'};
    if (Object.values(state.persistent.downloads.files).some(download => busyDownload.has(download.state))
      || Object.values(state.persistent.mods[args.gameId]).some(mod => mod.state === 'installing'))
      return {status:'pending'};
    const {profiles, mods} = state.persistent;
    const profileName = profiles[args.profileId]?.name;
    if (!normalize(profileName)) return refuse();
    const profileLabel = normalize(t('{{name}} (Current)', {replace:{name:profileName}}));
    const createLabels = ['', t(' (Recommended by curator)')].map(recommended =>
      normalize(t('Create new profile{{recommended}}', {replace:{recommended}})));
    if (!profileLabel || createLabels.includes(profileLabel) || Object.entries(profiles).some(([id, profile]) =>
      id !== args.profileId && profile?.gameId === args.gameId && normalize(profile.name) === profileLabel))
      return refuse();

    const ticket = staged;
    const view = inspectDOM(getDocument(), {t, profileLabel, observeDisabledStart:true});
    if (ticket !== staged) return refuse();
    if (view.status === 'idle' || view.reason === 'wizard_not_visible')
      return waitingForPrompt() && !staged.control ? {status:'pending'} : refuse();
    if (view.status !== 'observed' || view.phase !== 'start' || view.selectedProfileLabel !== profileLabel
      || view.buttons?.length !== 2 || view.buttons[0].action !== 'later'
      || view.buttons[1].action !== 'install_now') return refuse();
    const disabled = view.buttons[1].enabled === false && view.candidate === null
      && (!staged.control || staged.waitingForEnable) && waitingForPrompt();
    const control = disabled ? view.disabledStart : view.candidate;
    if ((!disabled && view.buttons[1].enabled !== true)
      || !control?.modal || typeof control?.element?.click !== 'function') return refuse();
    if (!matchesUniquePrivateCard(view, mods[args.gameId], args.modId, util, t)) return refuse();
    if (ticket !== staged || ((disabled || ticket.waitingForEnable) && !waitingForPrompt())) return refuse();
    if (staged.control && (staged.control.element !== control.element || staged.control.modal !== control.modal)) return refuse();
    staged.control = {element:control.element, modal:control.modal};
    staged.waitingForEnable = disabled;
    if (disabled) return {status:'pending'};
    return {status:'ready',control:staged.control};
  }

  const invalidatePostprocess = () => {
    if (postprocessTicket) postprocessTicket.interfered = true;
  };
  const unrelatedCollection = () => {
    fresh = false;
    staged = undefined;
    if (inFlight) inFlight.interfered = true;
    invalidatePostprocess();
  };
  api.events.on('did-download-collection', unrelatedCollection);
  // An existing collection can Start from the stock Resume notification before
  // emitting will-install. Its early stop must invalidate the renderer too.
  api.events.on('cancel-dependency-install', unrelatedCollection);
  api.events.on('did-install-mod', (gameId, downloadId, modId) => {
    const state = api.getState();
    if (state.persistent?.mods?.[gameId]?.[modId]?.type !== 'collection') return;
    if (staged && !staged.observed && staged.gameId === gameId && staged.modId === modId
      && staged.downloadId === downloadId && profileMatches(state, staged)
      && matchesPrivateOrigin(state, selectors, staged)) {
      staged.observed = true;
    } else unrelatedCollection();
  });
  api.events.on('profile-will-change', () => {
    if (staged || inFlight || postprocessTicket) unrelatedCollection();
  });
  api.events.on('resume-collection', (game, mod) => {
    if (inFlight?.dispatching && inFlight.expectedResumeEvents === 1 && inFlight.gameId === game && inFlight.modId === mod) {
      inFlight.resumeEvents++;
    } else unrelatedCollection();
    fresh = false;
  });
  api.events.on('will-install-collection', (game, mod) => {
    if (inFlight?.issued && inFlight.gameId === game && inFlight.modId === mod
      && inFlight.resumeEvents === inFlight.expectedResumeEvents) {
      inFlight.startedEvents++;
      if (inFlight.startedEvents !== 1) invalidatePostprocess();
    } else unrelatedCollection();
    fresh = false;
  });
  api.events.on('collection-postprocess-complete', (game, mod) => {
    const ticket = postprocessTicket;
    if (!ticket || ticket.interfered || ticket.gameId !== game || ticket.modId !== mod
      || ticket.resumeEvents !== ticket.expectedResumeEvents || ticket.startedEvents !== 1) return;
    const session = api.getState().session?.collections?.activeSession;
    if (session?.gameId !== game || session.profileId !== ticket.profileId || session.collectionId !== mod
      || typeof session.sessionId !== 'string' || ticket.postprocessSessionId !== undefined) {
      invalidatePostprocess();
      return;
    }
    ticket.postprocessSessionId = session.sessionId;
  });

  async function start(args, prepared, effect, beforeCompletion, onRelease, {
    waitMs = 15000, now = () => performance.now(), pause = sleep,
  } = {}) {
    const control = start.assertAvailable(args);
    const ticket = { gameId:args.gameId, profileId:args.profileId, modId:args.modId, requestId:args.requestId, dispatching:false,
      expectedResumeEvents:control ? 0 : 1, resumeEvents:0, startedEvents:0, interfered:false, issued:false };
    inFlight = ticket;
    let lease, observeVote = true;
    onRelease(() => {
      try { lease?.release(); } finally { inFlight = undefined; }
    });
    const verify = () => {
      const observed = lease.observe();
      const state = api.getState();
      const session = state.session?.collections?.activeSession;
      need(matchesPrivateOrigin(state, selectors, args)
        && isDeepStrictEqual(state.persistent.collections?.pendingVotes, prepared.votesBefore),
      'ACTIVATION_CONTEXT_CHANGED');
      const profiles = structuredClone(state.persistent.profiles);
      const ownFlag = profiles[args.profileId]?.modState?.[args.modId];
      if (ownFlag) {
        const beforeFlag = prepared.profilesBefore[args.profileId].modState?.[args.modId];
        if (beforeFlag === undefined) delete profiles[args.profileId].modState[args.modId];
        else profiles[args.profileId].modState[args.modId] = beforeFlag;
      }
      if (prepared.variantMigration?.ownerIds.length && session !== undefined) {
        prepared.variantMigration.verifyRetained();
        normalizeVariantDisables(profiles,prepared.profilesBefore,args.profileId,prepared.variantMigration.disableIds);
      }
      need(isDeepStrictEqual(profiles, prepared.profilesBefore), 'ACTIVATION_PROFILE_DRIFT');
      need(observed.armed && !ticket.interfered && !observed.validationFailed && observed.rejected <= 1
        && ticket.resumeEvents === ticket.expectedResumeEvents && ticket.startedEvents <= 1, 'ACTIVATION_EVENT_DRIFT');
      if (session === undefined) return undefined;
      need(ticket.startedEvents === 1 && observed.rejected === 1 && ownFlag?.enabled === true
        && session.gameId === args.gameId && session.profileId === args.profileId
        && session.collectionId === args.modId && typeof session.sessionId === 'string' && session.sessionId.length > 0
        && session.totalRequired === prepared.targets.length && session.totalOptional === 0,
      'ACTIVATION_SESSION_CHANGED');
      return session.sessionId;
    };
    let sessionId;
    try {
      await effect(() => {
        lease = voteGuard.arm(state => observeVote && ticket.issued && !ticket.interfered
          && ticket.resumeEvents === ticket.expectedResumeEvents
          && state.session?.collections?.activeSession === undefined
          && matchesPrivateOrigin(state, selectors, args));
        try {
          ticket.dispatching = true;
          ticket.issued = true;
          postprocessTicket = ticket;
          if (control) {
            staged = undefined;
            control.element.click();
          } else need(api.events.emit('resume-collection', args.gameId, args.modId), 'NATIVE_LISTENER_MISSING');
        } finally {
          ticket.dispatching = false;
          fresh = false;
        }
      }, () => {
        need(inFlight === ticket && !ticket.interfered, 'FRESH_DRIVER_REQUIRED');
        prepared.validate();
        if (control) {
          const current = stagedControl(args).control;
          need(current?.element === control.element && current?.modal === control.modal, 'STAGED_CONTROL_CHANGED');
        } else need(fresh, 'FRESH_DRIVER_REQUIRED');
      });
      sessionId = await waitForObservation(verify, now, pause, waitMs, 100, 'ACTIVATION_SESSION_TIMEOUT');
    } finally {
      observeVote = false;
    }
    beforeCompletion(() => need(verify() === sessionId, 'ACTIVATION_SESSION_CHANGED'));
    return { modId: args.modId, downloadId: args.downloadId,
      trackedReviewSHA256: args.trackedReviewSHA256, sessionId, started: true,
      ...(control ? {stageRequestId:args.stageRequestId} : {}),
      rejectedUnaddressableVote: true, requiredCount: prepared.targets.length, installationCompleted: false };
  }
  start.assertAvailable = (args = {}) => {
    need(voteGuard && !inFlight, 'FRESH_DRIVER_REQUIRED');
    if (args.stageRequestId === undefined) {
      need(fresh, 'FRESH_DRIVER_REQUIRED');
      return undefined;
    }
    const result = stagedControl(args);
    need(result.status === 'ready', 'STAGED_CONTROL_UNVERIFIED');
    return result.control;
  };
  start.observeStage = (args, downloadId) => {
    if (!voteGuard || !fresh || !util?.renderModName || inFlight || staged) return;
    const state = api.getState();
    if (!profileMatches(state, args) || state.session?.collections?.activeSession !== undefined
      || Object.hasOwn(state.persistent?.mods?.[args.gameId] ?? {}, args.modId)
      || inspectDOM(getDocument(), {t}).status !== 'idle') return;
    fresh = false;
    staged = {stageRequestId:args.requestId, gameId:args.gameId, profileId:args.profileId, modId:args.modId,
      downloadId, trackedReviewSHA256:args.trackedReviewSHA256};
  };
  start.commitStage = (args, result) => {
    if (!sameStage({...args, stageRequestId:args.requestId, downloadId:result.downloadId})) return;
    staged.committed = true;
    staged.committedAt = performance.now();
  };
  start.stagedStatus = args => stagedControl(args).status;
  start.matchesActiveSession = (requestId, sessionId, active) => {
    return Boolean(postprocessTicket && !postprocessTicket.interfered && postprocessTicket.requestId === requestId
      && active?.sessionId === sessionId
      && active.collectionId === postprocessTicket.modId && active.profileId === postprocessTicket.profileId
      && active.gameId === postprocessTicket.gameId);
  };
  start.hasPostprocessWitness = (requestId, sessionId) => postprocessTicket?.postprocessSessionId === sessionId
    && start.matchesActiveSession(requestId, sessionId, api.getState().session?.collections?.activeSession);
  return start;
}

function privateFinishControl(api, util, args, {
  getDocument = () => typeof document === 'object' ? document : null, inspectDOM = inspect,
} = {}) {
  const t = (...values) => api.translate(...values);
  const view = inspectDOM(getDocument(), {t});
  const owners = api.getState().persistent?.mods?.[args.gameId];
  if (!owners?.[args.modId]) return {button:undefined,pending:false};
  const matches = view.status === 'observed' && view.phase === 'finish'
    && view.buttons.length === 1 && view.buttons[0].action === 'done'
    && matchesUniquePrivateCard(view, owners, args.modId, util, t);
  return {button:matches && view.buttons[0].enabled === true ? view.candidate?.element : undefined,
    pending:view.reason === 'wizard_not_visible' || matches && view.buttons[0].enabled === false};
}

async function finishPrivateCollection(api, selectors, util, args, binding, effect, beforeCompletion, onRelease, {
  getDocument = () => typeof document === 'object' ? document : null, inspectDOM = inspect, waitMs = 10000,
  controlWaitMs = binding?.stageRequestId === undefined ? 2500 : 10000, now = () => performance.now(), pause = sleep,
} = {}) {
  need(binding?.sessionId === args.sessionId && binding.gameId === args.gameId
    && binding.profileId === args.profileId && binding.modId === args.modId
    && binding.downloadId === args.downloadId && binding.trackedReviewSHA256 === args.trackedReviewSHA256,
  'FINISH_START_BINDING_REQUIRED');
  const { prepared, plan } = binding;
  const state = () => api.getState();
  const collections = () => state().session.collections;
  const activeFromStart = () => {
    const active = collections().activeSession;
    need(binding.matchesActiveSession?.(active) === true, 'FINISH_START_GENERATION_CHANGED');
    return active;
  };
  const installed = () => state().persistent.mods[args.gameId];
  const t = (...values) => api.translate(...values);
  const dom = () => inspectDOM(getDocument(), { t });
  const otherProfiles = profiles => Object.fromEntries(Object.entries(profiles)
    .filter(([id]) => id !== args.profileId));
  function verifyContext() {
    const current = state();
    need(matchesPrivateOrigin(current, selectors, args)
      && current.session.notifications?.dialogs?.length === 0
      && current.persistent.profiles[args.profileId]?.modState?.[args.modId]?.enabled === true
      && isDeepStrictEqual(current.persistent.collections?.pendingVotes, prepared.votesBefore)
      && isDeepStrictEqual(otherProfiles(current.persistent.profiles), otherProfiles(prepared.profilesBefore)),
    'FINISH_CONTEXT_CHANGED');
    prepared.variantMigration?.verifyAfter?.();
  }
  verifyContext();
  const initialActive = activeFromStart();
  const reuseDigest = args.reuseReviewSHA256;
  const requirePostprocess = () => {
    if (reuseDigest !== undefined) need(binding.postprocessVerified?.() === true, 'FINISH_REUSE_POSTPROCESS_REQUIRED');
    if (prepared.variantMigration?.ownerIds.length) need(binding.postprocessVerified?.() === true, 'FINISH_VARIANT_POSTPROCESS_REQUIRED');
  };
  requirePostprocess();
  const reuseReview = reuseDigest === undefined ? undefined
    : finishReuseReview(prepared, reuseDigest, initialActive, plan, installed());
  const reused = await prepared.proveReused(reuseReview);
  // Stock postprocessing may drop the previous game's hardlink. Hash the old
  // staged tree again after that controlled transition and bind its new stamps.
  const oldVariantFiles = await prepared.variantMigration?.proveOld?.();
  const sessionMismatch = raw => {
    if (raw?.sessionId !== args.sessionId || raw.collectionId !== args.modId
      || raw.profileId !== args.profileId || raw.gameId !== args.gameId) return 'IDENTITY';
    const { mods, profiles } = state().persistent;
    const flags = profiles[args.profileId]?.modState;
    return trackedSessionMismatch(raw, plan, mods[args.gameId], { complete: true, reusedOwners: reused.owners,
      isEnabled: id => Object.hasOwn(flags ?? {}, id) && flags[id]?.enabled === true });
  };
  const matchesSession = raw => sessionMismatch(raw) === null;
  verifyContext();
  const active = activeFromStart();
  const mismatch = sessionMismatch(active);
  need(mismatch === null, 'FINISH_SESSION_UNVERIFIED_' + mismatch);
  const snapshot = completedSessionProof(active);
  const newVariantFiles = await prepared.variantMigration?.proveNew?.(active);
  const patches = await proveTrackedPatchTargets(args.stagingPath, active, plan, installed, reused.owners);
  const control = () => privateFinishControl(api, util, args, {getDocument,inspectDOM});
  const { button } = await waitForObservation(() => {
    verifyContext();
    const current = activeFromStart();
    need(matchesSession(current) && completedSessionProof(current) === snapshot, 'FINISH_CONTROL_CHANGED');
    const observed = control();
    return observed.pending ? undefined : observed;
  }, now, pause, controlWaitMs, 50, 'FINISH_CONTROL_UNVERIFIED');
  need(button, 'FINISH_CONTROL_UNVERIFIED');
  const revalidateFiles = () => {
    prepared.verifyFiles(); plan.revalidate(); reused.revalidate(); patches();
    oldVariantFiles?.(); newVariantFiles?.();
  };
  function validate() {
    verifyContext();
    requirePostprocess();
    revalidateFiles();
    const raw = activeFromStart();
    need(matchesSession(raw) && completedSessionProof(raw) === snapshot && control().button === button,
      'FINISH_CONTROL_CHANGED');
  }

  let closeEvents = 0, dispatched = false;
  const onClose = (game, mod) => {
    if (dispatched && game === args.gameId && mod === args.modId) closeEvents++;
  };
  onRelease(() => api.events.removeListener('did-install-collection', onClose));
  api.events.on('did-install-collection', onClose);
  await effect(() => { dispatched = true; button.click(); }, validate);
  function finished() {
    verifyContext();
    const current = collections();
    if (current.activeSession !== undefined) {
      const active = activeFromStart();
      need(matchesSession(active) && completedSessionProof(active) === snapshot, 'FINISH_SESSION_CHANGED');
      return false;
    }
    const history = current.sessionHistory?.[args.sessionId];
    need(closeEvents === 1 && current.lastActiveSessionId === args.sessionId
      && matchesSession(history) && completedSessionProof(history) === snapshot, 'FINISH_HISTORY_UNVERIFIED');
    return dom().status === 'idle';
  }
  await waitForObservation(() => finished() ? true : undefined, now, pause, waitMs, 100, 'FINISH_TIMEOUT');
  beforeCompletion(() => {
    revalidateFiles();
    need(finished(), 'FINISH_HISTORY_UNVERIFIED');
  });
  return { modId: args.modId, downloadId: args.downloadId, trackedReviewSHA256: args.trackedReviewSHA256,
    ...(reuseDigest !== undefined && { reuseReviewSHA256: reuseDigest }),
    sessionId: args.sessionId, nativeTransitionVerified: true, transition: 'finished' };
}

module.exports = { privateRevisionLabel, matchesUniquePrivateCard, readReleaseWithPrivateRoots, provePrivateVariantMigration, matchesPrivateOrigin, privateRootDownloadProjection, preparePrivateCollectionActivation, provePrivateReusedOwners,
  createPrivateCollectionStart, privateFinishControl, finishPrivateCollection,readPrivateCollectionPatchTargets };
