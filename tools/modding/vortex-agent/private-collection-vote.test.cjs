'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createPrivateCollectionVoteGuard } = require('./private-collection-vote.cjs');

const action = {
  type: 'SET_REVISION_PENDING_VOTE',
  payload: { revisionId: undefined, collectionSlug: undefined, revisionNumber: undefined, time: 1 },
};

function fixture() {
  let check;
  const guard = createPrivateCollectionVoteGuard({
    registerActionCheck(type, callback) {
      assert.equal(type, action.type);
      assert.equal(check, undefined);
      check = callback;
    },
  });
  return { guard, check };
}

test('rejects only the stock unaddressable vote for an armed matching operation', () => {
  const { guard, check } = fixture();
  const expected = { game: 'cyberpunk2077', profile: 'profile', archive: 'archive' };
  assert.equal(check(expected, action), undefined);
  const lease = guard.arm(state => state === expected);
  assert.equal(check({}, action), undefined);
  assert.equal(check(expected, { ...action, payload: { ...action.payload, revisionId: 830058 } }), undefined);
  assert.equal(check(expected, { ...action, payload: { ...action.payload, collectionSlug: 'slug' } }), undefined);
  assert.equal(check(expected, { ...action, payload: { ...action.payload, revisionNumber: 13 } }), undefined);
  assert.equal(check(expected, { ...action, payload: { ...action.payload, time: Infinity } }), undefined);
  assert.equal(check(expected, { ...action, payload: { time: 1 } }), undefined);
  assert.equal(check(expected, { ...action, payload: 'bad' }), undefined);
  assert.equal(check(expected, { ...action, payload: { ...action.payload, extra: null } }), undefined);
  assert.equal(check(expected, action), false);
  assert.deepEqual(lease.observe(), { rejected: 1, validationFailed: false, armed: true });
  assert.equal(check(expected, action), false);
  assert.equal(lease.observe().rejected, 2);
});

test('a released or stale lease cannot capture another operation', () => {
  const { guard, check } = fixture();
  const first = guard.arm(() => true);
  assert.throws(() => guard.arm(() => true), /PRIVATE_COLLECTION_VOTE_SCOPE_UNAVAILABLE/);
  first.release();
  assert.equal(check({}, action), undefined);
  const second = guard.arm(() => true);
  first.release();
  assert.equal(check({}, action), false);
  assert.deepEqual(first.observe(), { rejected: 0, validationFailed: false, armed: false });
  assert.deepEqual(second.observe(), { rejected: 1, validationFailed: false, armed: true });
});

test('records scope errors without disrupting Redux and supports hosts without the SDK hook', () => {
  assert.equal(createPrivateCollectionVoteGuard({}), undefined);
  const { guard, check } = fixture();
  const lease = guard.arm(() => { throw Error('state became unavailable'); });
  assert.equal(check({}, action), undefined);
  assert.deepEqual(lease.observe(), { rejected: 0, validationFailed: true, armed: true });
  lease.release();
  const releasedDuringValidation = guard.arm(() => { releasedDuringValidation.release(); return true; });
  assert.equal(check({}, action), undefined);
  assert.deepEqual(releasedDuringValidation.observe(), { rejected: 0, validationFailed: false, armed: false });
});
