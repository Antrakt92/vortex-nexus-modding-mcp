'use strict';

const {isDeepStrictEqual, types: {isProxy}} = require('node:util');
const {isDownloadId, isNativeModId} = require('./install-settlement.cjs');

// The scope and inventory are projections from a future source-admitted executor.
// Equal observations do not prove census completeness, filesystem custody or permission.
const preparations = new WeakMap();
const limits = Object.freeze({owners: 10000, profiles: 2000});
const prefix = 'TRACKED_SIDE_BY_SIDE_';
const need = (condition, reason) => { if (!condition) throw Error(prefix + reason); };
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const md5 = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const filesystemId = value => typeof value === 'string' && /^[1-9]\d{0,24}:[1-9]\d{0,24}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const fold = name => name.toLowerCase();
const gameId = value => isDownloadId(value) && value === fold(value);
const same = isDeepStrictEqual;

function record(input, fields, reason) {
  need(input !== null && typeof input === 'object' && !isProxy(input) && !Array.isArray(input), reason);
  const proto = Object.getPrototypeOf(input);
  need((proto === Object.prototype || proto === null) && Reflect.ownKeys(input).length === fields.length, reason);
  return Object.freeze(Object.fromEntries(fields.map(field => {
    const descriptor = Object.getOwnPropertyDescriptor(input, field);
    need(descriptor?.enumerable && Object.hasOwn(descriptor, 'value'), reason);
    return [field, descriptor.value];
  })));
}

function inventory(input, limit, normalize, key, reason) {
  need(!isProxy(input) && Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype
    && input.length <= limit && Reflect.ownKeys(input).length === input.length + 1, reason);
  const rows = Array.from({length: input.length}, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    need(descriptor?.enumerable && Object.hasOwn(descriptor, 'value'), reason);
    return normalize(descriptor.value);
  });
  need(new Set(rows.map(key)).size === rows.length, reason);
  return Object.freeze(rows.sort((left, right) => {
    const lhs = key(left), rhs = key(right);
    if (lhs === rhs) return 0;
    return lhs < rhs ? -1 : 1;
  }));
}

function context(input) {
  const row = record(input, ['gameId', 'profileId', 'appAsarSha256', 'gameFilesystemId',
    'stagingFilesystemId', 'downloadFilesystemId'], 'CONTEXT');
  const ids = [row.gameFilesystemId, row.stagingFilesystemId, row.downloadFilesystemId];
  need(row.gameId === 'cyberpunk2077' && isDownloadId(row.profileId) && sha256(row.appAsarSha256)
    && ids.every(filesystemId) && new Set(ids).size === ids.length, 'CONTEXT');
  return row;
}

const windowsReserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;
function targetName(value) {
  return isNativeModId(value) && /^[\x20-\x7e]+$/.test(value) && !windowsReserved.test(value)
    // Stock matching takes the first applicable owner; array-index keys sort first.
    && !(/^(?:0|[1-9]\d{0,9})$/.test(value) && Number(value) < 0xffffffff)
    && !/\.installing$/i.test(value)
    && !['__proto__', 'constructor', 'prototype', '__folder_managed_by_vortex'].includes(fold(value));
}

function original(input) {
  const row = record(input, ['downloadId', 'nexusModId', 'nexusFileId', 'fileName', 'size',
    'sha256', 'md5', 'filesystemId', 'generationSha256'], 'ORIGINAL');
  need(isDownloadId(row.downloadId) && positive(row.nexusModId) && positive(row.nexusFileId)
    && isNativeModId(row.fileName) && /.+\.(?:zip|rar|7z)$/i.test(row.fileName) && !windowsReserved.test(row.fileName)
    && positive(row.size) && sha256(row.sha256) && md5(row.md5)
    && filesystemId(row.filesystemId) && sha256(row.generationSha256), 'ORIGINAL');
  return row;
}

