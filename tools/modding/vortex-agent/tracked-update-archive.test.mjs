import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {crc32,deflateRawSync} from 'node:zlib';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {inspectRar5Index} from './tracked-rar5.cjs';
import {rar5Header,storedRar5} from './stored-rar5-test-fixture.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {withReviewedArchive212,proveTrackedPayload212,withTrackedNativePayload} from './tracked-native-payload.mjs';

const stock={skip:process.platform!=='win32' || !process.env.VORTEX_TRACKED_RAR_DECODER_DIRECTORY};
const sha=data=>createHash('sha256').update(data).digest('hex');
const hash='0'.repeat(64),limit=64*1024**2;
const parts=[
  {path:'r6/scripts/Example.reds',data:Buffer.from('// first\n')},
  {path:'ReadMe.txt',data:Buffer.from('fixture')},
  {path:'r6/tweaks/Example.yaml',data:Buffer.from('a: 1\n')},
  {path:'r6/scripts/Empty.reds',data:Buffer.alloc(0)},
];
const pins=()=>parts.map(({path,data})=>({path,bytes:data.length,sha256:sha(data)}));
const sourcePin=(format,data)=>({format,bytes:data.length,sha256:sha(data)});
const zip=()=>storedZip(parts.map(({path,data})=>[path,data]));
function rar5(){
  const dir=name=>rar5Header(2,2,0,1,0,16,0,0,name.length,Buffer.from(name));
  const header=storedRar5([]).length-rar5Header(5,0,0).length;
  return Buffer.concat([storedRar5(parts.slice(0,2)).subarray(0,-rar5Header(5,0,0).length),
    dir('r6/scripts'),dir('r6'),dir('r6/tweaks'),storedRar5(parts.slice(2)).subarray(header)]);
}
async function fixture(t,format,data){
  const root=fixtureDirectory(t,os.tmpdir(),'reviewed-archive-');
  const source=path.join(root,format==='zip'?'original.zip':'original.rar');
  await fs.writeFile(source,data,{flag:'wx'});
  return {source,expected:sourcePin(format,data)};
}

test('only exact independent SHA pins and bounded ZIP or RAR5 input reach the decoder',async()=>{
  const expected=sourcePin('zip',zip());
  const source=path.resolve('not-opened.zip');
  for(const [changes,files] of [
    [{format:'rar4'},pins()],[{format:'7z'},pins()],[{bytes:limit+1},pins()],
    [{sha256:'bad'},pins()],[{index:{}},pins()],[{},[]],
    [{},[{...pins()[0],bytes:limit+1}]],
    [{},Array.from({length:5},(_,i)=>({path:i+'.reds',bytes:limit,sha256:hash}))],
    [{},[{...pins()[0],crc32:'00000000'}]],[{},[{...pins()[0],sha256:undefined}]],
    [{},[...pins(),{...pins()[0],path:'R6/scripts/Other.reds'}]],
  ]){
    await assert.rejects(withReviewedArchive212(source,{...expected,...changes},files,assert.fail),
      /TRACKED_PAYLOAD_(?:INVALID_INPUT|TRANSFER_LIMIT|PATH_COLLISION)/);
  }
  await assert.rejects(withReviewedArchive212(source,expected,pins(),null),/INVALID_INPUT/);
  await assert.rejects(withReviewedArchive212(source,expected,pins(),assert.fail,AbortSignal.abort()),/abort/i);
});

for(const [format,build] of [['zip',zip],['rar5',rar5]]){
  test(format+' hands off all verified members in archive order and cleans up',stock,async t=>{
    const data=build(),{source,expected}=await fixture(t,format,data);
    const files=pins().reverse();
    let workspace,calls=0;
    const result=withReviewedArchive212(source,expected,files,async ({proof,sourceRoot,files:ready})=>{
      calls++;
      workspace=sourceRoot;
      assert.equal(proof.decoderSHA256,'9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9');
      assert.equal(proof.archiveSHA256,sha(data));
      assert.equal(proof.archivePayloadVerified,true);
      assert.equal(proof.nativeInstallVerified,false);
      assert.equal(proof.format,format);
      assert.equal(proof.files.length,parts.length);
      assert.equal(ready.length,parts.length);
      for(const [i,row] of ready.entries()){
        const {path:name,data}=parts[i];
        assert.equal(row.path,name);
        assert.equal(row.bytes,data.length);
        assert.equal(row.sha256,sha(data));
        assert.equal(row.crc32,crc32(data).toString(16).padStart(8,'0'));
        assert.equal(row.sourceRelative,'member-'+String(i).padStart(4,'0'));
        assert.deepEqual(await fs.readFile(path.join(sourceRoot,row.sourceRelative)),data);
      }
      return 'verified';
    });
    files[0].sha256=hash;
    expected.sha256=hash;
    assert.equal(await result,'verified');
    assert.equal(calls,1);
    await assert.rejects(fs.stat(workspace),{code:'ENOENT'});
    assert.deepEqual(await fs.readFile(source),data);
  });
  test(format+' never hands off a partial tree or a differently pinned original',stock,async t=>{
    const data=build(),{source,expected}=await fixture(t,format,data);
    let calls=0;
    const consume=()=>{calls++;};
    await assert.rejects(withReviewedArchive212(source,{...expected,sha256:hash},pins(),consume),/ORIGINAL_CHANGED/);
    for(const files of [pins().slice(1),[...pins(),{path:'extra',bytes:1,sha256:hash}],
      pins().map((row,i)=>i===2?{...row,bytes:row.bytes+1}:row),
      pins().map((row,i)=>i===3?{...row,sha256:hash}:row)]){
      await assert.rejects(withReviewedArchive212(source,expected,files,consume),
        /TRACKED_PAYLOAD_(?:MEMBER_BYTES|MANIFEST)_MISMATCH/);
    }
    assert.equal(calls,0);
    assert.deepEqual(await fs.readFile(source),data);
  });
}

