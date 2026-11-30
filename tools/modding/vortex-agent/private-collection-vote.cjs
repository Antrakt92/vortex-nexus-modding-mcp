'use strict';

const ACTION = 'SET_REVISION_PENDING_VOTE';

function isUnaddressableVote(action) {
  const payload = action?.payload;
  return action?.type === ACTION && payload !== null && typeof payload === 'object'
    && Reflect.ownKeys(payload).length === 4
    && Object.hasOwn(payload, 'revisionId') && payload.revisionId === undefined
    && Object.hasOwn(payload, 'collectionSlug') && payload.collectionSlug === undefined
    && Object.hasOwn(payload, 'revisionNumber') && payload.revisionNumber === undefined
    && Object.hasOwn(payload, 'time') && Number.isSafeInteger(payload.time) && payload.time > 0;
}

function createPrivateCollectionVoteGuard(context) {
  if (typeof context?.registerActionCheck !== 'function') return undefined;
  let active;
  context.registerActionCheck(ACTION, (state, action) => {
    const operation = active;
    if (!operation || !isUnaddressableVote(action)) return undefined;
    try {
      if (operation.matches(state) !== true || active !== operation) return undefined;
    } catch (_) {
      operation.validationFailed = true;
      return undefined;
    }
    operation.rejected++;
    return false;
  });

  return Object.freeze({
    arm(matches) {
      if (active || typeof matches !== 'function') throw Error('PRIVATE_COLLECTION_VOTE_SCOPE_UNAVAILABLE');
      const operation = { matches, rejected: 0, validationFailed: false };
      active = operation;
      return Object.freeze({
        observe: () => ({
          rejected: operation.rejected,
          validationFailed: operation.validationFailed,
          armed: active === operation,
        }),
        release: () => {
          if (active === operation) active = undefined;
        },
      });
    },
  });
}

module.exports = { createPrivateCollectionVoteGuard };
