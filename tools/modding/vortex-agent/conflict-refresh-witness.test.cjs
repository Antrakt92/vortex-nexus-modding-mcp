'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createConflictRefreshWitness } = require('./conflict-refresh-witness.cjs');

function fixture() {
  const handlers = new Map();
  const state = { profileId: 'intended', session: { base: { activity: { mods: [] } },
    dependencies: { unsolvedConflictsCount: 2, hasUnsolvedConflicts: true, conflicts: {} } } };
  const witness = createConflictRefreshWitness({
    registerActionCheck(type, handler) { handlers.set(type, handler); },
  });
  const mods = state.session.base.activity.mods;
  const deps = state.session.dependencies;
  function dispatch(type, payload) {
    assert.equal(handlers.get(type)?.(state, { type, payload }), undefined);
    if (type === 'SET_UNSOLVED_CONFLICTS_COUNT') {
      deps.unsolvedConflictsCount = payload.count;
      deps.hasUnsolvedConflicts = payload.count > 0;
    }
    if (payload?.group === 'mods' && payload.activityId === 'conflicts') {
      if (type === 'START_ACTIVITY') mods.push('conflicts');
      if (type === 'STOP_ACTIVITY') mods.pop();
    }
  }
  const activity = type => dispatch(type, { group: 'mods', activityId: 'conflicts' });
  return { state, witness, deps, start: () => activity('START_ACTIVITY'), stop: () => activity('STOP_ACTIVITY'),
    result: count => dispatch('SET_UNSOLVED_CONFLICTS_COUNT', { count }),
    arm: () => witness.arm(state, current => current.profileId === 'intended') };
}

test('attests both clean and unresolved stock results from a pre-reducer hook', () => {
  for (const count of [0, 1]) {
    const f = fixture();
    const lease = f.arm();
    f.result(0);
    f.start();
    f.result(count);
    f.stop();
    assert.deepEqual(lease.verify(f.state), { count, hasUnsolvedConflicts: count > 0, recalculationVerified: true });
    lease.release();
    assert.throws(() => lease.verify(f.state), /SEQUENCE_UNVERIFIED/);
  }
});

test('an immediate reset and cached zero never count as a completed scan', () => {
  const f = fixture();
  const lease = f.arm();
  f.result(0);
  f.start();
  f.stop();
  assert.throws(() => lease.verify(f.state), /SEQUENCE_UNVERIFIED/);
});

test('rejects wrong profile and overlapping scan sequences without interfering with dispatch', () => {
  for (const drift of ['scope', 'overlap', 'trailing result', 'inconsistent reducer']) {
    const f = fixture();
    const lease = f.arm();
    assert.throws(f.arm, /SCOPE_UNAVAILABLE/);
    f.start();
    if (drift === 'scope') f.state.profileId = 'different';
    if (drift === 'overlap') f.start();
    f.result(0);
    f.state.profileId = 'intended';
    if (drift === 'inconsistent reducer') f.deps.hasUnsolvedConflicts = true;
    f.stop();
    if (drift === 'trailing result') f.result(0);
    assert.throws(() => lease.verify(f.state), /SEQUENCE_UNVERIFIED/, drift);
  }
});
