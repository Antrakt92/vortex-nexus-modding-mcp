'use strict';

const {createHash}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {win32}=require('node:path');
const ROOTS=['gamePath','stagingPath','downloadPath'];

const ownerKey=value=>value.normalize('NFC').toUpperCase();

// LevelPersist separates storage paths with ###. A trailing # shifts
// the delimiter. ReduxPersistorIPC follows inherited keys on hydration.
function persistentSegment(id) {
  return typeof id==='string' && id.length>0 && id.isWellFormed()
    && !/###|#$|\ufffd|[\x00-\x1f\x7f]/.test(id) && !Object.hasOwn(Object.prototype,id);
}

function safeComponent(part) {
  return typeof part==='string' && part.length>0 && part.length<=255
    && !/[. ]$|[<>:"/\\|?*\x00-\x1f\x7f]|~\d+(?:\.|$)/.test(part)
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part);
}

function checkOwnerPaths(context,code) {
  const folders=ROOTS.map(k=>{
    const raw=context[k];
    const parts=raw.slice(3).replace(/[\\/]$/, '').split(/[\\/]/);
    if(parts.some(part=>!safeComponent(part))) throw Error(code);
    return ownerKey(win32.resolve(raw));
  });
  const ids=ROOTS.map(k=>context.filesystemIds[k]);
  if (new Set(folders).size!==3 || new Set(ids).size!==3
    || ids.some(id=>!/^(?:0|[1-9]\d*):[1-9]\d*$/.test(id))
    || folders.some((dir,i)=>folders.some((other,j)=>i!==j && other.startsWith(dir+'\\')))) throw Error(code);
  return context;
}

const gameId = 'cyberpunk2077';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const positive = value => Number.isSafeInteger(value) && value > 0;
const need = (ok, code) => { if (!ok) throw Error('OWNER_UPDATE_' + code); };

// Compare the projected Windows directory names only. Physical directory
// identity, links and contents still require the independent disk check.
function stageKey(leaf) {
  need(safeComponent(leaf), 'STAGE_PATH');
  return ownerKey(leaf);
}

function index(rows) {
  need(Array.isArray(rows) && rows.length <= 12000 && rows.every(row => id(row?.id)), 'INVENTORY');
  need(new Set(rows.map(row => ownerKey(row.id))).size === rows.length, 'AMBIGUOUS_ID');
  return new Map(rows.map(row => [row.id, row]));
}

// Read every local owner of a selected archive. Other games are not in the
// release projection and must still be excluded by native archiveReferences.
function switchScope(mods,pairs) {
  need(Array.isArray(pairs) && pairs.length>=1 && pairs.length<=10,'INPUT');
  const selected=new Set(), archives=new Map(), byKey=new Map();
  for(const pair of pairs) {
    need(pair && same(Object.keys(pair).sort(),['nextId','priorId']),'PAIR');
    for(const key of [pair.priorId,pair.nextId]) {
      const row=mods.get(key);
      need(row && !selected.has(key),'PAIR');
      need(persistentSegment(key),'PERSISTENCE_KEY');
      const archive=row.archiveId;
      need(typeof archive==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(archive),'SOURCE');
      need(!byKey.has(ownerKey(archive)),'LINEAGE');
      byKey.set(ownerKey(archive),archive);
      selected.add(key);
      archives.set(archive,[key]);
    }
  }
  const additional=[];
  for(const mod of mods.values()) {
    if(selected.has(mod.id) || typeof mod.archiveId!=='string') continue;
    const archive=byKey.get(ownerKey(mod.archiveId));
    if(archive===undefined) continue;
    need(archive===mod.archiveId && persistentSegment(mod.id),'ARCHIVE_ALIAS');
    archives.get(archive).push(mod.id);
    additional.push(mod.id);
  }
  const modIds=[...selected,...additional];
  need(modIds.length<=20,'TARGETS');
  // Unicode lowercase equivalence can differ from the uppercase inventory key.
  need(new Set(modIds.map(id=>id.toLowerCase())).size===modIds.length,'AMBIGUOUS_ID');
  return {modIds,archives,additional,selected};
}

