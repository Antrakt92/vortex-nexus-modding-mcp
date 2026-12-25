import {vint,rar5Header,storedRar5} from './stored-rar5-test-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { crc32 } from 'node:zlib';

const decoderDirectory = process.env.VORTEX_TRACKED_211_FIXTURE_DIRECTORY
  ?? process.env.VORTEX_TRACKED_RAR_DECODER_DIRECTORY;
const stockDecoder = {
  '7z.exe': '417b71232deb91a595f38e7044a366286440e6dac588828bc4d0286882ac5096',
  '7z.dll': 'bbd705e3b58ca7677c1e9e67473f166a6712da034dcb567d571fbb67507a443f',
};
async function verifyDecoder(){
  assert.ok(path.isAbsolute(decoderDirectory));
  for (const [name, expected] of Object.entries(stockDecoder)) {
    const file = path.join(decoderDirectory, name);
    assert.ok((await fs.lstat(file)).isFile());
    assert.equal(createHash('sha256').update(await fs.readFile(file)).digest('hex'), expected, name);
  }
}

// Only this fixture import uses the pinned historical decoder directory.
// Retain the production hash and ordinary-file checks inside prepareDecoder.
async function historicalPayload(){
  await verifyDecoder();
  const url=new URL('./tracked-native-payload.mjs?fixture-211',import.meta.url);
  const marker="const stock = 'C:/Program Files/Vortex/resources/app.asar.unpacked/node_modules/7z-bin/win32';";
  const code=await fs.readFile(url,'utf8');
  assert.equal(code.split(marker).length,2);
  const source=code.replace(marker,()=>'const stock = '+JSON.stringify(decoderDirectory)+';');
  const hooks=registerHooks({load(name,context,next){
    return name===url.href ? {format:'module',source,shortCircuit:true} : next(name,context);
  }});
  try {return await import(url.href);} finally {hooks.deregister();}
}

const member = 'r6/scripts/tracked_rar_fixture.reds';
const contents = Buffer.from('// Synthetic archive fixture for Vortex MCP tests.\n');

const transferScript = `
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('owned_transfer', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
request = json.load(sys.stdin)
source = Path(request['source'])
parent = Path(request['parent'])

def identity(directory):
    observed = directory.stat()
    return {'schema': module.IDENTITY_SCHEMA, 'volumeSerialNumber': str(observed.st_dev),
            'fileId': str(observed.st_ino)}

lease = module.OwnedFileTransfer(str(source), identity(source), str(parent), identity(parent), 'owned')
try:
    lease.acquire()
    for row in request['files']:
        lease.transfer(row['sourceRelative'], row['path'], row['bytes'], row['sha256'])
    result = lease.destination_observation()
finally:
    lease.close()
print(json.dumps(result))
`;

function rarHeader(type, flags, body = Buffer.alloc(0)) {
  const header = Buffer.alloc(7 + body.length);
  header[2] = type;
  header.writeUInt16LE(flags, 3);
  header.writeUInt16LE(header.length, 5);
  body.copy(header, 7);
  header.writeUInt16LE(crc32(header.subarray(2)) & 0xffff, 0);
  return header;
}

function storedRarFixture() {
  const marker = Buffer.from('526172211a0700', 'hex');
  const archiveHeader = rarHeader(0x73, 0, Buffer.alloc(6));
  const name = Buffer.from(member, 'ascii');
  const file = Buffer.alloc(25 + name.length);
  file.writeUInt32LE(contents.length, 0); // Packed size (also LONG_BLOCK add size).
  file.writeUInt32LE(contents.length, 4);
  file[8] = 2; // Windows host OS.
  file.writeUInt32LE(crc32(contents), 9);
  file.writeUInt32LE(0x00210000, 13); // DOS date 1980-01-01.
  file[17] = 20;
  file[18] = 0x30; // Stored, without encryption or compression.
  file.writeUInt16LE(name.length, 19);
  file.writeUInt32LE(0x20, 21); // Ordinary file with the Windows archive attribute.
  name.copy(file, 25);
  const fileHeader = rarHeader(0x74, 0x8000, file);
  const contentOffset = marker.length + archiveHeader.length + fileHeader.length;
  return {
    bytes: Buffer.concat([marker, archiveHeader, fileHeader, contents, rarHeader(0x7b, 0)]),
    contentOffset,
  };
}

