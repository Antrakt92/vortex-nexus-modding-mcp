'use strict';

const START = 'START_ACTIVITY';
const RESULT = 'SET_UNSOLVED_CONFLICTS_COUNT';
const STOP = 'STOP_ACTIVITY';

function conflictActivity(state) {
  const activity = state.session?.base?.activity;
  if (!activity || (activity.mods !== undefined && !Array.isArray(activity.mods))) return null;
  return activity.mods?.includes('conflicts') ?? false;
}

function matchesCount(state, count) {
  const value = state.session?.dependencies;
  return value?.unsolvedConflictsCount === count && value.hasUnsolvedConflicts === (count > 0);
}

function validCount(count) {
  return Number.isSafeInteger(count) && count >= 0;
}

// Action checks run before the reducer. Always return undefined so witnessing
// an invalid or unrelated transition cannot change Vortex's dispatch result.
function createConflictRefreshWitness(context) {
  if (typeof context?.registerActionCheck !== 'function') return undefined;
  let active;
  function observe(state, action) {
    const scope = active;
    if (!scope || scope.invalid) return;
    const { type, payload } = action;
    if (type !== RESULT && (payload?.group !== 'mods' || payload?.activityId !== 'conflicts')) return;
    try {
      if (scope.matches(state) !== true) {
        scope.invalid = true;
        return;
      }
      const running = conflictActivity(state);
      if (type === RESULT && scope.step === 'idle' && running === false && payload?.count === 0) {
        // The stock event handler clears the old counter before scanning.
        return;
      }
      if (type === START && scope.step === 'idle' && running === false) {
        scope.step = 'started';
      } else if (type === RESULT && scope.step === 'started' && running === true && validCount(payload?.count)) {
        scope.count = payload.count;
        scope.step = 'recorded';
      } else if (type === STOP && scope.step === 'recorded' && running === true && matchesCount(state, scope.count)) {
        scope.step = 'stopped';
      } else {
        scope.invalid = true;
      }
    } catch (_) {
      scope.invalid = true;
    }
  }
  for (const type of [START, RESULT, STOP]) context.registerActionCheck(type, observe);

  return Object.freeze({
    arm(state, matches) {
      if (active || typeof matches !== 'function' || conflictActivity(state) !== false || matches(state) !== true) {
        throw Error('CONFLICT_REFRESH_SCOPE_UNAVAILABLE');
      }
      const scope = { matches, step: 'idle', invalid: false, count: null };
      active = scope;
      return Object.freeze({
        verify(current) {
          const conflicts = current.session?.dependencies?.conflicts;
          if (active !== scope || scope.invalid || scope.step !== 'stopped'
            || conflictActivity(current) !== false || !matchesCount(current, scope.count)
            || conflicts == null || typeof conflicts !== 'object' || Array.isArray(conflicts)
            || matches(current) !== true) {
            throw Error('CONFLICT_REFRESH_SEQUENCE_UNVERIFIED');
          }
          return { count: scope.count, hasUnsolvedConflicts: scope.count > 0, recalculationVerified: true };
        },
        release() {
          if (active === scope) active = undefined;
        },
      });
    },
  });
}

module.exports = { createConflictRefreshWitness };
