import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { captureProofHelpers } from './prepare-read-capture.mjs';
const require = createRequire(import.meta.url);
const { createScopePolicy } = require('./tracked-nexus-policy.cjs');
const { ACTIVE, TERMINAL } = require('./download-identity.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(fs.readFileSync(path.join(here, 'tracked-nexus-template.json')));
const scratch = path.resolve(here, '../../../local-state');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const need = (v, code) => { if (!v) throw Error(code); };
const ownerNames = ['install-settlement.cjs', 'tracked-nexus-policy.cjs', 'physical-proof.cjs', 'payload-size-proof.cjs'];
// This private-overlay admission helper is not reachable from the Nexus engine.
const referenceModules = Object.keys(catalog.modules).filter(n => n !== 'deferred-policy.cjs');
const scopeAlias = Buffer.from("'use strict';\nmodule.exports=require('./tracked-nexus-policy.cjs').createScopePolicy(require('./scope-pins.json'));\n");
const baseMap = [['index.js', 'index.prepared.js'], ['info.json', 'info.json'],
  ['reviewed.json', 'reviewed.json'], ['frozen.json', 'frozen.json']];
function ordinary(file) {
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    try { need(!fs.lstatSync(current).isSymbolicLink(), 'TRACKED_KIT_REPARSE_PATH'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (current === path.dirname(current)) return;
  }
}
function absolute(value) {
  need(typeof value === 'string' && path.isAbsolute(value), 'ABSOLUTE_TRACKED_KIT_PATH_REQUIRED');
  const result = path.resolve(value); ordinary(result);
  need(!/[\\/]vortex[\\/]plugins(?:[\\/]|$)/i.test(result), 'ACTIVE_TRACKED_KIT_PATH_REFUSED');
  return result;
}
function read(file, maxBytes = 1024 * 1024) {
  ordinary(file); const stat = fs.lstatSync(file);
  need(stat.isFile() && stat.size <= maxBytes, 'ORDINARY_BOUNDED_KIT_INPUT_REQUIRED');
  return fs.readFileSync(file);
}
function readKitFile(dir, name) {
  // Bound collection inventories can exceed source-module limits.
  const maxBytes = ['reviewed.prepared.json', 'reviewed.json'].includes(name)
    ? 8 * 1024 * 1024 : 1024 * 1024;
  return read(path.join(dir, name), maxBytes);
}
function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !path.isAbsolute(a) || !path.isAbsolute(b)) return false;
  const normalize = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  return normalize(a) === normalize(b);
}
function once(source, old, replacement) {
  need(source.split(old).length === 2, 'UNSUPPORTED_TRACKED_TEMPLATE');
  return source.replace(old, replacement);
}

export function adaptTrackedIndex(input) {
  need(sha(input) === catalog.entrySHA256, 'TRACKED_REFERENCE_ENTRY_DRIFT');
  let text = input.toString('utf8');
  // Stock InstallManager picks the first matching non-ignored requires for each owner.
  text = once(text, ".find(r=>r.type==='requires'&&util.testModReference(old,r.reference))",
    ".find(r=>r.type==='requires'&&r.ignored!==true&&util.testModReference(old,r.reference))");
  text = once(text, 'baseline.packages.length===2',
    'Array.isArray(baseline.packages)&&baseline.packages.length===cfg.reviewedPackages.length');
  text = once(text, "baseline.packages.forEach(targetPackage);must(new Set(baseline.packages.map(p=>p.nexusModId)).size===2&&new Set(baseline.packages.map(p=>p.expectedModId)).size===2,'DUPLICATE_PACKAGE_TARGETS');",
    "require('./scope-policy.cjs').completeScope(baseline.packages);");
  text = once(text, "let originalProfiles,originalDownloads,transferStart", "let settlementSequence=0;\nlet originalProfiles,originalDownloads,transferStart");
  const physical = /function physical\(file\)\{[^\r\n]+\}/g;
  need([...text.matchAll(physical)].length === 1 && text.includes('physicalCache.get(file)'), 'UNSUPPORTED_TRACKED_TEMPLATE');
  text = text.replace(physical, "const physical=require('./physical-proof.cjs').createPhysicalReader({fs,hash,cache:physicalCache});");
  need(text.split('hash(cfg.appAsar)===cfg.appAsarSHA256').length === 3, 'UNSUPPORTED_TRACKED_TEMPLATE');
  text = text.replaceAll('hash(cfg.appAsar)===cfg.appAsarSHA256', 'physical(cfg.appAsar).sha256===cfg.appAsarSHA256');
  text = once(text, 'now:()=>Date.now(),pkg,expectedSize,timeoutMs:30000,quietMs:3000',
    "now:()=>Date.now(),pkg,expectedSize,sizeSource:'verified-payload',expectedDownloadId:downloadId,expectedType:pkg.expectedType,record:event=>save(pkg.key+'-settlement-'+(++settlementSequence),event),timeoutMs:30000,quietMs:3000");
  text = once(text, "return {record:current,flags:state.persistent.profiles[baseline.health.profileId].modState||{}};",
    "return {verifiedPayloadBytes:require('./payload-size-proof.cjs').verifiedPayloadBytes(tree(stageRoot),pkg.payload),record:{...current,id},flags:state.persistent.profiles[baseline.health.profileId].modState||{}};");
  text = once(text, 'expectedSize=folderBytes(stageRoot)',
    "expectedSize=require('./payload-size-proof.cjs').verifiedPayloadBytes(files,pkg.payload)");
  text = once(text, "m?.state==='installed'&&m.archiveId===downloadId&&m.installationPath===pkg.expectedModId",
    "m?.state==='installed'&&(m.id===undefined||m.id===pkg.expectedModId)&&m.archiveId===downloadId&&m.installationPath===pkg.expectedModId&&m.type===pkg.expectedType");
  text = once(text, "const accepted=new Map(),acceptedPayloads=new Map(),seenDialogs=new Set();",
    "const accepted=new Map(),acceptedPayloads=new Map(),seenDialogs=new Set();let downloadLifecycle,stopBoundary;");
  text = once(text, "const {normalizeProfiles,preserveDownloads,verifyAcceptedTransfers}=require('./transfer-policy.cjs');",
    "const {normalizeProfiles,verifyAcceptedTransfers}=require('./transfer-policy.cjs');");
  text = once(text, "preserveDownloads(originalDownloads,s.persistent.downloads.files,baseline.packages,allowedNew);",
    "downloadLifecycle.check(s.persistent.downloads.files);");
  text = once(text, "const downloadsProof=preserveDownloads(originalDownloads,finalState.persistent.downloads.files,baseline.packages,allowedNew);",
    "const downloadsProof=downloadLifecycle.check(finalState.persistent.downloads.files,{final:true});");
  text = once(text, "transferStart=Date.now();baseline.profilesDigest=digest(initial.persistent.profiles);",
    "transferStart=Date.now();baseline.profilesDigest=digest(initial.persistent.profiles);\n"
    + "downloadLifecycle=require('./tracked-nexus-policy.cjs').createDownloadLifecycle({beforeDownloads:initial.persistent.downloads.files,packages:baseline.packages,gameId:baseline.health.gameId,profileId:baseline.health.profileId,mode:'direct'});\n"
    + "stopBoundary=require('./settlement.cjs').createNativeStopBoundary({api,gameId:baseline.health.gameId,profileId:baseline.health.profileId,downloadIds:baseline.packages.map(p=>p.requiredDownloadId),assertOwned:()=>guard(undefined,true),record:save,ProcessCanceled:util.ProcessCanceled});");
  text = once(text, "sameNativeMetadataCacheKey:true});guard();",
    "sameNativeMetadataCacheKey:true});guard();return verified.inputs;");
  text = once(text, "api.onAsync('will-install-mod',async(game,id,mod,info)=>{try{",
    "api.onAsync('will-install-mod',async(game,id,mod,info)=>{stopBoundary?.will(game,id);try{");
  text = once(text, "await validateNativePrevious(info);hookSeen=true;}catch(e){fatal=e;throw e;}});",
    "const identity=await validateNativePrevious(info);downloadLifecycle.will(id,info,identity);hookSeen=true;}catch(e){fatal=e;throw stopBoundary?stopBoundary.fail(e):e;}});");
  text = once(text, "api.onAsync('will-deploy',()=>{", "api.onAsync('will-deploy',(profile)=>{stopBoundary?.deploy(profile);");
  text = once(text, "return new Promise(()=>{});});",
    "throw stopBoundary?stopBoundary.fail(fatal):new util.ProcessCanceled('EARLY_DEPLOY_PERMANENT_HOLD');});");
  text = once(text, "}catch(e){const failedPhase=phase;active=false;",
    "}catch(e){const failedPhase=phase;fatal=e;stopBoundary?.fail(e);active=false;");
  text = text.replace('exact three final-cutoff official tracked updates', 'exact reviewed bounded official tracked updates')
    .replaceAll('ALL2_NATIVE_SIMULATION_MAPPING_DIFFERS_NO_INSTALL', 'ALL_BATCH_NATIVE_SIMULATION_MAPPING_DIFFERS_NO_INSTALL')
    .replaceAll('all2-simulations-accepted', 'all-batch-simulations-accepted');
  return Buffer.from(text);
}

