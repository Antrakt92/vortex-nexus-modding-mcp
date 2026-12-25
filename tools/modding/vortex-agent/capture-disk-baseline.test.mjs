import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import {Worker} from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {captureReleaseDiskBaseline, captureDiskBaseline, captureDetachedOwnerTree, captureOwnerTrees, LIMITS, proveCurrentDeployment} from './capture-disk-baseline.mjs';
import fixtureDirectories from './test-fixture-directory.cjs';

const scratch = fileURLToPath(new URL('../../../local-state/', import.meta.url));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const node = file => {const s = fs.statSync(file, {bigint: true}); return `${s.dev}:${s.ino}`;};
const norm = file => path.resolve(file).replace(/\\/g, '/').toLowerCase();
function write(file, value) {fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, value);}
function fixture(t) {
  const root = fixtureDirectories.fixtureDirectory(t, scratch, 'disk-baseline-test-');
  const game = path.join(root, 'game'), stage = path.join(root, 'stage'), downloads = path.join(root, 'downloads');
  for (const dir of [game, stage, downloads]) fs.mkdirSync(dir);
  const relative = 'archive/pc/mod/own.archive', staged = path.join(stage, 'Owner', relative), deployed = path.join(game, relative);
  const payload = Buffer.from('own payload '.repeat(500)); write(staged, payload); fs.mkdirSync(path.dirname(deployed), {recursive: true}); fs.linkSync(staged, deployed);
  const cet = path.join(game, 'bin/x64/plugins/cyber_engine_tweaks/mods/Own/config.json');
  const red = path.join(game, 'red4ext/plugins/Own/settings.ini'), explicit = path.join(stage, 'Owner/sorting.txt');
  write(cet, '{"own":true}'); write(red, 'own=1'); write(explicit, 'sorting=1');
  const manifestPath = path.join(game, 'vortex.deployment.json');
  const manifest = {gameId: 'cyberpunk2077', deploymentMethod: 'hardlink_activator', targetPath: game, stagingPath: stage,
    files: [{relPath: relative, source: 'Owner', target: ''}]};
  const input = path.join(root, 'INPUT.json');
  const value = {schema: 'read-capture-disk-input/1', observedAtUTC: new Date().toISOString(),
    health: {gameId: 'cyberpunk2077', profileId: 'ptndev1016', gamePath: game, stagingPath: stage, downloadPath: downloads,
      filesystemIds: {gamePath: node(game), stagingPath: node(stage), downloadPath: node(downloads)}},
    manifestSHA256: '', preferenceCandidates: [explicit]};
  const output = path.join(root, 'out');
  const refresh = () => {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest)); value.manifestSHA256 = hash(fs.readFileSync(manifestPath));
    fs.writeFileSync(input, JSON.stringify(value));
    return {input, inputSHA256: hash(fs.readFileSync(input)), output};
  };
  return {root, game, stage, downloads, staged, deployed, payload, cet, red, explicit, manifestPath, manifest,
    value, input, output, refresh, options: refresh()};
}
function duringRead(f, effect, fn) {
  const originalOpen = fs.openSync, originalRead = fs.readSync; const owned = new Set(); let done = false;
  try {
    fs.openSync = (file, ...args) => {const fd = originalOpen(file, ...args); if (norm(file) === norm(f.deployed)) owned.add(fd); return fd;};
    fs.readSync = (fd, ...args) => {const n = originalRead(fd, ...args); if (owned.has(fd) && n > 0 && !done) {done = true; effect();} return n;};
    fn(); assert.equal(done, true, 'must reach the actual payload FD');
  } finally {fs.openSync = originalOpen; fs.readSync = originalRead;}
}

function ownerFixture(t) {
  const f = fixture(t), relative = f.manifest.files[0].relPath;
  const replacement = path.join(f.stage, 'Replacement', relative);
  write(replacement, 'new payload');
  const sample = (owners = ['Owner', 'Replacement']) =>
    captureOwnerTrees(f.value.health, owners, f.value.manifestSHA256);
  return {...f, replacement, relative, sample};
}

test('owner sampler preserves both byte identities across a real deployment link flip', t => {
  const f = ownerFixture(t);
  function verify(active, links) {
    const proof = f.sample();
    assert.equal(proof.manifestSHA256, hash(fs.readFileSync(f.manifestPath)));
    assert.equal(proof.noManagedWrites, true);
    assert.deepEqual(proof.owners.map(owner => owner.directory), ['Owner', 'Replacement']);
    assert.deepEqual(proof.owners.map(owner => owner.files.length), [2, 1]);
    const rows = proof.owners.map(owner => owner.files.find(row => row.relativePath === f.relative));
    assert.deepEqual(rows.map(row => row.nodeId), [node(f.staged), node(f.replacement)]);
    assert.deepEqual(rows.map(row => row.sha256), [hash(f.payload), hash('new payload')]);
    assert.deepEqual(rows.map(row => row.links), links);
    assert.equal(rows[active].nodeId, node(f.deployed));
  }
  verify(0, [2, 1]);
  fs.unlinkSync(f.deployed);
  fs.linkSync(f.replacement, f.deployed);
  f.manifest.files[0].source = 'Replacement';
  f.refresh();
  verify(1, [1, 2]);
});

