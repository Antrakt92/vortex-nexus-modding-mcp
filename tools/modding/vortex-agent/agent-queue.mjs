import {AsyncLocalStorage} from 'node:async_hooks';
import {isDeepStrictEqual as same} from 'node:util';
import {resourceKeys} from './plan-group.mjs';
import {ownerKey} from './owner-switch.cjs';
import {canonical,createImmutableRecordIO} from './immutable-records.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {existsSync, lstatSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import paths from './paths.cjs';

const {ancestry,sameAncestry}=createImmutableRecordIO({maxBytes:1024,prefix:'QUEUE_'});
const active = new AsyncLocalStorage();
const dbPath = path.join(paths.build, 'agent-queue-v1.sqlite');
const openJobs = "state IN ('waiting','running')";
const digest = value => createHash('sha256').update(value).digest('hex');
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id);

// Store only routing metadata. Plans, archives, paths and credentials stay with
// their callers. A queue ticket never authorizes replay after a process exit.
function describe(name, args, planId) {
  const requests = new Set(), resources = new Set();
  for (const step of [...(Array.isArray(args.steps) ? args.steps : []), args.deploy, args, ...[args.targets,args.additional].filter(Array.isArray).flat()]) {
    if (!step) continue;
    // A private continuation references an earlier Start. Only the combined
    // wizard owns both action IDs and must reserve them together.
    if (validId(step.requestId)) requests.add(step.requestId);
    if (name==='run_collection_wizard')
      for (const id of [step.startRequestId,step.doneRequestId]) if (validId(id)) requests.add(id);
    for (const key of resourceKeys(step)) resources.add(digest(key));
  }
  if (requests.size > 232 || resources.size > 10500) throw Error('QUEUE_SCOPE_LIMIT');
  // Only these two existing workflows reconcile a verified prefix themselves.
  const resume=['run_collection_wizard','apply_cleanup_batch'].includes(name)
    ? {resumeSHA256:digest(JSON.stringify(args)),canonicalResumeSHA256:digest(JSON.stringify(canonical(args)))} : {};
  return {...resume,operation:/^[a-z_0-9]{1,80}$/.test(name) ? name : 'write',planId,
    requestIds:[...requests],resources:[...resources]};
}

// Keep the original byte-order digest for older clients. Historical tickets
// without a canonical digest can only establish an exact original encoding.
function matchesResume(task,previous,child=false) {
  const raw=child?'archiveChildSHA256':'resumeSHA256';
  const stable=child?'canonicalArchiveChildSHA256':'canonicalResumeSHA256';
  if (!task.resumeSHA256 || !previous[raw]) return false;
  return Object.hasOwn(previous,stable)
    ? previous[stable]===task.canonicalResumeSHA256
    : previous[raw]===task.resumeSHA256;
}

function database(file, readOnly, fn) {
  let db;
  try {
    const pins=ancestry(path.dirname(file),!readOnly);
    for (const candidate of [file,file+'-journal',file+'-wal',file+'-shm']) {
      let info;
      try {info=lstatSync(candidate);}
      catch(error) {if (error.code==='ENOENT') continue; throw error;}
      if (!info.isFile() || info.nlink!==1) throw Error('QUEUE_FILE_CHANGED');
    }
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
    db=new DatabaseSync(file,{readOnly,timeout:2500});
    if (readOnly) db.exec("BEGIN");
    else {
      db.exec(`PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS jobs (
          ticket INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, nonce TEXT NOT NULL, state TEXT NOT NULL,
          queued INTEGER NOT NULL, started INTEGER, finished INTEGER, details TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS active_jobs ON jobs(ticket) WHERE ${openJobs};
        BEGIN IMMEDIATE`);
    }
    const result=fn(db);
    sameAncestry(path.dirname(file),pins);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (/^QUEUE_[A-Z_]+$/.test(error.message)) throw error;
    throw Error('QUEUE_STORAGE_UNAVAILABLE');
  } finally { db?.close(); }
}

function gone(pid) {
  if (!Number.isSafeInteger(pid) || pid<=0) throw Error('QUEUE_OWNER_INVALID');
  try { process.kill(pid,0); return false; }
  catch (error) { return error.code==='ESRCH'; }
}

function invalidateWaiters(db) {
  db.prepare("UPDATE jobs SET state='recheck',finished=? WHERE state='waiting'").run(Date.now());
}