export function scopeFromHeld(plan) {
  need(plan && plan.activationApproved === false && plan.activationHold === true
    && plan.allActivationHold === true && plan.freshActualBaselineBound === false
    && plan.noEffects === true && plan.materializationPermitted === false
    && typeof plan.ownStableCPIncluded === 'boolean'
    && ['health', 'pluginPath', 'baselineFile', 'baselineSHA256', 'rootApproval'].every(k => plan[k] === null), 'UNBOUND_NEXUS_PLAN_REQUIRED');
  const rows = plan.reviewedPackages;
  need(Array.isArray(rows) && rows.length > 0 && rows.length <= 4, 'BOUNDED_NEXUS_SCOPE_REQUIRED');
  const own = rows.some(p => p?.nexusModId === 35196);
  need(plan.ownStableCPIncluded === own && (!own || rows.length === 1
    && /^[a-f0-9]{40}$/.test(plan.ownSourceCommit || '')
    && /^[a-f0-9]{64}$/.test(plan.ownSourceProofSHA256 || '')), 'SEPARATE_PUBLISHED_OWN_BATCH_REQUIRED');
  const pins = {};
  for (const row of rows) {
    need(row && Number.isSafeInteger(row.nexusModId) && row.nexusModId > 0
      && !Object.hasOwn(pins, row.nexusModId)
      && typeof row.sourceVersion === 'string' && row.sourceVersion.trim().length > 0
      && row.sourceVersion.length <= 200 && !/[\x00-\x1f\x7f]/.test(row.sourceVersion)
      && ['requiredDownloadId', 'nativeTargetId', 'nativePreviousId', 'expectedEnabled', 'payloadProjection']
        .every(k => row[k] === null), 'EXACT_UNBOUND_NEXUS_ITEM_REQUIRED');
    pins[row.nexusModId] = { nexusFileId: row.nexusFileId, size: row.officialBytes,
      sha256: row.officialSHA256, version: row.sourceVersion };
  }
  createScopePolicy(pins);
  return pins;
}

function runtimeFiles(contents) {
  return [...contents.keys()].filter(n => n.endsWith('.cjs') || n === 'scope-pins.json');
}
function ownerContent() {
  return new Map([...ownerNames.map(n => [n, read(path.join(here, n))]),
    ['settlement.cjs', read(path.join(here, 'tracked-nexus-settlement.cjs'))],
    ['preference-policy.cjs', read(path.join(here, 'tracked-preferences.cjs'))], ['scope-policy.cjs', scopeAlias]]);
}
export function prepareTracked({ reference, planFile, planSha256, output, apply = false }) {
  need(typeof apply === 'boolean', 'INVALID_TRACKED_PREPARATION_ARGUMENTS');
  reference = absolute(reference); planFile = absolute(planFile); output = absolute(output);
  need(inside(scratch, output) && output !== scratch && !inside(reference, output), 'TRACKED_OUTPUT_ROOT_REFUSED');
  need(!fs.existsSync(output), 'TRACKED_OUTPUT_EXISTS');
  need(!fs.readdirSync(reference).some(n => /^(?:reviewed\.json|attempt\.json|failed\.json|completed\.json|HOST-)/.test(n)), 'ATTEMPTED_TRACKED_REFERENCE_REFUSED');
  const planBytes = read(planFile);
  need(/^[a-f0-9]{64}$/.test(planSha256 || '') && sha(planBytes) === planSha256, 'TRACKED_PLAN_PIN_MISMATCH');
  const plan = JSON.parse(planBytes), pins = scopeFromHeld(plan), contents = new Map();
  const original = read(path.join(reference, catalog.entry));
  need(sha(original) === catalog.entrySHA256, 'TRACKED_REFERENCE_ENTRY_DRIFT');
  const owners = ownerContent();
  for (const name of referenceModules) {
    // These three legacy policies are replaced unconditionally below. Admit
    // the maintained owner directly, preserving runtime order and its pins.
    if (owners.has(name)) { contents.set(name, owners.get(name)); continue; }
    const hash = catalog.modules[name];
    const bytes = read(path.join(reference, name));
    need(sha(bytes) === hash, 'TRACKED_REFERENCE_MODULE_DRIFT'); contents.set(name, bytes);
  }
  contents.set('reference-index.js', original);
  contents.set('index.prepared.js', adaptTrackedIndex(original));
  for (const [name, bytes] of owners) contents.set(name, bytes);
  contents.set('scope-pins.json', Buffer.from(JSON.stringify(pins, null, 2) + '\n'));
  const runtime = runtimeFiles(contents);
  const held = { purpose: 'tracked-nexus-native-install/1', activationApproved: false, activationHold: true, allActivationHold: true,
    freshActualBaselineBound: false, noEffects: true, materializationPermitted: false,
    control: output, pluginPath: null, health: null, baselineFile: null, baselineSHA256: null,
    ownStableCPIncluded: plan.ownStableCPIncluded, ownSourceCommit: plan.ownSourceCommit ?? null,
    ownSourceProofSHA256: plan.ownSourceProofSHA256 ?? null, sourcePlanSHA256: planSha256,
    identityModulePins: Object.fromEntries(runtime.map(n => [n, sha(contents.get(n))])),
    helperSHA256: sha(contents.get('index.prepared.js')),
    reviewedPackages: plan.reviewedPackages.map(p => ({ key: `${p.nexusModId}-${p.nexusFileId}`,
      nexusModId: p.nexusModId, nexusFileId: p.nexusFileId, bytes: p.officialBytes, sha256: p.officialSHA256,
      version: p.sourceVersion, acceptedVersions: [p.sourceVersion], requiredDownloadId: null,
      expectedModId: null, expectedPreviousModId: null, expectedPreviousCaptured: false,
      expectedType: null, expectedEnabled: null, oldEnabledModIds: null, payload: null })),
  };
  held.modulePins = { ...held.identityModulePins };
  contents.set('reviewed.prepared.json', Buffer.from(JSON.stringify(held, null, 2) + '\n'));
  contents.set('COPY-MAP.prepared.json', Buffer.from(JSON.stringify(
    [...baseMap, ...runtime.map(n => [n, n])].map(([destination, source]) => ({ source, destination,
      sha256: contents.has(source) ? sha(contents.get(source)) : null })), null, 2) + '\n'));
  const contract = { schema: 'tracked-nexus-kit/1', referenceSHA256: catalog.entrySHA256, planSHA256: planSha256,
    ownStableCPIncluded: plan.ownStableCPIncluded, ownSourceCommit: plan.ownSourceCommit ?? null,
    ownSourceProofSHA256: plan.ownSourceProofSHA256 ?? null,
    scopePins: pins, runtime, files: Object.fromEntries([...contents].map(([n, b]) => [n, sha(b)])),
    activationGranted: false, nativeEffects: false };
  contents.set('TRACKED-NEXUS-KIT.json', Buffer.from(JSON.stringify(contract, null, 2) + '\n'));
  if (apply) {
    ordinary(output); fs.mkdirSync(output);
    for (const [name, bytes] of contents) {
      const file = path.join(output, name); ordinary(file); fs.writeFileSync(file, bytes, { flag: 'wx' });
    }
  }
  return { status: apply ? 'tracked-kit-held' : 'plan', output, files: contents.size,
    packages: plan.reviewedPackages.length, runtime: runtime.length, activationGranted: false, nativeEffects: false };
}

