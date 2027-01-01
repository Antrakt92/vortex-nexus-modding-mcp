'use strict';
const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { createPrivateCollectionStart, privateFinishControl, finishPrivateCollection, privateRootDownloadProjection,
  provePrivateReusedOwners, preparePrivateCollectionActivation,readPrivateCollectionPatchTargets, provePrivateVariantMigration } = require('./private-collection-activation.cjs');
const { createPrivateCollectionVoteGuard } = require('./private-collection-vote.cjs');
const { resolveDownload } = require('./download-identity.cjs');

function fixture({ dropVote = false, changeOtherProfile = false, scheduleStart = queueMicrotask, query = false } = {}) {
  const args = { gameId: 'cyberpunk2077', profileId: 'live', modId: 'LocalRoot', downloadId: 'download',
    trackedReviewSHA256: 'a'.repeat(64), requestId:'start_private_fixture' };
  const { gameId, profileId, modId, downloadId } = args;
  const profiles = { live: { gameId, modState: {} }, dev: { gameId, modState: { keeper: { enabled: true } } } };
  const owner = { state: 'installed', type: 'collection', archiveId: downloadId, installationPath: modId };
  const state = { persistent: { profiles, mods: { [gameId]: { [modId]: owner } }, downloads: { files: {
    [downloadId]: { state: 'finished', localPath: modId + '.zip', game: [gameId] },
  } } }, session: { collections: {} }, settings: { profiles: { nextProfileId: profileId } } };
  const events = new EventEmitter();
  const api = { getState: () => state, events };
  const selectors = { activeGameId: () => gameId, activeProfileId: () => profileId, lastActiveProfileForGame: () => profileId };
  let voteCheck, resumeCalls = 0, clicks = 0, complete = null, completionChecks = 0, releaseStart;
  const guard = createPrivateCollectionVoteGuard({ registerActionCheck: (_, check) => { voteCheck = check; } });
  const settle = () => {
    scheduleStart(() => {
      if (!dropVote) assert.equal(voteCheck(state, { type: 'SET_REVISION_PENDING_VOTE',
        payload: { revisionId: undefined, collectionSlug: undefined, revisionNumber: undefined, time: 1 } }), false);
      events.emit('will-install-collection', gameId, modId);
      if (changeOtherProfile) profiles.dev.modState.keeper.enabled = false;
      profiles.live.modState[modId] = { enabled: true };
      state.session.collections.activeSession = { gameId, profileId, collectionId: modId, sessionId: 'session',
        totalRequired: 2, totalOptional: 0 };
    });
  };
  events.on('resume-collection', (actualGame, actualOwner) => {
    assert.equal(actualGame, gameId);
    assert.equal(actualOwner, modId);
    resumeCalls++;
    settle();
  });
  const nativeView = {status:'observed',phase:'start',name:'Private Collection',revisionLabel:'Revision 0',
    selectedProfileLabel:'Ordinary (Current)',buttons:[{action:'later',enabled:true},{action:'install_now',enabled:true}],
    candidate:{modal:{},element:{click(){clicks++;settle();}}}};
  let visible = false;
  const start = createPrivateCollectionStart(api, selectors, guard, query ? {
    util:{renderModName: record => record === owner ? 'Private Collection' : record.attributes?.name},
    inspectDOM: () => visible ? nativeView : {status:'idle'},
  } : undefined);
  if (query) {
    profiles.live.name = 'Ordinary';
    state.persistent.nexus = {userInfo:{userId:1}};
    state.session.notifications = {dialogs:[]};
    api.translate = (label, options) => label.replaceAll(/\{\{(\w+)\}\}/g, (_, key) => options?.replace[key] ?? '');
  }
  const prepared = { targets: [{}, {}], votesBefore: undefined,
    profilesBefore: structuredClone(profiles), validate() { completionChecks++; } };
  return {
    args, api, selectors, prepared, events, state, controller:start, nativeView, show() { visible = true; },
    hasPostprocessWitness:start.hasPostprocessWitness,
    start: (options, override) => start({ ...args, ...override }, prepared, async (run, check) => { check(); run(); },
      check => { complete = check; }, cleanup => { releaseStart = cleanup; }, { waitMs: 500, ...options }),
    releaseStart: () => releaseStart?.(),
    get resumeCalls() { return resumeCalls; },
    get clicks() { return clicks; },
    get completionChecks() { return completionChecks; },
    verifyCompletion: () => complete(),
  };
}

function stageQueryFixture() {
  const f = fixture({query:true});
  const stageArgs = {...f.args,requestId:'stage_private_fixture'};
  const startArgs = {...f.args,stageRequestId:stageArgs.requestId};
  const mods = f.state.persistent.mods[f.args.gameId];
  const owner = mods[f.args.modId];
  delete mods[f.args.modId];
  f.controller.observeStage(stageArgs, f.args.downloadId);
  mods[f.args.modId] = owner;
  return {...f, stageArgs, startArgs, get clicks(){return f.clicks;}, get resumeCalls(){return f.resumeCalls;},
    emit: (archiveId = f.args.downloadId) => f.events.emit('did-install-mod', f.args.gameId, archiveId, f.args.modId),
    commit: () => f.controller.commitStage(stageArgs, {downloadId:f.args.downloadId}),
    readiness: (override = {}) => f.controller.stagedStatus({...startArgs,...override})};
}

test('a durably staged local query starts through the same stock Install Now with its own postprocess witness', async t => {
  const f = stageQueryFixture();
  t.after(f.releaseStart);
  assert.equal(f.readiness(), 'pending');
  f.emit();
  f.show();
  assert.equal(f.readiness(), 'pending');
  f.commit();
  assert.equal(f.readiness(), 'ready');
  assert.equal(f.readiness({stageRequestId:'unrelated-stage'}), 'restart_required');
  await assert.rejects(f.start(), /FRESH_DRIVER_REQUIRED/);
  const started = await f.start(undefined, f.startArgs);
  assert.equal(started.stageRequestId, f.stageArgs.requestId);
  assert.equal(started.rejectedUnaddressableVote, true);
  assert.equal(f.clicks, 1);
  assert.equal(f.resumeCalls, 0);
  assert.doesNotThrow(f.verifyCompletion);
  f.releaseStart();
  f.events.emit('collection-postprocess-complete', f.args.gameId, f.args.modId);
  assert.equal(f.hasPostprocessWitness(f.args.requestId, started.sessionId),true);
  assert.equal(f.readiness(), 'restart_required');
  f.events.emit('profile-will-change','dev');
  f.events.emit('profile-will-change','live');
  assert.equal(f.hasPostprocessWitness(f.args.requestId, started.sessionId),false);
});