test('owner sampler rejects duplicate selections, Windows aliases and stale manifest pins', t => {
  const f = ownerFixture(t);
  for (const name of [null, 'Owner', 'owner', 'OWNER~1', 'Owner.installing', 'Owner/sub']) {
    assert.throws(() => f.sample(['Owner', name]), /DISK_BASELINE_OWNER_SELECTION/);
  }
  fs.symlinkSync(f.downloads, path.join(f.stage, 'Redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.sample(['Owner', 'Redirect']), /DISK_BASELINE_REPARSE_OR_PARENT/);
  fs.appendFileSync(f.manifestPath, ' ');
  assert.throws(() => f.sample(), /DISK_BASELINE_MANIFEST_SHA_DIFFERS/);
});

test('owner sampler validates context and rejects overlapping roots even with correct physical IDs', t => {
  const f = ownerFixture(t), h = f.value.health;
  for (const change of [{profileId: ''}, {gameId: 'other'}]) {
    assert.throws(() => captureOwnerTrees({...h, ...change}, ['Owner', 'Replacement'], f.value.manifestSHA256),
      /DISK_BASELINE_INVALID_CONTEXT/);
  }
  h.downloadPath = path.join(f.stage, 'Owner');
  h.filesystemIds.downloadPath = node(h.downloadPath);
  assert.throws(() => f.sample(), /DISK_BASELINE_ROOT_ALIAS/);
});

test('owner sampler refuses shared physical inputs, manifest aliases and third links', t => {
  for (const source of ['explicit', 'manifestPath', 'staged']) {
    const f = ownerFixture(t);
    fs.linkSync(f[source], path.join(f.stage, 'Replacement', 'alias.bin'));
    assert.throws(() => f.sample(), /DISK_BASELINE_OWNER_ALIAS/, source);
  }
});

test('owner sampler detects mutation of current and previously hashed files', t => {
  for (const current of [true, false]) {
    const f = ownerFixture(t);
    duringRead({deployed: f.replacement}, () => fs.appendFileSync(current ? f.replacement : f.staged, 'drift'), () => {
      assert.throws(() => f.sample(), current ? /DISK_BASELINE_FD_CHANGED/ : /DISK_BASELINE_FILE_CHANGED/);
    });
  }
});

for (const target of ['current', 'previous', 'detached']) {
  test('owner sampler rejects a same-size overwrite with unchanged timestamps on the ' + target + ' owner', t => {
    const f = ownerFixture(t), file = target === 'previous' ? f.staged : f.replacement;
    const sample = target === 'detached'
      ? () => captureDetachedOwnerTree(f.value.health, 'Replacement', f.value.manifestSHA256)
      : f.sample;
    const original = fs.lstatSync(file, {bigint:true});
    const overwrite = Buffer.alloc(Number(original.size), 0x42);
    // Windows can defer reporting a write while the writer handle stays open.
    for (const method of ['lstatSync','fstatSync']) {
      const readStat = fs[method];
      t.mock.method(fs, method, (...args) => {
        const stat = readStat(...args);
        if (stat?.dev === original.dev && stat.ino === original.ino) {
          stat.mtimeNs = original.mtimeNs;
          stat.ctimeNs = original.ctimeNs;
        }
        return stat;
      });
    }
    const writer = fs.openSync(file, 'r+');
    try {
      duringRead({deployed:f.replacement}, () => {
        assert.equal(fs.writeSync(writer, overwrite, 0, overwrite.length, 0), overwrite.length);
      }, () => assert.throws(sample, /DISK_BASELINE_FILE_CHANGED/));
    } finally { fs.closeSync(writer); }
    assert.deepEqual(fs.readFileSync(file), overwrite);
  });
}

test('only selected owner payloads are read twice, including previously deployed files', t => {
  const f = ownerFixture(t), opened = [], open = fs.openSync;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    opened.push(file);
    return open(file, ...args);
  });
  f.sample();
  const selected = [f.staged, f.explicit, f.replacement];
  assert.deepEqual(opened.sort(), [f.manifestPath, ...selected, ...selected].sort());
  opened.length = 0;
  captureDetachedOwnerTree(f.value.health, 'Replacement', f.value.manifestSHA256);
  assert.deepEqual(opened.sort(), [f.manifestPath, f.replacement, f.replacement].sort());
});

test('dry plan performs metadata validation without payload reads or output', t => {
  const f = fixture(t), original = fs.openSync;
  try {
    fs.openSync = (file, ...args) => {assert.notEqual(norm(file), norm(f.deployed)); assert.notEqual(norm(file), norm(f.staged)); return original(file, ...args);};
    const result = captureDiskBaseline(f.options);
    assert.equal(result.status, 'plan'); assert.equal(result.manifestPairs, 1); assert.equal(result.settings, 3);
    assert.equal(result.effectsAllowed, false); assert.equal(result.nativeContextVerified, false);
    assert.equal(fs.existsSync(f.output), false);
  } finally {fs.openSync = original;}
});