test('the RAR5 raw header check precedes handoff, even with correct external SHA pins',stock,async t=>{
  const data=rar5();
  const solid=Buffer.concat([data.subarray(0,8),rar5Header(1,0,4),data.subarray(8+rar5Header(1,0,0).length)]);
  const {source,expected}=await fixture(t,'rar5',solid);
  await assert.rejects(withReviewedArchive212(source,expected,pins(),assert.fail),/TRACKED_RAR5_MULTIPART_OR_SOLID/);
});

test('raw header order is opt-in and leaves the existing index unchanged',()=>{
  const data=rar5(),original=inspectRar5Index(data);
  const {recordOrder,...same}=inspectRar5Index(data,{includeRecordOrder:true});
  assert.equal(Object.hasOwn(original,'recordOrder'),false);
  assert.deepEqual(same,original);
  assert.deepEqual(recordOrder,[parts[0].path,parts[1].path,'r6/scripts','r6','r6/tweaks',parts[2].path,parts[3].path]);
});

test('ordinary Unix RAR5 directory and timestamp fields survive the independent check',stock,async t=>{
  const {path:name,data}=parts[0],crc=Buffer.alloc(4);
  crc.writeUInt32LE(crc32(data));
  const extra=Buffer.concat([Buffer.from([10,3,2]),Buffer.alloc(8)]);
  const bytes=Buffer.concat([storedRar5([]).subarray(0,-rar5Header(5,0,0).length),
    rar5Header(2,2,0,1,0,0o040755,0,1,2,Buffer.from('r6')),
    rar5Header(2,3,extra.length,data.length,6,data.length,0o100644,Buffer.alloc(4),crc,
      0,1,name.length,Buffer.from(name),extra),data,rar5Header(5,0,0)]);
  const {source,expected}=await fixture(t,'rar5',bytes);
  let workspace;
  await assert.rejects(withReviewedArchive212(source,expected,[pins()[0]],payload=>{
    workspace=payload.sourceRoot;
    assert.equal(payload.files[0].sha256,sha(data));
    throw Error('consumer stopped');
  }),/consumer stopped/);
  await assert.rejects(fs.stat(workspace),{code:'ENOENT'});
  assert.deepEqual(await fs.readFile(source),bytes);
});

test('synthetic RAR5 remains unapproved on both older 2.12 paths',stock,async t=>{
  const {source,expected}=await fixture(t,'rar5',rar5());
  assert.throws(()=>proveTrackedPayload212(source,expected,pins()),/TRACKED_PAYLOAD_INVALID_INPUT/);
  await assert.rejects(withTrackedNativePayload(source,expected,pins(),assert.fail),/TRACKED_PAYLOAD_DECODER_CHANGED/);
});

function zipMetadata(rows){
  const bytes=storedZip(rows.map(([name,data])=>[name,data]));
  let at=bytes.readUInt32LE(bytes.length-6);
  for(const [,,host,attributes] of rows){
    bytes[at+5]=host;
    bytes.writeUInt32LE(attributes,at+38);
    at+=46+bytes.readUInt16LE(at+28);
  }
  return bytes;
}