function owner(input) {
  const row = record(input, ['gameId', 'id', 'installationPath', 'stagingFilesystemId', 'archiveId', 'archiveMd5',
    'nexusModId', 'nexusFileId', 'state', 'recordSha256', 'rulesSha256'], 'OWNER_INVENTORY');
  need(gameId(row.gameId) && isNativeModId(row.id)
    && (row.installationPath === null || isNativeModId(row.installationPath))
    && (row.stagingFilesystemId === null || filesystemId(row.stagingFilesystemId))
    && (row.archiveId === null || isDownloadId(row.archiveId))
    && (row.archiveMd5 === null || md5(row.archiveMd5))
    && (row.nexusModId === null || positive(row.nexusModId))
    && (row.nexusFileId === null || positive(row.nexusFileId))
    && ['installed', 'downloaded'].includes(row.state)
    && sha256(row.recordSha256) && sha256(row.rulesSha256), 'OWNER_INVENTORY');
  return row;
}

function profile(input) {
  const row = record(input, ['gameId', 'id', 'protectedStateSha256', 'targetEntry'], 'PROFILE_INVENTORY');
  need(gameId(row.gameId) && isDownloadId(row.id) && sha256(row.protectedStateSha256)
    && ['absent', 'disabled', 'enabled'].includes(row.targetEntry), 'PROFILE_INVENTORY');
  return row;
}

function protection(input) {
  const row = record(input, ['deployedBytesSha256', 'deploymentManifestSha256', 'retainedStagingSha256',
    'settingsSha256', 'otherDownloadsSha256'], 'PROTECTION');
  need(Object.values(row).every(sha256), 'PROTECTION');
  return row;
}

function observation(input) {
  const row = record(input, ['context', 'archive', 'owners', 'profiles', 'protected', 'destination'], 'OBSERVATION');
  const archive = record(row.archive, ['original', 'state', 'protectedMetadataSha256', 'installedOwner'], 'ARCHIVE');
  need(archive.state === 'finished' && sha256(archive.protectedMetadataSha256)
    && (archive.installedOwner === null || isNativeModId(archive.installedOwner)), 'ARCHIVE');
  const destination = record(row.destination, ['name', 'state', 'tempAbsent', 'physicalId', 'payloadSha256'], 'DESTINATION');
  need(targetName(destination.name) && destination.tempAbsent === true, 'DESTINATION');
  need(destination.state === 'absent' && destination.physicalId === null && destination.payloadSha256 === null
    || destination.state === 'installed' && filesystemId(destination.physicalId) && sha256(destination.payloadSha256), 'DESTINATION');
  return Object.freeze({
    context: context(row.context),
    archive: Object.freeze({...archive, original: original(archive.original)}),
    owners: inventory(row.owners, limits.owners, owner, entry => fold(entry.gameId) + ':' + fold(entry.id), 'OWNER_INVENTORY'),
    // Vortex profile IDs are global, including the IDs belonging to other games.
    profiles: inventory(row.profiles, limits.profiles, profile, entry => fold(entry.id), 'PROFILE_INVENTORY'),
    protected: protection(row.protected),
    destination,
  });
}