for (const [label, change] of [
  ['changed archive event', f => f.emit('wrong-archive')],
  ['duplicate event', f => f.emit()],
  ['unrelated Nexus collection', f => f.events.emit('did-download-collection','foreign')],
  ['native dependency cancellation', f => f.events.emit('cancel-dependency-install','foreign')],
  ['profile switch away and back', f => f.events.emit('profile-will-change')],
  ['ambiguous displayed profile', f => {f.state.persistent.profiles.dev.name = 'Ordinary (Current)';}],
  ['duplicate collection card', f => {f.state.persistent.mods[f.args.gameId].collision =
    {state:'installed',type:'collection',attributes:{name:'Private Collection'}};}],
  ['profile selector changed', f => {f.nativeView.selectedProfileLabel = 'Different';}],
  ['different modal generation', f => {f.nativeView.candidate = {...f.nativeView.candidate,modal:{}};}],
]) test('same-renderer Install Now refuses '+label, async () => {
  const f = stageQueryFixture();
  f.emit(); f.commit(); f.show();
  assert.equal(f.readiness(),'ready');
  change(f);
  assert.equal(f.readiness(),'restart_required');
  await assert.rejects(f.start(undefined, f.startArgs), /STAGED_CONTROL_UNVERIFIED/);
  assert.equal(f.clicks,0);
  assert.equal(f.resumeCalls,0);
});

test('same-renderer query waits without losing its Stage proof while other activity settles', async () => {
  const f = stageQueryFixture();
  f.emit(); f.commit(); f.show();
  f.state.session.notifications.dialogs.push({id:'separate'});
  assert.equal(f.readiness(),'dialog_pending');
  f.state.session.notifications.dialogs.length = 0;
  f.state.persistent.downloads.files.pending = {state:'pending'};
  assert.equal(f.readiness(),'pending');
  delete f.state.persistent.downloads.files.pending;
  const mods = f.state.persistent.mods[f.args.gameId];
  mods.inProgress = {state:'installing'};
  assert.equal(f.readiness(),'pending');
  delete mods.inProgress;
  assert.equal(f.readiness(),'ready');
  assert.equal(f.clicks,0);
});

test('an unrelated native early stop invalidates a supposedly fresh legacy renderer', async () => {
  const f = fixture();
  f.events.emit('cancel-dependency-install','foreign');
  await assert.rejects(f.start(), /FRESH_DRIVER_REQUIRED/);
  assert.equal(f.resumeCalls,0);
});

test('postprocess witness belongs to the original Start and expires when stock reuses the same session ID', async () => {
  const f=fixture();
  const started=await f.start();
  f.releaseStart();
  assert.equal(f.hasPostprocessWitness(f.args.requestId,started.sessionId),false);
  f.events.emit('collection-postprocess-complete',f.args.gameId,'different-root');
  assert.equal(f.hasPostprocessWitness(f.args.requestId,started.sessionId),false);
  f.events.emit('collection-postprocess-complete',f.args.gameId,f.args.modId);
  assert.equal(f.hasPostprocessWitness(f.args.requestId,started.sessionId),true);
  f.events.emit('will-install-collection',f.args.gameId,f.args.modId);
  assert.equal(f.hasPostprocessWitness(f.args.requestId,started.sessionId),false);
});

test('native resume binds the one suppressed vote and exact active session before completion', async () => {
  const f = fixture();
  const result = await f.start();
  assert.equal(result.sessionId, 'session');
  assert.equal(result.rejectedUnaddressableVote, true);
  assert.equal(f.resumeCalls, 1);
  assert.equal(f.completionChecks, 1);
  assert.doesNotThrow(f.verifyCompletion);
  f.state.session.collections.activeSession.profileId = 'dev';
  assert.throws(f.verifyCompletion, /ACTIVATION_SESSION_CHANGED/);
  f.state.session.collections.activeSession.profileId = f.args.profileId;
  f.events.emit('will-install-collection', f.args.gameId, f.args.modId);
  assert.throws(f.verifyCompletion, /ACTIVATION_EVENT_DRIFT/);
  f.releaseStart();
  await assert.rejects(f.start(), /FRESH_DRIVER_REQUIRED/);
  assert.equal(f.resumeCalls, 1);
});

test('private activation refuses a session that only becomes visible at the observation deadline', async t => {
  let completeStart;
  const f = fixture({ scheduleStart: complete => { completeStart = complete; } });
  t.after(f.releaseStart);
  let time = 0;
  await assert.rejects(f.start({ waitMs: 20, now: () => time, async pause(delay) {
    assert.equal(delay, 20);
    completeStart();
    time += delay;
  } }), /ACTIVATION_SESSION_TIMEOUT/);
  assert.equal(f.resumeCalls, 1);
});

test('remote history refuses start without dispatch', async () => {
  const f = fixture();
  f.events.emit('did-download-collection');
  await assert.rejects(f.start(), /FRESH_DRIVER_REQUIRED/);
  assert.equal(f.resumeCalls, 0);
});

test('a missing vote witness or a change in the other profile holds the operation', async () => {
  await assert.rejects(fixture({ dropVote: true }).start(), /ACTIVATION_SESSION_CHANGED/);
  await assert.rejects(fixture({ changeOtherProfile: true }).start(), /ACTIVATION_PROFILE_DRIFT/);
});

test('local root admits the exact owned archive with an unresolvable catalog hint only', () => {
  const { args, state } = fixture();
  const row = state.persistent.downloads.files[args.downloadId];
  row.modInfo = { meta: { gameId: 3333 } };
  assert.equal(resolveDownload(row, state, {}).ambiguous, true);
  assert.equal(privateRootDownloadProjection(state, args).ambiguous, false);
  assert.equal(privateRootDownloadProjection(state, { ...args, modId: 'other' }).ambiguous, true);
  row.modInfo = { meta: { gameId: 3333, details: { fileId: 100 } } };
  assert.equal(privateRootDownloadProjection(state, args).ambiguous, true);
  row.modInfo = { source: 'nexus' };
  assert.equal(privateRootDownloadProjection(state, args).ambiguous, true);
});