test('pinned Vortex 2.11 Windows decoder lists, tests and extracts a stored RAR fixture', {
  skip: process.platform !== 'win32' || !decoderDirectory
    ? 'requires VORTEX_TRACKED_RAR_DECODER_DIRECTORY pointing to the pinned Windows decoder'
    : false,
}, async t => {
  await verifyDecoder();
  const exe = path.join(decoderDirectory, '7z.exe');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vortex-tracked-rar-'));
  const archive = path.join(directory, 'owned-fixture.rar');
  const corrupt = path.join(directory, 'corrupt-fixture.rar');
  const truncated = path.join(directory, 'truncated-fixture.rar');
  t.after(async () => {
    for (const file of [archive, corrupt, truncated]) {
      await fs.unlink(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await fs.rmdir(directory);
  });
  const { bytes, contentOffset } = storedRarFixture();
  await fs.writeFile(archive, bytes, { flag: 'wx' });
  const options = { timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024, cwd: directory };
  const run = (command, switches, file, entry = []) =>
    execFileSync(exe, [command, '-bd', ...switches, '--', file, ...entry], options);
  const listing = run('l', ['-slt'], archive).toString('utf8').replaceAll('\r\n', '\n');
  assert.match(listing, /^Type = Rar$/m);
  assert.ok(listing.replaceAll('\\', '/').includes('Path = ' + member + '\n'));
  assert.match(listing, /^Encrypted = -$/m);
  run('t', [], archive);
  assert.deepEqual(run('x', ['-so'], archive, [member]), contents);

  const badCrc = Buffer.from(bytes);
  badCrc[contentOffset] ^= 0x01;
  await fs.writeFile(corrupt, badCrc, { flag: 'wx' });
  await fs.writeFile(truncated, bytes.subarray(0, contentOffset + 1), { flag: 'wx' });
  for (const bad of [corrupt, truncated]) {
    const result = spawnSync(exe, ['t', '-bd', '--', bad], { ...options, stdio: 'ignore' });
    assert.ifError(result.error);
    assert.notEqual(result.status, null);
    assert.notEqual(result.status, 0);
  }
});

test('pinned RAR5 decoder verifies a BLAKE2sp-only member with no CRC', {
  skip: process.platform !== 'win32' || !decoderDirectory,
}, async t=>{
  const {proveTrackedNativePayload}=await historicalPayload();
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'vortex-tracked-blake-'));
  const file=path.join(cwd,'blake.rar');
  t.after(async()=>{
    await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await fs.rmdir(cwd);
  });
  const name=Buffer.from('blake.txt');
  const data=Buffer.from('synthetic RAR5 checksum fixture');
  // BLAKE2sp digest independently generated using WinRAR's -htb option.
  const checksum=Buffer.from('a44690086698c85264cb68036b6eea585a60ed7e0622801f0fd8e4e40b11de65','hex');
  const archive=hash=>{
    const extra=Buffer.concat([vint(34),vint(2),vint(0),hash]);
    return Buffer.concat([Buffer.from('526172211a070100','hex'),rar5Header(1,0,0),
      rar5Header(2,3,extra.length,data.length,0,data.length,32,0,0,name.length,name,extra),
      data,rar5Header(5,0,0)]);
  };
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const manifest=[{path:name.toString(),bytes:data.length,sha256:sha(data)}];
  const run=bytes=>proveTrackedNativePayload(file,{format:'rar5',bytes:bytes.length,sha256:sha(bytes)},manifest);
  const good=archive(checksum);
  await fs.writeFile(file,good,{flag:'wx'});
  const proof=await run(good);
  assert.deepEqual(proof.files,[{...manifest[0],crc32:null}]);
  const bad=archive(Buffer.alloc(32));
  await fs.writeFile(file,bad);
  await assert.rejects(run(bad),/TRACKED_PAYLOAD_NATIVE_DECODER_FAILED/);
});