export function verifyTracked(value, { materialization = false } = {}) {
  const dir = absolute(value), contract = JSON.parse(read(path.join(dir, 'TRACKED-NEXUS-KIT.json')));
  need(contract.schema === 'tracked-nexus-kit/1' && contract.activationGranted === false
    && contract.nativeEffects === false && contract.referenceSHA256 === catalog.entrySHA256
    && contract.files && Object.keys(contract.files).length <= 64 && Array.isArray(contract.runtime), 'INVALID_TRACKED_KIT');
  const owners = ownerContent();
  const requiredRuntime = [...new Set([...referenceModules, ...owners.keys(), 'scope-pins.json'])].sort();
  need(JSON.stringify([...contract.runtime].sort()) === JSON.stringify(requiredRuntime), 'TRACKED_RUNTIME_SET_DIFFERS');
  const required = [...requiredRuntime, 'reference-index.js', 'index.prepared.js', 'reviewed.prepared.json', 'COPY-MAP.prepared.json'].sort();
  need(JSON.stringify(Object.keys(contract.files).sort()) === JSON.stringify(required), 'TRACKED_FILE_SET_DIFFERS');
  for (const [name, pin] of Object.entries(contract.files)) {
    need(/^[a-zA-Z0-9.-]+$/.test(name) && /^[a-f0-9]{64}$/.test(pin), 'INVALID_TRACKED_KIT_PIN');
    const bytes = readKitFile(dir, name);
    if (name !== 'reviewed.prepared.json') need(sha(bytes) === pin, 'TRACKED_KIT_DRIFT');
    if (owners.has(name)) need(pin === sha(owners.get(name)), 'STALE_TRACKED_KIT');
    else if (Object.hasOwn(catalog.modules, name)) need(pin === catalog.modules[name], 'TRACKED_REFERENCE_MODULE_DRIFT');
  }
  const original = read(path.join(dir, 'reference-index.js'));
  need(sha(original) === catalog.entrySHA256
    && sha(adaptTrackedIndex(original)) === contract.files['index.prepared.js'], 'TRACKED_ENTRY_CONTRACT_DIFFERS');
  const pins = JSON.parse(read(path.join(dir, 'scope-pins.json')));
  need(JSON.stringify(pins) === JSON.stringify(contract.scopePins), 'TRACKED_SCOPE_DIFFERS');
  const policy = createScopePolicy(pins);
  const cfg = JSON.parse(readKitFile(dir, 'reviewed.prepared.json'));
  need(cfg.purpose === 'tracked-nexus-native-install/1' && cfg.activationApproved === false && cfg.activationHold === true && cfg.allActivationHold === true
    && cfg.noEffects === true && cfg.ownStableCPIncluded === contract.ownStableCPIncluded
    && cfg.ownSourceCommit === contract.ownSourceCommit && cfg.ownSourceProofSHA256 === contract.ownSourceProofSHA256,
    'TRACKED_HOLD_REQUIRED');
  need(cfg.helperSHA256 === contract.files['index.prepared.js'] && cfg.identityModulePins
    && JSON.stringify(Object.keys(cfg.identityModulePins).sort()) === JSON.stringify(requiredRuntime)
    && requiredRuntime.every(n => cfg.identityModulePins[n] === contract.files[n]), 'TRACKED_BINDING_PINS_DIFFER');
  need(cfg.sourcePlanSHA256 === contract.planSHA256 && cfg.modulePins
    && JSON.stringify(Object.keys(cfg.modulePins).sort()) === JSON.stringify(requiredRuntime)
    && requiredRuntime.every(n => cfg.modulePins[n] === contract.files[n]), 'TRACKED_BINDING_PINS_DIFFER');
  need(Array.isArray(cfg.reviewedPackages) && cfg.reviewedPackages.length === Object.keys(pins).length
    && new Set(cfg.reviewedPackages.map(p => p.nexusModId)).size === cfg.reviewedPackages.length
    && cfg.reviewedPackages.every(p => { const x = pins[p.nexusModId]; return x && p.nexusFileId === x.nexusFileId
      && p.bytes === x.size && p.sha256 === x.sha256 && p.version === x.version; }), 'TRACKED_BINDING_SCOPE_DIFFERS');
  const requiredConfigKeys = [...new Set([...adaptTrackedIndex(original).toString().matchAll(/cfg\.([A-Za-z0-9_]+)/g)].map(m => m[1]))];
  const missingBindings = requiredConfigKeys.filter(k => cfg[k] === undefined || cfg[k] === null);
  if (cfg.health === undefined || cfg.health === null) missingBindings.push('health');
  const packageKeys = ['requiredDownloadId', 'expectedModId', 'expectedType', 'expectedEnabled',
    'oldEnabledModIds', 'md5', 'payload', 'nativeSelectorInputs', 'expectedNativeRulesDigest',
    'expectedNativeOverridesDigest', 'nativeSelectionEvidenceSHA256', 'actualInstallationProjectionSHA256'];
  const missingPackageBindings = cfg.reviewedPackages.map(p => ({ key: p.key,
    fields: [...packageKeys.filter(k => p[k] === undefined || p[k] === null),
      ...['expectedPreviousCaptured', 'crcVerified', 'sameIdCollisionChecked', 'expectedTargetAbsent',
        'previousStagePreservationReviewed', 'activePatchedOwnerProtectionReviewed'].filter(k => p[k] !== true)] }));
  const expected = new Map([...baseMap, ...requiredRuntime.map(n => [n, n])]);
  function checkMap(rows, allowUnbound) {
    need(Array.isArray(rows) && rows.length === expected.size, 'TRACKED_COPY_MAP_INCOMPLETE');
    const seen = new Set();
    for (const row of rows) {
      need(row && !seen.has(row.destination) && expected.get(row.destination) === row.source, 'TRACKED_COPY_MAP_DIFFERS');
      seen.add(row.destination);
      if (row.sha256 === null && (allowUnbound && ['info.json', 'reviewed.json', 'frozen.json'].includes(row.source)
        || ['reviewed.json', 'frozen.json'].includes(row.source) && !fs.existsSync(path.join(dir, row.source)))) continue;
      need(sha(readKitFile(dir, row.source)) === row.sha256, 'TRACKED_COPY_PIN_DIFFERS');
    }
  }
  checkMap(JSON.parse(read(path.join(dir, 'COPY-MAP.prepared.json'))), true);
  if (materialization) {
    policy.completeScope(cfg.reviewedPackages);
    need(missingBindings.length === 0 && cfg.freshRootDiskBaselineFinalized === true
      && cfg.freshActualBaselineBound === true && cfg.health?.gameId === 'cyberpunk2077'
      && typeof cfg.health.profileId === 'string' && cfg.health.profileId.length > 0
      && ['gamePath', 'stagingPath', 'downloadPath'].every(k => path.isAbsolute(cfg.health[k] || '')
        && /^\d+:\d+$/.test(cfg.health.filesystemIds?.[k] || ''))
      && sha(read(absolute(cfg.baselineFile), 64 * 1024 * 1024)) === cfg.baselineSHA256, 'FRESH_TRACKED_BASELINE_REQUIRED');
    need(samePath(cfg.control, dir) && samePath(cfg.processGuard, path.join(here, 'guard.cjs'))
      && cfg.processGuardSHA256 === sha(read(path.join(here, 'guard.cjs'))), 'TRACKED_PROCESS_GUARD_DIFFERS');
    const ready = JSON.parse(read(path.join(dir, 'READY.prepared.json')));
    need(samePath(ready.control, dir) && samePath(ready.pluginPath, cfg.pluginPath) && ready.purpose === cfg.purpose
      && ready.preparedOnly === true && ready.activationApproved === false
      && samePath(ready.host?.path, path.join(dir, 'host.prepared.ps1'))
      && ready.host.sha256 === sha(read(ready.host.path)), 'TRACKED_HOST_BINDING_DIFFERS');
    need(Array.isArray(ready.filesToCopy) && ready.filesToCopy.length === expected.size
      && ready.runtimeModules === requiredRuntime.length, 'TRACKED_COPY_MAP_INCOMPLETE');
    checkMap(ready.filesToCopy, false);
  }
  return { status: 'tracked-code-contract-verified', runtime: requiredRuntime.length,
    packages: cfg.reviewedPackages.length, materializationMappingVerified: materialization,
    missingBindings, missingPackageBindings, installReady: false, liveFreshnessVerified: false,
    activationGranted: false, nativeEffects: false };
}