async function finishFixture({ scheduleFinish = run => run() } = {}) {
  const f = fixture();
  const start = await f.start();
  f.verifyCompletion();
  f.releaseStart();
  const { gameId, modId } = f.args;
  const active = f.state.session.collections.activeSession;
  const rules = new Map(), bindings = [];
  active.mods = {};
  for (const tag of ['one', 'two']) {
    const rule = { type: 'requires', reference: { tag } };
    rules.set(tag, rule);
    bindings.push({ tag, downloadId: tag + '-download' });
    active.mods['requires_' + tag] = { type: 'requires', rule, status: 'installed', modId: tag };
    f.state.persistent.mods[gameId][tag] = { state: 'installed', archiveId: tag + '-download' };
    f.state.persistent.profiles.live.modState[tag] = { enabled: true };
  }
  f.api.translate = () => 'Revision 0';
  f.state.session.notifications = { dialogs: [] };
  f.prepared.verifyFiles = () => {};
  f.prepared.proveReused = async () => ({ owners: new Map(), revalidate() {} });
  let shown = true, clicks = 0, completion, releaseFinish;
  const view = { status: 'observed', phase: 'finish', name: 'Private Collection', revisionLabel: 'Revision 0',
    buttons: [{ action: 'done', enabled: true }],
    candidate: { element: { click() {
      clicks++;
      scheduleFinish(() => {
        f.events.emit('did-install-collection', gameId, modId);
        Object.assign(f.state.session.collections, { activeSession: undefined, lastActiveSessionId: active.sessionId,
          sessionHistory: { [active.sessionId]: active } });
        shown = false;
      });
    } } } };
  const binding = { ...f.args, sessionId: start.sessionId, prepared: f.prepared,
    matchesActiveSession: active => f.controller.matchesActiveSession(f.args.requestId, start.sessionId, active),
    plan: { bindings, rules, augmentedRules: rules, patches: [], revalidate() {} } };
  return { ...f, active, binding, view, get clicks() { return clicks; }, validate: () => completion(),
    releaseFinish: () => releaseFinish?.(),
    finish: (override = {}, options) => finishPrivateCollection(f.api, f.selectors,
      { renderModName: owner => owner.attributes?.name ?? 'Private Collection' },
      { ...f.args, sessionId: start.sessionId, ...override }, binding,
      async (run, check) => { check(); run(); }, check => { completion = check; },
      cleanup => { releaseFinish = cleanup; }, { inspectDOM: () => shown ? view : { status: 'idle' }, ...options }) };
}

test('private Done can prove reviewed reuse and complete the original session without another Start', async t => {
  const f = await finishFixture();
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-finish-reuse-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const root = path.join(staging, 'Installed Owner');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'payload.txt'), 'known bytes');
  const files = {'payload.txt':createHash('sha256').update('known bytes').digest('hex')};
  const mods = f.state.persistent.mods.cyberpunk2077;
  Object.assign(mods.one, {archiveId:'previous-archive', installationPath:'Installed Owner'});
  const original = {required:[{tag:'one'}, {tag:'two'}], recipeSHA256:'original-recipe'};
  const amendment = {...original, reusedOwners:[{tag:'one',modId:'one',archiveId:'previous-archive',files}]};
  const digest = 'b'.repeat(64);
  f.prepared.review = original;
  let review = amendment;
  f.prepared.readReview = pin => {assert.equal(pin, digest); return review;};
  f.prepared.proveReused = input => provePrivateReusedOwners(staging, input, () => mods);
  f.binding.postprocessVerified = () => false;
  const recover = () => f.finish({reuseReviewSHA256:digest});
  await assert.rejects(recover(), /FINISH_REUSE_POSTPROCESS_REQUIRED/);
  f.binding.postprocessVerified = () => true;
  review = {...amendment, recipeSHA256:'different-recipe'};
  await assert.rejects(recover(), /FINISH_REUSE_REVIEW_SCOPE_CHANGED/);
  review = {...amendment, reusedOwners:[{...amendment.reusedOwners[0], modId:'two'}]};
  await assert.rejects(recover(), /FINISH_REUSE_OWNER_MISMATCH/);
  review = amendment;
  fs.writeFileSync(path.join(root, 'payload.txt'), 'wrong bytes');
  await assert.rejects(recover(), /TRACKED_REVIEW_STAGED_CHANGED/);
  assert.equal(f.clicks, 0);
  assert.equal(f.state.session.collections.activeSession, f.active);
  fs.writeFileSync(path.join(root, 'payload.txt'), 'known bytes');
  const result = await recover();
  assert.equal(result.reuseReviewSHA256, digest);
  assert.equal(result.trackedReviewSHA256, f.args.trackedReviewSHA256);
  assert.equal(result.sessionId, f.active.sessionId);
  assert.equal(f.clicks, 1);
  assert.doesNotThrow(f.validate);
  mods.one.archiveId = 'changed-after-done';
  assert.throws(f.validate, /REUSED_OWNER_CHANGED/);
});

test('private Done requires the exact completed start session and observes native history', async () => {
  const f = await finishFixture();
  await assert.rejects(f.finish({ sessionId: 'unrelated' }), /FINISH_START_BINDING_REQUIRED/);
  f.active.mods.requires_one.status = 'failed';
  await assert.rejects(f.finish(), /FINISH_SESSION_UNVERIFIED_STATUS/);
  assert.equal(f.clicks, 0);
  f.active.mods.requires_one.status = 'installed';
  const owner = f.state.persistent.mods.cyberpunk2077[f.active.mods.requires_one.modId];
  const archiveId = owner.archiveId;
  owner.archiveId = 'unverified-reused-archive';
  await assert.rejects(f.finish(), /FINISH_SESSION_UNVERIFIED_ARCHIVE/);
  assert.equal(f.clicks, 0);
  owner.archiveId = archiveId;
  f.state.persistent.profiles.live.modState.one.enabled = false;
  await assert.rejects(f.finish(), /FINISH_SESSION_UNVERIFIED_DISABLED/);
  assert.equal(f.clicks, 0);
  f.state.persistent.profiles.live.modState.one.enabled = true;
  const done = f.view.buttons;
  f.view.buttons = ['no_thanks', 'view_optionals', 'install_optionals'].map(action => ({ action, enabled: true }));
  await assert.rejects(f.finish(), /FINISH_CONTROL_UNVERIFIED/);
  assert.equal(f.clicks, 0);
  f.view.buttons = done;
  assert.equal((await f.finish()).transition, 'finished');
  assert.equal(f.clicks, 1);
  assert.doesNotThrow(f.validate);
  f.state.persistent.profiles.dev.modState.keeper.enabled = false;
  assert.throws(f.validate, /FINISH_CONTEXT_CHANGED/);
});

test('private Done refuses a superseded Start even when the session and member identities match', async () => {
  const f = await finishFixture();
  assert.equal(f.binding.matchesActiveSession(f.active), true);
  f.events.emit('will-install-collection', f.args.gameId, f.args.modId);
  assert.equal(f.binding.matchesActiveSession(f.active), false);
  await assert.rejects(f.finish(), /FINISH_START_GENERATION_CHANGED/);
  assert.equal(f.clicks, 0);
});

test('private Done rechecks the Start generation after asynchronous preparation', async () => {
  const f = await finishFixture();
  const prove = f.prepared.proveReused;
  f.prepared.proveReused = async () => {
    f.events.emit('will-install-collection', f.args.gameId, f.args.modId);
    return prove();
  };
  await assert.rejects(f.finish(), /FINISH_START_GENERATION_CHANGED/);
  assert.equal(f.clicks, 0);
});

