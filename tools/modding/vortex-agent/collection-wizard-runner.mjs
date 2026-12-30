import {isDeepStrictEqual} from 'node:util';
import {validateContext} from './plan-contract.mjs';
import {completedReceipt,unusedReceipt} from './receipt-observation.mjs';

const operation = 'advance_collection_wizard';
const identityKeys = ['modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber'];
const requestIdPattern = /^[A-Za-z0-9_-]{8,80}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const trackedPreflightRequired = 'COLLECTION_WIZARD_REQUIRED_TRACKED_DISK_PROOF_REQUIRED';
const id = value => typeof value === 'string' && /^[^\x00-\x1f\x7f]{1,200}$/.test(value);

function prepare(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['context', ...identityKeys, 'trackedReviewSHA256',
      'startRequestId', 'doneRequestId', 'apply', 'waitMs'].includes(key))) throw Error('INVALID_WIZARD_REQUEST');
  const {context, modId, archiveId, collectionId, revisionId, revisionNumber, trackedReviewSHA256,
    startRequestId, doneRequestId, apply = false, waitMs = 45000} = input;
  validateContext(context);
  if (context.gameId !== 'cyberpunk2077' || !id(modId) || !id(archiveId)
    || ![collectionId, revisionId, revisionNumber].every(value => Number.isSafeInteger(value) && value > 0)
    || trackedReviewSHA256 !== undefined && (typeof trackedReviewSHA256 !== 'string' || !digestPattern.test(trackedReviewSHA256))
    || ![startRequestId, doneRequestId].every(value => typeof value === 'string' && requestIdPattern.test(value))
    || startRequestId.toLowerCase() === doneRequestId.toLowerCase()
    || typeof apply !== 'boolean' || !Number.isSafeInteger(waitMs) || waitMs < 1000 || waitMs > 90000)
    throw Error('INVALID_WIZARD_REQUEST');
  const args = {...structuredClone(context), modId, archiveId, collectionId, revisionId, revisionNumber,
    ...(trackedReviewSHA256 === undefined ? {} : {trackedReviewSHA256})};
  return {apply, waitMs, start: {...args, action: 'install_now', requestId: startRequestId},
    done: {...args, action: 'done', requestId: doneRequestId}};
}

async function receipt(call, args) {
  const record = await call('reconcile_operation', {requestId: args.requestId});
  if (unusedReceipt(record)) return {status:'unused'};
  if (completedReceipt(record,operation) && isDeepStrictEqual(record.attempt.parameters,args))
    return {status:'verified', started:Date.parse(record.attempt.at), ended:Date.parse(record.completion.at)};
  return {status:'held'};
}

async function waitReady(args, {read, signal, deadline}) {
  let afterCursor;
  const marker = args.action === 'install_now' ? 'installNow' : 'done';
  while (!signal?.aborted && performance.now() < deadline) {
    const activity = await read('wait_for_collection_activity', {
      gameId: args.gameId, profileId: args.profileId,
      ...(afterCursor === undefined ? {} : {afterCursor}),
      timeoutMs: Math.max(1, Math.min(3000, Math.floor(deadline - performance.now()))),
    });
    if (activity.nativeEffects !== false || !['snapshot', 'changed', 'timeout'].includes(activity.status)
      || typeof activity.cursor !== 'string' || !digestPattern.test(activity.cursor)
      || activity.nativeDialog?.available !== true || !Number.isSafeInteger(activity.nativeDialog.count)
      || activity.nativeDialog.count < 0 || activity.renderer?.available !== true
      || typeof activity.renderer.prompts?.[marker] !== 'boolean') return 'WIZARD_ACTIVITY_UNAVAILABLE';
    if (activity.nativeDialog.count > 0) return 'NATIVE_DIALOG_PENDING';
    if (activity.renderer.prompts[marker]) {
      const wizard = await read('read_collection_wizard');
      // Tracked readiness can establish UI/session identity before it has the
      // reviewed digest. The guarded advance performs all disk proofs.
      const needsTrackedProof = args.action === 'install_now' && wizard.status === 'held'
        && wizard.phase === 'start' && wizard.reason === trackedPreflightRequired
        && wizard.sourceAdmitted === true && wizard.bindingReady === true;
      if (wizard.status === 'ready' || needsTrackedProof) {
        if (wizard.action !== args.action) return 'WIZARD_ACTION_CHANGED';
        if (!['gameId', 'profileId', ...identityKeys].every(key => wizard[key] === args[key]))
          return 'WIZARD_IDENTITY_CHANGED';
        if (needsTrackedProof && args.trackedReviewSHA256 === undefined) return trackedPreflightRequired;
        return null;
      }
    }
    afterCursor = activity.cursor;
  }
  return signal?.aborted ? 'WIZARD_CANCELLED' : 'WIZARD_WAIT_EXPIRED';
}