test('payload proof invokes the pinned decoder for ZIP, 7z, RAR4 and RAR5 with independent per-file hashes', {
  skip: process.platform !== 'win32' || !decoderDirectory
    ? 'requires VORTEX_TRACKED_RAR_DECODER_DIRECTORY pointing to the pinned Windows decoder'
    : false,
}, async t=>{
  const {proveTrackedNativePayload,withTrackedNativePayload}=await historicalPayload();
  const exe=path.join(decoderDirectory,'7z.exe');
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'vortex-tracked-manifest-'));
  const cleanup=[];
  const cleanupDirectories=[];
  t.after(async()=>{
    for(const file of cleanup) await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
    for(const dir of cleanupDirectories) await fs.rmdir(dir).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await fs.rmdir(cwd);
  });
  const sha=data=>createHash('sha256').update(data).digest('hex');
  const files=[
    {path:'a.txt',data:Buffer.from('first reviewed member')},
    {path:'b.txt',data:Buffer.alloc(0)},
    {path:'c.txt',data:Buffer.from('last member has a distinct size')},
  ];
  for (const entry of files) {
    const file=path.join(cwd,entry.path);
    cleanup.push(file);
    await fs.writeFile(file,entry.data,{flag:'wx'});
  }
  for(const [extension,format] of [['zip','zip'],['7z','7z'],['rar','rar4'],['rar','rar5']]){
    const file=path.join(cwd,format+'.'+extension);
    cleanup.push(file);
    const entries=format==='rar4' ? [{path:member,data:contents}] : files;
    const manifest=entries.map(({path,data})=>({path,bytes:data.length,sha256:sha(data)}));
    if(format==='rar4')await fs.writeFile(file,storedRarFixture().bytes,{flag:'wx'});
    else if(format==='rar5')await fs.writeFile(file,storedRar5(entries),{flag:'wx'});
    else execFileSync(exe,['a','-t'+format,'-bd','--',file,...entries.map(e=>e.path)],
      {cwd,timeout:5000,windowsHide:true,maxBuffer:64*1024});
    const archive=await fs.readFile(file);
    const pins={format,bytes:archive.length,sha256:sha(archive)};
    const proof=await proveTrackedNativePayload(file,pins,manifest);
    assert.equal(proof.archivePayloadVerified,true);
    assert.equal(proof.nativeInstallVerified,false);
    assert.deepEqual(proof.files.map(({path,bytes,sha256})=>({path,bytes,sha256})),manifest);
    let privateRoot;
    await withTrackedNativePayload(file,pins,manifest,async ({proof:handoff,sourceRoot,files:ready})=>{
      privateRoot=sourceRoot;
      assert.deepEqual(handoff,proof);
      assert.equal(ready.length,entries.length);
      for (const [index,entry] of ready.entries()) {
        assert.equal(entry.sourceRelative,'member-'+String(index).padStart(4,'0'));
        const expected=entries.find(candidate=>candidate.path===entry.path);
        assert.deepEqual(await fs.readFile(path.join(sourceRoot,entry.sourceRelative)),expected.data);
      }
    });
    await assert.rejects(fs.stat(privateRoot),{code:'ENOENT'});
    if(format==='rar4'){
      const owner=path.join(cwd,'owned',...member.split('/'));
      cleanup.push(owner);
      cleanupDirectories.push(...['owned/r6/scripts','owned/r6','owned'].map(name=>path.join(cwd,name)));
      await withTrackedNativePayload(file,pins,manifest,async ({sourceRoot,files:ready})=>{
        const request=JSON.stringify({source:sourceRoot,parent:cwd,files:ready});
        const helper=fileURLToPath(new URL('./owned-file-transfer.py',import.meta.url));
        const transfer=()=>execFileSync(process.env.VORTEX_TRACKED_TRANSFER_PYTHON ?? 'python',
          ['-B','-c',transferScript,helper],{input:request,windowsHide:true,timeout:10000,stdio:['pipe','pipe','pipe']});
        const observation=JSON.parse(transfer());
        assert.equal(observation.directoryIdentity.schema,'win-file-id128/1');
        assert.deepEqual(await fs.readFile(owner),contents);
        assert.throws(transfer);
        assert.deepEqual(await fs.readFile(owner),contents);
      });
      await assert.rejects(withTrackedNativePayload(file,pins,[{...manifest[0],sha256:'0'.repeat(64)}],
        ()=>assert.fail('Unverified bytes reached the consumer')),
        /TRACKED_PAYLOAD_MEMBER_BYTES_MISMATCH/);
      const wrong=Buffer.from(archive);
      wrong[storedRarFixture().contentOffset]^=1;
      const corrupt=path.join(cwd,'changed-content.rar');
      cleanup.push(corrupt);
      await fs.writeFile(corrupt,wrong,{flag:'wx'});
      await assert.rejects(proveTrackedNativePayload(corrupt,{...pins,sha256:sha(wrong)},manifest),
        /TRACKED_PAYLOAD_(?:MEMBER_BYTES_MISMATCH|NATIVE_DECODER_FAILED)/);
    }
  }
});