test('private Done verifies variant effects before clicking and again when committing the result', async () => {
  const f = await finishFixture();
  const flags = f.state.persistent.profiles.live.modState;
  flags.old = {enabled:true};
  f.binding.postprocessVerified = () => true;
  f.prepared.variantMigration = {
    ownerIds: ['old'],
    proveOld: async () => () => {},
    verifyAfter: () => { if (flags.old.enabled) throw Error('VARIANT_OLD_OWNER_ENABLED'); },
  };
  await assert.rejects(f.finish(), /VARIANT_OLD_OWNER_ENABLED/);
  assert.equal(f.clicks, 0);
  flags.old.enabled = false;
  assert.equal((await f.finish()).transition, 'finished');
  assert.doesNotThrow(f.validate);
  flags.old.enabled = true;
  assert.throws(f.validate, /VARIANT_OLD_OWNER_ENABLED/);
});

test('private Done waits for the mounted control to become visible and enabled', async () => {
  const f = await finishFixture();
  f.view.status = 'ambiguous';
  f.view.reason = 'wizard_not_visible';
  f.view.buttons[0].enabled = false;
  const finishing = f.finish();
  await new Promise(resolve => setTimeout(resolve,65));
  assert.equal(f.clicks,0);
  f.view.status = 'observed';
  delete f.view.reason;
  await new Promise(resolve => setTimeout(resolve,65));
  assert.equal(f.clicks,0);
  f.view.buttons[0].enabled = true;
  assert.equal((await finishing).transition,'finished');
  assert.equal(f.clicks,1);
});

test('only same-renderer Done waits beyond the legacy modal animation window', async t => {
  for (const sameRenderer of [false,true]) {
    const f = await finishFixture();
    t.after(f.releaseFinish);
    if (sameRenderer) f.binding.stageRequestId = 'same_renderer_stage';
    const visible = {...f.view};
    Object.assign(f.view, {status:'ambiguous',reason:'wizard_not_visible'});
    const observes = () => privateFinishControl(f.api, {renderModName:()=>visible.name}, f.args,
      {inspectDOM:()=>f.view});
    assert.equal(observes().button, undefined);
    assert.equal(observes().pending, true);
    let time = 0;
    const result = f.finish({}, {now:()=>time,async pause(ms) {
      time += ms;
      if (time >= 3200) Object.assign(f.view, visible, {reason:undefined});
    }});
    if (!sameRenderer) {
      await assert.rejects(result, /FINISH_CONTROL_UNVERIFIED/);
      assert.equal(time, 2500);
      assert.equal(f.clicks, 0);
    } else {
      assert.equal((await result).transition, 'finished');
      assert.equal(time, 3200);
      assert.equal(observes().button, f.view.candidate.element);
      assert.equal(f.clicks, 1);
    }
  }
});

test('private Done refuses a control that first becomes visible at the observation deadline', async t => {
  const f = await finishFixture();
  t.after(f.releaseFinish);
  f.view.buttons[0].enabled = false;
  let time = 0;
  await assert.rejects(f.finish({}, { controlWaitMs: 20, now: () => time, async pause(delay) {
    assert.equal(delay, 20);
    f.view.buttons[0].enabled = true;
    time += delay;
  } }), /FINISH_CONTROL_UNVERIFIED/);
  assert.equal(f.clicks, 0);
});

test('private Done cannot certify a native closure first observed at the deadline', async t => {
  let completeFinish;
  const f = await finishFixture({ scheduleFinish: complete => { completeFinish = complete; } });
  t.after(f.releaseFinish);
  let time = 0;
  await assert.rejects(f.finish({}, { waitMs: 20, now: () => time, async pause(delay) {
    assert.equal(delay, 20);
    completeFinish();
    time += delay;
  } }), /FINISH_TIMEOUT/);
  assert.equal(f.clicks, 1);
});

test('private Done observes another matching close through the final receipt verification', async () => {
  const f = await finishFixture();
  assert.equal(f.events.listenerCount('did-install-collection'), 0);
  assert.equal((await f.finish()).transition, 'finished');
  assert.equal(f.events.listenerCount('did-install-collection'), 1);
  try {
    assert.doesNotThrow(f.validate);
    f.events.emit('did-install-collection', f.args.gameId, f.args.modId);
    assert.throws(f.validate, /FINISH_HISTORY_UNVERIFIED/);
  } finally { f.releaseFinish(); }
  assert.equal(f.events.listenerCount('did-install-collection'), 0);
});

test('reviewed private reuse pins the full tree and the historical archive owner', async t => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-reused-owner-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const ownerPath = path.join(staging, 'one+Vortex, Variant.1');
  fs.mkdirSync(ownerPath);
  fs.writeFileSync(path.join(ownerPath, 'payload'), 'canonical contents');
  const f = await finishFixture();
  const owner = Object.assign(f.state.persistent.mods.cyberpunk2077.one,
    { archiveId: 'historical-archive', installationPath: path.basename(ownerPath) });
  const review = { required: [{ tag: 'one' }], reusedOwners: [{
    tag: 'one', modId: 'one', archiveId: owner.archiveId,
    files: { payload: createHash('sha256').update('canonical contents').digest('hex') },
  }] };
  const readMods = () => f.state.persistent.mods.cyberpunk2077;
  f.prepared.proveReused = () => provePrivateReusedOwners(staging, review, readMods);
  fs.writeFileSync(path.join(ownerPath, 'extra'), '');
  await assert.rejects(f.finish(), /STAGED_INVENTORY_CHANGED/);
  assert.equal(f.clicks, 0);
  fs.unlinkSync(path.join(ownerPath, 'extra'));
  owner.archiveId = 'changed-archive';
  await assert.rejects(f.finish(), /REUSED_OWNER_CHANGED/);
  assert.equal(f.clicks, 0);
  owner.archiveId = 'historical-archive';
  assert.equal((await f.finish()).transition, 'finished');
  assert.equal(f.clicks, 1);
  fs.writeFileSync(path.join(ownerPath, 'payload'), 'different contents');
  assert.throws(f.validate, /TRACKED_REVIEW_STAGED_CHANGED/);
});

