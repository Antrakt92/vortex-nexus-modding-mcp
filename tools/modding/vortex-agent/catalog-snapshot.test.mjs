import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {matchingDownloads, matchingDownloadIndex} = require('./download-identity.cjs');
const {listDownloads} = require('./inspection.cjs');

const item = (fileId = 43) => ({game: ['cyberpunk2077'], state: 'finished', size: 4,
  modInfo: {nexus: {ids: {gameId: 'cyberpunk2077', modId: 42, fileId}}, meta: {gameId: 3333}}});
const selectors = {activeGameId: () => 'cyberpunk2077', knownGames: () => [{id: 'cyberpunk2077'}]};
const args = {gameId: 'cyberpunk2077', nexusModId: 42, nexusFileId: 43};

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
