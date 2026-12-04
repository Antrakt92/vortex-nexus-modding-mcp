import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createRequire, isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { scopeFromHeld, prepareTracked, verifyTracked, prepareTrackedCapture, verifyTrackedCapture,
  adaptTrackedCapture, main as preparationCLI } from './prepare-tracked-nexus.mjs';
const require = createRequire(import.meta.url);
const { createScopePolicy } = require('./tracked-nexus-policy.cjs');
const { wait, flagsReady } = require('./tracked-nexus-settlement.cjs');
const { verify: preferences } = require('./tracked-preferences.cjs');
const sha = raw => crypto.createHash('sha256').update(raw).digest('hex');
const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = path.resolve(here, '../../../local-state');
function held() {
  return { activationApproved: false, activationHold: true, allActivationHold: true,
    freshActualBaselineBound: false, noEffects: true, materializationPermitted: false,
    ownStableCPIncluded: false, health: null, pluginPath: null, baselineFile: null,
    baselineSHA256: null, rootApproval: null, reviewedPackages: [1, 2, 3, 4].map(n => ({
      nexusModId: n, nexusFileId: 100 + n, sourceVersion: '1.0', officialBytes: 90 + n,
      officialSHA256: String(n).repeat(64), requiredDownloadId: null, nativeTargetId: null,
      nativePreviousId: null, expectedEnabled: null, payloadProjection: null })) };
}
function bound() {
  const plan = held(), pins = scopeFromHeld(plan);
  const rows = plan.reviewedPackages.map((p, n) => ({ key: `${p.nexusModId}-${p.nexusFileId}`,
    nexusModId: p.nexusModId, nexusFileId: p.nexusFileId, bytes: p.officialBytes,
    sha256: p.officialSHA256, version: p.sourceVersion, acceptedVersions: [p.sourceVersion],
    requiredDownloadId: `download_${n}`, expectedModId: `Native ${n} (1.0)`, expectedType: '',
    md5: 'a'.repeat(32), payload: { [`r6/file${n}.reds`]: 'b'.repeat(64) }, crcVerified: true,
    expectedPreviousCaptured: true, expectedPreviousModId: `Previous ${n}`,
    expectedEnabled: true, oldEnabledModIds: [`Previous ${n}`], nativeSelectorInputs: {},
    expectedNativeRulesDigest: 'c'.repeat(64), expectedNativeOverridesDigest: 'd'.repeat(64),
    sameIdCollisionChecked: true, expectedTargetAbsent: true, previousStagePreservationReviewed: true,
    activePatchedOwnerProtectionReviewed: true, nativeSelectionEvidenceSHA256: 'e'.repeat(64),
    actualInstallationProjectionSHA256: 'f'.repeat(64) }));
  return { pins, rows, policy: createScopePolicy(pins) };
}
test('four exact originals are admitted only with explicit native transfer and payload pins', () => {
  const f = bound(); assert.equal(f.policy.completeScope(f.rows), true);
  f.pins[1].sha256 = '0'.repeat(64); // The caller cannot retarget the policy.
  assert.equal(f.policy.completeScope(f.rows), true);
});
test('missing, extra, duplicate and changed scope/version/download/target plans fail', () => {
  const f = bound();
  for (const rows of [f.rows.slice(1), [...f.rows, f.rows[0]], [f.rows[0], f.rows[0], ...f.rows.slice(2)]])
    assert.throws(() => f.policy.completeScope(rows));
  for (const [key, value] of Object.entries({ nexusFileId: 999, bytes: 1, sha256: '0'.repeat(64), version: '2.0', key: '../escape' })) {
    const rows = structuredClone(f.rows); rows[0][key] = value;
    assert.throws(() => f.policy.completeScope(rows), /EXACT_TRACKED_NEXUS_SCOPE/);
  }
  for (const key of ['requiredDownloadId', 'expectedModId']) {
    const rows = structuredClone(f.rows); rows[1][key] = rows[0][key];
    assert.throws(() => f.policy.completeScope(rows), /DUPLICATE_TRACKED_NEXUS/);
  }
});
test('replacement gaps, unsafe payloads and unreviewed flag transfers fail before effects', () => {
  const f = bound();
  for (const patch of [{ expectedTargetAbsent: false }, { expectedPreviousCaptured: false },
    { expectedType: null }, { oldEnabledModIds: [] }, { oldEnabledModIds: ['someone else'] },
    { payload: { '../escape': 'a'.repeat(64) } }, { payload: {} }, { requiredDownloadId: null }]) {
    const rows = structuredClone(f.rows); Object.assign(rows[0], patch);
    assert.throws(() => f.policy.completeScope(rows));
  }
  const rows = structuredClone(f.rows);
  rows[1].expectedPreviousModId = rows[0].expectedModId;
  rows[1].oldEnabledModIds = [rows[0].expectedModId];
  assert.throws(() => f.policy.completeScope(rows), /BATCH_TRANSFER_TARGET_COLLISION/);
});
test('held plan cannot carry stale live bindings or approve effects', () => {
  for (const patch of [{ activationApproved: true }, { health: {} }, { freshActualBaselineBound: true },
    { ownStableCPIncluded: true }, { materializationPermitted: true }])
    assert.throws(() => scopeFromHeld({ ...held(), ...patch }));
  const plan = held(); plan.reviewedPackages[0].requiredDownloadId = 'old';
  assert.throws(() => scopeFromHeld(plan));
});
test('published own original is a separate one-item Nexus batch with own-source evidence', () => {
  const plan = held(); plan.reviewedPackages = [plan.reviewedPackages[0]];
  plan.reviewedPackages[0].nexusModId = 35196;
  assert.throws(() => scopeFromHeld(plan), /SEPARATE_PUBLISHED_OWN_BATCH/);
  Object.assign(plan, { ownStableCPIncluded: true, ownSourceCommit: 'a'.repeat(40), ownSourceProofSHA256: 'b'.repeat(64) });
  assert.equal(Object.keys(scopeFromHeld(plan)).length, 1);
  plan.reviewedPackages.push(held().reviewedPackages[1]);
  assert.throws(() => scopeFromHeld(plan), /SEPARATE_PUBLISHED_OWN_BATCH/);
});
test('per-item settlement preserves four exact native identities and rechecks transferred flags', async () => {
  const { rows } = bound(); let completed = 0;
  for (const pkg of rows) {
    let at = 0;
    const opts = { pkg, expectedSize: pkg.bytes, expectedDownloadId: pkg.requiredDownloadId,
      expectedType: '', guard: () => {}, record: () => {}, now: () => at,
      sleep: async ms => { at += ms; }, read: () => ({ record: { id: pkg.expectedModId,
        installationPath: pkg.expectedModId, archiveId: pkg.requiredDownloadId,
        type: '', state: 'installed', attributes: { modSize: pkg.bytes, churn: at } },
        flags: { [pkg.expectedModId]: { enabled: true }, [pkg.expectedPreviousModId]: { enabled: false } } }) };
    const result = await wait(opts); assert.equal(result.ready, true); completed++;
    opts.expectedDownloadId = 'wrong';
    await assert.rejects(wait(opts), { code: 'INSTALL_SETTLEMENT_IDENTITY_CHANGED' });
  }
  assert.equal(completed, 4);
  const pkg = rows[0]; assert.equal(flagsReady({ [pkg.expectedModId]: { enabled: true },
    [pkg.expectedPreviousModId]: { enabled: false } }, pkg), true);
  assert.equal(flagsReady({ [pkg.expectedModId]: { enabled: true } }, pkg), false);
});
test('fresh preferences are preserved without forcing historical two/two values', () => {
  const expected = { section: 'Movement', AirDashCount: '3', AirJumpCount: '1' };
  const input = '[Movement]\nAirDashCount=3\nAirJumpCount=1\n';
  assert.deepEqual(preferences(input, expected), { ...expected, changed: false });
  assert.throws(() => preferences(input.replace('Count=3', 'Count=2'), expected), /VALUES_CHANGED/);
  assert.throws(() => preferences(input + 'AirDashCount=3\n', expected), /DUPLICATE/);
  assert.throws(() => preferences(input, { section: 'Movement' }), /VALUES_REQUIRED/);
});

function inert(dir) {
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'reviewed.prepared.json')));
  const modules = new Map(); let touched = 0;
  const denied = new Proxy({}, { get() { touched++; throw Error('HELD_EFFECT_ACCESS'); } });
  const deniedFS = new Proxy({}, { get() { return () => { touched++; throw Error('HELD_FS_CALL'); }; } });
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const mod = { exports: {} }; modules.set(file, mod);
    const loader = id => {
      if (['original-fs', 'fs', 'node:fs'].includes(id)) return deniedFS;
      if (id === '@nexusmods/vortex-api') return { actions: {}, selectors: {}, util: {} };
      if (id === './reviewed.json') return config;
      if (id.startsWith('./')) {
        const target = path.join(path.dirname(file), id);
        return id.endsWith('.json') ? JSON.parse(fs.readFileSync(target)) : load(target);
      }
      assert(isBuiltin(id)); return require(id);
    };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: loader, module: mod, exports: mod.exports,
      __dirname: path.dirname(file), __filename: file, structuredClone, Map, Set, process: denied,
      setTimeout() { throw Error('HELD_TIMER_ACCESS'); } }, { timeout: 1000 });
    return mod.exports;
  }
  assert.equal(load(path.join(dir, 'index.prepared.js'))(denied), true);
  assert.equal(touched, 0);
}