test('private activation holds if native resolution fields change after preparing archive proof', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-private-rules-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const f = fixture();
  const { gameId, modId } = f.args;
  const owner = f.state.persistent.mods[gameId][modId];
  const md5 = 'a'.repeat(32);
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  owner.rules = [{ type: 'requires', phase: 0,
    reference: { gameId, tag: 'tracked', versionMatch: '1.2.3', fileMD5: md5, fileSize: 42,
      repo: { repository: 'nexus', gameId, campaign: 'collection', modId: '100', fileId: '200' } },
    extra: { fileName: 'reviewed.zip' } }];
  f.state.persistent.nexus = { userInfo: {} };
  f.state.session.notifications = { dialogs: [] };
  const stagingPath = path.join(root, 'staging');
  fs.mkdirSync(path.join(stagingPath, modId), { recursive: true });
  const recipe = '{}';
  fs.writeFileSync(path.join(stagingPath, modId, 'collection.json'), recipe);
  const recipeSHA256 = sha256(recipe);
  const review = JSON.stringify({
    schema: 'required-nexus-collection-review/1', candidateArchiveSHA256: 'b'.repeat(64), candidateArchiveBytes: 42,
    recipeSHA256, stagedRootFiles: { 'collection.json': recipeSHA256 }, patches: [], required: [
      { index: 0, tag: 'tracked', modId: 100, fileId: 200, archiveBytes: 42, originalMD5: md5,
        originalSHA256: 'c'.repeat(64), fileList: [] },
    ],
  });
  const trackedReviewSHA256 = sha256(review);
  fs.mkdirSync(path.join(root, 'collection-review'));
  fs.writeFileSync(path.join(root, 'collection-review', trackedReviewSHA256 + '.json'), review);
  const admit = Object.assign(async () => ({ hostVersion: '2.11.0' }), { revalidate() {} });
  const args = { ...f.args, stagingPath, trackedReviewSHA256 };
  const prepared = await preparePrivateCollectionActivation(f.api, f.selectors, args, admit, async () => () => {}, root);
  assert.doesNotThrow(prepared.validate);
  owner.rules = [{ ...owner.rules[0], extra: { fileName: 'different.zip' } }];
  assert.throws(prepared.validate, /ACTIVATION_RULES_CHANGED/);
  assert.equal(prepared.rules[0].extra.fileName, 'reviewed.zip');
});

for (const hostVersion of ['2.11.0','2.12.0']) test(hostVersion+' a stale matching postimage identifies its owner and rejects Start before opening archives', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'vortex-private-patch-target-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const f = fixture();
  const {gameId,modId} = f.args, mods = f.state.persistent.mods[gameId];
  const old = 'older-installed-owner';
  const stagingPath = path.join(root,'staging'), reviewRoot = path.join(root,'collection-review');
  const stage = path.join(stagingPath,modId);
  const sha = value => createHash('sha256').update(value).digest('hex');
  const md5 = 'a'.repeat(32), crc = '0458FF28', originalSHA256 = sha('original archive');
  const destination = 'r6/scripts/patch.reds', assetPath = 'patches/member/' + destination + '.diff';
  const targetSHA256 = sha('reviewed postimage'), assetSHA256 = sha('reviewed delta');
  fs.mkdirSync(path.join(stage,path.dirname(assetPath)),{recursive:true});
  fs.mkdirSync(path.join(stagingPath,old,path.dirname(destination)),{recursive:true});
  fs.mkdirSync(reviewRoot,{recursive:true});
  fs.writeFileSync(path.join(stage,'collection.json'),'{}');
  fs.writeFileSync(path.join(stage,assetPath),'reviewed delta');
  const payload = path.join(stagingPath,old,destination);
  fs.writeFileSync(payload,'old postimage');
  mods[old] = {id:old,state:'installed',archiveId:'old-archive',installationPath:old};
  mods[modId].rules = [{type:'requires',phase:0,patches:{[destination]:crc},
    reference:{gameId,tag:'tracked',description:'member',versionMatch:'1.2.3',fileMD5:md5,fileSize:42,
      repo:{repository:'nexus',gameId,campaign:'collection',modId:'100',fileId:'200'}}, extra:{}}];
  f.state.persistent.nexus = {userInfo:{}};
  f.state.session.notifications = {dialogs:[]};
  const recipeSHA256 = sha('{}');
  const review = JSON.stringify({schema:'required-nexus-collection-review/1',candidateArchiveSHA256:'b'.repeat(64),
    candidateArchiveBytes:42,recipeSHA256,stagedRootFiles:{'collection.json':recipeSHA256,[assetPath]:assetSHA256},
    required:[{index:0,tag:'tracked',modId:100,fileId:200,archiveBytes:42,originalMD5:md5,originalSHA256,fileList:[]}],
    patches:[{tag:'tracked',modId:100,fileId:200,destination,assetPath,assetSHA256,originalCRC32:crc,targetSHA256}]});
  const trackedReviewSHA256 = sha(review);
  fs.writeFileSync(path.join(reviewRoot,trackedReviewSHA256 + '.json'),review);
  const admit = Object.assign(async () => ({hostVersion}),{revalidate() {}});
  const args = {...f.args,stagingPath,trackedReviewSHA256};
  const util = {ruleInstallSpec:rule => ({patches:rule.patches}),findModByRef:(_rule,owners) => owners[old]};
  const ready = () => readPrivateCollectionPatchTargets(f.api,f.selectors,args,admit,util,root);
  const held = await ready();
  assert.equal(held.remediation,'isolated_clean_install_required');
  assert.deepEqual(held.rows,[{tag:'tracked',ownerId:old,archiveId:'old-archive',destination,targetSHA256,
    status:'stale',nexusModId:100,nexusFileId:200,canonicalArchiveBytes:42,canonicalArchiveSHA256:originalSHA256}]);
  const unavailable = await readPrivateCollectionPatchTargets(f.api,f.selectors,args,admit,{},root);
  assert.equal(unavailable.rows[0].status,'unavailable');
  await assert.rejects(preparePrivateCollectionActivation(f.api,f.selectors,args,admit,async () => {
    assert.fail('stale patch should hold before archive hashing');
  },root,util),/PATCH_TARGETS_HELD/);
  assert.equal(fs.readFileSync(payload,'utf8'),'old postimage');
  fs.writeFileSync(payload,'reviewed postimage');
  assert.equal((await ready()).status,'ready');
  const files=f.state.persistent.downloads.files;
  files.canonical={state:'finished',game:[gameId],size:42,fileMD5:md5,localPath:'canonical.zip',
    modInfo:{nexus:{ids:{gameId,modId:100,fileId:200}}}};
  files.local={state:'finished',game:[gameId],size:42,fileMD5:md5,localPath:'local.zip',modInfo:{}};
  const inspect=(selected,owner,ids=[200],prove=async () => () => true) =>
    readPrivateCollectionPatchTargets(f.api,f.selectors,{...args,selectionFileIds:ids},admit,
      {...util,findDownloadByRef:ref=>{ref.idHint='temporary';return selected;},
        findModByRef:(_ref,_mods,_game,spec)=>spec?.patches?owner:undefined},root,prove);
  const observed=await inspect('canonical');
  assert.equal(observed.selectionClear,true);
  assert.deepEqual(observed.selection,[{nexusFileId:200,nativeDownloadMatches:true,existingOwner:false,existingUsesOriginal:false}]);
  assert.equal(mods[modId].rules[0].reference.idHint,undefined);
  assert.equal((await inspect('local')).selectionClear,false);
  assert.equal((await inspect('canonical',mods[old])).selectionClear,false);
  await assert.rejects(inspect('canonical',undefined,[200,200]),/SELECTION_SCOPE/);
  await assert.rejects(inspect('canonical',undefined,[201]),/SELECTION_SCOPE/);
  files.other=structuredClone(files.canonical);
  await assert.rejects(inspect('canonical'),/AMBIGUOUS/);
  delete files.other;
  await assert.rejects(inspect('canonical',undefined,[200],async () => {throw Error('ARCHIVE_CHANGED')}),/ARCHIVE_CHANGED/);
  if (hostVersion === '2.12.0') {
    const {safe}=require('./serialization.cjs');
    const check=(overrides={})=>readPrivateCollectionPatchTargets(f.api,f.selectors,
      {...args,selectionFileIds:[200],checkDependencies:true},admit,
      {...util,findDownloadByRef:()=> 'canonical',findModByRef:()=>undefined,
        lookupFromDownload:d=>d.modInfo.nexus.ids,
        testModReference:(m,ref)=>ref.id===m.id&&!!m.id||ref.files?.includes(m.attributes?.fileId??m.fileId)===true,...overrides},
      root,async()=>()=>true);
    mods[old].attributes={modId:100,fileId:101,newestFileId:200};
    const dep=(files,ignored=false)=>({type:'requires',reference:{files},ignored});
    for(let i=0;i<9;i++)mods['legacy'+i]={id:'legacy'+i,type:'collection',rules:[dep([101],true),dep([101]),dep([101])]};
    mods.idOnly={rules:[{type:'requires',reference:{id:old,versionMatch:'*',idHint:old}}]};
    mods.compatible={rules:[dep([101,200]),dep([101])]};
    mods.optional={rules:[{...dep([101]),type:'recommends'}]};
    const profile={gameId,modState:Object.fromEntries([0,1,2,3].map(i=>['legacy'+i,{enabled:true}]))};
    f.state.persistent.profiles.historical=profile;
    const before=structuredClone(f.state);
    const report=await check();
    assert.equal(report.dependencyRisks.length,9);
    await assert.rejects(check({lookupFromDownload:undefined}),/DEPENDENCY_MATCHER_UNAVAILABLE/);
    await assert.rejects(check({lookupFromDownload:()=>({fileId:201,modId:100})}),/DEPENDENCY_DOWNLOAD_MISMATCH/);
    await assert.rejects(check({findDownloadByRef:()=> 'local'}),/DEPENDENCY_DOWNLOAD_MISMATCH/);
    assert.deepEqual((await check({findModByRef:()=>mods[old]})).dependencyRisks,[]);
    assert.equal(report.dependencyRisks.filter(r=>r.enabledProfiles===1).length,4);
    assert.equal(report.dependencyRisks[0].previousFileId,101);
    assert.equal(report.dependencyRisks[0].ownerId,'legacy0');
    assert.equal(report.dependencyRisks[0].ruleIndex,1);
    assert.equal(report.dependencyRisks[0].byNewestFileId,true);
    assert.deepEqual(safe(report,f.api,'read_private_collection_patch_readiness'),report);
    assert.deepEqual(f.state,before);
    delete mods[old].attributes.newestFileId;
    assert.equal((await check()).dependencyRisks[0].byNewestFileId,false);
    delete mods[old].attributes;
    assert.deepEqual((await check()).dependencyRisks,[]);
    delete f.state.persistent.profiles.historical;
    for(const id of Object.keys(mods))if(id.startsWith('legacy')||['idOnly','compatible','optional'].includes(id))delete mods[id];
  }
  delete files.canonical; delete files.local;
  const prepared = await preparePrivateCollectionActivation(f.api,f.selectors,args,admit,async () => () => {},root,util);
  assert.equal(prepared.hostVersion,hostVersion);
  fs.writeFileSync(payload,'later drift');
  assert.throws(prepared.validate,/TRACKED_REVIEW_STAGED_CHANGED/);
});


