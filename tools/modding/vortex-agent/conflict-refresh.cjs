'use strict';

const { supportsPrivateCollection } = require('./collection-wizard-host.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { isDeepStrictEqual } = require('node:util');
const { build } = require('./paths.cjs');
const { matchesPrivateOrigin } = require('./private-collection-activation.cjs');
const { verifyRootInventory } = require('./private-collection-stage.cjs');
const { readTrackedReview, reviewedTrackedPins, proveStagedReview } = require('./collection-wizard-tracked.cjs');

const EVENT = 'update-conflicts-and-rules';
const need = (value, code) => { if (!value) throw Error('CONFLICT_REFRESH_' + code); };

function pinManifest(args, assert = need) {
  const file = path.join(args.gamePath, 'vortex.deployment.json');
  const stamp = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  function observe() {
    const info = fs.lstatSync(file, { bigint: true });
    assert(info.isFile() && info.ino > 0n && info.size > 0n && info.size <= 16777216n
      && path.relative(file, fs.realpathSync(file)) === '', 'MANIFEST_UNVERIFIABLE');
    return stamp(info);
  }
  const before = observe();
  const fd = fs.openSync(file, 'r');
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    assert(stamp(info) === before, 'MANIFEST_CHANGED');
    const data = Buffer.alloc(Number(info.size));
    for (let offset = 0; offset < data.length;) {
      const count = fs.readSync(fd, data, offset, data.length - offset, offset);
      assert(count > 0, 'MANIFEST_CHANGED');
      offset += count;
    }
    assert(createHash('sha256').update(data).digest('hex') === args.manifestSHA256, 'MANIFEST_CHANGED');
    const manifest = JSON.parse(data);
    assert(manifest.gameId === args.gameId && typeof manifest.targetPath === 'string'
      && typeof manifest.stagingPath === 'string' && path.relative(args.gamePath, manifest.targetPath) === ''
      && path.relative(args.stagingPath, manifest.stagingPath) === '', 'MANIFEST_CONTEXT_UNVERIFIABLE');
    assert(stamp(fs.fstatSync(fd, { bigint: true })) === before && observe() === before, 'MANIFEST_CHANGED');
  } finally { fs.closeSync(fd); }
  return () => assert(observe() === before, 'MANIFEST_CHANGED');
}

async function refreshPrivateCollectionConflicts(api, selectors, args, admit, witness,
    effect, beforeCompletion, onRelease, {
      reviewRoot = path.join(build, 'collection-review'), timeoutMs = 30000, now = () => performance.now(),
    } = {}) {
  need(witness && typeof api.store?.subscribe === 'function' && typeof api.emitAndAwait === 'function', 'WITNESS_UNAVAILABLE');
  const admission = await admit();
  need(supportsPrivateCollection(admission.hostVersion), 'HOST_UNREVIEWED');
  const read = () => api.getState();
  const initial = read();
  need(matchesPrivateOrigin(initial, selectors, args), 'ORIGIN_UNVERIFIED');
  const { mods, profiles, downloads } = initial.persistent;
  const settings = initial.settings?.mods;
  const owner = mods[args.gameId][args.modId];
  const current = profiles[args.profileId];
  const review = readTrackedReview(reviewRoot, args.trackedReviewSHA256);
  reviewedTrackedPins(review, owner.rules);
  need(current.modState?.[args.modId]?.enabled === true, 'ROOT_DISABLED');
  const staged = await proveStagedReview(args.stagingPath, owner.installationPath, review);
  const manifest = pinManifest(args);
  const listeners = () => api.events.listeners(EVENT);
  const admittedListener = listeners();
  need(admittedListener.length === 1, 'NATIVE_LISTENER_UNVERIFIED');
  const existingErrors = new Set(initial.session?.notifications?.notifications?.filter(row => row.type === 'error'));
  const activityClear = state => {
    const activity = state.session?.base?.activity;
    return activity != null && typeof activity === 'object' && !Array.isArray(activity)
      && Object.entries(activity).every(([group, entries]) => Array.isArray(entries)
        && (group === 'mods' ? entries.every(id => id === 'conflicts') : entries.length === 0));
  };
  const matches = state => matchesPrivateOrigin(state, selectors, args) && activityClear(state)
    && state.persistent.profiles === profiles && state.persistent.mods === mods && state.persistent.downloads === downloads
    && state.settings?.mods === settings && state.session?.collections?.activeSession === undefined
    && state.session.notifications?.dialogs?.length === 0
    && (state.session.notifications?.notifications ?? []).every(row => row.type !== 'error' || existingErrors.has(row));
  function validate() {
    need(matches(read()) && isDeepStrictEqual(listeners(), admittedListener), 'CONTEXT_CHANGED');
    admit.revalidate(admission);
    manifest();
    staged();
    verifyRootInventory(path.join(args.stagingPath, owner.installationPath), review.stagedRootFiles);
  }
  let lease, unsubscribe, drift = false, timer, nativeDeadline;
  onRelease(() => {
    clearTimeout(timer);
    try { unsubscribe?.(); } finally { lease?.release(); }
  });
  const pending = await effect(() => {
    nativeDeadline = now() + timeoutMs;
    const result = api.emitAndAwait(EVENT, false);
    need(typeof result?.then === 'function', 'NATIVE_PROMISE_REQUIRED');
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('CONFLICT_REFRESH_NATIVE_TIMEOUT')), Math.max(0, Math.ceil(nativeDeadline - now())));
    });
    return Promise.race([result, deadline]);
  }, () => {
    const state = read();
    need(activityClear(state) && !state.session.base.activity.mods?.length, 'HOST_BUSY');
    validate();
    lease = witness.arm(state, matches);
    unsubscribe = api.store.subscribe(() => {
      try { if (!matches(read())) drift = true; }
      catch (_) { drift = true; }
    });
  });
  clearTimeout(timer);
  need(now() < nativeDeadline, 'NATIVE_TIMEOUT');
  // The stock handler returns void and emitAndAwait filters void values.
  need(Array.isArray(pending) && pending.length === 0, 'NATIVE_RESULT_UNRECOGNIZED');
  const result = () => {
    validate();
    need(!drift, 'CONTEXT_CHANGED');
    return lease.verify(read());
  };
  const proof = result();
  beforeCompletion(result);
  return { modId: args.modId, downloadId: args.downloadId, trackedReviewSHA256: args.trackedReviewSHA256,
    manifestSHA256: args.manifestSHA256, ...proof };
}

module.exports = { refreshPrivateCollectionConflicts, pinManifest };
