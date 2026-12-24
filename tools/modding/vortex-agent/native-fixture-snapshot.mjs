import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import ownZip from './own-zip.cjs';

// The curated mod list has no total count or pagination token. At the limit,
// equality of before/after slices cannot prove preservation of the inventory.
export const ORDINARY_MOD_LIMIT = 500;

// Neither the paired nor the stopped-host contract permits skipping its
// ordinary reads. Synthetic tracked archives have an exclusive contract.
export function isolatedFixtureMode(args) {
  const probes = ['--tracked-zip-probe', '--tracked-rar5-probe'].filter(key => args.includes(key));
  if (!args.includes('--isolated-only') && !probes.length) return false;
  if (probes.length !== 1) throw Error('ISOLATED_FIXTURE_OPTIONS');
  const switches = new Set(['--run', '--isolated-only', probes[0], '--mcp-local-archive', '--with-existing-mod']);
  const values = new Set(['--host-version', '--vortex-exe-sha256', '--support-extension', '--support-index-sha256']);
  const seen = new Map();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key) || !switches.has(key) && !values.has(key)) throw Error('ISOLATED_FIXTURE_OPTIONS');
    const value = switches.has(key) ? true : args[++i];
    if (!value || value !== true && value.startsWith('--')) throw Error('ISOLATED_FIXTURE_OPTIONS');
    seen.set(key, value);
  }
  if (args[0] !== '--run' || seen.get('--host-version') !== '2.12.0'
      || [...switches, ...values].some(key => key !== '--with-existing-mod' && !seen.has(key)))
    throw Error('ISOLATED_FIXTURE_OPTIONS');
  return true;
}

export function assertIsolatedSupportCopy(support) {
  // Refuse an ordinary user plugin path before inspecting anything there.
  const file = support.replaceAll('\\', '/');
  if (!/^[a-z]:\/(?:[^/]+\/)*local-state\/vortex-agent-native-fixture\/native_\d{17}\/userdata\/plugins\/Cyberpunk 2077 Support for Vortex [^/]+$/i.test(file)
      || /\/\.{1,2}\//.test(file)) throw Error('ISOLATED_FIXTURE_SUPPORT_COPY_REQUIRED');
}

export function isolatedHostSnapshot(config, census, pin = pinOrdinaryFile) {
  const executable = pin(config.exe, 256 * 1024 * 1024);
  const appAsar = pin(path.join(path.dirname(config.exe), 'resources/app.asar'), 512 * 1024 * 1024);
  if (executable.sha256 !== config.expectedExe || appAsar.sha256 !== config.expectedAsar)
    throw Error('ISOLATED_FIXTURE_HOST_CHANGED');
  return { mode: 'isolated-only', executable, appAsar, processes: census(true).sort((a, b) => a.pid - b.pid) };
}

export function isolatedEnvironment(root, env) {
  const inherited = Object.fromEntries(Object.entries(env).filter(([key]) =>
    /^(?:SystemRoot|windir|ComSpec|OS|Path|PATHEXT|ProgramFiles(?:\(x86\))?|ProgramW6432|SystemDrive|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(key)));
  const home = path.join(root, 'home');
  return { ...inherited, NEXUS_RUNTIME_WORKSPACE: root, USERPROFILE: home, HOME: home,
    HOMEDRIVE: path.parse(home).root.slice(0, -1), HOMEPATH: home.slice(2) };
}

function verifyFixtureZip(bytes) {
  const zip = ownZip.inspectOwnZip(bytes);
  assert.equal(zip.payloadFiles, 35);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 10), 35);
  let cursor = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < 35; i++) {
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50);
    assert.equal(bytes[cursor + 5], 0, 'FAT host');
    assert.equal(bytes.readUInt16LE(cursor + 10), 8, 'Deflate member');
    assert.equal(bytes.readUInt32LE(cursor + 38), 0x01a40000, '0644 attributes');
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  assert.equal(cursor, end);
  return zip.payload;
}