test('apply hashes bounded FDs, shares hardlink hashes and emits the exact consumer schema', t => {
  const f = fixture(t), result = captureDiskBaseline({...f.options, apply: true});
  const ledger = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  assert.equal(hash(fs.readFileSync(result.file)), result.sha256);
  assert.equal(ledger.schema, 'root-current-physical-ledger/1');
  assert.equal(ledger.records[0].sha256, hash(f.payload)); assert.equal(ledger.records[0].nodeId, node(f.deployed));
  assert.equal(ledger.records[0].bytes, f.payload.length); assert.ok(ledger.records[0].links >= 2);
  assert.equal(ledger.settings.length, 3); assert.equal(ledger.settings.every(r => typeof r.bytes === 'number'), true);
  assert.equal(ledger.physicalProofMetrics.hashes, result.uniquePhysicalFiles);
  assert.ok(ledger.physicalProofMetrics.cacheHits >= 1);
  assert.equal(ledger.physicalProofMetrics.bytesHashed, result.plannedBytesHashed);
  assert.deepEqual(ledger.preferenceDiscovery, {schema: 'read-capture-preference-discovery/1',
    roots: [path.join(f.game, 'bin/x64/plugins/cyber_engine_tweaks/mods'), path.join(f.game, 'red4ext/plugins')],
    extensions: ['.db','.ini','.json','.sqlite3'], files: [norm(f.cet), norm(f.red)].sort(), excludedLogLinks: []});
  assert.equal(ledger.sourceProofSHA256, f.options.inputSHA256); assert.equal(ledger.noManagedWrites, true);
  assert.equal(ledger.sourceAdmissionVerified, false); assert.equal(ledger.effectsAllowed, false);
  assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_NEW_OUTPUT_REQUIRED/);
});

test('a current checkpoint rechecks physical generations without reopening unchanged payloads', t => {
  const f = fixture(t), result = captureDiskBaseline({...f.options, apply:true});
  const {records, health} = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  const open = t.mock.method(fs, 'openSync', () => assert.fail('an unchanged deployment must not reread payloads'));
  const verify = proveCurrentDeployment(health, records);
  assert.doesNotThrow(verify);
  assert.equal(open.mock.callCount(), 0);
  open.mock.restore();
  fs.writeFileSync(f.deployed, Buffer.alloc(f.payload.length, 1));
  assert.throws(verify, /DISK_BASELINE_FILE_CHANGED/);
  assert.throws(() => proveCurrentDeployment(health, records), /DISK_BASELINE_FILE_CHANGED/);
});

