import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const {catalogFromDisk, matchingDownloads, matchingDownloadIndex} = require('./download-identity.cjs');
const {listDownloads} = require('./inspection.cjs');

const item = (fileId = 43) => ({game: ['cyberpunk2077'], state: 'finished', size: 4,
  modInfo: {nexus: {ids: {gameId: 'cyberpunk2077', modId: 42, fileId}}, meta: {gameId: 3333}}});
const selectors = {activeGameId: () => 'cyberpunk2077', knownGames: () => [{id: 'cyberpunk2077'}]};
const args = {gameId: 'cyberpunk2077', nexusModId: 42, nexusFileId: 43};

test('a short filesystem read still returns the complete Nexus catalogue', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-catalog-'));
  t.after(() => fs.rmSync(dir, {recursive:true}));
  const expected = [{id:3333, domain_name:'cyberpunk2077'}];
  fs.writeFileSync(path.join(dir, 'nexus_gamelist.json'), JSON.stringify(expected));
  const read = fs.readSync;
  fs.readSync = (fd, buffer, offset, length, position) => read(fd, buffer, offset, Math.min(7, length), position);
  try { assert.deepEqual(catalogFromDisk({getVortexPath: () => dir})(), expected); }
  finally { fs.readSync = read; }
});

test('batch archive matching retains single-lookup ambiguity and uses one catalogue snapshot', () => {
  let reads = 0;
  const catalog = () => {reads++; return [{id:3333, domain_name:'cyberpunk2077'}];};
  const batch = matchingDownloadIndex({a:item(), b:item(44)}, {}, selectors, catalog);
  assert.deepEqual(batch(args).map(([id]) => id), ['a']);
  assert.deepEqual(batch({...args,nexusFileId:44}).map(([id]) => id), ['b']);
  assert.deepEqual(batch({...args,nexusFileId:50}), []);
  assert.equal(reads, 1);
  const missingFile = item(), missingMod = item(), conflictingIds = item(50);
  delete missingFile.modInfo.nexus.ids.fileId;
  delete missingMod.modInfo.nexus.ids.modId;
  conflictingIds.modInfo.fileId = 43;
  for (const extra of [missingFile, missingMod, conflictingIds]) {
    const records = {a:item(), extra};
    assert.throws(() => matchingDownloads(records, args, {}, selectors, catalog), /AMBIGUOUS_DOWNLOAD_IDENTITY/);
    assert.throws(() => matchingDownloadIndex(records, {}, selectors, catalog)(args), /AMBIGUOUS_DOWNLOAD_IDENTITY/);
  }
  assert.throws(() => matchingDownloadIndex({a:item(), b:item()}, {}, selectors, catalog)(args),
    /AMBIGUOUS_EXISTING_DOWNLOAD/);
});

test('inventory reads a numeric game catalogue once per projection, never across projections', () => {
  const state = {persistent: {downloads: {files: Object.fromEntries(Array.from({length: 100}, (_, i) => ['d' + i, item(i + 1)]))}}};
  let reads = 0;
  const catalog = () => {reads++; return [{id: 3333, domain_name: 'cyberpunk2077'}];};
  const api = {getState: () => state};
  const result = listDownloads(api, selectors, {gameId: 'cyberpunk2077', limit: 500}, catalog);
  assert.equal(result.length, 100); assert.ok(result.every(row => row.identityVerified)); assert.equal(reads, 1);
  listDownloads(api, selectors, {gameId: 'cyberpunk2077', limit: 500}, catalog);
  assert.equal(reads, 2);
});

test('one known-game index handles inventory and batch matching with bounded selector work', () => {
  const gameCount = 100;
  const fileCount = 500;
  let gameListReads = 0, gameKeyReads = 0;
  const known = Array.from({length: gameCount}, (_, index) => ({
    get id() {gameKeyReads++; return index === 0 ? args.gameId : 'other-' + index;},
  }));
  const games = {knownGames() {gameListReads++; return known;}};
  const files = Object.fromEntries(Array.from({length: fileCount}, (_, index) => {
    const record = item(index + 1);
    delete record.game;
    delete record.modInfo.meta;
    return ['d' + index, record];
  }));
  const state = {persistent: {downloads: {files}}};
  const rows = listDownloads({getState: () => state}, games, {gameId: args.gameId, limit: 10});
  assert.equal(rows.length, 10);
  assert.ok(rows.every(row => row.identityVerified));
  assert.equal(gameListReads, 1);
  assert.equal(gameKeyReads, gameCount);

  const match = matchingDownloadIndex(files, state, games);
  for (let fileId = 1; fileId <= fileCount; fileId++) {
    assert.equal(match({...args, nexusFileId: fileId})[0]?.[0], 'd' + (fileId - 1));
  }
  assert.equal(gameListReads, 2);
  assert.equal(gameKeyReads, 2 * gameCount);

  files.explicit = item(501);
  files.mixed = {...item(502), game: [args.gameId, 'second-provider']};
  delete files.explicit.modInfo.meta;
  delete files.mixed.modInfo.meta;
  known.push({id: 'second-provider', details: {nexusPageId: args.gameId}});
  const updated = listDownloads({getState: () => state}, games, {gameId: args.gameId, limit: 10});
  assert.deepEqual(updated.map(row => [row.id, row.identityVerified, row.identityAmbiguous]), [
    ['explicit', true, false], ['mixed', false, true],
  ]);
  assert.equal(gameListReads, 3);
  assert.equal(gameKeyReads, 3 * gameCount);
  assert.throws(() => matchingDownloads(files, args, state, games), /AMBIGUOUS_DOWNLOAD_IDENTITY/);
  known.pop();
  known.push({id: args.gameId, details: {nexusPageId: 'ignored-duplicate-domain'}});
  assert.throws(() => matchingDownloads(files, args, state, games), /AMBIGUOUS_DOWNLOAD_IDENTITY/);
});