const LEGACY_CAPTURE_PROFILE = 'ptndev1016';
function captureProfile(value) {
  need(typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value), 'EXACT_CAPTURE_PROFILE_REQUIRED');
  return value;
}
function contractCaptureProfile(contract) {
  // Old immutable kits retain their original DEV restriction.
  return Object.hasOwn(contract, 'targetProfileId') ? captureProfile(contract.targetProfileId) : LEGACY_CAPTURE_PROFILE;
}
function replaceSection(source, begin, end, replacement) {
  const first = source.indexOf(begin), last = source.indexOf(end, first);
  need(first >= 0 && last > first, 'UNSUPPORTED_TRACKED_CAPTURE_TEMPLATE');
  return once(source, source.slice(first, last), replacement);
}

function bindAdmissionProof(source, reverse = false) {
  const substitutions = [
    ['function admission(api,cfg){', 'function admission(api,cfg,proof){'],
    ["const proof=JSON.parse(fs.readFileSync(cfg.admissionFile,'utf8')),known=", 'const known='],
  ];
  let result = source.toString('utf8');
  for (const [original,bound] of substitutions) result = reverse ? once(result,bound,original) : once(result,original,bound);
  return Buffer.from(result);
}

function assertCaptureExpiry(cfg) {
  const value = cfg.captureExpiresAtUTC;
  const parts = typeof value === 'string' && /^(?!0000)(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(value);
  const canonical = parts && parts[1] + '.' + (parts[2] || '').padEnd(3, '0') + 'Z';
  const expiry = parts ? Date.parse(canonical) : NaN;
  need(Number.isFinite(expiry) && new Date(expiry).toISOString() === canonical, 'CAPTURE_EXPIRY_REQUIRED');
  need(Date.now() < expiry, 'CAPTURE_REVIEW_EXPIRED');
}

function assertCaptureActivity(s, cfg) {
  assertCaptureExpiry(cfg);
  const h = cfg.health, next = s.settings?.profiles?.nextProfileId;
  need(s.persistent?.profiles?.[h.profileId]?.gameId === h.gameId
    && (next === undefined || next === h.profileId), 'ACTIVE_CONTEXT_CHANGED');
  // Stock 2.11 publishes activity here; work still waiting for a native lock may be absent.
  const activity = s.session?.base?.activity, tools = s.session?.base?.toolsRunning;
  const map = value => value !== null && typeof value === 'object'
    && (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(Object.getPrototypeOf(value)) === null);
  need(map(activity) && map(tools), 'NATIVE_ACTIVITY_UNAVAILABLE');
  need(Object.keys(tools).length === 0, 'PENDING_NATIVE_ACTIVITY');
  for (const name of Object.keys(activity)) {
    const group = Object.getOwnPropertyDescriptor(activity, name);
    need(group && Object.hasOwn(group, 'value') && Array.isArray(group.value), 'NATIVE_ACTIVITY_UNAVAILABLE');
    need(group.value.length === 0, 'PENDING_NATIVE_ACTIVITY');
  }
  const downloads = s.persistent?.downloads?.files;
  need(map(downloads), 'DOWNLOAD_STATE_UNRECOGNIZED');
  for (const item of Object.values(downloads)) {
    need(activeDownloadStates.has(item?.state) || terminalDownloadStates.has(item?.state),
      'DOWNLOAD_STATE_UNRECOGNIZED');
    need(!activeDownloadStates.has(item.state), 'ACTIVE_DOWNLOAD_IN_PROGRESS');
  }
}

function captureNativeRoots(s, cfg, selectors, util) {
  const h = cfg.health, roots = {
    gamePath: s.settings.gameMode.discovered[h.gameId].path,
    stagingPath: selectors.installPathForGame(s, h.gameId),
    downloadPath: selectors.downloadPathForGame(s, h.gameId),
  };
  for (const [key, p] of Object.entries(roots)) {
    const parentPins = captureOrdinary(p), node = fs.lstatSync(p, {bigint: true});
    need(node.isDirectory() && norm(p) === norm(h[key])
      && node.dev + ':' + node.ino === h.filesystemIds[key], 'ACTUAL_ROOT_IDENTITY_CHANGED');
    captureParentsCurrent(parentPins);
  }
  need(typeof util.getVortexPath === 'function', 'NATIVE_TEMP_SELECTOR_REQUIRED');
  const temp = util.getVortexPath('temp'), parentPins = captureOrdinary(temp);
  const node = fs.lstatSync(temp, {bigint: true}), nodeId = node.dev + ':' + node.ino;
  need(node.isDirectory() && norm(temp) === norm(cfg.nativeTempPath), 'NATIVE_TEMP_PATH_CHANGED');
  need(nodeId === cfg.nativeTempNodeId, 'NATIVE_TEMP_IDENTITY_CHANGED');
  captureParentsCurrent(parentPins);
  return {path: temp, nodeId};
}

function captureCheckedDownload(state, pin, h, physical) {
  const d = state.persistent.downloads.files[pin.requiredDownloadId];
  need(d?.state === 'finished' && stable([].concat(d.game || [])) === stable([h.gameId]),
    'EXACT_FINISHED_GAME_DOWNLOAD_REQUIRED');
  const identityAliases = verifyIdentity(d, pin), archive = under(h.downloadPath, d.localPath);
  need(norm(archive) === norm(pin.archive), 'EXACT_ARCHIVE_PATH_CHANGED');
  const proof = physical(archive);
  need(proof.bytes === pin.bytes && proof.sha256 === pin.sha256 && d.size === pin.bytes && d.fileMD5 === pin.md5,
    'EXACT_ARCHIVE_BYTES_CHANGED');
  return {d, identityAliases, archive, proof};
}

function stageInventory(s, h, physical) {
  const providers = [], flat = [], dirs = new Map(), leaves = new Map();
  const stamp = st => [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.nlink].join(':');
  let entries = 0;
  function readDirectory(dir, visit) {
    const parents = captureOrdinary(dir), before = fs.lstatSync(dir, {bigint:true});
    const key = norm(dir), generation = stamp(before);
    need(before.isDirectory() && !before.isSymbolicLink() && !dirs.has(key)
      && dirs.size < 20000, 'OLD_STAGE_DIRECTORY_UNPROVEN');
    dirs.set(key,{dir,generation});
    const handle = fs.opendirSync(dir);
    try {
      captureParentsCurrent(parents);
      for (let e; (e = handle.readSync()) !== null; ) {
        need(++entries <= 50000, 'OLD_STAGE_INVENTORY_LIMIT');
        visit(e);
      }
    } finally { handle.closeSync(); }
    captureParentsCurrent(parents);
    need(stamp(fs.lstatSync(dir,{bigint:true})) === generation, 'OLD_STAGE_DIRECTORY_CHANGED');
    return before.dev + ':' + before.ino;
  }
  const names = [];
  readDirectory(h.stagingPath, e => {
    need(!e.isSymbolicLink(), 'OLD_STAGE_REPARSE'); names.push(e.name);
  });
  for (const [id,m] of Object.entries(s.persistent.mods[h.gameId] || {})) {
    if (m.state !== 'installed') continue;
    const files = [];
    function walk(dir, relative = '', depth = 0) {
      need(depth <= 32, 'OLD_STAGE_INVENTORY_LIMIT');
      return readDirectory(dir, e => {
        const p = path.join(dir,e.name), rel = relative ? relative + '/' + e.name : e.name;
        const st = fs.lstatSync(p,{bigint:true});
        need(!e.isSymbolicLink() && !st.isSymbolicLink(), 'OLD_STAGE_REPARSE');
        if (st.isDirectory()) walk(p, rel, depth + 1);
        else {
          need(st.isFile() && !leaves.has(norm(p)), 'NONREGULAR_OR_DUPLICATE_OLD_STAGE_FILE');
          const pin = physical(p);
          need(stamp(fs.lstatSync(p,{bigint:true})) === stamp(st), 'OLD_STAGE_FILE_CHANGED');
          leaves.set(norm(p),{p,generation:stamp(st)});
          files.push({path:rel,...pin}); flat.push({path:p,...pin});
        }
      });
    }
    const nodeId = walk(under(h.stagingPath,m.installationPath));
    files.sort((a,b) => a.path.localeCompare(b.path));
    providers.push({id,installationPath:m.installationPath,nodeId,files});
  }
  for (const {dir,generation} of dirs.values()) {
    need(stamp(fs.lstatSync(dir,{bigint:true})) === generation, 'OLD_STAGE_DIRECTORY_CHANGED');
  }
  for (const {p,generation} of leaves.values()) {
    need(stamp(fs.lstatSync(p,{bigint:true})) === generation, 'OLD_STAGE_FILE_CHANGED');
  }
  return {ledger:{schema:'existing-native-stages/1',providers},flat,stagingDirectoryNames:names.sort()};
}

function alreadyAttemptedCapture(control) {
  return fs.readdirSync(control).some(name =>
    /^(?:CAPTURE-ATTEMPT|capture|failed|completed|INSTALL-HELPER-BINDINGS|BASELINE|STAGE-INVENTORY|\d+-\d+-(?:start|lookup|result))\.json$/i.test(name));
}

function saveCaptureJSON(name, value) {
  const file = path.join(cfg.control, name + '.json');
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    return C.hashBytes(bytes);
  } finally { fs.closeSync(fd); }
}