test('real pinned multi-template prepares inertly with all policy data and exact mapping gates',
  { skip: !process.env.VORTEX_TRACKED_REFERENCE }, async t => {
    const root = fs.mkdtempSync(path.join(scratch, 'tracked-kit-test-'));
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'tracked-plan-'));
    t.after(() => { assert(root.startsWith(scratch + path.sep)); fs.rmSync(root, { recursive: true }); fs.rmSync(external, { recursive: true }); });
    const planFile = path.join(external, 'plan.json'), bytes = Buffer.from(JSON.stringify(held())); fs.writeFileSync(planFile, bytes);
    const args = { reference: process.env.VORTEX_TRACKED_REFERENCE, planFile, planSha256: sha(bytes), output: path.join(root, 'held') };
    assert.equal(prepareTracked(args).status, 'plan'); assert(!fs.existsSync(args.output));
    assert.equal(prepareTracked({ ...args, apply: true }).packages, 4);
    const checked = verifyTracked(args.output); assert.equal(checked.runtime, 20); assert(checked.missingBindings.length > 0);
    assert(!fs.existsSync(path.join(args.output, 'deferred-policy.cjs')));
    inert(args.output);
    const largeConfigFile = path.join(args.output, 'reviewed.prepared.json');
    const largeConfig = JSON.parse(fs.readFileSync(largeConfigFile));
    largeConfig.expectedProtectedStageFiles = Array.from({ length: 3600 }, (_, n) => ({
      path: `Provider ${n}/r6/${'x'.repeat(220)}.reds`, sha256: 'a'.repeat(64) }));
    const largeBytes = Buffer.from(JSON.stringify(largeConfig));
    assert(largeBytes.length > 1024 * 1024);
    fs.writeFileSync(largeConfigFile, largeBytes);
    assert.equal(verifyTracked(args.output).status, checked.status);
    fs.appendFileSync(largeConfigFile, ' '.repeat(8 * 1024 * 1024 - largeBytes.length));
    assert.doesNotThrow(() => verifyTracked(args.output));
    fs.appendFileSync(largeConfigFile, ' ');
    assert.throws(() => verifyTracked(args.output), /ORDINARY_BOUNDED_KIT_INPUT_REQUIRED/);
    fs.writeFileSync(largeConfigFile, largeBytes);
    const entryFile = path.join(args.output, 'index.prepared.js'), entryBytes = fs.readFileSync(entryFile);
    fs.writeFileSync(entryFile, Buffer.alloc(1024 * 1024 + 1, ' '));
    assert.throws(() => verifyTracked(args.output), /ORDINARY_BOUNDED_KIT_INPUT_REQUIRED/);
    fs.writeFileSync(entryFile, entryBytes);
    assert.throws(() => prepareTracked({ ...args, apply: true }), /TRACKED_OUTPUT_EXISTS/);
    assert.throws(() => prepareTracked({ ...args, output: path.join(root, 'bad-plan'), planSha256: '0'.repeat(64), apply: true }), /PLAN_PIN_MISMATCH/);
    assert.throws(() => prepareTracked({ ...args, output: path.resolve('C:/Task/Vortex/plugins/inactive') }), /ACTIVE_TRACKED_KIT_PATH_REFUSED/);
    if (process.env.VORTEX_TRACKED_CAPTURE_REFERENCE) {
      const output = path.join(root, 'capture');
      const captureArgs = { reference: process.env.VORTEX_TRACKED_CAPTURE_REFERENCE, installKit: args.output, output };
      assert.equal(prepareTrackedCapture(captureArgs).status, 'plan'); assert(!fs.existsSync(output));
      prepareTrackedCapture({ ...captureArgs, apply: true });
      const captureChecked = verifyTrackedCapture(output); assert.equal(captureChecked.packages, 4);
      assert(captureChecked.missingBindings.length > 0); inert(output);
      const captureConfigFile = path.join(output, 'reviewed.prepared.json');
      const captureConfig = JSON.parse(fs.readFileSync(captureConfigFile));
      captureConfig.expectedProtectedStageFiles = largeConfig.expectedProtectedStageFiles;
      const captureBytes = Buffer.from(JSON.stringify(captureConfig));
      assert(captureBytes.length > 1024 * 1024);
      fs.writeFileSync(captureConfigFile, captureBytes);
      assert.doesNotThrow(() => verifyTrackedCapture(output));
      fs.appendFileSync(captureConfigFile, ' '.repeat(8 * 1024 * 1024 - captureBytes.length));
      assert.doesNotThrow(() => verifyTrackedCapture(output));
      fs.appendFileSync(captureConfigFile, ' ');
      assert.throws(() => verifyTrackedCapture(output), /ORDINARY_BOUNDED_KIT_INPUT_REQUIRED/);
      fs.writeFileSync(captureConfigFile, captureBytes);
      assert.throws(() => verifyTrackedCapture(output, { materialization: true }));
      const code = fs.readFileSync(path.join(output, 'capture.cjs'), 'utf8');
      assert(!code.includes('D:/Modding/Nexus')); // Startup timestamp policy is local and source-pinned.
      const captureContract = JSON.parse(fs.readFileSync(path.join(output, 'TRACKED-CAPTURE-KIT.json')));
      for (const name of ['index.prepared.js', ...captureContract.runtime.filter(n => n.endsWith('.cjs'))]) {
        const body = fs.readFileSync(path.join(output, name), 'utf8');
        for (const match of body.matchAll(/require\(['"](\.\/[^'"]+)['"]\)/g))
          assert(match[1] === './reviewed.json' || captureContract.runtime.includes(match[1].slice(2)), `${name}: ${match[1]}`);
      }
    }
    const kit = JSON.parse(fs.readFileSync(path.join(args.output, 'TRACKED-NEXUS-KIT.json')));
    const simulate = require(path.join(args.output, 'simulate-all.cjs')).simulateAll;
    const rows = bound().rows, observed = [];
    const aggregate = await simulate({ packages: rows, guard: async () => {},
      observe: async p => { observed.push(p.key); return { payload: p.payload }; }, record: () => {} });
    assert.equal(aggregate.allObserved, true); assert.deepEqual(aggregate.mappingDifferences, []); assert.equal(observed.length, 4);
    observed.length = 0;
    await assert.rejects(simulate({ packages: rows, guard: async () => {}, observe: async p => {
      observed.push(p.key); if (observed.length === 3) throw Error('LATER_OBSERVATION_FAILED'); return { payload: p.payload };
    }, record: () => {} }), /LATER_OBSERVATION_FAILED/);
    assert.equal(observed.length, 3);
    const badAggregate = await simulate({ packages: rows, guard: async () => {},
      observe: async () => ({ payload: { unexpected: 'a'.repeat(64) } }), record: () => {} });
    assert.equal(badAggregate.mappingDifferences.length, 4);
    for (const name of ['index.prepared.js', ...kit.runtime.filter(n => n.endsWith('.cjs'))]) {
      const text = fs.readFileSync(path.join(args.output, name), 'utf8');
      for (const match of text.matchAll(/require\(['"](\.\/[^'"]+)['"]\)/g))
        assert(match[1] === './reviewed.json' || kit.runtime.includes(match[1].slice(2)), `${name}: ${match[1]}`);
    }
    assert.throws(() => verifyTracked(args.output, { materialization: true }));
    const cfgFile = path.join(args.output, 'reviewed.prepared.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile)); cfg.reviewedPackages = bound().rows;
    for (const key of checked.missingBindings) cfg[key] = {};
    const baseline = path.join(root, 'baseline.json'); fs.writeFileSync(baseline, '{}');
    Object.assign(cfg, { pluginPath: path.join(root, 'inactive-plugin'), baselineFile: baseline, baselineSHA256: sha('{}'),
      processGuard: path.join(here, 'guard.cjs'), processGuardSHA256: sha(fs.readFileSync(path.join(here, 'guard.cjs'))),
      freshActualBaselineBound: true, freshRootDiskBaselineFinalized: true, health: { gameId: 'cyberpunk2077', profileId: 'model',
        gamePath: root, stagingPath: root, downloadPath: root, filesystemIds: { gamePath: '1:2', stagingPath: '1:3', downloadPath: '1:4' } } });
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    const info = path.join(args.output, 'info.json'); fs.writeFileSync(info, '{}');
    const map = JSON.parse(fs.readFileSync(path.join(args.output, 'COPY-MAP.prepared.json')));
    map.find(r => r.source === 'info.json').sha256 = sha('{}');
    const reviewedBytes = fs.readFileSync(cfgFile);
    fs.writeFileSync(path.join(args.output, 'reviewed.json'), reviewedBytes);
    map.find(r => r.source === 'reviewed.json').sha256 = sha(reviewedBytes);
    fs.writeFileSync(path.join(args.output, 'COPY-MAP.prepared.json'), JSON.stringify(map));
    kit.files['COPY-MAP.prepared.json'] = sha(JSON.stringify(map));
    fs.writeFileSync(path.join(args.output, 'TRACKED-NEXUS-KIT.json'), JSON.stringify(kit));
    const host = path.join(args.output, 'host.prepared.ps1'); fs.writeFileSync(host, 'throw "MODEL ONLY"');
    const ready = { runtimeModules: kit.runtime.length, filesToCopy: map.map(r => ({ ...r })),
      control: args.output, pluginPath: cfg.pluginPath, purpose: cfg.purpose, preparedOnly: true,
      activationApproved: false, host: { path: host, sha256: sha(fs.readFileSync(host)) } };
    const readyFile = path.join(args.output, 'READY.prepared.json');
    const save = () => fs.writeFileSync(readyFile, JSON.stringify(ready)); save();
    assert.equal(verifyTracked(args.output, { materialization: true }).materializationMappingVerified, true);
    ready.control = ready.control.replaceAll('\\', '/'); ready.host.path = ready.host.path.replaceAll('\\', '/');
    save(); assert.equal(verifyTracked(args.output, { materialization: true }).materializationMappingVerified, true);
    ready.filesToCopy.pop(); save(); assert.throws(() => verifyTracked(args.output, { materialization: true }), /COPY_MAP_INCOMPLETE/);
    ready.filesToCopy = map.map(r => ({ ...r })); // Restore from the original kit control map.
    ready.filesToCopy.push({ source: 'TRACKED-NEXUS-KIT.json', destination: 'TRACKED-NEXUS-KIT.json', sha256: sha('{}') });
    save(); assert.throws(() => verifyTracked(args.output, { materialization: true }), /COPY_MAP_INCOMPLETE/);
    fs.appendFileSync(path.join(args.output, 'scope-pins.json'), ' ');
    assert.throws(() => verifyTracked(args.output), /TRACKED_KIT_DRIFT/);
  });