test('required explicit prefs include stage configs and only two closed LocalAppData settings', t => {
  const f = fixture(t), old = process.env.LOCALAPPDATA;
  const local = path.join(f.root, 'local');
  try {
    process.env.LOCALAPPDATA = local;
    const a = path.join(local, 'CD Projekt Red/Cyberpunk 2077/UserSettings.json'), b = path.join(local, 'CleanInventory/sorting-v1.txt');
    write(a, '{}'); write(b, 'own sorting'); f.value.preferenceCandidates.push(a, b);
    const result = captureDiskBaseline({...f.refresh(), apply: true});
    const ledger = JSON.parse(fs.readFileSync(result.file));
    assert.equal(ledger.settings.length, 5);
    assert.ok(ledger.settings.some(row => row.path === b));
  } finally {if (old === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = old;}
});

test('stale, unknown, wrong root ID and duplicate inputs refuse before output', t => {
  for (const kind of ['stale','unknown','root','duplicate']) {
    const f = fixture(t);
    if (kind === 'stale') f.value.observedAtUTC = new Date(Date.now() - LIMITS.freshnessMs - 1000).toISOString();
    if (kind === 'unknown') f.value.approved = true;
    if (kind === 'root') f.value.health.filesystemIds.stagingPath = '1:2';
    if (kind === 'duplicate') f.value.preferenceCandidates.push(f.explicit);
    assert.throws(() => captureDiskBaseline({...f.refresh(), apply: true}), /DISK_BASELINE_/);
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('explicit bounded profile context survives plans and own-fixture capture without native admission', t => {
  for (const profileId of ['ptndev1016', 'ihUVbd-eX', 'other', 'A'.repeat(200)]) {
    const f = fixture(t); f.value.health.profileId = profileId; const options = f.refresh();
    const plan = captureDiskBaseline(options);
    assert.deepEqual(plan.health, f.value.health);
    assert.equal(plan.nativeContextVerified, false); assert.equal(plan.effectsAllowed, false);
    assert.equal(fs.existsSync(f.output), false);
    const captured = captureDiskBaseline({...options, apply: true});
    const ledger = JSON.parse(fs.readFileSync(captured.file, 'utf8'));
    for (const result of [captured, ledger]) {
      assert.deepEqual(result.health, f.value.health);
      assert.equal(result.nativeContextVerified, false); assert.equal(result.effectsAllowed, false);
      assert.equal(result.sourceAdmissionVerified, false); assert.equal(result.noManagedWrites, true);
    }
    assert.equal(ledger.sourceProofSHA256, options.inputSHA256);
  }
});

test('malformed or absent profile IDs and changed raw context pins are refused before output', t => {
  for (const profileId of [undefined, null, 1, {}, [], '', 'A'.repeat(201), 'with space', 'bad/profile', 'bad\\profile', 'x\n', '\u00e9']) {
    const f = fixture(t); f.value.health.profileId = profileId;
    assert.throws(() => captureDiskBaseline({...f.refresh(), apply: true}), /DISK_BASELINE_INVALID_CONTEXT/);
    assert.equal(fs.existsSync(f.output), false);
  }
  const f = fixture(t), oldPin = f.options.inputSHA256;
  f.value.health.profileId = 'ihUVbd-eX'; f.refresh();
  assert.throws(() => captureDiskBaseline({...f.options, inputSHA256: oldPin, apply: true}), /DISK_BASELINE_INPUT_SHA_DIFFERS/);
  assert.equal(fs.existsSync(f.output), false);
});

test('duplicate JSON keys, wrong raw SHA and unbounded preference scope cannot admit a ledger', t => {
  const f = fixture(t);
  assert.throws(() => captureDiskBaseline({...f.options, inputSHA256: '0'.repeat(64)}), /DISK_BASELINE_INPUT_SHA_DIFFERS/);
  const foreign = path.join(f.root, 'unrelated.json'); write(foreign, '{}'); f.value.preferenceCandidates.push(foreign);
  assert.throws(() => captureDiskBaseline(f.refresh()), /DISK_BASELINE_PREFERENCE_SCOPE_REFUSED/);
  fs.writeFileSync(f.input, fs.readFileSync(f.input, 'utf8').replace('{', '{"schema":"read-capture-disk-input/1",'));
  assert.throws(() => captureDiskBaseline({...f.options, inputSHA256: hash(fs.readFileSync(f.input))}));
});

test('missing required preference is a refusal rather than silently reduced coverage', t => {
  const f = fixture(t); fs.unlinkSync(f.explicit);
  assert.throws(() => captureDiskBaseline({...f.options, apply: true}));
  assert.equal(fs.existsSync(f.output), false);
});

test('custom targets, traversal, Windows aliases, duplicate paths and non-hardlinks refuse', t => {
  for (const kind of ['target','traversal','dot','device','duplicate','copy']) {
    const f = fixture(t);
    if (kind === 'target') f.manifest.files[0].target = 'elsewhere';
    if (kind === 'traversal') f.manifest.files[0].relPath = '../outside';
    if (kind === 'dot') f.manifest.files[0].relPath = 'trailing./x';
    if (kind === 'device') f.manifest.files[0].relPath = 'CONIN$/x';
    if (kind === 'duplicate') f.manifest.files.push({...f.manifest.files[0]});
    if (kind === 'copy') {fs.unlinkSync(f.deployed); fs.writeFileSync(f.deployed, f.payload);}
    assert.throws(() => captureDiskBaseline({...f.refresh(), apply: true}), /DISK_BASELINE_/);
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('default target permits only absent or empty string, never malformed falsy or object values', t => {
  for (const target of [false, 0, null, {}, []]) {
    const f = fixture(t); f.manifest.files[0].target = target;
    assert.throws(() => captureDiskBaseline(f.refresh()), /DISK_BASELINE_CUSTOM_TARGET_REFUSED/);
    assert.equal(fs.existsSync(f.output), false);
  }
  const omitted = fixture(t); delete omitted.manifest.files[0].target;
  assert.equal(captureDiskBaseline(omitted.refresh()).status, 'plan');
});

test('current supported manifest must explicitly name the expected game even with identical root paths', t => {
  for (const gameId of ['other-game', undefined, null, 0]) {
    const f = fixture(t); f.manifest.gameId = gameId;
    assert.throws(() => captureDiskBaseline(f.refresh()), /DISK_BASELINE_MANIFEST_REFUSED/);
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('new preference during hashing is found by final discovery', t => {
  const f = fixture(t);
  duringRead(f, () => write(path.join(path.dirname(f.cet), 'new.json'), '{}'), () => {
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_DISCOVERY_CHANGED/);
  });
  assert.equal(fs.existsSync(f.output), false);
});

test('manifest or explicit preference changes during hashing cannot publish the baseline', t => {
  for (const kind of ['manifest','preference']) {
    const f = fixture(t);
    duringRead(f, () => fs.appendFileSync(kind === 'manifest' ? f.manifestPath : f.explicit, '\n'), () => {
      assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_FILE_CHANGED/);
    });
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('actual source swap between path observation and FD open is refused before hashing replacement', t => {
  const f = fixture(t), original = fs.openSync; let swapped = false;
  try {
    fs.openSync = (file, ...args) => {
      if (!swapped && norm(file) === norm(f.deployed)) {
        swapped = true; fs.unlinkSync(f.deployed); fs.writeFileSync(f.deployed, f.payload);
      }
      return original(file, ...args);
    };
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_FD_CHANGED/);
  } finally {fs.openSync = original;}
  assert.equal(swapped, true); assert.equal(fs.existsSync(f.output), false);
  assert.equal(hash(fs.readFileSync(f.staged)), hash(f.payload));
});

test('actual writes and new hardlink aliases during FD hashing invalidate the checkpoint', t => {
  for (const kind of ['write','link']) {
    const f = fixture(t);
    duringRead(f, () => kind === 'write' ? fs.appendFileSync(f.staged, 'changed') : fs.linkSync(f.staged, path.join(f.stage, 'alias.bin')), () => {
      assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_|PHYSICAL_PROOF_CHANGED/);
    });
    assert.equal(fs.existsSync(f.output), false);
  }
});

test('context root replacement while hashing is not accepted as the original filesystem context', t => {
  const f = fixture(t);
  duringRead(f, () => {fs.renameSync(f.downloads, f.downloads + '-old'); fs.mkdirSync(f.downloads);}, () => {
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_PARENT_CHANGED|DISK_BASELINE_FILE_CHANGED/);
  });
  assert.equal(fs.existsSync(f.output), false);
});

test('reparse discovery and reparse output ancestors are refused without traversing them', async t => {
  const f = fixture(t), foreign = path.join(f.root, 'foreign'); fs.mkdirSync(foreign);
  const link = path.join(path.dirname(f.cet), 'linked'); fs.symlinkSync(foreign, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => captureDiskBaseline(f.options), /DISK_BASELINE_REPARSE_OR_PARENT/);
  let ownRoot;
  await t.test('fixture teardown unlinks the junction and leaves the other root alone', subtest => {
    const clean = fixture(subtest), outLink = path.join(clean.root, 'linked');
    ownRoot = clean.root;
    fs.symlinkSync(foreign, outLink, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => captureDiskBaseline({...clean.options, output: path.join(outLink, 'out'), apply: true}), /DISK_BASELINE_REPARSE_OR_PARENT/);
  });
  assert.equal(fs.existsSync(ownRoot), false);
  assert.deepEqual(fs.readdirSync(foreign), []);
});

test('fixed candidate and manifest budgets refuse oversized metadata without huge disk files', t => {
  const a = fixture(t); a.value.preferenceCandidates = Array(LIMITS.candidates + 1).fill(a.explicit);
  assert.throws(() => captureDiskBaseline(a.refresh()), /DISK_BASELINE_INVALID_CANDIDATES/);
  const b = fixture(t); b.manifest.files = Array(LIMITS.pairs + 1).fill(b.manifest.files[0]);
  assert.throws(() => captureDiskBaseline(b.refresh()), /DISK_BASELINE_MANIFEST_REFUSED/);
});

test('a destination appearing immediately before mkdir is preserved, never overwritten or adopted', t => {
  const f = fixture(t), original = fs.mkdirSync; let appeared = false;
  try {
    fs.mkdirSync = (dir, ...args) => {
      if (path.resolve(dir) === f.output && !appeared) {appeared = true; original(dir); fs.writeFileSync(path.join(dir, 'foreign'), 'keep');}
      return original(dir, ...args);
    };
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), error => error.code === 'EEXIST');
  } finally {fs.mkdirSync = original;}
  assert.equal(appeared, true); assert.deepEqual(fs.readdirSync(f.output), ['foreign']);
});

test('partial write is retained and cannot be overwritten or automatically retried', t => {
  const f = fixture(t), original = fs.writeFileSync;
  try {
    fs.writeFileSync = (file, bytes, ...args) => {
      if (typeof file === 'number') {original(file, bytes.subarray(0, 10), ...args); throw Error('OWN_WRITE_FAILED');}
      return original(file, bytes, ...args);
    };
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /OWN_WRITE_FAILED/);
  } finally {fs.writeFileSync = original;}
  assert.equal(fs.readFileSync(path.join(f.output, 'ROOT-DISK-BEFORE.json')).length, 10);
  assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_NEW_OUTPUT_REQUIRED/);
});

test('an identical-byte hardlink replacement of the output after close is not adopted', t => {
  const f = fixture(t), originalOpen = fs.openSync, originalClose = fs.closeSync;
  const file = path.join(f.output, 'ROOT-DISK-BEFORE.json'); let outputFD, changed = false;
  try {
    fs.openSync = (name, flags, ...args) => {
      const fd = originalOpen(name, flags, ...args);
      if (norm(name) === norm(file) && flags === 'wx') outputFD = fd;
      return fd;
    };
    fs.closeSync = fd => {
      const result = originalClose(fd);
      if (fd === outputFD && !changed) {
        changed = true; const alias = path.join(f.root, 'foreign-identical-ledger.json');
        fs.copyFileSync(file, alias); fs.unlinkSync(file); fs.linkSync(alias, file);
      }
      return result;
    };
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_OUTPUT_CHANGED/);
  } finally {fs.openSync = originalOpen; fs.closeSync = originalClose;}
  assert.equal(changed, true); assert.ok(fs.statSync(file).nlink >= 2);
});

test('late output mutation during the final scan cannot receive a stale success SHA', t => {
  const f = fixture(t), original = fs.opendirSync;
  const file = path.join(f.output, 'ROOT-DISK-BEFORE.json'); let changed = false;
  try {
    fs.opendirSync = (...args) => {
      if (fs.existsSync(file) && !changed) {changed = true; fs.appendFileSync(file, ' ');}
      return original(...args);
    };
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_FILE_CHANGED/);
  } finally {fs.opendirSync = original;}
  assert.equal(changed, true); assert.equal(fs.readFileSync(file, 'utf8').endsWith(' '), true);
});

test('a reparse replacement immediately after output mkdir does not receive any baseline write', t => {
  const f = fixture(t), original = fs.mkdirSync, foreign = path.join(f.root, 'foreign'); original(foreign);
  let changed = false;
  try {
    fs.mkdirSync = (name, ...args) => {
      const result = original(name, ...args);
      if (path.resolve(name) === f.output && !changed) {
        changed = true; fs.renameSync(name, name + '-owned');
        fs.symlinkSync(foreign, name, process.platform === 'win32' ? 'junction' : 'dir');
      }
      return result;
    };
    assert.throws(() => captureDiskBaseline({...f.options, apply: true}), /DISK_BASELINE_OUTPUT_CHANGED/);
  } finally {fs.mkdirSync = original;}
  assert.equal(changed, true); assert.deepEqual(fs.readdirSync(foreign), []);
});

test('CLI errors are bounded fixed codes and do not expose paths or stack traces', t => {
  const f = fixture(t);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./capture-disk-baseline.mjs', import.meta.url)),
    '--input', path.join(f.root, 'missing-private-input.json'), '--input-sha256', '0'.repeat(64)], {encoding: 'utf8', timeout: 5000});
  assert.equal(child.status, 1); assert.equal(child.stdout, ''); assert.match(child.stderr, /^DISK_BASELINE_[A-Z_]+\r?\n$/);
  assert.equal(child.stderr.includes(f.root), false);
});

