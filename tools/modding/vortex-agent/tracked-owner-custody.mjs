import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./tracked-owner-custody.py', import.meta.url));
const transfer = fileURLToPath(new URL('./owned-file-transfer.py', import.meta.url));
// Pins cover the exact LF-checkout bytes compiled by the isolated launcher.
const workerSHA256 = '4aaa9eb2d991334503fabf4842a7a25f73c0aba9692f047029c96381389e18a4';
const transferSHA256 = '25afe90dc2a99790b939151d5261e0308ab005ffdf0ff0a6ad15bac12688bac1';
const bootstrap = `
from hashlib import sha256
from os import fstat
from pathlib import Path
from stat import S_ISREG
from sys import argv

def pinned_source(name, expected):
    source = Path(name)
    if any(item.lstat().st_file_attributes & 0x400 for item in (source, *source.parents)):
        raise ValueError('reparse source')
    expected_file = source.lstat()
    with source.open('rb') as handle:
        opened = fstat(handle.fileno())
        if not S_ISREG(opened.st_mode) or opened.st_nlink != 1 or (
                opened.st_dev, opened.st_ino) != (expected_file.st_dev, expected_file.st_ino):
            raise ValueError('source identity')
        data = handle.read(262145)
    if not data or len(data) > 262144 or sha256(data).hexdigest() != expected:
        raise ValueError('source digest')
    return data

try:
    worker, worker_hash, transfer, transfer_hash = argv[1:]
    worker_source = pinned_source(worker, worker_hash)
    transfer_source = pinned_source(transfer, transfer_hash)
except (OSError, ValueError):
    print('{"phase":"refused","code":"TRACKED_CUSTODY_SOURCE_UNVERIFIED"}', flush=True)
    raise SystemExit(1)
exec(compile(worker_source, worker, 'exec'), {
    '__name__': '__main__', '__file__': worker,
    'TRANSFER_PATH': transfer, 'TRANSFER_SOURCE': transfer_source,
})
`;
const maxFrame = 2 * 1024 * 1024;
const maximumWindow = 120000;
const hash = data => createHash('sha256').update(data).digest('hex');
const require = (condition, code) => { if (!condition) throw Error(code); };

function frameReader(stream, fail) {
  let pending = Buffer.alloc(0);
  const frames = [];
  let waiter;
  let closed=false,count=0;
  stream.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    if (pending.length > maxFrame) { fail(Error('TRACKED_CUSTODY_FRAME_LIMIT')); return; }
    let newline;
    while ((newline = pending.indexOf(10)) >= 0) {
      try { frames.push(JSON.parse(pending.subarray(0, newline))); }
      catch { fail(Error('TRACKED_CUSTODY_BAD_FRAME')); return; }
      if (++count>2) { fail(Error('TRACKED_CUSTODY_FRAME_LIMIT')); return; }
      pending = pending.subarray(newline + 1);
    }
    if (waiter && frames.length) {
      const resolve = waiter;
      waiter = undefined;
      resolve(frames.shift());
    }
  });
  stream.once('end',()=>{
    closed=true;
    if (waiter || pending.length) fail(Error('TRACKED_CUSTODY_LOST'));
  });
  return () => {
    if (frames.length) return Promise.resolve(frames.shift());
    if (closed) return Promise.reject(Error('TRACKED_CUSTODY_LOST'));
    return new Promise(resolve => { waiter = resolve; });
  };
}

// This is an interrupted command, never a successful release. The reader
// separately verifies the sealed command and renderer receipt against the plan.
export function matchesCustodyStop(value,expected,nativeReceiptSHA256) {
  const {workerPid}=value??{};
  const {sessionId,index,operationId,requestSHA256,heldReceiptSHA256}=expected;
  return Number.isSafeInteger(workerPid) && workerPid>0 && isDeepStrictEqual(value,{
    schema:'tracked-owner-custody-stop/1',sessionId,index,nativeReceiptSHA256,
    workerPid,exitCode:73,exitSignal:null,
    frame:{phase:'custody_closed_after_eof',operationId,requestSHA256,heldReceiptSHA256,
      workerPid,closed:true,retainedHandles:0,poisoned:false,closeUncertain:false},
  });
}

