import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./tracked-owner-custody.py', import.meta.url));
const maxFrame = 2 * 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');
const require = (condition, code) => { if (!condition) throw Error(code); };

function frameReader(stream, fail) {
  let pending = Buffer.alloc(0);
  const frames = [];
  let waiter;
  let closed=false;
  stream.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    if (pending.length > maxFrame) { fail(Error('TRACKED_CUSTODY_FRAME_LIMIT')); return; }
    let newline;
    while ((newline = pending.indexOf(10)) >= 0) {
      try { frames.push(JSON.parse(pending.subarray(0, newline))); }
      catch { fail(Error('TRACKED_CUSTODY_BAD_FRAME')); return; }
      if (frames.length>2) { fail(Error('TRACKED_CUSTODY_FRAME_LIMIT')); return; }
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

/** Callers provide existing native identity pins and a trusted registration witness. */
export async function withTrackedOwnerCustody(python, ledger, request, register) {
  require(process.platform === 'win32' && path.isAbsolute(python) && path.isAbsolute(ledger)
    && typeof register === 'function', 'TRACKED_CUSTODY_INPUT');
  require(/^op_[a-f0-9]{32}$/.test(request.operationId)
    && /^[a-f0-9]{64}$/.test(request.requestSHA256), 'TRACKED_CUSTODY_BINDING');
  const child = spawn(python, ['-B', worker], {
    env:{...process.env,VORTEX_TRACKED_CUSTODY_LEDGER:ledger}, windowsHide:true,
    stdio:['pipe','pipe','ignore'],
  });
  let fail;
  const fault = new Promise((_,reject) => { fail = reject; });
  const receive = frameReader(child.stdout, fail);
  child.stdin.on('error', () => fail(Error('TRACKED_CUSTODY_INPUT_CLOSED')));
  const exit = once(child, 'close');
  exit.catch(fail);
  const timer = setTimeout(()=>fail(Error('TRACKED_CUSTODY_TIMED_OUT')),120000);
  const next=()=>Promise.race([receive(),fault]);
  function send(value) {
    const text=JSON.stringify(value)+'\n';
    require(Buffer.byteLength(text) <= maxFrame,'TRACKED_CUSTODY_FRAME_LIMIT');
    child.stdin.write(text);
  }
  const binding={operationId:request.operationId,requestSHA256:request.requestSHA256};
  const matches = phase => phase.operationId === binding.operationId && phase.requestSHA256 === binding.requestSHA256;
  try {
    send(request);
    const held=await next();
    require(held.phase === 'held' && matches(held),'TRACKED_CUSTODY_NOT_HELD');
    const observed=await Promise.race([register(held),fault,exit.then(()=>{throw Error('TRACKED_CUSTODY_LOST');})]);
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
    child.stdin.end();
    // EOF is a held attempt, never an instruction to repeat or clean up.
    await exit.catch(()=>{});
    clearTimeout(timer);
  }
}