function logLink(f, name = 'ArchiveXL', suffix = '.log') {
  const file = path.join(f.game, 'red4ext/plugins', name, name + suffix);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.symlinkSync(path.join(f.root, 'never-read-target'), file, 'file');
  const st = fs.lstatSync(file, {bigint:true});
  const pin = {path:file,nodeId:`${st.dev}:${st.ino}`,bytes:String(st.size),links:String(st.nlink),
    mtimeNs:String(st.mtimeNs),ctimeNs:String(st.ctimeNs),linkTextSHA256:hash(fs.readlinkSync(file,{encoding:'buffer'})),fileAttributes:1056};
  return {file,pin};
}
test('only exact independently pinned log links are excluded without following targets', t => {
  const f=fixture(t), a=logLink(f), b=logLink(f,'Codeware'), c=logLink(f,'TweakXL');
  f.value.excludedLogLinks=[c.pin,a.pin,b.pin]; const opts=f.refresh(), original=fs.openSync;
  try {
    fs.openSync=(file,...args)=>{assert.ok(![a.file,b.file,c.file,path.join(f.root,'never-read-target')].map(norm).includes(norm(file)));return original(file,...args);};
    const result=captureDiskBaseline({...opts,apply:true}), ledger=JSON.parse(fs.readFileSync(result.file));
    assert.deepEqual(ledger.preferenceDiscovery.excludedLogLinks,[a.pin,b.pin,c.pin]);
    assert.equal(ledger.settings.length,3); assert.equal(ledger.nativeContextVerified,false);
  } finally {fs.openSync=original;}
});
test('unadmitted and JSON links remain held and do not create output', t => {
  for (const [name,suffix,pinned] of [['Unknown','.log',false],['ArchiveXL','.log',false],['ArchiveXL','.json',true]]) {
    const f=fixture(t), link=logLink(f,name,suffix); if(pinned)f.value.excludedLogLinks=[link.pin];
    assert.throws(()=>captureDiskBaseline({...f.refresh(),apply:true}),/DISK_BASELINE_/); assert.equal(fs.existsSync(f.output),false);
  }
});
test('closed link pin types, attributes, duplicate and unused pins refuse', t => {
  for(const mutate of [p=>p.fileAttributes|=0x10,p=>p.fileAttributes=32,p=>p.links='2',p=>p.bytes=0,p=>p.extra=true,p=>p.nodeId='1:2',p=>p.linkTextSHA256='0'.repeat(64)]) {
    const f=fixture(t), a=logLink(f); mutate(a.pin);f.value.excludedLogLinks=[a.pin];
    assert.throws(()=>captureDiskBaseline(f.refresh()),/DISK_BASELINE_/);
  }
  for(const mode of ['duplicate','missing','null']) {
    const f=fixture(t), a=logLink(f);f.value.excludedLogLinks=mode==='duplicate'?[a.pin,a.pin]:mode==='null'?null:[a.pin];
    if(mode==='missing')fs.unlinkSync(a.file);
    assert.throws(()=>captureDiskBaseline(f.refresh()),/DISK_BASELINE_/);
  }
});
test('pinned log link retarget, disappearance and generation drift during payload reads hold', t => {
  for(const mode of ['retarget','missing','generation']) {
    const f=fixture(t), a=logLink(f);f.value.excludedLogLinks=[a.pin];const opts=f.refresh();
    duringRead(f,()=>{
      if(mode==='generation')fs.lutimesSync(a.file,new Date(1000),new Date(1000));
      else {fs.unlinkSync(a.file);if(mode==='retarget')fs.symlinkSync(path.join(f.root,'another-never-read-target'),a.file,'file');}
    },()=>assert.throws(()=>captureDiskBaseline({...opts,apply:true}),/DISK_BASELINE_/));
    assert.equal(fs.existsSync(f.output),false);
  }
});