test('generated entrypoint admits the exact reviewed batch at baseline startup for sizes one through four',
  { skip: !process.env.VORTEX_TRACKED_REFERENCE }, t => {
    const root = fs.mkdtempSync(path.join(scratch, 'tracked-startup-test-'));
    t.after(() => fs.rmSync(root, { recursive: true }));
    for (const count of [1, 2, 3, 4]) {
      const plan = held(); plan.reviewedPackages = plan.reviewedPackages.slice(0, count);
      const planFile = path.join(root, `plan-${count}.json`), bytes = Buffer.from(JSON.stringify(plan));
      fs.writeFileSync(planFile, bytes);
      const output = path.join(root, `kit-${count}`);
      prepareTracked({ reference: process.env.VORTEX_TRACKED_REFERENCE, planFile,
        planSha256: sha(bytes), output, apply: true });
      verifyTracked(output);
      const code = fs.readFileSync(path.join(output, 'index.prepared.js'), 'utf8');
      const startup = code.match(/baseline=read\(cfg\.baselineFile\);[\s\S]*?deadline=Date\.now\(\)\+900000;/)?.[0];
      assert(startup, 'actual generated baseline admission block must be exercised');
      const policy = require(path.join(output, 'scope-policy.cjs'));
      const rows = bound().rows.slice(0, count);
      const check = packages => vm.runInNewContext(startup, {
        cfg: { baselineFile: 'model-only', reviewedPackages: rows },
        read: () => ({ health: { gameId: 'cyberpunk2077' }, packages,
          deployedFiles: Array.from({ length: 8 }, (_, n) => ({ gamePath: `r6/${n}.reds` })),
          protectedStageFiles: [{}] }),
        must: (ok, message) => { if (!ok) throw Error(message); },
        targetPackage: policy.target,
        require: id => { assert.equal(id, './scope-policy.cjs'); return policy; },
      }, { timeout: 1000 });
      assert.doesNotThrow(() => check(rows), `reviewed batch size ${count}`);
      assert.throws(() => check(rows.slice(1)), /BASELINE_SCOPE|COUNT_REQUIRED/);
      assert.throws(() => check([...rows, rows[0]]), /BASELINE_SCOPE|COUNT_REQUIRED/);
      const changed = structuredClone(rows); changed[0].nexusFileId++;
      assert.throws(() => check(changed), /EXACT_TRACKED_NEXUS_SCOPE/);
      if (count > 1) {
        for (const field of ['nexusModId', 'requiredDownloadId', 'expectedModId']) {
          const duplicate = structuredClone(rows); duplicate[1][field] = duplicate[0][field];
          assert.throws(() => check(duplicate));
        }
        const duplicate = structuredClone(rows); duplicate[1].expectedModId = duplicate[0].expectedModId.toUpperCase();
        assert.throws(() => check(duplicate), /DUPLICATE_TRACKED_NEXUS_TARGET/);
      }
    }
  });


const LEGACY_CAPTURE_BODY_SHA256 = 'afaaf45ceb5b85547700bde934cc8b7834aecf6e7b30aa427b79ad5ff13e6ef6';
const LEGACY_CAPTURE_ENTRY_SHA256 = 'bcbd0f01d41af5347aa8cd08af8d0656ef7b02fef2eb9757a1cfb1cf4aa10a93';
const ordinaryProfile = 'ordinary-profile_42';
const captureReferencesAvailable = !!(process.env.VORTEX_TRACKED_REFERENCE && process.env.VORTEX_TRACKED_CAPTURE_REFERENCE);

function profileFixture(t) {
  const root = fs.mkdtempSync(path.join(scratch, 'tracked-profile-test-'));
  t.after(() => { assert(root.startsWith(scratch + path.sep)); fs.rmSync(root, {recursive: true}); });
  const planFile = path.join(root, 'plan.json'), bytes = Buffer.from(JSON.stringify(held()));
  fs.writeFileSync(planFile, bytes);
  const installKit = path.join(root, 'install');
  prepareTracked({reference: process.env.VORTEX_TRACKED_REFERENCE, planFile,
    planSha256: sha(bytes), output: installKit, apply: true});
  const capture = (name, extra = {}) => {
    const output = path.join(root, name);
    const result = prepareTrackedCapture({reference: process.env.VORTEX_TRACKED_CAPTURE_REFERENCE,
      installKit, output, ...extra, apply: true});
    return {output, result};
  };
  return {root, planFile, bytes, installKit, capture};
}

function modeledQuiet(dir, clock = Date) {
  const file = path.join(dir, 'capture.cjs'), mod = {exports: {}};
  let touched = 0;
  const denied = new Proxy({}, {get() { touched++; throw Error('UNEXPECTED_NATIVE_ACCESS'); }});
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {module: mod, exports: mod.exports,
    Buffer, Date: clock, process: denied, setTimeout() { throw Error('UNEXPECTED_NATIVE_TIMER'); },
    require(id) {
      if (['original-fs', 'fs', 'node:fs'].includes(id)) return denied;
      if (id.startsWith('./')) return {};
      assert(isBuiltin(id)); return require(id);
    },
  }, {filename: file, timeout: 1000});
  assert.equal(typeof mod.exports.quiet, 'function');
  return {quiet: mod.exports.quiet, assertCaptureExpiry: mod.exports.assertCaptureExpiry, dependents: mod.exports.dependents,
    untouched: () => assert.equal(touched, 0)};
}

function quietContext(profileId = ordinaryProfile) {
  const state = {activeGame: 'cyberpunk2077', activeProfile: profileId, app: {appVersion: '2.9.1'},
    settings: {automation: {install: false, enable: false}},
    session: {collections: {}, base: {toolsRunning: {}}, mods: {changes: {}, deploymentFailures: {}}, notifications: {dialogs: []}},
    persistent: {mods: {cyberpunk2077: {old: {state: 'installed'}}}}};
  return {state, cfg: {health: {gameId: 'cyberpunk2077', profileId}, expectedHostVersion: '2.9.1'},
    selectors: {activeGameId: s => s.activeGame, activeProfileId: s => s.activeProfile}};
}

test('explicit capture profiles reject malformed values before reading paths, and only capture accepts the CLI option', () => {
  for (const profileId of [null, false, 7, {}, [], '', 'with space', 'control\nprofile', 'nul\0profile', 'x'.repeat(201), 'quote"profile']) {
    assert.throws(() => prepareTrackedCapture({profileId}), /EXACT_CAPTURE_PROFILE_REQUIRED/);
    assert.throws(() => adaptTrackedCapture(Buffer.alloc(0), Buffer.alloc(0), profileId), /EXACT_CAPTURE_PROFILE_REQUIRED/);
  }
  assert.throws(() => preparationCLI(['--profile-id', ordinaryProfile]), /INVALID_TRACKED_PREPARATION_ARGUMENTS/);
  assert.throws(() => preparationCLI(['capture', '--profile-id', 'bad!']), /EXACT_CAPTURE_PROFILE_REQUIRED/);
  assert.throws(() => preparationCLI(['capture', '--profile-id', ordinaryProfile, '--profile-id', ordinaryProfile]), /INVALID_TRACKED_PREPARATION_ARGUMENTS/);
});

