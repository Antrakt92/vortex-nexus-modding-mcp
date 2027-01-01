#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { remote } from './bridge.mjs';
import paths from './paths.cjs';
import credential from './credential.cjs';
import ownZip from './own-zip.cjs';
import { makeOwnedBinaryPatchCollection, makeOwnedBinaryPatchFixture } from './native-collection-patch-fixture.mjs';
import {readInventorySnapshot} from './session.mjs';
import { ORDINARY_MOD_LIMIT, ordinaryModProof, assertOrdinaryModSnapshot, hasGracefulFixtureClose, observeFixtureTerminal,
  assertIsolatedSupportCopy, isolatedEnvironment, isolatedFixtureMode, isolatedHostSnapshot,
  inventoryDiagnostic, remainingFixturePids, observeOrdinaryHold, ordinaryProcessesPreserved,
  pinOrdinaryFile, residentFixtureSource, stoppedOrdinaryCohort } from './native-fixture-snapshot.mjs';
const base = path.join(paths.workspace, 'local-state/vortex-agent-native-fixture');
const here = path.dirname(fileURLToPath(import.meta.url));
const must = (ok, code) => { if (!ok) throw Error(code); };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const write = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
function planClientSources(releaseCaptureProbe = false, reusePreparer = false, sourceRoot = here) {
  const found = new Map(), pending = [releaseCaptureProbe ? 'collect-release-state.mjs' : 'session.mjs'];
  if (reusePreparer) pending.push('prepare-reuse-review.mjs');
  while (pending.length) {
    const relative = pending.pop(); if (found.has(relative)) continue;
    must(found.size < 64 && /^[a-zA-Z0-9_.-]+\.(?:mjs|cjs|json)$/.test(relative), 'FIXTURE_CLIENT_SOURCE_SCOPE');
    const file = path.join(sourceRoot, relative);
    for (let p = file; ; p = path.dirname(p)) { must(!fs.lstatSync(p).isSymbolicLink(), 'FIXTURE_CLIENT_SOURCE_REPARSE'); if (p === path.dirname(p)) break; }
    const stat = fs.statSync(file, { bigint: true });
    must(stat.isFile() && stat.size <= 1024n * 1024n, 'FIXTURE_CLIENT_SOURCE_LIMIT');
    const bytes = fs.readFileSync(file);
    found.set(relative, { sha256: sha(bytes), generation: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') });
    if (relative.endsWith('.json')) continue;
    for (const match of bytes.toString('utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(|\brequire\s*\(|\bnew\s+Worker\s*\(\s*new\s+URL\s*\()\s*['"]([^'"]+)['"]/g)) {
      if (match[1].startsWith('node:')) continue;
      must(/^\.\/[a-zA-Z0-9_.-]+\.(?:mjs|cjs|json)$/.test(match[1]), 'FIXTURE_CLIENT_EXTERNAL_IMPORT');
      pending.push(match[1].slice(2));
    }
  }
  return Object.fromEntries([...found].sort(([a], [b]) => a.localeCompare(b)));
}
// No client path is accepted from the CLI. Keep the whole session/bridge
// import graph in the fresh fixture, including the circular ESM imports.
function prepareBatchClient(root) {
  const planClientRoot = path.join(root, 'batch-client');
  const original = planClientSources();
  fs.mkdirSync(planClientRoot);
  for (const relative of Object.keys(original))
    fs.copyFileSync(path.join(here, relative), path.join(planClientRoot, relative), fs.constants.COPYFILE_EXCL);
  const planClientSourcesCopy = planClientSources(false, false, planClientRoot);
  must(Object.keys(original).length === Object.keys(planClientSourcesCopy).length
    && Object.keys(original).every(name => planClientSourcesCopy[name]?.sha256 === original[name].sha256)
    && JSON.stringify(original) === JSON.stringify(planClientSources()), 'FIXTURE_CLIENT_SOURCE_CHANGED');
  return {planClientRoot, planClientSources:planClientSourcesCopy};
}
async function tool(name, args = {}) {
  const ordinaryIndex = process.argv.indexOf('--ordinary-workspace');
  const ordinary = ordinaryIndex >= 0 ? paths.resolvePaths({ env: {
    NEXUS_WORKSPACE: paths.absolute(process.argv[ordinaryIndex + 1], 'ORDINARY_WORKSPACE'),
  } }) : paths;
  const result = await remote('tools/call', { name, arguments: args }, fetch,
    () => credential.readToken(ordinary.credentials));
  must(!result.isError, 'ORDINARY_READ_FAILED'); return JSON.parse(result.content[0].text);
}
function processes(allowEmpty = false, fixturePid) {
  let inventoryStage = 'WINDOWS_ROOT';
  try {
    const windows = process.env.SystemRoot;
    must(process.platform === 'win32' && typeof windows === 'string'
      && /^[a-z]:\\[^<>:"|?*\x00-\x1f]+$/i.test(windows)
      && path.win32.normalize(windows) === windows, 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
    inventoryStage = 'HELPER';
    const result = spawnSync(path.win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(here, 'fixture-process-inventory.ps1'), ...(allowEmpty ? ['-AllowEmpty'] : []),
        ...(fixturePid === undefined ? [] : ['-ExpectedMainPid', String(fixturePid)])],
      { encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (fixturePid !== undefined && result && !result.error && !result.signal && result.status === 75
      && result.stdout === '' && result.stderr?.trim() === 'FIXTURE_PROCESS_COHORT_CHANGED')
      throw Error('FIXTURE_PROCESS_COHORT_CHANGED');
    if (result?.error?.code === 'ETIMEDOUT') inventoryStage = 'TIMEOUT';
    else if (result?.signal) inventoryStage = 'SIGNAL';
    else if (result && !result.error && result.status === 76 && result.stdout === '' && typeof result.stderr === 'string') {
      const marker = /^CENSUS_(CHANGED|ENUMERATION|EXITED|GENERATION|EXECUTABLE|ROOT|SYSTEM)\r?\n?$/.exec(result.stderr);
      if (marker) inventoryStage = marker[1];
    }
    must(result && !result.error && result.status === 0 && !result.signal && typeof result.stdout === 'string'
      && typeof result.stderr === 'string' && result.stderr.trim() === '', 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
    inventoryStage = 'JSON';
    const value = JSON.parse(result.stdout);
    inventoryStage = 'ENVELOPE';
    const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
      && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
    must(exact(value, ['Schema', 'Complete', 'Count', 'Processes']) && value.Schema === 'fixture-process-inventory/1'
      && value.Complete === true && Number.isSafeInteger(value.Count) && value.Count >= (allowEmpty ? 0 : 1) && value.Count <= 65536
      && Array.isArray(value.Processes) && value.Processes.length === value.Count, 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
    inventoryStage = 'IDENTITY';
    const ids = new Set();
    for (const row of value.Processes) {
      must(exact(row, ['ProcessId', 'ParentProcessId', 'ExecutablePath', 'StartTicks', 'IsMain'])
        && Number.isSafeInteger(row.ProcessId) && row.ProcessId > 0 && row.ProcessId <= 0xffffffff && !ids.has(row.ProcessId)
        && Number.isSafeInteger(row.ParentProcessId) && row.ParentProcessId >= 0 && row.ParentProcessId <= 0xffffffff
        && row.ProcessId !== row.ParentProcessId && typeof row.ExecutablePath === 'string'
        && row.ExecutablePath.toLowerCase() === 'c:\\program files\\vortex\\vortex.exe'
        && typeof row.StartTicks === 'string' && /^[1-9][0-9]{14,18}$/.test(row.StartTicks)
        && BigInt(row.StartTicks) <= 9223372036854775807n && typeof row.IsMain === 'boolean', 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
      ids.add(row.ProcessId);
    }
    inventoryStage = 'LINEAGE';
    const rows = new Map(value.Processes.map(row => [row.ProcessId, row]));
    must((allowEmpty && rows.size === 0) || value.Processes.some(row => row.IsMain), 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
    for (const row of value.Processes) {
      must(row.IsMain === !ids.has(row.ParentProcessId), 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
      const visited = new Set([row.ProcessId]);
      let child = row, parent = rows.get(child.ParentProcessId);
      while (parent) {
        must(!visited.has(parent.ProcessId) && BigInt(parent.StartTicks) <= BigInt(child.StartTicks), 'FIXTURE_PROCESS_LIST_UNVERIFIABLE');
        visited.add(parent.ProcessId); child = parent; parent = rows.get(child.ParentProcessId);
      }
    }
    return value.Processes.map(row => ({ pid: row.ProcessId, parent: row.ParentProcessId, exe: row.ExecutablePath,
      type: row.IsMain ? '' : 'helper', generation: row.StartTicks }));
  } catch (error) {
    if (error.message === 'FIXTURE_PROCESS_COHORT_CHANGED') throw error;
    throw Object.assign(Error('FIXTURE_PROCESS_LIST_UNVERIFIABLE'), { inventoryStage });
  }
}
function crc32(data) {
  let c = 0xffffffff;
  for (const b of data) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function zip(name, data) {
  return zipFiles([[name, data]]);
}
function zipFiles(files) {
  const locals = [], entries = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), crc = crc32(data), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    entries.push(central, n);
    offset += local.length + n.length + data.length;
  }
  const end = Buffer.alloc(22), directory = Buffer.concat(entries);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function absentOrdinaryListener() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(3701, '127.0.0.1');
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); reject(Error('ORDINARY_VORTEX_LISTENER_PRESENT')); });
    socket.once('timeout', () => { socket.destroy(); reject(Error('ORDINARY_VORTEX_LISTENER_UNVERIFIABLE')); });
    socket.once('error', error => {
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(Error('ORDINARY_VORTEX_LISTENER_UNVERIFIABLE'));
    });
  });
}
async function observeFixtureCohort(fixturePid) {
  for (let count = 0; count < 3; count++) {
    try { return processes(true, fixturePid); }
    catch (error) {
      if (error.message !== 'FIXTURE_PROCESS_COHORT_CHANGED' || count === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
}
function hostPins(config) {
  const executable = pinOrdinaryFile(config.exe, 256 * 1024 * 1024);
  must(executable.sha256 === config.expectedExe, 'ORDINARY_VORTEX_EXECUTABLE_CHANGED');
  const appAsar = pinOrdinaryFile(path.join(path.dirname(config.exe), 'resources/app.asar'), 512 * 1024 * 1024);
  must(appAsar.sha256 === config.expectedAsar, 'ORDINARY_VORTEX_APP_ASAR_CHANGED');
  return { executable, appAsar, hold: observeOrdinaryHold(config.hold) };
}
function loadFixtureAdmission(version) {
  must(['2.9.1', '2.10.1', '2.11.0', '2.12.0'].includes(version), 'FIXTURE_HOST_VERSION_UNREVIEWED');
  const bytes = fs.readFileSync(path.join(here, 'stock-vortex-' + version + '-admission.json'));
  const admission = JSON.parse(bytes);
  must(admission.schema === 'stock-vortex-source-admission/1' && admission.vortexVersion === version
    && /^[a-f0-9]{64}$/.test(admission.appAsarSha256) && Array.isArray(admission.extensions)
    && (!['2.11.0', '2.12.0'].includes(version) || /^[a-f0-9]{64}$/.test(admission.provenance?.vortexExeSha256))
    && (version === '2.9.1' || /^[a-f0-9]{40}$/.test(admission.provenance?.vortexSourceCommit)),
    'FIXTURE_HOST_ADMISSION_INVALID');
  return { admission, sha256: sha(bytes) };
}
function reviewedFixtureExtensions(review, support, supportIndexSha256, executable) {
  const entry = review.admission.extensions.find(item => item.kind === 'user' && item.folder === path.basename(support)
    && /^Cyberpunk 2077 Support for Vortex /.test(item.folder));
  must(entry?.files.some(file => file.path === 'index.js' && file.sha256 === supportIndexSha256),
    'FIXTURE_SUPPORT_NOT_STOCK_REVIEWED');
  // Vortex labels unpacked bundled extensions as dynamic as well as user plugins.
  // Apply the reviewed bundled closure and the synthetic fixture's own plugins only.
  const bundledRoot = path.join(path.dirname(executable), 'resources/app.asar.unpacked/bundledPlugins');
  return {
    appAsarSha256: review.admission.appAsarSha256,
    hostVersion: review.admission.vortexVersion,
    sourceAdmissionSHA256: review.sha256,
    supportIndexSha256,
    supportSources: entry.files,
    dynamicSources: review.admission.extensions.filter(item => item.kind === 'bundled')
      .map(item => ({ path: path.join(bundledRoot, item.folder), files: item.files })),
  };
}
async function stoppedSnapshot(config) {
  const cohort = processes(true);
  must(stoppedOrdinaryCohort(cohort), 'ORDINARY_VORTEX_NOT_STOPPED');
  await absentOrdinaryListener();
  const manifest = pinOrdinaryFile(config.manifest, 64 * 1024 * 1024);
  return { mode: 'stopped', processes: cohort, ...hostPins(config), manifest, manifestSha256: manifest.sha256 };
}
async function pairedSnapshot(config, afterExit) {
  // Electron can still be closing helpers when its main process exits.
  // Allow a short drain before the first read. Never retry a failed census.
  if (afterExit) await new Promise(resolve => setTimeout(resolve, 300));
  const baseline = await snapshot();
  const mains = baseline.processes.filter(p => p.type === '');
  must(mains.length === 1 && path.normalize(mains[0].exe).toLowerCase() === config.exe.toLowerCase(),
    'ORDINARY_VORTEX_EXECUTABLE_UNVERIFIABLE');
  const manifest = pinOrdinaryFile(baseline.manifestPath, 64 * 1024 * 1024);
  must(manifest.sha256 === baseline.manifestSha256, 'ORDINARY_VORTEX_MANIFEST_CHANGED');
  return { ...baseline, ...hostPins(config), manifest };
}
async function snapshot() {
  const health = await tool('health'), profiles = await tool('list_profiles', { gameId: 'cyberpunk2077' });
  const page = health.inventoryPageVersion === 1
    ? await readInventorySnapshot(tool,'cyberpunk2077','list_mods',health.inventoryMaxPageSize) : null;
  const mods = page?.rows ?? await tool('list_mods', { gameId: 'cyberpunk2077', limit: ORDINARY_MOD_LIMIT });
  const modGeneration = page ? ordinaryModProof(health,page) : undefined;
  assertOrdinaryModSnapshot(mods,health,modGeneration);
  const manifestPath = path.join(health.gamePath, 'vortex.deployment.json');
  return { health, profiles, mods, modGeneration, manifestPath, manifestSha256: sha(fs.readFileSync(manifestPath)), processes: processes() };
}
async function main() {
  must(process.platform === 'win32' && process.argv[2] === '--run', 'USAGE_native-fixture.mjs_--run_--support-extension_PATH_--support-index-sha256_SHA');
  const isolated = isolatedFixtureMode(process.argv.slice(2));
  must(!process.argv.includes('--candidate-assessment') || process.argv.includes('--mcp-local-archive')
    && process.argv.includes('--with-existing-mod'), 'CANDIDATE_ASSESSMENT_REQUIRES_EXISTING_CURATED_FIXTURE');
  must(!process.argv.includes('--own-local-plan') || process.argv.includes('--mcp-local-archive')
    && process.argv.includes('--with-existing-mod') && !process.argv.includes('--candidate-assessment'),
  'OWN_LOCAL_PLAN_REQUIRES_EXCLUSIVE_EXISTING_CURATED_FIXTURE');
  const stopped = process.argv.includes('--stopped-ordinary');
  const option = flag => {
    const i = process.argv.indexOf(flag);
    return i > 2 ? process.argv[i + 1] : undefined;
  };
  const hostVersion = option('--host-version');
  const reviewedModernStock = ['2.11.0', '2.12.0'].includes(hostVersion);
  const curated = process.argv.includes('--mcp-local-archive');
  const wizardProbe = process.argv.includes('--required-wizard-probe');
  const inputLoaderProbe = process.argv.includes('--input-loader-archive');
  must(!inputLoaderProbe || reviewedModernStock && curated && !stopped && !wizardProbe
    && !['--own-local-plan', '--candidate-assessment', '--with-existing-mod', '--native-dialog-probe',
      '--native-dialog-probe-all'].some(flag => process.argv.includes(flag)), 'INPUT_LOADER_REQUIRES_PAIRED_STOCK_211_OR_212');
  const countArg = option('--wizard-member-count');
  must(!process.argv.includes('--wizard-member-count') || wizardProbe && ['1', '2'].includes(countArg),
    'WIZARD_MEMBER_COUNT_INVALID');
  const memberCount = countArg === '2' ? 2 : 1;
  const skipOptional = process.argv.includes('--wizard-skip-one-optional');
  const manualOptional = process.argv.includes('--wizard-verify-selected-optional');
  must(!manualOptional || wizardProbe && skipOptional, 'MANUAL_OPTIONAL_REQUIRES_SKIPPED_WIZARD');
  const patchProbe = process.argv.includes('--wizard-binary-patch-probe');
  const privatePauseProbe = process.argv.includes('--wizard-private-pause-probe');
  const privateReuseRecoveryProbe = process.argv.includes('--wizard-private-reuse-recovery-probe');
  const privateReuseProbe = privateReuseRecoveryProbe || process.argv.includes('--wizard-private-reuse-probe');
  const typedEarlyPauseProbe = process.argv.includes('--wizard-private-early-pause-probe');
  const privateCancelPauseProbe = typedEarlyPauseProbe || process.argv.includes('--wizard-private-dialog-cancel-pause-probe');
  const privateCancelProbe = privateCancelPauseProbe || process.argv.includes('--wizard-private-dialog-cancel-probe');
  const privateDialogProbe = privateCancelProbe || process.argv.includes('--wizard-private-dialog-probe');
  const privateStalePatchProbe = process.argv.includes('--wizard-private-stale-patch-probe');
  const patchVariantWithoutOldList = process.argv.includes('--wizard-private-patch-variant-without-old-list');
  const privatePatchVariantProbe = process.argv.includes('--wizard-private-patch-variant-probe');
  must(!patchVariantWithoutOldList || privatePatchVariantProbe,'PRIVATE_VARIANT_PROBE_REQUIRED');
  const privateSameRendererProbe = privateDialogProbe || privateStalePatchProbe || privatePatchVariantProbe
    || process.argv.includes('--wizard-private-same-renderer-probe');
  must([privateDialogProbe,privateStalePatchProbe,privatePatchVariantProbe].filter(Boolean).length <= 1,
    'PRIVATE_PATCH_PROBES_REQUIRE_EXCLUSIVE_SAME_RENDERER');
  const privateLifecycleProbe = privatePauseProbe || privateReuseProbe || privateSameRendererProbe
    || process.argv.includes('--wizard-private-lifecycle-probe');
  must(!privateReuseProbe || !privatePauseProbe && memberCount === 1, 'PRIVATE_REUSE_REQUIRES_SINGLE_LIFECYCLE_MEMBER');
  const explicitPrivateRestart = process.argv.includes('--wizard-private-restart-probe');
  must(!privateSameRendererProbe || memberCount === 1 && !privatePauseProbe && !privateReuseProbe && !explicitPrivateRestart,
    'SAME_RENDERER_REQUIRES_SINGLE_FRESH_LIFECYCLE_MEMBER');
  const privateRestartProbe = privateLifecycleProbe && !privateSameRendererProbe || explicitPrivateRestart;
  const privateRetirementProbe = process.argv.includes('--wizard-private-retirement-probe');
  must(!privateRetirementProbe || reviewedModernStock && !privateRestartProbe && !privateSameRendererProbe,
    'PRIVATE_RETIREMENT_REQUIRES_STOCK_211_OR_212_STAGING_WITHOUT_ACTIVATION');
  const privateStageProbe = privateRestartProbe || privateSameRendererProbe || privateRetirementProbe
    || process.argv.includes('--wizard-private-stage-probe');
  const releaseCaptureProbe = privateStageProbe || process.argv.includes('--wizard-release-capture-probe');
  const releaseStateProbe = releaseCaptureProbe || process.argv.includes('--wizard-release-state-probe');
  must(!releaseStateProbe || wizardProbe && !skipOptional && !patchProbe,
    'RELEASE_STATE_REQUIRES_REQUIRED_WIZARD');
  must(!releaseCaptureProbe || path.relative(path.resolve(here, '../../..'), paths.workspace) === '',
    'RELEASE_CAPTURE_PROBE_REQUIRES_SOURCE_WORKSPACE');
  const wizardRunner = process.argv.includes('--wizard-runner');
  must(!wizardRunner || wizardProbe && !skipOptional && !patchProbe, 'WIZARD_RUNNER_REQUIRES_REQUIRED_ONLY_PROBE');
  const crcMismatch = process.argv.includes('--wizard-binary-patch-crc-mismatch');
  must(!crcMismatch || patchProbe, 'WIZARD_CRC_MISMATCH_REQUIRES_BINARY_PROBE');
  must(!patchProbe || wizardProbe && memberCount === 1 && !skipOptional, 'WIZARD_BINARY_PROBE_REQUIRES_ONE_OWNED_BUNDLE');
  must(!skipOptional || wizardProbe, 'WIZARD_OPTIONAL_PROBE_REQUIRES_WIZARD');
  must(!wizardProbe || (reviewedModernStock && curated && !stopped
    && !['--own-local-plan', '--candidate-assessment', '--with-existing-mod', '--native-dialog-probe',
      '--native-dialog-probe-all'].some(flag => process.argv.includes(flag))), 'WIZARD_PROBE_REQUIRES_PAIRED_STOCK_211_OR_212');
  let wizardVersion;
  if (wizardProbe) {
    const source = paths.absolute(option('--fixture-version-dll'), 'FIXTURE_VERSION_DLL');
    const pin = pinOrdinaryFile(source, 4 * 1024 * 1024);
    must(path.extname(source).toLowerCase() === '.dll'
      && pin.sha256 === option('--fixture-version-dll-sha256'), 'FIXTURE_VERSION_RESOURCE_PIN_REQUIRED');
    wizardVersion = { source, sha256: pin.sha256 };
  }
  const cleanupBatchProbe = process.argv.includes('--cleanup-batch-probe');
  const downloadRetirementProbe = cleanupBatchProbe || process.argv.includes('--download-retirement-probe');
  must(!downloadRetirementProbe || (reviewedModernStock && curated && !stopped && !wizardProbe
    && !inputLoaderProbe && !['--own-local-plan', '--candidate-assessment', '--with-existing-mod', '--native-dialog-probe',
      '--native-dialog-probe-all'].some(flag => process.argv.includes(flag))), 'DOWNLOAD_RETIREMENT_REQUIRES_PAIRED_STOCK_211_OR_212');
  const nativeDialogProbeAll = process.argv.includes('--native-dialog-probe-all');
  const nativeDialogProbe = nativeDialogProbeAll || process.argv.includes('--native-dialog-probe');
  must(!nativeDialogProbe || (reviewedModernStock && curated), 'NATIVE_DIALOG_PROBE_REQUIRES_STOCK_211_OR_212');
  must(!process.argv.includes('--host-version') || (hostVersion && curated
    && !process.argv.includes('--source-admission') && !process.argv.includes('--source-admission-sha256')),
    'FIXTURE_HOST_VERSION_REQUIRES_REVIEWED_CURATED_ROUTE');
  const stockReview = (stopped || hostVersion) ? loadFixtureAdmission(hostVersion || '2.9.1') : null;
  let hostConfig;
  if (stockReview) {
    const expectedExe = option('--vortex-exe-sha256');
    if (reviewedModernStock) {
      must(expectedExe === stockReview.admission.provenance.vortexExeSha256, 'FIXTURE_EXECUTABLE_NOT_STOCK_REVIEWED');
    }
    const outside = (parent, child) => {
      const relative = path.relative(parent, child);
      return path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep);
    };
    hostConfig = { expectedAsar: stockReview.admission.appAsarSha256,
      exe: 'C:\\Program Files\\Vortex\\Vortex.exe', expectedExe };
    if (!isolated) {
      const ordinary = paths.absolute(option('--ordinary-workspace'), 'ORDINARY_WORKSPACE');
      must(/^[a-f0-9]{64}$/.test(expectedExe || '') && outside(ordinary, paths.workspace)
        && outside(paths.workspace, ordinary), 'FIXTURE_ORDINARY_PINS_REQUIRED');
      hostConfig.hold = path.join(ordinary, 'local-state/vortex-agent-build/receipts/unresolved.json');
    }
    if (stopped) {
      const manifest = paths.absolute(option('--ordinary-manifest'), 'ORDINARY_DEPLOYMENT_MANIFEST');
      must(path.basename(manifest).toLowerCase() === 'vortex.deployment.json'
        && outside(paths.workspace, manifest), 'STOPPED_ORDINARY_PINS_REQUIRED');
      hostConfig.manifest = manifest;
    }
  }
  const supportIndex = process.argv.indexOf('--support-extension');
  const hashIndex = process.argv.indexOf('--support-index-sha256');
  must(supportIndex > 2 && hashIndex > 2 && process.argv[supportIndex + 1]
    && /^[a-f0-9]{64}$/.test(process.argv[hashIndex + 1] || ''), 'EXPLICIT_PINNED_SUPPORT_EXTENSION_REQUIRED');
  const support = paths.absolute(process.argv[supportIndex + 1], 'SUPPORT_EXTENSION');
  if (isolated) {
    assertIsolatedSupportCopy(support);
    must(/^[a-z]:\\/i.test(paths.workspace), 'ISOLATED_FIXTURE_LOCAL_WORKSPACE_REQUIRED');
    for (const name of ['info.json', 'index.js']) pinOrdinaryFile(path.join(support, name), 32 * 1024 * 1024);
  }
  for (let p = support; p !== path.dirname(p); p = path.dirname(p)) must(!fs.lstatSync(p).isSymbolicLink(), 'SUPPORT_REPARSE_POINT');
  const supportInfo = JSON.parse(fs.readFileSync(path.join(support, 'info.json'), 'utf8'));
  must(typeof supportInfo.name === 'string' && /cyberpunk.*2077/i.test(supportInfo.name)
    && sha(fs.readFileSync(path.join(support, 'index.js'))) === process.argv[hashIndex + 1], 'SUPPORT_IDENTITY_OR_SOURCE_PIN_MISMATCH');
  must(fs.existsSync(path.dirname(base)), 'FIXTURE_PARENT_MISSING');
  for (let p = path.dirname(base); p !== path.dirname(p); p = path.dirname(p)) must(!fs.lstatSync(p).isSymbolicLink(), 'ANCESTOR_REPARSE_POINT');
  await new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', () => reject(Error('PORT_3702_OCCUPIED'))); s.listen(3702, '127.0.0.1', () => s.close(resolve)); });
  const reviewedInputs = curated && stockReview
    ? reviewedFixtureExtensions(stockReview, support, process.argv[hashIndex + 1], hostConfig.exe) : null;
  const readOrdinary = isolated ? () => isolatedHostSnapshot(hostConfig, processes)
    : stopped ? () => stoppedSnapshot(hostConfig)
    : stockReview ? afterExit => pairedSnapshot(hostConfig, afterExit) : snapshot;
  const before = await readOrdinary();
  const runId = 'native_' + new Date().toISOString().replace(/[^0-9]/g, '');
  const root = path.join(base, runId);
  fs.mkdirSync(base, { recursive: true });
  must(!fs.lstatSync(base).isSymbolicLink() && fs.realpathSync.native(base).toLowerCase() === base.toLowerCase(),
    'ISOLATED_FIXTURE_BASE_ALIAS');
  fs.mkdirSync(root);
  write(path.join(root, 'ordinary-before.json'), before);
  const input = { root, runId, adapterReceipts: path.join(root, 'local-state/vortex-agent-build/receipts'), userData: path.join(root, 'userdata'), earlyData: path.join(root, 'early-userdata'), game: path.join(root, 'game'), stage: path.join(root, 'staging'), downloads: path.join(root, 'downloads/cyberpunk2077'), archive: path.join(root, 'inbox/native-agent-synthetic.zip'), payloadPath: 'archive/pc/mod/native_agent_fixture.archive' };
  if (isolated) {
    if (['--tracked-batch-probe','--tracked-remainder-probe','--owner-switch-probe','--tracked-switch-probe'].some(flag=>process.argv.includes(flag))) {
      if (process.argv.includes('--tracked-switch-probe')) input.trackedSwitchProbe = true;
      else if (process.argv.includes('--owner-switch-probe')) input.ownerSwitchProbe = true;
      else if (process.argv.includes('--tracked-remainder-probe')) input.trackedRemainderProbe = true;
      else input.trackedBatchProbe = true;
      Object.assign(input, prepareBatchClient(root));
    } else if (process.argv.includes('--tracked-rar5-probe')) input.trackedRar5Probe = true;
    else if (cleanupBatchProbe) input.cleanupBatchProbe = true;
    else input.trackedZipProbe = true;
  }
  // Paired mode authorizes reads in the parent only. Every child gets
  // the same fresh home and Windows known folders.
  for (const dir of ['Documents','Downloads','Desktop'])
    fs.mkdirSync(path.join(root, 'home', dir), {recursive:true});
  for (const p of [input.userData, input.earlyData, input.game, input.stage, input.downloads, path.dirname(input.archive), path.join(root, 'appdata/Vortex'), path.join(root, 'localappdata'), path.join(root, 'temp'), path.join(root, 'programdata')]) fs.mkdirSync(p, { recursive: true });
  const payload = Buffer.from('OWN SYNTHETIC VORTEX AGENT PAYLOAD\n'), sentinel = Buffer.from('ORIGINAL SYNTHETIC SENTINEL\n');
  const archive = zip(input.payloadPath, payload);
  fs.writeFileSync(input.archive, archive, { flag: 'wx' });
  if (inputLoaderProbe) {
    const file = paths.absolute(option('--input-loader-archive'), 'INPUT_LOADER_ARCHIVE');
    const pin = pinOrdinaryFile(file, ownZip.LIMITS.archiveBytes);
    const name = path.basename(file);
    must(/^[A-Za-z0-9][A-Za-z0-9_.-]*\.zip$/.test(name) && name !== path.basename(input.archive)
      && pin.sha256 === option('--input-loader-archive-sha256'), 'INPUT_LOADER_ARCHIVE_PIN_REQUIRED');
    const probeArchive = path.join(path.dirname(input.archive), name);
    fs.copyFileSync(file, probeArchive, fs.constants.COPYFILE_EXCL);
    const proof = ownZip.inspectOwnZip(fs.readFileSync(probeArchive));
    must(proof.sha256 === pin.sha256
      && Object.keys(proof.payload).some(p => /^r6\/input\/[^/]+\.xml$/.test(p)), 'INPUT_LOADER_ARCHIVE_SCOPE');
    input.inputLoaderProbe = { archive: probeArchive, name, sha256: proof.sha256, size: proof.bytes, payload: proof.payload };
  }
  input.installRoute = process.argv.includes('--mcp-local-archive') ? 'mcp-local-archive'
    : process.argv.includes('--local-archive') ? 'local-archive' : 'tracked-download';
  input.withExistingMod = process.argv.includes('--with-existing-mod');
  if (cleanupBatchProbe) {
    input.devProbe=Array.from({length:4},(_,i)=>{
      const archivePath=path.join(path.dirname(input.archive),'Clean-Inventory-Fixture-DEV-LOCAL-'+i+'.zip');
      const data=zip('archive/pc/mod/fixture_dev_'+i+'.archive',Buffer.from('synthetic developer copy '+i));
      fs.writeFileSync(archivePath,data,{flag:'wx'});
      return {archivePath,size:data.length,sha256:sha(data)};
    });
  }
  if (downloadRetirementProbe) {
    const stamp = runId.slice('native_'.length);
    input.downloadRetirementProbe = ['target', 'sibling'].map((role, index) => {
      const name = `dr-${stamp}-${role[0]}.zip`;
      const requestId = `dr_${stamp}_${role === 'target' ? 'target' : 'consumer'}`;
      must(path.join(input.downloads, 'vortex-mcp-retained-' + requestId, name).length <= 248,
        'FIXTURE_DOWNLOAD_RETIREMENT_REQUIRES_SHORT_WORKSPACE');
      const archive = path.join(path.dirname(input.archive), name);
      const payload = Buffer.from(`OWN SYNTHETIC TRACKED DOWNLOAD ${role} ${runId}\n`);
      const bytes = zip(`archive/pc/mod/native_agent_download_retirement_${role}.archive`, payload);
      fs.writeFileSync(archive, bytes, { flag: 'wx' });
      return { role, name, archive, requestId, size: bytes.length, sha256: sha(bytes),
        nexusModId: 2000000100 + index, nexusFileId: 2000000200 + index };
    });
  }
  input.nativeDialogProbe = nativeDialogProbe;
  if (nativeDialogProbeAll) input.nativeDialogProbeMode = 'all-actions/1';
  input.candidateAssessment = process.argv.includes('--candidate-assessment');
  input.ownLocalPlan = process.argv.includes('--own-local-plan');
  if (wizardRunner || releaseCaptureProbe) {
    if (wizardRunner) input.wizardRunner = true;
    input.planClientRoot = here;
    input.planClientSources = planClientSources(releaseCaptureProbe,privateReuseRecoveryProbe);
  }
  if (input.ownLocalPlan) {
    input.planClientRoot = here; input.planClientSources = planClientSources();
    input.planPackages = ['a', 'b'].map(suffix => {
      const payloadPath = `archive/pc/mod/native_agent_plan_${suffix}.archive`;
      const payload = Buffer.from(`OWN SYNTHETIC PLAN PAYLOAD ${suffix}\n`), sentinel = Buffer.from(`ORIGINAL PLAN SENTINEL ${suffix}\n`);
      const archive = zip(payloadPath, payload), archivePath = path.join(path.dirname(input.archive), `native-agent-plan-${suffix}.zip`);
      fs.writeFileSync(archivePath, archive, { flag: 'wx' });
      const target = path.join(input.game, payloadPath); fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, sentinel, { flag: 'wx' });
      return { modId: `native-agent-plan-${suffix}`, archivePath, payloadPath, archiveSize: archive.length,
        archiveSha256: sha(archive), payloadSha256: sha(payload), sentinelSha256: sha(sentinel) };
    });
  }
  must(!input.withExistingMod || input.installRoute === 'mcp-local-archive', 'EXISTING_MOD_REQUIRES_CURATED_ROUTE');
  if (input.withExistingMod) {
    const payloadPath = 'archive/pc/mod/native_agent_existing.archive';
    const bytes = Buffer.from('EXISTING SYNTHETIC MOD MUST REMAIN UNCHANGED\n');
    const archive = zip(payloadPath, bytes), archivePath = path.join(path.dirname(input.archive), 'native-agent-existing.zip');
    fs.writeFileSync(archivePath, archive, { flag: 'wx' });
    input.existingMod = { archivePath, payloadPath, archiveSize: archive.length,
      archiveSha256: sha(archive), payloadSha256: sha(bytes) };
  }
  if (reviewedInputs) {
    Object.assign(input, reviewedInputs);
  } else if (input.installRoute === 'mcp-local-archive') {
    const a = process.argv.indexOf('--source-admission'), h = process.argv.indexOf('--source-admission-sha256');
    must(a > 0 && h > 0, 'PINNED_SOURCE_ADMISSION_REQUIRED');
    const bytes = fs.readFileSync(process.argv[a + 1]);
    must(sha(bytes) === process.argv[h + 1], 'SOURCE_ADMISSION_PIN_MISMATCH');
    const proof = JSON.parse(bytes);
    must(proof.newChangedSourceReviewComplete === true && proof.freshHashAndSourceSetRevalidated === true
      && proof.asarSHA256 === 'ec3a29d58ea65a1ca84e456742c894a19efe96920a6710063d221d451a26d59a', 'SOURCE_ADMISSION_UNREVIEWED');
    input.dynamicSources = proof.allDiskExtensions.map(e => ({ path: e.folder,
      files: e.sources.map(f => ({ path: path.relative(e.folder, f.path).replace(/\\/g, '/'), sha256: f.sha256 })) }));
    input.sourceAdmissionSHA256 = sha(bytes);
  }
  input.archiveSha256 = sha(archive); input.archiveSize = archive.length; input.payloadSha256 = sha(payload); input.sentinelSha256 = sha(sentinel); input.zipCRC32 = crc32(payload).toString(16);
  const target = path.join(input.game, input.payloadPath); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, sentinel, { flag: 'wx' });
  const exe = path.join(input.game, 'bin/x64/Cyberpunk2077.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  if (wizardProbe) {
    // The Cyberpunk support extension reads version resources from this path.
    // Use a Windows DLL for metadata only, with no execution or access to the actual game.
    fs.copyFileSync(wizardVersion.source, exe, fs.constants.COPYFILE_EXCL);
    must(sha(fs.readFileSync(exe)) === wizardVersion.sha256, 'WIZARD_FIXTURE_VERSION_RESOURCE_CHANGED');
    const packages = Array.from({length: memberCount}, (_, index) => {
      const suffix = index + 1, archiveName = 'native-required-' + suffix + '.zip';
      const payloadPath = 'archive/pc/mod/native_required_probe_' + suffix + '.archive';
      const payload = Buffer.from('OWN REQUIRED COLLECTION MEMBER ' + suffix + '\n');
      return { archiveName, payloadPath, payloadSha256: sha(payload),
        archive: zip(payloadPath, payload), tag: 'private-required-wizard-fixture-' + suffix };
    });
    const optionalPath = 'archive/pc/mod/native_optional_probe.archive';
    const optionalPayload = Buffer.from('OWN OPTIONAL COLLECTION MEMBER\n');
    const optional = skipOptional ? {
      archiveName: 'native-optional.zip', payloadPath: optionalPath, payloadSha256: sha(optionalPayload),
      archive: zip(optionalPath, optionalPayload), tag: 'private-optional-wizard-fixture',
    } : null;
    const members = optional ? [...packages, optional] : packages;
    const recipe = Buffer.from(JSON.stringify({
      info: { name: 'Private Required Wizard Fixture', description: 'Private offline test', author: 'Fixture' },
      mods: members.map(({ archiveName, tag }, index) => ({
        name: optional?.tag === tag ? 'Private Optional Member' : 'Private Required Member ' + (index + 1),
        domainName: 'cyberpunk2077', version: '1.0.0', optional: optional?.tag === tag,
        source: { type: 'bundle', fileExpression: archiveName, tag, updatePolicy: 'exact' } })),
      modRules: [],
    }));
    const patched = patchProbe ? makeOwnedBinaryPatchCollection(zipFiles, { crcMismatch }) : null;
    if (patched) {
      // Stock Windows WASI rejects long physical file paths.
      must(patched.binaryPatchFiles.every(file =>
        path.join(input.stage, 'native-required-collection', file.patchPath).length < 240
        && path.join(input.stage, 'native-required-patch', file.relativePath + '.patched').length < 240),
      'WIZARD_BINARY_PROBE_REQUIRES_SHORT_WORKSPACE');
    }
    const collectionArchive = patched?.collection ?? zipFiles([['collection.json', recipe], ...members.map(({ archiveName, archive }) =>
      ['bundled/' + archiveName, archive])]);
    const collectionPath = path.join(path.dirname(input.archive), 'native-required-collection.zip');
    const memberData = ({ archive, ...member }) => member;
    fs.writeFileSync(collectionPath, collectionArchive, { flag: 'wx' });
    const probeData = patched
      ? { binaryPatchOnly: true, collectionName: patched.collectionName, binaryPatchFiles: patched.binaryPatchFiles,
        memberArchiveSha256: patched.memberArchiveSha256, crcMismatch: patched.crcMismatch }
      : { collectionHealthRequired: true, members: packages.map(memberData),
        ...(optional ? { optionalMember: { ...memberData(optional), archiveSha256: sha(optional.archive) } } : {}),
        ...(manualOptional ? { manualOptional: true } : {}) };
    input.wizardProbe = { ...probeData, collectionPath, sha256: sha(collectionArchive), recipeSha256: sha(patched?.recipe ?? recipe),
      ...(releaseStateProbe ? { releaseStateProbe: true } : {}),
      ...(releaseCaptureProbe ? { releaseCaptureProbe: true } : {}),
      versionSource: wizardVersion.source, versionSha256: wizardVersion.sha256 };
    if (releaseCaptureProbe) {
      for (const dir of ['bin/x64/plugins/cyber_engine_tweaks/mods', 'red4ext/plugins'])
        fs.mkdirSync(path.join(input.game, dir), { recursive: true });
      write(path.join(input.game, 'fixture-preferences.json'), {fixturePreference: true});
    }
    if (privateStageProbe) {
      const buildRoot = path.dirname(input.adapterReceipts);
      const inbox = path.join(buildRoot, 'collection-inbox');
      const reviews = path.join(buildRoot, 'collection-review');
      for (const dir of [inbox, reviews]) fs.mkdirSync(dir, {recursive:true});
      const modId = 'native-private-stage';
      const patchFixture = privateStalePatchProbe || privatePatchVariantProbe ? makeOwnedBinaryPatchFixture() : null;
      const stalePatch = patchFixture?.files[0];
      const files = privatePatchVariantProbe ? patchFixture.memberEntries : stalePatch ? [patchFixture.memberEntries[0]] : [];
      const oldFileList = privatePatchVariantProbe ? files.map(([path,bytes]) => ({path,md5:crypto.createHash('md5').update(bytes).digest('hex')})) : [];
      const fileList = oldFileList.slice().reverse();
      const historical = packages[0].archive;
      let original = files.length ? zipFiles(files) : historical;
      let archiveName = packages[0].archiveName, reuse, sameRenderer;
      if (privateReuseProbe) {
        // Same installable payload, observably different archive bytes and native download identity.
        const zipComment = Buffer.from('Independent canonical fixture archive');
        original = Buffer.concat([historical, zipComment]);
        original.writeUInt16LE(zipComment.length, historical.length - 2);
        archiveName = 'canonical-private-member.zip';
        const archivePath = path.join(path.dirname(input.archive), archiveName);
        fs.writeFileSync(archivePath, original, {flag:'wx'});
        reuse = {archivePath, historicalSHA256:sha(historical), recoverAfterRefusal:privateReuseRecoveryProbe};
      }
      if (privateSameRendererProbe) {
        const archivePath = path.join(path.dirname(input.archive),archiveName);
        fs.writeFileSync(archivePath, original, {flag:'wx'});
        sameRenderer = {archivePath};
        if (stalePatch) sameRenderer.stalePatch = stalePatch;
        if (privatePatchVariantProbe) {
          const archivePath = path.join(path.dirname(input.archive),'legacy-patch-sibling.zip');
          const note = Buffer.from('Independent legacy fixture ZIP');
          const legacy = Buffer.concat([original,note]);
          legacy.writeUInt16LE(note.length,original.length-2);
          fs.writeFileSync(archivePath,legacy,{flag:'wx'});
          const cloneRequestId = input.runId+'_variant_clone';
          sameRenderer.patchVariant = {oldFileList,fileList,legacyArchive:archivePath,legacyModId:'legacy-patch-sibling',
            cloneRequestId,cloneName:'Patch variant rollback fixture',
            ...(patchVariantWithoutOldList && {rollbackRootId:'fixture-old-collection',rollbackTag:'fixture-legacy-layout'}),
            profileId:'mcp-'+sha(JSON.stringify(['native-agent-fixture',cloneRequestId])).slice(0,24)};
        }
        if (privateDialogProbe) {
          const previousPath = path.join(path.dirname(input.archive),'native-private-previous.zip');
          const previousPayload = Buffer.from('OWN SYNTHETIC PRIVATE COLLECTION PREVIOUS VERSION\n');
          const previous = zip(packages[0].payloadPath,previousPayload);
          fs.writeFileSync(previousPath,previous,{flag:'wx'});
          sameRenderer.previous = {archivePath:previousPath,archiveSHA256:sha(previous),archiveBytes:previous.length,
            payloadSHA256:sha(previousPayload),profileId:'private-dialog-fixture-inactive',
            ...(privateCancelProbe && {cancelProbe:true}),
            ...(privateCancelPauseProbe && {cancelPauseProbe:true}),
            ...(typedEarlyPauseProbe && {typedEarlyPauseProbe:true})};
        }
      }
      const source = { type:'nexus', modId:1000000011, fileId:1000000012, fileSize:original.length,
        md5:crypto.createHash('md5').update(original).digest('hex'), tag:'native-private-stage-member', updatePolicy:'exact' };
      const recipe = Buffer.from(JSON.stringify({info:{name:'Private Stage Fixture', description:'Offline fixture', author:'Fixture'},
        mods:[{name:patchFixture?.memberName ?? 'Private Stage Member',domainName:'cyberpunk2077',version:'1.0.0',optional:false,source,
          ...(stalePatch ? {patches:{[stalePatch.relativePath]:stalePatch.sourceCrc32}} : {}),
          ...(privatePatchVariantProbe ? {hashes:fileList} : {})}], modRules:[]}));
      const archive = zipFiles([['collection.json',recipe],...(stalePatch ? [patchFixture.patchEntries[0]] : [])]);
      const candidate = {path:path.join(inbox, modId + '.zip'), sha256:sha(archive)};
      fs.writeFileSync(candidate.path, archive, {flag:'wx'});
      const review = {schema:'required-nexus-collection-review/1',candidateArchiveSHA256:candidate.sha256,
        candidateArchiveBytes:archive.length, recipeSHA256:sha(recipe), stagedRootFiles:{'collection.json':sha(recipe),
          ...(stalePatch ? {[stalePatch.patchPath]:stalePatch.patchSha256} : {})},
        required:[{index:0,tag:source.tag,modId:source.modId,fileId:source.fileId,archiveBytes:source.fileSize,
          originalMD5:source.md5,originalSHA256:sha(original),fileList}],patches:stalePatch ? [{
          tag:source.tag,modId:source.modId,fileId:source.fileId,destination:stalePatch.relativePath,
          originalCRC32:stalePatch.sourceCrc32,assetPath:stalePatch.patchPath,assetSHA256:stalePatch.patchSha256,
          targetSHA256:stalePatch.expectedSha256,
        }] : [],...(privatePatchVariantProbe && {variantMigration:[{tag:source.tag,modId:path.basename(archiveName,'.zip'),
          rollbackProfileId:sameRenderer.patchVariant.profileId,files:Object.fromEntries(files.map(([name,bytes])=>[name,sha(bytes)])),
          legacyOwners:[{modId:sameRenderer.patchVariant.legacyModId,files:Object.fromEntries(files.map(([name,bytes])=>[name,sha(bytes)]))}],
          ...(patchVariantWithoutOldList && {rollbackRootId:sameRenderer.patchVariant.rollbackRootId,
            rollbackTag:sameRenderer.patchVariant.rollbackTag})}]})};
      const reviewBytes = Buffer.from(JSON.stringify(review));
      const trackedReviewSHA256 = sha(reviewBytes);
      fs.writeFileSync(path.join(reviews, trackedReviewSHA256 + '.json'), reviewBytes, {flag:'wx'});
      input.wizardProbe.privateStage = {modId,candidate,trackedReviewSHA256,recipeSHA256:review.recipeSHA256,
        releaseStatusRequired:true, ...(privateRestartProbe ? {restart:true,restartLaunchRequired:true} : {}), ...(privatePauseProbe ? {pause:true} : {}),
        ...(reuse ? {reuse} : {}),
        ...(sameRenderer ? {sameRenderer} : {}),
        ...(privateRetirementProbe || privateLifecycleProbe ? {[privateRetirementProbe ? 'retirement' : 'lifecycle']:
          {modId:source.modId,fileId:source.fileId,archiveName,tag:source.tag,
            archiveBytes:original.length,archiveSHA256:sha(original),md5:source.md5}} : {})};
    }
  } else fs.writeFileSync(exe, 'Synthetic non-executable placeholder. Never launch.\n', { flag: 'wx' });
  const plugins = path.join(input.userData, 'plugins'), driver = path.join(plugins, 'native-agent-fixture'); fs.mkdirSync(driver, { recursive: true });
  const runtimePath = path.join(paths.build, 'plugin/vortex-agent/index.js');
  const original = fs.readFileSync(runtimePath, 'utf8');
  const provenance = JSON.parse(fs.readFileSync(path.join(path.dirname(runtimePath), 'provenance.json'), 'utf8'));
  must(provenance.version === '1.1.0' && provenance.pluginSha256 === sha(Buffer.from(original)), 'FIXTURE_SOURCE_PROVENANCE_MISMATCH');
  input.runtimeVersion = provenance.version; input.runtimeSourceSha256 = provenance.pluginSha256;
  must(provenance.sources?.['paths.cjs'] && original.includes('module.exports.start = start;'), 'UNEXPECTED_RUNTIME_BUNDLE');
  let runtime = original;
  // The switch uses the same pinned host and helper census as ordinary
  // profile operations. Its source verifier needs the installed provenance.
  const switchProbe = input.ownerSwitchProbe || input.trackedSwitchProbe;
  const residentAdapter = wizardProbe || downloadRetirementProbe || switchProbe;
  if (residentAdapter) {
    // Load the candidate in the stock extension layout. The paired worker owns
    // its loopback listener and token so the ordinary port is never contested.
    runtime = residentFixtureSource(original,privateLifecycleProbe);
    const adapter = path.join(plugins, 'vortex-agent');
    fs.mkdirSync(adapter);
    fs.writeFileSync(path.join(adapter, 'index.js'), runtime, { flag: 'wx' });
    fs.copyFileSync(path.join(path.dirname(runtimePath), 'info.json'), path.join(adapter, 'info.json'), fs.constants.COPYFILE_EXCL);
    write(path.join(adapter, 'provenance.json'), { ...provenance, pluginSha256: sha(Buffer.from(runtime)) });
  } else fs.writeFileSync(path.join(driver, 'runtime.cjs'), runtime, { flag: 'wx' });
  const fixtureWorker = fs.readFileSync(path.join(here, 'native-fixture-worker.cjs'));
  input.fixtureWorkerSha256 = sha(fixtureWorker);
  input.installedReadbackRequired = input.installRoute === 'mcp-local-archive';
  fs.writeFileSync(path.join(driver, 'index.js'), fixtureWorker, { flag: 'wx' });
  must(sha(fs.readFileSync(path.join(driver, 'index.js'))) === input.fixtureWorkerSha256, 'FIXTURE_WORKER_COPY_CHANGED');
  const helperFiles = ['index.js', 'input.json'];
  if (patchProbe || manualOptional || privateLifecycleProbe) {
    const probeSources = patchProbe ? ['native-collection-patch-probe.cjs', 'collection-wizard-dom.cjs']
      : manualOptional ? ['native-collection-optional-probe.cjs'] : ['collection-wizard-dom.cjs'];
    for (const name of probeSources) {
      const source = path.join(here, name), target = path.join(driver, name);
      const pin = pinOrdinaryFile(source, 256 * 1024);
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      must(sha(fs.readFileSync(target)) === pin.sha256, 'FIXTURE_PATCH_PROBE_COPY_CHANGED');
      helperFiles.push(name);
    }
  }
  if (input.ownLocalPlan || input.wizardRunner || releaseCaptureProbe || input.trackedBatchProbe
      || input.trackedRemainderProbe || switchProbe)
    must(JSON.stringify(planClientSources(releaseCaptureProbe,privateReuseRecoveryProbe,input.planClientRoot)) === JSON.stringify(input.planClientSources),
      'FIXTURE_CLIENT_SOURCE_CHANGED');
  if (input.candidateAssessment) {
    input.candidateAssessmentSourceSha256 = provenance.sources['installed-candidate-assessment.cjs'];
    must(/^[a-f0-9]{64}$/.test(input.candidateAssessmentSourceSha256 || '')
      && input.candidateAssessmentSourceSha256 === sha(fs.readFileSync(path.join(here, 'installed-candidate-assessment.cjs'))),
    'ASSESSMENT_SOURCE_PROVENANCE_MISMATCH');
  }
  if (!residentAdapter) write(path.join(driver, 'input.json'), input);
  write(path.join(driver, 'info.json'), { name: 'Private Native Agent Fixture', author: 'Local fixture', version: '1.0.0', description: 'Synthetic native lifecycle; never load in ordinary Vortex.' });
  const supportDest = path.join(plugins, residentAdapter ? path.basename(support) : 'fixture-cyberpunk-support');
  if (wizardProbe) input.wizardProbe.supportFolder = supportDest;
  if (downloadRetirementProbe) input.downloadRetirementSupportFolder = supportDest;
  if (switchProbe) input.ownerSwitchSupportFolder = supportDest;
  fs.mkdirSync(supportDest);
  const supportHashes = {};
  for (const name of ['index.js', 'info.json', 'LICENSE', 'gameart.png', 'gameicon.jpg', 'REDdeploy.png', 'REDLauncher.png', 'SaveEditor.jpg']) { const src = path.join(support, name); must(!fs.lstatSync(src).isSymbolicLink(), 'SUPPORT_REPARSE_POINT'); fs.copyFileSync(src, path.join(supportDest, name), fs.constants.COPYFILE_EXCL); supportHashes[name] = sha(fs.readFileSync(src)); must(sha(fs.readFileSync(path.join(supportDest, name))) === supportHashes[name], 'SUPPORT_COPY_CHANGED'); }
  must(supportHashes['index.js'] === process.argv[hashIndex + 1], 'SUPPORT_SOURCE_CHANGED_DURING_COPY');
  for (const file of input.supportSources ?? [])
    must(Object.hasOwn(supportHashes, file.path) && supportHashes[file.path] === file.sha256, 'SUPPORT_SOURCE_CHANGED_DURING_COPY');
  const sourcePin = stockReview?.admission.provenance?.vortexSourceCommit
    || '41be6d4556568a605d6131b8c5ca90ff26dec6ac';
  must(/^[a-f0-9]{40}$/.test(sourcePin), 'FIXTURE_SOURCE_COMMIT_INVALID');
  if (residentAdapter) {
    const buildRoot = path.dirname(input.adapterReceipts);
    fs.mkdirSync(buildRoot, { recursive: true });
    // input.json is itself in the reviewed executable closure.
    write(path.join(driver, 'input.json'), input);
    write(path.join(buildRoot, 'collection-wizard-reviewed-helpers-' + input.hostVersion + '.json'), {
      schema: 'collection-wizard-reviewed-helpers/1', reviewed: true, appAsarSha256: input.appAsarSha256,
      helpers: [{ folder: path.basename(driver), files: helperFiles.map(file =>
        ({ path: file, sha256: sha(fs.readFileSync(path.join(driver, file))) })) }],
    });
  }
  write(path.join(root, 'prepared.json'), { ...input, runtimeSourceSha256: sha(Buffer.from(original)), fixtureRuntimeSha256: sha(Buffer.from(runtime)),
    runtimeModification: residentAdapter ? 'Stock loaded index.js with automatic listener disabled; worker calls the same exported start on 3702.'
      : 'None; fixture-only NEXUS_WORKSPACE isolates receipts; public start(api,3702).', supportHashes, sourcePin });
  const env = isolatedEnvironment(root, process.env);
  const args = ['--user-data', input.userData, '--start-minimized'];
  const mains = before.processes.filter(p => !p.type);
  if (stockReview) {
    must(JSON.stringify(await readOrdinary()) === JSON.stringify(before), 'ORDINARY_VORTEX_BASELINE_CHANGED');
  }
  if (!stopped && !isolated) must(mains.length === 1 && mains[0].exe && path.isAbsolute(mains[0].exe), 'ORDINARY_VORTEX_EXECUTABLE_UNVERIFIABLE');
  const vortexExe = stopped || isolated ? before.executable.file : mains[0].exe;
  const launchFixture = planSHA256 => {
    const restart = planSHA256 !== undefined;
    const log = fs.openSync(path.join(root, restart ? 'restart-process-output.log' : 'process-output.log'), 'wx');
    let child, readTerminal, logError;
    try {
      child = spawn(vortexExe, args, {
        env: restart ? {...env, VORTEX_AGENT_FIXTURE_RESTART_PLAN_SHA256:planSHA256} : env,
        windowsHide:true, stdio:['ignore',log,log],
      });
      // Observe the child before touching the parent log or writing a record.
      readTerminal = observeFixtureTerminal(child);
    } finally {
      try { fs.closeSync(log); }
      catch { logError = 'FIXTURE_LOG_CLOSE_FAILED'; }
    }
    console.log(JSON.stringify(restart ? {root,restartFixturePid:child.pid}
      : {root,fixturePid:child.pid,ordinaryMainPids:mains.map(p=>p.pid)}));
    let recordError, launchSHA256;
    try {
      const file = path.join(root, restart ? 'restart-process.json' : 'process.json');
      write(file, {pid:child.pid, executable:vortexExe, args, ordinaryPids:before.processes.map(p=>p.pid),
        started:new Date().toISOString(), ...(restart ? {planSHA256} : {})});
      if (restart) launchSHA256 = pinOrdinaryFile(file, 64 * 1024).sha256;
    } catch { recordError = 'FIXTURE_PROCESS_RECORD_UNAVAILABLE'; }
    return {child,readTerminal,logError,recordError,launchSHA256};
  };
  const distinctPid = pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff
    && !before.processes.some(row => row.pid === pid);
  const {child,readTerminal,logError,recordError} = launchFixture();
  const fixtureProcessRecordError = logError ?? (distinctPid(child.pid) ? recordError : 'FIXTURE_PID_INVALID');
  const deadline = Date.now() + 240000;
  let stoppedObservationFailure, fixtureObserved = false, fixtureGeneration;
  while (readTerminal() === null && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, stopped ? 1500 : 500));
    if (stopped && !stoppedObservationFailure && readTerminal() === null) {
      try {
        const cohort = await observeFixtureCohort(child.pid);
        if (cohort.length) {
          must(stoppedOrdinaryCohort(cohort, child.pid), 'UNEXPECTED_VORTEX_PROCESS_DURING_FIXTURE');
          const generation = cohort.find(row => row.pid === child.pid).generation;
          must(fixtureGeneration === undefined || fixtureGeneration === generation, 'FIXTURE_PROCESS_GENERATION_CHANGED');
          fixtureGeneration = generation;
          fixtureObserved = true;
        }
        await absentOrdinaryListener();
      } catch (error) { stoppedObservationFailure = error.message; }
    }
  }
  const fixtureTerminal = readTerminal();
  if (fixtureTerminal === null) child.unref();
  const cleanExit = fixtureTerminal?.event === 'exit' && fixtureTerminal.code === 0 && fixtureTerminal.signal === null;
  const receiptPath = path.join(root, 'native-receipt.json');
  let receipt, nativeReceiptError;
  try {
    receipt = JSON.parse(fs.readFileSync(receiptPath));
    if (!['running', 'failed', 'passed'].includes(receipt?.status)) throw Error('NATIVE_FIXTURE_WORKER_RECEIPT_INVALID');
  } catch (error) {
    const missing = error?.code === 'ENOENT';
    receipt = { status: missing ? 'missing' : 'invalid' };
    if (!missing) nativeReceiptError = 'NATIVE_FIXTURE_WORKER_RECEIPT_UNREADABLE';
  }
  let restartResult;
  const cleanShutdown = !fixtureProcessRecordError && cleanExit && receipt.status === 'passed'
    && hasGracefulFixtureClose(receipt);
  if (privateRestartProbe && cleanShutdown) {
    restartResult = {status:'failed'};
    try {
      must(JSON.stringify(await readOrdinary(true)) === JSON.stringify(before), 'PRIVATE_RESTART_HOST_DRIFT');
      const {planSHA256} = receipt.events.find(row => row.phase === 'required-wizard-private-release-status') ?? {};
      const planFile = path.join(root, 'release-chain-plan.json');
      must(planSHA256 && pinOrdinaryFile(planFile, 1024 * 1024).sha256 === planSHA256, 'PRIVATE_RESTART_PLAN_CHANGED');
      const {child:next,readTerminal:terminal,logError:restartLogError,
        recordError:restartRecordError,launchSHA256} = launchFixture(planSHA256);
      restartResult.pid = next.pid;
      if (launchSHA256) restartResult.launchSHA256 = launchSHA256;
      if (restartLogError) restartResult.logError = restartLogError;
      const deadline = Date.now() + 120000;
      while (terminal() === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 500));
      restartResult.terminal = terminal();
      if (restartResult.terminal === null) next.unref();
      must(restartResult.terminal?.event === 'exit' && restartResult.terminal.code === 0
        && restartResult.terminal.signal === null, 'PRIVATE_RESTART_DID_NOT_EXIT');
      must(!restartLogError, 'PRIVATE_RESTART_LOG_CLOSE_FAILED');
      must(distinctPid(next.pid) && next.pid !== child.pid, 'PRIVATE_RESTART_PID_INVALID');
      must(!restartRecordError && launchSHA256, 'PRIVATE_RESTART_PROCESS_RECORD_UNAVAILABLE');
      const restartFile = path.join(root, 'restart-native-receipt.json');
      const restarted = JSON.parse(fs.readFileSync(restartFile));
      must(restarted.status === 'passed' && hasGracefulFixtureClose(restarted), 'PRIVATE_RESTART_NATIVE_UNVERIFIED');
      restartResult = {...restartResult,status:'passed',receiptSHA256:pinOrdinaryFile(restartFile, 1024 * 1024).sha256};
    } catch (error) {
      restartResult.error = /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '') ? error.message : 'PRIVATE_RESTART_UNVERIFIED';
      Object.assign(restartResult, inventoryDiagnostic(error));
    }
  }
  let after, ordinaryAfterSnapshotError, diagnostic;
  try {
    after = await readOrdinary(cleanShutdown && (!privateRestartProbe || restartResult?.status === 'passed'));
    write(path.join(root, 'ordinary-after.json'), after);
  } catch (error) {
    ordinaryAfterSnapshotError = /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.message ?? '')
      ? error.message : 'ORDINARY_AFTER_SNAPSHOT_UNAVAILABLE';
    diagnostic = inventoryDiagnostic(error);
    if (stopped) stoppedObservationFailure ||= ordinaryAfterSnapshotError;
    after = null;
  }
  const same = (key) => JSON.stringify(before[key]) === JSON.stringify(after[key]);
  const baselineMatched = after !== null && (before.mode === 'isolated-only' ? JSON.stringify(before) === JSON.stringify(after)
    : stopped ? fixtureObserved && !stoppedObservationFailure
    && JSON.stringify(before) === JSON.stringify(after)
    : ['health', 'profiles', 'mods', 'modGeneration', 'manifestSha256', 'executable', 'appAsar', 'manifest', 'hold'].every(same)
      && ordinaryProcessesPreserved(before.processes, after.processes)
      && (!stockReview || before.processes.length === after.processes.length));
  const result = { root, fixturePid: child.pid, nativeStatus: receipt.status, fixtureExited: fixtureTerminal?.event === 'exit', fixtureTerminal,
    ...(before.mode === 'isolated-only' ? { ordinaryMode: 'isolated-only', processInventoryPreserved: baselineMatched }
      : { ordinaryUnchanged: baselineMatched, ordinaryManifestSha256: after?.manifestSha256 }), error: receipt.error,
    ...(fixtureProcessRecordError ? { fixtureProcessRecordError } : {}),
    ...(nativeReceiptError ? { nativeReceiptError } : {}),
    ...(ordinaryAfterSnapshotError ? { ordinaryAfterSnapshotError, ...diagnostic } : {}),
    ...(restartResult ? {restartResult} : {}),
    ...(stopped ? { ordinaryMode: 'stopped', fixtureObserved, stoppedObservationFailure } : {}),
    remainingFixturePids: remainingFixturePids(before.processes, after?.processes, child.pid, restartResult?.pid) };
  write(path.join(root, 'runner-result.json'), result); console.log(JSON.stringify(result));
  // No forced termination: preserve failed evidence and identify the exact fixture PID.
  must(cleanShutdown && baselineMatched
    && (!privateRestartProbe || restartResult?.status === 'passed')
    && result.remainingFixturePids?.length === 0, 'NATIVE_FIXTURE_INCOMPLETE_INSPECT_RECEIPTS');
}
main().catch(err => {
  const {processInventoryStage} = inventoryDiagnostic(err);
  console.error(err.message, ...(processInventoryStage ? [processInventoryStage] : []));
  process.exitCode = 1;
});
