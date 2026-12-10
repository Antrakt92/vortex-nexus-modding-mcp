'use strict';

const { isDeepStrictEqual: same } = require('node:util');
const { normalizeSession } = require('./collection-wizard-native.cjs');
const { inspect } = require('./collection-wizard-dom.cjs');
const { ACTIVE, TERMINAL } = require('./download-identity.cjs');
const { matchesPrivateOrigin } = require('./private-collection-activation.cjs');
const { pinManifest } = require('./conflict-refresh.cjs');

const EVENT = 'did-install-collection';
const BINDING_FIELDS = ['gameId','profileId','modId','downloadId','trackedReviewSHA256','sessionId'];
const TERMINAL_MARKERS = ['installStartedAt','collectionPauseCount','collectionResumeCount'];
const need = (condition, reason) => { if (!condition) throw Error('COLLECTION_INCOMPLETE_' + reason); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const label = value => String(value ?? '').replace(/\s+/g,' ').trim();

async function dismissIncompletePrivateCollection(api, selectors, util, args, binding, effect, beforeCompletion, onRelease, {
  getDocument = () => typeof document === 'object' ? document : null, inspectDOM = inspect,
  now = () => performance.now(), wait = sleep, timeoutMs = 10000,
} = {}) {
  need(binding?.committed === true && binding.requestId === args.startRequestId
    && BINDING_FIELDS.every(key => binding[key] === args[key]), 'START_BINDING_REQUIRED');
  const { gameId, profileId, modId, sessionId } = args;
  const read = api.getState, events = api.events, emit = events.emit;
  const state = read.call(api);
  need(matchesPrivateOrigin(state, selectors, args), 'ORIGIN_CHANGED');
  const initial = state.session?.collections;
  const active = initial?.activeSession;
  need(binding.matchesActiveSession?.(active) === true, 'START_GENERATION_CHANGED');
  const normalized = normalizeSession(active, true);
  const failed = normalized.memberIdentity.filter(row => row[2] === 'failed').map(row => row[0]);
  need(normalized.gameId === gameId && normalized.profileId === profileId && normalized.collectionId === modId
    && normalized.sessionId === sessionId && normalized.totalMembers <= 512 && active.totalOptional === 0
    && normalized.statuses.pending === 0 && normalized.statuses.ignored === 0
    && failed.length > 0 && failed.length <= 32 && same(failed, [...args.failedMemberKeys].sort()),
  'FAILED_MEMBERS_CHANGED');
  const owner = state.persistent.mods[gameId][modId];
  const flags = state.persistent.profiles[profileId].modState;
  need(flags?.[modId]?.enabled === true && normalized.memberIdentity.every(([, ,status,id]) =>
    status !== 'installed' || (id && flags[id]?.enabled === true
      && state.persistent.mods[gameId][id]?.state === 'installed')), 'ACTIVE_OWNERS_CHANGED');

  const protect = current => ({
    mods:current.persistent.mods, profiles:current.persistent.profiles, downloads:current.persistent.downloads,
    collectionMetadata:current.persistent.collections, settings:current.settings,
    deployment:current.persistent.deployment,
  });
  const retained = structuredClone(protect(state));
  const terminalProtected = structuredClone(retained);
  // Stock failed terminal analytics delete only these root marker attributes.
  for (const key of TERMINAL_MARKERS) delete terminalProtected.mods[gameId][modId].attributes?.[key];
  const sessionBefore = structuredClone(initial);
  const sessionAfter = { ...sessionBefore, lastActiveSessionId:sessionId, activeSession:undefined,
    sessionHistory:{ ...sessionBefore.sessionHistory, [sessionId]:sessionBefore.activeSession } };
  const manifest = pinManifest(args, need);
  const t = (...input) => api.translate(...input);
  const dom = () => inspectDOM(getDocument(), { t, terminalIncomplete:true });
  const matchesCard = (view, mod) => label(util.renderModName(mod,{version:false})) === view.name
    && label(t('Revision {{number}}{{forceRevision}}', {
      replace:{number:mod.attributes?.version ?? '0', forceRevision:''},
    })) === view.revisionLabel;
  let ownedEvents = 0;
  let unexpectedEvent = false;
  let closeDispatched = false;
  const event = (game, mod) => {
    if (closeDispatched && game === gameId && mod === modId) ownedEvents++;
    else unexpectedEvent = true;
  };
  onRelease(() => events.removeListener(EVENT,event));
  events.on(EVENT,event);

  function sample() {
    need(api.getState === read && api.events === events && events.emit === emit
      && events.listeners(EVENT).includes(event) && !unexpectedEvent && ownedEvents <= 1, 'NATIVE_EVENT_UNVERIFIED');
    binding.prepared.verifyFiles();
    manifest();
    const current = read.call(api);
    const { persistent, session } = current;
    need(matchesPrivateOrigin(current, selectors, args), 'ORIGIN_CHANGED');
    const activity = session.base?.activity;
    need(activity && Object.values(activity).every(group => Array.isArray(group) && group.length === 0)
      && session.base?.toolsRunning && Object.keys(session.base.toolsRunning).length === 0
      && session.notifications?.dialogs?.length === 0
      && persistent.downloads?.files && Object.values(persistent.downloads.files).every(row =>
        !ACTIVE.has(row.state) && TERMINAL.has(row.state))
      && Object.values(persistent.mods[gameId]).every(row => row.state === 'installed'), 'HOST_BUSY');
    const terminal = closeDispatched && same(session.collections,sessionAfter);
    if (terminal) need(ownedEvents === 1,'NATIVE_EVENT_UNVERIFIED');
    else need(ownedEvents === 0 && same(session.collections,sessionBefore)
      && binding.matchesActiveSession(session.collections.activeSession) === true,'SESSION_HISTORY_UNVERIFIED');
    const expected = terminal ? terminalProtected : retained;
    const observed = protect(current);
    for (const key of Object.keys(expected))
      need(same(observed[key],expected[key]), 'PROTECTED_STATE_CHANGED_' + key.toUpperCase());
    return { terminal, view:dom(), mods:persistent.mods[gameId] };
  }

  function control(sampled, phase) {
    const { view, mods } = sampled;
    need(view.status === 'observed' && view.phase === phase && view.candidate?.modal
      && typeof view.candidate.element?.click === 'function' && matchesCard(view,mods[modId])
      && !Object.entries(mods).some(([id,mod]) => id !== modId && mod.type === 'collection'
        && mod.state === 'installed' && matchesCard(view,mod)), 'REVIEW_SURFACE_UNVERIFIED');
    return view.candidate;
  }

  const first = control(sample(),'incomplete_close');
  await effect(() => { closeDispatched = true; first.element.click(); }, () => {
    const candidate = control(sample(),'incomplete_close');
    need(candidate.element === first.element && candidate.modal === first.modal,'CLOSE_CONTROL_CHANGED');
  });

  const deadline = now() + timeoutMs;
  let followup;
  let followupObservedAt;
  let followupDismissed = false;
  while (now() < deadline) {
    const observed = sample();
    if (now() >= deadline) break;
    if (observed.terminal && observed.view.status === 'idle') {
      beforeCompletion(() => {
        const final = sample();
        need(final.terminal && final.view.status === 'idle','TERMINAL_STATE_CHANGED');
      });
      return { modId, downloadId:args.downloadId, sessionId, trackedReviewSHA256:args.trackedReviewSHA256,
        startRequestId:args.startRequestId, manifestSHA256:args.manifestSHA256,
        dismissedIncomplete:true, followupDismissed, failedCount:failed.length, installationCompleted:false,
        protectedStatePreserved:true, deploymentManifestPreserved:true };
    }
    if (observed.terminal && !followupDismissed && observed.view.phase === 'incomplete_followup') {
      const current = control(observed,'incomplete_followup');
      need(current.modal === first.modal && current.element !== first.element,'FOLLOWUP_CONTROL_CHANGED');
      // A render between archive and modal teardown can briefly show Done.
      // Let that render settle before considering a visible residual control.
      if (current.element !== followup?.element) {
        followup = current;
        followupObservedAt = now();
      } else if (now() - followupObservedAt >= 400) {
        await effect(() => { followupDismissed = true; followup.element.click(); }, () => {
          const latest = sample();
          need(latest.terminal && now() < deadline,'FOLLOWUP_SESSION_UNVERIFIED');
          const candidate = control(latest,'incomplete_followup');
          need(candidate.modal === followup.modal && candidate.element === followup.element,'FOLLOWUP_CONTROL_CHANGED');
        });
      }
    } else {
      followup = undefined;
    }
    await wait(Math.min(100, Math.max(0,deadline - now())));
  }
  throw Error('COLLECTION_INCOMPLETE_TERMINAL_TIMEOUT');
}

module.exports = { dismissIncompletePrivateCollection };