// Use the same order for physical rollback samples as for the native read.
function protectedSwitchMods(mods,pairs) {
  return switchScope(mods,pairs).modIds.map(id=>mods.get(id));
}

function prepareSwitchScope({state,stateSHA256,pairs}) {
  need(state?.gameId===gameId && id(state.profileId) && digest(state)===stateSHA256
    && state.nativeEffects===false && state.diskDeploymentVerified===false
    && state.raw?.serializationSchema==='sorted-object-keys-arrays-ordered-Date-ISO-v1','CONTEXT');
  const {modIds,additional}=switchScope(index(state.raw.mods),pairs);
  return {status:'review_required',arguments:{gameId,modIds,expectedStateSHA256:stateSHA256},
    additionalOwners:additional.length,nativeEffects:false,flagsAuthorized:false};
}

function inspect(snapshot, pairs, priorEnabled = true) {
  const {context, state, stateSHA256, deploymentManifestSHA256, lifecycle} = snapshot;
  const {profileId} = checkOwnerPaths(context,'OWNER_UPDATE_CONTEXT');
  need(context.gameId === gameId && state?.gameId === gameId && state.profileId === profileId
    && state.automation?.deploy === false && state.nativeEffects === false && state.diskDeploymentVerified === false
    && sha(deploymentManifestSHA256) && digest(state) === stateSHA256
    && state.raw?.serializationSchema === 'sorted-object-keys-arrays-ordered-Date-ISO-v1', 'CONTEXT');
  const {raw} = state;
  const mods = index(raw.mods), downloads = index(raw.downloads), profiles = index(raw.profiles);
  const profile = profiles.get(profileId);
  need(profile?.gameId === gameId && sha(profile.recordSHA256) && profile.modState
    && typeof profile.modState === 'object' && !Array.isArray(profile.modState), 'PROFILE');
  need(lifecycle?.protocol === 'vortex-agent/1' && lifecycle.gameId === gameId && lifecycle.profileId === profileId
    && lifecycle.metadataOnly === true && lifecycle.effectsAllowed === false && lifecycle.unknownProfileFlagCount === 0
    && lifecycle.profileCount === profiles.size && lifecycle.modCount === mods.size, 'LIFECYCLE');
  const targets = index(lifecycle.mods);
  const scope=switchScope(mods,pairs);
  need(targets.size===scope.modIds.length && scope.modIds.every(key=>targets.has(key)),'TARGETS');
  const canonicalMods = new Map([...mods.keys()].map(id=>[ownerKey(id),id]));
  need(persistentSegment(profileId) && [...targets.keys()].every(persistentSegment), 'PERSISTENCE_KEY');
  for (const candidate of profiles.values()) {
    if (candidate.gameId !== gameId) continue;
    for (const flag of Object.keys(candidate.modState)) {
      const known = canonicalMods.get(ownerKey(flag));
      need(known === undefined || known === flag, 'FLAG_ALIAS');
      need(persistentSegment(flag), 'PERSISTENCE_KEY');
    }
  }
  const projects = new Set();
  const requires = new Map();
  let ruleCount = 0, matcherChecks = 0;
  const stageCounts = new Map(), refreshing = new Set();
  for (const mod of mods.values()) {
    need(Array.isArray(mod.rules) && mod.rules.every(r=>typeof r?.type==='string'), 'RULE_COVERAGE');
    const count = mod.rules.filter(rule=>rule.type==='requires').length;
    requires.set(mod.id,count);
    matcherChecks += count*targets.size;
    ruleCount += mod.rules.length;
    const leaf = stageKey(mod.installationPath);
    stageCounts.set(leaf, (stageCounts.get(leaf) ?? 0) + 1);
    // 2.12 refreshMods strips any one character followed by installing.
    const refreshed = mod.installationPath.replace(/.installing$/i, '');
    if (refreshed !== mod.installationPath) refreshing.add(ownerKey(refreshed));
    const present = Object.hasOwn(profile.modState, mod.id);
    const enabled = present ? profile.modState[mod.id]?.enabled : false;
    need(typeof enabled === 'boolean' && mod.enabled === enabled && sha(mod.recordSHA256), 'FLAGS');
  }

  need(ruleCount === lifecycle.ruleCount && matcherChecks === lifecycle.matcherChecks, 'RULE_COVERAGE');

  need(lifecycle.stateSHA256 === stateSHA256, 'LIFECYCLE_GENERATION');
  function owner(key, enabled) {
    const references=scope.archives.get(mods.get(key).archiveId);
    const row = mods.get(key), target = targets.get(key);
    need(row?.nativeIdMismatch === undefined && row?.state === 'installed' && row.enabled === enabled && typeof row.type === 'string' && row.type !== 'collection'
      && id(row.installationPath) && same(row.rules, []) && same(row.fileOverrides, []), 'OWNER');
    const leaf = stageKey(row.installationPath);
    need(!/.installing$/i.test(row.installationPath) && !refreshing.has(leaf)
      && stageCounts.get(leaf) === 1, 'STAGE_ALIAS');
    const attr = row.attributes, archive = downloads.get(row.archiveId);
    need(attr?.source === 'nexus' && attr.downloadGame === gameId && positive(attr.modId) && positive(attr.fileId)
      && archive?.state === 'finished' && sha(archive.recordSHA256), 'SOURCE');
    need(target?.installationState === 'installed' && target.activeEnabled === enabled
      && target.archiveId === row.archiveId && target.type === row.type
      && Array.isArray(target.archiveReferences) && target.archiveReferences.length===references.length
      && target.archiveReferences.every(ref=>ref?.gameId===gameId && same(ref,{gameId,modId:ref.modId}))
      && same(new Set(target.archiveReferences.map(r=>r.modId)),new Set(references))
      && Array.isArray(target.incomingRequires) && Array.isArray(target.profiles), 'BINDING');
    const flags = index(target.profiles);
    for (const candidate of profiles.values()) {
      if (candidate.gameId !== gameId) continue;
      const present = Object.hasOwn(candidate.modState, key);
      if (!present && candidate.id !== profileId) continue;
      const flag = flags.get(candidate.id);
      need(flag?.gameId === gameId && flag.pendingRemove === false && flag.present === present
        && typeof flag.enabled === 'boolean' && flag.enabled === (present ? candidate.modState[key]?.enabled : false), 'BINDING');
      flags.delete(candidate.id);
    }
    need(flags.size === 0, 'BINDING');
    const matched = new Map();
    for (const rule of target.incomingRequires) {
      const consumer = mods.get(rule?.ownerId);
      need(consumer && consumer.type === rule.ownerType && consumer.enabled === false && !targets.has(consumer.id), 'DEPENDENCY');
      const count = (matched.get(consumer.id) ?? 0) + 1;
      need(count <= requires.get(consumer.id), 'RULE_COVERAGE');
      matched.set(consumer.id,count);
    }
    return row;
  }

  for (const pair of pairs) {
    const prior = owner(pair.priorId, priorEnabled), next = owner(pair.nextId, false);
    const project = prior.attributes.modId;
    need(!projects.has(project) && project === next.attributes.modId && prior.attributes.fileId !== next.attributes.fileId
      && prior.type === next.type && prior.archiveId !== next.archiveId, 'LINEAGE');
    projects.add(project);
  }
  for(const key of scope.additional) {
    const variant=owner(key,false);
    const primary=mods.get(scope.archives.get(variant.archiveId)[0]);
    const attr=variant.attributes;
    need(variant.type===primary.type && attr.modId===primary.attributes.modId && attr.fileId===primary.attributes.fileId
      && typeof attr.fileMD5==='string' && /^[a-f0-9]{32}$/.test(attr.fileMD5)
      && attr.fileMD5===primary.attributes.fileMD5,'ARCHIVE_VARIANT');
  }
  for (const row of mods.values()) {
    if (row.enabled && projects.has(Number(row.attributes?.modId))) need(scope.selected.has(row.id), 'EXTRA_PROVIDER');
  }
}

