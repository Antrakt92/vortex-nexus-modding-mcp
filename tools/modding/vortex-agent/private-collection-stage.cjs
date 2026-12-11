'use strict';

const { supportsPrivateCollection } = require('./collection-wizard-host.cjs');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { build } = require('./paths.cjs');
const { ACTIVE, TERMINAL, positiveId, validDownloadId } = require('./download-identity.cjs');
const { readTrackedReview, provePrivateCollectionRoot, proveStagedReview, reviewedTrackedPins } = require('./collection-wizard-tracked.cjs');

const need = (condition, code) => { if (!condition) throw Error('COLLECTION_WIZARD_PRIVATE_' + code); };
const pathAbsent = file => fs.lstatSync(file, { throwIfNoEntry: false }) === undefined;
const busyDownload = new Set([...ACTIVE, 'pending', 'queued']);
const revisionKeys = ['collectionId', 'collectionSlug', 'revisionId', 'revisionNumber'];

function matchesPrivateRootDownload(download, gameId, modId) {
  const info = download?.modInfo;
  return download?.state === 'finished' && download.localPath === modId + '.zip'
    && isDeepStrictEqual(download.game, [gameId])
    && info?.nexus == null && info?.source !== 'nexus'
    && revisionKeys.every(key => info?.ids?.[key] == null && info?.[key] == null)
    && [info, info?.ids, info?.meta?.details].every(value =>
      !positiveId(value?.modId) && !positiveId(value?.fileId));
}

function verifyRootInventory(root, expected) {
  const paths = new Set(Object.keys(expected));
  const directories = new Set();
  for (const name of paths) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'));
  }
  function enumerate(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        need(directories.has(name), 'STAGED_INVENTORY_CHANGED');
        enumerate(name);
      } else need(entry.isFile() && paths.delete(name), 'STAGED_INVENTORY_CHANGED');
    }
  }
  enumerate('');
  need(!paths.size, 'STAGED_INVENTORY_CHANGED');
}

async function nativeCallback(api, event, args) {
  const timeoutMs = 45000;
  const deadline = performance.now() + timeoutMs;
  let timer;
  try {
    const result = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('COLLECTION_WIZARD_PRIVATE_NATIVE_TIMEOUT')), timeoutMs);
      const callback = (error, value) => error ? reject(Error('COLLECTION_WIZARD_PRIVATE_NATIVE_FAILED')) : resolve(value);
      need(api.events.emit(event, ...args(callback)), 'NATIVE_LISTENER_MISSING');
    });
    need(performance.now() < deadline, 'NATIVE_TIMEOUT');
    return result;
  } finally { clearTimeout(timer); }
}

function verifyReleaseBaseline(baseline, candidateSHA256, manifest, readMetadata) {
  if (baseline === undefined) return;
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  need(typeof readMetadata === 'function' && Buffer.isBuffer(manifest)
    && candidateSHA256 === baseline.candidateSHA256
    && sha(manifest) === baseline.manifestSHA256, 'RELEASE_BASELINE_DIFFERS');
  need(sha(JSON.stringify(readMetadata())) === baseline.stateSHA256, 'RELEASE_BASELINE_DIFFERS');
}

