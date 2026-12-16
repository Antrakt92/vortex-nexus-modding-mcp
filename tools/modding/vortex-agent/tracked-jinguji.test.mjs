import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {applyExact} from './native-patch-test-fixture.mjs';
import {admittedTrackedDecoder,withTrackedOwnerArchive} from './tracked-native-payload.mjs';
import {isTrackedOwnerLaunchable,isTrackedOwnerCandidate} from './tracked-owner-start.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sha=data=>createHash('sha256').update(data).digest('hex');
const folder='./native-patches/vortex-2.12.0/';
const manifest=JSON.parse(read(folder+'jinguji.json'));
const row={
  format:'rar5',archiveSHA256:'41b0992ee6934c044ad66738121b864992a031dd75fe4f5077be4ce24125c135',
  selection:{nexusModId:8318,nexusFileId:139622,version:'2.11',size:17102,md5:'0dac2568f4fa3f3456f6b96bd0520332',
    fileName:'Jinguji Personal Shopping Service - Full Version-8318-2-11-1773521603.rar'},
  files:[
    {path:'archive/pc/mod/JingujiOnline.archive',bytes:20480,sha256:'cc3bb7c0c3869d0f3735feb1a15ae1e07b32ffa6d97582a3ee5bd77306f4d567'},
    {path:'r6/scripts/JingujiOnline-atelier-store.reds',bytes:10490,sha256:'c6b74b824ff973172252f5b8ed68977c0f77e9ae2bd8f80d4432868520ee7565'},
  ],
};
const plan={schema:'tracked-owner-launch/1',appVersion:'2.12.0',gameId:'cyberpunk2077',
  exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
  appAsarSHA256:manifest.candidateAsarSHA256,rows:[row]};
const exe='9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9';
const dll='bbd705e3b58ca7677c1e9e67473f166a6712da034dcb567d571fbb67507a443f';

test('2.12 Jinguji admits one exact reviewed archive and both members only',()=>{
  assert.equal(isTrackedOwnerLaunchable(plan),true);
  assert.equal(isTrackedOwnerLaunchable({...plan,rows:[{...row,files:[...row.files].reverse()}]}),true);
  for(const key of Object.keys(row.selection)) {
    assert.equal(isTrackedOwnerCandidate({...plan,rows:[{...row,selection:{...row.selection,[key]:null}}]}),false,key);
  }
  for(const change of [{format:'zip'},{format:'rar4'},{archiveSHA256:'a'.repeat(64)},{collectionInstallSpec:{}},
    {files:[]},{files:[null,null]},{files:[...row.files,row.files[0]]},{files:[row.files[1],row.files[1]]},
    ...['bytes','sha256','path'].map(key=>({files:[row.files[0],{...row.files[1],[key]:0}]}))]){
    assert.equal(isTrackedOwnerCandidate({...plan,rows:[{...row,...change}]}),false);
  }
});

test('2.12 Jinguji rejects mismatched renderer, fixture, extras and patched schemes',()=>{
  for(const change of [{appVersion:'2.11.0'},{gameId:'other'},{exeSHA256:'a'.repeat(64)},
    {schema:'tracked-owner-patched-launch/1'},{patchedPayloadFile:''},{patchedPayloadSHA256:''},
    {rows:[row,row]},{rows:[{format:'zip'},row]},{rows:[{format:'zip'}]},{rows:[]},{rows:[null]},
    {appAsarSHA256:'31bb9dc6ff981605d12baf0c0b1f136e7a5995248be503f2dca656b9bc6ba35e'},
    ...['startup.json','tracked-owner-plain.json','ddr.json'].map(f=>({appAsarSHA256:JSON.parse(read(folder+f)).candidateAsarSHA256}))]){
    assert.equal(isTrackedOwnerCandidate({...plan,...change}),false,JSON.stringify(change));
  }
});

test('2.12 RAR5 decoder eligibility requires both pinned binaries and original digest',()=>{
  assert.equal(admittedTrackedDecoder('rar5',exe,dll,row.archiveSHA256),true);
  for(const args of [['rar4',exe,dll,row.archiveSHA256],['rar5',exe,dll],['rar5',exe,dll,exe],
    ['rar5',exe,exe,row.archiveSHA256],['rar5',dll,dll,row.archiveSHA256]]){
    assert.equal(admittedTrackedDecoder(...args),false);
  }
});

test('Jinguji renderer is exactly the reviewed startup variant with only the host patch applied',()=>{
  const base=JSON.parse(read(folder+'startup.json'));
  const name='src/renderer/src/tracked-owner-host.mjs';
  const original=read('./tracked-owner-host.mjs');
  const diff=read(folder+'startup.patch').split(/(?=^--- a\/)/m).find(x=>x.startsWith('--- a/'+name+'\n'));
  const startup=applyExact(original,diff,name);
  assert.equal(sha(startup),base.files[name].after);
  const patch=read(folder+manifest.patch);
  assert.equal(sha(patch),manifest.patchSHA256);
  assert.equal(sha(startup),manifest.before);
  assert.equal(sha(applyExact(startup,patch,name)),manifest.after);
  assert.equal(manifest.rendererEntrySHA256,JSON.parse(read(folder+'tracked-owner-plain.json')).files.find(f=>f.upstreamPath.endsWith('/renderer.tsx')).outputSHA256);
});

const fixture=process.env.VORTEX_JINGUJI_RAR5_FIXTURE;
test('decode both members of the isolated Jinguji original using the stock decoder',{skip:!fixture},async()=>{
  await withTrackedOwnerArchive(fixture,plan.appVersion,row,async payload=>{
    assert.equal(payload.proof.decoderSHA256,exe);
    assert.equal(payload.proof.archivePayloadVerified,true);
    assert.deepEqual(payload.files.map(({path,bytes,sha256})=>({path,bytes,sha256})),row.files);
  });
});