test('one capture reuses a bounded hash buffer without hashing stale bytes after short reads', t => {
  const f = fixture(t);
  const contents = Buffer.alloc(LIMITS.chunkBytes + 97, 0x71);
  fs.writeFileSync(f.staged, contents);
  fs.writeFileSync(f.red, '');
  const buffers = new Set(), original = fs.readSync;
  let result;
  try {
    fs.readSync = (fd, buffer, ...args) => {
      if (buffer?.length === LIMITS.chunkBytes) buffers.add(buffer);
      return original(fd, buffer, ...args);
    };
    result = captureDiskBaseline({...f.options, apply: true});
  } finally { fs.readSync = original; }
  const ledger = JSON.parse(fs.readFileSync(result.file));
  assert.equal(ledger.records[0].sha256, hash(contents));
  for (const row of ledger.settings) assert.equal(row.sha256, hash(fs.readFileSync(row.path)));
  assert.equal(buffers.size, 1);
});

test('detached owner requires a complete unlinked tree and no manifest use',t=>{
  const f=ownerFixture(t);
  const sample=(name='Replacement')=>captureDetachedOwnerTree(f.value.health,name,f.value.manifestSHA256);
  const tree=sample();
  assert.equal(tree.directory,'Replacement');
  assert.equal(tree.files.length,1);
  assert.equal(tree.files[0].links,1);
  assert.equal(tree.files[0].sha256,hash('new payload'));
  assert.throws(()=>sample('Owner'),/OWNER_DEPLOYED/);
  assert.throws(()=>sample('../Replacement'),/OWNER_SELECTION/);
  fs.linkSync(f.replacement,path.join(f.root,'alias'));
  assert.throws(()=>sample(),/OWNER_ALIAS/);
});

