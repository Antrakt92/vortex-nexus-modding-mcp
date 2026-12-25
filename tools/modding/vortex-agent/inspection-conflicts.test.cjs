'use strict';

const assert = require('node:assert/strict');
const disk = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { conflicts } = require('./inspection.cjs');

// Model case-sensitive staging entries independently of the test machine's filesystem.
function fixture(t) {
  const root = path.resolve('virtual-stage');
  const selectors = { activeGameId: () => 'game', activeProfileId: () => 'p', installPathForGame: () => root };
  let trees;
  t.mock.method(disk, 'statSync', () => ({ isDirectory: () => true, dev: 1n, ino: 2n }));
  t.mock.method(disk, 'realpathSync', file => file);
  t.mock.method(fs, 'realpath', async file => file);
  t.mock.method(fs, 'lstat', async file => ({
    isSymbolicLink: () => false, isDirectory: () => path.dirname(file) === root, isFile: () => path.dirname(file) !== root,
  }));
  t.mock.method(fs, 'opendir', async dir => trees[path.basename(dir)].map(name => ({ name })));
  return (files, args = {}) => {
    trees = files;
    const mods = {}, modState = {};
    for (const id of Object.keys(files)) {
      mods[id] = { state: 'installed', installationPath: id };
      modState[id] = { enabled: true };
    }
    const state = { persistent: { mods: { game: mods }, profiles: { p: { gameId: 'game', modState } } } };
    return conflicts({ getState: () => state }, selectors, args);
  };
}

test('staging overlaps match the switch key and preserve lowercase-only matches', async t => {
  const scan = fixture(t);
  const left = ['ı.reds', 'é.reds', 'ẞ.reds', 'shared.reds'];
  const right = ['I.reds', 'e\u0301.reds', 'ß.reds', 'SHARED.reds'];
  assert.deepEqual(await scan({ a: left, b: right }), {
    conflicts: left.map(path => ({ path, modIds: ['a', 'b'] })),
    totalCount: 4, truncated: false, entriesScanned: 8, winnerVerified: false,
  });
});

test('staging aliases from one mod count once and filters consider every spelling before paging', async t => {
  const scan = fixture(t);
  const a = ['FIRST.reds', 'first.reds', 'ı.reds', 'I.reds', 'third.reds'];
  assert.deepEqual((await scan({ a })).conflicts, []);
  const files = { a, b: ['first.reds', 'i.reds', 'THIRD.reds'], c: ['I.reds'] };
  assert.deepEqual(await scan(files, { nameFilter: 'I.', limit: 1 }), {
    conflicts: [{ path: 'ı.reds', modIds: ['a', 'b', 'c'] }],
    totalCount: 1, truncated: false, entriesScanned: 9, winnerVerified: false,
  });
  assert.deepEqual(await scan(files, { nameFilter: '.REDS', limit: 1 }), {
    conflicts: [{ path: 'FIRST.reds', modIds: ['a', 'b'] }],
    totalCount: 3, truncated: true, entriesScanned: 9, winnerVerified: false,
  });
  assert.equal((await scan(files, { nameFilter: 'missing' })).totalCount, 0);
  // Only the second spelling contains SS under the switch comparison.
  assert.deepEqual((await scan({ a: ['ẞ.reds'], b: ['ß.reds'] }, { nameFilter: 'ss' })).conflicts,
    [{ path: 'ẞ.reds', modIds: ['a', 'b'] }]);
});

test('independent lowercase and switch keys do not synthesize unobserved aliases', async t => {
  const scan = fixture(t);
  const files = { a: ['ẞ.reds', 'Ａ.reds'], b: ['SS.reds', 'A.reds'] };
  assert.deepEqual((await scan(files)).conflicts, []);
  assert.deepEqual((await scan({ ...files, c: ['ẞ.reds'], d: ['SS.reds'] })).conflicts, [
    { path: 'ẞ.reds', modIds: ['a', 'c'] }, { path: 'SS.reds', modIds: ['b', 'd'] },
  ]);
});

test('ambiguous alias chains cannot be represented as one exact overlap in any scan order', async t => {
  const scan = fixture(t);
  const paths = ['ẞ.reds', 'SS.reds', 'ß.reds'];
  for (const a of paths) for (const b of paths) {
    if (a === b) continue;
    const c = paths.find(name => name !== a && name !== b);
    await assert.rejects(scan({ a: [a], b: [b], c: [c] }), /CONFLICT_SCAN_AMBIGUOUS_ALIASES/);
  }
});

test('full scan budget counts every entry and bounds the response even with 500 owners', async t => {
  const scan = fixture(t);
  const names = Array.from({ length: 40 }, (_, i) => `file-${i}.reds`);
  const files = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`mod-${i}`, names]));
  assert.deepEqual(await scan(files, { limit: 1 }), {
    conflicts: [{ path: names[0], modIds: Object.keys(files) }],
    totalCount: 40, truncated: true, entriesScanned: 20000, winnerVerified: false,
  });
});
