// Sequential groups. Each group uses the normal adapter lock and its own durable receipts.
import assert from 'node:assert/strict';
import {completedReceipt} from './receipt-observation.mjs';
import {validParameters} from './receipts.cjs';

export function devContext({gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,manifestSHA256}){
  return {gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,manifestSHA256};
}

export function validateDevPlan(rows,groupSize) {
  assert(Array.isArray(rows) && rows.length>0 && rows.length<=200);
  const plan=structuredClone(rows);
  for(const key of ['modId','downloadId','requestId'])assert.equal(new Set(plan.map(r=>r[key].toLowerCase())).size,plan.length);
  const context=devContext(plan[0]);
  for(const row of plan){
    assert(validParameters(row,'retire_local_dev'));
    assert.deepEqual(devContext(row),context,'DEV_CONTEXT_MISMATCH');
  }
  assert(Number.isInteger(groupSize) && groupSize>=1 && groupSize<=8);
  const groups=[];
  for(const row of plan){
    assert(!Object.hasOwn(row,'additional'));
    let group=groups.at(-1);
    if(!group || group.length===groupSize || group.reduce((n,r)=>n+r.size,row.size)>64*1024**2){
      group=[];
      groups.push(group);
    }
    group.push(row);
  }
  return groups;
}
export function devGroupRequest([first,...rest]){
  const row={...first};
  if(rest.length)row.additional=rest.map(({modId,downloadId,size,sha256,reviewSHA256})=>
    ({modId,downloadId,size,sha256,reviewSHA256}));
  return row;
}
export async function retireReviewedDevs(rows,{call,verify,record,groupSize=1}) {
  const groups=validateDevPlan(rows,groupSize);
  const done=[];
  for(const group of groups){
    const row=devGroupRequest(group);
    // Verification must compare the complete deployment, allowing only the stock timestamp to advance.
    const manifestSHA256=await verify(structuredClone(done),structuredClone(row));
    const args={...row,manifestSHA256};
    assert(validParameters(args,'retire_local_dev'));
    const request={requestId:row.requestId};
    await record('intent',structuredClone(args));
    let response;
    try{response=await call('retire_local_dev',args);}
    catch{ /* Missing acknowledgements are reconciled exactly once below. */ }
    const proof=await call('reconcile_operation',request);
    await record('observation',{...request,proof:structuredClone(proof)});
    assert(completedReceipt(proof,'retire_local_dev'),'CHECK_DEV_RECEIPT');
    assert.deepEqual(proof.attempt.parameters,args);
    if(response)assert.equal(response.payloadFilesVerified,proof.completion.payloadFilesVerified);
    done.push(proof.completion);
  }
  const finalManifest=await verify(structuredClone(done),null);
  assert(typeof finalManifest==='string' && /^[a-f0-9]{64}$/.test(finalManifest),'CHECK_DEV_FINAL_MANIFEST');
  return done;
}