function pending(db) {
  const jobs=db.prepare('SELECT * FROM jobs WHERE '+openJobs+' ORDER BY ticket').all();
  const live=[];
  for (const job of jobs) {
    if (!gone(job.pid)) {live.push(job); continue;}
    if (job.state==='running') {
      // A caller can die with a request still running in Vortex. Invalidate
      // already waiting approvals. The adapter owns the lock and interlock.
      db.prepare("UPDATE jobs SET state='interrupted',finished=? WHERE ticket=?").run(Date.now(),job.ticket);
      invalidateWaiters(db);
      return null;
    }
    db.prepare("UPDATE jobs SET state='abandoned',finished=? WHERE ticket=?").run(Date.now(),job.ticket);
  }
  return live;
}

export function inspectQueue(file=dbPath) {
  if (!existsSync(file)) return {active:[],recent:[]};
  return database(file,true,db=>{
    function report({details,nonce,...row}) {
      const {operation,planId,requestIds}=JSON.parse(details);
      return {...row,operation,planId,requestIds,waitMs:(row.started??row.finished??Date.now())-row.queued,
        ...(row.started ? {runMs:(row.finished??Date.now())-row.started} : {}),
        ...(row.finished===null && gone(row.pid) ? {ownerExited:true} : {})};
    }
    return {active:db.prepare('SELECT * FROM jobs WHERE '+openJobs+' ORDER BY ticket').all().map(report),
      recent:db.prepare('SELECT * FROM jobs WHERE finished IS NOT NULL ORDER BY ticket DESC LIMIT 20').all().map(report)};
  });
}

function enqueue(file,task,ancestors) {
  const nonce=randomUUID();
  const admission=database(file,false,db=>{
    const jobs=pending(db);
    if (!jobs) return null;
    if (jobs.length>=64) throw Error('QUEUE_FULL');
    const ids=new Set(task.requestIds.map(ownerKey)), resources=new Set(task.resources);
    const overlaps=other=>other.requestIds.some(id=>ids.has(ownerKey(id)));
    for (const job of jobs) {
      const other=JSON.parse(job.details);
      if (overlaps(other)) throw Error('QUEUE_DUPLICATE_REQUEST');
      if (other.resources.some(id=>resources.has(id))) throw Error('QUEUE_TARGET_OVERLAP_REVIEW');
    }
    if (ids.size) {
      for (const row of db.prepare("SELECT details FROM jobs WHERE state='interrupted'").iterate()) {
        const previous=JSON.parse(row.details);
        if (previous.operation===task.operation && matchesResume(task,previous)) continue;
        if (task.operation==='apply_cleanup_batch' && previous.operation==='reviewed_cleanup'
          && matchesResume(task,previous,true)) continue;
        if (!overlaps(previous)) continue;
        const parent=ancestors?.get(previous.planId);
        if (parent && previous.planId!==task.planId && same(previous,describe('run_mod_plan',parent,previous.planId))
          && task.requestIds.length<previous.requestIds.length
          && same(task.requestIds,previous.requestIds.slice(-task.requestIds.length))) continue;
        throw Error('QUEUE_INSPECT_INTERRUPTED_REQUEST');
      }
    }
    // Claim a vacant lane in the same transaction that checks for collisions.
    const now=Date.now(), running=jobs.length===0;
    const {lastInsertRowid:ticket}=db.prepare(
      'INSERT INTO jobs(pid,nonce,state,queued,started,details) VALUES(?,?,?,?,?,?)')
      .run(process.pid,nonce,running?'running':'waiting',now,running?now:null,JSON.stringify(task));
    return {ticket,nonce,running};
  });
  // Commit recovery observations even when this particular caller must stop.
  if (!admission) throw Error('QUEUE_RECHECK_REQUIRED');
  return admission;
}

