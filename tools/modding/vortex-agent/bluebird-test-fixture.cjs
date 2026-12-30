'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const hash = data => createHash('sha256').update(data).digest('hex');

// This is the independently captured runtime subset, not the npm distribution.
module.exports = function checkedBluebird({fresh = false, rawSnapshot = false} = {}) {
  assert(process.env.VORTEX_BLUEBIRD_ROOT, 'Set VORTEX_BLUEBIRD_ROOT to the independently pinned installed snapshot');
  const root = path.resolve(process.env.VORTEX_BLUEBIRD_ROOT);
  for (let dir = root;; dir = path.dirname(dir)) {
    assert(fs.lstatSync(dir).isDirectory());
    if (dir === path.dirname(dir)) break;
  }
  function read(name) {
    const file = path.join(root, name);
    assert(fs.lstatSync(file).isFile());
    return fs.readFileSync(file);
  }
  assert(fs.lstatSync(path.join(root, 'js')).isDirectory());
  assert.deepEqual(fs.readdirSync(path.join(root, 'js')), ['release']);
  const release = path.join(root, 'js/release');
  assert(fs.lstatSync(release).isDirectory());
  const files = ['LICENSE', 'package.json', ...fs.readdirSync(release).map(name => 'js/release/' + name)];
  assert.equal(files.length, 39);
  const rows = files.sort().map(file => {
    const data = read(file);
    if (fresh) assert(!require.cache[path.join(root, file)], 'independently verified fixture must load fresh');
    return {file, bytes: data.length, sha256: hash(data)};
  });
  assert.equal(hash(JSON.stringify(rows)), 'a1279d5bda68eae7063b8d282f9c4665f15039dbd20b66826d4eb9cb3f2ff1a8');
  // The original doOnce fixture pins the tree directly, without a sidecar.
  if (!rawSnapshot) {
    const pins = JSON.parse(read('SOURCE-PINS.json'));
    assert.equal(pins.version, '3.7.2');
    assert.deepEqual(pins.files.map(({file, bytes, sha256}) => ({file, bytes, sha256}))
      .sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0), rows);
  }
  return require(path.join(release, 'bluebird.js')).getNewLibraryCopy();
};