test('patch variant admission requires one exact canonical owner, rollback profile and deployment off', async t => {
  const stagingPath = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-variant-owner-'));
  t.after(() => fs.rmSync(stagingPath, {recursive:true,force:true}));
  const old = {id:'old',state:'installed',archiveId:'canonical',installationPath:'owner',attributes:{
    fileList:[{path:'a',md5:'1'.repeat(32)},{path:'b',md5:'2'.repeat(32)}],
  }};
  const files = Object.fromEntries(old.attributes.fileList.map(({path:name})=>[name,createHash('sha256').update(name).digest('hex')]));
  fs.mkdirSync(path.join(stagingPath,'owner'));
  for (const name of Object.keys(files)) fs.writeFileSync(path.join(stagingPath,'owner',name),name);
  const gameId = 'cyberpunk2077';
  const state = {settings:{automation:{deploy:false}},persistent:{profiles:{live:{gameId,modState:{old:{enabled:true}}},rollback:{gameId,modState:{old:{enabled:true}}}},
    mods:{[gameId]:{old}}}};
  const api = {getState:()=>state};
  const args = {gameId,profileId:'live',stagingPath};
  const prepared = {
    review:{required:[{tag:'member'}],variantMigration:[{tag:'member',modId:'old',rollbackProfileId:'rollback',files}]},
    rules:[{reference:{tag:'member'},fileList:old.attributes.fileList.slice().reverse()}],
    patchRows:[{tag:'member',status:'no_reuse'}],
  };
  const bindings = [{tag:'member',downloadId:'canonical'}];
  const util = {ruleInstallSpec:rule=>rule.fileList,findModByRef:(ref,mods,_,spec)=>{
    const candidate = mods[ref.id ?? 'old'];
    return spec === undefined || isDeepStrictEqual(candidate?.attributes?.fileList,spec) ? candidate : undefined;
  }};
  const unplanned = {...prepared,review:{required:prepared.review.required}};
  await assert.rejects(provePrivateVariantMigration(api,args,unplanned,bindings,util), /VARIANT_REVIEW_REQUIRED/);
  const fresh = await provePrivateVariantMigration(api,args,unplanned,
    [{tag:'member',downloadId:'distinct-original'}],util);
  assert.deepEqual(fresh.ownerIds, []);
  assert.doesNotThrow(fresh.verifyBefore);
  state.persistent.mods[gameId].late = {...old,id:'late',archiveId:'distinct-original'};
  assert.throws(fresh.verifyBefore,/VARIANT_REVIEW_REQUIRED/);
  delete state.persistent.mods[gameId].late;
  const admission = await provePrivateVariantMigration(api,args,prepared,bindings,util);
  assert.deepEqual(admission.ownerIds,['old']);
  admission.verifyRetained();
  state.settings.automation.deploy = true;
  assert.throws(admission.verifyBefore,/VARIANT_AUTODEPLOY_ENABLED/);
  state.settings.automation.deploy = false;
  state.persistent.profiles.rollback.modState.old.enabled = false;
  assert.throws(admission.verifyBefore,/VARIANT_COLLISION_CHANGED/);
  state.persistent.profiles.rollback.modState.old.enabled = true;
  state.persistent.mods[gameId].other = {...old,id:'other'};
  assert.throws(admission.verifyBefore,/VARIANT_COLLISION_CHANGED/);
  delete state.persistent.mods[gameId].other;
  assert.throws(admission.verifyAfter,/VARIANT_OLD_OWNER_ENABLED/);
  state.persistent.profiles.live.modState.old.enabled = false;
  assert.doesNotThrow(admission.verifyAfter);
  state.settings.automation.deploy = true;
  assert.throws(admission.verifyAfter,/VARIANT_AUTODEPLOY_ENABLED/);
  state.settings.automation.deploy = false;
  fs.writeFileSync(path.join(stagingPath,'owner','a'),'changed');
  assert.throws(admission.verifyRetained,/TRACKED_REVIEW_STAGED_CHANGED/);
});

