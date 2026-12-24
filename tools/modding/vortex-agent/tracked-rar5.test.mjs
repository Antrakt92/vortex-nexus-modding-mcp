import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {inspectRar5Index,rar5Layout} from './tracked-rar5.cjs';
import {vint,rar5Header,storedRar5} from './stored-rar5-test-fixture.mjs';
import pins from './tracked-jinguji.cjs';

const magic=Buffer.from('526172211a070100','hex'),end=rar5Header(5,0,0),main=rar5Header(1,0,0);
const script='r6/scripts/Fixture.reds',data=Buffer.from('a synthetic input\n');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const original=storedRar5([{path:script,data}]);
const stock={skip:process.platform!=='win32' || !process.env.VORTEX_TRACKED_RAR_DECODER_DIRECTORY};
function u32(number){const value=Buffer.alloc(4);value.writeUInt32LE(number);return value;}
function member({name=script,flags=4,attr=32,method=0,host=0,extra,common=extra?3:2,
  size=data.length,packed=data,crc=crc32(packed)}={}){
  const filename=Buffer.from(name);
  return Buffer.concat([rar5Header(2,common,...(extra?[extra.length]:[]),packed.length,
    flags,size,attr,...(flags&2?[u32(0)]:[]),...(flags&4?[u32(crc)]:[]),
    method,host,filename.length,filename,...(extra?[extra]:[])),packed]);
}
function archive(...rows){return Buffer.concat([magic,main,...rows,end]);}
const dir=name=>member({name,flags:1,attr:16,packed:Buffer.alloc(0),size:0});
function quickOpen(alter){
  const header=member().subarray(0,-data.length);
  if(alter)header[header.length-1]^=1;
  const locator=Buffer.concat([vint(6),vint(1),vint(1),Buffer.alloc(4,128)]);
  const container=()=>rar5Header(1,5,locator.length,0,locator);
  const position=container().length+member().length;
  locator[3]=position|128;
  locator[4]=Math.floor(position/128)|128;
  locator[6]=0;
  const copy=rar5Header(0,member().length,header.length,header);
  return Buffer.concat([magic,container(),member(),rar5Header(3,6,copy.length,0,copy.length,0,0,0,2,Buffer.from('QO')),copy,end]);
}

test('complete bounded RAR5 index, Unix and Windows files, timestamp and directory records',()=>{
  assert.deepEqual(original,archive(member()));
  const index=inspectRar5Index(archive(member({flags:6,extra:Buffer.concat([vint(10),vint(3),vint(2),Buffer.alloc(8)])}),
    member({name:'ReadMe.txt',host:1,attr:0o100644,packed:Buffer.from('document'),size:8}),dir('r6/scripts'),dir('r6')));
  assert.equal(index.payloadFiles,2);
  assert.equal(index.entries[0].sha256,sha(data));
  assert.deepEqual(index.explicitDirs,['r6/scripts','r6']);
  assert.equal(index.expectedUncompressedBytes,data.length+8);
  assert.equal(inspectRar5Index(quickOpen(false)).entries[0].sha256,sha(data));
  assert.throws(()=>inspectRar5Index(quickOpen(true)),/QUICK_OPEN/);
});
test('every one-bit change and prefix truncation of the stored original fails closed',()=>{
  for(let i=0;i<original.length;i++){
    assert.throws(()=>inspectRar5Index(original.subarray(0,i)));
    for(let bit=1;bit<256;bit*=2){
      const changed=Buffer.from(original);changed[i]^=bit;
      assert.throws(()=>inspectRar5Index(changed));
    }
  }
});
for(const [reason,parts] of [
  ['trailing data',[original,end]],['split',[archive(member({common:10}))]],
  ['solid',[magic,rar5Header(1,0,4),member(),end]],['volume',[magic,rar5Header(1,0,1),member(),end]],
  ['encrypted',[archive(rar5Header(4,0,0),member())]],['service',[archive(member(),rar5Header(3,0,0))]],
  ['overlong size',[magic,Buffer.alloc(4),Buffer.from('80808000','hex')]],
  ['repeated main',[archive(main,member())]],['folder data',[archive(member({flags:1,attr:16}))]],
  ['missing CRC',[archive(member({flags:0}))]],['entry bomb',[archive(member({size:67108865,method:128}))]],
  ['total bound',[archive(...Array.from({length:5},(_,i)=>member({name:script+i,size:67108864,method:128})))]],
  ['entry limit',[archive(...Array.from({length:2049},(_,i)=>member({name:script+i})))]],
  ['unknown size',[archive(member({flags:12}))]],['version',[archive(member({method:1}))]],
  ['dictionary',[archive(member({method:10240}))]],['solid file',[archive(member({method:64}))]],
  ['unsupported method',[archive(member({method:768}))]],['unix link',[archive(member({host:1,attr:0o120777}))]],
  ['ntfs link',[archive(member({attr:1024}))]],['ambiguous attr',[archive(member({attr:0x2020}))]],
  ['alias',[archive(member(),member({name:'R6/scripts/extra.reds'}))]],
  ['duplicate',[archive(member(),member())]],['parent',[archive(member(),member({name:'r6/scripts'}))]],
  ['file as directory',[archive(member(),dir(script))]],['missing name',[archive(member({name:''}))]],
  ...[1,2,4,5,6,7].map(type=>['extra '+type,[archive(member({extra:Buffer.from([1,type])}))]]),
  ...['../a','/abs','a:stream','r6//file','fomod/xx','r6/scripts/aux.reds','r6/ bad','r6/t\\x','ä']
    .map(name=>['path '+name,[archive(member({name}))]]),
])test('raw index refuses '+reason,()=>assert.throws(()=>inspectRar5Index(Buffer.concat(parts))));