test('numeric catalogue rows are indexed once and duplicate IDs remain ambiguous', () => {
  let idReads = 0;
  const catalog = () => Array.from({length: 100}, (_, index) => ({
    get id() { idReads++; return index < 2 ? [3333, '3333'][index] : index + 1; },
    domain_name: 'cyberpunk2077',
  }));
  const files = Object.fromEntries(Array.from({length: 100}, (_, index) => ['d' + index, item()]));
  const rows = listDownloads({getState: () => ({persistent: {downloads: {files}}})}, selectors, args, catalog);
  assert.equal(rows.length, 100);
  assert.ok(rows.every(row => row.identityAmbiguous === true));
  assert.equal(idReads, 100);
});

test('inventory filters excluded download states before resolving their catalogue', () => {
  const pending = {...item(), state: 'started'};
  const finished = item(44);
  delete finished.modInfo.meta;
  const api = {getState: () => ({persistent: {downloads: {files: {pending, finished}}}})};
  let reads = 0;
  const catalogue = () => { reads++; return []; };
  const rows = listDownloads(api, selectors, {states: ['finished']}, catalogue);
  assert.deepEqual(rows.map(row => row.id), ['finished']);
  assert.equal(rows[0].identityVerified, true);
  assert.equal(reads, 0);
});

test('download inventory only reports a native installed marker in its recorded game', () => {
  const se = 'skyrimse', vr = 'skyrimvr';
  const knownGames = () => [{id: se}, {id: vr}, {id: args.gameId}];
  const files = {
    shared: {...item(), game: [se, vr], modInfo: {}, installed: {gameId: se, modId: 'se-install'}},
    matching: {...item(), installed: {gameId: args.gameId, modId: 'cyberpunk-install'}},
    mismatched: {...item(44), installed: {gameId: se, modId: 'other-install'}},
    unqualified: {...item(45), installed: {modId: 'old-install'}},
  };
  const api = {getState: () => ({persistent: {downloads: {files}}})};
  const catalog = () => [{id: 3333, domain_name: args.gameId}];
  const query = gameId => listDownloads(api, {knownGames}, {gameId}, catalog);
  assert.equal(query(se)[0].installedModId, 'se-install');
  assert.equal(query(vr)[0].installedModId, undefined);
  const results = query(args.gameId);
  assert.ok(results.every(row => row.identityVerified));
  assert.deepEqual(results.map(row => [row.id, row.installedModId]), [
    ['matching', 'cyberpunk-install'], ['mismatched', undefined], ['unqualified', undefined],
  ]);
});

test('matching uses one fresh catalogue per scan and observes drift on the next scan', () => {
  const files = {unrelated: item(99), exact: item()}; let reads = 0, domain = 'cyberpunk2077';
  const catalog = () => {reads++; return [{id: 3333, domain_name: domain}];};
  assert.deepEqual(matchingDownloads(files, args, {}, selectors, catalog).map(([id]) => id), ['exact']);
  assert.equal(reads, 1);
  domain = 'other-game';
  assert.throws(() => matchingDownloads(files, args, {}, selectors, catalog), /AMBIGUOUS_DOWNLOAD_IDENTITY/);
  assert.equal(reads, 2);
});

test('a failed catalogue read is not retried for every record or remembered by the next operation', () => {
  const state = {persistent: {downloads: {files: {a: item(), b: item(99)}}}}; let reads = 0, fail = true;
  const catalog = () => {reads++; if (fail) throw Error('private disk detail'); return [{id: 3333, domain_name: 'cyberpunk2077'}];};
  const api = {getState: () => state};
  assert.ok(listDownloads(api, selectors, args, catalog).every(row => row.identityAmbiguous)); assert.equal(reads, 1);
  fail = false;
  assert.ok(listDownloads(api, selectors, args, catalog).every(row => row.identityVerified)); assert.equal(reads, 2);
});

test('domain-only records need no disk catalogue', () => {
  const record = item(); delete record.modInfo.meta;
  const result = matchingDownloads({d: record}, args, {}, selectors, () => assert.fail('unnecessary catalogue read'));
  assert.equal(result.length, 1);
});

test('unrelated numeric-game records are filtered before catalogue resolution; duplicate matches remain refused', () => {
  assert.deepEqual(matchingDownloads({unrelated: item(999)}, args, {}, selectors, () => assert.fail('unrelated catalogue read')), []);
  let reads = 0;
  assert.throws(() => matchingDownloads({a: item(), b: item()}, args, {}, selectors, () => {
    reads++; return [{id: 3333, domain_name: 'cyberpunk2077'}];
  }), /AMBIGUOUS_EXISTING_DOWNLOAD/);
  assert.equal(reads, 1);
});
