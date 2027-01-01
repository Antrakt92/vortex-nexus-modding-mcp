#!/usr/bin/env node
// Independent, post-shutdown disk/receipt check. Does not contact or alter Vortex.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import paths from './paths.cjs';
import ownZip from './own-zip.cjs';
import receipts from './receipts.cjs';
import { validInstallDiagnostics } from './install-diagnostics.cjs';
import { assertOrdinaryModSnapshot, assertPauseRound, hasGracefulFixtureClose, observeOrdinaryHold,
  ordinaryProcessesPreserved, pinOrdinaryFile, residentFixtureSource, verifyOwnerSwitch, verifyTrackedBatch,
  verifyTrackedRemainder, verifyTrackedFixtureDisk } from './native-fixture-snapshot.mjs';
const base = path.join(paths.workspace, 'local-state/vortex-agent-native-fixture');
const [fixturePath, mode, ...extra] = process.argv.slice(2);
assert.ok(fixturePath && !extra.length && (mode === undefined || mode === '--check-only'),
  'Usage: native-fixture-verify.mjs <fixture-root> [--check-only]');
const root = path.resolve(fixturePath);
const rel = path.relative(base, root);
assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'Root outside fixture');
const read = name => JSON.parse(fs.readFileSync(path.join(root, name)));
const hash = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const input = read('prepared.json'), receipt = read('native-receipt.json'), result = read('runner-result.json');
if (input.runtimeVersion) {
  assert.equal(eventVersion(receipt), input.runtimeVersion);
  assert.equal(input.runtimeSourceSha256, hash(path.join(paths.build, 'plugin/vortex-agent/index.js')));
}
function eventVersion(value) { return value.events.find(item => item.phase === 'authenticated-native-health')?.health?.extensionVersion; }
assert.equal(receipt.status, 'passed'); assert.equal(result.fixtureExited, true); assert.deepEqual(result.remainingFixturePids, []);
if (result.ordinaryMode === 'isolated-only') {
  assert.equal(result.ordinaryUnchanged, undefined);
  assert.equal(result.ordinaryManifestSha256, undefined);
  assert.equal(result.processInventoryPreserved, true);
} else assert.equal(result.ordinaryUnchanged, true);
assert.equal(result.fixtureProcessRecordError, undefined, 'Expected a recorded fixture process');
assert.deepEqual(result.fixtureTerminal, { event: 'exit', code: 0, signal: null }, 'Expected a clean fixture exit');
assert.ok(hasGracefulFixtureClose(receipt), 'Expected a graceful fixture close request');
const event = phase => { const found = receipt.events.filter(e => e.phase === phase); assert.equal(found.length, 1, phase); return found[0]; };
const stock212 = input.hostVersion === '2.12.0';
const isolated = result.ordinaryMode === 'isolated-only';
const cleanup=input.cleanupBatchProbe===true;
const trackedRar5 = input.trackedRar5Probe === true;
const trackedBatch = input.trackedBatchProbe === true;
const trackedRemainder = input.trackedRemainderProbe === true;
const trackedSwitch = input.trackedSwitchProbe === true;
const ownerSwitch = input.ownerSwitchProbe === true || trackedSwitch;
assert.equal([input.trackedZipProbe === true, trackedRar5, trackedBatch, trackedRemainder,
  input.ownerSwitchProbe === true, trackedSwitch, cleanup]
  .filter(Boolean).length, Number(isolated));
if (isolated) {
  assert.ok(stock212 && input.installRoute === 'mcp-local-archive' && input.installedReadbackRequired === true);
  assert.equal(input.root, root); assert.equal(result.root, root);
  assert.match(input.runId, /^native_\d{17}$/); assert.equal(input.runId, rel);
  assert.equal(input.game, path.join(root, 'game'));
  assert.equal(input.stage, path.join(root, 'staging'));
  assert.equal(input.downloads, path.join(root, 'downloads/cyberpunk2077'));
  assert.equal(input.adapterReceipts, path.join(root, 'local-state/vortex-agent-build/receipts'));
  assert.equal(input.archive, path.join(root, 'inbox/native-agent-synthetic.zip'));
  assert.ok(Boolean(input.downloadRetirementProbe)===cleanup && !input.wizardProbe && !input.nativeDialogProbe
    && !input.inputLoaderProbe && !input.ownLocalPlan && !input.candidateAssessment);
  assert.equal(event('authenticated-native-health').listenerPort, 3702);
}
const reviewedModernStock = stock212 || input.hostVersion === '2.11.0';
const namedArchiveOrder = reviewedModernStock || input.hostVersion === '2.10.1';
const expectedOrder = namedArchiveOrder
  ? [input.payloadPath, ...(input.planPackages || []).map(item => item.payloadPath)].map(file => path.basename(file)).sort()
  : [];