test('explicit capture target binds actual native quiet guard while preserving every existing refusal',
  {skip: !captureReferencesAvailable}, async t => {
    const f = profileFixture(t), ordinary = f.capture('ordinary', {profileId: ordinaryProfile});
    const result = verifyTrackedCapture(ordinary.output);
    assert.equal(result.targetProfileId, ordinaryProfile); assert.equal(result.runtime, 9);
    assert.equal(result.activationGranted, false); assert.equal(result.nativeEffects, false);
    const loaded = modeledQuiet(ordinary.output), good = quietContext();
    assert.doesNotThrow(() => loaded.quiet(good.state, good.cfg, good.selectors));
    for (const profileId of ['ptndev1016', ordinaryProfile.toUpperCase(), 'another-profile']) {
      const c = quietContext(profileId);
      assert.throws(() => loaded.quiet(c.state, c.cfg, c.selectors), /ACTIVE_CONTEXT_CHANGED/);
    }
    for (const [mutate, code] of [
      [s => {s.app.appVersion = 'changed';}, 'HOST_VERSION_CHANGED'],
      [s => {s.activeGame = 'another-game';}, 'ACTIVE_CONTEXT_CHANGED'],
      [s => {s.activeProfile = 'another-profile';}, 'ACTIVE_CONTEXT_CHANGED'],
      [s => {s.session.collections.activeSession = {};}, 'ACTIVE_COLLECTION_SESSION'],
      [s => {s.settings.automation.install = true;}, 'AUTOMATION_ENABLED'],
      [s => {s.settings.automation.enable = true;}, 'AUTOMATION_ENABLED'],
      [s => {s.session.base.toolsRunning.running = {};}, 'PENDING_NATIVE_ACTIVITY'],
      [s => {s.session.mods.changes.pending = {};}, 'PENDING_NATIVE_ACTIVITY'],
      [s => {s.session.mods.deploymentFailures.cyberpunk2077 = {failed: {}};}, 'PENDING_NATIVE_ACTIVITY'],
      [s => {s.session.notifications.dialogs.push({});}, 'NATIVE_DIALOG_PENDING'],
      [s => {s.persistent.mods.cyberpunk2077.old.state = 'installing';}, 'NATIVE_INSTALL_OR_REMOVAL_IN_PROGRESS'],
    ]) {
      const c = quietContext(); mutate(c.state);
      assert.throws(() => loaded.quiet(c.state, c.cfg, c.selectors), new RegExp(code));
    }
    // The same actual quiet guard is used after awaited native reads.
    await Promise.resolve(); good.state.activeProfile = 'drift-after-read';
    assert.throws(() => loaded.quiet(good.state, good.cfg, good.selectors), /ACTIVE_CONTEXT_CHANGED/);
    loaded.untouched(); inert(ordinary.output);
    assert.equal(verifyTrackedCapture(ordinary.output).liveFreshnessVerified, false);
    assert.throws(() => verifyTrackedCapture(ordinary.output, {materialization: true}), /EXACT_TRACKED_CAPTURE_INPUT_REQUIRED/);
  });

test('legacy no-profile capture keeps its exact generated source and cannot silently retarget',
  {skip: !captureReferencesAvailable}, t => {
    const f = profileFixture(t), legacy = f.capture('legacy'), explicitDev = f.capture('explicit-dev', {profileId: 'ptndev1016'});
    const legacyContract = JSON.parse(fs.readFileSync(path.join(legacy.output, 'TRACKED-CAPTURE-KIT.json')));
    assert.equal(Object.hasOwn(legacyContract, 'targetProfileId'), false);
    for (const kit of [legacy, explicitDev]) {
      assert.equal(sha(fs.readFileSync(path.join(kit.output, 'capture.cjs'))), LEGACY_CAPTURE_BODY_SHA256);
      assert.equal(sha(fs.readFileSync(path.join(kit.output, 'index.prepared.js'))), LEGACY_CAPTURE_ENTRY_SHA256);
      assert.equal(verifyTrackedCapture(kit.output).targetProfileId, 'ptndev1016');
      const loaded = modeledQuiet(kit.output), good = quietContext('ptndev1016');
      assert.doesNotThrow(() => loaded.quiet(good.state, good.cfg, good.selectors));
      const wrong = quietContext(); assert.throws(() => loaded.quiet(wrong.state, wrong.cfg, wrong.selectors), /ACTIVE_CONTEXT_CHANGED/);
      loaded.untouched();
    }
    const ordinary = f.capture('ordinary', {profileId: ordinaryProfile});
    const code = fs.readFileSync(path.join(ordinary.output, 'capture.cjs'), 'utf8');
    assert.equal(sha(Buffer.from(code.replace(`h.profileId===${JSON.stringify(ordinaryProfile)}`, "h.profileId==='ptndev1016'"))), LEGACY_CAPTURE_BODY_SHA256);
  });

function quiet211() {
  const c = quietContext();
  c.state.app.appVersion = c.cfg.expectedHostVersion = '2.11.0';
  c.state.settings.profiles = {nextProfileId: ordinaryProfile};
  c.state.persistent.profiles = {[ordinaryProfile]: {gameId: c.cfg.health.gameId}};
  c.state.persistent.downloads = {files:{}};
  c.state.session.base.activity = {mods: []};
  c.cfg.captureExpiresAtUTC = new Date(Date.now() + 60000).toISOString();
  return c;
}

test('2.11 capture reads actual host activity and refuses context drift or an expired review',
  {skip: !captureReferencesAvailable}, t => {
    const f = profileFixture(t), c = f.capture('v211', {profileId: ordinaryProfile, hostVersion: '2.11.0'});
    const {quiet, untouched, dependents} = modeledQuiet(c.output), ready = quiet211();
    assert.doesNotThrow(() => quiet(ready.state, ready.cfg, ready.selectors));
    for (const fraction of ['.1Z', '.15Z', '.155Z', 'Z']) {
      ready.cfg.captureExpiresAtUTC = new Date(Date.now() + 60000).toISOString().replace(/\.\d{3}Z$/, fraction);
      assert.doesNotThrow(() => quiet(ready.state, ready.cfg, ready.selectors));
    }
    for (const [change, code] of [
      [x => {x.state.session.base.activity.mods = ['deployment'];}, 'PENDING_NATIVE_ACTIVITY'],
      [x => {x.state.session.base.activity.mods = ['deployment_pending'];}, 'PENDING_NATIVE_ACTIVITY'],
      [x => {x.state.session.base.activity.mods = ['purging'];}, 'PENDING_NATIVE_ACTIVITY'],
      [x => {x.state.session.base.activity.another = ['busy'];}, 'PENDING_NATIVE_ACTIVITY'],
      [x => {delete x.state.session.base.activity;}, 'NATIVE_ACTIVITY_UNAVAILABLE'],
      [x => {delete x.state.session.base.toolsRunning;}, 'NATIVE_ACTIVITY_UNAVAILABLE'],
      [x => {x.state.session.base.activity.mods = '';}, 'NATIVE_ACTIVITY_UNAVAILABLE'],
      [x => {x.state.persistent.downloads.files.unrelated = {state:'started'};}, 'ACTIVE_DOWNLOAD_IN_PROGRESS'],
      [x => {x.state.persistent.downloads.files.unrelated = {state:'unexpected'};}, 'DOWNLOAD_STATE_UNRECOGNIZED'],
      [x => {x.state.settings.profiles.nextProfileId = 'different';}, 'ACTIVE_CONTEXT_CHANGED'],
      [x => {delete x.state.persistent.profiles[ordinaryProfile];}, 'ACTIVE_CONTEXT_CHANGED'],
      [x => {delete x.cfg.captureExpiresAtUTC;}, 'CAPTURE_EXPIRY_REQUIRED'],
      [x => {x.cfg.captureExpiresAtUTC = '2025-02-30T00:00:00.000Z';}, 'CAPTURE_EXPIRY_REQUIRED'],
      [x => {x.cfg.captureExpiresAtUTC = '0000-02-01T00:00:00.000Z';}, 'CAPTURE_EXPIRY_REQUIRED'],
      [x => {x.cfg.captureExpiresAtUTC = new Date(Date.now() - 1).toISOString();}, 'CAPTURE_REVIEW_EXPIRED'],
    ]) {
      const state = quiet211(); change(state);
      assert.throws(() => quiet(state.state, state.cfg, state.selectors), new RegExp(code));
    }
    const verified = verifyTrackedCapture(c.output);
    assert(verified.missingBindings.includes('nativeTempNodeId'));
    assert(verified.missingBindings.includes('captureExpiresAtUTC'));
    const old = {id:'old'}, requires = (ignored, fileExpression) => ({type:'requires', ignored, reference:{fileExpression}});
    ready.state.persistent.mods.cyberpunk2077 = {old, owner:{rules:[requires(true,'bad'), requires(false,'fits'), requires(false,'bad')]}};
    const rows = dependents(ready.state, old, {}, 'cyberpunk2077',{
      testModReference: (item, reference) => item.id === 'old' || reference.fileExpression === 'fits',
      findModByRef: () => undefined,
    });
    assert.deepEqual(Array.from(rows,r => [r.rule.ignored,r.nativeHelperSelectsRule,r.nativeHelperWouldReportBroken]),
      [[true,false,false],[false,true,false],[false,false,false]]);
    ready.state.persistent.mods.cyberpunk2077.owner.rules = [requires(true,'fits'), requires(false,'bad'), requires(false,'fits')];
    assert.deepEqual(Array.from(dependents(ready.state, old, {}, 'cyberpunk2077',{
      testModReference: (item, reference) => item.id === 'old' || reference.fileExpression === 'fits',
      findModByRef: () => undefined,
    }),r => r.nativeHelperWouldReportBroken), [false,true,false]);
    untouched(); inert(c.output);
  });