test('pinned ZIP decoder proves FAT entries with external permission bits', {
  skip: process.platform !== 'win32' || !decoderDirectory,
}, async t=>{
  const {proveTrackedNativePayload,admittedTrackedDecoder}=await historicalPayload();
  const pin=async name=>createHash('sha256').update(await fs.readFile(path.join(decoderDirectory,name))).digest('hex');
  assert.ok(path.isAbsolute(decoderDirectory));
  assert.ok(admittedTrackedDecoder('zip',await pin('7z.exe'),await pin('7z.dll')));
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'vortex-tracked-zip-fat-'));
  const archive=path.join(cwd,'fat.zip');
  t.after(async()=>{
    await fs.unlink(archive).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await fs.rmdir(cwd);
  });
  const generate = `
from sys import argv
from zipfile import ZipFile, ZipInfo

with ZipFile(argv[1], 'x') as output:
    directory = ZipInfo('r6/')
    directory.create_system = 0
    directory.external_attr = 0x41ff0010
    output.writestr(directory, b'')
    member = ZipInfo('r6/fat.reds')
    member.create_system = 0
    member.external_attr = 0x81b60000
    output.writestr(member, b'owned FAT fixture')
    permission_only = ZipInfo('r6/permissions.reds')
    permission_only.create_system = 0
    output.writestr(permission_only, b'owned FAT fixture')
    ordinary = ZipInfo('r6/regular.reds')
    ordinary.create_system = 0
    ordinary.external_attr = 0o644 << 16
    output.writestr(ordinary, b'owned FAT fixture', compress_type=8)
    unindexed = ZipInfo('r6/unindexed.archive')
    unindexed.create_system = 0
    unindexed.external_attr = 0x2020
    output.writestr(unindexed, b'owned FAT fixture')
`;
  execFileSync(process.env.VORTEX_TRACKED_TRANSFER_PYTHON ?? 'python',
    ['-c',generate,archive],{windowsHide:true,timeout:10000});
  const sha=data=>createHash('sha256').update(data).digest('hex');
  const bytes=await fs.readFile(archive);
  const expected={format:'zip',bytes:bytes.length,sha256:sha(bytes)};
  const data=Buffer.from('owned FAT fixture');
  const members=['r6/fat.reds','r6/permissions.reds','r6/regular.reds','r6/unindexed.archive'].map(path=>({path,bytes:data.length,sha256:sha(data)}));
  const listing=execFileSync(path.join(decoderDirectory,'7z.exe'),
    ['l','-slt','-bd','--',archive],{cwd,windowsHide:true,timeout:5000}).toString().replaceAll('\r\n','\n');
  assert.match(listing,/^Attributes = AI$/m);
  assert.match(listing,/^Attributes =  01A40000$/m);
  assert.match(listing,/^Attributes = XU 81A40000$/m);
  assert.match(listing,/^Attributes = DvXPUM 41A40000$/m);
  assert.match(listing,/^Attributes =  01800000$/m);
  const proof=await proveTrackedNativePayload(archive,expected,members);
  assert.deepEqual(proof.files,members.map(member=>({...member,crc32:crc32(data).toString(16).padStart(8,'0')})));
  const {parseTrackedPayloadListing}=await import('./tracked-native-payload.mjs');
  const approved=new Map(members.map(member=>[member.path,member]));
  for (const [before,after] of [
    ['XU 81A40000','vXPUMB 81A40000'],
    ['XU 81A40000','XU A1FF0000'],
    [' 01800000',' 01800400'],
    [' 01A40000',' 01A40400'],
    ['Host OS = FAT','Host OS = Unix'],
    ['Path = r6\\fat.reds\nFolder = -','Path = r6\\fat.reds\nFolder = +'],
    ['Attributes = XU 81A40000\nEncrypted = -','Attributes = XU 81A40000\nEncrypted = +'],
  ]) {
    assert.ok(listing.includes(before),before);
    const modified=listing.replace(before,after);
    assert.throws(()=>parseTrackedPayloadListing(modified,'zip',expected.bytes,approved),
      /TRACKED_PAYLOAD_ENTRY_REFUSED/);
  }
});

