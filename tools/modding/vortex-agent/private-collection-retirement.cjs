'use strict';

const { supportsPrivateCollection } = require('./collection-wizard-host.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const { build } = require('./paths.cjs');
const { ACTIVE, TERMINAL, validDownloadId } = require('./download-identity.cjs');
const { inspectCollectionZip, LIMITS } = require('./own-zip.cjs');
const { readModRecordFingerprints } = require('./mod-record-fingerprints.cjs');
const { verifyRootInventory } = require('./private-collection-stage.cjs');

const QUESTION = 'Are you sure you want to remove the collection?';
const REMOVE = 'Remove collection';
const TEXT = 'This collection will be removed from Vortex and unlinked from any associated mods. '
  + 'You can also choose to uninstall mods related to this collection and delete the downloaded archives.\n'
  + '\nPlease note, some mods may be required by multiple collections.\n'
  + '\nAre you sure you want to remove "{{collectionName}}" from your collections?';
const omit = (map, key) => Object.fromEntries(Object.entries(map).filter(([id]) => id !== key));
const need = (condition, reason) => { if (!condition) throw Error('COLLECTION_RETIRE_' + reason); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const absent = file => fs.lstatSync(file, { throwIfNoEntry: false }) === undefined;
const stamp = stat => [stat.dev, stat.ino, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
const pin = /^[a-f0-9]{64}$/;
const rootId = /^[A-Za-z0-9_-]{1,64}$/;

function inspect(file, limit) {
  function observe() {
    const stat = fs.lstatSync(file, { bigint: true });
    need(stat.isFile() && stat.nlink === 1n && stat.ino !== 0n && stat.size <= BigInt(limit)
      && path.relative(file, fs.realpathSync.native(file)) === '', 'FILE_PATH_OR_IDENTITY');
    return stat;
  }
  const initial = observe();
  const identity = stamp(initial);
  const fd = fs.openSync(file, 'r');
  const revalidate = () => need(stamp(observe()) === identity, 'FILE_CHANGED');
  try {
    need(stamp(fs.fstatSync(fd, { bigint: true })) === identity, 'FILE_CHANGED');
    const bytes = Buffer.alloc(Number(initial.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      need(count > 0, 'FILE_CHANGED');
      offset += count;
    }
    need(fs.readSync(fd, Buffer.alloc(1), 0, 1, bytes.length) === 0, 'FILE_CHANGED');
    need(BigInt(bytes.length) === initial.size && stamp(fs.fstatSync(fd, { bigint: true })) === identity, 'FILE_CHANGED');
    revalidate();
    return { bytes, revalidate, identity:`${initial.dev}:${initial.ino}` };
  } finally { fs.closeSync(fd); }
}

function expectedDialog(dialog, api, util, collection) {
  const name = util.renderModName(collection);
  return typeof dialog?.id === 'string' && /^[^\x00-\x1f\x7f]{1,128}$/.test(dialog.id)
    && dialog.type === 'question' && dialog.title === QUESTION && dialog.defaultAction === undefined
    && same(dialog.actions, ['Close', REMOVE]) && same(dialog.content, {
      text: TEXT,
      parameters: { collectionName: name },
      checkboxes: [
        { id: 'delete_mods', text: api.translate('Remove mods'), value: false },
        { id: 'delete_archives', text: api.translate('Delete mod archives'), value: false },
      ],
    });
}

function protectedState(state, gameId, modId, archiveId) {
  const p = state.persistent;
  return { mods: { ...p.mods, [gameId]: omit(p.mods[gameId], modId) },
    downloads: omit(p.downloads.files, archiveId), settings: state.settings,
    profiles: Object.fromEntries(Object.entries(p.profiles).map(([id, profile]) => [id, profile.gameId === gameId
      ? { ...profile, modState: profile.modState === undefined ? undefined : omit(profile.modState, modId) }
      : profile])) };
}

function quiet(state, args) {
  const { base, collections, notifications } = state.session;
  need(collections && collections.activeSession === undefined && Array.isArray(notifications?.dialogs)
    && base?.toolsRunning && !Object.keys(base.toolsRunning).length
    && base.activity && Object.values(base.activity).every(group => Array.isArray(group) && group.length === 0)
    && state.settings.profiles?.nextProfileId === args.profileId, 'HOST_BUSY_OR_UNAVAILABLE');
  need(Object.values(state.persistent.downloads.files).every(row => !ACTIVE.has(row.state) && TERMINAL.has(row.state))
    && Object.values(state.persistent.mods).every(mods => Object.values(mods).every(mod => mod.state === 'installed')),
  'INSTALL_OR_DOWNLOAD_PENDING');
}

function rootInventory(directory, payload) {
  need(path.relative(directory, fs.realpathSync.native(directory)) === '', 'STAGED_ROOT_PATH_CHANGED');
  verifyRootInventory(directory, payload);
  const files = Object.entries(payload).map(([relative, digest]) => {
    const file = inspect(path.join(directory, relative), LIMITS.archiveBytes);
    need(sha(file.bytes) === digest, 'STAGED_ROOT_DIFFERS_FROM_KEEPER');
    return file.revalidate;
  });
  return () => {
    need(path.relative(directory, fs.realpathSync.native(directory)) === '', 'STAGED_ROOT_PATH_CHANGED');
    verifyRootInventory(directory, payload);
    for (const revalidate of files) revalidate();
  };
}

function createPrivateCollectionRetirement(api, selectors, util, admit, { dataRoot = build,
  timeoutMs = 45000, settledMs = 1500, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => performance.now() } = {}) {
  return async (args, effect, beforeCompletion) => {
    const { gameId, profileId, modId, expectedRootSHA256, keeperSHA256 } = args;
    need(gameId === 'cyberpunk2077' && typeof modId === 'string' && rootId.test(modId)
      && [keeperSHA256, expectedRootSHA256].every(value => typeof value === 'string' && pin.test(value)),
      'ARGUMENTS');
    const admission = await admit();
    need(supportsPrivateCollection(admission.hostVersion) && typeof api.closeDialog === 'function'
      && typeof util.findDownloadByRef === 'function' && typeof util.testModReference === 'function'
      && typeof util.renderModName === 'function' && typeof util.findModByRef === 'function'
      && typeof util.getGame === 'function', 'HOST_UNREVIEWED');
    const readState = api.getState, closeDialog = api.closeDialog, emit = api.events.emit;
    const initial = api.getState();
    quiet(initial, args);
    need(initial.session.notifications.dialogs.length === 0 && api.events.listenerCount('remove-collection') === 1, 'DIALOG_OR_LISTENER_AMBIGUOUS');
    const { persistent } = initial;
    const root = persistent.mods[gameId][modId];
    need(root?.type === 'collection' && root.state === 'installed' && root.attributes?.editable !== true
      && ['collectionId', 'collectionSlug', 'revisionId', 'revisionNumber'].every(key => root.attributes?.[key] == null)
      && typeof root.installationPath === 'string' && rootId.test(root.installationPath) && Array.isArray(root.rules) && root.rules.length > 0
      && root.rules.length <= 512 && validDownloadId(root.archiveId), 'ROOT_UNSUPPORTED');
    function checkDeploymentType() {
      const paths = util.getGame(gameId)?.getModPaths(args.gamePath);
      need(paths && typeof paths === 'object' && !Object.hasOwn(paths, 'collection'), 'COLLECTION_TYPE_CAN_DEPLOY');
    }
    checkDeploymentType();
    const rootRecord = structuredClone(root);
    const archiveId = root.archiveId;
    need(readModRecordFingerprints(api, selectors, { gameId, profileId, modIds:[modId] }).records[0].recordDigest
      === expectedRootSHA256, 'ROOT_FINGERPRINT_CHANGED');
    need(Object.values(persistent.profiles).every(p => p.gameId !== gameId
      || ((!p.modState?.[modId] || p.modState[modId].enabled === false)
        && !p.modState?.[modId]?.pendingRemoval)), 'ROOT_STILL_IN_USE');
    for (const [game, mods] of Object.entries(persistent.mods)) {
      for (const [id, mod] of Object.entries(mods)) {
        if (game === gameId && id === modId) continue;
        need(mod.archiveId !== archiveId
          && !(game === gameId && (
            mod.installationPath?.toLowerCase() === root.installationPath.toLowerCase()
            || (mod.rules ?? []).some(rule => rule.type === 'requires'
              && util.testModReference({ ...root, id:modId }, rule.reference)))), 'ROOT_HAS_CONSUMERS');
      }
    }

    const downloads = persistent.downloads.files;
    const linked = downloads[archiveId];
    need(Object.keys(downloads).length <= 10000, 'DOWNLOAD_COUNT_LIMIT');
    for (const rule of root.rules) {
      need(!(rule.type === 'requires' && rule.ignored !== true)
        || util.findModByRef(rule.reference, persistent.mods[gameId]) !== undefined, 'ROOT_INSTALL_INCOMPLETE');
      const match = util.findDownloadByRef(rule.reference, downloads);
      need(match === undefined || (match !== archiveId && downloads[match]?.state === 'finished'), 'MEMBER_DOWNLOAD_WOULD_CHANGE');
    }
    const keeper = inspect(path.join(dataRoot, 'collection-retirement-keepers', keeperSHA256 + '.zip'), LIMITS.archiveBytes);
    need(sha(keeper.bytes) === keeperSHA256, 'KEEPER_DIGEST_CHANGED');
    const dir = path.join(args.stagingPath, root.installationPath);
    function checkForeignStaging(current) {
      for (const [game, mods] of Object.entries(current.persistent.mods)) {
        if (game === gameId || Object.keys(mods).length === 0) continue;
        const configured = selectors.installPathForGame(current, game);
        need(typeof configured === 'string' && path.isAbsolute(configured), 'FOREIGN_STAGING_UNAVAILABLE');
        const other = fs.lstatSync(configured, { throwIfNoEntry:false });
        if (!other) continue;
        const resolved = fs.realpathSync.native(configured);
        const relative = path.relative(dir, resolved);
        need((relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
          && (path.relative(args.stagingPath, resolved) !== ''
            || Object.values(mods).every(mod => mod.installationPath?.toLowerCase() !== root.installationPath.toLowerCase())),
        'FOREIGN_STAGING_OVERLAPS_ROOT');
      }
    }
    checkForeignStaging(initial);
    const checkStaged = rootInventory(dir, inspectCollectionZip(keeper.bytes).payload);
    let managedArchive;
    let checkArchive = () => {};
    if (linked !== undefined) {
      const info = linked.modInfo;
      need(linked.state === 'finished' && same(linked.game, [gameId]) && typeof linked.localPath === 'string'
        && info?.source !== 'nexus' && info?.nexus == null
        && [info, info?.ids, info?.meta?.details].every(record => ['modId','fileId','revisionId','revisionNumber','collectionId','collectionSlug']
          .every(key => record?.[key] == null))
        && /^[^\\/:*?"<>|\x00-\x1f]{1,200}\.zip$/i.test(linked.localPath)
        && !linked.localPath.endsWith(' .zip'), 'ROOT_ARCHIVE_UNSUPPORTED');
      need(Object.entries(downloads).every(([id, row]) => id === archiveId || typeof row.localPath !== 'string'
        || row.localPath.toLowerCase() !== linked.localPath.toLowerCase()), 'ROOT_ARCHIVE_SHARED');
      managedArchive = path.join(args.downloadPath, linked.localPath);
      const original = inspect(managedArchive, LIMITS.archiveBytes);
      need(original.identity !== keeper.identity, 'ROOT_ARCHIVE_IS_KEEPER');
      need(sha(original.bytes) === keeperSHA256, 'ROOT_ARCHIVE_DIFFERS_FROM_KEEPER');
      checkArchive = original.revalidate;
    }
    const protectedBefore = structuredClone(protectedState(initial, gameId, modId, archiveId));
    const linkedBefore = structuredClone(linked);
    const manifestFile = path.join(args.gamePath, 'vortex.deployment.json');
    const manifest = inspect(manifestFile, 16 * 1024 * 1024);
    const manifestRows = JSON.parse(manifest.bytes).files;
    need(Array.isArray(manifestRows) && manifestRows.length <= 50000
      && manifestRows.every(row => typeof row.source === 'string' && row.source.toLowerCase() !== root.installationPath.toLowerCase()),
    'ROOT_PRESENT_IN_DEPLOYMENT');

    function state() {
      admit.revalidate(admission);
      checkDeploymentType();
      need(api.getState === readState && api.closeDialog === closeDialog && api.events.emit === emit, 'NATIVE_API_CHANGED');
      const current = api.getState();
      need(selectors.activeGameId(current) === gameId && selectors.activeProfileId(current) === profileId, 'CONTEXT_CHANGED');
      need(same(protectedState(current, gameId, modId, archiveId), protectedBefore), 'PROTECTED_STATE_CHANGED');
      keeper.revalidate();
      manifest.revalidate();
      return current;
    }
    function before(prompt) {
      const current = state();
      quiet(current, args);
      checkForeignStaging(current);
      need(same(current.persistent.mods[gameId][modId], rootRecord)
        && same(current.persistent.downloads.files[archiveId], linkedBefore)
        && Object.values(current.persistent.profiles).every(p => p.gameId !== gameId
          || ((!p.modState?.[modId] || p.modState[modId].enabled === false)
            && !p.modState?.[modId]?.pendingRemoval)), 'ROOT_CHANGED');
      checkStaged();
      checkArchive();
      const dialogs = current.session.notifications.dialogs;
      need(prompt ? dialogs.length === 1 && same(dialogs[0], prompt)
        : dialogs.length === 0 && api.events.listenerCount('remove-collection') === 1, 'DIALOG_CHANGED');
    }
    let prompt;
    await effect(() => {
      need(api.events.emit('remove-collection', modId), 'NATIVE_LISTENER_MISSING');
      const dialogs = api.getState().session.notifications.dialogs;
      need(dialogs.length === 1 && expectedDialog(dialogs[0], api, util, rootRecord), 'NATIVE_PROMPT_UNREVIEWED');
      prompt = structuredClone(dialogs[0]);
    }, () => before());
    await effect(() => closeDialog.call(api, prompt.id, REMOVE, { delete_mods:false, delete_archives:false }),
      () => before(prompt));

    function verifyRemoved() {
      const current = state();
      quiet(current, args);
      need(current.session.notifications.dialogs.length === 0 && !Object.hasOwn(current.persistent.mods[gameId], modId)
        && !Object.hasOwn(current.persistent.downloads.files, archiveId) && absent(dir)
        && (!managedArchive || absent(managedArchive)), 'REMOVAL_NOT_SETTLED');
    }
    const deadline = now() + timeoutMs;
    let goneAt;
    while (now() < deadline) {
      const current = state();
      need(current.session.notifications.dialogs.length === 0, 'FOLLOW_UP_DIALOG');
      if (!current.persistent.mods[gameId][modId] && absent(dir)
        && !current.persistent.downloads.files[archiveId] && (!managedArchive || absent(managedArchive))) {
        goneAt ??= now();
        if (now() - goneAt >= settledMs) {
          verifyRemoved();
          beforeCompletion(verifyRemoved);
          return { modId, expectedRootSHA256, keeperSHA256, rootRemoved:true,
            rootArchiveRemoved:linked !== undefined, memberModsPreserved:true, memberDownloadsPreserved:true,
            profilesPreserved:true, settingsPreserved:true, deploymentManifestPreserved:true };
        }
      } else goneAt = undefined;
      await sleep(100);
    }
    throw Error('COLLECTION_RETIRE_TIMEOUT');
  };
}

module.exports = { createPrivateCollectionRetirement };
