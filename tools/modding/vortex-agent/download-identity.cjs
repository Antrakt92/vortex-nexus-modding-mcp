'use strict';
const disk = require('node:fs');
const path = require('node:path');
const ACTIVE = new Set(['init', 'started', 'finalizing']);
const TERMINAL = new Set(['finished', 'failed', 'paused', 'redirect', 'cancelled', 'canceled', 'removed']);
const aliases = { skyrimse: 'skyrimspecialedition', skyrimvr: 'skyrimspecialedition', falloutnv: 'newvegas', fallout4vr: 'fallout4', teso: 'elderscrollsonline' };
const present = value => value !== undefined && value !== null;
function validDownloadId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
}
function positiveId(value) {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
// v2.7.2 nexus_integration/util.ts cachePath(), selectors.ts and convertGameId.ts:
// nexus.ids.gameId is a domain. A numeric meta.gameId needs the cached catalogue.
function catalogFromDisk(util) {
  return () => {
    const file = path.join(util.getVortexPath('temp'), 'nexus_gamelist.json');
    const fd = disk.openSync(file, 'r');
    try {
      const maxBytes = 4 * 1024 * 1024;
      if (disk.fstatSync(fd).size > maxBytes) throw Error('NEXUS_CATALOG_TOO_LARGE');
      const bytes = Buffer.alloc(maxBytes + 1);
      let size = 0;
      while (size < bytes.length) {
        const read = disk.readSync(fd, bytes, size, bytes.length - size, size);
        if (read === 0) break;
        size += read;
      }
      if (size > maxBytes) throw Error('NEXUS_CATALOG_TOO_LARGE');
      const rows = JSON.parse(bytes.subarray(0, size).toString('utf8'));
      if (!Array.isArray(rows) || rows.length > 10000) throw Error('NEXUS_CATALOG_INVALID');
      return rows.map(row => ({ id: row.id, domain_name: row.domain_name }));
    } finally { disk.closeSync(fd); }
  };
}
// A synchronous scan sees one catalogue. Every later scan gets a fresh reader,
// including the final acquisition preflight; failures are never cached globally.
function catalogSnapshot(read = () => []) {
  let byId;
  return numericId => {
    if (byId === undefined) {
      byId = new Map();
      try {
        const rows = read();
        if (Array.isArray(rows)) for (const row of rows) {
          const id = positiveId(row?.id);
          if (id !== null) byId.set(id, byId.has(id) ? null : row.domain_name);
        }
      } catch { byId.clear(); }
    }
    return byId.get(numericId);
  };
}
// Keep the Vortex game catalogue separate from the numeric Nexus catalogue.
// Both are scoped to one state read or matching batch, including reuse preflight.
function gameDomainSnapshot(state, selectors) {
  const byGame = new Map(), byDomain = new Map();
  let indexed = false;
  function indexGames() {
    if (indexed) return;
    for (const game of selectors.knownGames?.(state) || []) {
      const id = game.id;
      // Keep the first known-game lookup and treat duplicate catalogue rows
      // as multiple providers, as the previous find/filter did.
      if (!byGame.has(id)) byGame.set(id, game.details?.nexusPageId ?? aliases[id] ?? id);
      const domain = byGame.get(id);
      byDomain.set(domain, byDomain.has(domain) ? null : id);
    }
    indexed = true;
  }
  return {
    hasGame(id) { indexGames(); return byGame.has(id); },
    domainForGame(id) { indexGames(); return byGame.get(id) ?? aliases[id] ?? id; },
    uniqueGameForDomain(domain) {
      indexGames();
      if (!selectors.knownGames && !Object.values(aliases).includes(domain)) return domain;
      return byDomain.get(domain) ?? null;
    },
  };
}
function resolveDownload(item, state, selectors, lookupDomain = () => undefined, gamesIndex = gameDomainSnapshot(state, selectors)) {
  const info = item?.modInfo || {}, ids = info.nexus?.ids || {}, meta = info.meta || {};
  let ambiguous = false;
  const mergeId = values => {
    const supplied = values.filter(present), parsed = supplied.map(positiveId);
    if (parsed.some(id => id === null) || new Set(parsed).size > 1) ambiguous = true;
    return parsed[0] ?? null;
  };
  const modId = mergeId([ids.modId, info.modId]), fileId = mergeId([ids.fileId, info.fileId]);
  const gameValues = Array.isArray(item?.game) ? item.game : present(item?.game) ? [item.game] : [];
  if (Array.isArray(item?.game) && item.game.length === 0) ambiguous = true;
  const games = gameValues.filter(g => typeof g === 'string' && /^[a-z0-9_-]{1,200}$/.test(g));
  if (games.length !== gameValues.length || new Set(games).size !== games.length) ambiguous = true;
  const domains = games.map(g => gamesIndex.domainForGame(g));
  if (domains.some(domain => typeof domain !== 'string' || !/^[a-z0-9_-]{1,200}$/.test(domain) || /^\d+$/.test(domain))) ambiguous = true;
  for (const domain of [ids.gameId, meta.domainName]) if (present(domain)) {
    if (typeof domain !== 'string' || !/^[a-z0-9_-]{1,200}$/.test(domain) || /^\d+$/.test(domain)) ambiguous = true;
    else domains.push(domain);
  }
  if (present(meta.gameId)) {
    const numeric = positiveId(meta.gameId);
    // Stock Vortex can persist the domain string for an imported collection member.
    // Accept it only as corroboration of an independently identified domain.
    const domain = numeric === null ? domains.find(value => value === meta.gameId) : lookupDomain(numeric);
    if (typeof domain !== 'string' || !/^[a-z0-9_-]{1,200}$/.test(domain)) ambiguous = true;
    else domains.push(domain);
  }
  if (new Set(domains).size > 1) ambiguous = true;
  const domain = domains[0] ?? null;
  // A Nexus domain can serve multiple Vortex games (SE/VR). Without record.game
  // only a unique installed provider mapping is enough to choose its directory.
  const gameId = games.length === 1 ? games[0] : !games.length && domain ? gamesIndex.uniqueGameForDomain(domain) : null;
  return { gameId, domain, modId, fileId, ambiguous: ambiguous || games.length > 1,
    complete: !ambiguous && !!gameId && !!modId && !!fileId, games };
}
function originalIdentity(record,projected,original) {
  function insist(ok,code) { if(!ok)throw Error(code); }
  const info = record?.modInfo, nexusIds = info?.nexus?.ids;
  const collectionFields = ['collectionId', 'collectionSlug', 'revisionId', 'revisionNumber'];
  insist(info?.source === 'nexus' && nexusIds?.gameId === 'cyberpunk2077'
    && (nexusIds.type === undefined || nexusIds.type === 0)
    && collectionFields.every(field => info[field] === undefined && nexusIds[field] === undefined)
    && positiveId(nexusIds.modId) === original.nexusModId
    && positiveId(nexusIds.fileId) === original.nexusFileId
    && projected.complete && !projected.ambiguous && projected.games.length === 1
    && projected.gameId === 'cyberpunk2077' && projected.domain === 'cyberpunk2077'
    && projected.modId === original.nexusModId && projected.fileId === original.nexusFileId
    && record.size === original.size, 'TRACKED_ORIGINAL_IDENTITY_MISMATCH');
  const md5 = record.fileMD5;
  insist(md5 == null || typeof md5 === 'string' && /^[a-f0-9]{32}$/i.test(md5),
    'TRACKED_ORIGINAL_MD5_UNVERIFIED');
  // These additional IDs are consumed by the native installer. Contradictions
  // must not be hidden by the simpler download lookup projection.
  const modIds = [info.modId, info.ids?.modId, info.meta?.details?.modId, info.nexus?.modInfo?.mod_id];
  const fileIds = [info.fileId, info.ids?.fileId, info.meta?.details?.fileId, info.nexus?.fileInfo?.file_id];
  const idsMatch = (values, expected) => values.every(value =>
    value === undefined || positiveId(value) === expected);
  insist(idsMatch(modIds, original.nexusModId) && idsMatch(fileIds, original.nexusFileId),
    'TRACKED_ORIGINAL_IDENTITY_MISMATCH');
  return md5?.toLowerCase() ?? null;
}

function matchingDownloadIndex(files, state, selectors, catalog) {
  const index = new Map();
  const snapshot = catalogSnapshot(catalog);
  const gamesIndex = gameDomainSnapshot(state, selectors);
  for (const row of Object.entries(files)) {
    const [, item] = row;
    const info = item?.modInfo || {};
    const ids = key => [...new Set([info.nexus?.ids?.[key], info[key]].map(positiveId).filter(id => id !== null))];
    const mods = ids('modId'), versions = ids('fileId');
    for (const mod of mods.length ? mods : [null]) {
      for (const file of versions.length ? versions : [null]) {
        if (mod === null && file === null) continue;
        const key = `${mod}:${file}`;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(row);
      }
    }
  }
  return args => {
    const mod = args.nexusModId, file = args.nexusFileId;
    if (positiveId(mod) !== mod || positiveId(file) !== file || mod === null || file === null) return [];
    const candidates = [`${mod}:${file}`, `${mod}:null`, `null:${file}`].flatMap(key => index.get(key) ?? []);
    return matchDownloadRows(candidates, args, state, selectors, snapshot, gamesIndex);
  };
}
function matchDownloadRows(rows, args, state, selectors, snapshot, gamesIndex = gameDomainSnapshot(state, selectors)) {
  const matches = [];
  for (const [id, item] of rows) {
    const identity = resolveDownload(item, state, selectors, snapshot, gamesIndex);
    if (!identity.ambiguous && identity.gameId && identity.gameId !== args.gameId) {
      if (identity.domain === gamesIndex.domainForGame(args.gameId)) throw Error('AMBIGUOUS_DOWNLOAD_IDENTITY');
      continue;
    }
    // Unknown/conflicting game metadata for the same file must not authorize a
    // second acquisition. Explicit, consistent other-game records are unrelated.
    if (identity.ambiguous || !identity.complete) throw Error('AMBIGUOUS_DOWNLOAD_IDENTITY');
    if (identity.gameId === args.gameId) matches.push([id, item]);
  }
  if (matches.length > 1) throw Error('AMBIGUOUS_EXISTING_DOWNLOAD');
  return matches;
}
function matchingDownloads(files, args, state, selectors, catalog) {
  const rows = Object.entries(files).filter(([, item]) => {
    const info = item?.modInfo || {};
    const mods = [info.nexus?.ids?.modId, info.modId].map(positiveId);
    const ids = [info.nexus?.ids?.fileId, info.fileId].map(positiveId);
    const modMatch = mods.includes(args.nexusModId), fileMatch = ids.includes(args.nexusFileId);
    return modMatch && (fileMatch || ids.every(id => id === null)) || fileMatch && mods.every(id => id === null);
  });
  return matchDownloadRows(rows, args, state, selectors, catalogSnapshot(catalog));
}
module.exports = { ACTIVE, TERMINAL, originalIdentity, validDownloadId, positiveId, resolveDownload, matchingDownloads,
  matchingDownloadIndex, catalogFromDisk, catalogSnapshot, gameDomainSnapshot };