test('ordinary FAT, NTFS and Unix records, explicit directories and FAT Deflate 0644',stock,async t=>{
  const rows=[
    ['r6/',Buffer.alloc(0),0,0x41ff0010],
    ['r6/scripts/',Buffer.alloc(0),3,0x41ed0010],
    ...[[0,0x2020],[0,0x01800000],[0,0x01a40000],[0,0x81b60000],[0,0x81a40020],
      [3,0x81a40000],[11,32]].map(([host,mode],i)=>['r6/scripts/'+i+'.reds',Buffer.from('script '+i),host,mode]),
  ];
  const {source,expected}=await fixture(t,'zip',zipMetadata(rows));
  const files=rows.slice(2).map(([path,data])=>({path,bytes:data.length,sha256:sha(data)}));
  assert.equal(await withReviewedArchive212(source,expected,files,p=>p.files.length),files.length);

  const {path:name,data}=parts[0],stored=zipMetadata([[name,data,0,0x01a40000]]);
  const at=stored.readUInt32LE(stored.length-6),packed=deflateRawSync(data);
  stored.writeUInt16LE(8,8);
  stored.writeUInt16LE(8,at+10);
  stored.writeUInt32LE(packed.length,18);
  stored.writeUInt32LE(packed.length,at+20);
  stored.writeUInt32LE(at+packed.length-data.length,stored.length-6);
  const archive=Buffer.concat([stored.subarray(0,at-data.length),packed,stored.subarray(at)]);
  const deflated=await fixture(t,'zip',archive);
  assert.equal(await withReviewedArchive212(deflated.source,deflated.expected,[pins()[0]],p=>p.files[0].sha256),sha(data));
});

for(const [host,mode] of [[0,0x01a40400],[3,0xa1ff0000],[3,0x89a40000],[10,32],[0,2]]){
  test('ambiguous ZIP metadata held before handoff '+host+' / '+mode.toString(16),stock,async t=>{
    const data=zipMetadata([[parts[0].path,parts[0].data,host,mode]]);
    const {source,expected}=await fixture(t,'zip',data);
    await assert.rejects(withReviewedArchive212(source,expected,[pins()[0]],assert.fail),/TRACKED_PAYLOAD_ENTRY_REFUSED/);
  });
}

for(const format of ['zip','rar5']){
  test(format+' corrupt member CRC refuses matching archive and file digests',stock,async t=>{
    const {path:name,data}=parts[0];
    let bytes;
    if(format==='zip'){
      bytes=storedZip([[name,data]]);
      bytes.writeUInt32LE(0,14);
      bytes.writeUInt32LE(0,bytes.readUInt32LE(bytes.length-6)+16);
    }else{
      bytes=Buffer.concat([storedRar5([]).subarray(0,-rar5Header(5,0,0).length),
        rar5Header(2,2,data.length,4,data.length,32,Buffer.alloc(4),0,0,name.length,Buffer.from(name)),
        data,rar5Header(5,0,0)]);
    }
    const {source,expected}=await fixture(t,format,bytes);
    await assert.rejects(withReviewedArchive212(source,expected,[pins()[0]],assert.fail),
      /TRACKED_RAR5_MEMBER_CRC|TRACKED_PAYLOAD_MEMBER_BYTES_MISMATCH/);
  });
}

test('cancellation at the final source check cannot trigger a handoff',stock,async t=>{
  const {source,expected}=await fixture(t,'rar5',rar5());
  const stop=new AbortController(),lstat=fs.lstat;
  let reads=0;
  t.mock.method(fs,'lstat',async(file,...args)=>{
    const info=await lstat(file,...args);
    if(file===source && ++reads===3)stop.abort();
    return info;
  });
  await assert.rejects(withReviewedArchive212(source,expected,pins(),assert.fail,stop.signal),/abort/i);
  assert.equal(reads,3);
});

for (const [first,second] of [[0,1],[2,3],[1,2]]){
  test('RAR5 listing matches raw file and directory order '+first+' / '+second,stock,async t=>{
    const {source,expected}=await fixture(t,'rar5',rar5());
    const decode=TextDecoder.prototype.decode;
    let changed=false;
    t.mock.method(TextDecoder.prototype,'decode',function(...args){
      const text=decode.apply(this,args).replaceAll('\r\n','\n');
      if(!text.includes('\nType = Rar5\n'))return text;
      const [header,body]=text.split('\n----------\n'),records=body.split('\n\n');
      [records[first],records[second]]=[records[second],records[first]];
      changed=true;
      return header+'\n----------\n'+records.join('\n\n');
    });
    await assert.rejects(withReviewedArchive212(source,expected,pins(),assert.fail),/TRACKED_PAYLOAD_MANIFEST_MISMATCH/);
    assert.ok(changed);
  });
}

for (const format of ['zip','rar5']){
  test(format+' rejects an unreviewed directory without reviewed members',stock,async t=>{
    const name='unrelated';
    const bytes=format==='zip'?storedZip([...parts.map(f=>[f.path,f.data]),[name+'/',Buffer.alloc(0)]])
      :Buffer.concat([rar5().subarray(0,-rar5Header(5,0,0).length),
        rar5Header(2,2,0,1,0,16,0,0,name.length,Buffer.from(name)),rar5Header(5,0,0)]);
    const {source,expected}=await fixture(t,format,bytes);
    await assert.rejects(withReviewedArchive212(source,expected,pins(),assert.fail),/TRACKED_PAYLOAD_MANIFEST_MISMATCH/);
  });
}