function recordCaptureAttempt(cfg) {
  return save('CAPTURE-ATTEMPT', {
    schema: 'tracked-read-capture-attempt/1', atUTC: new Date().toISOString(),
    effectiveConfigDigest: C.digest(cfg), entrySHA256: cfg.helperSHA256,
    captureExpiresAtUTC: cfg.captureExpiresAtUTC,
    gameId: cfg.health.gameId, profileId: cfg.health.profileId, hostVersion: cfg.expectedHostVersion,
    metadataLookupMayAffectCache: true, noInstallEnableRemoveDeploy: true,
  });
}

function harden211TrackedCapture(index, code) {
  const allow = ' if(cfg.freshRootDiskBaselineFinalized!==true)';
  index = once(index, allow, ' C.assertCaptureExpiry(cfg);\n' + allow);
  index = replaceSection(index, 'function save(name,value){', 'module.exports=context=>{',
    saveCaptureJSON.toString().replace('function saveCaptureJSON(', 'function save(') + '\n');
  index = once(index, 'module.exports=context=>{',
    alreadyAttemptedCapture.toString() + '\n' + recordCaptureAttempt.toString() + '\nmodule.exports=context=>{');
  index = once(index, "if(['capture','failed','BASELINE','STAGE-INVENTORY'].some(n=>fs.existsSync(path.join(cfg.control,n+'.json'))))return;\n  try{",
    'let attemptSHA256;\n  try{\n   if(alreadyAttemptedCapture(cfg.control))return;');
  index = once(index, '   const result=await C.capture(context.api,selectors,util,cfg);',
    '   C.quiet(context.api.getState(),cfg,selectors);\n'
    + '   try{attemptSHA256=recordCaptureAttempt(cfg);}catch(error){if(error.code==="EEXIST")return;throw error;}\n'
    + '   const result=await C.capture(context.api,selectors,util,cfg);\n   C.quiet(context.api.getState(),cfg,selectors);');
  index = once(index, "save('STAGE-INVENTORY',result.stageInventory);save('BASELINE',result.installBaseline);save('capture',result);",
    "const evidence={'STAGE-INVENTORY.json':save('STAGE-INVENTORY',result.stageInventory),"
    + "'BASELINE.json':save('BASELINE',result.installBaseline),'capture.json':save('capture',result)};");
  index = once(index, "save('INSTALL-HELPER-BINDINGS',", "evidence['INSTALL-HELPER-BINDINGS.json']=save('INSTALL-HELPER-BINDINGS',");
  index = once(index, "save('completed',{atUTC:",
    "C.quiet(context.api.getState(),cfg,selectors);\n   save('completed',{schema:'tracked-read-capture-completed/1',"
    + "attemptSHA256,evidence,effectiveConfigDigest:C.digest(cfg),metadataLookupMayHaveAffectedCache:true,atUTC:");
  index = once(index, 'noReplay:true,noNativeEffects:true',
    'noReplay:true,attemptSHA256:attemptSHA256??null,metadataLookupMayHaveAffectedCache:attemptSHA256!==undefined,noInstallEnableRemoveDeploy:true,noPublication:true');

  code = once(code, 'function quiet(s,cfg,selectors){',
    'const activeDownloadStates=new Set(' + JSON.stringify([...ACTIVE]) + ');\n'
    + 'const terminalDownloadStates=new Set(' + JSON.stringify([...TERMINAL]) + ');\n'
    + assertCaptureExpiry.toString() + '\n' + assertCaptureActivity.toString()
    + '\nfunction quiet(s,cfg,selectors){assertCaptureActivity(s,cfg);');
  code = once(code, 'module.exports={hashBytes,capture,quiet,',
    'module.exports={hashBytes,capture,quiet,assertCaptureExpiry,');
  code = once(code, 'lookup=lookupFromDownload(d),out=[];',
    'lookup=lookupFromDownload(d),out=[],nativeCheckedOwners=new Set();');
  code = once(code, 'const spec={installerChoices:r.installerChoices,',
    "const nativeHelperSelectsRule=r.ignored!==true&&!nativeCheckedOwners.has(owner);"
    + "if(nativeHelperSelectsRule)nativeCheckedOwners.add(owner);const spec={installerChoices:r.installerChoices,");
  code = once(code, 'nativeHelperWouldReportBroken:!idOnlyRef(r.reference)',
    'nativeHelperSelectsRule,nativeHelperWouldReportBroken:nativeHelperSelectsRule&&!idOnlyRef(r.reference)');
  const shared = replaceSection(captureProofHelpers, 'function reviewCaptureTargets(', 'function verifyPreferenceDiscovery(', '');
  code = replaceSection(code, 'function physicalReader(){', '\nfunction under(', shared.trimEnd());
  code = replaceSection(code, 'function stageInventory(', '\nfunction verifyDisk(', stageInventory.toString());
  code = once(code, 'async function capture(api,selectors,util,cfg){',
    captureNativeRoots.toString() + '\n' + captureCheckedDownload.toString() + '\nasync function capture(api,selectors,util,cfg){');
  code = replaceSection(code, ' const roots={gamePath:', '\n const admitted=',
    ' const nativeTemp=captureNativeRoots(before,cfg,selectors,util),archiveProofs=new Map();');
  code = replaceSection(code, "\n need(typeof util.getVortexPath==='function'", '\n for(const pin of cfg.packages){',
    '\n function checkpoint(){const current=api.getState();quiet(current,cfg,selectors);require(cfg.guard).stopped(current,h.gameId);'
    + 'need(stable(rawDigests(current))===stable(initial),"RAW_NATIVE_STATE_CHANGED_DURING_READ_CAPTURE");'
    + 'need(stable(captureNativeRoots(current,cfg,selectors,util))===stable(nativeTemp),"ROOT_OR_TEMP_CHANGED_DURING_CAPTURE");return current;}');
  code = replaceSection(code, '  const d=before.persistent.downloads.files[pin.requiredDownloadId];',
    '\n  progress(pin.key+', '  const {d,identityAliases,archive,proof}=captureCheckedDownload(checkpoint(),pin,h,physical);'
    + '\n  archiveProofs.set(pin.requiredDownloadId,proof);');
  code = once(code, '  let lookup;try{lookup=await boundedRead(',
    '  need(stable(captureCheckedDownload(checkpoint(),pin,h,physical).proof)===stable(proof),'
    + '"ARCHIVE_IDENTITY_CHANGED_DURING_CAPTURE");assertCaptureExpiry(cfg);\n  let lookup;try{lookup=await boundedRead(');
  code = once(code, "need(Array.isArray(lookup),'NATIVE_METADATA_RESULT_INVALID');",
    "need(Array.isArray(lookup),'NATIVE_METADATA_RESULT_INVALID');checkpoint();");
  code = once(code, '}:null,noEffects:true});', '}:null,metadataLookupMayHaveAffectedCache:true,noLifecycleOrPublicEffects:true});');
  code = once(code, '...rows[rows.length-1],noEffects:true});',
    '...rows[rows.length-1],metadataLookupMayHaveAffectedCache:true,noLifecycleOrPublicEffects:true});');
  code = replaceSection(code, "need(typeof cfg.admissionSHA256==='string'", '\n',
    "const proof=reviewedCaptureJSON(cfg.admissionFile,cfg.admissionSHA256,1024*1024,'FRESH_SOURCE_ADMISSION_REQUIRED');"
    + "need(proof.newChangedSourceReviewComplete===true,'SOURCE_BODY_REVIEW_INCOMPLETE');return proof;}");
  code = once(code, " pins(cfg);require('./scope.cjs')", " const admittedProof=pins(cfg);require('./scope.cjs')");
  code = once(code, 'const admitted=admission(api,cfg);', 'const admitted=admission(api,cfg,admittedProof);');
  code = once(code, "pins(cfg);need(stable(admission(api,cfg))===stable(admitted),'SOURCE_ADMISSION_CHANGED_DURING_CAPTURE');",
    '');
  code = replaceSection(code, 'function verifyDisk(cfg,physical){', 'const deployedFiles=',
    "function verifyDisk(cfg,physical){const old=reviewedDiskBaseline(cfg);verifyPreferenceDiscovery(cfg,old);"
    + "need(physical(cfg.manifestPath).sha256===old.manifestSHA256,'DEPLOYMENT_MANIFEST_CHANGED');");
  code = once(code, "need(stable(later)===stable(stages),'OLD_STAGE_INVENTORY_CHANGED_DURING_CAPTURE');",
    "need(stable(later)===stable(stages),'OLD_STAGE_INVENTORY_CHANGED_DURING_CAPTURE');\n"
    + " const final=checkpoint();for(const pin of cfg.packages){need(stable(captureCheckedDownload(final,pin,h,physical).proof)"
    + "===stable(archiveProofs.get(pin.requiredDownloadId)),'ARCHIVE_IDENTITY_CHANGED_DURING_CAPTURE');}"
    + "const afterProof=pins(cfg);need(stable(admission(api,cfg,afterProof))===stable(admitted),"
    + "'SOURCE_ADMISSION_CHANGED_DURING_CAPTURE');checkpoint();");
  return {index, code};
}