// Only this fixture: small one-byte vints, ordinary stored Windows files
// and CRCs for every header and member. No native decoder or installer data.
function verifyFixtureRar5(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '526172211a070100', 'RAR5 signature');
  let cursor = 8;
  const header = () => {
    const expected = bytes.readUInt32LE(cursor), size = bytes[cursor + 4];
    assert.ok(size > 0 && size < 128 && cursor + 5 + size <= bytes.length, 'RAR5 header length');
    const data = bytes.subarray(cursor + 4, cursor + 5 + size);
    assert.equal(crc32(data), expected, 'RAR5 header CRC');
    cursor += 5 + size;
    return data.subarray(1);
  };
  assert.deepEqual([...header()], [1, 0, 0]);
  const payload = Object.create(null);
  for (let i = 0; i < 35; i++) {
    const item = header(), size = item[2];
    assert.ok(size > 0 && size < 128 && cursor + size <= bytes.length);
    assert.deepEqual([...item.subarray(0, 6)], [2, 2, size, 4, size, 32]);
    assert.deepEqual([...item.subarray(10, 13)], [0, 0, item.length - 13]);
    const file = item.subarray(13).toString('utf8');
    assert.ok(!Object.hasOwn(payload, file), 'RAR5 duplicate member');
    const data = bytes.subarray(cursor, cursor + size);
    assert.equal(crc32(data), item.readUInt32LE(6), 'RAR5 member CRC');
    payload[file] = crypto.createHash('sha256').update(data).digest('hex');
    cursor += size;
  }
  assert.deepEqual([...header()], [5, 0, 0]);
  assert.equal(cursor, bytes.length, 'RAR5 trailing bytes');
  return payload;
}

// Check the actual archive after shutdown, independently of the installer's
// manifest and its choice to exclude the root document.
export function verifyTrackedFixtureDisk(input) {
  const modId = 'Fixture Scripts-990001-1-0';
  const archive = path.join(input.downloads, modId + (input.trackedRar5Probe ? '.rar' : '.zip'));
  const pin = pinOrdinaryFile(archive, 1024 * 1024);
  const bytes = fs.readFileSync(archive);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pin.sha256);
  const payload = input.trackedRar5Probe ? verifyFixtureRar5(bytes) : verifyFixtureZip(bytes);
  // Stock can remove its last deployment manifest on purge. No deployed
  // scripts or document may remain in either representation of an empty game.
  const manifest = path.join(input.game, 'vortex.deployment.json');
  if (fs.lstatSync(manifest, {throwIfNoEntry:false})) {
    pinOrdinaryFile(manifest, 1024 * 1024);
    assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')).files, []);
  }
  const digest = data => crypto.createHash('sha256').update(data).digest('hex');
  assert.equal(payload['ReadMe.txt'], digest('Synthetic archive-only document\n'));
  const absent = name => assert.equal(fs.lstatSync(path.join(input.game, name), {throwIfNoEntry:false}), undefined);
  absent('ReadMe.txt');
  let folder = path.join(input.stage, modId);
  for (const part of ['r6', 'scripts', 'McpFixture']) {
    assert.ok(fs.lstatSync(folder).isDirectory());
    assert.deepEqual(fs.readdirSync(folder), [part]);
    folder = path.join(folder, part);
  }
  assert.ok(fs.lstatSync(folder).isDirectory());
  const files = Array.from({length: 34}, (_, i) => 'file' + i + '.reds');
  assert.deepEqual(fs.readdirSync(folder).sort(), [...files].sort());
  for (const [i, file] of files.entries()) {
    const relative = 'r6/scripts/McpFixture/' + file;
    assert.equal(payload[relative], digest('// synthetic fixture member ' + i + '\n'));
    assert.equal(pinOrdinaryFile(path.join(folder, file), 1024).sha256, payload[relative]);
    absent(relative);
  }
  return { modId, sha256: pin.sha256, bytes: bytes.length };
}

// 2.12 InstallDriver skips finalization on an incomplete required round.
// Prove the round actually ended, not merely that the deploy event was absent.
export function assertPauseRound(version, modId, paused) {
  assert.ok(['2.11.0', '2.12.0'].includes(version));
  const deferred = version === '2.12.0';
  assert.equal(paused.postprocessCompleted, !deferred);
  assert.equal(paused.deploymentRequests, deferred ? 0 : 1);
  if (deferred) {
    assert.deepEqual(paused.dependencyRounds, [{ game: 'cyberpunk2077', mod: modId, recommendations: false }]);
    assert.notEqual(paused.manifestBefore, undefined);
    assert.deepEqual(paused.manifestAfter, paused.manifestBefore);
    assert.deepEqual(paused.targetAfter, paused.targetBefore);
    assert.equal(paused.pendingPayloadDeployed, false);
  }
}

export function observeFixtureTerminal(child) {
  let terminal = null;
  child.once('exit', (code, signal) => { terminal ??= { event: 'exit', code, signal }; });
  child.once('error', error => {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)
      ? error.code : 'FIXTURE_CHILD_ERROR';
    terminal ??= { event: 'error', code };
  });
  return () => terminal;
}

