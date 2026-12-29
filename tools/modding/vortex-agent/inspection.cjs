'use strict';
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const disk = require('node:fs');
const path = require('node:path');
const { insist, normalized, identity } = require('./guard.cjs');
const { resolveDownload, catalogSnapshot, gameDomainSnapshot, positiveId, INVENTORY_STATES } = require('./download-identity.cjs');
const { normalizeSession } = require('./collection-wizard-native.cjs');
const { ownerKey } = require('./owner-switch.cjs');
function externalChanges(api) {
  const scalar = value => ['string', 'number', 'boolean'].includes(typeof value) ? value : undefined;
  return (api.getState().session?.mods?.changes || []).map(item => Object.fromEntries(
    ['filePath', 'source', 'modTypeId', 'type', 'action', 'sourceModified', 'destModified'].map(key => [key, scalar(item[key])])));
}
function listDownloads(api, selectors, args, catalog) {
  const state = api.getState(), gameId = args.gameId ?? selectors.activeGameId(state);
  const games = gameDomainSnapshot(state, selectors);
  insist(typeof gameId === 'string' && games.hasGame(gameId), 'UNKNOWN_GAME');
  const states = new Set(args.states || INVENTORY_STATES);
  const snapshot = catalogSnapshot(catalog);
  return Object.entries(state.persistent?.downloads?.files || {}).filter(([, item]) => states.has(item?.state))
    .map(([id, item]) => ({ id, item, identity: resolveDownload(item, state, selectors, snapshot, games) }))
    .filter(({ identity }) => {
      if (args.requireGame) insist(identity.gameId || identity.games.length, 'INVENTORY_DOWNLOAD_GAME_UNKNOWN');
      return identity.gameId === gameId || identity.games.includes(gameId);
    })
    .sort((a, b) => (Number(b.item.startTime) || 0) - (Number(a.item.startTime) || 0)).slice(0, args.limit || 100)
    .map(({ id, item, identity }) => ({ id, name: typeof item.modInfo?.name === 'string' ? item.modInfo.name : typeof item.localPath === 'string' ? item.localPath : id,
      state: item.state, size: Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : null,
      progress: Number.isFinite(item.received) && item.size > 0 ? Math.round(item.received / item.size * 100) : 0,
      startTime: Number.isFinite(item.startTime) ? item.startTime : null,
      installedModId: item.installed?.gameId === gameId && typeof item.installed.modId === 'string' ? item.installed.modId : undefined,
      gameId: identity.gameId ?? undefined, nexusDomain: identity.domain ?? undefined,
      nexusModId: identity.ambiguous ? null : identity.modId, nexusFileId: identity.ambiguous ? null : identity.fileId,
      identityVerified: identity.complete, identityAmbiguous: identity.ambiguous || !identity.complete }));
}
function listMods(api, selectors, util, {gameId: requestedGame, limit = 100, enabledOnly, nameFilter}) {
  const state = api.getState(), gameId = requestedGame ?? selectors.activeGameId(state);
  insist(typeof gameId === 'string' && gameId.length > 0
    && (selectors.knownGames?.(state) || []).some(game => game.id === gameId), 'UNKNOWN_GAME');
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const gameMods = state.persistent?.mods;
  insist(gameMods === undefined || record(gameMods), 'MOD_LIST_STATE_INVALID');
  const mods = gameMods !== undefined && Object.hasOwn(gameMods, gameId) ? gameMods[gameId] : {};
  const profile = selectors.activeProfile(state);
  const flags = profile?.gameId === gameId ? profile.modState : undefined;
  insist(record(mods) && (flags === undefined || record(flags)), 'MOD_LIST_STATE_INVALID');

  const needle = nameFilter?.toLowerCase();
  const results = [];
  for (const [id, mod] of Object.entries(mods)) {
    insist(record(mod), 'MOD_LIST_STATE_INVALID');
    let enabled = false;
    if (flags !== undefined && Object.hasOwn(flags, id)) {
      const flag = flags[id];
      insist(record(flag) && Object.hasOwn(flag, 'enabled') && typeof flag.enabled === 'boolean', 'MOD_LIST_STATE_INVALID');
      enabled = flag.enabled;
    }
    if ((enabledOnly && !enabled) || results.length === limit) continue;
    const name = util.renderModName(mod.id === id ? mod : {...mod, id});
    insist(typeof name === 'string', 'MOD_LIST_STATE_INVALID');
    if (needle !== undefined && !name.toLowerCase().includes(needle)) continue;
    const installationState = typeof mod.state === 'string' ? mod.state : 'unknown';
    results.push({id, name, type: mod.type, version: mod.attributes?.version,
      enabled, installationState, installed: installationState === 'installed'});
  }
  return results;
}
function scanScope(state, gameId, profileId) {
  const profile = state.persistent?.profiles?.[profileId];
  return JSON.stringify(Object.entries(profile?.modState || {}).filter(([, mod]) => mod.enabled === true).map(([id]) => {
    const mod = state.persistent?.mods?.[gameId]?.[id]; return [id, mod?.state ?? null, mod?.installationPath ?? null, mod?.archiveId ?? null, mod?.type ?? null];
  }).sort((a, b) => a[0].localeCompare(b[0])));
}
function dialogs(api) {
  return (api.getState().session?.notifications?.dialogs || []).map(d => ({
    id: d.id, type: d.type, title: d.title,
    message: d.content?.message ?? d.content?.text ?? d.content?.bbcode ?? d.content?.md,
    actions: (d.actions || []).map(a => typeof a === 'string' ? a : { label: a.label }),
    defaultAction: d.defaultAction,
    // Never copy the value, defaultValue, choice or callback from an input control.
    input: (d.content?.input || []).map(i => ({ id: i.id, label: i.label })),
  }));
}
function nativeConflictState(state) {
  const deps = state.session?.dependencies;
  const count = Number.isSafeInteger(deps?.unsolvedConflictsCount) && deps.unsolvedConflictsCount >= 0
    ? deps.unsolvedConflictsCount : null;
  const flag = typeof deps?.hasUnsolvedConflicts === 'boolean' ? deps.hasUnsolvedConflicts : null;
  return { count, hasUnsolvedConflicts: flag, available: count !== null && flag !== null,
    consistent: count !== null && flag === (count > 0),
    conflictsCalculated: deps?.conflicts != null && typeof deps.conflicts === 'object' && !Array.isArray(deps.conflicts) };
}
function collectionHealth(api, selectors) {
  return collectionHealthFromState(api.getState(), selectors);
}

