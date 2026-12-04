import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {verifyTrackedCapture} from './prepare-tracked-nexus.mjs';
import json from './strict-json.cjs';
import hosts from './official-vortex-hosts.cjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = path.resolve(here, '../../../local-state');
const stock = hosts.officialLocalInstallHost('2.11.0');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const isSHA = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const need = (condition, code) => {if (!condition) throw Error(code);};
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string'
  && path.isAbsolute(a) && path.isAbsolute(b)
  && path.relative(a, b) === '';
const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

function ordinary(file, isDirectory) {
  need(path.isAbsolute(file), 'CAPTURE_HOST_ABSOLUTE_PATH_REQUIRED');
  for (let item = path.resolve(file); ; item = path.dirname(item)) {
    const stat = fs.lstatSync(item, {bigint: true});
    need(!stat.isSymbolicLink() && samePath(item, fs.realpathSync.native(item)), 'CAPTURE_HOST_REPARSE_PATH');
    if (item === file && !isDirectory) {
      need(stat.isFile() && stat.nlink === 1n, 'CAPTURE_HOST_ORDINARY_FILE_REQUIRED');
    } else need(stat.isDirectory(), 'CAPTURE_HOST_ORDINARY_DIRECTORY_REQUIRED');
    if (path.dirname(item) === item) break;
  }
}

function readBounded(file, limit) {
  ordinary(file, false);
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd, {bigint: true});
    need(before.size <= BigInt(limit) && stamp(before) === stamp(fs.lstatSync(file, {bigint: true})),
      'CAPTURE_HOST_INPUT_IDENTITY_OR_LIMIT');
    const bytes = fs.readFileSync(fd);
    need(BigInt(bytes.length) === before.size && stamp(before) === stamp(fs.fstatSync(fd, {bigint: true}))
      && stamp(before) === stamp(fs.lstatSync(file, {bigint: true})), 'CAPTURE_HOST_INPUT_CHANGED');
    return bytes;
  } finally {fs.closeSync(fd);}
}

export function verifyReadOnlyBinding(prepared, effective, review, observed, now) {
  need(prepared?.purpose === 'tracked-nexus-read-capture/1' && prepared.noEffects === true
    && prepared.activationApproved === false && prepared.allActivationHold === true
    && prepared.expectedHostVersion === '2.11.0' && prepared.health?.gameId === 'cyberpunk2077'
    && prepared.freshRootDiskBaselineFinalized === true && isSHA(prepared.admissionSHA256),
  'CAPTURE_HOST_PREPARED_SCOPE_REQUIRED');
  need(typeof prepared.nativeTempPath === 'string' && path.isAbsolute(prepared.nativeTempPath)
    && typeof prepared.nativeTempNodeId === 'string' && /^\d+:\d+$/.test(prepared.nativeTempNodeId),
  'CAPTURE_HOST_NATIVE_TEMP_BINDING_REQUIRED');
  need(isDeepStrictEqual(effective, {...prepared, activationApproved: true, allActivationHold: false}),
    'CAPTURE_HOST_EFFECTIVE_CONFIG_DIFFERS');
  need(review?.schema === 'tracked-capture-host-review/1' && review.readCaptureOnly === true
    && review.installApproved === false && review.updaterUpgradeAuthorized === false
    && review.nativeMetadataLookupApproved === true && review.expectedHostVersion === '2.11.0'
    && review.expectedProfileId === prepared.health.profileId, 'CAPTURE_HOST_ROOT_REVIEW_REQUIRED');
  need(typeof review.expiresAtUTC === 'string'
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(review.expiresAtUTC)
    && Date.parse(review.expiresAtUTC) > now, 'CAPTURE_HOST_ROOT_REVIEW_EXPIRED');
  for (const key of ['readySHA256','preparedSHA256','effectiveSHA256','admissionSHA256','hostManifestSHA256']) {
    need(isSHA(review[key]) && review[key] === observed[key], 'CAPTURE_HOST_ROOT_PINS_CHANGED');
  }
  need(review.admissionSHA256 === prepared.admissionSHA256, 'CAPTURE_HOST_WRONG_SOURCE_ADMISSION');
}

function normalPluginPath(config, userData) {
  need(typeof config.pluginPath === 'string' && path.isAbsolute(config.pluginPath), 'CAPTURE_HOST_TARGET_REQUIRED');
  const target = path.resolve(config.pluginPath), plugins = path.join(userData, 'plugins');
  need(samePath(path.dirname(target), plugins) && /^tracked-capture-[a-z0-9][a-z0-9-]{7,63}$/.test(path.basename(target)),
    'CAPTURE_HOST_EXACT_PLUGIN_PATH_REQUIRED');
  ordinary(plugins, true);
  try {fs.lstatSync(target); throw Error('CAPTURE_HOST_TARGET_ALREADY_EXISTS');}
  catch (error) {if (error.code !== 'ENOENT') throw error;}
  return target;
}

