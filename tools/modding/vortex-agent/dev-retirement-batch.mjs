// Sequential only. Each removal uses the normal adapter lock and its own durable receipts.
import assert from 'node:assert/strict';
import {validParameters} from './receipts.cjs';

export async function retireReviewedDevs(rows,{call,verify,record}) {
  assert(Array.isArray(rows) && rows.length>0 && rows.length<=200);
  const plan=structuredClone(rows);
  for(const key of ['modId','downloadId','requestId'])assert.equal(new Set(plan.map(r=>r[key])).size,plan.length);
  for(const row of plan){
    assert(validParameters(row,'retire_local_dev'));
    for(const key of ['gameId','profileId','filesystemIds','gamePath','stagingPath','downloadPath','manifestSHA256'])
      assert.deepEqual(row[key],plan[0][key]);
  }
  const done=[];
  for(const row of plan){
    // Verification must compare the complete deployment, allowing only the stock timestamp to advance.
    const manifestSHA256=await verify(structuredClone(done),structuredClone(row));
    const args={...row,manifestSHA256};
    assert(validParameters(args,'retire_local_dev'));
    const request={requestId:row.requestId};
    await record('intent',args);
    let response;
    try{response=await call('retire_local_dev',args);}
    catch{ /* Missing acknowledgements are reconciled exactly once below. */ }
    const proof=await call('reconcile_operation',request);
    await record('observation',{...request,proof});
    const c=proof.completion;
    assert(proof.terminalOperationVerified===true && proof.interlock===null && !proof.failure
      && proof.receiptIssues.length===0 && c?.operation==='retire_local_dev'
      && c.requestId===row.requestId && c.modId===row.modId && c.downloadId===row.downloadId
      && c.archiveSha256Verified===true && c.protectedStatePreserved===true);
    assert.deepEqual(proof.attempt.parameters,args);
    if(response)assert.equal(response.payloadFilesVerified,c.payloadFilesVerified);
    done.push(c);
  }
  await verify(structuredClone(done),null);
  return done;
}