test('detached sampling refuses manifest aliases, stale hardlinks and a racing owner', t=>{
  const f=ownerFixture(t);
  const sample=()=>captureDetachedOwnerTree(f.value.health,'Replacement',f.value.manifestSHA256);
  for(const source of ['REPLACEMENT','Replacement/child','REPLAC~1']) {
    f.manifest.files[0].source=source;
    f.refresh();
    assert.throws(sample,/OWNER_DEPLOYED/);
  }
  f.manifest.files[0].source='Owner';
  f.refresh();
  duringRead({deployed:f.replacement},()=>write(path.join(f.stage,'Replacement','new-file'),'extra'),
    ()=>assert.throws(sample,/FILE_CHANGED/));
  f.manifest.files[0].relPath='elsewhere';
  write(path.join(f.stage,'Owner','elsewhere'),'same');
  write(path.join(f.game,'elsewhere'),'same');
  f.refresh();
  assert.throws(sample,/NOT_EXPECTED_HARDLINK/);
});

test('owner sampling detects new entries even when directory stat stays identical', t=>{
  for (const detached of [true,false]) {
    const f=ownerFixture(t);
    // Cover a still-open tree and a nested directory of an already sampled owner.
    const dir=detached ? path.join(f.stage,'Replacement') : path.dirname(f.staged);
    const lstat=fs.lstatSync, frozen=lstat(dir,{bigint:true});
    const sample=detached ? ()=>captureDetachedOwnerTree(f.value.health,'Replacement',f.value.manifestSHA256) : f.sample;
    try {
      fs.lstatSync=(file,options)=>file===dir && options?.bigint ? frozen : lstat(file,options);
      duringRead({deployed:f.replacement},()=>{
        if (detached) write(path.join(dir,'late-file'),'extra');
        else fs.mkdirSync(path.join(dir,'late-directory'));
      },()=>assert.throws(sample,/DISK_BASELINE_FILE_CHANGED/));
    } finally {fs.lstatSync=lstat;}
  }
});

test('owner sampling compares exact names even when the child count stays the same', t=>{
  const f=ownerFixture(t),dir=path.dirname(f.replacement),read=fs.readdirSync;
  let renamed=false;
  t.mock.method(fs,'readdirSync',(file,...args)=>{
    const names=read(file,...args);
    return renamed && file===dir ? names.map(name=>name.toUpperCase()) : names;
  });
  duringRead({deployed:f.replacement},()=>{renamed=true;},
    ()=>assert.throws(f.sample,/DISK_BASELINE_FILE_CHANGED/));
});

