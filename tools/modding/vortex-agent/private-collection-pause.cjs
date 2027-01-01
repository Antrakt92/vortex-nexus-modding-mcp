'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual: same } = require('node:util');
const { normalizeSession } = require('./collection-wizard-native.cjs');
const { inspect } = require('./collection-wizard-dom.cjs');
const { ACTIVE, TERMINAL } = require('./download-identity.cjs');
const { matchesPrivateOrigin, matchesUniquePrivateCard, privateRevisionLabel } = require('./private-collection-activation.cjs');
const { validEarlyPause } = require('./receipts.cjs');

const EVENT = 'pause-collection';
const MODDED_CYBERPUNK_TOOL = 'V2077-game-exe-modded';
const need = (condition, reason) => { if (!condition) throw Error('COLLECTION_PAUSE_' + reason); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const bind = ['gameId','profileId','modId','downloadId','trackedReviewSHA256','sessionId','startRequestId'];
const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

function pinManifest(gamePath) {
  const file = path.join(gamePath, 'vortex.deployment.json');
  function fileStamp() {
    const stat = fs.lstatSync(file, { bigint:true, throwIfNoEntry:false });
    if (stat === undefined) return null;
    need(stat.isFile() && stat.ino > 0n && path.relative(file, fs.realpathSync.native(file)) === '',
      'MANIFEST_UNVERIFIABLE');
    return stamp(stat);
  }
  return fileStamp;
}

async function pauseCollectionInstall(api, selectors, util, args, binding, effect, beforeCompletion, onRelease, {
  getDocument = () => typeof document === 'object' ? document : null, inspectDOM = inspect,
  now = () => performance.now(), wait = sleep, timeoutMs = 10000,
} = {}) {
  need(binding?.committed === true && bind.every(key =>
    (key === 'startRequestId' ? binding.requestId : binding[key]) === args[key]), 'START_BINDING_REQUIRED');
  const { gameId, profileId, modId, sessionId } = args;
  const read = api.getState, events = api.events, emit = events.emit;
  const state = read.call(api);
  const initial = state.session?.collections;
  const active = initial?.activeSession;
  need(active?.gameId === gameId && active.profileId === profileId && active.collectionId === modId
    && active.sessionId === sessionId, 'SESSION_CHANGED');
  const normalized = normalizeSession(active, true);
  const early = args.earlyPause;
  // 2.12 InstallDriver defers postprocessing until all required members are
  // settled. Observe the owned dependency round instead of inferring success
  // from mere silence or accepting a deployment for an incomplete collection.
  const deferred = early !== undefined && binding.prepared.hostVersion === '2.12.0';
  const pending = normalized.memberIdentity.filter(row => row[2] !== 'installed');
  if (early !== undefined) {
    need(deferred || binding.prepared.hostVersion === '2.11.0', 'HOST_UNREVIEWED');
    need(validEarlyPause(early) && same(pending.map(row=>row[0]), [...early.pendingMemberKeys].sort())
      && pending.every(([,type,status,id])=>type==='requires' && status==='installing' && id===null),
    'EARLY_PENDING_MEMBERS_CHANGED');
  }
  const installed = normalized.memberIdentity.filter(row => row[2] === 'installed');
  need(!normalized.stalled && normalized.totalMembers > 0 && normalized.totalMembers <= 512
    && (early !== undefined || pending.length === 0)
    && installed.every(([, type, , id]) => type === 'requires'
      && typeof id === 'string' && state.persistent.mods[gameId]?.[id]?.state === 'installed'
      && state.persistent.profiles[profileId].modState?.[id]?.enabled === true)
    && new Set(installed.map(row => row[3])).size === installed.length,
  'SESSION_NOT_SETTLED');
  need(state.persistent.profiles[profileId].modState?.[modId]?.enabled === true, 'ROOT_NOT_ACTIVE');
  const snapshot = structuredClone(active);
  const sessionBefore = structuredClone(initial);
  const protect = current => ({
    mods:current.persistent.mods, profiles:current.persistent.profiles, downloads:current.persistent.downloads,
    collectionMetadata:current.persistent.collections, settings:current.settings,
  });
  const retained = structuredClone(protect(state));
  const attrs = retained.mods[gameId][modId].attributes;
  const pauseCountBefore = attrs?.collectionPauseCount ?? 0;
  need(Number.isSafeInteger(pauseCountBefore) && pauseCountBefore >= 0
    && pauseCountBefore < Number.MAX_SAFE_INTEGER, 'PAUSE_COUNT_UNVERIFIED');
  const expectedPaused = structuredClone(retained);
  expectedPaused.mods[gameId][modId].attributes = { ...attrs, collectionPauseCount:pauseCountBefore + 1 };
  const toolTimestamp = settings => settings?.gameMode?.discovered?.[gameId]?.tools?.[MODDED_CYBERPUNK_TOOL]?.timestamp;
  const initialToolTimestamp = toolTimestamp(retained.settings);
  const historyAfter = { ...sessionBefore, lastActiveSessionId:sessionId, activeSession:undefined,
    sessionHistory:{ ...sessionBefore.sessionHistory, [sessionId]:snapshot } };
  function sameResyncedSession(actual) {
    if (same(actual, snapshot)) return true;
    if (early === undefined || !actual?.mods) return false;
    // Stock cleanupPendingInstalls reconstructs cancelled dependencies before
    // finishInstallSession archives them. Accept only the reviewed status changes.
    const restored = structuredClone(actual);
    let noLongerDownloaded = 0;
    for (const [key] of pending) {
      const member = restored.mods[key];
      if (!member || !['installing','downloaded','pending'].includes(member.status)) return false;
      if (member.status === 'pending') noLongerDownloaded++;
      member.status = 'installing';
    }
    if (noLongerDownloaded !== 0) {
      if (!Number.isSafeInteger(restored.downloadedCount)) return false;
      restored.downloadedCount += noLongerDownloaded;
    }
    return same(restored, snapshot);
  }
  const manifestGeneration = pinManifest(args.gamePath);
  const initialManifestGeneration = manifestGeneration();
  const t = (...input) => api.translate(...input);
  const dom = () => inspectDOM(getDocument(), { t });
  const originalOwner = state.persistent.mods[gameId][modId];
  const finishLabel = privateRevisionLabel(t, originalOwner);
  let completed = 0;
  let dispatching = false;
  let dispatchTime;
  let postprocessed = 0;
  let deploymentRequests = 0;
  let dependencyRounds = 0;
  let unrelatedPostprocess = false;
  const onDone = (game, mod) => { if (game === gameId && mod === modId) completed++; };
  // The operation guard retains a single cleanup callback, including on failure.
  const subscriptions = [];
  onRelease(() => {
    for (const [name, listener] of subscriptions) events.removeListener(name, listener);
  });
  function listen(name, listener) {
    subscriptions.push([name, listener]);
    events.on(name, listener);
  }
  listen('did-install-collection', onDone);
  if (early !== undefined) {
    if (deferred) {
      const onRound = (game, mod, recommendations) => {
        if (!dispatching) return;
        if (game === gameId && mod === modId && recommendations === false) dependencyRounds++;
        else unrelatedPostprocess = true;
      };
      listen('did-install-dependencies', onRound);
    }
    const onPostprocess = (game, mod) => {
      if (!dispatching) return;
      if (game === gameId && mod === modId) postprocessed++;
      else unrelatedPostprocess = true;
    };
    const onDeploy = (_callback, profile, _progress, options) => {
      if (!dispatching) return;
      if ((profile === undefined || profile === profileId) && options?.isCollectionPostprocessCall === true) deploymentRequests++;
      else unrelatedPostprocess = true;
    };
    listen('collection-postprocess-complete', onPostprocess);
    listen('deploy-mods', onDeploy);
  }

  function sample(transitioning = false) {
    need(api.getState === read && api.events === events && events.emit === emit
      && events.listenerCount(EVENT) === 1, 'NATIVE_HANDLER_CHANGED');
    binding.prepared.verifyFiles();
    if (early === undefined || deferred || !transitioning)
      need(manifestGeneration() === initialManifestGeneration, 'DEPLOYMENT_MANIFEST_CHANGED');
    const current = read.call(api);
    const { persistent, session } = current;
    const protectedNow = protect(current);
    const waitingForOwnedPostprocess = !deferred && early !== undefined && transitioning && postprocessed === 0;
    const observedToolTimestamp = toolTimestamp(protectedNow.settings);
    const refreshedTool = !deferred && early !== undefined && transitioning && postprocessed === 1 && deploymentRequests === 1
      && Number.isSafeInteger(initialToolTimestamp) && Number.isSafeInteger(observedToolTimestamp)
      && observedToolTimestamp > initialToolTimestamp && observedToolTimestamp >= dispatchTime
      && observedToolTimestamp <= Date.now();
    const checkedState = { ...protectedNow };
    if (refreshedTool) {
      // Cyberpunk Support re-registers the modded tool on deployment. The
      // discovered-tool reducer stamps that refresh without editing preferences.
      checkedState.settings = structuredClone(protectedNow.settings);
      checkedState.settings.gameMode.discovered[gameId].tools[MODDED_CYBERPUNK_TOOL].timestamp = initialToolTimestamp;
    }
    need(matchesPrivateOrigin(current, selectors, args), 'PROTECTED_STATE_CHANGED_ORIGIN');
    if (!waitingForOwnedPostprocess) {
      for (const key of Object.keys(retained)) {
        need(same(checkedState[key], retained[key]) || (transitioning && same(checkedState[key], expectedPaused[key])),
          'PROTECTED_STATE_CHANGED_' + key.toUpperCase());
      }
    }
    const activity = session.base?.activity;
    const quiet = activity && Object.values(activity).every(group => Array.isArray(group) && group.length === 0);
    const ownDependencies = activity && same(activity.installing_dependencies, [modId])
      && Object.entries(activity).every(([key, group])=>key==='installing_dependencies'
        || (Array.isArray(group) && group.length===0));
    need(session.notifications?.dialogs?.length === 0 && session.base?.toolsRunning
      && Object.keys(session.base.toolsRunning).length === 0 && session.base.activity
      && (early === undefined ? quiet : transitioning || ownDependencies)
      && Object.values(persistent.downloads.files).every(row => !ACTIVE.has(row.state) && TERMINAL.has(row.state))
      && Object.values(persistent.mods[gameId]).every(row => row.state === 'installed')
      && completed === 0, 'HOST_BUSY_OR_COMPLETED');
    return { collections:session.collections, mods:persistent.mods[gameId], quiet,
      pauseStateVerified:same(checkedState, expectedPaused), observedToolTimestamp };
  }
  function before() {
    if (early !== undefined) {
      const current = sample().collections;
      need(state.settings?.automation?.deploy === false && binding.matchesActiveSession?.(current.activeSession) === true,
        'EARLY_SESSION_GENERATION_UNVERIFIED');
      need(same(current, sessionBefore) && dom().status === 'idle', 'EARLY_SESSION_CHANGED');
      return;
    }
    need(binding.postprocessVerified?.() === true, 'POSTPROCESS_COMPLETION_UNPROVEN');
    const { collections, mods } = sample();
    need(same(collections, sessionBefore), 'SESSION_CHANGED');
    const view = dom();
    need(view.status === 'observed' && view.phase === 'finish' && view.revisionLabel === finishLabel
      && view.buttons?.length === 1 && view.buttons[0].action === 'done' && view.buttons[0].enabled === true
      && matchesUniquePrivateCard(view, mods, modId, util, t), 'DONE_REVIEW_SURFACE_UNPROVEN');
  }

  before();
  await effect(() => {
    dispatching = true;
    dispatchTime = Date.now();
    need(emit.call(events, EVENT, gameId, modId, 'user'), 'NATIVE_HANDLER_MISSING');
  }, before);
  const deadline = now() + timeoutMs;
  function verifyTerminal() {
    const { collections, quiet, pauseStateVerified, observedToolTimestamp } = sample(true);
    if (early !== undefined) need(!unrelatedPostprocess && (deferred
      ? postprocessed === 0 && deploymentRequests === 0 && dependencyRounds <= 1
      : postprocessed <= 1 && deploymentRequests <= 1),
      'EARLY_POSTPROCESS_UNVERIFIED');
    if (same(collections, sessionBefore)) return false;
    if (early !== undefined && collections?.activeSession !== undefined) {
      need(sameResyncedSession(collections.activeSession)
        && same({ ...collections, activeSession:snapshot }, sessionBefore), 'SESSION_HISTORY_UNVERIFIED');
      return false;
    }
    const history = collections?.sessionHistory?.[sessionId];
    need(sameResyncedSession(history)
      && same({ ...collections, sessionHistory:{ ...collections?.sessionHistory,[sessionId]:snapshot } },historyAfter),
    'SESSION_HISTORY_UNVERIFIED');
    if (!pauseStateVerified && early !== undefined && postprocessed === 0) return false;
    need(pauseStateVerified,'SESSION_HISTORY_UNVERIFIED');
    if (dom().status !== 'idle') return false;
    if (early !== undefined && !(quiet && (deferred
      ? dependencyRounds === 1 : postprocessed === 1 && deploymentRequests === 1))) return false;
    return { observedToolTimestamp };
  }
  while (now() < deadline) {
    const terminal = verifyTerminal();
    if (terminal && now() < deadline) {
      const finalManifestGeneration = manifestGeneration();
      beforeCompletion(() => need(same(verifyTerminal(),terminal) && manifestGeneration() === finalManifestGeneration, 'TERMINAL_STATE_CHANGED'));
      return { modId, downloadId:args.downloadId, sessionId, trackedReviewSHA256:args.trackedReviewSHA256,
        startRequestId:args.startRequestId, pauseCountBefore, pauseCountAfter:pauseCountBefore + 1, paused:true, nativeSessionRetained:true, installationCompleted:false,
        protectedStatePreserved:true, deploymentManifestPreserved:finalManifestGeneration === initialManifestGeneration,
        ...(early !== undefined && { earlyPause:true, nativePostprocessObserved:!deferred,
          ...(deferred && {nativePostprocessDeferred:true}),
          nativeToolDiscoveryTimestampRefreshed:terminal.observedToolTimestamp !== initialToolTimestamp }) };
    }
    await wait(Math.min(100, Math.max(0, deadline - now())));
  }
  throw Error('COLLECTION_PAUSE_TERMINAL_TIMEOUT');
}

module.exports = { pauseCollectionInstall };