const deployNeed=(ok,code)=>{if(!ok) throw Error('OWNER_DEPLOY_'+code);};
// Caller has validated the full state and pair identities with previewOwnerUpdate.
function switchOwners(before,pairs) {
  const mods=before.state.raw.mods;
  const rollback=protectedSwitchMods(new Map(mods.map(mod=>[mod.id,mod])),pairs);
  const selected=new Set(rollback.map(mod=>mod.id));
  const others=mods.filter(m=>m.enabled && !selected.has(m.id));
  const ordered=rollback.concat(others);
  deployNeed(others.length+pairs.length<=500 && ordered.length<=510,'OWNERS');
  const providers=new Map(), refreshing=new Set();
  for(const mod of mods) {
    deployNeed(safeComponent(mod.installationPath),'TREE');
    const key=ownerKey(mod.installationPath);
    providers.set(key,providers.has(key)?null:mod);
    // Stock refreshMods strips any one character followed by installing.
    const normalized=mod.installationPath.replace(/.installing$/i,'');
    if(normalized!==mod.installationPath) refreshing.add(ownerKey(normalized));
  }
  for(const mod of ordered) {
    const key=ownerKey(mod.installationPath);
    deployNeed(mod.state==='installed' && providers.get(key)===mod
      && !/.installing$/i.test(mod.installationPath) && !refreshing.has(key),'TREE');
  }
  return ordered;
}