function collectionHealthFromState(state, selectors) {
  const gameId = selectors.activeGameId(state), profileId = selectors.activeProfileId(state);
  insist(typeof gameId === 'string' && gameId.length > 0
    && state.persistent?.profiles?.[profileId]?.gameId === gameId, 'CONFLICT_READ_REQUIRES_ACTIVE_GAME');
  const next = state.settings?.profiles?.nextProfileId;
  insist(next === undefined || next === profileId, 'NATIVE_CONFLICT_CONTEXT_UNSETTLED');
  const collections = state.session?.collections;
  const raw = collections?.activeSession;
  const record = value => value != null && typeof value === 'object' && !Array.isArray(value);
  const session = record(raw) && raw.gameId === gameId && raw.profileId === profileId ? raw : null;
  // The stock session is global. Counters from a previous profile cannot
  // describe this one, and their presence is different from an idle session.
  const available = record(collections) && (raw == null || session !== null);
  const counters = {};
  for (const key of ['totalRequired', 'totalOptional', 'downloadedCount', 'installedCount', 'failedCount', 'ignoredCount']) {
    counters[key] = Number.isSafeInteger(session?.[key]) && session[key] >= 0 ? session[key] : null;
  }
  return { nativeConflicts: nativeConflictState(state), collectionSession: {
    available,
    present: available ? session !== null : null,
    // The stock reducer omits stalled until the first explicit stall.
    stalled: session && session.stalled === undefined ? false
      : typeof session?.stalled === 'boolean' ? session.stalled : null,
    counters,
  }, recalculationVerified: false, diskDeploymentVerified: false };
}
const collectionWatchEpoch = randomBytes(32);
let collectionWatchers = 0;
const rendererNodes = new WeakMap();
let nextRendererNode = 0;
// These marks identify the three stock collection modal surfaces. Presence is
// a wake-up hint only. The existing controllers still own readiness and actions.
const rendererMarkers = {
  installNow: '.collections-instructions-canbereviewed',
  done: '#install-finished-dialog',
  downloadUpdate: '#install-changelog-dialog',
};
function rendererCollectionActivity(document) {
  const available = Boolean(document?.documentElement && typeof document.querySelector === 'function'
    && typeof document.defaultView?.MutationObserver === 'function');
  const prompts = {}, identities = [];
  for (const [name, selector] of Object.entries(rendererMarkers)) {
    const node = available ? document.querySelector(selector) : null;
    prompts[name] = available ? Boolean(node) : null;
    if (node && !rendererNodes.has(node)) rendererNodes.set(node, ++nextRendererNode);
    identities.push(node ? rendererNodes.get(node) : null);
  }
  return { renderer: { available, prompts }, identities };
}