export function adaptTrackedCapture(entry, body, targetProfileId = LEGACY_CAPTURE_PROFILE, hostVersion) {
  captureProfile(targetProfileId);
  let index = entry.toString('utf8').replaceAll('\r\n', '\n');
  index = once(index, "'read-only-morning-native-capture-20261029-v3/1'", "'tracked-nexus-read-capture/1'");
  index = once(index, "   save('CP-SETTLEMENT-DIAGNOSTIC',require('./own-diagnostic.cjs').project(context.api.getState(),cfg.health.profileId));\n", '');
  let code = body.toString('utf8').replaceAll('\r\n', '\n');
  const start = code.indexOf('const timestampModule='), end = code.indexOf("const {admission}=", start);
  need(start >= 0 && end > start, 'UNSUPPORTED_TRACKED_CAPTURE_TEMPLATE');
  code = code.slice(0, start) + "const toolTimestamps=require('./tool-timestamps.cjs');\n" + code.slice(end);
  code = once(code, "installBaseline:{schema:'hardening-native-install-baseline/1',health:h,packages,",
    "installBaseline:{schema:'hardening-native-install-baseline/1',health:h,packages,profilesDigest:initial.expectedNativeProfilesSHA256,");
  need(hostVersion === undefined || hostVersion === '2.11.0', 'TRACKED_CAPTURE_HOST_VERSION_UNSUPPORTED');
  if (hostVersion === '2.11.0') ({index, code} = harden211TrackedCapture(index, code));
  if (targetProfileId !== LEGACY_CAPTURE_PROFILE) {
    code = once(code, "h.profileId==='ptndev1016'", `h.profileId===${JSON.stringify(targetProfileId)}`);
  }
  return { index: Buffer.from(index), body: Buffer.from(code) };
}
const captureScopeAlias = Buffer.from("'use strict';\nmodule.exports={validate:require('./tracked-nexus-policy.cjs').createScopePolicy(require('./scope-pins.json')).captureScope};\n");
export function prepareTrackedCapture({ reference, installKit, output, profileId, hostVersion, apply = false }) {
  const targetProfileId = profileId === undefined ? LEGACY_CAPTURE_PROFILE : captureProfile(profileId);
  need(typeof apply === 'boolean', 'INVALID_TRACKED_PREPARATION_ARGUMENTS');
  reference = absolute(reference); installKit = absolute(installKit); output = absolute(output);
  need(inside(scratch, output) && output !== scratch && !inside(reference, output)
    && !inside(installKit, output), 'TRACKED_OUTPUT_ROOT_REFUSED');
  need(!fs.existsSync(output), 'TRACKED_OUTPUT_EXISTS');
  // A completed historical capture is read only as a pinned source reference;
  // no controls, baselines, receipts or approvals are copied from it.
  verifyTracked(installKit);
  const entry = read(path.join(reference, 'index.prepared.js')), body = read(path.join(reference, 'capture.cjs'));
  need(sha(entry) === catalog.capture.entrySHA256 && sha(body) === catalog.capture.bodySHA256,
    'TRACKED_CAPTURE_REFERENCE_DRIFT');
  const adapted = adaptTrackedCapture(entry, body, targetProfileId, hostVersion), contents = new Map();
  for (const [name, pin] of Object.entries(catalog.capture.modules)) {
    const bytes = read(path.join(reference, name)); need(sha(bytes) === pin, 'TRACKED_CAPTURE_REFERENCE_DRIFT');
    contents.set(name, hostVersion === '2.11.0' && name === 'extractor-admission.cjs' ? bindAdmissionProof(bytes) : bytes);
  }
  for (const name of ['tracked-nexus-policy.cjs', 'install-settlement.cjs']) contents.set(name, read(path.join(here, name)));
  contents.set('tool-timestamps.cjs', read(path.join(installKit, 'tool-timestamps.cjs')));
  contents.set('scope-pins.json', read(path.join(installKit, 'scope-pins.json')));
  contents.set('scope.cjs', captureScopeAlias);
  contents.set('capture.cjs', adapted.body); contents.set('index.prepared.js', adapted.index);
  contents.set('reference-index.js', entry); contents.set('reference-capture.cjs', body);
  const source = JSON.parse(readKitFile(installKit, 'reviewed.prepared.json'));
  const runtime = [...contents.keys()].filter(n => (n.endsWith('.cjs') && n !== 'reference-capture.cjs') || n === 'scope-pins.json');
  const cfg = { purpose: 'tracked-nexus-read-capture/1', control: output, pluginPath: null,
    activationApproved: false, allActivationHold: true, noEffects: true, freshRootDiskBaselineFinalized: false,
    health: null, expectedHostVersion: hostVersion ?? null, guard: null, sourcePins: null, diskBaseline: null,
    manifestPath: null, admissionFile: null, admissionSHA256: null, nativeTempPath: null,
    ...(hostVersion === '2.11.0' ? {nativeTempNodeId: null, captureExpiresAtUTC: null} : {}),
    helperSHA256: sha(adapted.index), modulePins: Object.fromEntries(runtime.map(n => [n, sha(contents.get(n))])),
    packages: source.reviewedPackages.map(p => ({ key: p.key, nexusModId: p.nexusModId, nexusFileId: p.nexusFileId,
      bytes: p.bytes, sha256: p.sha256, version: p.version, officialSourceVersion: p.version, acceptedVersions: [p.version],
      requiredDownloadId: null, expectedModId: null, archive: null, md5: null, crcVerified: false,
      payloadProjectionPending: true, notInstallerReadyUntilNativeProjection: true })) };
  contents.set('reviewed.prepared.json', Buffer.from(JSON.stringify(cfg, null, 2) + '\n'));
  const maps = [['index.js', 'index.prepared.js'], ['info.json', 'info.json'], ['reviewed.json', 'reviewed.json'], ...runtime.map(n => [n, n])];
  contents.set('COPY-MAP.prepared.json', Buffer.from(JSON.stringify(maps.map(([destination, source]) => ({ source, destination,
    sha256: contents.has(source) ? sha(contents.get(source)) : null })), null, 2) + '\n'));
  const contract = { schema: 'tracked-nexus-capture-kit/1', runtime,
    ...(profileId === undefined ? {} : { targetProfileId }),
    ...(hostVersion === undefined ? {} : {hostVersion}),
    installKitEntrySHA256: source.helperSHA256, scopePins: JSON.parse(contents.get('scope-pins.json')),
    files: Object.fromEntries([...contents].map(([n, b]) => [n, sha(b)])), activationGranted: false, nativeEffects: false };
  contents.set('TRACKED-CAPTURE-KIT.json', Buffer.from(JSON.stringify(contract, null, 2) + '\n'));
  if (apply) {
    ordinary(output); fs.mkdirSync(output);
    for (const [name, bytes] of contents) { const file = path.join(output, name); ordinary(file); fs.writeFileSync(file, bytes, { flag: 'wx' }); }
  }
  return { status: apply ? 'tracked-capture-held' : 'plan', output, targetProfileId, packages: cfg.packages.length,
    runtime: runtime.length, files: contents.size, activationGranted: false, nativeEffects: false };
}

