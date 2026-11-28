'use strict';
const fs = require('node:fs/promises');
const disk = require('node:fs');
const path = require('node:path');
const { insist, normalized, identity } = require('./guard.cjs');
const { resolveDownload, catalogSnapshot } = require('./download-identity.cjs');
function externalChanges(api) {
  const scalar = value => ['string', 'number', 'boolean'].includes(typeof value) ? value : undefined;
  return (api.getState().session?.mods?.changes || []).map(item => Object.fromEntries(
    ['filePath', 'source', 'modTypeId', 'type', 'action', 'sourceModified', 'destModified'].map(key => [key, scalar(item[key])])));
}
function listDownloads(api, selectors, args, catalog) {
  const state = api.getState(), gameId = args.gameId ?? selectors.activeGameId(state);
  insist(typeof gameId === 'string' && (selectors.knownGames?.(state) || []).some(g => g.id === gameId), 'UNKNOWN_GAME');
  const states = new Set(args.states || ['finished', 'started', 'paused', 'failed', 'init', 'finalizing']);
  const snapshot = catalogSnapshot(catalog);
  return Object.entries(state.persistent?.downloads?.files || {}).filter(([, item]) => states.has(item?.state))
    .map(([id, item]) => ({ id, item, identity: resolveDownload(item, state, selectors, snapshot) }))
    .filter(({ identity }) => identity.gameId === gameId || identity.games.includes(gameId))
    .sort((a, b) => (Number(b.item.startTime) || 0) - (Number(a.item.startTime) || 0)).slice(0, args.limit || 100)
    .map(({ id, item, identity }) => ({ id, name: typeof item.modInfo?.name === 'string' ? item.modInfo.name : typeof item.localPath === 'string' ? item.localPath : id,
      state: item.state, size: Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : null,
      progress: Number.isFinite(item.received) && item.size > 0 ? Math.round(item.received / item.size * 100) : 0,
      startTime: Number.isFinite(item.startTime) ? item.startTime : null,
      installedModId: typeof item.installed?.modId === 'string' ? item.installed.modId : undefined,
      gameId: identity.gameId ?? undefined, nexusDomain: identity.domain ?? undefined,
      nexusModId: identity.ambiguous ? null : identity.modId, nexusFileId: identity.ambiguous ? null : identity.fileId,
      identityVerified: identity.complete, identityAmbiguous: identity.ambiguous || !identity.complete }));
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
  const state = api.getState(), gameId = selectors.activeGameId(state), profileId = selectors.activeProfileId(state);
  insist(typeof gameId === 'string' && gameId.length > 0
    && state.persistent?.profiles?.[profileId]?.gameId === gameId, 'CONFLICT_READ_REQUIRES_ACTIVE_GAME');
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
const CONFLICT_DETAIL_LIMITS = Object.freeze({
  groups: 20_000, rows: 20_000, filenames: 50_000, filenameBytes: 4 * 1024 * 1024,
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
  const matches = (rules, target) => {
    insist(rules === undefined || Array.isArray(rules), 'NATIVE_CONFLICT_STATE_INVALID');
    return (rules || []).some(rule => ruleTypes.has(rule?.type) && util.testModReference(target, rule.reference));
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
  const root = await fs.realpath(configured);
  const rootIdentity = identity(root);
  const owners = new Map(); let entries = 0;
  const deadline = Date.now() + 10000;
  async function walk(dir, modRoot, modId, depth = 0) {
    insist(depth <= 32 && Date.now() <= deadline, 'CONFLICT_SCAN_LIMIT');
    // opendir streams entries instead of allocating an unbounded directory array.
    for await (const item of await fs.opendir(dir)) {
      insist(++entries <= 20000 && Date.now() <= deadline, 'CONFLICT_SCAN_LIMIT');
      const file = path.join(dir, item.name);
      const stat = await fs.lstat(file), real = await fs.realpath(file);
      insist(!stat.isSymbolicLink() && normalized(real) === normalized(file)
        && path.relative(root, real) !== '..' && !path.relative(root, real).startsWith('..' + path.sep), 'STAGING_REPARSE_OR_ESCAPE');
      if (stat.isDirectory()) await walk(file, modRoot, modId, depth + 1);
      else if (stat.isFile()) {
        const rel = path.relative(modRoot, file).replaceAll('\\', '/');
        const key = rel.toLowerCase();
        if (!owners.has(key)) owners.set(key, { path: rel, modIds: [] });
        owners.get(key).modIds.push(modId);
      } else insist(false, 'UNSUPPORTED_STAGE_ENTRY');
    }
  }
  const mods = Object.entries(state.persistent?.mods?.[gameId] || {}).filter(([id]) => profile.modState?.[id]?.enabled === true);
  insist(mods.length <= 500, 'CONFLICT_SCAN_LIMIT');
  for (const [id, mod] of mods) {
    const name = mod.installationPath;
    insist(typeof name === 'string' && name.length > 0 && !/[\\/<>:"|?*]/.test(name) && name !== '.' && name !== '..', 'INSTALLATION_PATH_TRAVERSAL');
    const dir = path.join(root, name), stat = await fs.lstat(dir), real = await fs.realpath(dir);
    insist(stat.isDirectory() && !stat.isSymbolicLink() && normalized(dir) === normalized(real), 'STAGING_REPARSE_OR_ESCAPE');
    await walk(dir, dir, id);
  }
  insist(Date.now() <= deadline, 'CONFLICT_SCAN_LIMIT');
  const live = api.getState();
  const liveConfigured = selectors.installPathForGame(live, gameId);
  insist(selectors.activeProfileId(live) === profileId && selectors.activeGameId(live) === gameId
    && settled(live) && typeof liveConfigured === 'string' && path.isAbsolute(liveConfigured), 'STALE_SCAN_CONTEXT');
  const liveRoot = disk.realpathSync(liveConfigured);
  insist(normalized(liveRoot) === normalized(root) && identity(liveRoot) === rootIdentity, 'STALE_SCAN_CONTEXT');
  insist(live.persistent?.profiles?.[profileId]?.gameId === gameId && scanScope(live, gameId, profileId) === scope, 'STALE_SCAN_SCOPE');
  const all = [...owners.values()].filter(item => item.modIds.length > 1
    && (!args.nameFilter || item.path.toLowerCase().includes(args.nameFilter.toLowerCase())));
  return { conflicts: all.slice(0, args.limit || 100), totalCount: all.length,
    truncated: all.length > (args.limit || 100), entriesScanned: entries, winnerVerified: false };
}
module.exports = { dialogs, conflicts, externalChanges, listDownloads, collectionHealth, unresolvedConflicts };