const INSTALL_DIAGNOSIS_LIMIT = 1024;

function diagnosisId(value) {
  return typeof value === 'string' && value.length <= 512 && /^[^\x00-\x1f\x7f\\/<>:]+$/.test(value) ? value : null;
}

function displayLabel(value) {
  return diagnosisId(typeof value === 'string' ? value.trim().slice(0, 200) : null);
}

function collectionMemberIssue(state, gameId, profileId, memberKey, type, status, modId, row) {
  const owner = modId && Object.hasOwn(state.persistent?.mods?.[gameId] ?? {}, modId)
    ? state.persistent.mods[gameId][modId] : undefined;
  const profileMods = state.persistent.profiles[profileId].modState ?? {};
  const enabled = modId && Object.hasOwn(profileMods, modId) ? profileMods[modId]?.enabled : undefined;
  let issue = status;
  if (status === 'installed') {
    if (type !== 'requires') return null;
    if (owner?.state !== 'installed' || owner.type === 'collection') issue = 'required_owner_unverified';
    else if (enabled !== true) issue = enabled === false ? 'required_disabled' : 'required_flag_unknown';
    else return null;
  } else if (status === 'ignored' && type === 'recommends') return null;

  const rule = row?.rule, reference = rule?.reference, repo = reference?.repo;
  const nexusModId = positiveId(repo?.modId), nexusFileId = positiveId(repo?.fileId);
  const nexus = rule?.type === type && repo?.repository === 'nexus' && repo.gameId === gameId
    && nexusModId !== null && nexusFileId !== null ? {nexusModId, nexusFileId} : null;
  return {memberKey: diagnosisId(memberKey), type, nativeStatus: status, issue, installedModId: diagnosisId(modId),
    label: displayLabel(owner?.attributes?.customFileName) ?? displayLabel(owner?.attributes?.name)
      ?? displayLabel(rule?.extra?.name) ?? displayLabel(reference?.logicalFileName), nexus};
}

function privateArchiveIssues(binding, session, state) {
  if (!binding?.committed || !binding.matchesActiveSession(session)) return undefined;
  const reused = new Map((binding.prepared.review.reusedOwners ?? []).map(row => [row.tag, row]));
  const owners = state.persistent.mods?.[session.gameId] ?? {};
  return binding.plan.bindings.flatMap(({tag, downloadId}) => {
    const member = session.mods['requires_' + tag];
    if (member?.type !== 'requires' || member.status !== 'installed' || typeof member.modId !== 'string'
      || !Object.hasOwn(owners, member.modId)) return [];
    const actual = owners[member.modId];
    const accepted = reused.get(tag);
    if (actual?.state !== 'installed' || actual.type === 'collection' || actual.archiveId === downloadId
      || (accepted?.modId === member.modId && accepted.archiveId === actual.archiveId)) return [];
    return [{tag: diagnosisId(tag), installedModId: diagnosisId(member.modId),
      expectedArchiveId: diagnosisId(downloadId), actualArchiveId: diagnosisId(actual.archiveId)}];
  });
}