export function verifyTrackedCapture(value, { materialization = false } = {}) {
  const dir = absolute(value), contract = JSON.parse(read(path.join(dir, 'TRACKED-CAPTURE-KIT.json')));
  const runtime = [...Object.keys(catalog.capture.modules), 'tracked-nexus-policy.cjs', 'install-settlement.cjs',
    'tool-timestamps.cjs', 'scope-pins.json', 'scope.cjs', 'capture.cjs'].sort();
  const required = [...runtime, 'reference-index.js', 'reference-capture.cjs', 'index.prepared.js', 'reviewed.prepared.json', 'COPY-MAP.prepared.json'].sort();
  need(contract.schema === 'tracked-nexus-capture-kit/1' && contract.activationGranted === false && contract.nativeEffects === false
    && JSON.stringify([...contract.runtime].sort()) === JSON.stringify(runtime)
    && JSON.stringify(Object.keys(contract.files).sort()) === JSON.stringify(required), 'INVALID_TRACKED_CAPTURE_KIT');
  for (const [name, pin] of Object.entries(contract.files)) {
    need(/^[a-zA-Z0-9.-]+$/.test(name) && /^[a-f0-9]{64}$/.test(pin), 'INVALID_TRACKED_CAPTURE_PIN');
    const bytes = readKitFile(dir, name);
    if (name !== 'reviewed.prepared.json') need(sha(bytes) === pin, 'TRACKED_CAPTURE_DRIFT');
    if (Object.hasOwn(catalog.capture.modules, name)) {
      const source = contract.hostVersion === '2.11.0' && name === 'extractor-admission.cjs'
        ? bindAdmissionProof(bytes, true) : bytes;
      need(sha(source) === catalog.capture.modules[name], 'TRACKED_CAPTURE_REFERENCE_DRIFT');
    }
  }
  for (const name of ['tracked-nexus-policy.cjs', 'install-settlement.cjs'])
    need(contract.files[name] === sha(read(path.join(here, name))), 'STALE_TRACKED_CAPTURE_KIT');
  need(contract.files['tool-timestamps.cjs'] === catalog.modules['tool-timestamps.cjs']
    && contract.files['scope.cjs'] === sha(captureScopeAlias), 'TRACKED_CAPTURE_POLICY_DIFFERS');
  const entry = read(path.join(dir, 'reference-index.js')), body = read(path.join(dir, 'reference-capture.cjs'));
  need(sha(entry) === catalog.capture.entrySHA256 && sha(body) === catalog.capture.bodySHA256, 'TRACKED_CAPTURE_REFERENCE_DRIFT');
  const targetProfileId = contractCaptureProfile(contract);
  const code = adaptTrackedCapture(entry, body, targetProfileId, contract.hostVersion);
  need(sha(code.index) === contract.files['index.prepared.js'] && sha(code.body) === contract.files['capture.cjs'], 'TRACKED_CAPTURE_ENTRY_DIFFERS');
  const pins = JSON.parse(read(path.join(dir, 'scope-pins.json'))), policy = createScopePolicy(pins);
  need(JSON.stringify(pins) === JSON.stringify(contract.scopePins), 'TRACKED_CAPTURE_SCOPE_DIFFERS');
  const cfg = JSON.parse(readKitFile(dir, 'reviewed.prepared.json'));
  need(cfg.activationApproved === false && cfg.allActivationHold === true && cfg.noEffects === true
    && cfg.purpose === 'tracked-nexus-read-capture/1' && cfg.helperSHA256 === contract.files['index.prepared.js']
    && cfg.modulePins && JSON.stringify(Object.keys(cfg.modulePins).sort()) === JSON.stringify(runtime)
    && runtime.every(n => cfg.modulePins[n] === contract.files[n]), 'TRACKED_CAPTURE_BINDING_DIFFERS');
  need(Array.isArray(cfg.packages) && cfg.packages.length === Object.keys(pins).length
    && new Set(cfg.packages.map(p => p.nexusModId)).size === cfg.packages.length
    && cfg.packages.every(p => { const x = pins[p.nexusModId]; return x && p.nexusFileId === x.nexusFileId
      && p.bytes === x.size && p.sha256 === x.sha256 && p.version === x.version; }), 'TRACKED_CAPTURE_SCOPE_DIFFERS');
  need(contract.hostVersion === undefined || cfg.expectedHostVersion === contract.hostVersion, 'TRACKED_CAPTURE_HOST_VERSION_DIFFERS');
  need(cfg.health == null || cfg.health.gameId === 'cyberpunk2077' && cfg.health.profileId === targetProfileId, 'TRACKED_CAPTURE_PROFILE_DIFFERS');
  const keys = ['health', 'expectedHostVersion', 'guard', 'sourcePins', 'diskBaseline', 'manifestPath', 'admissionFile', 'admissionSHA256', 'nativeTempPath', 'pluginPath'];
  if (contract.hostVersion === '2.11.0') keys.push('nativeTempNodeId', 'captureExpiresAtUTC');
  const missingBindings = keys.filter(k => cfg[k] === null || cfg[k] === undefined);
  const missingPackageBindings = cfg.packages.map(p => ({ key: p.key,
    fields: [...['requiredDownloadId', 'expectedModId', 'archive', 'md5'].filter(k => p[k] === undefined || p[k] === null),
      ...(p.crcVerified === true ? [] : ['crcVerified'])] }));
  const expected = new Map([['index.js', 'index.prepared.js'], ['info.json', 'info.json'], ['reviewed.json', 'reviewed.json'], ...runtime.map(n => [n, n])]);
  const checkMap = (rows, bound) => {
    need(Array.isArray(rows) && rows.length === expected.size, 'TRACKED_CAPTURE_COPY_MAP_INCOMPLETE');
    const seen = new Set();
    for (const row of rows) {
      need(row && !seen.has(row.destination) && expected.get(row.destination) === row.source, 'TRACKED_CAPTURE_COPY_MAP_DIFFERS'); seen.add(row.destination);
      if (row.sha256 === null && (!bound && row.source === 'info.json'
        || row.source === 'reviewed.json' && !fs.existsSync(path.join(dir, row.source)))) continue;
      need(sha(readKitFile(dir, row.source)) === row.sha256, 'TRACKED_CAPTURE_COPY_PIN_DIFFERS');
    }
  };
  checkMap(JSON.parse(read(path.join(dir, 'COPY-MAP.prepared.json'))), false);
  if (materialization) {
    policy.captureScope(cfg.packages);
    if (contract.hostVersion === '2.11.0') {
      need(typeof cfg.nativeTempNodeId === 'string' && /^\d+:\d+$/.test(cfg.nativeTempNodeId), 'NATIVE_TEMP_IDENTITY_REQUIRED');
      assertCaptureExpiry(cfg);
    }
    need(missingBindings.length === 0 && cfg.freshRootDiskBaselineFinalized === true
      && cfg.health?.gameId === 'cyberpunk2077' && cfg.health.profileId === targetProfileId
      && cfg.diskBaseline && sha(read(absolute(cfg.diskBaseline.path), 64 * 1024 * 1024)) === cfg.diskBaseline.sha256
      && sha(read(absolute(cfg.admissionFile))) === cfg.admissionSHA256, 'FRESH_TRACKED_CAPTURE_BINDING_REQUIRED');
    need(samePath(cfg.control, dir) && samePath(cfg.guard, path.join(here, 'guard.cjs'))
      && cfg.sourcePins?.[cfg.guard] === sha(read(path.join(here, 'guard.cjs'))), 'TRACKED_CAPTURE_PROCESS_GUARD_DIFFERS');
    const ready = JSON.parse(read(path.join(dir, 'READY.prepared.json')));
    need(samePath(ready.control, dir) && samePath(ready.pluginPath, cfg.pluginPath) && ready.purpose === cfg.purpose
      && ready.preparedOnly === true && ready.activationApproved === false
      && samePath(ready.host?.path, path.join(dir, 'host.prepared.ps1'))
      && ready.host.sha256 === sha(read(ready.host.path)), 'TRACKED_CAPTURE_HOST_BINDING_DIFFERS');
    need(ready.runtimeModules === runtime.length, 'TRACKED_CAPTURE_COPY_MAP_INCOMPLETE'); checkMap(ready.filesToCopy, true);
  }
  return { status: 'tracked-capture-code-verified', targetProfileId, ...(contract.hostVersion ? {hostVersion:contract.hostVersion} : {}), packages: cfg.packages.length, runtime: runtime.length,
    missingBindings, missingPackageBindings, materializationMappingVerified: materialization,
    liveFreshnessVerified: false, activationGranted: false, nativeEffects: false };
}