function disabledStage(t) {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const f = stageQueryFixture();
  f.emit(); f.commit(); f.show();
  const view = f.nativeView;
  const control = view.candidate;
  const disable = () => {
    view.disabledStart = control;
    view.candidate = null;
    view.buttons[1].enabled = false;
  };
  disable();
  return {f, disable, advance(ms) {elapsed += ms;}, enable() {
    delete view.disabledStart;
    view.candidate = control;
    view.buttons[1].enabled = true;
  }};
}

test('disabled Install Now waits without dispatch until the exact control is enabled', async t => {
  const {f, enable, advance} = disabledStage(t);
  t.after(f.releaseStart);
  assert.equal(f.readiness(), 'pending');
  await assert.rejects(f.start(undefined, f.startArgs), /STAGED_CONTROL_UNVERIFIED/);
  assert.equal(f.clicks, 0);
  advance(4999);
  enable();
  assert.equal(f.readiness(), 'ready');
  await f.start(undefined, f.startArgs);
  assert.equal(f.clicks, 1);
  assert.equal(f.resumeCalls, 0);
});

for (const [label, change] of [
  ['expired disabled control', ({advance}) => advance(5000)],
  ['expiry during DOM validation', ({f, advance}) => {
    Object.defineProperty(f.nativeView,'name',{get(){advance(5000); return 'Private Collection';}});
  }],
  ['changed modal', ({f}) => {f.nativeView.candidate.modal = {};}],
  ['changed element', ({f}) => {f.nativeView.candidate.element = {click(){}};}],
  ['foreign collection event', ({f}) => f.events.emit('did-download-collection','foreign')],
  ['profile changed', ({f}) => {f.nativeView.selectedProfileLabel = 'Wrong';}],
  ['disabled again after ready', ({f,disable}) => {assert.equal(f.readiness(), 'ready'); disable();}],
]) test('waiting for Install Now invalidates on ' + label, async t => {
  const entry = disabledStage(t), {f, enable} = entry;
  assert.equal(f.readiness(), 'pending');
  enable();
  change(entry);
  assert.equal(f.readiness(), 'restart_required');
  await assert.rejects(f.start(undefined,f.startArgs), /STAGED_CONTROL_UNVERIFIED/);
  assert.equal(f.clicks, 0);
});

test('disabled Install Now never retains an ambiguous card or an unbound button', t => {
  for (const change of [
    f => {f.nativeView.name = 'Wrong';},
    f => {delete f.nativeView.disabledStart;},
    f => {f.state.persistent.mods[f.args.gameId].collision =
      {state:'installed',type:'collection',attributes:{name:'Private Collection'}};},
    f => {f.state.persistent.mods[f.args.gameId].collision =
      {state:'installed',type:'collection',attributes:{name:' Private \u00a0 Collection\t'}};},
  ]) {
    const {f, enable} = disabledStage(t);
    change(f);
    assert.equal(f.readiness(), 'restart_required');
    enable();
    assert.equal(f.readiness(), 'restart_required');
  }
});