test('2.11 generated entry flushes the exclusive attempt before lookup and never replays partial outputs',
  {skip: !captureReferencesAvailable}, async t => {
    const f = profileFixture(t), kit = f.capture('v211', {profileId: ordinaryProfile, hostVersion: '2.11.0'});
    const code = fs.readFileSync(path.join(kit.output, 'index.prepared.js'), 'utf8');
    let ms = Date.parse('2026-12-04T10:00:00Z');
    const {state, cfg, selectors} = quiet211();
    Object.assign(cfg, {purpose: 'tracked-nexus-read-capture/1', pluginPath: kit.output, control: f.root,
      activationApproved: true, freshRootDiskBaselineFinalized: true, helperSHA256: sha(code),
      captureExpiresAtUTC: '2026-12-04T10:05:00Z'});
    class Clock extends Date {
      constructor(...args) { super(...(args.length ? args : [ms])); }
      static now() { return ms; }
    }
    const modeled = modeledQuiet(kit.output, Clock);
    async function run({orphan, flushFails = false, lookupFails = false, expiryDuringLookup = false} = {}) {
      const writes = new Map(orphan ? [[orphan, '{}']] : []), synced = new Set(), mod = {exports:{}};
      let callback, captureCalls = 0, attemptClosed = false;
      const memory = {
        readdirSync() { return [...writes.keys()]; },
        readFileSync(name) {
          const leaf = path.basename(name);
          if (leaf === 'index.js') return Buffer.from(code);
          assert(writes.has(leaf)); return Buffer.from(writes.get(leaf));
        },
        openSync(name, mode) {
          assert.equal(mode, 'wx');
          const fd = path.basename(name);
          if (writes.has(fd)) throw Object.assign(Error('already exists'), {code:'EEXIST'});
          writes.set(fd, ''); return fd;
        },
        writeFileSync(fd, bytes) { writes.set(fd, bytes.toString()); },
        fsyncSync(fd) {
          if (flushFails && fd === 'CAPTURE-ATTEMPT.json') throw Object.assign(Error('flush failure'), {code:'EIO'});
          synced.add(fd);
        },
        closeSync(fd) { if (fd === 'CAPTURE-ATTEMPT.json') attemptClosed = true; },
      };
      vm.runInNewContext(code, {module: mod, __dirname: kit.output, __filename: path.join(kit.output,'index.js'),
        Buffer, Date: Clock,
        setTimeout(fn, delay) {
          if (delay === 0) { callback = fn; return; }
          if (delay === 250) { ms += 250; queueMicrotask(fn); }
        },
        clearTimeout() {},
        require(id) {
          if (id === 'original-fs') return memory;
          if (id === 'path') return path;
          if (id === '@nexusmods/vortex-api') return {selectors, util:{}};
          if (id === './reviewed.json') return cfg;
          if (id === './capture.cjs') return {
            hashBytes:sha, rawDigests:() => '', digest:x => sha(JSON.stringify(x)),
            quiet: modeled.quiet, assertCaptureExpiry: modeled.assertCaptureExpiry,
            capture() {
              captureCalls++;
              assert(synced.has('CAPTURE-ATTEMPT.json')); assert(attemptClosed);
              if (lookupFails) throw Error('NATIVE_METADATA_LOOKUP_FAILED');
              if (expiryDuringLookup) ms = Date.parse(cfg.captureExpiresAtUTC);
              return {stageInventory:{providers:[{id:'reviewed'}]},
                installBaseline:{protectedStageFiles:[],settingsPins:[]}, rawRecordAndStateDigests:{},
                health:{stagingPath:'fixture-staging'}, nativeTemp:{path:'fixture-temp',nodeId:'1:2'}};
            },
          };
          assert.fail(id);
        },
      });
      mod.exports({once(fn) {fn();}, api:{awaitUI:async () => {}, getState:() => state}});
      await callback();
      return {writes, synced, captureCalls};
    }
      for (const orphan of ['CAPTURE-ATTEMPT.json', '34650-187534-start.json', '34650-187534-lookup.json']) {
        const {writes,captureCalls} = await run({orphan});
        assert.deepEqual([...writes.keys()], [orphan]); assert.equal(captureCalls, 0);
      }
      const flush = await run({flushFails:true});
      assert.equal(flush.captureCalls, 0); assert(flush.writes.has('CAPTURE-ATTEMPT.json'));
      assert.equal(JSON.parse(flush.writes.get('failed.json')).metadataLookupMayHaveAffectedCache, false);
      const failure = await run({lookupFails:true});
      assert.equal(failure.captureCalls, 1);
      assert.equal(JSON.parse(failure.writes.get('failed.json')).attemptSHA256, sha(failure.writes.get('CAPTURE-ATTEMPT.json')));
      assert.equal(JSON.parse(failure.writes.get('failed.json')).metadataLookupMayHaveAffectedCache, true);
      const success = await run(), terminal = JSON.parse(success.writes.get('completed.json'));
      assert.equal(success.captureCalls, 1);
      assert.equal(terminal.attemptSHA256, sha(success.writes.get('CAPTURE-ATTEMPT.json')));
      assert.deepEqual(Object.keys(terminal.evidence).sort(), ['BASELINE.json','INSTALL-HELPER-BINDINGS.json','STAGE-INVENTORY.json','capture.json']);
      for (const [file, hash] of Object.entries(terminal.evidence)) {
        assert(success.synced.has(file)); assert.equal(hash, sha(success.writes.get(file)));
      }
      assert(success.synced.has('completed.json')); assert.equal(terminal.noInstallEnableRemoveDeploy, true);
      const bindings = JSON.parse(success.writes.get('INSTALL-HELPER-BINDINGS.json'));
      assert.equal(bindings.activationApproved,false); assert.equal(bindings.allActivationHold,true);
      assert.equal(bindings.requiresPrimaryReviewAndFreshInstallContext,true);
      const expired = await run({expiryDuringLookup:true});
      assert.equal(expired.captureCalls, 1);
      assert.equal(JSON.parse(expired.writes.get('failed.json')).code, 'CAPTURE_REVIEW_EXPIRED');
      assert(!expired.writes.has('completed.json'));
  });

test('2.11 capture checks activity, temp, archive, staging, preference and admission after native lookup',
  {skip: !captureReferencesAvailable}, async t => {
    const f = profileFixture(t), kit = f.capture('v211', {profileId: ordinaryProfile, hostVersion: '2.11.0'});
    const source = fs.readFileSync(path.join(kit.output, 'capture.cjs'), 'utf8');
    let calls = 0;
    async function run(change) {
      const {state, cfg, selectors} = quiet211(), gameId = cfg.health.gameId, mod = {exports:{}};
      const control = fs.mkdtempSync(path.join(f.root, 'disk-check-'));
      const roots = {};
      for (const key of ['gamePath','stagingPath','downloadPath','nativeTempPath']) {
        roots[key] = path.join(control, key); fs.mkdirSync(roots[key]);
      }
      const nodeId = p => {const s = fs.lstatSync(p, {bigint:true}); return s.dev + ':' + s.ino;};
      Object.assign(cfg.health, roots, {filesystemIds: Object.fromEntries(Object.entries(roots).map(([k,p]) => [k,nodeId(p)]))});
      const dir = path.join(roots.gamePath, 'bin/x64/plugins/cyber_engine_tweaks/mods');
      const red4ext = path.join(roots.gamePath, 'red4ext/plugins');
      fs.mkdirSync(dir, {recursive:true}); fs.mkdirSync(red4ext, {recursive:true});
      const archive = path.join(roots.downloadPath,'reviewed.zip'), manifestPath = path.join(roots.gamePath,'manifest.json');
      const stage = path.join(roots.stagingPath,'installed-provider');
      fs.mkdirSync(stage); fs.writeFileSync(path.join(stage,'original.txt'), 'original');
      const baselinePath = path.join(control,'baseline-input.json'), admissionFile = path.join(control,'admission-input.json');
      const pin = {key:'34650-187534', nexusModId:34650, nexusFileId:187534, archive, bytes:3,
        sha256:sha('zip'), md5:'a'.repeat(32), requiredDownloadId:'tracked', expectedModId:'future'};
      fs.writeFileSync(archive, 'zip'); fs.writeFileSync(manifestPath,'{}');
      const baseline = {manifestSHA256:sha('{}'),records:[],settings:[],
        preferenceDiscovery:{schema:'read-capture-preference-discovery/1',roots:[dir,red4ext],
          extensions:['.db','.ini','.json','.sqlite3'],files:[],excludedLogLinks:[]}};
      fs.writeFileSync(baselinePath,JSON.stringify(baseline));
      fs.writeFileSync(admissionFile,JSON.stringify({newChangedSourceReviewComplete:true}));
      Object.assign(cfg,{control,sourcePins:{},guard:'mock-guard',admissionFile,admissionSHA256:sha(fs.readFileSync(admissionFile)),
        diskBaseline:{path:baselinePath,sha256:sha(fs.readFileSync(baselinePath))},manifestPath,packages:[pin],
        nativeTempPath:roots.nativeTempPath, nativeTempNodeId:nodeId(roots.nativeTempPath)});
      state.settings.gameMode = {discovered:{[gameId]:{path:roots.gamePath}}};
      state.persistent.mods[gameId] = {existing:{state:'installed',installationPath:'installed-provider'}};
      state.persistent.downloads = {files:{tracked:{state:'finished',game:[gameId],modInfo:{modId:pin.nexusModId,fileId:pin.nexusFileId},
        size:pin.bytes,fileMD5:pin.md5,localPath:'reviewed.zip'}}};
      selectors.installPathForGame = () => roots.stagingPath;
      selectors.downloadPathForGame = () => roots.downloadPath;
      vm.runInNewContext(source, {module:mod, Buffer, Date, setTimeout, clearTimeout, process:{pid:1}, require(id) {
        if (id === 'original-fs') return fs;
        if (id === './native-selectors.cjs') return {findPreviousVersionMod:() => undefined, metaLookupMatch:() => undefined};
        if (id === './nexus-identity.cjs') return {project:() => ({modId:pin.nexusModId,fileId:pin.nexusFileId})};
        if (id === './tool-timestamps.cjs') return {comparable:() => ''};
        if (id === './extractor-admission.cjs') return {admission(_api,_cfg,proof) {
          assert.equal(proof.newChangedSourceReviewComplete,true);
          return {status:'source-admitted',allLoadedDynamicPathsKnown:true};
        }};
        if (id === './scope.cjs') return {validate() {}};
        if (id === 'mock-guard') return {stopped() {}};
        assert(isBuiltin(id)); return require(id);
      }});
      const api = {getState:() => state, async lookupModMeta() {
        calls++;
        if (change) change({state,archive,dir,stage,admissionFile,temp:roots.nativeTempPath});
        return [];
      }};
      return mod.exports.capture(api,selectors,{getVortexPath:() => roots.nativeTempPath,
        testModReference:() => false, findModByRef:() => undefined},cfg);
    }
    assert.equal((await run()).rows.length, 1);
    await assert.rejects(run(({state}) => {state.session.base.activity.mods.push('deployment');}), /PENDING_NATIVE_ACTIVITY/);
    await assert.rejects(run(({archive}) => {
      fs.renameSync(archive, archive + '.original'); fs.writeFileSync(archive,'zip');
    }), /ARCHIVE_IDENTITY_CHANGED_DURING_CAPTURE/);
    await assert.rejects(run(({temp}) => {
      fs.renameSync(temp, temp + '-original'); fs.mkdirSync(temp);
    }), /NATIVE_TEMP_IDENTITY_CHANGED/);
    await assert.rejects(run(({dir}) => {fs.writeFileSync(path.join(dir,'new.ini'),'fresh');}), /PREFERENCE_FILE_SET_CHANGED/);
    await assert.rejects(run(({stage}) => {fs.writeFileSync(path.join(stage,'new.txt'),'fresh');}), /OLD_STAGE_INVENTORY_CHANGED_DURING_CAPTURE/);
    await assert.rejects(run(({admissionFile}) => {fs.writeFileSync(admissionFile, '{}');}), /FRESH_SOURCE_ADMISSION_REQUIRED/);
    assert.equal(calls,7);
  });