// Only an exact enabled ID is an unambiguous edge in the release projection.
// Hints, tags, inactive IDs and compound references need the native matcher.
function ordering(enabled) {
  const edges = new Map(), incoming = new Map();
  for (const id of enabled.keys()) {
    edges.set(id,new Set());
    incoming.set(id,0);
  }
  let edgeCount = 0, unresolved = 0;
  for (const {id,rules} of enabled.values()) for (const {type,reference} of rules) {
    if (type !== 'before' && type !== 'after') continue;
    if (!reference || typeof reference!=='object' || Array.isArray(reference) || !same(Object.keys(reference),['id']) || !enabled.has(reference.id)) { unresolved++; continue; }
    const [from,to] = type === 'before' ? [id,reference.id] : [reference.id,id];
    if (edges.get(from).has(to)) continue;
    edges.get(from).add(to);
    incoming.set(to,incoming.get(to)+1);
    edgeCount++;
  }
  const queue = [...enabled.keys()].filter(id => !incoming.get(id));
  for (let i=0; i<queue.length; i++) {
    for (const target of edges.get(queue[i])) {
      incoming.set(target,incoming.get(target)-1);
      if (!incoming.get(target)) queue.push(target);
    }
  }
  return {edgeCount, unresolved, cycleDetected:queue.length !== enabled.size};
}

function orderReview(enabled) {
  const order=ordering(enabled), reasons=[];
  // Release projections omit the reference of a declared conflict.
  if ([...enabled.values()].some(row => row.rules.some(rule => rule.type === 'conflicts')))
    reasons.push('UNRESOLVED_CONFLICT_RULE');
  if (order.cycleDetected) reasons.push('ORDER_CYCLE');
  if (order.unresolved) reasons.push('UNRESOLVED_ORDER');
  return {order,reasons};
}

// The exact same pair ordering must drive the plan, both writes and recovery.
function switchStep(switchGuard,phase) {
  const {requestPrefix,pairs}=switchGuard;
  const prior=phase==='disable' || phase==='restore';
  const base=phase==='recover' ? requestPrefix.slice(0,-5) : requestPrefix;
  return {operation:'set_mods_enabled',enabled:phase!=='disable',requestId:base+'-'+phase,
    modIds:pairs.map(pair=>prior ? pair.priorId : pair.nextId),switchGuard:structuredClone(switchGuard)};
}

function validSelection(pairs,requestPrefix) {
  if(typeof requestPrefix!=='string' || !/^[a-z0-9_-]{8,65}$/.test(requestPrefix)
    || !Array.isArray(pairs) || !pairs.length || pairs.length>10) return false;
  const base=requestPrefix.endsWith('-undo') ? requestPrefix.slice(0,-5) : requestPrefix;
  if(base.length<8 || base.length>60 || base.endsWith('-undo'))return false;
  const keys=new Set();
  for(const pair of pairs) {
    if(!pair || !same(Object.keys(pair).sort(),['nextId','priorId'])) return false;
    for(const key of [pair.priorId,pair.nextId]) {
      if(!id(key) || !persistentSegment(key) || keys.has(ownerKey(key))) return false;
      keys.add(ownerKey(key));
    }
  }
  return true;
}