async function recordStop(ledger,binding,held,interruption,workerPid,frame,[exitCode,exitSignal],assertCurrent){
  const {sessionId,index,selection}=interruption;
  const {operationId,requestSHA256}=binding;
  const witness=path.join(ledger,operationId+'.renderer.json');
  try { await fs.lstat(witness+'.ready'); }
  catch(error){ if(error.code==='ENOENT')return; throw error; }
  const {matchesRegistrationReceipt,observeOrdinary}=await import('./tracked-owner-close-readiness.mjs');
  const {parseStrictJSON}=await import('./strict-json.cjs');
  const command=path.join(ledger,'command-'+index+'.json');
  const read=async file=>parseStrictJSON((await observeOrdinary(file)).buffer);
  await observeOrdinary(command+'.ready',0);
  await observeOrdinary(witness+'.ready',0);
  const original=await observeOrdinary(path.join(ledger,operationId+'.held.json'),maxFrame);
  const heldReceiptSHA256=original.sha256;
  const expected={sessionId,index,...binding,heldReceiptSHA256};
  const native=await observeOrdinary(witness);
  const result={schema:'tracked-owner-custody-stop/1',sessionId,index,nativeReceiptSHA256:native.sha256,
    workerPid,exitCode,exitSignal,frame};
  require(matchesCustodyStop(result,expected,native.sha256)
    && isDeepStrictEqual(parseStrictJSON(original.buffer,{maxBytes:maxFrame,maxTokens:1000000}),held)
    && isDeepStrictEqual(await read(command),expected)
    && isDeepStrictEqual(await read(path.join(ledger,operationId+'.dispatch-intent.json')),expected)
    && matchesRegistrationReceipt(parseStrictJSON(native.buffer),selection,selection.profileId,
      operationId,requestSHA256,heldReceiptSHA256),'TRACKED_CUSTODY_STOP_UNVERIFIED');
  assertCurrent();
  const file=await fs.open(path.join(ledger,operationId+'.custody-stop.json'),'wx');
  try { await file.writeFile(JSON.stringify(result)+'\n'); await file.sync(); }
  finally { await file.close(); }
}