export function hasGracefulFixtureClose(receipt) {
  if (!Array.isArray(receipt?.events) || receipt.events.some(row => row?.phase === 'graceful-close-unavailable')) return false;
  const requests = receipt.events.filter(row => row?.phase === 'graceful-fixture-window-close-request');
  return requests.length === 1 && Number.isSafeInteger(requests[0].windowId) && requests[0].windowId > 0;
}

export function ordinaryProcessesPreserved(before, after) {
  const valid = rows => Array.isArray(rows) && rows.length > 0 && rows.length <= 65536
    && new Set(rows.map(row => row?.pid)).size === rows.length
    && rows.every(row => Number.isSafeInteger(row?.pid) && row.pid > 0
      && typeof row.generation === 'string' && /^[1-9][0-9]{14,18}$/.test(row.generation));
  if (!valid(before) || !valid(after)) return false;
  const observed = new Map(after.map(row => [row.pid, row]));
  return before.every(row => ['pid', 'parent', 'exe', 'type', 'generation']
    .every(key => row[key] === observed.get(row.pid)?.[key]));
}

export function assertOrdinaryModSnapshot(mods) {
  if (!Array.isArray(mods) || mods.some(mod => !mod || typeof mod !== 'object'
      || Array.isArray(mod) || typeof mod.id !== 'string' || !mod.id)
      || new Set(mods.map(mod => mod.id)).size !== mods.length)
    throw Error('ORDINARY_MOD_INVENTORY_INVALID');
  if (mods.length >= ORDINARY_MOD_LIMIT)
    throw Error('ORDINARY_MOD_INVENTORY_INCOMPLETE');
}


// The empty inventory is admitted explicitly by the complete native process reader.
export function stoppedOrdinaryCohort(rows, fixturePid) {
  if (!Array.isArray(rows)) return false;
  if (!rows.length) return fixturePid === undefined;
  return Number.isSafeInteger(fixturePid) && fixturePid > 0
    && rows.filter(row => row.type === '').length === 1
    && rows.some(row => row.type === '' && row.pid === fixturePid);
}

const requirePin = (condition, code) => { if (!condition) throw Error(code); };

function realOrdinaryPath(file, info) {
  requirePin(!info.isSymbolicLink() && fs.realpathSync.native(file).toLowerCase() === file.toLowerCase(),
    'STOPPED_ORDINARY_FILE_ALIAS');
}
function ordinaryParentPins(file) {
  const parents = [];
  for (let parent = path.dirname(file); ; parent = path.dirname(parent)) {
    parents.unshift(parent);
    if (parent === path.dirname(parent)) break;
  }
  return parents.map(parent => {
    const info = fs.lstatSync(parent, { bigint: true });
    realOrdinaryPath(parent, info);
    requirePin(info.isDirectory(), 'STOPPED_ORDINARY_PARENT_REFUSED');
    return `${info.dev}:${info.ino}`;
  });
}

function fileGeneration(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.nlink].join(':');
}

export function pinOrdinaryFile(file, limit) {
  ordinaryParentPins(file);
  const expected = fs.lstatSync(file, { bigint: true });
  realOrdinaryPath(file, expected);
  requirePin(expected.isFile() && expected.size > 0n && expected.size <= BigInt(limit) && expected.nlink === 1n,
    'STOPPED_ORDINARY_FILE_REFUSED');
  const fd = fs.openSync(file, 'r');
  try {
    const generation = fileGeneration(expected);
    requirePin(generation === fileGeneration(fs.fstatSync(fd, { bigint: true })), 'STOPPED_ORDINARY_FILE_CHANGED');
    const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(256 * 1024);
    for (let remaining = Number(expected.size); remaining > 0;) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null);
      requirePin(count > 0, 'STOPPED_ORDINARY_FILE_CHANGED');
      digest.update(buffer.subarray(0, count));
      remaining -= count;
    }
    requirePin(generation === fileGeneration(fs.fstatSync(fd, { bigint: true }))
      && generation === fileGeneration(fs.lstatSync(file, { bigint: true })), 'STOPPED_ORDINARY_FILE_CHANGED');
    return { file, generation, sha256: digest.digest('hex') };
  } finally { fs.closeSync(fd); }
}

export function observeOrdinaryHold(file) {
  const parentPins = ordinaryParentPins(file);
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return pinOrdinaryFile(file, 1024 * 1024);
  const currentParents = ordinaryParentPins(file);
  requirePin(parentPins.every((pin, index) => pin === currentParents[index])
    && !fs.lstatSync(file, { throwIfNoEntry: false }), 'STOPPED_ORDINARY_HOLD_CHANGED');
  return { file, present: false, parentPins };
}