function switchPhase(step) {
  const g=step?.switchGuard;
  if(!g || !same(Object.keys(g).sort(),['filesSHA256','lifecycleSHA256','manifestSHA256','pairs','requestPrefix','stateSHA256'])
    || !validSelection(g.pairs,g.requestPrefix) || ![g.stateSHA256,g.lifecycleSHA256,g.manifestSHA256,g.filesSHA256].every(sha)) return null;
  const phases=['disable','enable','restore'];
  if(g.requestPrefix.endsWith('-undo') && g.requestPrefix.length>=13) phases.push('recover');
  const {requestId,modIds,enabled}=step;
  for(const phase of phases) {
    const expected=switchStep(g,phase);
    if(requestId===expected.requestId && enabled===expected.enabled && same(modIds,expected.modIds)) return phase;
  }
  return null;
}

function switchPlan(context,guard,recovery) {
  const phases=recovery ? [recovery] : ['disable','enable'];
  return {version:1,context:structuredClone(context),steps:phases.map(phase=>switchStep(guard,phase)),deploy:null};
}

function validSwitchPlan(plan) {
  const phase=switchPhase(plan?.steps?.[0]);
  return plan?.context?.gameId===gameId && ['disable','restore','recover'].includes(phase)
    && same(plan,switchPlan(plan.context,plan.steps[0].switchGuard,phase==='disable'?undefined:phase));
}

// Check order on both sides. A reference can resolve only after switching
// and still prevent the original selection from being reconstructed.
function switchOrderReview(mods,pairs) {
  function review(active,inactive) {
    const ids=new Set(pairs.map(pair=>pair[active]));
    const excluded=new Set(pairs.map(pair=>pair[inactive]));
    const owners=mods.filter(m=>ids.has(m.id) || m.enabled && !excluded.has(m.id));
    return orderReview(new Map(owners.map(m=>[m.id,m])));
  }
  const current=review('priorId','nextId'), projected=review('nextId','priorId');
  return {order:projected.order,reasons:[...new Set([...current.reasons,...projected.reasons])]};
}

function switchLifecycleSHA256(snapshot,pairs) {
  const {lifecycle}=snapshot;
  // Historical receipts keep the original observation order. Hash the
  // selected rows in the order that the native matcher reads this direction.
  const byId=new Map(lifecycle.mods.map(row=>[row.id,row]));
  const {modIds}=switchScope(new Map(snapshot.state.raw.mods.map(row=>[row.id,row])),pairs);
  return digest({...lifecycle,mods:modIds.map(id=>byId.get(id))});
}

function guardedPreview(snapshot,pairs,requestPrefix) {
  need(validSelection(pairs,requestPrefix),'INPUT');
  inspect(snapshot,pairs);
  const {context,stateSHA256,deploymentManifestSHA256:manifestSHA256}=snapshot;
  const lifecycleSHA256=switchLifecycleSHA256(snapshot,pairs);
  const filesSHA256=snapshot.switchFilesSHA256;
  need(sha(filesSHA256),'FILES');
  const guard={requestPrefix,pairs,stateSHA256,lifecycleSHA256,manifestSHA256,filesSHA256};
  const plan=switchPlan(context,guard);
  return {status:'review_required',nativeEffects:false,plan,stateSHA256,lifecycleSHA256,
    deploymentManifestSHA256:manifestSHA256,switchFilesSHA256:filesSHA256};
}

module.exports={orderReview,switchOrderReview,switchLifecycleSHA256,switchOwners,ownerKey,persistentSegment,safeComponent,checkOwnerPaths,protectedSwitchMods,prepareSwitchScope,
  inspect,guardedPreview,switchStep,switchPlan,switchPhase,validSwitchPlan,validSelection};