function prepareTrackedNexusSideBySideSelection(input, observed) {
  const row = record(input, ['context', 'original', 'newOwnerId', 'expectedPayloadSha256',
    'expectedRulesSha256'], 'PLAN');
  need(targetName(row.newOwnerId) && sha256(row.expectedPayloadSha256) && sha256(row.expectedRulesSha256), 'PLAN');
  const plan = Object.freeze({...row, context: context(row.context), original: original(row.original)});
  const initial = observation(observed);
  need(same(plan.context, initial.context), 'CONTEXT_CHANGED');
  need(same(plan.original, initial.archive.original) && initial.archive.installedOwner === null, 'ORIGINAL_CHANGED');
  need(initial.destination.name === plan.newOwnerId && initial.destination.state === 'absent', 'DESTINATION_OCCUPIED');
  const {gameId, profileId} = plan.context;
  const target = fold(plan.newOwnerId);
  const originalId = plan.original.filesystemId;
  need(![plan.context.gameFilesystemId, plan.context.stagingFilesystemId, plan.context.downloadFilesystemId]
    .includes(originalId) && initial.owners.every(entry => entry.stagingFilesystemId !== originalId), 'ORIGINAL_PHYSICAL_ALIAS');
  need(initial.profiles.some(entry => entry.gameId === gameId && entry.id === profileId), 'ACTIVE_PROFILE_UNPROVEN');
  need(initial.profiles.every(entry => entry.gameId !== gameId || entry.targetEntry === 'absent'), 'TARGET_PROFILE_ENTRY');
  for (const entry of initial.owners) {
    need(entry.archiveId !== plan.original.downloadId && entry.archiveMd5 !== plan.original.md5, 'ARCHIVE_ALREADY_OWNED');
    if (entry.gameId !== gameId) continue;
    need(entry.nexusModId !== plan.original.nexusModId || entry.nexusFileId !== plan.original.nexusFileId, 'ORIGINAL_ALREADY_OWNED');
    need(fold(entry.id) !== target && fold(entry.id) !== target + '.installing'
      && (entry.installationPath === null || ![target, target + '.installing'].includes(fold(entry.installationPath))), 'OWNER_COLLISION');
  }
  const prepared = Object.freeze({schema: 'tracked-nexus-side-by-side-selection/1', plan,
    modelAccepted: true, nativeInstallationVerified: false, effectsAllowed: false});
  preparations.set(prepared, initial);
  return prepared;
}

function verifyTrackedNexusSideBySideSelection(prepared, observed, phase) {
  const initial = preparations.get(prepared);
  need(initial && ['before', 'after'].includes(phase), 'UNRECOGNIZED_PREPARATION');
  const actual = observation(observed);
  if (phase === 'before') {
    need(same(initial, actual), 'PRE_EFFECT_DRIFT');
  } else {
    const {plan} = prepared;
    const {gameId, profileId} = plan.context;
    need(same(initial.context, actual.context), 'CONTEXT_CHANGED');
    need(same(initial.protected, actual.protected), 'PROTECTED_STATE_CHANGED');
    need(same(initial.archive.original, actual.archive.original)
      && initial.archive.protectedMetadataSha256 === actual.archive.protectedMetadataSha256
      && actual.archive.installedOwner === plan.newOwnerId, 'ORIGINAL_CHANGED');
    const ownerMatches = entry => entry.gameId === gameId && entry.id === plan.newOwnerId;
    const candidate = actual.owners.find(ownerMatches);
    need(candidate?.state === 'installed' && candidate.installationPath === plan.newOwnerId
      && candidate.stagingFilesystemId === actual.destination.physicalId
      && candidate.archiveId === plan.original.downloadId && candidate.archiveMd5 === plan.original.md5
      && candidate.nexusModId === plan.original.nexusModId && candidate.nexusFileId === plan.original.nexusFileId
      && candidate.rulesSha256 === plan.expectedRulesSha256, 'NEW_OWNER_UNVERIFIED');
    need(same(initial.owners, actual.owners.filter(entry => !ownerMatches(entry))), 'EXISTING_OWNERS_CHANGED');
    need(same(initial.profiles, actual.profiles.map(entry => entry.gameId === gameId && entry.id === profileId
      && entry.targetEntry === 'disabled' ? {...entry, targetEntry: 'absent'} : entry)), 'PROFILE_FLAGS_CHANGED');
    const protectedIdentities = [plan.original.filesystemId, plan.context.gameFilesystemId,
      plan.context.stagingFilesystemId, plan.context.downloadFilesystemId,
      ...initial.owners.map(entry => entry.stagingFilesystemId)];
    need(actual.destination.name === plan.newOwnerId && actual.destination.state === 'installed'
      && !protectedIdentities.includes(actual.destination.physicalId)
      && actual.destination.payloadSha256 === plan.expectedPayloadSha256, 'DESTINATION_UNVERIFIED');
  }
  return Object.freeze({phase, modelVerified: true, nativeInstallationVerified: false, effectsAllowed: false});
}

module.exports = {prepareTrackedNexusSideBySideSelection, verifyTrackedNexusSideBySideSelection};