function diagnoseCollectionInstall(api, selectors, {gameId, profileId, collectionModId, limit = 50},
  document = globalThis.document, privateBinding) {
  const state = api.getState();
  const {collectionSession} = collectionHealthFromState(state, selectors);
  insist(selectors.activeGameId(state) === gameId && selectors.activeProfileId(state) === profileId,
    'COLLECTION_ACTIVITY_CONTEXT_CHANGED');

  const dialogs = state.session?.notifications?.dialogs;
  const front = Array.isArray(dialogs) ? dialogs[0] : undefined;
  const {renderer} = rendererCollectionActivity(document);
  const base = {gameId, profileId, nativeEffects: false, installationCompleted: false, diskDeploymentVerified: false,
    collectionSession, renderer,
    dialogQueue: {count: Array.isArray(dialogs) ? dialogs.length : null, frontTitle: displayLabel(front?.title)}};
  const next = (reason, ...readTools) => ({reason, readTools});
  const raw = state.session?.collections?.activeSession;
  if (!collectionSession.available) return {...base, status: 'unavailable', next: next('session_unavailable', 'health')};
  if (!collectionSession.present) {
    return {...base, status: 'idle',
      next: renderer.prompts.downloadUpdate ? next('update_prompt_observed', 'read_collection_update_prompt')
        : renderer.prompts.installNow || renderer.prompts.done ? next('wizard_prompt_observed', 'read_collection_wizard')
        : front ? next('dialog_observed', 'read_native_dialog') : next('no_active_session', 'wait_for_collection_activity')};
  }
  if (collectionModId !== undefined && raw.collectionId !== collectionModId) {
    const {collectionSession, renderer, dialogQueue, ...scope} = base;
    return {...scope, status: 'unavailable', next: next('collection_mismatch', 'health')};
  }

  const total = raw.totalRequired + raw.totalOptional;
  if (!Number.isSafeInteger(total) || total < 0 || total > INSTALL_DIAGNOSIS_LIMIT
    || (raw.mods && Object.keys(raw.mods).length > INSTALL_DIAGNOSIS_LIMIT)) {
    return {...base, status: 'unavailable', next: next('member_inventory_limit_or_unknown', 'read_collection_health')};
  }
  let session;
  try { session = normalizeSession(raw, true); }
  catch { return {...base, status: 'unavailable', next: next('member_metadata_unavailable', 'read_collection_health')}; }

  const priority = {failed: 0, ignored: 1, required_owner_unverified: 2, required_disabled: 3, required_flag_unknown: 4,
    installing: 5, downloaded: 6, downloading: 7, pending: 8, optional: 9};
  const issues = session.memberIdentity.map(([key, type, status, modId]) =>
    collectionMemberIssue(state, gameId, profileId, key, type, status, modId, raw.mods[key]))
    .filter(Boolean).sort((a, b) => Number(b.type === 'requires') - Number(a.type === 'requires') || priority[a.issue] - priority[b.issue]);
  const archiveIssues = privateArchiveIssues(privateBinding, raw, state);
  const privateReview = archiveIssues === undefined ? undefined : {
    startRequestId: diagnosisId(privateBinding.requestId), archiveMismatchCount: archiveIssues.length,
    postprocessRequired: privateBinding.prepared.variantMigration?.ownerIds.length > 0,
    postprocessVerified: privateBinding.postprocessVerified?.() === true,
    doneControlReady: privateBinding.doneControlReady?.() === true,
    archiveMismatches: archiveIssues.slice(0, limit), archiveMismatchesTruncated: archiveIssues.length > limit,
  };
  const requiredIssues = issues.filter(row => row.type === 'requires');
  const requiresAttention = requiredIssues.some(row => priority[row.issue] <= priority.required_flag_unknown);
  let guidance = next('observe_progress', 'wait_for_collection_activity');
  if (front) guidance = next('dialog_observed',
    privateReview ? 'read_private_collection_dialog' : 'read_collection_dialog', 'read_native_dialog');
  else if (renderer.prompts.downloadUpdate) guidance = next('update_prompt_observed', 'read_collection_update_prompt');
  else if (renderer.prompts.installNow) guidance = next('wizard_prompt_observed', 'read_collection_wizard');
  else if (archiveIssues?.length) guidance = next('private_archive_bindings_need_review');
  else if (requiresAttention) guidance = next('required_members_need_review', 'read_collection_health');
  else if (requiredIssues.length === 0 && Array.isArray(dialogs) && renderer.prompts.done) {
    // Private roots can lack a public revision. Reconcile privateReview.startRequestId
    // and inspect the session independently of the renderer marker.
    guidance = privateReview
      ? next('done_prompt_observed', 'reconcile_operation', 'read_collection_health')
      : next('done_prompt_observed', 'read_collection_wizard');
  }
  else if (session.stalled) guidance = next('native_stall_observed', 'wait_for_collection_activity');
  return {...base, status: 'observed', collectionModId: diagnosisId(session.collectionId), sessionId: diagnosisId(session.sessionId),
    memberCounts: {...session.statuses, total: session.totalMembers}, issueCount: issues.length,
    requiredIssueCount: requiredIssues.length, issuesTruncated: issues.length > limit,
    issues: issues.slice(0, limit), ...(privateReview && {privateReview}), next: guidance};
}