function createPrivateCollectionStage(api, admit, root = build, readReleaseState, observeInstall) {
  return async (args, effect, beforeCompletion, proveArchive) => {
    const admission = await admit();
    need(supportsPrivateCollection(admission.hostVersion), 'HOST_UNREVIEWED');
    const review = readTrackedReview(path.join(root, 'collection-review'), args.trackedReviewSHA256);
    const source = provePrivateCollectionRoot(path.join(root, 'collection-inbox'), args.modId, review);
    const name = path.basename(source.file);
    const game = args.gameId;
    const ownerPath = path.join(args.stagingPath, args.modId);
    const deployment = path.join(args.gamePath, 'vortex.deployment.json');
    function deploymentManifest() {
      const info = fs.lstatSync(deployment, { throwIfNoEntry: false });
      if (!info) return null;
      need(info.isFile() && info.size > 0 && info.size <= 16 * 1024 * 1024
        && path.relative(deployment, fs.realpathSync(deployment)) === '', 'DEPLOYMENT_UNVERIFIABLE');
      return fs.readFileSync(deployment);
    }
    const deploymentBefore = deploymentManifest();
    function capture() {
      const state = api.getState();
      return {
        mods: state.persistent.mods?.[game] ?? {},
        profiles: state.persistent.profiles,
        downloads: state.persistent.downloads.files,
      };
    }
    const initial = structuredClone(capture());
    function quiet() {
      admit.revalidate(admission);
      source.revalidate();
      const { persistent, session, settings } = api.getState();
      need(session.collections && session.collections.activeSession === undefined && session.notifications?.dialogs?.length === 0
        && settings.profiles?.nextProfileId === args.profileId
        && !Object.values(persistent.downloads.files).some(download => busyDownload.has(download.state))
        && !Object.values(persistent.mods?.[game] ?? {}).some(mod => mod.state === 'installing'), 'HOST_BUSY');
      need(Object.values(persistent.profiles).every(profile => profile.gameId !== game
        || profile.modState?.[args.modId]?.enabled !== true), 'ROOT_NOT_DISABLED');
      const observed = deploymentManifest();
      need(observed === deploymentBefore || (observed && deploymentBefore && observed.equals(deploymentBefore)),
        'DEPLOYMENT_CHANGED');
    }
    function assertNativeActivityIdle() {
      const activity = api.getState().session?.base?.activity;
      need(activity && typeof activity === 'object' && !Array.isArray(activity)
        && Object.values(activity).every(group => Array.isArray(group) && group.length === 0), 'HOST_BUSY');
    }
    function noOwner() {
      need(pathAbsent(ownerPath) && pathAbsent(ownerPath + '.installing')
        && !Object.keys(capture().mods).some(id => id.toLowerCase() === args.modId.toLowerCase()),
      'ROOT_COLLISION');
    }
    function noDownloadFiles() {
      need(pathAbsent(path.join(args.downloadPath, name)) && pathAbsent(path.join(args.downloadPath, name + '.part')),
        'DOWNLOAD_COLLISION');
    }
    quiet();
    noOwner();
    need(!Object.values(initial.downloads).some(row => row.localPath?.toLowerCase() === name.toLowerCase()),
      'DOWNLOAD_COLLISION');
    noDownloadFiles();
    assertNativeActivityIdle();
    const ids = await effect(() => nativeCallback(api, 'import-downloads', cb => [[source.file], rows => cb(null, rows), true]), () => {
      quiet(); noOwner(); need(isDeepStrictEqual(capture(), initial), 'BASELINE_CHANGED');
      if (args.releaseBaseline !== undefined)
        verifyReleaseBaseline(args.releaseBaseline, review.candidateArchiveSHA256, deploymentManifest(),
          readReleaseState && (() => readReleaseState(args)));
      noDownloadFiles();
      assertNativeActivityIdle();
    });
    need(Array.isArray(ids) && ids.length === 1 && validDownloadId(ids[0]) && !Object.hasOwn(initial.downloads, ids[0]),
      'IMPORT_ID_UNVERIFIED');
    const [downloadId] = ids;
    const deadline = performance.now() + 15000;
    for (;;) {
      need(performance.now() < deadline, 'IMPORT_NOT_SETTLED');
      const state = capture().downloads[downloadId]?.state;
      const remaining = deadline - performance.now();
      need(remaining > 0, 'IMPORT_NOT_SETTLED');
      if (state === 'finished') break;
      need(!TERMINAL.has(state), 'IMPORT_REQUIRES_USER_ATTENTION');
      await new Promise(resolve => setTimeout(resolve, Math.min(150, remaining)));
    }
    const verifyArchive = await proveArchive({ downloadId, size: review.candidateArchiveBytes, sha256: review.candidateArchiveSHA256 });
    function verifyState(expectRoot) {
      quiet();
      verifyArchive();
      const snapshot = structuredClone(capture());
      const download = snapshot.downloads[downloadId];
      need(matchesPrivateRootDownload(download, game, args.modId), 'IMPORTED_IDENTITY_CHANGED');
      delete snapshot.downloads[downloadId];
      if (expectRoot) {
        const root = snapshot.mods[args.modId];
        const flags = snapshot.profiles[args.profileId]?.modState;
        const flag = flags?.[args.modId];
        need(root?.state === 'installed' && root.type === 'collection' && root.archiveId === downloadId
          && root.installationPath === args.modId && pathAbsent(ownerPath + '.installing')
          && (flag === undefined || flag.enabled === false), 'ROOT_NOT_DISABLED');
        reviewedTrackedPins(review, root.rules);
        delete snapshot.mods[args.modId];
        // Native install may create a disabled entry. Retain any existing entry
        // in the comparison so its stored flag and metadata must stay exact.
        if (flags && !Object.hasOwn(initial.profiles[args.profileId]?.modState ?? {}, args.modId)) delete flags[args.modId];
      } else noOwner();
      need(isDeepStrictEqual(snapshot, initial), 'COLLATERAL_STATE_CHANGED');
    }
    const modId = await effect(() => {
      observeInstall?.(args, downloadId);
      return nativeCallback(api, 'start-install-download', cb => [
        downloadId, { allowAutoEnable: false, profileId: args.profileId }, cb,
      ]);
    }, () => {
      verifyState(false);
      assertNativeActivityIdle();
    });
    need(modId === args.modId, 'ROOT_IDENTITY_CHANGED');
    const verifyStaged = await proveStagedReview(args.stagingPath, modId, review);
    const verify = () => { verifyState(true); verifyStaged(); verifyRootInventory(ownerPath, review.stagedRootFiles); };
    verify();
    beforeCompletion(verify);
    return { modId, downloadId, trackedReviewSHA256: args.trackedReviewSHA256, enabled: false,
      installedRecordVerified: true, payloadFilesVerified: Object.keys(review.stagedRootFiles).length };
  };
}

module.exports = { createPrivateCollectionStage, matchesPrivateRootDownload, verifyRootInventory, verifyReleaseBaseline };
