import assert from 'node:assert/strict';
import test from 'node:test';
import {inputLoaderProjection,withTrackedOwnerArchive} from './tracked-native-payload.mjs';

import {row,files,selection,record} from './tracked-input-loader-fixture.mjs';

test('only the exact five managed Input Loader paths qualify, independent of order',()=>{
  assert.equal(inputLoaderProjection('2.12.0',{...row,files:[...files].reverse()}),true);
  assert.equal(inputLoaderProjection('2.12.0',{...row,archiveSHA256:'a'.repeat(64),
    selection:{nexusModId:32312,nexusFileId:191473}}),false);
  assert.throws(()=>inputLoaderProjection('2.11.0',row),/INPUT_LOADER_SCOPE/);
});

test('rejects retargeting or changing the stage projection before decoding',()=>{
  for(const delta of [
    {archiveSHA256:'0'.repeat(64)},{format:'rar5'},
    ...[{nexusModId:1},{nexusFileId:2},{version:'0.2.8'},{md5:'0'.repeat(32)},{size:1}]
      .map(change=>({selection:{...selection,...change}})),
    {files:files.slice(1)},{files:[...files,files[0]]},
    ...[{path:'r6/cache/inputUserMappings.xml'},{path:'r6/cache/inputContexts.xml'},
      {sha256:'0'.repeat(64)},{bytes:1}].map(change=>({files:[{...files[0],...change},...files.slice(1)]})),
  ])assert.throws(()=>withTrackedOwnerArchive('unused','2.12.0',{...row,...delta},()=>assert.fail()),
    /INPUT_LOADER_SCOPE/);
});

test('Input Loader evidence binds 2.12 decoder, both excluded members and all staged paths',async()=>{
  const {verifyInputLoaderReceipt}=await import('./tracked-native-payload.mjs');
  verifyInputLoaderReceipt(row,record);
  for(const change of [r=>r.stagedPaths.push(r.verifiedOnly[0]),r=>r.verifiedOnly.pop(),
    r=>r.proof.files[0].sha256='f'.repeat(64),r=>r.proof.total++,r=>r.proof.decoderSHA256='a'.repeat(64)]){
    const altered=structuredClone(record);
    change(altered);
    assert.throws(()=>verifyInputLoaderReceipt(row,altered),/INPUT_LOADER_RECEIPT/);
  }
});

test('full Input Loader proof reaches the original archive check before any extraction',async()=>{
  const {proveTrackedOwnerZip}=await import('./tracked-native-payload.mjs');
  await assert.rejects(proveTrackedOwnerZip('not-absolute',row),/TRACKED_PAYLOAD_INVALID_INPUT/);
});