export function main(args = process.argv.slice(2)) {
  if (args[0] === 'capture-verify' && (args.length === 2 || args.length === 3 && args[2] === '--materialization'))
    return verifyTrackedCapture(args[1], { materialization: args.length === 3 });
  if (args[0] === 'verify' && (args.length === 2 || args.length === 3 && args[2] === '--materialization'))
    return verifyTracked(args[1], { materialization: args.length === 3 });
  const capture = args[0] === 'capture'; if (capture) args = args.slice(1);
  const opts = {}, keys = capture ? { '--reference': 'reference', '--output': 'output', '--install-kit': 'installKit', '--profile-id': 'profileId', '--host-version': 'hostVersion' }
    : { '--reference': 'reference', '--plan': 'planFile', '--plan-sha256': 'planSha256', '--output': 'output' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply' && opts.apply === undefined) opts.apply = true;
    else { const key = keys[args[i]]; need(key && opts[key] === undefined && args[i + 1], 'INVALID_TRACKED_PREPARATION_ARGUMENTS'); opts[key] = args[++i]; }
  }
  return capture ? prepareTrackedCapture(opts) : prepareTracked(opts);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(JSON.stringify(main()) + '\n'); }
  catch (error) { process.stderr.write((/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'TRACKED_PREPARATION_FAILED') + '\n'); process.exitCode = 1; }
}