function claimHead(file,{ticket,nonce}) {
  // A poll only needs the head and our ticket. Never reserve a write lock
  // or load every client's resource digests just to wait for a live owner.
  const due=database(file,true,db=>{
    const own=db.prepare("SELECT 1 FROM jobs WHERE ticket=? AND nonce=? AND pid=? AND state='waiting'")
      .get(ticket,nonce,process.pid);
    if (!own) throw Error('QUEUE_RECHECK_REQUIRED');
    const head=db.prepare('SELECT ticket,pid FROM jobs WHERE '+openJobs+' ORDER BY ticket LIMIT 1').get();
    return head.ticket===ticket || gone(head.pid);
  });
  if (!due) return false;
  const ready=database(file,false,db=>{
    const jobs=pending(db);
    if (!jobs) return null;
    if (jobs[0]?.ticket!==ticket) return false;
    const result=db.prepare("UPDATE jobs SET state='running',started=? WHERE ticket=? AND nonce=? AND pid=? AND state='waiting'")
      .run(Date.now(),ticket,nonce,process.pid);
    return result.changes===1 ? true : null;
  });
  if (ready===null) throw Error('QUEUE_RECHECK_REQUIRED');
  return ready;
}

function finish(file,{ticket,nonce},state) {
  database(file,false,db=>{
    const result=db.prepare('UPDATE jobs SET state=?,finished=? WHERE ticket=? AND nonce=? AND finished IS NULL')
      .run(state,Date.now(),ticket,nonce);
    if (!result.changes) {
      if (state==='cancelled') return;
      throw Error('QUEUE_OWNERSHIP_CHANGED');
    }
    if (state==='inspect') invalidateWaiters(db);
    db.prepare("DELETE FROM jobs WHERE finished IS NOT NULL AND ticket < ? AND state IN ('cancelled','returned','abandoned')").run(ticket-256);
  });
}

// Only a direct writer at its first dispatch boundary can certify no effect.
// A transport error with the same message must still invalidate waiters.
const unsent = new WeakSet();
export function cancelledBeforeDispatch(result) {
  unsent.add(result);
  return result;
}

// Preserve the child batch's exact recovery identity only once it reaches
// dispatch. Never make a DEV retirement or the whole parent resumable.
function recordArchiveChild(parent,args) {
  const {file,task,admission:{ticket,nonce}}=parent;
  const child=describe('apply_cleanup_batch',args);
  if (!child.requestIds.length || !child.requestIds.every(id=>task.requestIds.includes(id))
    || task.archiveChildSHA256) throw Error('QUEUE_CHILD_CHANGED');
  const next={...task,archiveChildSHA256:child.resumeSHA256,canonicalArchiveChildSHA256:child.canonicalResumeSHA256};
  database(file,false,db=>{
    const row=db.prepare("UPDATE jobs SET details=? WHERE ticket=? AND nonce=? AND pid=? AND state='running' AND details=?")
      .run(JSON.stringify(next),ticket,nonce,process.pid,JSON.stringify(task));
    if (row.changes!==1) throw Error('QUEUE_OWNERSHIP_CHANGED');
  });
  parent.task=next;
}

export async function schedule(name,args,execute,{signal,planId,file=dbPath,reviewInterrupted}={}) {
  signal?.throwIfAborted();
  const parent=active.getStore();
  if (parent?.open && parent.file===file) {
    if (parent.task.operation==='reviewed_cleanup' && name==='apply_cleanup_batch')
      recordArchiveChild(parent,args);
    return execute();
  }
  const task=describe(name,args??{},planId);
  let admission;
  try { admission=enqueue(file,task); }
  catch(error) {
    // The failed transaction created no ticket. Read the original history
    // outside SQLite, then recheck every collision in a new transaction.
    // No dispatch is ever retried and the interrupted tickets are retained.
    if(error.message!=='QUEUE_INSPECT_INTERRUPTED_REQUEST' || name!=='run_mod_plan'
      || args?.version!==2 || !args.remainingOf || !reviewInterrupted)throw error;
    const parents=await reviewInterrupted();
    signal?.throwIfAborted();
    admission=enqueue(file,task,parents);
  }
  const scope={open:true,file,task,admission};
  let state='cancelled';
  try {
    while (!admission.running && !claimHead(file,admission)) {
      await delay(120,undefined,{signal});
      signal?.throwIfAborted();
    }
    state='inspect';
    const result=await active.run(scope,execute);
    if (unsent.has(result)) {
      state='cancelled';
      return result;
    }
    const status=result?.structuredContent?.status ?? result?.status;
    state=result?.isError || ['stopped','blocked','held','partial','failed'].includes(status) ? 'inspect' : 'returned';
    return result;
  } catch (error) {
    if (unsent.has(error)) state='cancelled';
    throw error;
  } finally {
    scope.open=false;
    finish(file,admission,state);
  }
}