function collectionActivitySnapshot(api, selectors, { gameId, profileId }, document) {
  const state = api.getState();
  insist(selectors.activeGameId(state) === gameId && selectors.activeProfileId(state) === profileId
    && state.persistent?.profiles?.[profileId]?.gameId === gameId
    && (state.settings?.profiles?.nextProfileId === undefined || state.settings.profiles.nextProfileId === profileId),
    'COLLECTION_ACTIVITY_CONTEXT_CHANGED');
  const { collectionSession } = collectionHealthFromState(state, selectors);
  const dialogs = state.session?.notifications?.dialogs;
  const front = Array.isArray(dialogs) ? dialogs[0] : undefined;
  const nativeDialog = { available: Array.isArray(dialogs), count: Array.isArray(dialogs) ? dialogs.length : null };
  // An opaque host-local cursor wakes on a replacement front dialog or session.
  // Contents, account data and native dialog callbacks never leave this read.
  const bounded = value => typeof value === 'string' ? value.slice(0, 512) : null;
  const identity = collectionSession.present ? bounded(state.session.collections.activeSession.sessionId) : null;
  const { renderer, identities } = rendererCollectionActivity(document);
  const digest = createHash('sha256').update(collectionWatchEpoch).update(JSON.stringify([
    gameId, profileId, identity, collectionSession, nativeDialog, bounded(front?.id), bounded(front?.type), renderer, identities,
  ])).digest('hex');
  return { cursor: digest, collectionSession, nativeDialog, renderer, nativeEffects: false };
}

function waitForCollectionActivity(api, selectors, args, signal, document = globalThis.document) {
  insist(!signal?.aborted, 'COLLECTION_ACTIVITY_CANCELLED');
  const initial = collectionActivitySnapshot(api, selectors, args, document);
  if (args.afterCursor === undefined || initial.cursor !== args.afterCursor)
    return { ...initial, status: args.afterCursor === undefined ? 'snapshot' : 'changed' };
  insist(typeof api.store?.subscribe === 'function', 'COLLECTION_ACTIVITY_SUBSCRIPTION_UNAVAILABLE');
  insist(collectionWatchers < 4, 'COLLECTION_ACTIVITY_WAIT_LIMIT');
  collectionWatchers++;
  return new Promise((resolve, reject) => {
    let unsubscribe, timer, observer, ready = false, done = false;
    const finish = (error, snapshot) => {
      if (done) return;
      done = true;
      collectionWatchers--;
      clearTimeout(timer);
      for (const cleanup of [() => signal?.removeEventListener('abort', cancel),
        () => observer?.disconnect(), () => unsubscribe?.()]) {
        try { cleanup(); }
        catch { error ??= Error('COLLECTION_ACTIVITY_CLEANUP_FAILED'); }
      }
      if (error) reject(error);
      else resolve(snapshot);
    };
    const cancel = () => finish(Error('COLLECTION_ACTIVITY_CANCELLED'));
    const check = (timedOut = false) => {
      if (done) return;
      try {
        const value = collectionActivitySnapshot(api, selectors, args, document);
        if (value.cursor !== args.afterCursor) finish(null, { ...value, status: 'changed' });
        else if (timedOut) finish(null, { ...value, status: 'timeout' });
      } catch (error) { finish(error); }
    };
    const changed = () => { if (ready) check(); };
    try {
      unsubscribe = api.store.subscribe(changed);
      if (initial.renderer.available) {
        observer = new document.defaultView.MutationObserver(changed);
        observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['id', 'class'] });
      }
      timer = setTimeout(() => check(true), args.timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      ready = true;
      if (signal?.aborted) cancel();
      else check(); // Cover a change between the initial read and subscription.
    } catch (error) { finish(error); }
  });
}