test('capture contract and non-null bound health cannot retarget a prepared profile, even before materialization',
  {skip: !captureReferencesAvailable}, t => {
    const f = profileFixture(t), {output} = f.capture('ordinary', {profileId: ordinaryProfile});
    const contractFile = path.join(output, 'TRACKED-CAPTURE-KIT.json'), original = fs.readFileSync(contractFile);
    const contract = JSON.parse(original);
    for (const profileId of ['ptndev1016', 'another-profile']) {
      fs.writeFileSync(contractFile, JSON.stringify({...contract, targetProfileId: profileId}));
      assert.throws(() => verifyTrackedCapture(output), /TRACKED_CAPTURE_ENTRY_DIFFERS/);
    }
    const removed = {...contract}; delete removed.targetProfileId;
    fs.writeFileSync(contractFile, JSON.stringify(removed));
    assert.throws(() => verifyTrackedCapture(output), /TRACKED_CAPTURE_ENTRY_DIFFERS/);
    for (const profileId of [null, false, 7, '', 'with space', 'bad\nprofile', 'x'.repeat(201)]) {
      fs.writeFileSync(contractFile, JSON.stringify({...contract, targetProfileId: profileId}));
      assert.throws(() => verifyTrackedCapture(output), /EXACT_CAPTURE_PROFILE_REQUIRED/);
    }
    fs.writeFileSync(contractFile, original);
    const cfgFile = path.join(output, 'reviewed.prepared.json'), cfg = JSON.parse(fs.readFileSync(cfgFile));
    for (const health of [{gameId: 'cyberpunk2077', profileId: 'ptndev1016'},
      {gameId: 'cyberpunk2077', profileId: ordinaryProfile.toUpperCase()},
      {gameId: 'other-game', profileId: ordinaryProfile}, {}]) {
      fs.writeFileSync(cfgFile, JSON.stringify({...cfg, health}));
      assert.throws(() => verifyTrackedCapture(output), /TRACKED_CAPTURE_PROFILE_DIFFERS/);
    }
    fs.writeFileSync(cfgFile, JSON.stringify({...cfg, health: {gameId: 'cyberpunk2077', profileId: ordinaryProfile}}));
    const checked = verifyTrackedCapture(output);
    assert.equal(checked.targetProfileId, ordinaryProfile); assert.equal(checked.materializationMappingVerified, false);
    assert.equal(checked.activationGranted, false); assert.equal(checked.liveFreshnessVerified, false);
    assert.throws(() => verifyTrackedCapture(output, {materialization: true}));

    // Model only: these owned JSON files are not native admission or disk proof.
    const baselineFile = path.join(f.root, 'model-disk-baseline.json');
    const admissionFile = path.join(f.root, 'model-source-admission.json');
    fs.writeFileSync(baselineFile, '{"modelOnly":true,"nativeDiskVerified":false}');
    fs.writeFileSync(admissionFile, '{"modelOnly":true,"nativeAdmissionVerified":false}');
    const guard = path.join(here, 'guard.cjs'), modelRows = bound().rows;
    const boundConfig = {...cfg, expectedHostVersion: '2.9.1', guard,
      sourcePins: {[guard]: sha(fs.readFileSync(guard))},
      health: {gameId: 'cyberpunk2077', profileId: ordinaryProfile,
        gamePath: path.join(f.root, 'model-game'), stagingPath: path.join(f.root, 'model-stage'),
        downloadPath: path.join(f.root, 'model-downloads'),
        filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '1:4'}},
      freshRootDiskBaselineFinalized: true,
      diskBaseline: {path: baselineFile, sha256: sha(fs.readFileSync(baselineFile))},
      manifestPath: path.join(f.root, 'model-game', 'vortex.deployment.json'),
      admissionFile, admissionSHA256: sha(fs.readFileSync(admissionFile)),
      nativeTempPath: path.join(f.root, 'model-temp'), pluginPath: path.join(f.root, 'inactive-plugin'),
      packages: cfg.packages.map((p, i) => ({...p, requiredDownloadId: modelRows[i].requiredDownloadId,
        expectedModId: modelRows[i].expectedModId, archive: path.join(f.root, `model-archive-${i}.zip`),
        md5: 'a'.repeat(32), crcVerified: true}))};
    const cfgBytes = Buffer.from(JSON.stringify(boundConfig));
    fs.writeFileSync(cfgFile, cfgBytes); fs.writeFileSync(path.join(output, 'reviewed.json'), cfgBytes);
    fs.writeFileSync(path.join(output, 'info.json'), '{"name":"Offline capture model"}');
    const map = JSON.parse(fs.readFileSync(path.join(output, 'COPY-MAP.prepared.json')));
    map.find(row => row.source === 'reviewed.json').sha256 = sha(cfgBytes);
    map.find(row => row.source === 'info.json').sha256 = sha(fs.readFileSync(path.join(output, 'info.json')));
    const mapBytes = Buffer.from(JSON.stringify(map));
    fs.writeFileSync(path.join(output, 'COPY-MAP.prepared.json'), mapBytes);
    const mappedContract = structuredClone(contract);
    mappedContract.files['COPY-MAP.prepared.json'] = sha(mapBytes);
    fs.writeFileSync(contractFile, JSON.stringify(mappedContract));
    const host = path.join(output, 'host.prepared.ps1'); fs.writeFileSync(host, 'throw "MODEL ONLY - never invoke"');
    fs.writeFileSync(path.join(output, 'READY.prepared.json'), JSON.stringify({control: output,
      pluginPath: boundConfig.pluginPath, purpose: boundConfig.purpose,
      preparedOnly: true, activationApproved: false, runtimeModules: 9,
      filesToCopy: map, host: {path: host, sha256: sha(fs.readFileSync(host))}}));
    assert.equal(map.length, 12);
    const mapped = verifyTrackedCapture(output, {materialization: true});
    assert.equal(mapped.materializationMappingVerified, true);
    assert.equal(mapped.activationGranted, false); assert.equal(mapped.liveFreshnessVerified, false);
    assert.equal(mapped.nativeEffects, false);
    fs.writeFileSync(cfgFile, JSON.stringify({...boundConfig,
      health: {...boundConfig.health, profileId: 'ptndev1016'}}));
    assert.throws(() => verifyTrackedCapture(output, {materialization: true}), /TRACKED_CAPTURE_PROFILE_DIFFERS/);
  });