function largeCapture(t) {
  const f=fixture(t);
  for (let i=1;i<=200;i++) {
    const source=i===200?'Last':'Owner', relPath=`archive/pc/mod/${i}.archive`;
    const staged=path.join(f.stage,source,relPath);
    write(staged,'synthetic payload '+i);
    fs.linkSync(staged,path.join(f.game,relPath));
    f.manifest.files.push({source,relPath,target:''});
  }
  const options={...f.refresh(),apply:true};
  return {...f,options,last:path.join(f.stage,'Last/archive/pc/mod/200.archive')};
}

function watchRechecks(t,onSend) {
  t.mock.method(os,'availableParallelism',()=>4);
  const seen=new Map(), stopped=new Set();
  const post=Worker.prototype.postMessage, stop=Worker.prototype.terminate;
  t.mock.method(Worker.prototype,'postMessage',function(round){
    if (!seen.has(this)) seen.set(this,[]);
    seen.get(this).push(round);
    if (!onSend?.(this,round)) return post.call(this,round);
  });
  t.mock.method(Worker.prototype,'terminate',function(){
    stopped.add(this);
    return stop.call(this);
  });
  return {seen,stopped};
}

test('release capture rechecks all six sweeps in bounded workers and emits the same ledger',async t=>{
  const f=largeCapture(t);
  const serial=captureDiskBaseline(f.options);
  const {seen,stopped}=watchRechecks(t);
  const parallel=await captureReleaseDiskBaseline({...f.options,output:path.join(f.root,'parallel')});
  assert.equal(seen.size,3);
  assert.deepEqual(stopped,new Set(seen.keys()));
  for(const passes of seen.values()) assert.deepEqual(passes,[1,2,3,4,5,6]);
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const a=read(serial.file),b=read(parallel.file);
  assert.equal(a.records.length,201);
  assert.deepEqual({...a,atUTC:b.atUTC},b);
  assert.equal(hash(fs.readFileSync(parallel.file)),parallel.sha256);
});

test('release capture keeps small captures and one-core jobs serial',async t=>{
  const small=fixture(t),large=largeCapture(t);
  const {seen}=watchRechecks(t);
  await captureReleaseDiskBaseline({...small.options,apply:true});
  t.mock.method(os,'availableParallelism',()=>1);
  assert.equal((await captureReleaseDiskBaseline(large.options)).manifestPairs,201);
  assert.equal(seen.size,0);
});

for (const mode of ['file','parent','exit','wrong round','short count','error before write','error after last reply','late reply']) {
  test('release disk sweep fails closed on '+mode,async t=>{
    const f=largeCapture(t);
    const phase=mode==='parent'||mode==='error after last reply'?6:mode==='error before write'?4:2;
    let injected=false;
    let now=0;
    if(mode==='late reply') t.mock.method(performance,'now',()=>now);
    const {seen,stopped}=watchRechecks(t,(worker,n)=>{
      if(injected || n!==phase)return;
      injected=true;
      if(mode==='file')fs.appendFileSync(f.last,'changed');
      if(mode==='parent'){
        const dir=path.join(f.stage,'Last/archive');
        const before=node(f.last);
        fs.renameSync(dir,dir+'-old');
        fs.mkdirSync(dir);
        fs.renameSync(path.join(dir+'-old','pc'),path.join(dir,'pc'));
        assert.equal(node(f.last),before);
      }
      if(mode==='exit'){void worker.terminate();return true;}
      if(mode.startsWith('error ')) worker.once('message',()=>worker.emit('error',Error('after-ack')));
      if(mode==='late reply') worker.prependOnceListener('message',()=>{now+=120001;});
      if(mode==='short count'){worker.emit('message',{round:n,count:1});return true;}
      if(mode==='wrong round'){worker.emit('message',{round:n-1,count:0});return true;}
    });
    const error=mode==='parent'?/DISK_BASELINE_PARENT_CHANGED/:mode==='file'?/DISK_BASELINE_FILE_CHANGED/:/DISK_BASELINE_RECHECK_FAILED/;
    await assert.rejects(captureReleaseDiskBaseline(f.options),error);
    assert.ok(injected);
    assert.deepEqual(stopped,new Set(seen.keys()));
    assert.equal(fs.existsSync(f.output),phase===6);
  });
}

test('relative roots and a deployed manifest cannot support a detached sample', t=>{
  const f=ownerFixture(t);
  const sample=()=>captureDetachedOwnerTree(f.value.health,'Replacement',f.value.manifestSHA256);
  for(const field of ['stagingPath','targetPath']) {
    const saved=f.manifest[field];
    f.manifest[field]=path.relative(process.cwd(),saved);
    f.refresh();
    assert.throws(sample,/ABSOLUTE_PATH_REQUIRED/);
    f.manifest[field]=saved;
  }
  fs.linkSync(f.manifestPath,path.join(f.stage,'Owner','vortex.deployment.json'));
  f.manifest.files.push({source:'Owner',target:'',relPath:'vortex.deployment.json'});
  f.refresh();
  assert.throws(sample,/MANIFEST_ALIAS/);
});
