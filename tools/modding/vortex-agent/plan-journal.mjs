import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import paths from './paths.cjs';
import {createImmutableRecordIO, identity, generation} from './immutable-records.mjs';
import { validatePlan, planQueue, resolvePlanItem, validReviewedCounts } from './plan-contract.mjs';

const MAX_PLAN_BYTES = 1024 * 1024, MAX_EVENTS = 205;
// The on-disk plan also includes schema, identity and filesystem pins.
const MAX_RECORD_BYTES = MAX_PLAN_BYTES + 512;
const EVENT_FORMAT_BYTES = 4096;
const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const need = (ok, code) => { if (!ok) throw Error(code); };
const exact = (value, names) => object(value) && Object.keys(value).length === names.length && names.every(n => Object.hasOwn(value, n));
const at = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && new Date(value).toJSON() === value;
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(value);
function safe(fn) {
  try { return fn(); }
  catch (error) { throw Error(/^PLAN_JOURNAL_[A-Z_]+$/.test(error?.message || '') ? error.message : 'PLAN_JOURNAL_IO_FAILED'); }
}
function canonical(value) {
  return Array.isArray(value) ? value.map(canonical) : object(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
}
function encoded(value, maxBytes = MAX_PLAN_BYTES) {
  const bytes = Buffer.from(JSON.stringify(canonical(value)) + '\n');
  need(bytes.length <= maxBytes, 'PLAN_JOURNAL_LIMIT'); return bytes;
}
function frozenPlan(value, options) {
  try {
    // Revalidate the detached semantic form as well (e.g. sparse arrays become null).
    const plan = validatePlan(validatePlan(value, options), options); encoded(plan); return plan;
  } catch (error) {
    throw Error(error?.message === 'PLAN_JOURNAL_LIMIT' ? error.message : 'PLAN_JOURNAL_INVALID_PLAN');
  }
}
export function canonicalPlanId(value) {
  return crypto.createHash('sha256').update(encoded(frozenPlan(value, {historical: true}))).digest('hex');
}
const {ancestry, sameAncestry, readJSON, publish} = createImmutableRecordIO({maxBytes: MAX_RECORD_BYTES, prefix: 'PLAN_JOURNAL_'});
const eventName = number => String(number).padStart(6, '0') + '.json';
function directoryNames(dir, limit, code) {
  const names = [], handle = fs.opendirSync(dir);
  try {
    for (let entry; (entry = handle.readSync()) !== null;) {
      need(names.length < limit, code);
      names.push(entry.name);
    }
  } finally { handle.closeSync(); }
  return names.sort();
}
const initialProgress = plan => ({ observed: 0, pending: null, terminal: null,
  ...(plan.version === 2 ? {stateSHA256: plan.initialStateSHA256} : {}) });
function advance(planId, queue, progress, event, sequence) {
  const { observed, pending, terminal } = progress;
  const tracked = Object.hasOwn(progress, 'stateSHA256');
  const guarded = !!queue[0]?.args.switchGuard;
  const common = ['schema', 'planId', 'sequence', 'at', 'kind'];
  need(object(event) && event.schema === (tracked ? 'mod-plan-event/2' : 'mod-plan-event/1')
    && event.planId === planId && event.sequence === sequence
    && at(event.at) && !terminal, 'PLAN_JOURNAL_CORRUPT');
  if (event.kind === 'intent') {
    // Only the single-item v2 remainder has an independent per-archive
    // file count. Preserve it across a lost reply without changing wire args.
    const single=tracked && queue.length===1;
    need(exact(event, [...common, 'index', 'operation', 'args', ...(single?['reviewedCounts']:[])])
      && (!single || validReviewedCounts(event.operation,event.reviewedCounts))
      && pending === null && event.index === observed
      && event.index < queue.length && event.operation === queue[event.index].operation
      && encoded(event.args).equals(encoded(resolvePlanItem(queue[event.index], progress.stateSHA256).args)),
    'PLAN_JOURNAL_CORRUPT');
    progress.pending = event.index;
  } else if (event.kind === 'observed') {
    need(exact(event, [...common, 'index', ...(tracked || guarded ? ['stateSHA256'] : [])])
      && pending !== null && event.index === pending, 'PLAN_JOURNAL_CORRUPT');
    if (guarded) {
      need(id(event.stateSHA256) && event.stateSHA256!==(progress.switchState??queue[0].args.switchGuard.stateSHA256),
        'PLAN_JOURNAL_CORRUPT');
      progress.switchState=event.stateSHA256;
    }
    if (tracked) {
      need(id(event.stateSHA256) && event.stateSHA256 !== progress.stateSHA256, 'PLAN_JOURNAL_CORRUPT');
      progress.stateSHA256 = event.stateSHA256;
    }
    progress.observed++;
    progress.pending = null;
  } else {
    need(event.kind === 'terminal' && exact(event, [...common, 'status', 'code'])
      && (event.status === 'completed' && event.code === null && pending === null && observed === queue.length
        || event.status === 'stopped' && code(event.code)), 'PLAN_JOURNAL_CORRUPT');
    progress.terminal = event;
  }
}
// A stopped batch is immutable. Even an intent without an observed event
// counts as attempted. Its original receipt must qualify before any proposal.
export function stoppedBatch(record, planId) {
  need(record?.valid === true && record.state === 'stopped' && record.planId === planId
    && record.plan?.version === 2 && Array.isArray(record.events), 'TRACKED_REMAINDER_NOT_STOPPED');
  const plan = frozenPlan(record.plan), queue = planQueue(plan), progress = initialProgress(plan);
  need(canonicalPlanId(plan) === planId && record.events.length <= 2 * queue.length + 1, 'PLAN_JOURNAL_CORRUPT');
  for (const [index, event] of record.events.entries()) advance(planId, queue, progress, event, index + 1);
  need(progress.terminal?.status === 'stopped'
    && Object.keys(progress).every(key => encoded(record[key]).equals(encoded(progress[key]))), 'PLAN_JOURNAL_CORRUPT');
  const count = progress.observed + Number(progress.pending !== null);
  need(count > 0 && count < queue.length, 'TRACKED_REMAINDER_EMPTY_OR_UNSTARTED');
  return queue.slice(0, count);
}

export function remainingPlan({planId, plan, events}, proofs) {
  const identity = ['tracked-remainder/1', planId, events, proofs];
  const evidenceSHA256 = crypto.createHash('sha256').update(JSON.stringify(canonical(identity))).digest('hex');
  return frozenPlan({...plan, initialStateSHA256: proofs.at(-1)[1].stateSHA256,
    steps: plan.steps.slice(proofs.length), remainingOf: {planId, evidenceSHA256}});
}

function eventReadLimit(queue, progress) {
  const args = progress.pending === null ? queue[progress.observed]?.args : undefined;
  // Only the next intent can carry plan arguments. Allow legacy formatting
  // and equivalent JSON escapes without lending every event the plan's budget.
  return Math.min(MAX_RECORD_BYTES, EVENT_FORMAT_BYTES + (args ? 6 * encoded(args).length : 0));
}

export function createPlanJournal(options = {}) {
  need(object(options) && Object.keys(options).every(k => k === 'root'), 'PLAN_JOURNAL_INVALID_OPTIONS');
  const candidate = options.root ?? path.join(paths.resolvePaths().build, 'plan-journals');
  need(typeof candidate === 'string' && path.isAbsolute(candidate) && !/[\x00-\x1f]/.test(candidate), 'PLAN_JOURNAL_INVALID_ROOT');
  const root = path.resolve(candidate), seen = new Set(); let rootPins;
  function roots(create) {
    const current = ancestry(root, create);
    if (rootPins) { need(current, 'PLAN_JOURNAL_PATH_CHANGED'); sameAncestry(root, rootPins); }
    else if (current) rootPins = current;
    return current;
  }
  // The full child ID binds the evidence. A separate, parent-keyed
  // reservation prevents another client with different evidence sending
  // the same suffix, even if the first child died before recording intent.
  const reservations=new Map();
  const claimName=parentId=>'remaining-'+parentId+'.json';
  function remainingId(parentId) {
    return safe(()=>{
      need(id(parentId),'PLAN_JOURNAL_INVALID_ID');
      if(!roots(false))return null;
      const file=path.join(root,claimName(parentId)), observed=new Map();
      try { fs.lstatSync(file); }
      catch(error) {
        if(error.code!=='ENOENT')throw error;
        need(!reservations.has(parentId),'PLAN_JOURNAL_CHANGED');
        return null;
      }
      const claim=readJSON(file,observed,undefined,2048);
      need(exact(claim,['schema','parentId','planId','rootId']) && claim.schema==='mod-plan-child/1'
        && claim.parentId===parentId && id(claim.planId) && claim.rootId===rootPins.get(root),'PLAN_JOURNAL_CORRUPT');
      sameAncestry(root,rootPins);
      need(!reservations.has(parentId) || reservations.get(parentId)===observed.get(file),'PLAN_JOURNAL_CHANGED');
      reservations.set(parentId,observed.get(file));
      return claim.planId;
    });
  }
  function checkClaim(plan,planId) {
    if(plan.remainingOf)need(remainingId(plan.remainingOf.planId)===planId,'PLAN_JOURNAL_CHANGED');
  }
  function reserve(parentId,planId) {
    const bytes=encoded({schema:'mod-plan-child/1',parentId,planId,rootId:rootPins.get(root)});
    try {
      const stamp=publish(root,claimName(parentId),bytes,rootPins,()=>{
        need(remainingId(parentId)===null,'PLAN_JOURNAL_EXISTS_HOLD');
      });
      reservations.set(parentId,stamp);
    } catch (error) {
      if(error.code==='EEXIST')throw Error('PLAN_JOURNAL_EXISTS_HOLD');
      throw error;
    }
  }
  function read(planId) {
    return safe(() => {
      need(id(planId), 'PLAN_JOURNAL_INVALID_ID');
      if (!roots(false)) return null;
      const dir = path.join(root, planId); let directory;
      try { directory = fs.lstatSync(dir, { bigint: true }); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        need(!seen.has(planId), 'PLAN_JOURNAL_PATH_CHANGED'); return null;
      }
      need(directory.isDirectory() && !directory.isSymbolicLink(), 'PLAN_JOURNAL_UNSAFE_PATH');
      const pins = ancestry(dir), names = directoryNames(dir, MAX_EVENTS + 1, 'PLAN_JOURNAL_CORRUPT');
      sameAncestry(root, rootPins);
      need(names.includes('plan.json')
        && names.every(n => n === 'plan.json' || /^\d{6}\.json$/.test(n)), 'PLAN_JOURNAL_CORRUPT');
      const observations = new Map(), record = readJSON(path.join(dir, 'plan.json'), observations);
      need(exact(record, ['schema', 'planId', 'at', 'rootId', 'directoryId', 'plan'])
        && record.schema === (record.plan?.version === 2 ? 'mod-plan-journal/2' : 'mod-plan-journal/1')
        && record.planId === planId && at(record.at) && record.rootId === rootPins.get(root)
        && record.directoryId === identity(directory), 'PLAN_JOURNAL_CORRUPT');
      const plan = frozenPlan(record.plan, {historical: true}), queue = planQueue(plan, {historical: true});
      need(canonicalPlanId(plan) === planId && queue.length <= 101, 'PLAN_JOURNAL_CORRUPT');
      const files = names.filter(n => n !== 'plan.json');
      need(files.length <= 2 * queue.length + 1 && files.every((name, n) => name === eventName(n + 1)), 'PLAN_JOURNAL_CORRUPT');
      const progress = initialProgress(plan), events = [];
      for (const [n, name] of files.entries()) {
        need(!progress.terminal, 'PLAN_JOURNAL_CORRUPT');
        const event = readJSON(path.join(dir, name), observations, undefined, eventReadLimit(queue, progress));
        advance(planId, queue, progress, event, n + 1);
        events.push(event);
      }
      sameAncestry(dir, pins); seen.add(planId);
      need(JSON.stringify(directoryNames(dir, names.length, 'PLAN_JOURNAL_CHANGED')) === JSON.stringify(names)
        && [...observations].every(([file, stamp]) => generation(fs.lstatSync(file, { bigint: true })) === stamp), 'PLAN_JOURNAL_CHANGED');
      sameAncestry(dir, pins);
      checkClaim(plan,planId);
      const { terminal, pending, observed } = progress;
      return { planId, plan, events, valid: true, state: terminal?.status ?? (pending !== null ? 'inflight' : observed ? 'running' : 'prepared'),
        ...progress };
    });
  }
  function begin(value) {
    return safe(() => {
      const plan = frozenPlan(value), planId = canonicalPlanId(plan), queue = planQueue(plan);
      need(queue.length <= 101, 'PLAN_JOURNAL_LIMIT');
      roots(true);
      if(plan.remainingOf)reserve(plan.remainingOf.planId,planId);
      const dir = path.join(root, planId);
      try { fs.mkdirSync(dir, { mode: 0o700 }); }
      catch (error) { if (error.code === 'EEXIST') throw Error('PLAN_JOURNAL_EXISTS_HOLD'); throw error; }
      const pins = ancestry(dir), files = new Map(), events = []; let held = false;
      // Reservation must not adopt a replacement root as its new authority.
      sameAncestry(root, rootPins);
      seen.add(planId);
      function guard() {
        need(!held, 'PLAN_JOURNAL_HELD'); sameAncestry(dir, pins);
        checkClaim(plan,planId);
        const names = directoryNames(dir, files.size, 'PLAN_JOURNAL_CHANGED');
        need(JSON.stringify(names) === JSON.stringify([...files.keys()].sort()), 'PLAN_JOURNAL_CHANGED');
        for (const [name, stamp] of files) {
          const stat = fs.lstatSync(path.join(dir, name), { bigint: true });
          need(stat.isFile() && !stat.isSymbolicLink() && generation(stat) === stamp, 'PLAN_JOURNAL_CHANGED');
        }
      }
      function write(name, value) {
        const bytes = encoded(value, name === 'plan.json' ? MAX_RECORD_BYTES : MAX_PLAN_BYTES);
        try {files.set(name, publish(dir, name, bytes, pins, guard));}
        catch (error) {held = true; throw error;}
      }
      try {
        write('plan.json', { schema: 'mod-plan-journal/' + plan.version, planId, at: new Date().toISOString(),
          rootId: rootPins.get(root), directoryId: pins.get(dir), plan });
      } catch (error) { held = true; throw error; }
      function append(event) {
        return safe(() => {
          need(!held, 'PLAN_JOURNAL_HELD');
          try {
            need(events.length < MAX_EVENTS, 'PLAN_JOURNAL_LIMIT');
            const next = { schema: 'mod-plan-event/' + plan.version, planId, sequence: events.length + 1, at: new Date().toISOString(), ...event };
            const progress = initialProgress(plan);
            for (const [n, previous] of events.entries()) advance(planId, queue, progress, previous, n + 1);
            advance(planId, queue, progress, next, next.sequence);
            write(eventName(next.sequence), next); events.push(next);
          } catch (error) { held = true; throw error; }
        });
      }
      return Object.freeze({ planId,
        verify() {
          return safe(()=>{
            try { guard(); }
            catch(error) { held=true; throw error; }
          });
        },
        intent(index, operation, args, reviewedCounts) {
          return safe(() => {
            try { return append({ kind: 'intent', index, operation, args: JSON.parse(encoded(args)),
              ...(reviewedCounts===undefined?{}:{reviewedCounts:JSON.parse(encoded(reviewedCounts))}) }); }
            catch (error) { held = true; throw error; }
          });
        },
        observed(index, stateSHA256) {
          return append({ kind: 'observed', index, ...(plan.version === 2 || plan.steps[0]?.switchGuard ? {stateSHA256} : {}) });
        },
        finish(status, reason) { return append({ kind: 'terminal', status, code: reason ?? null }); },
      });
    });
  }
  return Object.freeze({ begin, read, remainingId });
}