test('overwritten legacy reference policies are unused while active owned and reference policies remain pinned',
  {skip: !process.env.VORTEX_TRACKED_REFERENCE}, t => {
    const root = fs.mkdtempSync(path.join(scratch, 'tracked-owner-inputs-test-'));
    t.after(() => { assert(root.startsWith(scratch + path.sep)); fs.rmSync(root, {recursive: true}); });
    const reference = path.join(root, 'reference'); fs.cpSync(process.env.VORTEX_TRACKED_REFERENCE, reference, {recursive: true});
    const unused = ['preference-policy.cjs', 'scope-policy.cjs', 'settlement.cjs'];
    for (const name of unused) fs.writeFileSync(path.join(reference, name), "throw Error('UNUSED_REFERENCE_INPUT');\n");
    const planFile = path.join(root, 'plan.json'), bytes = Buffer.from(JSON.stringify(held())); fs.writeFileSync(planFile, bytes);
    const make = name => {
      const output = path.join(root, name);
      prepareTracked({reference, planFile, planSha256: sha(bytes), output, apply: true});
      assert.equal(verifyTracked(output).runtime, 20); return output;
    };
    const withUnused = make('with-unused');
    for (const name of unused) fs.unlinkSync(path.join(reference, name));
    const withoutUnused = make('without-unused');
    const a = JSON.parse(fs.readFileSync(path.join(withUnused, 'TRACKED-NEXUS-KIT.json')));
    const b = JSON.parse(fs.readFileSync(path.join(withoutUnused, 'TRACKED-NEXUS-KIT.json')));
    assert.deepEqual(a.runtime, b.runtime);
    for (const name of [...a.runtime, 'index.prepared.js', 'reference-index.js', 'COPY-MAP.prepared.json'])
      assert.deepEqual(fs.readFileSync(path.join(withUnused, name)), fs.readFileSync(path.join(withoutUnused, name)), name);
    const ca = JSON.parse(fs.readFileSync(path.join(withUnused, 'reviewed.prepared.json')));
    const cb = JSON.parse(fs.readFileSync(path.join(withoutUnused, 'reviewed.prepared.json')));
    assert.deepEqual({...ca, control: null}, {...cb, control: null});
    for (const name of unused) {
      const file = path.join(withoutUnused, name), saved = fs.readFileSync(file);
      fs.appendFileSync(file, '\n// altered active owner\n');
      const changedContract = structuredClone(b); changedContract.files[name] = sha(fs.readFileSync(file));
      fs.writeFileSync(path.join(withoutUnused, 'TRACKED-NEXUS-KIT.json'), JSON.stringify(changedContract));
      assert.throws(() => verifyTracked(withoutUnused), /STALE_TRACKED_KIT/);
      fs.writeFileSync(file, saved);
    }
    fs.writeFileSync(path.join(withoutUnused, 'TRACKED-NEXUS-KIT.json'), JSON.stringify(b));
    assert.equal(verifyTracked(withoutUnused).status, 'tracked-code-contract-verified');
    fs.appendFileSync(path.join(reference, 'native-selectors.cjs'), '\n// altered active reference\n');
    assert.throws(() => make('bad-reference'), /TRACKED_REFERENCE_MODULE_DRIFT/);
    assert.equal(fs.existsSync(path.join(root, 'bad-reference')), false);
  });

function lifecycleFixture(mode = 'collection', alreadyTagged = false) {
  const { rows } = bound(); const packages = rows.slice(0, 3).map((p, i) => ({ ...p,
    sourceTag: `reviewed-tag-${i}`, choices: undefined, patches: { 'r6/example.reds': '1234ABCD' },
    modReference: { tag: `reviewed-tag-${i}`, repo: { modId: String(p.nexusModId), fileId: String(p.nexusFileId) } },
    nativeSelectorInputs: { modId: p.nexusModId, fileId: p.nexusFileId, logicalFileName: 'exact' },
  }));
  const beforeDownloads = { unrelated: { state: 'finished', modInfo: { untouched: undefined } } };
  for (const p of packages) beforeDownloads[p.requiredDownloadId] = { state: 'finished', fileMD5: p.md5,
    size: p.bytes, localPath: p.expectedModId + '.zip', game: ['cyberpunk2077'],
    modInfo: { nexus: { ids: { modId: p.nexusModId, fileId: p.nexusFileId } },
      ...(alreadyTagged ? { referenceTag: p.sourceTag, referenceTags: [p.sourceTag] } : { referenceTag: 'legacy' }) } };
  const scope = { beforeDownloads, packages, gameId: 'cyberpunk2077', profileId: 'ordinary', mode };
  const info = (p, download) => mode === 'collection'
    ? { download, choices: p.choices, patches: p.patches, modReference: p.modReference }
    : { download, choices: p.choices, profileId: scope.profileId, modReference: undefined };
  const queue = (d, p) => ({ ...structuredClone(d), modInfo: { ...structuredClone(d.modInfo), referenceTags: ['legacy', p.sourceTag] } });
  return { scope, packages, beforeDownloads, info, queue };
}
test('native prequeue tags are admitted only for the reviewed scope and cannot revert after WILL', () => {
  const { createDownloadLifecycle } = require('./tracked-nexus-policy.cjs'), f = lifecycleFixture(), p = f.packages[0];
  const policy = createDownloadLifecycle(f.scope), actual = structuredClone(f.beforeDownloads);
  actual[p.requiredDownloadId] = f.queue(actual[p.requiredDownloadId], p);
  assert.throws(() => policy.check(actual), /UNREVIEWED_NATIVE_DOWNLOAD_CHANGED/);
  policy.check(actual, { ownResumeObserved: true, sessionBound: true });
  assert.throws(() => policy.will(p.requiredDownloadId, f.info(p, f.beforeDownloads[p.requiredDownloadId]), p.nativeSelectorInputs), /WILL_NOT_QUEUED/);
  policy.will(p.requiredDownloadId, f.info(p, actual[p.requiredDownloadId]), p.nativeSelectorInputs);
  actual[p.requiredDownloadId] = structuredClone(f.beforeDownloads[p.requiredDownloadId]);
  assert.throws(() => policy.check(actual, { ownResumeObserved: true, sessionBound: true }), /UNREVIEWED_NATIVE_DOWNLOAD_CHANGED/);
  const noop = lifecycleFixture('collection', true), noChange = createDownloadLifecycle(noop.scope), n = noop.packages[0];
  noChange.will(n.requiredDownloadId, noop.info(n, noop.beforeDownloads[n.requiredDownloadId]), n.nativeSelectorInputs);
  assert.doesNotThrow(() => noChange.check(noop.beforeDownloads));
});
test('semantic install contract preserves spec presence and rejects unknown native metadata changes', () => {
  const { createDownloadLifecycle } = require('./tracked-nexus-policy.cjs'), f = lifecycleFixture('direct'), p = f.packages[0], d = f.beforeDownloads[p.requiredDownloadId];
  for (const change of [i => { delete i.choices; }, i => { i.modReference = null; }, i => { i.profileId = 'other'; }, i => { i.extra = true; }]) {
    const policy = createDownloadLifecycle(f.scope), info = f.info(p, d); change(info);
    assert.throws(() => policy.will(p.requiredDownloadId, info, p.nativeSelectorInputs));
  }
  const policy = createDownloadLifecycle(f.scope), actual = structuredClone(f.beforeDownloads);
  policy.will(p.requiredDownloadId, f.info(p, d), p.nativeSelectorInputs);
  actual[p.requiredDownloadId].installed = { gameId: f.scope.gameId, modId: p.expectedModId };
  policy.check(actual);
  actual[p.requiredDownloadId].modInfo.unknown = 'changed'; assert.throws(() => policy.check(actual), /UNREVIEWED/);
  delete actual[p.requiredDownloadId].modInfo.unknown; actual.unrelated.modInfo.untouched = null;
  assert.throws(() => policy.check(actual), /UNRELATED_DOWNLOAD_CHANGED/);
  let reads = 0; const getter = lifecycleFixture('direct');
  Object.defineProperty(getter.beforeDownloads[getter.packages[0].requiredDownloadId], 'unsafe', { enumerable: true, get() { reads++; return 'no'; } });
  assert.throws(() => createDownloadLifecycle(getter.scope), /ACCESSOR/); assert.equal(reads, 0);
});
test('fatal native scope stays vetoed after unwind/expiry and pause remains a single owned request', () => {
  const { createNativeStopBoundary } = require('./tracked-nexus-settlement.cjs');
  class Canceled extends Error {} const events = [], receipts = [];
  let owned = true; const scope = { gameId: 'cyberpunk2077', profileId: 'ordinary', downloadIds: ['exact'], collectionOwnerId: 'owner',
    api: { getState: () => ({ session: { collections: { activeSession: { collectionId: 'owner', gameId: 'cyberpunk2077', profileId: 'ordinary' } } } }),
      events: { emit: (...args) => events.push(args) } }, assertOwned() { assert(owned); }, record: (...r) => receipts.push(r), ProcessCanceled: Canceled };
  const boundary = createNativeStopBoundary(scope); assert(boundary.fail(Error('FIRST')) instanceof Canceled);
  owned = false; assert(boundary.fail(Error('LATER')) instanceof Canceled);
  assert.throws(() => boundary.will('cyberpunk2077', 'exact'), Canceled); assert.throws(() => boundary.deploy('ordinary'), Canceled);
  assert.doesNotThrow(() => boundary.will('other', 'exact')); assert.doesNotThrow(() => boundary.will('cyberpunk2077', 'unrelated'));
  assert.deepEqual(events, [['pause-collection', 'cyberpunk2077', 'owner', 'user']]); assert.equal(receipts.length, 2);
  assert.equal(boundary.observation().pauseCompletionProven, false);
  const direct = createNativeStopBoundary({ ...scope, collectionOwnerId: null }); direct.fail(Error('FAILED'));
  assert.equal(events.length, 1); assert.equal(direct.observation().pauseUnavailable, true);
});
test('generated dependency check skips ignored requires and keeps native find order',
  { skip: !process.env.VORTEX_TRACKED_REFERENCE }, async () => {
    const {adaptTrackedIndex} = await import('./prepare-tracked-nexus.mjs');
    const input = fs.readFileSync(path.join(process.env.VORTEX_TRACKED_REFERENCE, 'index.reference.js'));
    const code = adaptTrackedIndex(input).toString().split('\n');
    const helpers = ['lookupFromDownload', 'idOnlyRef', 'safeReference', 'dependencyCheck']
      .map(name => code.find(line => line.startsWith('function ' + name + '(')));
    const calls = [];
    const util = {testModReference(mod, reference) {
      if (!reference?.fileExpression) throw Error('NATIVE_REFERENCE_UNAVAILABLE');
      calls.push([mod.id ?? 'download', reference.fileExpression]);
      return mod.id === 'old' || reference.fileExpression === 'fits';
    }};
    const check = new Function('util', 'must', helpers.join('\n') + '\nreturn dependencyCheck;')(
      util, (ok, code) => {if (!ok) throw Error(code);});
    const old = {installationPath: 'old'};
    const rule = (fileExpression, overrides) => ({type: 'requires', reference: {fileExpression}, ...overrides});
    const owner = {rules: [rule('fits', {ignored: true}), rule('breaks', {ignored: false}), rule('fits')]};
    const api = {getState: () => ({persistent: {mods: {cyberpunk2077: {owner, old}}}})};
    const download = {game: ['cyberpunk2077'], modInfo: {}};
    assert.deepEqual(check(api, 'old', download, 'cyberpunk2077').broken,
      [{owner: 'owner', reference: {fileExpression: 'breaks'}}]);
    assert.deepEqual(calls, [['old', 'breaks'], ['download', 'breaks']]);

    calls.length = 0;
    owner.rules = [rule('breaks', {ignored: true}), rule('fits'), rule('breaks')];
    assert.deepEqual(check(api, 'old', download, 'cyberpunk2077').broken, []);
    assert.deepEqual(calls, [['old', 'fits'], ['download', 'fits']]);

    owner.rules = [rule('fits', {ignored: true}), {type:'requires'}];
    assert.throws(() => check(api, 'old', download, 'cyberpunk2077'), /NATIVE_REFERENCE_UNAVAILABLE/);
  });