test('retained rollback covers inactive canonical groups and an independent local counterpart', async t => {
  const {readCollectionReleaseState} = require('./collection-release-state.cjs');
  const {planRetainedVariants} = await import('./private-variant-preflight.mjs');
  const stagingPath = fs.mkdtempSync(path.join(os.tmpdir(),'retained-private-'));
  t.after(()=>fs.rmSync(stagingPath,{recursive:true,force:true}));
  const gameId = 'cyberpunk2077', args = {gameId,profileId:'live',stagingPath};
  const mods = {}, files = {}, bindings = [], patchRows = [], rules = [], patches = [], workingOwners = new Map();
  const profiles = {live:{gameId,modState:{}},backup:{gameId,modState:{}},other:{gameId,modState:{}}};
  for(const [id,p] of Object.entries(profiles)) p.id=id;
  const state = {settings:{automation:{deploy:false}},persistent:{profiles,mods:{[gameId]:mods}}};
  const api = {getState:()=>state};
  function add(id,archiveId,n) {
    mods[id] = {id,archiveId,state:'installed',installationPath:id,type:''};
    fs.mkdirSync(path.join(stagingPath,id));
    files[id] = {};
    for(let i=0;i<n;++i) {
      const name = 'patch'+i+'.reds';
      fs.writeFileSync(path.join(stagingPath,id,name),id);
      files[id][name] = createHash('sha256').update(id).digest('hex');
    }
    profiles.live.modState[id] = {enabled:false};
    return {modId:id,files:files[id]};
  }
  for(const [index,n] of [4,1,2,7,13,1,1,5,2].entries()) {
    const tag='tag'+index, downloadId='archive'+index;
    const primary=add('old'+index,downloadId,n);
    if(index===1) { add('sibling1',downloadId,n); add('sibling2',downloadId,n); }
    const working=index<5?add('local'+index,'zip'+index,n):primary;
    profiles.backup.modState[working.modId]={enabled:true};
    if(index<5) profiles.other.modState[primary.modId]={enabled:true};
    bindings.push({tag,downloadId});
    if(index>=7){
      rules.push({reference:{tag},fileList:Object.keys(primary.files).map(path=>({path,
        md5:createHash('md5').update(primary.modId).digest('hex')}))});
      workingOwners.set(tag,primary.modId);
      continue;
    }
    rules.push({reference:{tag}});
    for(const destination of Object.keys(working.files)){
      patches.push({tag,destination});
      patchRows.push({tag,status:'no_reuse'});
    }
    workingOwners.set(tag,working.modId);
  }
  profiles.backup.modState.root={enabled:true};
  mods.root={id:'root',state:'installed',type:'collection',rules:[{type:'requires',reference:{id:'local0'}}]};
  const downloads=Object.fromEntries(Object.values(mods).filter(m=>m.archiveId)
    .map(m=>[m.archiveId,{game:[gameId],state:'finished'}]));
  state.persistent.downloads={files:downloads};
  Object.assign(state.settings.automation,{start:false,minimized:false,install:false,enable:false});
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>args.profileId};
  const snapshot=readCollectionReleaseState(api,selectors,args);
  const reviewed=bindings.map(({tag,downloadId})=>({tag,canonicalDownloadId:downloadId,status:'no_reuse'}));
  const {draft:variantMigration}=planRetainedVariants({...args,state:snapshot,reviewed},
    {rollbackProfileId:'backup',workingOwners,trees:new Map(Object.entries(files))});
  assert.equal(variantMigration.length,9);
  const prepared={review:{variantMigration,patches},rules,patchRows};
  let redirect=false;
  const util={ruleInstallSpec:rule=>rule.type==='requires'?undefined:{},
    findModByRef:({id},store,_,spec)=>spec?undefined:store[redirect?'local1':id]};
  const prove=()=>provePrivateVariantMigration(api,args,prepared,bindings,util);
  const before=structuredClone(state);
  const result=await prove();
  assert.equal(result.ownerIds.length,16);
  const session={mods:{}};
  for (const i of [7,8]) {
    const id='new'+i;
    const old='old'+i;
    session.mods['requires_tag'+i]={modId:id};
    mods[id]={...mods[old],id,installationPath:id};
    fs.cpSync(path.join(stagingPath,old),path.join(stagingPath,id),{recursive:true});
  }
  const revalidate=await result.proveNew(session);
  revalidate();
  const extra=path.join(stagingPath,'new7','unexpected.txt');
  fs.writeFileSync(extra,'unreviewed');
  assert.throws(revalidate);
  await assert.rejects(result.proveNew(session));
  fs.unlinkSync(extra);
  session.mods.requires_tag7.modId='old7';
  await assert.rejects(result.proveNew(session),/VARIANT_FILE_LIST_OLD_OWNER/);
  session.mods.requires_tag7.modId='new7';
  fs.writeFileSync(path.join(stagingPath,'new7','patch0.reds'),'changed');
  await assert.rejects(result.proveNew(session),/TRACKED_REVIEW_STAGED/);
  delete mods.new7; delete mods.new8;
  assert.deepEqual([...result.disableIds].sort(),Object.keys(mods).filter(id=>id.startsWith('old')||id.startsWith('sibling')).sort());
  result.verifyBefore();result.verifyRetained();result.verifyAfter();(await result.proveOld())();
  assert.deepEqual(state,before);
  profiles.other.modState.old4.enabled=false;
  await assert.rejects(prove(),/VARIANT_CANONICAL_RETENTION_UNPROVEN/);
  assert.throws(result.verifyBefore,/VARIANT_CANONICAL_RETENTION_UNPROVEN/);
  profiles.other.modState.old4.enabled=true;
  profiles.copy=structuredClone(profiles.backup);
  variantMigration[0].rollbackProfileId='copy';
  await assert.rejects(prove(),/VARIANT_COMMON_ROLLBACK_REQUIRED/);
  variantMigration[0].rollbackProfileId='backup';
  delete profiles.copy;
  redirect=true;
  assert.throws(result.verifyAfter,/VARIANT_ROLLBACK_SELECTION_CHANGED/);
  assert.throws(result.verifyRetained,/VARIANT_ROLLBACK_SELECTION_CHANGED/);
  redirect=false;
  for(const id of ['local0','old0','old5','sibling2']) {
    profiles.live.modState[id].enabled=true;
    assert.throws(result.verifyBefore,/VARIANT_(RETAINED_OWNER_ACTIVE|COLLISION_CHANGED)/);
    assert.throws(result.verifyAfter,/VARIANT_RETAINED_OWNER_ACTIVE/);
    profiles.live.modState[id].enabled=false;
  }
  profiles.backup.modState.local0.enabled=false;
  assert.throws(result.verifyAfter,/VARIANT_RETAINED_PROFILE_CHANGED/);
  profiles.backup.modState.local0.enabled=true;
  mods.local0.rules=[];
  assert.throws(result.verifyBefore,/VARIANT_RETAINED_OWNER_CHANGED/);
  delete mods.local0.rules;
  const list=rules[7].fileList;
  rules[7].fileList=list.slice(1);
  await assert.rejects(prove(),/VARIANT_FILE_LIST/);
  rules[7].fileList=list;
  const md5=list[0].md5;
  list[0].md5='0'.repeat(32);
  await assert.rejects(prove(),/TRACKED_REVIEW_STAGED/);
  list[0].md5=md5;
  const last=variantMigration[1].legacyOwners.pop();
  await assert.rejects(prove(),/VARIANT_COLLISION_CHANGED/);
  variantMigration[1].legacyOwners.push(last);
  patches[0].destination='wrong';
  await assert.rejects(prove(),/VARIANT_RETAINED_TARGET_MISSING/);
  patches[0].destination='patch0.reds';
  variantMigration[0].retainedRollback.extra=true;
  await assert.rejects(prove(),/VARIANT_PLAN_INVALID/);
  delete variantMigration[0].retainedRollback.extra;
  fs.writeFileSync(path.join(stagingPath,'local0','patch0.reds'),'changed');
  assert.throws(result.verifyRetained,/TRACKED_REVIEW_STAGED_CHANGED/);
  await assert.rejects(result.proveOld(),/TRACKED_REVIEW/);
});

test('private Done compares normalized rendered labels without converting empty version to zero', async t => {
  const f = await finishFixture();
  t.after(f.releaseFinish);
  const owner = f.state.persistent.mods[f.args.gameId][f.args.modId];
  owner.attributes = {...owner.attributes, version:''};
  f.api.translate = (_, {replace}) => 'Revision ' + replace.number;
  const observe = () => privateFinishControl(f.api, {renderModName:()=>f.view.name}, f.args, {inspectDOM:()=>f.view});
  assert.equal(observe().button, undefined);
  f.view.revisionLabel = 'Revision';
  assert.equal(observe().button, f.view.candidate.element);
  assert.equal((await f.finish()).transition, 'finished');
  assert.equal(f.clicks, 1);
});

test('private Done accepts whitespace in a unique rendered name and keeps exact revision and type checks', async t => {
  const f = await finishFixture();
  t.after(f.releaseFinish);
  const mods = f.state.persistent.mods[f.args.gameId];
  mods[f.args.modId].attributes = {name:' Private \t\u00a0 Collection '};
  mods.older = {state:'installed',type:'collection',attributes:{name:'Private Collection',version:'2'}};
  mods.unrelated = {state:'installed',type:'mod',attributes:{name:'Private Collection'}};
  f.api.translate = (_, {replace}) => 'Revision ' + replace.number;
  assert.equal((await f.finish()).transition, 'finished');
  assert.equal(f.clicks, 1);
  f.validate();
});

test('private Done rechecks normalized duplicates immediately before clicking', async t => {
  const f = await finishFixture();
  t.after(f.releaseFinish);
  f.prepared.verifyFiles = () => {
    f.state.persistent.mods[f.args.gameId].duplicate = {
      state:'installed',type:'collection',attributes:{name:'Private\u00a0 Collection '},
    };
  };
  await assert.rejects(f.finish(), /FINISH_CONTROL_CHANGED/);
  assert.equal(f.clicks, 0);
});
