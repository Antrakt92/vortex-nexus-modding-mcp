import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retireReviewedDevs} from './dev-retirement-batch.mjs';
import path from 'node:path';

const rows=[1,2].map(n=>({gameId:'cyberpunk2077',profileId:'active',requestId:'reviewed_'+n,
  gamePath:path.resolve('game'),downloadPath:path.resolve('zip'),stagingPath:path.resolve('stage'),
  filesystemIds:{gamePath:'1:1',downloadPath:'1:2',stagingPath:'1:3'},
  modId:'Clean-Inventory-DEV-'+n,downloadId:'zip'+n,size:1,sha256:'1'.repeat(64),
  manifestSHA256:'2'.repeat(64),reviewSHA256:'3'.repeat(64),confirmedObsolete:true,keepArchive:true}));
function mock(fault={}){
  const effects=[];
  return {effects,verify:done=>{if(fault.drift&&done.length)throw Error('drift');return rows[0].manifestSHA256;},
    record:()=>{if(fault.write)throw Error('disk');},
    call:(name,a)=>{
      if(name==='retire_local_dev'){effects.push(a.modId);throw Error('timeout');}
      const parameters=rows.find(r=>r.requestId===a.requestId);
      return {attempt:{parameters},receiptIssues:[],terminalOperationVerified:true,interlock:null,
        completion:{...parameters,operation:'retire_local_dev',archiveSha256Verified:true,protectedStatePreserved:true},...fault};
    }};
}
test('lost response uses original proof without a second removal',async()=>{
  const io=mock();assert.equal((await retireReviewedDevs(rows,io)).length,2);
  assert.deepEqual(io.effects,rows.map(r=>r.modId));
});
test('refuse entire list before effects',async()=>{
  for(const delta of [{profileId:'other'},{keepArchive:false},{confirmedObsolete:false},{modId:'Release'},{downloadId:'zip1'}]){
    const io=mock();await assert.rejects(retireReviewedDevs([rows[0],{...rows[1],...delta}],io));assert.equal(io.effects.length,0);
  }
});
test('stop before next owner on any uncertain outcome',async()=>{
  for(const fault of [{interlock:{}},{drift:true},{attempt:{parameters:{}}},{write:true},{receiptIssues:['partial']},{terminalOperationVerified:false}]){
    const io=mock(fault);await assert.rejects(retireReviewedDevs(rows,io));assert.equal(io.effects.length,fault.write?0:1);
  }
});