test('maintained generated consumer invokes lifecycle and sticky stop; unknown source stays refused',
  { skip: !process.env.VORTEX_TRACKED_REFERENCE }, async () => {
    const { adaptTrackedIndex } = await import('./prepare-tracked-nexus.mjs'), input = fs.readFileSync(path.join(process.env.VORTEX_TRACKED_REFERENCE, 'index.reference.js'));
    assert.throws(() => adaptTrackedIndex(Buffer.concat([input, Buffer.from(' ')])), /REFERENCE_ENTRY_DRIFT/);
    const code = adaptTrackedIndex(input).toString(), f = lifecycleFixture('direct'), p = f.packages[0], handlers = new Map();
    class Canceled extends Error {} let nativeChecks = 0;
    const api = { onAsync: (name, fn) => handlers.set(name, fn) }, init = code.split('\n').filter(l => l.startsWith('downloadLifecycle=require(') || l.startsWith('stopBoundary=require(')).join('\n');
    const modules = { './tracked-nexus-policy.cjs': require('./tracked-nexus-policy.cjs'), './settlement.cjs': require('./tracked-nexus-settlement.cjs') };
    const initialized = new Function('require', 'initial', 'baseline', 'api', 'guard', 'save', 'util',
      'let downloadLifecycle,stopBoundary;'+init+';return {downloadLifecycle,stopBoundary};')(
      name => modules[name], { persistent: { downloads: { files: f.beforeDownloads } } }, { health: f.scope, packages: f.packages }, api, () => {}, () => {}, { ProcessCanceled: Canceled });
    const callback = code.split('\n').find(l => l.startsWith(" api.onAsync('will-install-mod'"));
    const run = new Function('api', 'stopBoundary', 'baseline', 'currentPackage', 'downloadId', 'must', 'guard', 'checkedDownload', 'nexusIdentity', 'validateNativePrevious', 'downloadLifecycle',
      "let active=true,phase='install',fatal,hookSeen=false,deployHeld=false;"+callback+'\n'+code.split('\n').find(l => l.startsWith(" api.onAsync('will-deploy'"))+";return ()=>{active=false;phase='failed';};")(api, initialized.stopBoundary, { health: f.scope }, p, p.requiredDownloadId,
      (v,c) => { if (!v) throw Error(c); }, () => {}, () => {}, () => {}, async () => { nativeChecks++; return p.nativeSelectorInputs; }, initialized.downloadLifecycle);
    const invalid = f.info(p, f.beforeDownloads[p.requiredDownloadId]); invalid.profileId = 'wrong';
    await assert.rejects(handlers.get('will-install-mod')(f.scope.gameId, p.requiredDownloadId, p.expectedModId, invalid), Canceled);
    assert.equal(nativeChecks, 1);
    await assert.rejects(handlers.get('will-install-mod')(f.scope.gameId, p.requiredDownloadId, p.expectedModId, f.info(p, f.beforeDownloads[p.requiredDownloadId])), Canceled);
    run(); // Model the real outer catch unwinding its active scope.
    assert.throws(() => handlers.get('will-deploy')(f.scope.profileId), Canceled);
    await assert.rejects(handlers.get('will-install-mod')(f.scope.gameId, p.requiredDownloadId, p.expectedModId, f.info(p, f.beforeDownloads[p.requiredDownloadId])), Canceled);
    assert.equal(nativeChecks, 1); assert(initialized.stopBoundary.observation().held);
    assert(!code.includes('return new Promise(()=>{});'));
  });
test('pinned native tag actions and reducers reach WILL before installed marker, with exact preservation',
  { skip: !process.env.VORTEX_NATIVE_APP_ASAR || !process.env.VORTEX_TYPESCRIPT }, () => {
    const compilerBytes=fs.readFileSync(process.env.VORTEX_TYPESCRIPT);
    assert.equal(sha(compilerBytes),'3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
    const ts=require(process.env.VORTEX_TYPESCRIPT), bytes=fs.readFileSync(process.env.VORTEX_NATIVE_APP_ASAR);
    assert.equal(sha(bytes),'ba2d8017558beabdd804aeaec182c0b949b2ce425b924e38c4807c8c29023060');
    const hdr=JSON.parse(bytes.subarray(16,16+bytes.readUInt32LE(12))), e=hdr.files['renderer.js.map'];
    const off=8+bytes.readUInt32LE(4)+Number(e.offset), map=JSON.parse(bytes.subarray(off,off+e.size));
    function source(suffix){const ids=map.sources.flatMap((s,i)=>s.endsWith(suffix)?[i]:[]);assert.equal(ids.length,1);return ts.createSourceFile(suffix,map.sourcesContent[ids[0]],ts.ScriptTarget.Latest,true);}
    function find(ast,p){const hits=[];function walk(n){if(p(n))hits.push(n);ts.forEachChild(n,walk);}walk(ast);assert.equal(hits.length,1);return hits[0];}
    function fn(suffix,name){const ast=source(suffix);return find(ast,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast).replace(/^export /,'');}
    const transpile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
    function reducer(name){const ast=source('/src/extensions/download_management/reducers/state.ts');const text=find(ast,n=>ts.isPropertyAssignment(n)&&n.name.getText(ast).includes('action.'+name+' as any')).initializer.getText(ast);return new Function('setSafe',transpile('const run='+text)+';return run')(setSafe);}
    const setSafe=new Function(transpile(fn('/src/util/storeHelper.ts','setSafe'))+';return setSafe')();
    const tags=new Function(transpile(fn('/src/extensions/mod_management/util/testModReference.ts','downloadReferenceTags'))+';return downloadReferenceTags')();
    const append=new Function('downloadReferenceTags','setDownloadModInfo',transpile(fn('/src/extensions/download_management/util/referenceTags.ts','appendReferenceTagActions'))+';return appendReferenceTagActions')(tags,(id,key,value)=>({id,key,value}));
    const meta=reducer('setDownloadModInfo'), installed=reducer('setDownloadInstalled');
    const manager=source('/src/extensions/mod_management/InstallManager.ts');
    const appendAt=manager.text.indexOf('appendReferenceTagActions(downloadId, downloads[downloadId], dep.reference.tag)');
    assert(appendAt>0&&manager.text.indexOf('this.queueInstallation(',appendAt)>appendAt);
    find(manager,n=>ts.isAwaitExpression(n)&&n.expression.getText(manager).startsWith('api.emitAndAwait(')&&n.expression.arguments?.[0]?.text==='will-install-mod');
    const {createDownloadLifecycle}=require('./tracked-nexus-policy.cjs');
    for(const preTagged of [false,true]){
      const f=lifecycleFixture('collection',preTagged), p=f.packages[0], lifecycle=createDownloadLifecycle(f.scope);
      let state={files:structuredClone(f.beforeDownloads)};
      for(const action of append(p.requiredDownloadId,state.files[p.requiredDownloadId],p.sourceTag))state=meta(state,action);
      lifecycle.check(state.files,{ownResumeObserved:true,sessionBound:true});
      lifecycle.will(p.requiredDownloadId,f.info(p,state.files[p.requiredDownloadId]),p.nativeSelectorInputs);
      const queued=structuredClone(state.files);
      state.files[p.requiredDownloadId]=structuredClone(f.beforeDownloads[p.requiredDownloadId]);
      if(!preTagged)assert.throws(()=>lifecycle.check(state.files,{ownResumeObserved:true,sessionBound:true}),/UNREVIEWED/);
      else lifecycle.check(state.files,{ownResumeObserved:true,sessionBound:true});
      state={files:queued};state=installed(state,{id:p.requiredDownloadId,gameId:f.scope.gameId,modId:p.expectedModId});
      lifecycle.check(state.files,{ownResumeObserved:true,sessionBound:true});
      state.files[p.requiredDownloadId].modInfo.unknown='refuse';
      assert.throws(()=>lifecycle.check(state.files,{ownResumeObserved:true,sessionBound:true}),/UNREVIEWED/);
    }
  });