/** Registration must honor the signal at its last step before publishing a command. */
export async function withTrackedOwnerCustody(python, ledger, request, register,
  {deadline = Date.now() + maximumWindow,interruption} = {}) {
  require(process.platform === 'win32' && path.isAbsolute(python) && path.isAbsolute(ledger)
    && typeof register === 'function' && typeof process.env.SystemRoot === 'string', 'TRACKED_CUSTODY_INPUT');
  require(/^op_[a-f0-9]{32}$/.test(request.operationId)
    && /^[a-f0-9]{64}$/.test(request.requestSHA256), 'TRACKED_CUSTODY_BINDING');
  if(interruption!==undefined){
    interruption=structuredClone(interruption);
    require(typeof interruption?.sessionId==='string' && /^[a-f0-9]{32}$/.test(interruption.sessionId)
      && Number.isInteger(interruption.index) && interruption.index>=0 && interruption.index<8
      && interruption.selection?.ownerId===request.ownerId,'TRACKED_CUSTODY_STOP_INPUT');
  }
  const remaining = deadline - Date.now();
  require(Number.isSafeInteger(deadline) && remaining > 0 && remaining <= maximumWindow,
    'TRACKED_CUSTODY_TIMED_OUT');
  const child = spawn(python, ['-I', '-S', '-B', '-c', bootstrap, worker, workerSHA256, transfer, transferSHA256], {
    env:{SystemRoot:process.env.SystemRoot,VORTEX_TRACKED_CUSTODY_LEDGER:ledger}, windowsHide:true,
    stdio:['pipe','pipe','ignore'],
  });
  const cancellation = new AbortController();
  const {signal} = cancellation;
  let rejectFault;
  const fault = new Promise((_,reject) => { rejectFault = reject; });
  const fail = error => {
    cancellation.abort(error);
    rejectFault(error);
  };
  const receive = frameReader(child.stdout, fail);
  child.stdin.on('error', () => fail(Error('TRACKED_CUSTODY_INPUT_CLOSED')));
  child.stdout.on('error', () => fail(Error('TRACKED_CUSTODY_LOST')));
  const exit = once(child, 'close');
  let awaitingRegistration = false;
  exit.then(() => {
    if (awaitingRegistration) fail(Error('TRACKED_CUSTODY_LOST'));
  }, fail);
  const timeOut=()=>fail(Error('TRACKED_CUSTODY_TIMED_OUT'));
  const timer = setTimeout(timeOut,remaining);
  const next=()=>Promise.race([receive(),fault]);
  function assertCurrent() {
    if (Date.now() >= deadline) timeOut();
    signal.throwIfAborted();
  }
  function send(value) {
    assertCurrent();
    const text=JSON.stringify(value)+'\n';
    require(Buffer.byteLength(text) <= maxFrame,'TRACKED_CUSTODY_FRAME_LIMIT');
    child.stdin.write(text);
  }
  const binding={operationId:request.operationId,requestSHA256:request.requestSHA256};
  const matches = phase => phase.operationId === binding.operationId && phase.requestSHA256 === binding.requestSHA256;
  try {
    send(request);
    const held=await next();
    if (held.phase === 'refused' && held.code === 'TRACKED_CUSTODY_SOURCE_UNVERIFIED') throw Error(held.code);
    require(held.phase === 'held' && matches(held),'TRACKED_CUSTODY_NOT_HELD');
    assertCurrent();
    let observed;
    awaitingRegistration = true;
    try { observed=await Promise.race([register(held,signal),fault]); }
    catch(error) {
      // Only a settled callback can abandon the pipe here. A timeout or
      // process fault can still have an outstanding registration in flight.
      awaitingRegistration=false;
      if(interruption && !signal.aborted)try {
        assertCurrent();
        child.stdin.end();
        const [frame,termination]=await Promise.race([Promise.all([receive(),exit]),fault]);
        assertCurrent();
        await recordStop(ledger,binding,held,interruption,child.pid,frame,termination,assertCurrent);
      } catch(verification) {
        const original=/^TRACKED_[A-Z_]{1,72}$/.test(error?.message)?error.message:'TRACKED_REGISTRATION_FAILED';
        throw new AggregateError([error,verification],original+' TRACKED_CUSTODY_STOP_UNVERIFIED',{cause:error});
      }
      throw error;
    } finally { awaitingRegistration = false; }
    assertCurrent();
    const receipt={...binding,nativeReceiptSHA256:observed.nativeReceiptSHA256,ownerId:request.ownerId,
      disabled:observed.disabled,archiveMarkerMatched:observed.archiveMarkerMatched};
    require(receipt.disabled === true && receipt.archiveMarkerMatched === true
      && /^[a-f0-9]{64}$/.test(receipt.nativeReceiptSHA256),'TRACKED_CUSTODY_REGISTRATION_UNVERIFIED');
    const data=Buffer.from(JSON.stringify(receipt)+'\n');
    const file=await fs.open(path.join(ledger,request.operationId+'.registration.json'),'wx');
    try { await file.writeFile(data); await file.sync(); }
    finally { await file.close(); }
    const registrationReceiptSHA256=hash(data);
    send({...binding,action:'release',registrationReceiptSHA256});
    const terminal=await next();
    require(terminal.phase === 'released' && matches(terminal)
      && terminal.registrationReceiptSHA256 === registrationReceiptSHA256,'TRACKED_CUSTODY_RELEASE_UNCERTAIN');
    const [exitCode]=await Promise.race([exit,fault]);
    require(exitCode===0,'TRACKED_CUSTODY_RELEASE_UNCERTAIN');
    return {held,terminal};
  } finally {
    try {
      if(!child.stdin.writableEnded)child.stdin.end();
      // EOF tells the worker to stop after its current synchronous call. The
      // controller can return unresolved without terminating it or releasing
      // the outer operation interlock if that call does not finish in time.
      if (!await Promise.race([exit.then(()=>true,()=>false),fault.then(()=>false,()=>false)])) {
        child.stdin.destroy();
        child.stdout.destroy();
        child.unref();
      }
    } finally { clearTimeout(timer); }
  }
}