async function isolated(t,bytes=original){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rar5-proof-test-'));
  const file=path.join(root,'example.rar');
  await fs.writeFile(file,bytes,{flag:'wx'});
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(root);});
  return file;
}
test('pinned stock decoder agrees with raw index for stored bytes, refuses a different index or copy',stock,async t=>{
  const file=await isolated(t);
  const index=inspectRar5Index(original);
  const proof=await rar5Layout(file,index);
  assert.equal(proof.payload[script],sha(data));
  assert.equal(proof.crcVerified,true);
  for(const field of [{path:'r6/scripts/Other.reds'},{bytes:data.length+1},{crc32:'00000000'},{sha256:'0'.repeat(64)}]){
    const changed=structuredClone(index);
    Object.assign(changed.entries[0],field);
    await assert.rejects(rar5Layout(file,changed),/MANIFEST_MISMATCH|MEMBER_BYTES_MISMATCH/);
  }
  await assert.rejects(rar5Layout(file,{...index,explicitDirs:['fake']}),/MANIFEST_MISMATCH/);
  await assert.rejects(rar5Layout(file,{...index,sha256:'0'.repeat(64)}),/ORIGINAL_CHANGED/);
  await assert.rejects(rar5Layout(file,index,AbortSignal.abort()),/abort/i);
});
test('independently reviewed compressed members match both stock decoder and original proof',{
  skip:process.platform!=='win32' || !process.env.VORTEX_JINGUJI_RAR5_FIXTURE,
},async()=>{
  const file=process.env.VORTEX_JINGUJI_RAR5_FIXTURE;
  const index=inspectRar5Index(await fs.readFile(file));
  assert.equal(pins.matches({gameId:'cyberpunk2077',nexusModId:8318,nexusFileId:139622,
    size:index.bytes,sha256:index.sha256}),true);
  assert.equal(index.entries.every(entry=>entry.method===5),true);
  const proof=await rar5Layout(file,index);
  assert.equal(proof.stagedBytes,30970);
  assert.deepEqual(proof.fileList.map(({path})=>({path,bytes:proof.payloadSizes[path],sha256:proof.payload[path]})),pins.members);
  assert.deepEqual(proof.fileList.map(row=>row.md5),['68b67ae21a461dedf8a86413b644cbca','6dbe3501365d568dff9e8c98f341cab7']);
});
for(const mode of ['brief','persistent','prior failure'])test('decoder cleanup handles '+mode+' Windows lock',stock,async t=>{
  const file=await isolated(t);
  const index=inspectRar5Index(original);
  const unlink=fs.unlink, calls=[];
  let blocked,tries=0;
  t.mock.method(fs,'unlink',async target=>{
    calls.push(path.basename(target));
    if(path.basename(target)==='original.rar' && (++tries===1 || mode!=='brief')){
      blocked=target;
      throw Object.assign(Error('simulated lock'),{code:'EBUSY'});
    }
    return unlink(target);
  });
  if(mode==='prior failure')index.entries[0].sha256='0'.repeat(64);
  try{
    if(mode==='brief')assert.equal((await rar5Layout(file,index)).payload[script],sha(data));
    else await assert.rejects(rar5Layout(file,index),mode==='prior failure'?/MEMBER_BYTES_MISMATCH/:/CLEANUP_UNVERIFIED/);
    assert.equal(tries,mode==='brief'?2:4);
    assert.deepEqual(calls.slice(-2),['7z.exe','7z.dll']);
  }finally{
    t.mock.restoreAll();
    if(blocked && mode!=='brief'){
      assert.equal(sha(await fs.readFile(blocked)),sha(original));
      await unlink(blocked);
      await fs.rmdir(path.dirname(blocked));
    }
  }
});

test('missing private directory is not positive cleanup evidence',stock,async t=>{
  const file=await isolated(t);
  const index=inspectRar5Index(original);
  const {unlink,lstat}=fs;
  let workspace;
  t.mock.method(fs,'unlink',async target=>{
    await unlink(target);
    if(path.basename(target)==='7z.dll')workspace=path.dirname(target);
  });
  t.mock.method(fs,'lstat',async(target,...args)=>{
    if(target===workspace)throw Object.assign(Error('lost custody'),{code:'ENOENT'});
    return lstat(target,...args);
  });
  try {
    await assert.rejects(rar5Layout(file,index),/CLEANUP_UNVERIFIED/);
  } finally {
    t.mock.restoreAll();
    assert.match(path.basename(workspace),/^vortex-tracked-payload-/);
    assert.deepEqual(await fs.readdir(workspace),[]);
    await fs.rmdir(workspace);
  }
});
