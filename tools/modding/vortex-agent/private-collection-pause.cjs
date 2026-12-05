'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual: same } = require('node:util');
const { normalizeSession } = require('./collection-wizard-native.cjs');
const { inspect } = require('./collection-wizard-dom.cjs');
const { ACTIVE, TERMINAL } = require('./download-identity.cjs');
const { matchesPrivateOrigin } = require('./private-collection-activation.cjs');

const EVENT = 'pause-collection';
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
  const expected = fileStamp();
  return () => need(fileStamp() === expected, 'DEPLOYMENT_MANIFEST_CHANGED');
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
  need(!normalized.stalled && normalized.totalMembers > 0 && normalized.totalMembers <= 512
    && normalized.statuses.installed === normalized.totalMembers
    && normalized.memberIdentity.every(([, type, status, id]) => type === 'requires' && status === 'installed'
      && typeof id === 'string' && state.persistent.mods[gameId]?.[id]?.state === 'installed'
      && state.persistent.profiles[profileId].modState?.[id]?.enabled === true)
    && new Set(normalized.memberIdentity.map(row => row[3])).size === normalized.totalMembers,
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
  const historyAfter = { ...sessionBefore, lastActiveSessionId:sessionId, activeSession:undefined,
    sessionHistory:{ ...sessionBefore.sessionHistory, [sessionId]:snapshot } };
  const manifest = pinManifest(args.gamePath);
  const t = (...input) => api.translate(...input);
  const dom = () => inspectDOM(getDocument(), { t });
  const originalOwner = state.persistent.mods[gameId][modId];
  const finishLabel = t('Revision {{number}}{{forceRevision}}', {
    replace:{ number:originalOwner.attributes?.version ?? '0', forceRevision:'' },
  });
  let completed = 0;
  const onDone = (game, mod) => { if (game === gameId && mod === modId) completed++; };
  onRelease(() => events.removeListener('did-install-collection', onDone));
  events.on('did-install-collection', onDone);

  function sample(transitioning = false) {
    need(api.getState === read && api.events === events && events.emit === emit
      && events.listenerCount(EVENT) === 1, 'NATIVE_HANDLER_CHANGED');
    binding.prepared.verifyFiles();
    manifest();
    const current = read.call(api);
    const { persistent, session } = current;
    const protectedNow = protect(current);
    need(matchesPrivateOrigin(current, selectors, args)
      && (same(protectedNow, retained) || (transitioning && same(protectedNow, expectedPaused))), 'PROTECTED_STATE_CHANGED');
    need(session.notifications?.dialogs?.length === 0 && session.base?.toolsRunning
      && Object.keys(session.base.toolsRunning).length === 0 && session.base.activity
      && Object.values(session.base.activity).every(group => Array.isArray(group) && group.length === 0)
      && Object.values(persistent.downloads.files).every(row => !ACTIVE.has(row.state) && TERMINAL.has(row.state))
      && Object.values(persistent.mods[gameId]).every(row => row.state === 'installed')
      && completed === 0, 'HOST_BUSY_OR_COMPLETED');
    return { collections:session.collections, pauseStateVerified:same(protectedNow, expectedPaused) };
  }
  function before() {
    need(binding.postprocessVerified?.() === true, 'POSTPROCESS_COMPLETION_UNPROVEN');
    need(same(sample().collections, sessionBefore), 'SESSION_CHANGED');
    const view = dom();
    need(view.status === 'observed' && view.phase === 'finish' && view.name === util.renderModName(originalOwner,{ version:false })
      && view.revisionLabel === finishLabel && view.buttons?.length === 1 && view.buttons[0].action === 'done'
      && view.buttons[0].enabled === true, 'DONE_REVIEW_SURFACE_UNPROVEN');
  }

  before();
  await effect(() => need(emit.call(events, EVENT, gameId, modId, 'user'), 'NATIVE_HANDLER_MISSING'), before);
  const deadline = now() + timeoutMs;
  function verifyTerminal() {
    const { collections, pauseStateVerified } = sample(true);
    if (same(collections, sessionBefore)) return false;
    need(same(collections, historyAfter) && pauseStateVerified, 'SESSION_HISTORY_UNVERIFIED');
    return dom().status === 'idle';
  }
  while (now() < deadline) {
    if (verifyTerminal() && now() < deadline) {
      beforeCompletion(() => need(verifyTerminal(), 'TERMINAL_STATE_CHANGED'));
      return { modId, downloadId:args.downloadId, sessionId, trackedReviewSHA256:args.trackedReviewSHA256,
        startRequestId:args.startRequestId, pauseCountBefore, pauseCountAfter:pauseCountBefore + 1, paused:true, nativeSessionRetained:true, installationCompleted:false,
        protectedStatePreserved:true, deploymentManifestPreserved:true };
    }
    await wait(Math.min(100, Math.max(0, deadline - now())));
  }
  throw Error('COLLECTION_PAUSE_TERMINAL_TIMEOUT');
}

module.exports = { pauseCollectionInstall };