export async function runCollectionWizard(input, {call, read = call, signal}) {
  let plan;
  try { plan = prepare(input); }
  catch { return {status: 'stopped', code: 'INVALID_WIZARD_REQUEST', diskDeploymentVerified: false}; }
  const {start, done, waitMs} = plan;
  const deadline = performance.now() + waitMs;
  const verified = [];
  const result = (status, code) => ({status, ...(code ? {code} : {}), startRequestId: start.requestId,
    doneRequestId: done.requestId, verified, diskDeploymentVerified: false});
  if (!plan.apply) return result('validated');
  const waitLimit = AbortSignal.timeout(waitMs);
  const observationSignal = signal ? AbortSignal.any([signal, waitLimit]) : waitLimit;
  const observe = (name, args) => read(name, args, observationSignal);
  const cancelled = () => signal?.aborted ? 'WIZARD_CANCELLED' : 'WIZARD_WAIT_EXPIRED';
  try {
    const [startState, doneState] = await Promise.all([receipt(observe, start), receipt(observe, done)]);
    if (startState.status === 'held' || doneState.status === 'held'
      || doneState.status === 'verified' && startState.status !== 'verified') {
      if (startState.status === 'verified') verified.push(start.action);
      return result('stopped', 'WIZARD_RECEIPT_UNCERTAIN');
    }
    let earliest = -Infinity;
    for (const [args, state] of [[start, startState], [done, doneState]]) {
      let current = state;
      if (current.status === 'unused') {
        const blocked = await waitReady(args, {read: observe, signal: observationSignal, deadline});
        if (blocked) return result('stopped', observationSignal.aborted ? cancelled() : blocked);
        current = await receipt(observe, args);
      }
      const dispatch = current.status === 'unused';
      if (dispatch) {
        const expired = () => observationSignal.aborted || performance.now() >= deadline;
        if (expired()) return result('stopped', cancelled());
        // The bridge may await credentials. Only our own pre-send guard can
        // prove cancellation prevented dispatch, even if a transport error
        // after dispatch carries exactly the same message.
        const unsent = new Error('WIZARD_CANCELLED_BEFORE_DISPATCH');
        let observedRefusal;
        try {
          await call(operation, args, () => {
            if (expired()) throw unsent;
          });
        } catch (error) {
          if (error === unsent) return result('stopped', cancelled());
          // Never return arbitrary transport text or infer a safe retry from it.
          if (error?.message === 'GAME_RUNNING') observedRefusal = 'GAME_RUNNING';
        }
        current = await receipt(call, args).catch(() => ({status:'held'}));
        if (observedRefusal && current.status === 'unused')
          return {...result('stopped','WIZARD_EFFECT_UNVERIFIED'),observedRefusal};
      }
      if (current.status !== 'verified' || !(current.started >= earliest))
        return result('stopped', dispatch ? 'WIZARD_EFFECT_UNVERIFIED' : 'WIZARD_RECEIPT_UNCERTAIN');
      earliest = current.ended;
      verified.push(args.action);
    }
    return result('complete');
  } catch (error) {
    const code = ['COLLECTION_ACTIVITY_CONTEXT_CHANGED', 'COLLECTION_ACTIVITY_WAIT_LIMIT'].includes(error.message)
      ? error.message : 'WIZARD_READ_UNAVAILABLE';
    return result('stopped', observationSignal.aborted ? cancelled() : code);
  }
}