// This is the verification controller for a stopped-host materialization.
// It never loads an extension, copies to plugins, posts close or starts Vortex.
export function verifyTrackedCaptureHost(kit, rootReviewSHA256) {
  need(process.platform === 'win32' && typeof kit === 'string' && path.isAbsolute(kit),
    'WINDOWS_TRACKED_CAPTURE_HOST_REQUIRED');
  const dir = path.resolve(kit), relative = path.relative(scratch, dir);
  need(relative && !path.isAbsolute(relative) && !relative.startsWith('..'), 'CAPTURE_HOST_SCRATCH_ONLY');
  ordinary(dir, true);
  const read = (file, limit = 1024 * 1024) => readBounded(path.join(dir, file), limit);
  const approval = read('ROOT-CAPTURE-REVIEW.json');
  need(isSHA(rootReviewSHA256) && sha(approval) === rootReviewSHA256, 'CAPTURE_HOST_ROOT_REVIEW_PIN_REQUIRED');
  const readyBytes = read('READY.prepared.json');
  const preparedBytes = read('reviewed.prepared.json', 8 * 1024 * 1024);
  const effectiveBytes = read('reviewed.json', 8 * 1024 * 1024);
  const ready = json.parseStrictJSON(readyBytes);
  const prepared = json.parseStrictJSON(preparedBytes, {maxBytes: 8 * 1024 * 1024});
  const effective = json.parseStrictJSON(effectiveBytes, {maxBytes: 8 * 1024 * 1024});
  const admissionBytes = readBounded(path.resolve(prepared.admissionFile), 1024 * 1024);
  const admission = json.parseStrictJSON(admissionBytes);
  need(admission?.newChangedSourceReviewComplete === true && Array.isArray(admission.allDiskExtensions)
    && admission.allDiskExtensions.length > 0, 'CAPTURE_HOST_EXTENSION_SOURCE_REVIEW_REQUIRED');
  const bound = verifyTrackedCapture(dir, {materialization: true});
  need(bound.hostVersion === '2.11.0', 'CAPTURE_HOST_EXACT_211_KIT_REQUIRED');
  const observed = {readySHA256:sha(readyBytes), preparedSHA256:sha(preparedBytes),
    effectiveSHA256:sha(effectiveBytes), admissionSHA256:sha(admissionBytes),
    hostManifestSHA256:sha(readBounded(path.join(here, 'stock-vortex-2.11.0-admission.json'), 1024 * 1024))};
  verifyReadOnlyBinding(prepared, effective, json.parseStrictJSON(approval), observed, Date.now());
  const appData = process.env.APPDATA;
  need(typeof appData === 'string' && path.isAbsolute(appData), 'CAPTURE_HOST_ORDINARY_USERDATA_REQUIRED');
  const target = normalPluginPath(prepared, path.join(appData,'Vortex'));
  const root = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Vortex');
  const exe = path.join(root, 'Vortex.exe'), asar = path.join(root, 'resources/app.asar');
  need(sha(readBounded(exe, 300 * 1024 * 1024)) === stock.provenance.vortexExeSha256
    && sha(readBounded(asar, 512 * 1024 * 1024)) === stock.appAsarSha256, 'CAPTURE_HOST_OFFICIAL_BYTES_REQUIRED');
  // Bind the file bytes again in this controller. READY alone is caller input.
  for (const row of ready.filesToCopy) {
    const size = row.source === 'reviewed.json' ? 8 * 1024 * 1024 : 1024 * 1024;
    need(sha(read(row.source, size)) === row.sha256, 'CAPTURE_HOST_COPY_BYTES_CHANGED');
  }
  need(bound.targetProfileId === prepared.health.profileId, 'CAPTURE_HOST_PROFILE_CHANGED');
  need(sha(read('READY.prepared.json')) === observed.readySHA256
    && sha(read('reviewed.prepared.json', 8 * 1024 * 1024)) === observed.preparedSHA256
    && sha(read('ROOT-CAPTURE-REVIEW.json')) === rootReviewSHA256, 'CAPTURE_HOST_ROOT_PINS_CHANGED');
  verifyReadOnlyBinding(prepared, effective, json.parseStrictJSON(approval), observed, Date.now());
  return {status:'reviewed-for-read-capture', profileId:bound.targetProfileId, target,
    copyRows:ready.filesToCopy.length, rootReviewSHA256, hostManifestSHA256:observed.hostManifestSHA256,
    localMetadataLookupMayPopulateCache:true, liveFreshnessVerified:false,
    materialized:false, activationGranted:false, nativeEffects:false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    need(process.argv.length === 4, 'USAGE_TRACKED_CAPTURE_HOST_KIT_ROOT_REVIEW_SHA256');
    console.log(JSON.stringify(verifyTrackedCaptureHost(process.argv[2], process.argv[3])));
  } catch (error) {
    console.error(/^[A-Z0-9_]{1,120}$/.test(error.message) ? error.message : 'CAPTURE_HOST_REVIEW_REFUSED');
    process.exitCode = 1;
  }
}