function checkLoadOrderBarrier(barrier) {
  assert.equal(barrier.loadOrderCompletionObserved, true);
  if (namedArchiveOrder) {
    assert.deepEqual(barrier.namedLoadOrders.map(({ id, entries }) => ({ id, entries })), [
      { id: 'cyberpunk2077-archive', entries: expectedOrder }, { id: 'cyberpunk2077-redmod', entries: [] },
    ]);
    for (const order of barrier.namedLoadOrders) {
      assert.equal(typeof order.validationRequired, 'boolean');
      assert.equal(typeof order.validationObserved, 'boolean');
      if (order.validationRequired) assert.equal(order.validationObserved, true);
    }
    assert.deepEqual(barrier.sourceBlobs, {
      profiles: stock212 ? '938dee701269dfa8adffb6e3e13d8e719c419329'
      : reviewedModernStock ? '8093d79474e8dafdfdd66c3e52a9588b1b8ee624' : '6e8ba559e24efe4522019f41211469336f5e39fc',
      installManager: stock212 ? '3b1f0ed14ac1f5b3709e991c801566e59c0638dd'
      : reviewedModernStock ? 'e4f9054700ed02e6d344489d958092ce0212f74a' : '41889630b3ebc826e3ef8e3847bc6706bee9fa48',
      activity: '250cf30f897938ed1705cfec654b3b6b4f79d598',
      loadOrder: '493e510f653e5736de484e143dde7e57fd77a18e', loadOrderAction: '7ab7ff28037ab6a143cb783f8ede85145f617854',
      namedLoadOrderReducer: stock212 ? '631c2daa4e96f6080fdfe79576ebaf0505906e68' : '02675b153879c7cc809dcb3f59fe36c6b4cefeb5',
      validationAction: '3546403b98078e3e8904c1c99a6ddc4b04a04603',
      reduxWatcher: '5bde67b43af3c10ca70297129539e5ba1819cb8b',
    });
  } else {
    assert.deepEqual(barrier.sourceBlobs, { profiles: '4b4cddc08c29f5fa2d78b0e7f59ebea8dc3380c1',
      installManager: '6f847f3f878a0f8a8082b827d8b2bc4ebbcbe221', activity: '250cf30f897938ed1705cfec654b3b6b4f79d598',
      loadOrder: '8f3044cc73c8d97629da3f4f304382eb7fe71149', loadOrderAction: 'b8f88de149399ed01d346ae8e6b4788438078f30' });
  }
}
const install = event('native-install-only'), deploy = event('independent-disk-deployment-proof'), rollback = event('independent-rollback-proof');
if (input.installedReadbackRequired === true) {
  assert.equal(hash(path.join(root, 'userdata/plugins/native-agent-fixture/index.js')), input.fixtureWorkerSha256);
  const readback = event('authenticated-installed-readback');
  const health = event('authenticated-native-health').health;
  assert.deepEqual(readback.reads, ['list_profiles', 'list_mods', 'list_downloads', 'read_mod_lifecycle', 'read_mod_record_fingerprints']);
  assert.equal(readback.gameId, health.gameId); assert.equal(readback.profileId, health.profileId);
  assert.equal(readback.modId, install.modId); assert.equal(readback.downloadId, install.downloadId);
  assert.equal(readback.enabled, false);
  assert.ok(receipt.events.indexOf(install) < receipt.events.indexOf(readback));
  assert.ok(receipt.events.indexOf(readback) < receipt.events.indexOf(event('set_mods_enabled_enable')));
}
assert.equal(deploy.manifest.files.length, 1);
assert.equal(deploy.manifest.files[0].source, install.installationPath);
assert.equal(deploy.manifest.deploymentMethod, 'hardlink_activator');
assert.equal(deploy.game.filesystemId, deploy.staging.filesystemId); assert.ok(deploy.game.links >= 2);
assert.equal(deploy.game.sha256, input.payloadSha256); assert.equal(deploy.backup.sha256, input.sentinelSha256);
assert.equal(rollback.original.filesystemId, install.original.filesystemId, 'Original file identity restored');
assert.equal(hash(rollback.original.path), input.sentinelSha256); assert.equal(hash(rollback.staging.path), input.payloadSha256);
assert.equal(fs.existsSync(rollback.original.path + '.vortex_backup'), false); assert.equal(rollback.enabled, false);
assert.equal(rollback.manifest.files.length, 0);
const completionSuffixes = [...(input.installRoute === 'mcp-local-archive' ? ['install'] : []), 'enable', 'deploy', 'disable', 'restore'];
for (const suffix of completionSuffixes) {
  const completion = read(`local-state/vortex-agent-build/receipts/${input.runId}_${suffix}.completion.json`);
  assert.equal(completion.operationCompleted, true);
  assert.equal(completion.diskDeploymentVerified, false);
  if (['1.0.4', '1.1.0'].includes(input.runtimeVersion)) { assert.equal(completion.receiptVersion, 2); assert.equal(completion.requestId, `${input.runId}_${suffix}`); }
  if (suffix === 'install') {
    const attempt = read(`local-state/vortex-agent-build/receipts/${input.runId}_install.attempt.json`);
    assert.equal(receipts.validAttempt(attempt), true);
    assert.equal(receipts.validCompletion(completion, attempt), true);
    assert.equal(completion.modId, install.modId); assert.equal(completion.downloadId, install.downloadId);
    assert.equal(completion.archiveSha256Verified, true); assert.equal(completion.installedRecordVerified, true);
    assert.equal(completion.enabled, false); assert.equal(completion.payloadFilesVerified, 1);
    const observation = event('mcp-local-install-diagnostics');
    const completed = event('mcp-local-install-completed').result;
    const sidecar = read(`local-state/vortex-agent-build/receipts/${input.runId}_install.diagnostics.json`);
    assert.deepEqual(Object.keys(sidecar).sort(), ['attemptAt', 'diagnostics', 'operation', 'requestId', 'schema']);
    assert.equal(sidecar.schema, 'install-diagnostic-record/1');
    assert.equal(sidecar.operation, attempt.operation); assert.equal(sidecar.requestId, attempt.requestId);
    assert.equal(sidecar.attemptAt, attempt.at);
    assert.equal(observation.requestId, attempt.requestId); assert.equal(completed.requestId, attempt.requestId);
    assert.ok(Array.isArray(observation.samples) && observation.samples.length > 0 && observation.samples.length <= 90);
    assert.ok(observation.samples.some(sample => sample.source === 'live' && sample.diagnostics), 'Live installation diagnostics were never observed');
    for (const sample of observation.samples) {
      assert.deepEqual(Object.keys(sample).sort(), ['attemptAt', 'diagnostics', 'source']);
      assert.ok(['unavailable', 'live', 'retained'].includes(sample.source));
      if (sample.diagnostics) {
        assert.equal(validInstallDiagnostics(sample.diagnostics), true);
        assert.equal(sample.attemptAt, attempt.at);
        assert.notEqual(sample.source, 'unavailable');
      } else assert.equal(sample.source, 'unavailable');
    }
    assert.deepEqual(Object.keys(observation.retained).sort(), ['attemptAt', 'diagnostics', 'source']);
    assert.equal(observation.retained.source, 'retained'); assert.equal(observation.retained.attemptAt, attempt.at);
    const final = sidecar.diagnostics;
    assert.equal(validInstallDiagnostics(final), true);
    assert.equal(final.state, 'completed'); assert.equal(final.phase, 'finalizing_receipt');
    assert.equal(final.reason, 'none'); assert.equal(final.waitReason, 'none');
    assert.equal(final.effectsMayHaveOccurred, true); assert.equal(final.nativeMayContinue, false);
    assert.ok(Object.values(final.metrics).every(metric => metric.calls >= 1));
    assert.equal(final.metrics.archive_proof.calls, 2);
    for (const metric of ['native_import', 'import_settle', 'native_install', 'staged_proof', 'receipt_commit']) assert.equal(final.metrics[metric].calls, 1);
    assert.deepEqual(final, completed.installDiagnostics); assert.deepEqual(final, observation.retained.diagnostics);
  }
}
assert.equal(fs.existsSync(path.join(root, 'local-state/vortex-agent-build/receipts/unresolved.json')), false);
assert.equal(fs.existsSync(path.join(root, 'local-state/vortex-agent-build/receipts/mutation.lock')), false);
assert.equal(hash(input.archive), input.archiveSha256);
const archiveEvents = receipt.events.filter(e => ['native-local-archive-finished', 'native-import-finished'].includes(e.phase));
assert.equal(archiveEvents.length, 1, 'Exactly one archive acquisition proof');
const imported = archiveEvents[0].archive;
assert.equal(hash(imported.path), input.archiveSha256); assert.equal(fs.statSync(imported.path).size, input.archiveSize);
const zip = fs.readFileSync(imported.path);
assert.equal(zip.readUInt32LE(0), 0x04034b50); assert.equal(zip.readUInt16LE(8), 0);
const size = zip.readUInt32LE(18), nameSize = zip.readUInt16LE(26), extraSize = zip.readUInt16LE(28);
assert.equal(zip.subarray(30, 30 + nameSize).toString(), input.payloadPath);
const bytes = zip.subarray(30 + nameSize + extraSize, 30 + nameSize + extraSize + size);
let crc = 0xffffffff;
for (const b of bytes) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
assert.equal((crc ^ 0xffffffff) >>> 0, zip.readUInt32LE(14), 'ZIP CRC');
assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), input.payloadSha256);
const retirementSibling = input.downloadRetirementProbe ? 1 : 0;
assert.equal(rollback.trackedDownloads, (input.installRoute === 'local-archive' ? 0 : 1) + retirementSibling + (input.devProbe?.length??0));
if(cleanup){
  const {timings}=event('dev-retired');
  assert.equal(timings.length,2);
  assert.equal(input.devProbe.length,4);
  const names=input.devProbe.map((_,i)=>'Clean-Inventory-Fixture-DEV-LOCAL-'+i);
  assert.deepEqual(timings.flatMap(t=>t.completed.modIds??[t.completed.modId]),names);
  for(const [i,name] of names.entries()){
    assert.equal(hash(path.join(input.downloads,name+'.zip')),input.devProbe[i].sha256);
    assert.equal(fs.existsSync(path.join(input.stage,name)),false);
  }
  assert.ok(timings.every(t=>t.completed.protectedStatePreserved));
}
assert.equal(rollback.installedMods, (input.withExistingMod ? 2 : 1) + retirementSibling);
if (input.withExistingMod) {
  assert.equal(input.installRoute, 'mcp-local-archive');
  const project = value => Object.fromEntries(['modId', 'mod', 'profileFlags', 'staged'].map(key => [key, value[key]]));
  const baseline = project(event('existing-mod-baseline'));
  const settled = event('existing-mod-baseline-settled');
  assert.equal(settled.modId, baseline.modId); assert.equal(settled.didInstall, true);
  assert.equal(settled.enabled, false); assert.equal(settled.modSize, baseline.staged.size);
  assert.equal(baseline.mod.attributes.modSize, baseline.staged.size);
  assert.equal(baseline.profileFlags['native-agent-fixture'][baseline.modId], false);
  assert.deepEqual(project(event('existing-mod-preserved-after-install')), baseline);
  assert.deepEqual(project(event('existing-mod-preserved-after-rollback')), baseline);
  assert.equal(baseline.modId, 'native-agent-existing');
  assert.equal(baseline.mod.state, 'installed');
  assert.ok(Object.entries(baseline.profileFlags).every(([profile, flags]) =>
    input.ownLocalPlan && profile === 'native-agent-plan-second' ? flags[baseline.modId] === true : flags[baseline.modId] !== true));
  assert.equal(hash(input.existingMod.archivePath), input.existingMod.archiveSha256);
  assert.equal(fs.statSync(input.existingMod.archivePath).size, input.existingMod.archiveSize);
  assert.equal(hash(baseline.staged.path), input.existingMod.payloadSha256);
  const staged = fs.statSync(baseline.staged.path, { bigint: true });
  assert.equal(`${staged.dev}:${staged.ino}`, baseline.staged.filesystemId);
  assert.equal(fs.existsSync(path.join(input.game, input.existingMod.payloadPath)), false);
  const collision = event('same-archive-collision-refused');
  assert.equal(collision.installedMods, 2); assert.equal(collision.unresolved, false);
  const attempt = read(`local-state/vortex-agent-build/receipts/${input.runId}_collision.attempt.json`);
  const failed = read(`local-state/vortex-agent-build/receipts/${input.runId}_collision.failed.json`);
  assert.equal(receipts.validAttempt(attempt), true); assert.equal(receipts.validFailure(failed, attempt), true);
  assert.deepEqual(collision.failed, failed); assert.deepEqual(project(collision.existing), baseline);
  assert.equal(failed.effectsMayHaveOccurred, false); assert.equal(failed.inspectBeforeRetry, false);
  assert.equal(failed.errorCode, 'LOCAL_ARCHIVE_MOD_COLLISION');
  assert.equal(fs.existsSync(path.join(input.adapterReceipts, input.runId + '_collision.completion.json')), false);
}
if (input.candidateAssessment) {
  assert.equal(input.installRoute, 'mcp-local-archive'); assert.equal(input.withExistingMod, true);
  const setup = event('candidate-assessment-fixture-setup'), finished = event('candidate-assessment-fixture-finished');
  assert.equal(setup.metadataRecordsOnly, true); assert.equal(setup.payloadVerified, false);
  assert.equal(finished.metadataRecordsOnly, true); assert.equal(finished.noAdditionalDeployment, true);
  assert.equal(setup.fixtureWorkerSha256, input.fixtureWorkerSha256);
  assert.equal(setup.candidateAssessmentSourceSha256, input.candidateAssessmentSourceSha256);
  assert.equal(hash(path.join(root, 'userdata/plugins/native-agent-fixture/index.js')), input.fixtureWorkerSha256);
  assert.equal(hash(new URL('./installed-candidate-assessment.cjs', import.meta.url)), input.candidateAssessmentSourceSha256);
  const provenance = JSON.parse(fs.readFileSync(path.join(paths.build, 'plugin/vortex-agent/provenance.json')));
  assert.equal(provenance.sources['installed-candidate-assessment.cjs'], input.candidateAssessmentSourceSha256);
  assert.equal(provenance.pluginSha256, input.runtimeSourceSha256);
  assert.equal(hash(path.join(root, 'userdata/plugins/native-agent-fixture/runtime.cjs')), input.runtimeSourceSha256);
  assert.equal(setup.records.length, 9); assert.deepEqual(finished.records, setup.records);
  assert.deepEqual(finished.preserved, setup.preserved);
  assert.deepEqual(finished.secondProfile, { ...setup.secondProfile, pendingRemove: true });
  assert.equal(setup.secondProfile.modState['native-assessment-old-vanilla'].enabled, true);
  assert.equal(setup.secondProfile.pendingRemove, false);
  for (const [phase, expected] of [['candidate-assessment-setup-profile-settled', 2], ['candidate-assessment-pending-profile-settled', 0]]) {
    const barrier = event(phase);
    assert.equal(barrier.profileId, setup.secondProfileId); assert.equal(barrier.activeProfileId, 'native-agent-fixture');
    assert.equal(barrier.starts, expected); assert.equal(barrier.stops, expected);
    checkLoadOrderBarrier(barrier);
    assert.equal(barrier.emptyLoadOrderObserved, expectedOrder.length === 0);
    assert.equal(barrier.loadOrderHash, crypto.createHash('sha256').update(JSON.stringify(expectedOrder)).digest('hex'));
  }
  assert.equal(setup.preserved.nativeMod.id, install.modId);
  assert.equal(setup.preserved.existingMod.id, 'native-agent-existing');
  assert.equal(setup.preserved.targetProfile.modState[install.modId].enabled, false);
  assert.equal(setup.preserved.targetProfile.modState['native-agent-existing'].enabled, false);
  assert.deepEqual(setup.preserved.original, rollback.original); assert.deepEqual(setup.preserved.staging, rollback.staging);
  const baselineExisting = event('existing-mod-preserved-after-rollback');
  assert.deepEqual(setup.preserved.existingMod, baselineExisting.mod);
  assert.deepEqual(setup.preserved.existingStaging, baselineExisting.staged);
  for (const record of setup.records) assert.equal(fs.existsSync(path.join(input.stage, record.installationPath)), false,
    'Metadata fixture must not masquerade as installed disk payload');
  const rows = {};
  for (const name of ['vanilla', 'local-collection', 'exact-conflict', 'choices', 'ignored', 'pending-profile']) {
    const observed = event('candidate-assessment-' + name), value = observed.result;
    assert.equal(observed.before, observed.after); assert.match(observed.before, /^[a-f0-9]{64}$/);
    assert.equal(observed.dispatches, 0); assert.equal(observed.nativeEffects, 0);
    assert.equal(observed.args.gameId, 'cyberpunk2077'); assert.equal(observed.args.profileId, 'native-agent-fixture');
    const local = name === 'local-collection';
    assert.equal(observed.args.collectionModId, local ? setup.localCollectionId : setup.collectionModId);
    assert.equal(observed.args.expectedRevisionId, local ? undefined : 900002);
    assert.equal(value.schema, 'installed-candidate-assessment/1'); assert.equal(value.protocol, 'vortex-agent/1');
    assert.equal(value.gameId, observed.args.gameId); assert.equal(value.profileId, observed.args.profileId);
    assert.equal(value.collection.modId, observed.args.collectionModId);
    assert.equal(value.collection.revisionId, local ? null : 900002);
    assert.equal(value.collection.collectionId, local ? null : 900001);
    assert.equal(value.metadataOnly, true); assert.equal(value.effectsAllowed, false);
    assert.equal(value.migrationReady, false); assert.equal(value.diskDeploymentVerified, false);
    assert.ok(value.counts.matcherChecks > 0); assert.equal(value.comparisons.length, 1);
    const row = rows[name] = value.comparisons[0];
    assert.equal(row.oldModId, observed.args.comparisons[0].oldModId);
    assert.equal(row.candidateModId, observed.args.comparisons[0].candidateModId);
    assert.match(row.fingerprint, /^[a-f0-9]{64}$/); assert.match(row.selectedRule.ruleIdHash, /^[a-f0-9]{64}$/);
    assert.match(row.selectedRule.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(value).includes('"ruleId":'), false);
  }
  assert.equal(rows.vanilla.status, 'compatible_installed_variant'); assert.deepEqual(rows.vanilla.reasons, []);
  assert.ok(rows.vanilla.profiles.old.some(p => p.id === setup.secondProfileId && p.enabled && !p.pendingRemove));
  assert.ok(rows.vanilla.archiveReferences.old.some(r => r.modId === 'native-assessment-old-vanilla'));
  assert.ok(rows.vanilla.archiveReferences.candidate.some(r => r.modId === 'native-assessment-candidate-vanilla'));
  assert.equal(rows['exact-conflict'].status, 'conflict'); assert.ok(rows['exact-conflict'].reasons.includes('CANDIDATE_IDENTITY_CONFLICT'));
  assert.ok(['conflict', 'insufficient_evidence'].includes(rows.choices.status));
  assert.ok(rows.choices.reasons.includes('CUSTOMIZATIONS_REVIEW_REQUIRED'));
  assert.ok(rows.choices.incomingRequires.some(r => r.oldInstallSpecMatches === true && r.installSpecMatches === false));
  assert.equal(rows.ignored.status, 'insufficient_evidence'); assert.ok(rows.ignored.reasons.includes('IGNORED_REQUIREMENT_REVIEW_REQUIRED'));
  assert.equal(rows['pending-profile'].status, 'insufficient_evidence'); assert.ok(rows['pending-profile'].reasons.includes('PROFILE_PENDING_REMOVE'));
  assert.equal(rows['local-collection'].status, 'insufficient_evidence');
  assert.deepEqual(rows['local-collection'].reasons, rows['pending-profile'].reasons);
  assert.ok(rows['pending-profile'].profiles.old.some(p => p.id === setup.secondProfileId && p.pendingRemove));
  const setupIndex = receipt.events.indexOf(setup);
  assert.ok(setupIndex > receipt.events.indexOf(event('existing-mod-preserved-after-rollback')));
  assert.equal(receipt.events.slice(setupIndex).some(e => e.phase.startsWith('deploy_mods_')), false);
}
if (input.ownLocalPlan) {
  assert.equal(input.installRoute, 'mcp-local-archive'); assert.equal(input.withExistingMod, true);
  assert.equal(input.candidateAssessment, false); assert.equal(input.planPackages.length, 2);
  const preflight = event('own-local-plan-client-preflight'), intent = event('own-local-plan-intent');
  const completed = event('own-local-plan-completed'), deployed = event('own-local-plan-disk-deployment-proof');
  const restored = event('own-local-plan-rollback-proof');
  assert.equal(preflight.nativeEffects, false); assert.equal(preflight.entry, 'session.mjs');
  assert.deepEqual(preflight.sources, input.planClientSources); assert.deepEqual(intent.sources, input.planClientSources);
  assert.equal(preflight.fixtureWorkerSha256, input.fixtureWorkerSha256);
  assert.equal(hash(path.join(root, 'userdata/plugins/native-agent-fixture/index.js')), input.fixtureWorkerSha256);
  assert.ok(receipt.events.indexOf(preflight) < receipt.events.indexOf(event('existing-mod-baseline-settled')));
  assert.ok(receipt.events.indexOf(intent) > receipt.events.indexOf(event('existing-mod-preserved-after-rollback')));
  for (const [relative, pin] of Object.entries(input.planClientSources)) {
    assert.match(relative, /^[a-zA-Z0-9_.-]+\.(?:mjs|cjs|json)$/);
    const file = path.join(input.planClientRoot, relative), stat = fs.statSync(file, {bigint: true});
    assert.equal(hash(file), pin.sha256);
    assert.equal([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'), pin.generation);
  }
  assert.equal(completed.result.status, 'completed'); assert.equal(completed.result.planId, intent.planId);
  assert.deepEqual(event('own-local-plan-result').result, completed.result);
  assert.equal(completed.result.diskDeploymentVerified, false); assert.equal(completed.result.completed.length, 4);
  assert.deepEqual(completed.writes.map(item => item.operation), ['install_local_archive', 'install_local_archive', 'set_mods_enabled', 'deploy_mods']);
  const queue = [...intent.plan.steps, {operation: 'deploy_mods', ...intent.plan.deploy}];
  assert.deepEqual(completed.writes.map(item => item.requestId), queue.map(item => item.requestId));
  const journalRoot = path.join(root, 'plan-journals', intent.planId);
  const journal = JSON.parse(fs.readFileSync(path.join(journalRoot, 'plan.json')));
  assert.deepEqual(journal.plan, intent.plan); assert.equal(journal.planId, intent.planId);
  const names = fs.readdirSync(journalRoot).filter(n => n !== 'plan.json').sort();
  assert.deepEqual(names, Array.from({length: 9}, (_, i) => String(i + 1).padStart(6, '0') + '.json'));
  const journalEvents = names.map(name => JSON.parse(fs.readFileSync(path.join(journalRoot, name))));
  assert.deepEqual(journalEvents, completed.events);
  for (const [index, item] of queue.entries()) {
    const pending = journalEvents[index * 2], observed = journalEvents[index * 2 + 1];
    assert.equal(pending.kind, 'intent'); assert.equal(pending.index, index); assert.equal(pending.operation, item.operation);
    const {operation, ...args} = item;
    assert.deepEqual(pending.args, {...intent.plan.context, ...args});
    assert.equal(observed.kind, 'observed'); assert.equal(observed.index, index);
  }
  assert.equal(journalEvents[8].kind, 'terminal'); assert.equal(journalEvents[8].status, 'completed');
  assert.equal(journalEvents[8].code, null);
  for (const item of [...queue, {operation: 'set_mods_enabled', requestId: input.runId + '_plan_disable'},
    {operation: 'deploy_mods', requestId: input.runId + '_plan_restore'}]) {
    const attempt = read('local-state/vortex-agent-build/receipts/' + item.requestId + '.attempt.json');
    const completion = read('local-state/vortex-agent-build/receipts/' + item.requestId + '.completion.json');
    assert.equal(receipts.validAttempt(attempt), true); assert.equal(receipts.validCompletion(completion, attempt), true);
    assert.equal(attempt.operation, item.operation); assert.equal(completion.operationCompleted, true);
    assert.equal(completion.diskDeploymentVerified, false);
  }
  assert.equal(deployed.manifest.files.length, 2); assert.equal(deployed.manifest.deploymentMethod, 'hardlink_activator');
  assert.equal(restored.manifest.files.length, 0); assert.equal(restored.installedMods, 4); assert.equal(restored.trackedDownloads, 3);
  assert.equal(restored.sourceGenerationVerified, true); assert.deepEqual(restored.originals, intent.originals);
  assert.deepEqual(intent.originals.game, rollback.original); assert.deepEqual(intent.originals.staged, rollback.staging);
  const second = event('own-local-plan-second-profile-baseline');
  assert.equal(second.activeProfileId, 'native-agent-fixture'); assert.equal(second.loadOrderCompletionObserved, true);
  assert.equal(second.starts, 2); assert.equal(second.stops, 2);
  assert.equal(second.profile.id, 'native-agent-plan-second');
  assert.deepEqual(second.profile.modState, {'native-agent-existing': {enabled: true, enabledTime: 1}});
  assert.deepEqual(intent.originals.secondProfile, second.profile); assert.deepEqual(restored.originals.secondProfile, second.profile);
  assert.equal(event('existing-mod-baseline').profileFlags[second.profile.id]['native-agent-existing'], true);
  checkLoadOrderBarrier(second);
  assert.equal(completed.checkpoints.length, 2);
  const beforeActivation = event('own-local-plan-before-activation');
  assert.deepEqual(beforeActivation.disabledModIds, input.planPackages.map(item => item.modId));
  assert.equal(beforeActivation.allSentinelsPreserved, true); assert.equal(beforeActivation.installedCheckpoints, 2);
  assert.ok(receipt.events.indexOf(beforeActivation) > receipt.events.indexOf(event('own-local-plan-disabled-install-2')));
  for (const [index, item] of input.planPackages.entries()) {
    const disabled = event('own-local-plan-disabled-install-' + (index + 1));
    const proof = deployed.deployed[index], restoredItem = restored.restoredPackages[index];
    assert.deepEqual(completed.checkpoints[index], Object.fromEntries(Object.entries(disabled).filter(([key]) => !['at', 'phase'].includes(key))));
    assert.equal(disabled.modId, item.modId); assert.equal(disabled.enabled, false);
    assert.ok(disabled.flagProof.entryPresent === false && disabled.flagProof.enabledType === 'undefined' && disabled.flagProof.enabled === null
      || disabled.flagProof.entryPresent === true && disabled.flagProof.enabledType === 'boolean' && disabled.flagProof.enabled === false);
    assert.equal(hash(item.archivePath), item.archiveSha256); assert.equal(fs.statSync(item.archivePath).size, item.archiveSize);
    assert.equal(hash(disabled.imported.path), item.archiveSha256); assert.equal(disabled.imported.size, item.archiveSize);
    const archive = fs.readFileSync(disabled.imported.path);
    assert.equal(archive.readUInt32LE(0), 0x04034b50); assert.equal(archive.readUInt16LE(8), 0);
    const size = archive.readUInt32LE(18), nameSize = archive.readUInt16LE(26), extraSize = archive.readUInt16LE(28);
    assert.equal(archive.subarray(30, 30 + nameSize).toString(), item.payloadPath);
    const payload = archive.subarray(30 + nameSize + extraSize, 30 + nameSize + extraSize + size);
    let crc = 0xffffffff;
    for (const byte of payload) { crc ^= byte; for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    assert.equal((crc ^ 0xffffffff) >>> 0, archive.readUInt32LE(14));
    assert.equal(crypto.createHash('sha256').update(payload).digest('hex'), item.payloadSha256);
    assert.equal(disabled.installed.sha256, item.payloadSha256); assert.equal(disabled.original.sha256, item.sentinelSha256);
    assert.deepEqual(disabled.original, intent.packages[index].original);
    assert.equal(proof.modId, item.modId); assert.equal(proof.game.sha256, item.payloadSha256);
    assert.equal(proof.game.filesystemId, proof.installed.filesystemId); assert.ok(proof.game.links >= 2);
    assert.equal(proof.backup.sha256, item.sentinelSha256); assert.equal(proof.backup.filesystemId, disabled.original.filesystemId);
    const owner = deployed.manifest.files.find(file => file.relPath.replace(/\\/g, '/') === item.payloadPath);
    assert.equal(owner.source, item.modId);
    assert.equal(restoredItem.modId, item.modId); assert.equal(restoredItem.enabled, false);
    assert.deepEqual(restoredItem.original, disabled.original);
    assert.equal(hash(restoredItem.original.path), item.sentinelSha256); assert.equal(hash(restoredItem.installed.path), item.payloadSha256);
    const stat = fs.statSync(restoredItem.original.path, {bigint: true});
    assert.equal(`${stat.dev}:${stat.ino}`, disabled.original.filesystemId);
    const installedStat = fs.statSync(restoredItem.installed.path, {bigint: true});
    assert.equal(`${installedStat.dev}:${installedStat.ino}`, disabled.installed.filesystemId);
    assert.equal(fs.existsSync(restoredItem.original.path + '.vortex_backup'), false);
  }
}
const before = read('ordinary-before.json'), after = read('ordinary-after.json');
if (before.mode !== 'stopped' && before.mode !== 'isolated-only') {
  assertOrdinaryModSnapshot(before.mods,before.health,before.modGeneration);
  assertOrdinaryModSnapshot(after.mods,after.health,after.modGeneration);
  assert.deepEqual(before.modGeneration,after.modGeneration);
}
const fixtureProcess = read('process.json');
const fixturePids = [fixtureProcess.pid];
if (input.wizardProbe?.privateStage?.restart) fixturePids.push(result.restartResult?.pid);
assert.ok(fixturePids.every(pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff)
  && new Set(fixturePids).size === fixturePids.length, 'Expected distinct owned fixture PIDs');
if (result.fixturePid !== undefined) assert.equal(result.fixturePid, fixtureProcess.pid, 'Fixture PID evidence changed');
assert.equal(input.userData, path.join(root, 'userdata'), 'Fixture user data is outside the owned run');
assert.deepEqual(fixtureProcess.args, ['--user-data', input.userData, '--start-minimized']);
assert.deepEqual(fixtureProcess.ordinaryPids, before.processes.map(row => row.pid));
assert.ok(![...before.processes, ...after.processes].some(row => fixturePids.includes(row.pid)), 'Fixture PID aliases an ordinary process');
const fixtureExecutable = before.executable?.file ?? before.processes.find(row => !row.type)?.exe;
assert.equal(fixtureProcess.executable, fixtureExecutable, 'Fixture executable differs from the admitted host');
// Historical paired runs only recorded the first launch. New runs bind both before waiting for exit.
if (input.wizardProbe?.privateStage?.restartLaunchRequired || result.restartResult?.launchSHA256 !== undefined) {
  assert.equal(input.wizardProbe?.privateStage?.restart, true);
  const launch = read('restart-process.json');
  assert.equal(launch.pid, result.restartResult.pid, 'Restart PID evidence changed');
  assert.equal(launch.executable, fixtureExecutable);
  assert.deepEqual(launch.args, fixtureProcess.args);
  assert.deepEqual(launch.ordinaryPids, fixtureProcess.ordinaryPids);
  assert.equal(launch.planSHA256, hash(path.join(root, 'release-chain-plan.json')));
  assert.equal(result.restartResult.launchSHA256, hash(path.join(root, 'restart-process.json')));
}
if (input.hostVersion) {
  assert.ok(['2.9.1', '2.10.1', '2.11.0', '2.12.0'].includes(input.hostVersion));
  const reviewedPath = new URL('./stock-vortex-' + input.hostVersion + '-admission.json', import.meta.url);
  assert.equal(hash(reviewedPath), input.sourceAdmissionSHA256);
  const reviewed = JSON.parse(fs.readFileSync(reviewedPath, 'utf8'));
  assert.equal(reviewed.vortexVersion, input.hostVersion);
  if (reviewedModernStock) assert.equal(input.sourcePin, reviewed.provenance.vortexSourceCommit);
  assert.equal(input.appAsarSha256, reviewed.appAsarSha256);
  assert.equal(before.appAsar.sha256, input.appAsarSha256);
  if (reviewedModernStock) assert.equal(before.executable.sha256, reviewed.provenance.vortexExeSha256);
  if (isolated) {
    const support = reviewed.extensions.find(item => item.kind === 'user' && /^Cyberpunk 2077 Support for Vortex /.test(item.folder));
    assert.deepEqual(input.supportSources, support.files);
    for (const file of support.files) {
      assert.equal(input.supportHashes[file.path], file.sha256);
      assert.equal(hash(path.join(root, 'userdata/plugins', ownerSwitch || cleanup ? support.folder : 'fixture-cyberpunk-support', file.path)), file.sha256);
    }
    if (ownerSwitch || cleanup) {
      assert.equal(cleanup ? input.downloadRetirementSupportFolder : input.ownerSwitchSupportFolder, path.join(root, 'userdata/plugins', support.folder));
      assert.equal(fs.existsSync(path.join(root, 'userdata/plugins/native-agent-fixture/runtime.cjs')), false);
    } else {
      assert.equal(hash(path.join(root, 'userdata/plugins/native-agent-fixture/runtime.cjs')), input.runtimeSourceSha256);
      assert.equal(input.fixtureRuntimeSha256, input.runtimeSourceSha256);
    }
  }
  const readiness = event('authenticated-local-install-readiness').readiness;
  assert.equal(readiness.sourceAdmissionVerified, true);
  assert.equal(readiness.hostVersion, input.hostVersion);
  assert.equal(event('authenticated-collection-health').collectionHealth.collectionSession.present, false);
} else if (before.mode === 'stopped' && input.installRoute === 'mcp-local-archive') {
  assert.equal(event('authenticated-local-install-readiness').readiness.sourceAdmissionVerified, true);
  assert.equal(event('authenticated-collection-health').collectionHealth.collectionSession.present, false);
}
assert.equal(before.mode === 'isolated-only', isolated);
if (isolated) {
  assert.deepEqual(Object.keys(before).sort(), ['appAsar', 'executable', 'mode', 'processes']);
  assert.deepEqual(after, before);
  assert.ok(!before.processes.length || ordinaryProcessesPreserved(before.processes, after.processes));
  const exe = 'C:\\Program Files\\Vortex\\Vortex.exe';
  assert.equal(fixtureExecutable, exe);
  assert.deepEqual(pinOrdinaryFile(exe, 256 * 1024 * 1024), before.executable);
  assert.deepEqual(pinOrdinaryFile(path.join(path.dirname(exe), 'resources/app.asar'), 512 * 1024 * 1024), before.appAsar);
} else if (before.mode === 'stopped') {
  assert.equal(result.ordinaryMode, 'stopped');
  assert.equal(result.fixtureObserved, true);
  assert.equal(result.stoppedObservationFailure, undefined);
  assert.deepEqual(before.processes, []);
  assert.deepEqual(after, before);
  for (const pin of [before.executable, before.appAsar, before.manifest]) assert.equal(hash(pin.file), pin.sha256);
  assert.deepEqual(observeOrdinaryHold(before.hold.file), before.hold);
} else {
  assert.deepEqual(before.health, after.health); assert.deepEqual(before.profiles, after.profiles); assert.deepEqual(before.mods, after.mods);
  assert.equal(before.manifestSha256, after.manifestSha256);
  assert.equal(ordinaryProcessesPreserved(before.processes, after.processes), true, 'Ordinary process generations changed or unavailable');
  if (input.hostVersion) {
    assert.equal(before.processes.length, after.processes.length, 'Unexpected Vortex process remained');
    for (const key of ['executable', 'appAsar', 'manifest']) {
      assert.deepEqual(before[key], after[key]);
      assert.equal(hash(before[key].file), before[key].sha256);
    }
    assert.deepEqual(before.hold, after.hold);
    assert.deepEqual(observeOrdinaryHold(before.hold.file), before.hold);
  }
}
const log = fs.readFileSync(path.join(root, 'userdata/vortex.log'), 'utf8');
assert.match(log, /clean application end/);
const nativeDialogObserved = receipt.events.some(row => row.phase === 'authenticated-native-dialog-readiness');
const rendererActivity = receipt.events.filter(row => row.phase === 'required-wizard-renderer-activity');
if (rendererActivity.length) {
  assert.ok(input.wizardProbe);
  assert.deepEqual(rendererActivity.map(row => row.marker), ['installNow', 'done']);
  assert.ok(['snapshot', 'changed'].includes(rendererActivity[0].status));
  assert.equal(rendererActivity[1].status, 'changed');
  assert.ok(rendererActivity.every(row => row.nativeEffects === false));
}
let patchEvidence;
function verifyOwnedPatchProbe(probe, installed, fixtureFile) {
  const held = event('owned-native-patch-agent-refused');
  assert.equal(held.reason, 'COLLECTION_WIZARD_REQUIRED_BUNDLE_NOT_REVIEWED');
  const wizardIntent = event('owned-native-patch-install-intent');
  assert.equal(wizardIntent.modId, installed.modId); assert.equal(wizardIntent.archiveId, installed.archiveId);
  const proof = event('owned-native-patch-observed'), doneIntent = event('owned-native-patch-done-intent');
  assert.equal(proof.modId, installed.modId); assert.equal(proof.archiveId, installed.archiveId);
  assert.equal(doneIntent.sessionId, proof.sessionId); assert.equal(doneIntent.memberId, proof.memberId);
  assert.equal(doneIntent.modId, proof.modId);
  assert.ok(proof.memberId && proof.downloadId && proof.sessionId && proof.memberId !== proof.modId);
  const crcMismatch = probe.crcMismatch === true;
  if (probe.crcMismatch !== undefined) {
    assert.equal(proof.crcMismatch, crcMismatch);
    assert.deepEqual(proof.nativeEvents.map(row => row.event), ['did-install-mod', 'deploy-mods', 'collection-postprocess-complete']);
    const [memberEvent, deployEvent] = proof.nativeEvents;
    assert.equal(memberEvent.memberId, proof.memberId);
    assert.equal(memberEvent.downloadId, proof.downloadId);
    assert.equal(deployEvent.collectionPostprocessCall, true);
    let previous = Date.parse(wizardIntent.at);
    for (const row of proof.nativeEvents) {
      const at = Date.parse(row.at);
      assert.ok(at >= previous && at <= Date.parse(doneIntent.at));
      assert.equal(row.gameId, 'cyberpunk2077');
      assert.equal(row.sessionId, proof.sessionId);
      assert.equal(row.profileId, 'native-agent-fixture');
      assert.equal(row.rootModId, proof.modId);
      previous = at;
    }
  }
  assert.match(proof.installationPath, /^[A-Za-z0-9_.-]+$/);
  assert.ok(!['.', '..'].includes(proof.installationPath));
  const helperRoot = path.join(root, 'userdata', 'plugins', 'native-agent-fixture');
  const reviewed = read('local-state/vortex-agent-build/collection-wizard-reviewed-helpers-' + input.hostVersion + '.json');
  const helper = reviewed.helpers.find(row => row.folder === 'native-agent-fixture');
  for (const name of ['input.json', 'native-collection-patch-probe.cjs', 'collection-wizard-dom.cjs'])
    assert.equal(fixtureFile(path.join(helperRoot, name)), helper.files.find(file => file.path === name)?.sha256);
  assert.deepEqual(read('userdata/plugins/native-agent-fixture/input.json').wizardProbe, probe);

  const manifest = read('game/vortex.deployment.json');
  assert.equal(manifest.deploymentMethod, 'hardlink_activator');
  assert.equal(manifest.gameId, input.gameId ?? 'cyberpunk2077');
  assert.equal(path.relative(input.stage, manifest.stagingPath), '');
  assert.equal(path.relative(input.game, manifest.targetPath), '');
  const manifestMembers = manifest.files.filter(row => row.source === proof.installationPath);
  assert.ok(manifestMembers.every(row => probe.binaryPatchFiles.some(
    file => row.relPath.split(path.sep).join('/') === file.relativePath)));
  const fileProof = (file, observed) => {
    if (!observed) { assert.equal(fs.lstatSync(file, { throwIfNoEntry: false }), undefined); return null; }
    const fileSha = fixtureFile(file), stat = fs.statSync(file, { bigint: true });
    assert.deepEqual({ sha256: fileSha, size: Number(stat.size), id: [stat.dev, stat.ino].join(':'), links: Number(stat.nlink) },
      observed);
    return fileSha;
  };
  assert.deepEqual(probe.binaryPatchFiles.map(row => row.relativePath),
    ['alpha', 'beta'].map(name => 'archive/pc/mod/native_patch_' + name + '.archive'));
  for (const sample of [proof.stagedOriginal, proof.beforeNativeDeploy, proof.afterNativePostprocess,
    doneIntent.beforeDone, proof.firstAfterDoneAndPostprocess, proof.settled]) {
    assert.equal(sample.length, 2);
    for (const [index, reading] of sample.entries()) {
      assert.deepEqual(Object.keys(reading).sort(), ['deployed', 'staged']);
      const file = probe.binaryPatchFiles[index];
      for (const value of Object.values(reading)) {
        if (value === null) continue;
        assert.deepEqual(Object.keys(value).sort(), ['id', 'links', 'sha256', 'size']);
        assert.match(value.id, /^[0-9]+:[0-9]+$/);
        assert.ok(Number.isSafeInteger(value.links) && value.links > 0);
        assert.equal(value.size, file.sourceSize);
        assert.ok([file.sourceSha256, file.expectedSha256].includes(value.sha256));
      }
    }
  }
  const rows = [];
  for (const [index, file] of probe.binaryPatchFiles.entries()) {
    assert.equal(proof.stagedOriginal[index].staged.sha256, file.sourceSha256);
    assert.equal(proof.stagedOriginal[index].staged.size, file.sourceSize);
    assert.equal(proof.stagedOriginal[index].deployed, null);
    assert.notEqual(file.sourceSha256, file.expectedSha256);
    const ownerRoot = path.dirname(installed.recipe.path);
    assert.equal(fixtureFile(path.join(ownerRoot, file.patchPath)), file.patchSha256);
    assert.equal(fixtureFile(path.join(ownerRoot, 'bundled', 'native-required-patch.zip')), probe.memberArchiveSha256);
    const { staged, deployed } = proof.settled[index];
    const stagePath = path.join(root, 'staging', proof.installationPath, file.relativePath);
    const gamePath = path.join(root, 'game', file.relativePath);
    const shouldPatch = !crcMismatch || index === 0;
    assert.equal(file.expectPatched ?? true, shouldPatch);
    if (file.recipeCrc32 !== undefined) assert.equal(file.recipeCrc32 === file.sourceCrc32, shouldPatch);
    assert.equal(fileProof(stagePath, staged), shouldPatch ? file.expectedSha256 : file.sourceSha256);
    const gameSha = fileProof(gamePath, deployed);
    for (const target of [stagePath, gamePath])
      assert.equal(fs.lstatSync(target + '.patched', { throwIfNoEntry: false }), undefined);
    assert.ok(gameSha === null || [file.sourceSha256, file.expectedSha256].includes(gameSha));
    const matches = manifest.files.filter(row => row.relPath.split(path.sep).join('/') === file.relativePath);
    assert.equal(matches.length, deployed ? 1 : 0);
    if (deployed) {
      assert.equal(matches[0].source, proof.installationPath);
      assert.equal(matches[0].target, '');
    }
    const hardlinked = Boolean(deployed && staged.id === deployed.id && staged.links >= 2 && deployed.links >= 2);
    rows.push({ relativePath: file.relativePath, staged: shouldPatch ? 'expected' : 'original',
      deployed: gameSha === null ? 'absent' : gameSha === file.expectedSha256 ? 'expected' : 'original', hardlinked });
  }
  assert.deepEqual(proof.summary, rows);
  const deployedAndHardlinked = rows.every(file => file.deployed === 'expected' && file.hardlinked);
  assert.equal(proof.expectedHardlinksObserved, deployedAndHardlinked);
  assert.ok(!receipt.events.some(row => /^required-wizard-(install_now|done|finish_without_optionals)$/.test(row.phase)));
  if (crcMismatch) {
    const logFile = path.join(root, 'userdata', 'vortex.log');
    const logStat = fs.lstatSync(logFile);
    assert.ok(logStat.isFile() && !logStat.isSymbolicLink() && logStat.size <= 16 * 1024 * 1024);
    const skipped = fs.readFileSync(logFile, 'utf8').split(/\r?\n/)
      .filter(line => line.includes('patch not applied because reference CRC differs'));
    const [, beta] = probe.binaryPatchFiles;
    assert.equal(skipped.length, 1);
    const warning = JSON.parse(skipped[0].slice(skipped[0].indexOf('{')));
    assert.equal(warning.filePath.split(/[\\/]/).join('/'), beta.relativePath);
    assert.equal(warning.srcCRC, beta.sourceCrc32);
    const mixed = rows.every(file => file.staged === file.deployed && file.hardlinked);
    return { outcome: mixed ? 'crc_mismatch_kept_original' : 'crc_mismatch_detected_deployment_unverified', files: rows };
  }
  return { outcome: deployedAndHardlinked ? 'expected_bytes_deployed' : 'expected_staging_deployment_unverified', files: rows };
}
if (input.wizardProbe) {
  assert.equal(reviewedModernStock, true);
  const probe = input.wizardProbe;
  const fixtureFile = file => {
    const relative = path.relative(root, file);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    assert.equal(path.relative(file, fs.realpathSync(file)), '');
    return hash(file);
  };
  const sameRenderer = probe.privateStage?.sameRenderer !== undefined;
  const installed = sameRenderer ? null : event('required-wizard-root-installed');
  const idle = event('required-wizard-idle').readiness;
  assert.equal(idle.status, 'idle'); assert.equal(idle.sourceAdmitted, true);
  assert.equal(fixtureFile(probe.collectionPath), probe.sha256);
  if (installed) {
    assert.equal(fixtureFile(installed.imported.path), probe.sha256);
    assert.equal(fixtureFile(installed.recipe.path), probe.recipeSha256);
  }
  assert.equal(fixtureFile(path.join(root, 'game/bin/x64/Cyberpunk2077.exe')), probe.versionSha256);
  const adapter = path.join(root, 'userdata/plugins/vortex-agent/index.js');
  const original = fs.readFileSync(path.join(paths.build, 'plugin/vortex-agent/index.js'), 'utf8');
  assert.equal(fs.readFileSync(adapter, 'utf8'),residentFixtureSource(original,!!probe.privateStage?.lifecycle));
  assert.equal(fixtureFile(adapter), input.fixtureRuntimeSha256);
  const provenance = read('userdata/plugins/vortex-agent/provenance.json');
  assert.equal(provenance.pluginSha256, input.fixtureRuntimeSha256);

  if (sameRenderer && probe.privateStage.sameRenderer.stalePatch && !probe.privateStage.sameRenderer.patchVariant) {
    const privateProbe = probe.privateStage, {archivePath,stalePatch} = privateProbe.sameRenderer;
    const held = event('private-release-native-stale-patch-held');
    const prefix = 'local-state/vortex-agent-build/receipts/';
    const startRequestId = input.runId + '_same_renderer_start';
    const stageRequestId = input.runId + '_same_renderer_stage';
    const stageAttempt = read(prefix + stageRequestId + '.attempt.json');
    const stageCompletion = read(prefix + stageRequestId + '.completion.json');
    assert.ok(receipts.validCompletion(stageCompletion,stageAttempt));
    assert.equal(stageAttempt.operation,'stage_reviewed_collection');
    assert.equal(stageCompletion.modId,privateProbe.modId);
    assert.equal(stageCompletion.downloadId,held.rootDownloadId);
    assert.equal(stageCompletion.trackedReviewSHA256,privateProbe.trackedReviewSHA256);
    assert.equal(stageCompletion.enabled,false);
    assert.equal(held.rendererPid,receipt.rendererPid);
    assert.equal(held.stageRequestId,stageRequestId);
    assert.equal(held.startRequestId,startRequestId);
    assert.ok(!fs.readdirSync(path.join(root,prefix)).some(name => name.startsWith(startRequestId)));
    const directRequestId = input.runId + '_same_renderer_direct_refusal';
    assert.equal(held.directRequestId,directRequestId);
    const directAttempt = read(prefix + directRequestId + '.attempt.json');
    const directFailure = read(prefix + directRequestId + '.failed.json');
    assert.ok(receipts.validFailure(directFailure,directAttempt));
    assert.equal(directAttempt.operation,'start_reviewed_private_collection');
    assert.equal(directAttempt.parameters.stageRequestId,stageRequestId);
    assert.equal(directFailure.errorCode,'COLLECTION_WIZARD_PRIVATE_PATCH_TARGETS_HELD');
    assert.equal(directFailure.effectsMayHaveOccurred,false);
    assert.equal(fs.existsSync(path.join(root,prefix,directRequestId + '.completion.json')),false);
    assert.equal(fs.existsSync(path.join(root,prefix,'unresolved.json')),false);
    const {report,staged,nativeMatcherSelectedOwner} = held;
    assert.equal(report.status,'held');
    assert.equal(report.nativeEffects,false);
    assert.equal(report.checkedTargets,1);
    assert.equal(report.blockingTargets,1);
    assert.equal(report.remediation,'isolated_clean_install_required');
    const [row] = report.rows;
    assert.equal(report.rows.length,1);
    assert.deepEqual([row.status,row.tag,row.ownerId,row.destination,row.targetSHA256],
      ['stale',privateProbe.lifecycle.tag,nativeMatcherSelectedOwner,stalePatch.relativePath,stalePatch.expectedSha256]);
    assert.notEqual(row.archiveId,stageCompletion.downloadId);
    assert.equal(fixtureFile(archivePath),privateProbe.lifecycle.archiveSHA256);
    assert.equal(fixtureFile(path.join(input.downloads,privateProbe.lifecycle.archiveName)),privateProbe.lifecycle.archiveSHA256);
    const reviewPath = path.join(root,'local-state/vortex-agent-build/collection-review',privateProbe.trackedReviewSHA256 + '.json');
    assert.equal(fixtureFile(reviewPath),privateProbe.trackedReviewSHA256);
    const [reviewPatch] = JSON.parse(fs.readFileSync(reviewPath,'utf8')).patches;
    assert.equal(reviewPatch.targetSHA256,row.targetSHA256);
    assert.equal(fixtureFile(path.join(input.stage,privateProbe.modId,reviewPatch.assetPath)),reviewPatch.assetSHA256);
    assert.equal(fixtureFile(staged.path),stalePatch.sourceSha256);
    assert.notEqual(staged.sha256,row.targetSHA256);
    assert.equal(fs.existsSync(path.join(input.game,row.destination)),false);
    const stagedStat = fs.statSync(staged.path,{bigint:true});
    assert.equal(`${stagedStat.dev}:${stagedStat.ino}`,staged.filesystemId);
    assert.equal(result.restartResult,undefined);
  } else if (sameRenderer && probe.privateStage.sameRenderer.previous) {
    const privateProbe=probe.privateStage,previous=privateProbe.sameRenderer.previous;
    const earlier=event('private-release-native-previous-owner');
    const started=event('private-release-same-renderer-start-verified');
    const {question,actualDialog,memberInstallEvents}=event('private-release-native-version-question');
    const held=event('private-release-native-version-held');
    const prefix='local-state/vortex-agent-build/receipts/';
    const operation=(id,kind)=>{
      const attempt=read(prefix+id+'.attempt.json'),completion=read(prefix+id+'.completion.json');
      assert.equal(attempt.operation,kind);
      assert.ok(receipts.validCompletion(completion,attempt));
      return {attempt,completion};
    };
    const old=operation(earlier.installRequestId,'install_local_archive');
    const enabled=previous.cancelProbe ? null : operation(earlier.enableRequestId,'set_mods_enabled');
    const stage=operation(held.stageRequestId,'stage_reviewed_collection');
    const start=operation(held.startRequestId,'start_reviewed_private_collection');
    assert.equal(result.restartResult,undefined);
    assert.equal(held.rendererPid,receipt.rendererPid);
    assert.equal(started.rendererPid,receipt.rendererPid);
    assert.equal(start.completion.stageRequestId,stage.attempt.requestId);
    assert.equal(start.completion.sessionId,held.sessionId);
    assert.equal(stage.completion.modId,privateProbe.modId);
    assert.equal(stage.completion.trackedReviewSHA256,privateProbe.trackedReviewSHA256);
    assert.equal(old.attempt.parameters.archivePath,previous.archivePath);
    assert.equal(old.completion.modId,earlier.modId);
    assert.equal(old.completion.downloadId,earlier.downloadId);
    if (enabled) {
      assert.deepEqual(enabled.attempt.parameters.modIds,[earlier.modId]);
      assert.equal(enabled.completion.enabled,true);
    }
    assert.equal(question.status,'held');
    assert.equal(question.reason,'COLLECTION_DIALOG_PRIVATE_INSTALL_PROFILE_UNVERIFIED');
    assert.equal(question.sourceAdmitted,true);
    assert.equal(question.callbackOriginVerified,false);
    assert.equal(actualDialog.type,'question');
    assert.deepEqual(actualDialog.actions,['Cancel','Update all profiles','Update current profile']);
    assert.equal(memberInstallEvents.length,1);
    assert.equal(memberInstallEvents[0].hasExplicitProfile,false);
    assert.equal(memberInstallEvents[0].profileId,null);
    assert.equal(memberInstallEvents[0].archiveId,held.selectedArchiveId);
    assert.equal(memberInstallEvents[0].tag,privateProbe.lifecycle.tag);
    assert.deepEqual(memberInstallEvents[0].repo,{repository:'nexus',gameId:'cyberpunk2077',
      modId:privateProbe.lifecycle.modId,fileId:privateProbe.lifecycle.fileId});
    assert.equal(held.frontDialogStillPresent,true);
    assert.equal(held.answerIntentAbsent,true);
    assert.equal(held.answerRequestId,input.runId+'_same_renderer_version_answer');
    assert.ok(!fs.readdirSync(path.join(root,prefix)).some(name=>name.startsWith(held.answerRequestId)));
    assert.equal(held.oldCurrentEnabled,!previous.cancelProbe);
    if (previous.cancelProbe) {
      const observed=event('private-release-native-version-cancel-observation');
      assert.equal(observed.protectedUnchanged,true);
      assert.ok(observed.cancellations.length >= 1 && observed.cancellations.length <= 4);
      assert.equal(new Set(observed.cancellations.map(row=>row.dialogId)).size,observed.cancellations.length);
      assert.ok(['member_failed','not_settled'].includes(observed.outcome));
      for (const {requestId,dialogId} of observed.cancellations) {
        assert.match(requestId,/^native_\d+_same_renderer_cancel_[0-3]$/);
        const control=prefix+'native-dialog-control/'+requestId;
        const attempt=read(control+'.attempt.json'), completion=read(control+'.completion.json');
        assert.equal(attempt.action,'cancel');
        assert.equal(attempt.dialogId,dialogId);
        assert.equal(completion.parametersDigest,attempt.parametersDigest);
        assert.equal(completion.response.nativeDialogDismissalVerified,true);
        assert.equal(completion.response.installationCompleted,false);
      }
      if (observed.outcome === 'member_failed') {
        assert.equal(observed.memberStatus,'failed');
        assert.equal(observed.dialogCount,0);
      }
      if (previous.cancelPauseProbe) {
        const paused=event('private-release-native-version-cancel-paused');
        assert.equal(paused.sessionId,held.sessionId);
        assert.equal(paused.paused,true);
        assert.equal(paused.queueEmpty,true);
        assert.equal(paused.protectedUnchanged,true);
        assert.equal(paused.activityAfter.otherActivityCount,0);
        assert.deepEqual(paused.activityBefore.installing_dependencies,[privateProbe.modId]);
        assertPauseRound(input.hostVersion,privateProbe.modId,paused);
        assert.equal(paused.autoDeployEnabled,false);
        assert.equal(paused.targetBefore.sha256,input.sentinelSha256);
        assert.equal(paused.targetAfter.sha256,paused.pendingPayloadDeployed ? input.payloadSha256 : input.sentinelSha256);
        if (previous.typedEarlyPauseProbe) {
          const {attempt,completion:proof} = operation(paused.earlyPauseRequestId,'pause_collection_install');
          assert.deepEqual(attempt.parameters.earlyPause.pendingMemberKeys,['requires_'+privateProbe.lifecycle.tag]);
          assert.equal(proof.earlyPause,true);
          assert.equal(proof.nativePostprocessObserved,!stock212);
          if (stock212) {
            assert.equal(proof.nativePostprocessDeferred,true);
            assert.equal(proof.nativeToolDiscoveryTimestampRefreshed,false);
            assert.equal(proof.deploymentManifestPreserved,true);
          }
          assert.equal(proof.sessionId,held.sessionId);
          assert.equal(proof.installationCompleted,false);
        }
      }
    }
    assert.equal(held.oldArchiveId,earlier.downloadId);
    assert.notEqual(held.oldArchiveId,held.selectedArchiveId);
    assert.equal(held.inactiveProfile.id,previous.profileId);
    assert.deepEqual(held.inactiveProfile,earlier.inactiveProfile);
    assert.equal(fixtureFile(previous.archivePath),previous.archiveSHA256);
    assert.equal(fixtureFile(earlier.staged.path),previous.payloadSHA256);
    assert.equal(fixtureFile(path.join(input.downloads,privateProbe.lifecycle.archiveName)),privateProbe.lifecycle.archiveSHA256);
  } else if (sameRenderer) {
    const privateProbe = probe.privateStage;
    const proof = event('private-release-same-renderer-verified');
    assert.equal(proof.rendererPid,receipt.rendererPid);
    assert.equal(result.restartResult,undefined);
    assert.equal(fs.existsSync(path.join(root,'restart-native-receipt.json')),false);
    assert.equal(proof.readiness.status,'ready');
    assert.equal(proof.readiness.nativeEffects,false);
    assert.equal(proof.readiness.stageRequestId,proof.requests.stage);
    assert.equal(proof.readiness.modId,privateProbe.modId);
    assert.equal(proof.readiness.trackedReviewSHA256,privateProbe.trackedReviewSHA256);
    assert.ok(proof.fixtureLookups > 0);
    const early = event('private-release-same-renderer-early-done');
    const visible = event('private-release-same-renderer-finish-control');
    assert.equal(early.doneControlReady,false);
    assert.equal(early.firstView.view.reason,'wizard_not_visible');
    assert.equal(early.firstView.styleChain[0].opacity,'0');
    assert.equal(visible.clickCount,1);
    assert.equal(visible.clickedView.clickedExactCandidate,true);
    assert.equal(visible.clickedView.view.phase,'finish');
    assert.deepEqual(visible.clickedView.view.buttons,[{action:'done',enabled:true}]);
    assert.notEqual(visible.clickedView.styleChain[0].opacity,'0');
    const operations = {stage:'stage_reviewed_collection',start:'start_reviewed_private_collection',
      finish:'finish_reviewed_private_collection',deploy:'deploy_mods',conflicts:'refresh_private_collection_conflicts'};
    const chain = {};
    for (const [step,operation] of Object.entries(operations)) {
      const requestId = input.runId + '_same_renderer_' + step;
      assert.equal(proof.requests[step],requestId);
      const prefix = 'local-state/vortex-agent-build/receipts/' + requestId;
      const attempt = read(prefix + '.attempt.json'), completion = read(prefix + '.completion.json');
      assert.ok(receipts.validAttempt(attempt) && receipts.validCompletion(completion,attempt));
      assert.equal(completion.operation,operation);
      assert.equal(completion.profileId,proof.readiness.profileId);
      chain[step] = {attempt, completion};
    }
    assert.equal(chain.stage.completion.enabled,false);
    assert.equal(chain.start.attempt.parameters.stageRequestId,chain.stage.attempt.requestId);
    assert.equal(chain.start.completion.stageRequestId,chain.stage.attempt.requestId);
    assert.equal(chain.start.completion.downloadId,proof.readiness.downloadId);
    assert.equal(chain.start.completion.sessionId,proof.sessionId);
    assert.equal(chain.finish.completion.sessionId,proof.sessionId);
    assert.equal(chain.finish.attempt.parameters.startRequestId,chain.start.attempt.requestId);
    assert.equal(chain.conflicts.completion.manifestSHA256,proof.manifestSHA256);
    assert.equal(chain.conflicts.completion.count,0);
    assert.equal(fixtureFile(path.join(root,'staging',privateProbe.modId,'collection.json')),privateProbe.recipeSHA256);
    assert.equal(fixtureFile(privateProbe.sameRenderer.archivePath),privateProbe.lifecycle.archiveSHA256);
    assert.equal(fixtureFile(path.join(input.downloads,privateProbe.lifecycle.archiveName)),privateProbe.lifecycle.archiveSHA256);
    const variant = privateProbe.sameRenderer.patchVariant;
    const patch = privateProbe.sameRenderer.stalePatch;
    const expectedSHA = variant ? patch.expectedSha256 : probe.members[0].payloadSha256;
    assert.equal(fixtureFile(proof.deployed.path),expectedSHA);
    assert.equal(fixtureFile(proof.staged.path),expectedSHA);
    if (variant) {
      const variants = event('private-release-native-variant-verified');
      assert.notEqual(variants.staleOwnerId,variants.newOwnerId);
      assert.equal(variants.newOwnerId,proof.memberModId);
      assert.equal(variants.selectedArchiveId,proof.selectedArchiveId);
      assert.equal(variants.rollbackProfile,variant.profileId);
      assert.deepEqual(variants.staged,proof.staged);
      assert.deepEqual(variants.deployed,proof.deployed);
      assert.equal(variants.oldFiles.length,variant.oldFileList.length);
      if (variant.cloneRequestId) {
        const evidence = event('private-release-native-rollback-cloned');
        const prefix = 'local-state/vortex-agent-build/receipts/' + variant.cloneRequestId;
        const cloneAttempt = read(prefix + '.attempt.json'), cloneCompletion = read(prefix + '.completion.json');
        assert.ok(receipts.validAttempt(cloneAttempt) && receipts.validCompletion(cloneCompletion,cloneAttempt));
        assert.equal(cloneCompletion.clonedProfileId,variant.profileId);
        assert.equal(cloneCompletion.profileActivated,false);
        assert.equal(evidence.legacyOwner,variant.legacyModId);
        assert.equal(evidence.selectedArchiveId,proof.selectedArchiveId);
        assert.equal(evidence.cloned.clonedProfileId,cloneCompletion.clonedProfileId);
        assert.equal(fixtureFile(evidence.copyProof.path),fixtureFile(evidence.sourceProof.path));
        assert.notEqual(fs.statSync(evidence.copyProof.path,{bigint:true}).ino,fs.statSync(evidence.sourceProof.path,{bigint:true}).ino);
        assert.equal(variants.legacyFiles.length,variant.oldFileList.length);
        for (const old of variants.legacyFiles) assert.equal(fixtureFile(old.path),old.sha256);
      }
      for (const old of variants.oldFiles) assert.equal(fixtureFile(old.path),old.sha256);
      const oldTarget = variants.oldFiles.find(file=>file.path.replaceAll('\\','/').endsWith(patch.relativePath));
      assert.equal(oldTarget?.sha256,patch.sourceSha256);
    }
    const gameFile = fs.statSync(proof.deployed.path,{bigint:true});
    const stagedFile = fs.statSync(proof.staged.path,{bigint:true});
    assert.equal(gameFile.dev,stagedFile.dev); assert.equal(gameFile.ino,stagedFile.ino); assert.ok(gameFile.nlink>=2n);
    const manifestFile = path.join(root,'game/vortex.deployment.json');
    assert.equal(fixtureFile(manifestFile),proof.manifestSHA256);
    const target = variant ? patch.relativePath : probe.members[0].payloadPath;
    const [folder] = path.relative(input.stage,proof.staged.path).split(path.sep);
    const owned = read('game/vortex.deployment.json').files.filter(row=>row.relPath.split(path.sep).join('/')===target);
    assert.equal(owned.length,1); assert.equal(owned[0].source,folder);
  } else if (probe.binaryPatchOnly) patchEvidence = verifyOwnedPatchProbe(probe, installed, fixtureFile);
  else {
    const optional = probe.optionalMember;
    if (probe.releaseStateProbe) {
      const snapshot = event('required-wizard-release-state-verified');
      const nativeOwners = event('required-wizard-member-verified').members.map(member => member.memberModId);
      assert.deepEqual(snapshot.owners.map(owner => owner.id), [installed.modId, ...nativeOwners]);
      assert.equal(snapshot.owners[0].archiveId, installed.archiveId);
      assert.equal(snapshot.gameId, 'cyberpunk2077');
      assert.equal(snapshot.profileId, event('required-wizard-done').observed.profileId);
      assert.equal(snapshot.nativeEffects, false);
      assert.equal(snapshot.diskDeploymentVerified, false);
    }
    if (probe.releaseCaptureProbe) {
      const { captured, recovered } = event('required-wizard-release-capture-verified');
      const snapshot = read('release-capture/RELEASE-STATE-AND-DISK.json');
      const disk = read('release-capture/ROOT-DISK-BEFORE.json');
      assert.deepEqual(recovered, { ...captured, recovered: true });
      assert.equal(captured.file, path.join(root, 'release-capture/RELEASE-STATE-AND-DISK.json'));
      assert.equal(fixtureFile(captured.file), captured.sha256);
      assert.deepEqual(snapshot.candidate, { path: probe.collectionPath, sha256: probe.sha256 });
      assert.equal(snapshot.disk.path, path.join(root, 'release-capture/ROOT-DISK-BEFORE.json'));
      assert.equal(fixtureFile(snapshot.disk.path), snapshot.disk.sha256);
      if (!probe.privateStage?.lifecycle)
        assert.equal(fixtureFile(path.join(root, 'game/vortex.deployment.json')), disk.manifestSHA256);
      assert.equal(disk.sourceProof, path.join(root, 'release-disk-input.json'));
      assert.equal(fixtureFile(disk.sourceProof), disk.sourceProofSHA256);
      assert.equal(disk.records.length, probe.members.length);
      assert.equal(disk.noManagedWrites, true);
      assert.deepEqual(disk.health, snapshot.context);
      assert.equal(snapshot.context.profileId, event('required-wizard-done').observed.profileId);
      assert.equal(disk.settings.length, 1);
      assert.equal(disk.settings[0].path, path.join(root, 'game/fixture-preferences.json'));
      assert.equal(fixtureFile(disk.settings[0].path), disk.settings[0].sha256);
      const { members } = event('required-wizard-member-verified');
      for (const [index, expected] of probe.members.entries()) {
        const game = path.join(root, 'game', expected.payloadPath);
        const stage = members[index].staged.path;
        const record = disk.records.find(row => row.game === game && row.stage === stage);
        assert.ok(record);
        for (const file of [game, stage]) {
          const stat = fs.lstatSync(file, { bigint: true });
          assert.equal(fixtureFile(file), expected.payloadSha256);
          assert.equal(record.sha256, expected.payloadSha256);
          assert.equal(record.nodeId, `${stat.dev}:${stat.ino}`);
          assert.equal(record.bytes, Number(stat.size));
          assert.equal(record.links, Number(stat.nlink));
          assert.ok(stat.nlink >= 2n);
        }
      }
    }
    if (probe.privateStage) {
      const { before, rejectedId, requestId, stagedRecipe } = event('required-wizard-private-stage-verified');
      const { modId, candidate, recipeSHA256, trackedReviewSHA256 } = probe.privateStage;
      const snapshot = read('private-stage-before/RELEASE-STATE-AND-DISK.json');
      assert.equal(before.file, path.join(root, 'private-stage-before/RELEASE-STATE-AND-DISK.json'));
      assert.equal(fixtureFile(before.file), before.sha256);
      assert.equal(fixtureFile(candidate.path), candidate.sha256);
      const managedArchive = path.join(root, 'downloads/cyberpunk2077', modId + '.zip');
      if (probe.privateStage.retirement) assert.equal(fs.existsSync(managedArchive), false);
      else assert.equal(fixtureFile(managedArchive), candidate.sha256);
      assert.equal(fixtureFile(path.join(root, 'local-state/vortex-agent-build/collection-review', trackedReviewSHA256 + '.json')),
        trackedReviewSHA256);
      assert.deepEqual(snapshot.candidate, candidate);
      assert.equal(fixtureFile(snapshot.disk.path), snapshot.disk.sha256);
      if (!probe.privateStage.lifecycle)
        assert.equal(fixtureFile(path.join(root, 'game/vortex.deployment.json')), snapshot.disk.manifestSHA256);
      const baseline = { candidateSHA256:candidate.sha256, manifestSHA256:snapshot.disk.manifestSHA256,
        stateSHA256:crypto.createHash('sha256').update(JSON.stringify(snapshot.state)).digest('hex') };
      assert.deepEqual(before.releaseBaseline, baseline);
      assert.equal(snapshot.state.raw.mods.some(row => row.id === modId), false);
      const stem = 'local-state/vortex-agent-build/receipts/';
      assert.equal(rejectedId, input.runId + '_private_stage_drift');
      assert.equal(requestId, input.runId + '_private_stage');
      const rejected = read(stem + rejectedId + '.attempt.json');
      const failure = read(stem + rejectedId + '.failed.json');
      assert.ok(receipts.validAttempt(rejected) && receipts.validFailure(failure, rejected));
      assert.equal(failure.errorCode, 'COLLECTION_WIZARD_PRIVATE_RELEASE_BASELINE_DIFFERS');
      assert.equal(failure.effectsMayHaveOccurred, false);
      assert.notEqual(rejected.parameters.releaseBaseline.stateSHA256, baseline.stateSHA256);
      assert.equal(fs.existsSync(path.join(root, stem + rejectedId + '.completion.json')), false);
      const attempt = read(stem + requestId + '.attempt.json');
      const completion = read(stem + requestId + '.completion.json');
      assert.ok(receipts.validAttempt(attempt) && receipts.validCompletion(completion, attempt));
      assert.equal(attempt.operation, 'stage_reviewed_collection');
      assert.deepEqual(attempt.parameters.releaseBaseline, baseline);
      assert.ok(Date.parse(snapshot.atUTC) <= Date.parse(rejected.at) && Date.parse(failure.at) <= Date.parse(attempt.at));
      assert.equal(completion.modId, modId);
      assert.equal(completion.trackedReviewSHA256, trackedReviewSHA256);
      assert.equal(completion.enabled, false);
      assert.equal(fs.existsSync(path.join(root, stem + requestId + '.failed.json')), false);
      assert.equal(stagedRecipe.path, path.join(root, 'staging', modId, 'collection.json'));
      if (probe.privateStage.retirement) {
        const { retireRequestId, keeper, result:retired } = event('required-wizard-private-retirement-verified');
        assert.equal(fs.existsSync(path.dirname(stagedRecipe.path)), false);
        assert.equal(keeper, path.join(root, 'local-state/vortex-agent-build/collection-retirement-keepers', candidate.sha256 + '.zip'));
        assert.equal(fixtureFile(keeper), candidate.sha256);
        assert.equal(retireRequestId, input.runId + '_private_retire');
        const retiredAttempt = read(stem + retireRequestId + '.attempt.json');
        const retiredCompletion = read(stem + retireRequestId + '.completion.json');
        assert.ok(receipts.validAttempt(retiredAttempt) && receipts.validCompletion(retiredCompletion, retiredAttempt));
        assert.equal(retiredCompletion.operation, 'retire_reviewed_collection');
        assert.equal(retiredCompletion.modId, modId);
        assert.equal(retiredCompletion.keeperSHA256, candidate.sha256);
        assert.equal(retiredCompletion.rootArchiveRemoved, true);
        assert.equal(retired.requestId, retireRequestId);
        assert.equal(fs.existsSync(path.join(root, stem + 'unresolved.json')), false);
      } else assert.equal(fixtureFile(stagedRecipe.path), recipeSHA256);
      if (probe.privateStage.releaseStatusRequired) {
        const { planSHA256, status } = event('required-wizard-private-release-status');
        const plan = read('release-chain-plan.json');
        assert.equal(fixtureFile(path.join(root, 'release-chain-plan.json')), planSHA256);
        assert.deepEqual(plan.before, {path:before.file,sha256:before.sha256});
        assert.equal(plan.requests.stage, requestId);
        assert.equal(plan.requests.start, input.runId + '_private_start');
        if (!probe.privateStage.restart) {
          assert.ok(!fs.readdirSync(path.join(root,'private-stage-before')).includes('RELEASE-INTENT-'+plan.requests.start+'.json'));
          assert.ok(!fs.readdirSync(path.join(root,stem)).some(name=>name.startsWith(plan.requests.start+'.')));
        }
        if (plan.root) {
          const {automated,discardedResponse} = event('required-wizard-private-automated-stage');
          assert.equal(discardedResponse, true);
          assert.deepEqual(automated, {status:'staged',completed:['stage'],
            next:{step:'start',requestId:plan.requests.start},replayAllowed:false});
          assert.deepEqual(read(`private-stage-before/RELEASE-INTENT-${requestId}.json`), {
            schema:'collection-release-install-intent/1',before:plan.before,requestId,step:'stage',root:plan.root});
        }
        assert.deepEqual(status, {status:'awaiting_receipt',completed:['stage'],
          next:{step:'start',requestId:plan.requests.start}, root:{modId,downloadId:completion.downloadId,trackedReviewSHA256},
          sessionId:null,nativeEffects:false,replayAllowed:false});
        if (probe.privateStage.restart) {
          const restart = read('restart-native-receipt.json');
          assert.equal(result.restartResult.status, 'passed');
          assert.equal(result.restartResult.logError, undefined);
          assert.deepEqual(result.restartResult.terminal, {event:'exit',code:0,signal:null});
          assert.equal(fixtureFile(path.join(root, 'restart-native-receipt.json')), result.restartResult.receiptSHA256);
          assert.equal(restart.status, 'passed');
          assert.notEqual(restart.rendererPid, receipt.rendererPid);
          assert.ok(hasGracefulFixtureClose(restart));
          assert.ok(Date.parse(receipt.finished) <= Date.parse(restart.started));
          const check = restart.events.find(row => row.phase === 'private-release-status-after-native-restart');
          assert.equal(check.planSHA256, planSHA256);
          assert.deepEqual(check.status, status);
          assert.equal(check.recipe.sha256, recipeSHA256);
          assert.equal(check.manifestSHA256, baseline.manifestSHA256);
          if (probe.privateStage.pause) {
            const e = restart.events.find(row=>row.phase==='private-release-native-pause-verified');
            assert.ok(e?.protectedPlanVerified && e.terminalHistoryVerified);
            assert.equal(e.requestId,input.runId+'_pause');
            assert.equal(e.started.requestId,plan.requests.start);
            assert.equal(e.result.paused,true);
            assert.equal(e.result.installationCompleted,false);
            assert.equal(e.result.sessionId,e.started.sessionId);
            assert.equal(e.result.pauseCountAfter,e.result.pauseCountBefore+1);
            const pauseAttempt=read(stem+e.requestId+'.attempt.json');
            const pauseCompletion=read(stem+e.requestId+'.completion.json');
            assert.ok(receipts.validAttempt(pauseAttempt) && receipts.validCompletion(pauseCompletion,pauseAttempt));
            assert.equal(pauseCompletion.paused,true);
            assert.equal(pauseCompletion.startRequestId,plan.requests.start);
            assert.equal(fixtureFile(path.join(root,'game/vortex.deployment.json')),e.manifestSHA256);
            for (const id of [plan.requests.finish,plan.requests.deploy,plan.requests.conflicts])
              assert.equal(fs.existsSync(path.join(root,stem+id+'.attempt.json')),false);
          } else if (probe.privateStage.lifecycle) {
            const {qualification,fixtureLookups} = restart.events.find(row => row.phase === 'private-release-native-chain-verified');
            assert.ok(Number.isSafeInteger(fixtureLookups) && fixtureLookups > 0);
            assert.equal(restart.nexusReuse.status, 'fixture-only');
            assert.equal(qualification.status, 'native_chain_ready');
            assert.deepEqual(qualification.completed, Object.keys(plan.requests));
            assert.equal(fixtureFile(qualification.chain.file), qualification.chain.sha256);
            const chain = JSON.parse(fs.readFileSync(qualification.chain.file));
            assert.deepEqual(chain.before, plan.before);
            assert.deepEqual(chain.candidate, candidate);
            assert.equal(fixtureFile(chain.after.path), chain.after.sha256);
            const final = JSON.parse(fs.readFileSync(chain.after.path));
            assert.equal(fixtureFile(final.disk.path), final.disk.sha256);
            assert.equal(fixtureFile(path.join(root,'game/vortex.deployment.json')), final.disk.manifestSHA256);
            if (probe.privateStage.reuse) {
              const {reuse,lifecycle} = probe.privateStage;
              const prepared = event('private-release-fixture-original-prepared');
              const confirmed = restart.events.find(row => row.phase === 'private-release-historical-owner-confirmed');
              const done = restart.events.find(row => row.phase === 'private-release-historical-owner-finished');
              assert.equal(fixtureFile(reuse.archivePath), lifecycle.archiveSHA256);
              assert.equal(fixtureFile(path.join(input.downloads, lifecycle.archiveName)), lifecycle.archiveSHA256);
              const historicalFile = path.join(input.downloads, probe.members[0].archiveName);
              assert.equal(fixtureFile(historicalFile), reuse.historicalSHA256);
              assert.notEqual(lifecycle.archiveSHA256, reuse.historicalSHA256);
              const historicalBytes = fs.readFileSync(historicalFile);
              const canonicalBytes = fs.readFileSync(reuse.archivePath);
              const prefix = Buffer.from(canonicalBytes.subarray(0,historicalBytes.length));
              assert.equal(prefix.readUInt16LE(prefix.length - 2), canonicalBytes.length - prefix.length);
              prefix.writeUInt16LE(0,prefix.length - 2);
              assert.deepEqual(prefix,historicalBytes);
              assert.notEqual(prepared.archiveId, prepared.historicalArchiveId);
              assert.equal(confirmed.tag, lifecycle.tag);
              assert.equal(confirmed.installedModId, prepared.memberModId);
              assert.equal(confirmed.expectedArchiveId, prepared.archiveId);
              assert.equal(confirmed.actualArchiveId, prepared.historicalArchiveId);
              assert.equal(confirmed.doneIntentAbsent, true);
              assert.equal(confirmed.startRequestId, plan.requests.start);
              assert.equal(confirmed.staged.sha256, probe.members[0].payloadSha256);
              assert.equal(fixtureFile(confirmed.staged.path), confirmed.staged.sha256);
              const finishRequestId = reuse.recoverAfterRefusal ? input.runId + '_private_finish_recovery' : plan.requests.finish;
              assert.equal(done.requestId, finishRequestId);
              assert.equal(done.archiveId, prepared.historicalArchiveId);
              assert.equal(done.sessionId, confirmed.sessionId);
              assert.equal(done.reuseReviewSHA256, confirmed.reuseReviewSHA256);
              assert.deepEqual(done.acknowledgement,{requestId:done.requestId,sessionId:done.sessionId,
                reuseReviewSHA256:done.reuseReviewSHA256,transition:'finished',nativeTransitionVerified:true});
              const controlWaiting = restart.events.find(row => row.phase === 'private-release-historical-control-wait');
              if (controlWaiting) {
                assert.ok(['waiting_for_members','waiting_for_done_control','waiting_for_postprocess'].includes(controlWaiting.status));
                assert.equal(controlWaiting.requestId,done.requestId);
                assert.equal(controlWaiting.sessionId,done.sessionId);
                assert.equal(controlWaiting.replacementIntentAbsent,true);
                assert.equal(controlWaiting.replacementAttemptAbsent,true);
              }
              const startReceipt = read(stem + plan.requests.start + '.completion.json');
              const finishAttempt = read(stem + finishRequestId + '.attempt.json');
              const finishReceipt = read(stem + finishRequestId + '.completion.json');
              const finishIntent = read(path.relative(root,path.join(path.dirname(plan.before.path),
                `RELEASE-INTENT-${finishRequestId}.json`)));
              assert.equal(startReceipt.sessionId, done.sessionId);
              assert.equal(finishReceipt.sessionId, done.sessionId);
              assert.equal(finishReceipt.reuseReviewSHA256, done.reuseReviewSHA256);
              assert.equal(finishIntent.reuseReviewSHA256, done.reuseReviewSHA256);
              if (controlWaiting) assert.ok(Date.parse(controlWaiting.at) <= Date.parse(finishAttempt.at));
              const reviewDir = 'local-state/vortex-agent-build/collection-review/';
              const supplementalFile = reviewDir + done.reuseReviewSHA256 + '.json';
              assert.equal(fixtureFile(path.join(root,supplementalFile)), done.reuseReviewSHA256);
              const {reusedOwners, ...unchanged} = read(supplementalFile);
              assert.deepEqual(unchanged, read(reviewDir + trackedReviewSHA256 + '.json'));
              assert.deepEqual(reusedOwners,[{tag:lifecycle.tag,modId:prepared.memberModId,
                archiveId:prepared.historicalArchiveId,files:{[probe.members[0].payloadPath]:confirmed.staged.sha256}}]);
              assert.equal(final.state.raw.mods.find(mod => mod.id === prepared.memberModId)?.archiveId,
                prepared.historicalArchiveId);
              if (reuse.recoverAfterRefusal) {
                const refusal = restart.events.find(row => row.phase === 'private-release-original-done-refused');
                const preparation = restart.events.find(row => row.phase === 'private-release-historical-review-prepared');
                assert.equal(fixtureFile(preparation.evidenceFile),preparation.proofSHA256);
                assert.equal(preparation.preparedReview.reuseReviewSHA256,done.reuseReviewSHA256);
                assert.equal(preparation.preparedReview.sessionId,done.sessionId);
                assert.equal(preparation.preparedReview.nativeEffects,false);
                assert.equal(preparation.preparedReview.status,'prepared');
                assert.equal(fixtureFile(preparation.preparedReview.file),done.reuseReviewSHA256);
                const originalIntentFile = path.join(path.dirname(plan.before.path),`RELEASE-INTENT-${plan.requests.finish}.json`);
                const originalAttemptFile = stem + plan.requests.finish + '.attempt.json';
                const originalFailureFile = stem + plan.requests.finish + '.failed.json';
                const originalAttempt = read(originalAttemptFile), originalFailure = read(originalFailureFile);
                assert.equal(refusal.originalRequestId,plan.requests.finish);
                assert.equal(refusal.sessionId,done.sessionId);
                assert.equal(refusal.code,'COLLECTION_WIZARD_PRIVATE_FINISH_SESSION_UNVERIFIED_ARCHIVE');
                assert.ok(receipts.validAttempt(originalAttempt) && receipts.validFailure(originalFailure,originalAttempt));
                assert.equal(originalFailure.errorCode,refusal.code);
                assert.equal(originalFailure.effectsMayHaveOccurred,false);
                assert.equal(originalAttempt.parameters.sessionId,done.sessionId);
                assert.equal(originalAttempt.parameters.startRequestId,plan.requests.start);
                assert.equal(fs.existsSync(path.join(root,stem + plan.requests.finish + '.completion.json')),false);
                assert.deepEqual(refusal.refusalFiles.map(row=>row.file),[originalIntentFile,
                  path.join(root,originalAttemptFile),path.join(root,originalFailureFile)]);
                for (const {file,sha256} of refusal.refusalFiles) assert.equal(fixtureFile(file),sha256);
                assert.deepEqual(read(path.relative(root,originalIntentFile)),{schema:'collection-release-install-intent/1',
                  before:plan.before,requestId:plan.requests.finish,step:'finish',root:plan.root});
                const documentSHA256 = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
                const expectedRecovery = {originalRequestId:plan.requests.finish,
                  originalAttemptSHA256:documentSHA256(originalAttempt),originalFailureSHA256:documentSHA256(originalFailure),
                  refusalAt:originalFailure.at,errorCode:originalFailure.errorCode,
                  requestId:finishRequestId,reuseReviewSHA256:done.reuseReviewSHA256};
                assert.deepEqual(chain.finishRecovery,expectedRecovery);
                assert.deepEqual(read(path.relative(root,path.join(path.dirname(plan.before.path),'RELEASE-FINISH-RECOVERY.json'))),
                  expectedRecovery);
              }
            }
            for (const [step,requestId] of Object.entries(plan.requests)) {
              const id = step === 'finish' && probe.privateStage.reuse?.recoverAfterRefusal
                ? input.runId + '_private_finish_recovery' : requestId;
              const stageAttempt = read(stem + id + '.attempt.json');
              const stageCompletion = read(stem + id + '.completion.json');
              assert.ok(receipts.validAttempt(stageAttempt) && receipts.validCompletion(stageCompletion, stageAttempt));
              const sha = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
              assert.deepEqual(chain.operations[step], {requestId:id,at:stageCompletion.at,
                attemptSHA256:sha(stageAttempt),completionSHA256:sha(stageCompletion)});
            }
          } else {
            for (const id of Object.values(plan.requests).filter(id => id !== requestId))
              assert.equal(fs.existsSync(path.join(root, stem + id + '.attempt.json')), false);
          }
        }
      }
    }
    const finishAction = optional ? 'finish_without_optionals' : 'done';
    if (input.wizardRunner) {
      const { first, resumed, discardedStartAcknowledgement } = event('required-wizard-runner-verified');
      assert.equal(discardedStartAcknowledgement, true);
      assert.equal(first.status, 'complete');
      assert.equal(first.startRequestId, input.runId + '_wizard_install_now');
      assert.equal(first.doneRequestId, input.runId + '_wizard_done');
      assert.deepEqual(first.verified, ['install_now', 'done']);
      assert.equal(first.diskDeploymentVerified, false);
      assert.deepEqual(first, resumed);
    }
    for (const [action, transition] of [['install_now', 'started'], [finishAction, 'finished']]) {
      const proof = event('required-wizard-' + action);
      const requestId = input.runId + '_wizard_' + action;
      const stem = 'local-state/vortex-agent-build/receipts/' + requestId;
      const attempt = read(stem + '.attempt.json'), completion = read(stem + '.completion.json');
      assert.equal(receipts.validAttempt(attempt), true);
      assert.equal(receipts.validCompletion(completion, attempt), true);
      assert.equal(completion.requestId, requestId);
      assert.equal(completion.action, action); assert.equal(completion.transition, transition);
      assert.equal(completion.nativeTransitionVerified, true); assert.equal(completion.diskDeploymentVerified, false);
      for (const key of ['modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber']) {
        assert.equal(completion[key], installed[key]);
        assert.equal(proof.observed[key], installed[key]);
      }
      assert.equal(proof.reconciliation.terminalOperationVerified, true);
      assert.deepEqual(proof.reconciliation.completion, completion);
      assert.equal(fs.existsSync(path.join(root, stem + '.failed.json')), false);
    }
    // Retained runs used a single payload instead of a tagged member list.
    const expectedMembers = probe.members ?? [{ payloadPath: probe.payloadPath, payloadSha256: probe.payloadSha256 }];
    assert.ok([1, 2].includes(expectedMembers.length));
    assert.ok(probe.collectionHealthRequired === undefined || probe.collectionHealthRequired === true);
    if (probe.collectionHealthRequired) {
      const { collectionSession } = event('required-wizard-collection-health');
      assert.equal(collectionSession.available, true); assert.equal(collectionSession.present, true);
      assert.equal(collectionSession.stalled, false);
      assert.equal(collectionSession.counters.totalRequired, expectedMembers.length);
      assert.equal(collectionSession.counters.installedCount, expectedMembers.length);
      if (optional) {
        assert.equal(collectionSession.counters.totalOptional, 1);
        assert.equal(collectionSession.counters.ignoredCount, 1);
      }
    }
    const memberProof = event('required-wizard-member-verified');
    assert.equal(memberProof.rootModId, installed.modId);
    assert.equal(memberProof.historyVerified, true); assert.ok(memberProof.sessionId);
    const observedMembers = probe.members ? memberProof.members : [memberProof];
    assert.equal(observedMembers.length, expectedMembers.length);
    assert.equal(new Set(observedMembers.map(member => member.memberModId)).size, expectedMembers.length);
    const manifest = read('game/vortex.deployment.json');
    assert.equal(manifest.deploymentMethod, 'hardlink_activator');
    assert.equal(manifest.files.length, expectedMembers.length + (probe.manualOptional ? 1 : 0));
    assert.equal(manifest.gameId, 'cyberpunk2077');
    assert.equal(path.relative(input.stage, manifest.stagingPath), '');
    assert.equal(path.relative(input.game, manifest.targetPath), '');
    if (optional) {
      const skipped = event('required-wizard-optional-skipped');
      assert.equal(skipped.tag, optional.tag);
      assert.equal(skipped.status, 'ignored'); assert.equal(skipped.absent, true);
      if (!probe.manualOptional) {
        assert.equal(fs.existsSync(path.join(root, 'game', optional.payloadPath)), false);
        const stageRoot = path.join(root, 'staging');
        for (const entry of fs.readdirSync(stageRoot, { withFileTypes: true })) {
          assert.equal(entry.isSymbolicLink(), false);
          if (entry.isDirectory()) assert.equal(fs.existsSync(path.join(stageRoot, entry.name, optional.payloadPath)), false);
        }
      } else {
        const intent = event('manual-optional-attempt'), proof = event('manual-optional-verified');
        assert.equal(proof.tag, optional.tag); assert.equal(intent.tag, optional.tag);
        assert.equal(proof.rootModId, installed.modId); assert.equal(intent.modId, installed.modId);
        assert.equal(intent.archiveId, installed.archiveId);
        assert.equal(proof.historicalSessionId, memberProof.sessionId);
        assert.equal(intent.historicalSessionId, memberProof.sessionId);
        assert.equal(intent.finishedRequestId, input.runId + '_wizard_finish_without_optionals');
        assert.ok(Date.parse(intent.at) >= Date.parse(memberProof.at) && Date.parse(proof.at) >= Date.parse(intent.at));
        assert.equal(proof.profileId, 'native-agent-fixture');
        assert.equal(proof.targetProfileEnabled, true); assert.equal(proof.priorWizardHistoryVerified, true);
        assert.notEqual(proof.installedId, installed.modId);
        assert.notEqual(proof.importedId, installed.archiveId);
        assert.match(proof.installationPath, /^[A-Za-z0-9_-]+$/);
        assert.equal(fixtureFile(path.join(path.dirname(installed.recipe.path), 'bundled', optional.archiveName)), optional.archiveSha256);
        assert.equal(fixtureFile(path.join(input.downloads, optional.archiveName)), optional.archiveSha256);
        const staged = path.join(input.stage, proof.installationPath, optional.payloadPath);
        const target = path.join(input.game, optional.payloadPath);
        const stagedFile = fs.statSync(staged, { bigint: true }), gameFile = fs.statSync(target, { bigint: true });
        assert.equal(fixtureFile(staged), optional.payloadSha256); assert.equal(fixtureFile(target), optional.payloadSha256);
        assert.equal(stagedFile.ino, gameFile.ino); assert.equal(stagedFile.dev, gameFile.dev); assert.ok(gameFile.nlink >= 2n);
        const matches = manifest.files.filter(row => row.relPath.replaceAll('\\', '/') === optional.payloadPath);
        assert.equal(matches.length, 1);
        assert.equal(matches[0].source, proof.installationPath); assert.equal(matches[0].target, '');
        const receiptPath = 'local-state/vortex-agent-build/receipts/' + input.runId + '_manual_optional_deploy';
        const attempt = read(receiptPath + '.attempt.json'), completion = read(receiptPath + '.completion.json');
        assert.equal(receipts.validAttempt(attempt), true); assert.equal(receipts.validCompletion(completion, attempt), true);
        assert.equal(completion.deploymentPromiseResolved, true); assert.equal(completion.profileId, proof.profileId);
      }
    }
    for (const expected of expectedMembers) {
      const matches = observedMembers.filter(member => member.tag === expected.tag);
      assert.equal(matches.length, 1);
      const [member] = matches;
      assert.notEqual(member.memberModId, installed.modId);
      const staged = path.relative(path.join(root, 'staging'), member.staged.path);
      const [folder, ...elements] = staged.split(path.sep);
      assert.ok(folder && !staged.startsWith('..') && !path.isAbsolute(staged));
      assert.equal(elements.join('/'), expected.payloadPath);
      assert.equal(member.installationPath ?? folder, folder);
      assert.equal(fixtureFile(member.staged.path), expected.payloadSha256);
      const target = path.join(root, 'game', expected.payloadPath);
      assert.equal(fixtureFile(target), expected.payloadSha256);
      const gameFile = fs.statSync(target, { bigint: true });
      const stagedFile = fs.statSync(member.staged.path, { bigint: true });
      assert.equal(stagedFile.dev, gameFile.dev); assert.equal(stagedFile.ino, gameFile.ino);
      assert.ok(gameFile.nlink >= 2n);
      const files = manifest.files.filter(file => file.relPath.split(path.sep).join('/') === expected.payloadPath);
      assert.equal(files.length, 1);
      assert.equal(files[0].source, folder);
      assert.equal(files[0].target, '');
    }
  }
}
const allNativeDialogActions = input.nativeDialogProbeMode === 'all-actions/1';
const activityWatch = receipt.events.filter(row => row.phase === 'authenticated-collection-activity-watch');
if (activityWatch.length) {
  assert.equal(input.nativeDialogProbe, true);
  assert.deepEqual(activityWatch.map(row => row.action), allNativeDialogActions
    ? ['cancel', 'ignore_dependencies', 'update_current_profile'] : ['cancel']);
  for (const row of activityWatch) {
    assert.equal(row.opened, 'changed');
    assert.equal(row.closed, 'changed');
    assert.equal(row.nativeEffects, false);
  }
}
assert.ok(input.nativeDialogProbeMode === undefined || allNativeDialogActions && reviewedModernStock && input.nativeDialogProbe === true);
if (reviewedModernStock) assert.equal(nativeDialogObserved, input.nativeDialogProbe === true);
if (input.nativeDialogProbe || (input.hostVersion === '2.10.1' && (nativeDialogObserved || input.ownLocalPlan || input.candidateAssessment))) {
  const observed = event('authenticated-native-dialog-readiness');
  const dialog = observed.nativeDialog;
  if (dialog.refused) {
    assert.notEqual(input.nativeDialogProbe, true);
    assert.ok(['NATIVE_DIALOG_QUESTION_INVALID', 'NATIVE_DIALOG_UNSUPPORTED_QUESTION'].includes(dialog.refused));
    assert.ok(Number.isSafeInteger(observed.unchangedQueueSize)
      && observed.unchangedQueueSize > 0 && observed.unchangedQueueSize <= 128);
    assert.ok(typeof observed.first.type === 'string' && Number.isSafeInteger(observed.first.actionCount));
  } else {
    assert.equal(dialog.schema, 'native-dialog-readiness/1');
    assert.equal(dialog.status, 'empty');
    assert.equal(dialog.queueSize, 0);
    assert.deepEqual(dialog.eligibleActions, []);
    assert.equal(dialog.installationCompleted, false);
  }
}
if (input.nativeDialogProbe) {
  const observed = event('authenticated-native-dialog-cancel');
  assert.equal(observed.requestId, input.runId + '_dialog_cancel');
  assert.equal(observed.dialogId, input.runId + '_synthetic_question');
  assert.equal(observed.response.dialogId, observed.dialogId);
  assert.equal(observed.response.action, 'cancel');
  assert.equal(observed.response.nativeDialogDismissalVerified, true);
  assert.equal(observed.response.abortOnly, true);
  assert.equal(observed.response.installationCompleted, false);
  assert.deepEqual(observed.native, { action: 'Cancel', input: { remember: false } });
  assert.equal(observed.ledgerStatus, 'complete');
  const stem = path.join('local-state/vortex-agent-build/receipts/native-dialog-control', observed.requestId);
  const attempt = read(stem + '.attempt.json');
  const completion = read(stem + '.completion.json');
  assert.equal(attempt.noReplay, true);
  assert.equal(attempt.requestId, observed.requestId);
  assert.equal(attempt.parametersDigest, completion.parametersDigest);
  assert.equal(attempt.dialogId, observed.dialogId);
  assert.deepEqual(completion.response, observed.response);
}
if (allNativeDialogActions) {
  const activeProfileId = 'native-agent-fixture', secondProfileId = 'native-agent-dialog-second';
  const receiptDir = 'local-state/vortex-agent-build/receipts';
  const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  let previous = event('authenticated-native-dialog-cancel'), unchanged;
  for (const [suffix, family, action, label, eligibleActions] of [
    ['ignore', 'dependency_warning', 'ignore_dependencies', 'Ignore', ['cancel', 'ignore_dependencies']],
    ['update', 'previous_version', 'update_current_profile', 'Update current profile', ['cancel', 'update_current_profile']],
  ]) {
    const observed = event('authenticated-native-dialog-' + suffix);
    assert.ok(receipt.events.indexOf(previous) < receipt.events.indexOf(observed));
    previous = observed;
    const { requestId, dialogId, active, native, response, ledger, reconciliation, before, after } = observed;
    assert.equal(requestId, input.runId + '_dialog_' + suffix);
    assert.equal(dialogId, input.runId + '_synthetic_question_' + suffix);
    assert.equal(active.dialogId, dialogId);
    assert.equal(active.family, family);
    assert.equal(active.status, 'ready');
    assert.equal(active.queueSize, 1);
    assert.deepEqual(active.eligibleActions, eligibleActions);
    assert.match(active.fingerprint, /^[a-f0-9]{64}$/);
    assert.deepEqual(native, { action: label, input: { remember: false } });

    const stem = path.join(receiptDir, requestId);
    const attempt = read(stem + '.attempt.json'), completion = read(stem + '.completion.json');
    assert.equal(receipts.validAttempt(attempt), true);
    assert.equal(receipts.validCompletion(completion, attempt), true);
    assert.equal(attempt.operation, 'respond_native_dialog');
    assert.equal(attempt.requestId, requestId);
    assert.deepEqual([attempt.gameId, attempt.profileId], ['cyberpunk2077', activeProfileId]);
    assert.deepEqual([attempt.parameters.dialogId, attempt.parameters.fingerprint, attempt.parameters.action],
      [dialogId, active.fingerprint, action]);
    assert.equal(completion.nativeDialogDismissalVerified, true);
    assert.equal(completion.abortOnly, false);
    assert.equal(completion.installationCompleted, false);
    assert.equal(completion.diskDeploymentVerified, false);
    const { receiptVersion, at, ...acknowledged } = completion;
    assert.deepEqual({ ...acknowledged, status: 'complete' }, response);
    assert.deepEqual(reconciliation.attempt, attempt);
    assert.deepEqual(reconciliation.completion, completion);
    assert.deepEqual(reconciliation.receiptIssues, []);
    assert.equal(reconciliation.failure, null);
    assert.equal(reconciliation.interlock, null);
    assert.equal(reconciliation.terminalOperationVerified, true);
    assert.equal(fs.existsSync(path.join(root, stem + '.failed.json')), false);

    const controlStem = path.join(receiptDir, 'native-dialog-control', requestId);
    const controlAttempt = read(controlStem + '.attempt.json'), controlCompletion = read(controlStem + '.completion.json');
    const binding = { schema: 'native-dialog-control-ledger/1', operation: 'respond_native_dialog', requestId,
      parametersDigest: digest(attempt.parameters), dialogKey: digest([attempt.gameId, attempt.profileId, dialogId, active.fingerprint]),
      gameId: attempt.gameId, profileId: attempt.profileId, action, dialogId, fingerprint: active.fingerprint };
    const { at: attemptAt, ...attemptRest } = controlAttempt, { at: completionAt, ...completionRest } = controlCompletion;
    assert.ok(Number.isFinite(Date.parse(attemptAt)) && Number.isFinite(Date.parse(completionAt)));
    assert.deepEqual(attemptRest, { ...binding, noReplay: true });
    assert.deepEqual(completionRest, { ...binding, response });
    assert.equal(ledger.status, 'complete');
    assert.deepEqual(ledger.attempt, controlAttempt);
    assert.deepEqual(ledger.completion, controlCompletion);
    assert.equal(ledger.held, null);
    assert.equal(ledger.replayAllowed, false);
    assert.equal(ledger.installationCompleted, false);
    assert.equal(fs.existsSync(path.join(root, controlStem + '.held.json')), false);

    assert.deepEqual(Object.keys(before.profiles).sort(), [secondProfileId, activeProfileId]);
    assert.deepEqual(before.profiles[secondProfileId], { id: secondProfileId, gameId: 'cyberpunk2077',
      name: 'PRIVATE inactive dialog fixture', modState: {}, lastActivated: 0, features: {} });
    assert.deepEqual(before.profiles[activeProfileId].modState, {});
    assert.deepEqual(before.mods, {});
    assert.deepEqual(after, before);
    if (unchanged) assert.deepEqual(before, unchanged);
    unchanged = after;
  }
  assert.ok(receipt.events.indexOf(previous) < receipt.events.indexOf(event('authenticated-installed-readback')));
}
if (input.inputLoaderProbe) {
  const expected = input.inputLoaderProbe, observed = event('input-loader-disabled-install');
  assert.match(expected.name, /^[A-Za-z0-9][A-Za-z0-9_.-]*\.zip$/);
  assert.equal(expected.archive, path.join(root, 'inbox', expected.name));
  assert.equal(input.game, path.join(root, 'game'));
  assert.equal(input.stage, path.join(root, 'staging'));
  assert.equal(input.downloads, path.join(root, 'downloads/cyberpunk2077'));
  const source = ownZip.inspectOwnZip(fs.readFileSync(expected.archive));
  assert.equal(source.sha256, expected.sha256);
  assert.deepEqual(Object.entries(source.payload), Object.entries(expected.payload));
  const modId = expected.name.slice(0,-4), requestId = input.runId + '_input_loader';
  assert.equal(observed.modId, modId); assert.equal(observed.requestId, requestId);
  assert.equal(observed.manifestsMatch, true); assert.equal(observed.otherProfilesAndModsMatch, true);
  const stem = 'local-state/vortex-agent-build/receipts/' + requestId;
  const attempt = read(stem + '.attempt.json'), completion = read(stem + '.completion.json');
  assert.equal(receipts.validAttempt(attempt), true); assert.equal(receipts.validCompletion(completion, attempt), true);
  assert.equal(completion.modId, modId); assert.equal(completion.downloadId, observed.downloadId);
  assert.equal(completion.enabled, false); assert.equal(completion.archiveSha256Verified, true);
  assert.equal(completion.payloadFilesVerified, Object.keys(expected.payload).length);
  for (const archive of [expected.archive, path.join(input.downloads, expected.name)]) {
    assert.equal(fs.statSync(archive).size, expected.size); assert.equal(hash(archive), expected.sha256);
  }
  for (const [relative, expectedHash] of Object.entries(expected.payload)) {
    const staged = path.join(input.stage, modId, relative);
    assert.equal(path.relative(staged, fs.realpathSync(staged)), '');
    assert.equal(hash(staged), expectedHash);
    assert.equal(fs.existsSync(path.join(input.game, relative)), false);
  }
}
function verifyRetirementRecycleEntry({ heldArchivePath, sha256, size }, after) {
  const volume = path.parse(heldArchivePath).root;
  assert.match(volume, /^[A-Za-z]:[\\/]$/);
  const whoami = path.join(process.env.SystemRoot, 'System32', 'whoami.exe');
  const identity = execFileSync(whoami, ['/user', '/fo', 'csv', '/nh'], {encoding:'utf8', windowsHide:true});
  const sid = identity.trim().match(/,"(S-[0-9]+(?:-[0-9]+)+)"$/)?.[1];
  assert.ok(sid, 'Current Windows bin identity unavailable');
  const bin = path.join(volume, '$Recycle.Bin', sid);
  assert.equal(path.relative(bin, fs.realpathSync.native(bin)), '');
  const matched = [];
  let visited = 0;
  const directory = fs.opendirSync(bin);
  try {
    for (let entry; (entry = directory.readSync()) !== null;) {
      assert.ok(++visited <= 100000, 'Recycle Bin entry census did not settle');
      if (!entry.isFile() || !/^\$I[A-Z0-9]+\.zip$/i.test(entry.name)) continue;
      const metadata = path.join(bin, entry.name);
      let stat, bytes;
      try {
        stat = fs.lstatSync(metadata);
        if (stat.size < 30 || stat.size > 65536 || stat.mtimeMs < after - 2000) continue;
        bytes = fs.readFileSync(metadata);
      } catch (error) {
        if (['ENOENT', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code)) continue;
        throw error;
      }
      if (bytes.length !== stat.size || bytes.readBigUInt64LE(0) !== 2n || bytes.readBigUInt64LE(8) !== BigInt(size)) continue;
      const length = bytes.readUInt32LE(24);
      if (length < 2 || bytes.length !== 28 + 2 * length || bytes.readUInt16LE(bytes.length - 2) !== 0) continue;
      if (bytes.toString('utf16le', 28, bytes.length - 2) !== heldArchivePath) continue;
      matched.push(entry.name);
    }
  } finally { directory.closeSync(); }
  assert.equal(matched.length, 1, 'Expected exactly one recycle metadata entry for the archived fixture path');
  const recycled = path.join(bin, '$R' + matched[0].slice(2));
  const stat = fs.lstatSync(recycled);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size === size, 'Recycled bytes are not a regular unique file');
  assert.equal(hash(recycled), sha256, 'Recycled synthetic archive differs from the original');
}
if (input.downloadRetirementProbe || ownerSwitch) {
  assert.equal(reviewedModernStock, true);
  assert.equal(input.installRoute, 'mcp-local-archive');
  assert.equal(input.downloads, path.join(root, 'downloads', 'cyberpunk2077'));
  const original = fs.readFileSync(path.join(paths.build, 'plugin/vortex-agent/index.js'), 'utf8');
  const modified = residentFixtureSource(original);
  assert.doesNotMatch(modified,/\.once\(\(\) => start\(/);
  const adapter = path.join(input.userData, 'plugins', 'vortex-agent');
  assert.equal(hash(path.join(adapter, 'index.js')), input.fixtureRuntimeSha256);
  assert.equal(crypto.createHash('sha256').update(modified).digest('hex'), input.fixtureRuntimeSha256);
  assert.equal(read('userdata/plugins/vortex-agent/provenance.json').pluginSha256, input.fixtureRuntimeSha256);

}
if (input.downloadRetirementProbe) {
  const [target, sibling] = input.downloadRetirementProbe, observed = event('native-download-retirement');
  const stamp = input.runId.slice('native_'.length);
  const requestId = `dr_${stamp}_target`;
  const archivePath = path.join(input.downloads, target.name);
  const heldArchivePath = path.join(input.downloads, 'vortex-mcp-retained-' + requestId.toLowerCase(), target.name);
  const siblingPath = path.join(input.downloads, sibling.name);
  for (const [source, role] of [[target, 'target'], [sibling, 'sibling']]) {
    assert.equal(source.role, role);
    assert.equal(source.name, `dr-${stamp}-${role[0]}.zip`);
    assert.equal(source.requestId, `dr_${stamp}_${role === 'target' ? 'target' : 'consumer'}`);
    assert.equal(source.archive, path.join(root, 'inbox', source.name));
    assert.equal(fs.statSync(source.archive).size, source.size);
    assert.equal(hash(source.archive), source.sha256);
  }
  assert.equal(observed.requestId, requestId);
  assert.notEqual(observed.downloadId, observed.siblingId);
  assert.equal(observed.originalBefore.path, archivePath);
  assert.equal(observed.originalBefore.sha256, target.sha256);
  assert.deepEqual(observed.removals, [{id:observed.downloadId,stockRendererFrame:true}]);
  assert.equal(observed.protectedNativeStatePreserved, true);
  assert.equal(observed.authenticatedTargetAbsent, true);
  assert.deepEqual(observed.manifestBefore, observed.manifestAfter);
  assert.equal(observed.manifestBefore.path, path.join(input.game,'vortex.deployment.json'));
  assert.ok(receipt.events.indexOf(deploy) < receipt.events.indexOf(observed));
  assert.ok(receipt.events.indexOf(observed) < receipt.events.indexOf(rollback));
  assert.equal(observed.manifestBefore.sha256, deploy.manifestSha256);
  assert.equal(hash(path.join(root,'retirement-manifest.json')), deploy.manifestSha256);
  assert.deepEqual(read('retirement-manifest.json'), deploy.manifest);

  assert.deepEqual(observed.siblingBefore, observed.siblingAfter);
  assert.equal(observed.siblingAfter.path, siblingPath);
  assert.equal(fs.statSync(siblingPath).size, sibling.size);
  assert.equal(hash(siblingPath), sibling.sha256);
  assert.equal(fs.existsSync(archivePath), false);
  assert.equal(fs.existsSync(heldArchivePath), false);
  const dir = 'local-state/vortex-agent-build/receipts/';
  const stem = dir + requestId;
  const attempt = read(stem + '.attempt.json'), completion = read(stem + '.completion.json');
  assert.ok(receipts.validAttempt(attempt) && receipts.validCompletion(completion, attempt));
  assert.equal(attempt.operation, 'retire_download');
  assert.equal(attempt.parameters.downloadId, observed.downloadId);
  assert.equal(attempt.parameters.archivePath, archivePath);
  assert.equal(attempt.parameters.manifestSHA256, observed.manifestBefore.sha256);
  const { receiptVersion, at, gameId, profileId, ...acknowledgement } = completion;
  assert.equal(gameId, attempt.gameId);
  assert.equal(profileId, attempt.profileId);
  assert.deepEqual(acknowledgement, observed.completed);
  const stageIntent = read(stem + '.retirement-stage-intent.json');
  assert.deepEqual(stageIntent, { schema:'vortex-download-retirement-intent/1', requestId,
    downloadId:observed.downloadId, archivePath, heldArchivePath, archiveGenerationSHA256:attempt.parameters.archiveGenerationSHA256,
    sha256:target.sha256, size:target.size, sourceNodeId:observed.originalBefore.filesystemId });
  assert.deepEqual(read(stem + '.retirement-stage-result.json'), { ...stageIntent, stageVerified:true });
  assert.deepEqual(read(stem + '.retirement-recycle-intent.json'), stageIntent);
  assert.deepEqual(read(stem + '.retirement-recycle-result.json'), { ...stageIntent,
    downloadRecordRemoved:true,recycled:true,recycleEntryVerified:true });
  assert.equal(hash(path.join(root, stem + '.retirement-recycle-result.json')), completion.recycleProofSHA256);
  verifyRetirementRecycleEntry(stageIntent, Date.parse(attempt.at));
  const [consumer, stale] = observed.refused;
  assert.equal(observed.refused.length, 2);
  assert.equal(consumer.requestId, sibling.requestId);
  assert.ok(['DOWNLOAD_RETIRE_TARGET_IN_USE', 'DOWNLOAD_RETIRE_INSTALLED_LINK_PRESENT'].includes(consumer.error));
  assert.deepEqual(stale, { requestId: `dr_${stamp}_stale`, error:'DOWNLOAD_RETIRE_ARCHIVE_PIN_CHANGED' });
  for (const {requestId: refusedId,error} of observed.refused) {
    const attempted = read(dir + refusedId + '.attempt.json'), failed = read(dir + refusedId + '.failed.json');
    assert.ok(receipts.validAttempt(attempted) && receipts.validFailure(failed, attempted));
    assert.equal(failed.errorCode, error);
    assert.equal(failed.effectsMayHaveOccurred, false);
    assert.equal(fs.existsSync(path.join(root, dir + refusedId + '.completion.json')), false);
    assert.equal(fs.existsSync(path.join(root, dir + refusedId + '.retirement-stage-intent.json')), false);
  }
}
if (cleanup) {
  assert.equal(receipt.nexusReuse.status,'fixture-only');
  const {first,repeat,reviewSHA256}=event('cleanup-batch-verified');
  assert.match(reviewSHA256,/^[a-f0-9]{64}$/);
  const {requestId,downloadId}=event('native-download-retirement');
  for(const [observed,status] of [[first,'verified'],[repeat,'previously_verified']])
    assert.deepEqual(observed,{status:'completed',results:[{requestId,downloadId,status}]});
} else if (isolated) {
  assert.equal(receipt.nexusReuse.status,'synthetic');
  assert.equal(receipt.nexusReuse.actualNexusDownload,false);
}
let trackedSwitchEvidence;
if (trackedBatch || trackedRemainder || ownerSwitch) {
  assert.ok(!receipt.events.some(row=>/^tracked-(zip|rar5)-/.test(row.phase)));
  const prefix=trackedSwitch?'tracked-switch':ownerSwitch?'owner-switch':trackedRemainder?'tracked-remainder':'tracked-batch';
  const preflight=event(prefix+'-client-preflight');
  const batchPhases=['tracked-batch-intent','tracked-batch-result','tracked-batch-disabled'];
  const switchPhases=['owner-switch-baseline',...['forward','reverse'].flatMap(direction=>
    ['intent','result','flags','deployed'].map(phase=>'owner-switch-'+direction+'-'+phase))];
  const phases=trackedSwitch?['tracked-switch-start',...batchPhases,'tracked-switch-installed',
    'tracked-switch-controls',...switchPhases]:ownerSwitch?switchPhases
    :trackedRemainder?['intent','stopped','reviewed','preflight','result','disabled'].map(phase=>prefix+'-'+phase)
    :batchPhases;
  assert.deepEqual(receipt.events.map(row=>row.phase).filter(phase=>/^(?:tracked-(?:batch|remainder|switch)|owner-switch)-/.test(phase)),
    [prefix+'-client-preflight',...phases]);
  if(trackedSwitch) {
    const times=phases.map(name=>Date.parse(event(name).at));
    assert.ok(times.every((time,i)=>Number.isFinite(time) && (!i || time>=times[i-1])));
    assert.ok(Date.parse(rollback.at)<=times[0] && times.at(-1)<=Date.parse(receipt.finished));
  }
  const order=[preflight,install,rollback,...phases.map(event)].map(row=>receipt.events.indexOf(row));
  assert.deepEqual(order,[...order].sort((a,b)=>a-b));
  assert.equal(preflight.nativeEffects,false); assert.equal(preflight.entry,'session.mjs');
  assert.equal(preflight.fixtureWorkerSha256,input.fixtureWorkerSha256);
  assert.deepEqual(preflight.sources,input.planClientSources);
  assert.equal(input.planClientRoot,path.join(root,'batch-client'));
  assert.deepEqual(fs.readdirSync(input.planClientRoot).sort(),Object.keys(input.planClientSources).sort());
  for (const name of ['session.mjs','plan-journal.mjs','bridge.mjs','tracked-batch.cjs','receipts.cjs'])
    assert.ok(Object.hasOwn(input.planClientSources,name),name);
  for (const [name,pin] of Object.entries(input.planClientSources)) {
    assert.match(name,/^[a-zA-Z0-9_.-]+\.(?:mjs|cjs|json)$/);
    const file=path.join(input.planClientRoot,name),stat=fs.lstatSync(file,{bigint:true});
    assert.equal(pinOrdinaryFile(file,1024*1024).sha256,pin.sha256);
    assert.equal([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'),pin.generation);
    assert.equal(hash(path.join(path.dirname(fileURLToPath(import.meta.url)),name)),pin.sha256);
  }
  const health=event('authenticated-native-health').health;
  if(ownerSwitch) trackedSwitchEvidence=verifyOwnerSwitch(input,health,event);
  else if(trackedRemainder) verifyTrackedRemainder(input,health,event);
  else verifyTrackedBatch(input,health,event('tracked-batch-intent'),event('tracked-batch-result').result,event('tracked-batch-disabled'));
} else if (isolated && !cleanup) {
  assert.ok(!receipt.events.some(row=>/^(?:tracked-(?:batch|remainder|switch)|owner-switch)-/.test(row.phase)));
  const phase = trackedRar5 ? 'tracked-rar5' : 'tracked-zip';
  assert.ok(!receipt.events.some(row => row.phase.startsWith(trackedRar5 ? 'tracked-zip-' : 'tracked-rar5-')));
  const observed = event(phase + '-disabled-and-rollback');
  const archive = verifyTrackedFixtureDisk(input), modId = archive.modId, prefix = input.runId + '_tracked_';
  assert.ok(receipt.events.indexOf(observed) > receipt.events.indexOf(rollback));
  assert.equal(observed.requestId, prefix + 'install');
  assert.equal(observed.modId, modId);
  for (const [key, expected] of Object.entries({
    archiveFiles: 35, stagedFiles: 34, documentFiles: 1, hardlinks: 34, dispatches: 1, imports: 0,
    disabled: true, staleRefused: true, reconciled: true, duplicateRefused: true, restored: true,
  })) assert.equal(observed[key], expected, key);
  const receiptsDir = 'local-state/vortex-agent-build/receipts/';
  const steps = { install: trackedRar5 ? 'install_tracked_nexus_rar5' : 'install_tracked_nexus_zip',
    enable: 'set_mods_enabled', deploy: 'deploy_mods',
    disable: 'set_mods_enabled', restore: 'deploy_mods' };
  const expectedFiles = [prefix+'stale.attempt.json',prefix+'stale.failed.json'];
  const stale=read(receiptsDir+expectedFiles[0]), failure=read(receiptsDir+expectedFiles[1]);
  assert.ok(receipts.validAttempt(stale) && receipts.validFailure(failure,stale));
  assert.equal(stale.requestId,prefix+'stale');
  assert.equal(stale.operation,steps.install);
  assert.equal(stale.parameters.reviewSHA256,'0'.repeat(64));
  assert.equal(failure.errorCode,trackedRar5 ? 'TRACKED_RAR5_REVIEW_CHANGED' : 'TRACKED_ZIP_REVIEW_CHANGED');
  assert.equal(failure.effectsMayHaveOccurred,false);
  const plan=event(phase+'-plan').plan;
  assert.equal(plan.modId,modId);
  assert.equal(plan.downloadId,observed.downloadId);
  assert.equal(plan.unclaimedAcrossGames,true);
  assert.equal(plan.nativeEffects,false);
  assert.equal(plan.archiveCRCVerified,true);
  assert.equal(plan.conflictsChecked,true);
  assert.equal(plan.archiveOnlyDocuments,true);
  assert.equal(plan.archiveFiles,35);
  assert.equal(plan.payloadFilesVerified,34);
  assert.equal(plan.documentFiles,1);
  let last = Date.parse(failure.at);
  for (const [step, operation] of Object.entries(steps)) {
    const requestId = prefix + step;
    expectedFiles.push(requestId + '.attempt.json', requestId + '.completion.json');
    const attempt = read(receiptsDir + requestId + '.attempt.json');
    const completion = read(receiptsDir + requestId + '.completion.json');
    assert.ok(receipts.validAttempt(attempt) && receipts.validCompletion(completion, attempt), step);
    assert.equal(attempt.operation, operation); assert.equal(attempt.requestId, requestId);
    assert.equal(attempt.profileId, 'native-agent-fixture'); assert.equal(attempt.gameId, 'cyberpunk2077');
    assert.ok(Date.parse(attempt.at) >= last); last = Date.parse(completion.at);
    if (step === 'install') {
      assert.equal(attempt.parameters.sha256, archive.sha256);
      assert.equal(attempt.parameters.size, archive.bytes);
      assert.equal(completion.reviewSHA256, attempt.parameters.reviewSHA256);
      assert.deepEqual(attempt.parameters,{...stale.parameters,requestId,reviewSHA256:plan.reviewSHA256});
      assert.equal(completion.downloadId, observed.downloadId); assert.equal(completion.modId, modId);
      assert.equal(completion.nexusModId, 990001); assert.equal(completion.nexusFileId, 990002);
      assert.equal(completion.enabled, false); assert.equal(completion.installedRecordVerified, true);
      assert.equal(completion.archiveSha256Verified, true); assert.equal(completion.payloadFilesVerified, 34);
      assert.equal(completion.documentFiles, 1);
    } else if (operation === 'set_mods_enabled') {
      assert.deepEqual(completion.modIds, [modId]); assert.equal(completion.enabled, step === 'enable');
    }
  }
  assert.deepEqual(fs.readdirSync(input.adapterReceipts).filter(name => name.startsWith(prefix)).sort(), expectedFiles.sort());
}
const proof = { passed: true, root, ...(trackedSwitch?{trackedSwitchEvidence}:{}), checks: ['native import/install', 'authenticated compiled agent enable/deploy/disable/restore', 'manifest ownership', 'deployed hardlink identity', 'original hash and filesystem identity restored', 'post-shutdown game/staging hashes', 'ZIP size/SHA-256/CRC',
  input.ownLocalPlan ? 'eleven durable completions without unresolved marker' : completionSuffixes.length === 5 ? 'five durable completions without unresolved marker' : 'four durable completions without unresolved marker',
  ...(input.withExistingMod ? ['existing mod/flags/staged identity preserved', 'same-archive collision refused before effects'] : []),
  ...(input.installRoute === 'mcp-local-archive' ? ['live bounded install diagnostics and retained sidecar bound to original attempt'] : []),
  ...(input.installedReadbackRequired ? ['authenticated profile, mod, download, lifecycle and fingerprint readback before activation'] : []),
  ...(input.ownLocalPlan ? ['actual two-ZIP runPlan with disabled installation checkpoints, strict receipts/journal, one final deployment and independent restoration'] : []),
  ...(input.candidateAssessment ? ['built native candidate assessment: compatible/conflict/choices/ignored/pending-profile, immutable state and no payload authority'] : []),
  ...(trackedSwitch
    ? ['isolated stock host, two disabled tracked ZIP and RAR5 installations before synthetic rollback controls',
      'same 68 staged files across two version switches, preserved inactive profile and separate DEV',
      '69 deployed hardlinks, then 3 after undo, three journals and no replay']
    : ownerSwitch
    ? ['isolated stock host, native synthetic versions with a shared script path and a separate DEV control',
      'forward and reverse plans with four verified flag receipts, two inspected journals and no implicit deployment',
      'manual deployments, active hardlink identity, DEV preservation and independently verified rollback bytes']
    : trackedRemainder
    ? ['isolated stock host and copied session client, stopped after the confirmed ZIP installation',
      'one separately reviewed RAR5 remainder, original request IDs and two canonical linked journals',
      'two disabled installations, 68 staged files, two original documents, both replays refused before RPC']
    : trackedBatch
    ? ['isolated stock host and copied session client, authenticated synthetic ZIP and RAR5 batch',
      'two disabled installations, 68 staged files, two archive-only documents, two receipts with chained state pins',
      'protected state preserved, no batch import or deployment, duplicate plan stopped before RPC']
    : cleanup ? ['isolated 2.12 cleanup batch, verified archive retirement and receipt-only repeat']
    : isolated
    ? ['isolated stock executable and ASAR, test support copy and process census only',
      trackedRar5 ? 'synthetic stored RAR5 with all header and member CRCs' : 'synthetic FAT/Deflate ZIP with 0644 attributes',
      '35 archive hashes, 34 staged scripts, archive-only document and five verified completions',
      'stale review refused before effects, single tracked dispatch without reimport, duplicate refused, restored empty deployment']
    : before.mode === 'stopped'
    ? ['ordinary host stayed stopped at observation checkpoints', 'ordinary deployment manifest and operation-marker state preserved',
      ...(input.installRoute === 'mcp-local-archive' ? ['authenticated local install readiness and inactive fixture collection session'] : [])]
    : ['ordinary health/profile/mod inventory/manifest/process preservation',
      ...(input.hostVersion ? ['reviewed host files and operation-marker state preserved',
        'authenticated local install readiness and inactive fixture collection session'] : [])]),
  ...(nativeDialogObserved ? ['authenticated native dialog queue read'] : []),
  ...(rendererActivity.length ? ['authenticated background Install Now and Done renderer markers'] : []),
  ...(activityWatch.length ? ['authenticated collection activity observed exact native queue open/close for each reviewed response'] : []),
  ...(input.wizardProbe?.releaseStateProbe && !input.wizardProbe?.privateStage?.sameRenderer ? ['authenticated release state matches the native installed collection and member records after Done'] : []),
  ...(input.wizardProbe?.releaseCaptureProbe && !input.wizardProbe?.privateStage?.sameRenderer ? ['combined native and physical release snapshot survives loss of its original response'] : []),
  ...(input.wizardProbe?.privateStage && !input.wizardProbe.privateStage.sameRenderer
    ? ['private native staging rejects a changed state digest and durably binds the exact before snapshot'] : []),
  ...(input.wizardProbe?.privateStage?.retirement ? ['stock Remove collection retired only the disabled root and its own archive with exact keeper and retained member state'] : []),
  ...(input.wizardProbe?.privateStage?.restart ? ['new stock renderer reconciles the private stage and verifies the disabled root from the original release plan'] : []),
  ...(input.wizardProbe?.privateStage?.sameRenderer ? (input.wizardProbe.privateStage.sameRenderer.patchVariant
    ? ['stock patch variant retains rollback owner and profile; verified Start, Done and deployed patched hardlink']
    : input.wizardProbe.privateStage.sameRenderer.stalePatch
    ? ['stock private Stage plus exact native archive-owner match exposes stale patch before a Start intent or effect']
    : input.wizardProbe.privateStage.sameRenderer.previous
      ? ['stock private previous-version question lacks an explicit native target profile; typed tool holds without an intent or answer']
      : ['stock private Stage, Install Now, Done, deployment and conflict scan complete in one renderer'])
    : input.wizardProbe?.privateStage?.pause ? ['stock private Pause retains exact history, staged root and protected metadata with no Done']
    : input.wizardProbe?.privateStage?.lifecycle ? ['private stock Start, Done, deployment and conflict scan complete the same pinned release chain'] : []),
  ...(input.wizardProbe?.privateStage?.reuse ? ['stock selected the historical archive owner and finished the same session using a separately pinned proof of identical payload'] : []),
  ...(input.wizardProbe?.privateStage?.reuse?.recoverAfterRefusal
    ? ['automated review preparation and no-effect archive refusal recovery preserve the original intent and receipts in the same session'] : []),
  ...(patchEvidence ? ['stock owned binary patches: original bytes, native postprocessing and complete independent staging/manifest/game observations']
    : input.wizardProbe && !input.wizardProbe.privateStage?.sameRenderer
    ? ['stock required bundles: authenticated Install Now and finish receipts, native history, staged/deployed bytes, manifest and hardlink',
      ...(input.wizardProbe.manualOptional ? ['stock No Thanks followed by one selected member installation with independent archive, manifest and hardlink evidence']
        : input.wizardProbe.optionalMember ? ['stock No Thanks: exact ignored member and no installed or deployed optional payload'] : [])] : []),
  ...(input.nativeDialogProbe ? ['authenticated Cancel reached the stock renderer callback with remember=false'] : []),
  ...(allNativeDialogActions ? ['authenticated Ignore and Update current profile reached synthetic stock renderer callbacks with remember=false, exact control and ordinary receipts, and unchanged fixture profiles/mods'] : []),
  ...(input.inputLoaderProbe ? ['exact Input Loader archive imported and installed disabled with staged-byte verification'] : []),
  ...(input.downloadRetirementProbe ? ['stock download watcher removed the exact archive record; post-exit Recycle Bin bytes and metadata, sibling, profile and manifest verified; installed consumer and stale pins refused before effects'] : []),
  'clean native shutdown'], nexusReuse: receipt.nexusReuse, ...(patchEvidence ? { patchEvidence } : {}), at: new Date().toISOString() };
if (mode !== '--check-only') fs.writeFileSync(path.join(root, 'independent-verification.json'), JSON.stringify(proof, null, 2), { flag: 'wx' });
console.log(JSON.stringify(proof));
