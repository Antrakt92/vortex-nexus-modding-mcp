'use strict';

const {isDeepStrictEqual} = require('node:util');
const {proveStagedReview} = require('./collection-wizard-tracked.cjs');
const {validDownloadId} = require('./download-identity.cjs');
const {relativePayloadPath} = require('./own-zip.cjs');

const LIMITS = Object.freeze({patches:4096,installedOwners:4096,matcherCalls:262144});
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const tags = /^[A-Za-z0-9_-]{1,200}$/;
const sha = /^[a-f0-9]{64}$/;
const need = (condition, code) => { if (!condition) throw Error('PRIVATE_PATCH_CHECK_' + code); };

function patchRules(review,rules) {
  need(Array.isArray(review?.patches) && review.patches.length <= LIMITS.patches && Array.isArray(rules),'INPUT_INVALID');
  const patchRules = new Map(), destinations = new Set();
  const byTag = new Map(rules.map(rule => [rule?.reference?.tag,rule]));
  need(byTag.size === rules.length,'RULE_AMBIGUOUS');
  for (const patch of review.patches) {
    const tag = patch?.tag, rule = byTag.get(tag);
    need(rule?.type === 'requires' && typeof tag === 'string' && tags.test(tag)
      && typeof patch.destination === 'string' && typeof patch.targetSHA256 === 'string'
      && sha.test(patch.targetSHA256),'INPUT_INVALID');
    need(!patch.destination.includes('/\\') && !patch.destination.includes('\\/'),'INPUT_INVALID');
    relativePayloadPath(patch.destination.replaceAll('\\','/').replace(/[!#&'()—]/g,'x'));
    const key = tag + ':' + patch.destination.replaceAll('\\','/').toLowerCase();
    need(!destinations.has(key),'DESTINATION_AMBIGUOUS');
    destinations.add(key);
    patchRules.set(tag,rule);
  }
  return patchRules;
}

function selectionReader(util,patchRules,readInstalledMods) {
  const nativeFind = util?.findModByRef, nativeSpec = util?.ruleInstallSpec;
  return () => {
    need(typeof nativeFind === 'function' && typeof nativeSpec === 'function'
      && util.findModByRef === nativeFind && util.ruleInstallSpec === nativeSpec,'MATCHER_UNAVAILABLE');
    const installed = readInstalledMods();
    need(record(installed),'OWNER_INVENTORY_UNAVAILABLE');
    const entries = Object.entries(structuredClone(installed));
    need(entries.length <= LIMITS.installedOwners
      && (entries.length + 1) * patchRules.size <= LIMITS.matcherCalls,'MATCHER_LIMIT');
    need(entries.every(([id,owner]) => validDownloadId(id) && record(owner)),'OWNER_INVENTORY_INVALID');
    const full = Object.fromEntries(entries);
    return new Map([...patchRules].map(([tag,rule]) => {
      const source = structuredClone(rule), reference = source.reference;
      const spec = nativeSpec.call(util,source);
      need(record(spec) && Object.keys(spec).every(key => ['installerChoices','fileList','patches'].includes(key)),
        'INSTALL_SPEC_INVALID');
      // The native helper may return a different owner via the tag shortcut
      // and its own priority rules. A direct Nexus ID join misses these.
      // An omitted source prevents Vortex from recording an idHint.
      const winner = nativeFind.call(util,reference,full,undefined,spec);
      const matches = [];
      for (const [id,owner] of entries) {
        const found = nativeFind.call(util,reference,{[id]:owner},undefined,spec);
        need(found === undefined || found === owner,'MATCHER_RESULT_INVALID');
        if (found) matches.push({id,owner});
      }
      if (winner === undefined && matches.length === 0) return [tag,{status:'no_reuse'}];
      const selected = matches.find(row => row.owner === winner);
      need(selected !== undefined,'MATCHER_RESULT_INVALID');
      if (matches.length !== 1) return [tag,{status:'ambiguous',matches}];
      const {id,owner} = selected;
      if (owner.id !== id || owner.state !== 'installed' || owner.type === 'collection'
        || (owner.archiveId != null && !validDownloadId(owner.archiveId)))
        return [tag,{status:'unavailable',id,owner}];
      return [tag,{id,owner}];
    }));
  };
}

function matchesNativeAsset(description,destination,assetPath) {
  if (typeof description !== 'string' || /[\\/]/.test(description)) return false;
  try { relativePayloadPath(description.replace(/[!#&'()—]/g,'x')); }
  catch { return false; }
  // Stock applies the staged delta from patches/<rule.reference.description>/.
  // An absent or different label can leave a newly installed owner unpatched.
  return assetPath === `patches/${description}/${destination}.diff`;
}

async function assessPrivatePatchTargets({review,rules,readInstalledMods,stagingPath,util}) {
  const members = patchRules(review,rules);
  if (members.size === 0) return {rows:[],revalidate() {}};
  const readSelection = selectionReader(util,members,readInstalledMods);
  let observed;
  try { observed = readSelection(); }
  catch { observed = null; }
  const physical = [], rows = [];
  for (const {tag,destination,targetSHA256,assetPath} of review.patches) {
    const selected = observed?.get(tag);
    const normalized = destination.replaceAll('\\','/');
    const archiveId = selected?.owner?.archiveId;
    const row = {tag,ownerId:selected?.id ?? null,archiveId:validDownloadId(archiveId) ? archiveId : null,
      destination:normalized,targetSHA256,status:selected ? selected.status : 'unavailable'};
    if (!matchesNativeAsset(members.get(tag).reference.description,normalized,assetPath)) {
      row.status = 'unavailable';
    } else if (selected && !selected.status) {
      try {
        physical.push(await proveStagedReview(stagingPath,selected.owner.installationPath,
          {stagedRootFiles:{[normalized]:targetSHA256}}));
        row.status = 'verified';
      } catch (error) {
        row.status = error?.message === 'COLLECTION_WIZARD_TRACKED_REVIEW_STAGED_CHANGED' ? 'stale' : 'unavailable';
      }
    }
    rows.push(row);
  }
  const revalidate = () => {
    need(observed !== null && isDeepStrictEqual(readSelection(),observed),'OWNER_SELECTION_CHANGED');
    physical.forEach(check => check());
  };
  if (observed !== null) revalidate();
  return {rows,revalidate};
}

module.exports = {assessPrivatePatchTargets,LIMITS};