const CONFLICT_DETAIL_LIMITS = Object.freeze({
  groups: 20_000, rows: 20_000, filenames: 50_000, filenameBytes: 4 * 1024 * 1024, ruleVisits: 200_000,
});
function unresolvedConflicts(api, selectors, util) {
  const state = api.getState(), gameId = selectors.activeGameId(state), profileId = selectors.activeProfileId(state);
  const profile = state.persistent?.profiles?.[profileId];
  insist(typeof gameId === 'string' && gameId.length > 0 && typeof profileId === 'string' && profileId.length > 0
    && profile?.gameId === gameId, 'CONFLICT_READ_REQUIRES_ACTIVE_GAME');
  const next = state.settings?.profiles?.nextProfileId;
  insist(next === undefined || next === profileId, 'NATIVE_CONFLICT_CONTEXT_UNSETTLED');
  const native = nativeConflictState(state);
  insist(native.available && native.consistent && native.conflictsCalculated, 'NATIVE_CONFLICT_STATE_UNAVAILABLE');
  insist(typeof util?.testModReference === 'function', 'NATIVE_CONFLICT_MATCHER_UNAVAILABLE');
  const mods = state.persistent?.mods?.[gameId] || {}, candidates = [], seen = new Set();
  const activeInstalled = id => mods[id]?.id === id && mods[id].state === 'installed'
    && profile.modState?.[id]?.enabled === true;
  const ruleTypes = new Set(['before', 'after', 'conflicts']);
  let ruleVisits = 0;
  const matches = (rules, target) => {
    insist(rules === undefined || Array.isArray(rules), 'NATIVE_CONFLICT_STATE_INVALID');
    for (const rule of rules || []) {
      insist(++ruleVisits <= CONFLICT_DETAIL_LIMITS.ruleVisits, 'NATIVE_CONFLICT_READ_LIMIT');
      if (!ruleTypes.has(rule?.type)) continue;
      let matched;
      try { matched = util.testModReference(target, rule.reference); }
      catch { throw Error('NATIVE_CONFLICT_MATCHER_FAILED'); }
      insist(typeof matched === 'boolean', 'NATIVE_CONFLICT_MATCHER_INVALID');
      if (matched) return true;
    }
    return false;
  };
  let groups = 0, rows = 0, filenames = 0, filenameBytes = 0;
  const conflictGroups = state.session.dependencies.conflicts;
  for (const modId in conflictGroups) {
    if (!Object.hasOwn(conflictGroups, modId)) continue;
    insist(++groups <= CONFLICT_DETAIL_LIMITS.groups, 'NATIVE_CONFLICT_READ_LIMIT');
    const conflicts = conflictGroups[modId];
    insist(Array.isArray(conflicts), 'NATIVE_CONFLICT_STATE_INVALID');
    rows += conflicts.length;
    insist(rows <= CONFLICT_DETAIL_LIMITS.rows, 'NATIVE_CONFLICT_READ_LIMIT');
    for (const entry of conflicts) {
      const other = entry?.otherMod, files = entry?.files;
      insist(other != null && typeof other.id === 'string' && Array.isArray(files)
        && [null, 'before', 'after'].includes(entry.suggestion), 'NATIVE_CONFLICT_STATE_INVALID');
      // Charge raw references before duplicate and resolution filters. One
      // symmetric pair can hold two large filename lists even when it emits one.
      filenames += files.length;
      insist(filenames <= CONFLICT_DETAIL_LIMITS.filenames, 'NATIVE_CONFLICT_READ_LIMIT');
      for (const file of files) {
        insist(typeof file === 'string', 'NATIVE_CONFLICT_STATE_INVALID');
        // UTF-16 length is a lower bound on UTF-8 bytes, so skip counting an
        // already oversized string.
        insist(file.length <= CONFLICT_DETAIL_LIMITS.filenameBytes - filenameBytes, 'NATIVE_CONFLICT_READ_LIMIT');
        filenameBytes += Buffer.byteLength(file, 'utf8');
        insist(filenameBytes <= CONFLICT_DETAIL_LIMITS.filenameBytes, 'NATIVE_CONFLICT_READ_LIMIT');
      }
      // Vortex can still expose its prior profile's global conflict map after
      // a same-game switch. Unchanged membership alone does not prove freshness.
      insist(activeInstalled(modId) && activeInstalled(other.id), 'NATIVE_CONFLICT_DETAILS_UNAVAILABLE');
      // Same pair identity and direct-rule predicate as Vortex's findRule.ts.
      const key = [modId, other.id].sort().join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      if (matches(mods[modId].rules, other) || matches(mods[other.id].rules, mods[modId])) continue;
      candidates.push({ modId, modName: util.renderModName(mods[modId]),
        otherModId: other.id, otherModName: typeof other.name === 'string' ? other.name : other.id,
        files, suggestion: entry.suggestion });
    }
  }
  // Native dependencyState.modRules is private and can resolve additional pairs.
  // Zero is the recorded native count. With a positive count, equal cardinality
  // proves no candidate was removed by that fallback in this snapshot.
  if (native.count === 0) return [];
  insist(candidates.length === native.count, 'NATIVE_CONFLICT_DETAILS_UNAVAILABLE');
  return candidates.map(candidate => ({ ...candidate, files: [...candidate.files] }));
}
async function conflicts(api, selectors, args) {
  const deadline = performance.now() + 10_000;
  const checkBudget = () => insist(performance.now() < deadline, 'CONFLICT_SCAN_LIMIT');
  const state = api.getState(), profileId = selectors.activeProfileId(state);
  const activeGameId = selectors.activeGameId(state);
  const gameId = args.gameId ?? activeGameId;
  const profile = state.persistent?.profiles?.[profileId];
  const settled = current => {
    const next = current.settings?.profiles?.nextProfileId;
    return next === undefined || next === profileId;
  };
  insist(profile && gameId === activeGameId && profile.gameId === gameId,
    'CONFLICT_SCAN_REQUIRES_ACTIVE_GAME');
  insist(settled(state), 'STALE_SCAN_CONTEXT');
  const scope = scanScope(state, gameId, profileId);
  const configured = selectors.installPathForGame(state, gameId);
  insist(typeof configured === 'string' && path.isAbsolute(configured), 'ABSOLUTE_STAGING_REQUIRED');
  checkBudget();
  const root = await fs.realpath(configured);
  const rootIdentity = identity(root);
  const byLower = new Map(), byOwner = new Map(), groups = [];
  const filter = args.nameFilter?.toLowerCase(), filterKey = filter && ownerKey(args.nameFilter);
  let entries = 0;
  function record(rel, modId) {
    // Keep the scanner's lowercase matches and the switch review's NFC/uppercase
    // matches independent. Composing the transforms invents unobserved aliases.
    const lower = rel.toLowerCase(), key = ownerKey(rel);
    const legacy = byLower.get(lower), projected = byOwner.get(key);
    let group = legacy || projected;
    if (!group) {
      group = { path: rel, lower, key, modIds: [], matches: false };
      groups.push(group);
    } else {
      // One row must have a common key across every spelling. A bridge such as
      // ẞ / ß / SS cannot be described as one overlap or counted twice.
      insist(!legacy || !projected || legacy === projected, 'CONFLICT_SCAN_AMBIGUOUS_ALIASES');
      if (group.lower !== lower) group.lower = null;
      if (group.key !== key) group.key = null;
      insist(group.lower !== null || group.key !== null, 'CONFLICT_SCAN_AMBIGUOUS_ALIASES');
    }
    if (!legacy) byLower.set(lower, group);
    if (!projected) byOwner.set(key, group);
    // Each mod's walk finishes before the next starts.
    if (group.modIds.at(-1) !== modId) group.modIds.push(modId);
    group.matches ||= !filter || lower.includes(filter) || key.includes(filterKey);
  }
  async function walk(dir, modRoot, modId, depth = 0) {
    insist(depth <= 32, 'CONFLICT_SCAN_LIMIT');
    checkBudget();
    // opendir streams entries instead of allocating an unbounded directory array.
    for await (const item of await fs.opendir(dir)) {
      insist(++entries <= 20000, 'CONFLICT_SCAN_LIMIT');
      checkBudget();
      const file = path.join(dir, item.name);
      const stat = await fs.lstat(file), real = await fs.realpath(file);
      insist(!stat.isSymbolicLink() && normalized(real) === normalized(file)
        && path.relative(root, real) !== '..' && !path.relative(root, real).startsWith('..' + path.sep), 'STAGING_REPARSE_OR_ESCAPE');
      if (stat.isDirectory()) await walk(file, modRoot, modId, depth + 1);
      else if (stat.isFile()) {
        const rel = path.relative(modRoot, file).replaceAll('\\', '/');
        record(rel, modId);
      } else insist(false, 'UNSUPPORTED_STAGE_ENTRY');
    }
  }
  const mods = Object.entries(state.persistent?.mods?.[gameId] || {}).filter(([id]) => profile.modState?.[id]?.enabled === true);
  insist(mods.length <= 500, 'CONFLICT_SCAN_LIMIT');
  for (const [id, mod] of mods) {
    checkBudget();
    const name = mod.installationPath;
    insist(typeof name === 'string' && name.length > 0 && !/[\\/<>:"|?*]/.test(name) && name !== '.' && name !== '..', 'INSTALLATION_PATH_TRAVERSAL');
    const dir = path.join(root, name), stat = await fs.lstat(dir), real = await fs.realpath(dir);
    insist(stat.isDirectory() && !stat.isSymbolicLink() && normalized(dir) === normalized(real), 'STAGING_REPARSE_OR_ESCAPE');
    await walk(dir, dir, id);
  }
  checkBudget();
  const live = api.getState();
  const liveConfigured = selectors.installPathForGame(live, gameId);
  insist(selectors.activeProfileId(live) === profileId && selectors.activeGameId(live) === gameId
    && settled(live) && typeof liveConfigured === 'string' && path.isAbsolute(liveConfigured), 'STALE_SCAN_CONTEXT');
  const liveRoot = disk.realpathSync(liveConfigured);
  insist(normalized(liveRoot) === normalized(root) && identity(liveRoot) === rootIdentity, 'STALE_SCAN_CONTEXT');
  insist(live.persistent?.profiles?.[profileId]?.gameId === gameId && scanScope(live, gameId, profileId) === scope, 'STALE_SCAN_SCOPE');
  const conflicts = [], limit = args.limit || 100;
  let totalCount = 0;
  for (const { path, modIds, matches } of groups) {
    if (modIds.length < 2 || !matches) continue;
    totalCount++;
    if (conflicts.length < limit) conflicts.push({ path, modIds });
  }
  checkBudget();
  return { conflicts, totalCount, truncated: totalCount > limit, entriesScanned: entries, winnerVerified: false };
}
// Hash the full bounded view, including off-page rows. Do not retain account
// data or a mutable Redux reference across requests.
function inventoryPage(api, selectors, util, {gameId, kind, offset, generationSHA256, pageSize}, catalog) {
  insist(['list_mods','list_downloads'].includes(kind) && Number.isSafeInteger(offset)
    && offset >= 0 && offset < 10000 && (pageSize===undefined || pageSize===2000)
    && offset % (pageSize ?? 500) === 0
    && (offset === 0 ? generationSHA256 === undefined : /^[0-9a-f]{64}$/.test(generationSHA256)),
    'INVENTORY_CURSOR_INVALID');
  const state = api.getState(), snapshot = {getState: () => state};
  const args = {gameId, limit: 10001};
  if (kind === 'list_downloads') {
    // Includes redirect, a stock 2.12 state omitted by legacy list defaults.
    args.requireGame = true;
    args.states = INVENTORY_STATES;
    const files = state.persistent?.downloads?.files;
    insist(files && typeof files === 'object' && !Array.isArray(files)
      && Object.entries(files).every(([id,item]) => id.length > 0 && item && !Array.isArray(item)
        && args.states.includes(item.state)), 'INVENTORY_DOWNLOAD_STATE_INVALID');
  } else {
    insist(state.persistent?.mods && Object.hasOwn(state.persistent.mods,gameId), 'INVENTORY_MOD_STATE_INVALID');
  }
  const rows = kind === 'list_mods' ? listMods(snapshot, selectors, util, args)
    : listDownloads(snapshot, selectors, args, catalog);
  const total = rows.length;
  insist(total <= 10000, 'INVENTORY_LIMIT_REACHED');
  insist(offset === 0 || offset < total, 'INVENTORY_CURSOR_INVALID');
  const hash = createHash('sha256').update(JSON.stringify([kind, gameId, selectors.activeProfile(state)?.id, rows])).digest('hex');
  insist(offset === 0 || generationSHA256 === hash, 'INVENTORY_GENERATION_CHANGED');
  return {gameId, kind, offset, total, generationSHA256:hash, ...(pageSize?{pageSize}:{}),
    rows:rows.slice(offset,offset+(pageSize ?? 500))};
}
module.exports = { inventoryPage, dialogs, conflicts, externalChanges, listDownloads, listMods, collectionHealth, unresolvedConflicts, waitForCollectionActivity, diagnoseCollectionInstall };