for(const label of ['AI',' 01A40000']) test('exact '+label+' is specific to ordinary FAT ZIP files', async()=>{
  const {parseTrackedPayloadListing}=await import('./tracked-native-payload.mjs');
  const reviewed=new Map([['a.txt',{bytes:1,sha256:'b'.repeat(64)}]]);
  const listing='--\nType = zip\nPhysical Size = 99\n----------\nPath = a.txt\nFolder = -\n'
    +'Size = 1\nAttributes = '+label+'\nHost OS = FAT\nEncrypted = -\nCRC = D3D99E8B\n';
  const parse=(text,format='zip')=>parseTrackedPayloadListing('header\n'+text,format,99,reviewed);
  assert.equal(parse(listing).files.length,1);
  for(const [from,to] of [['Folder = -','Folder = +'],['Folder = -\n',''],['FAT','Unix'],
    [label,'IA'],[label,label.trim()+'L'],[label,' '+label],[label,' 01A40400'],[label,' A1A40000'],
    ['Encrypted = -','Encrypted = +'],[label,label+'\nSymbolic Link = target'],[label,label+'\nHard Link = target']]){
    assert.throws(()=>parse(listing.replace(from,to)),/TRACKED_PAYLOAD_ENTRY_REFUSED/);
  }
  assert.throws(()=>parse(listing.replace('Type = zip','Type = Rar5'),'rar5'),/TRACKED_PAYLOAD_ENTRY_REFUSED/);
});

test('listing proof refuses extra members, aliases, split/encrypted entries and installer scripts',async()=>{
  const {parseTrackedPayloadListing}=await import('./tracked-native-payload.mjs');
  const approved=new Map([['a.txt',{bytes:1,sha256:'b'.repeat(64)}]]);
  const row=(name='a.txt',extras='')=>
    'Path = '+name+'\nSize = 1\nAttributes = A\nEncrypted = -\nCRC = D3D99E8B\n'+extras;
  const parse=(rows,header='')=>parseTrackedPayloadListing(
    '7-Zip\n\n--\nPath = fixture.rar\nType = Rar\nPhysical Size = 145\n'+header+'\n----------\n'+rows,
    'rar4',145,approved);
  assert.equal(parse(row()).files[0].path,'a.txt');
  for(const entry of [
    row('../a.txt'),row('a.txt','Symbolic Link = elsewhere'),
    row('a.txt','Volume Index = 2'),row('a.txt','Split After = +'),
    row('a.txt').replace('Encrypted = -','Encrypted = +'),row('fomod/ModuleConfig.xml'),
    row('r6/__folder_managed_by_vortex'),row('SHORT~1/a.txt'),row('r6/é.txt'),
    row()+'\n'+row('A.txt'),row()+'\n'+row('b.txt'),
  ])assert.throws(()=>parse(entry),/^Error: TRACKED_PAYLOAD_/);
  assert.throws(()=>parse(row(),'Multivolume = +\n'),/TRACKED_PAYLOAD_CONTAINER_REFUSED/);
});
