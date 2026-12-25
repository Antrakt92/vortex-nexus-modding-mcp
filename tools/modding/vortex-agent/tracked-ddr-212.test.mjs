import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {applyExact,rendererStrictJSON} from './native-patch-test-fixture.mjs';
import {isTrackedOwnerLaunchable} from './tracked-owner-start.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sha=data=>createHash('sha256').update(data).digest('hex');
const dir='./native-patches/vortex-2.12.0/';
const pins=JSON.parse(read(dir+'ddr.json'));
const row={
  "format": "zip",
  "selection": {
    "nexusModId": 27210,
    "nexusFileId": 191569,
    "version": "1.0.2",
    "size": 184392,
    "md5": "8c98f3cced7b8537246408a45f35c5cc"
  },
  "archiveSHA256": "522e3460e43cf1be3dfd9abbddadc29abaa3f5f89ab34790198b8dcaf058f410",
  "files": [
    {
      "path": "red4ext/plugins/DDR/DrawDistanceReImagined.dll",
      "bytes": 360960,
      "sha256": "ee24b09af862eacf3d2d901789066f33719ce3755c9e726238f39d1c44300ea7"
    },
    {
      "path": "red4ext/plugins/DDR/scripts/DrawDistanceReImagined.reds",
      "bytes": 29196,
      "sha256": "8e06670b1b232369d072f8fff2861b7a4ef20c2657a07771bf6b5352c1a04b1f"
    }
  ],
  "collectionInstallSpec": {
    "patches": {
      "red4ext/plugins/DDR/scripts/DrawDistanceReImagined.reds": "9C175463"
    },
    "fileList": [
      {
        "path": "red4ext/plugins/DDR/DrawDistanceReImagined.dll",
        "md5": "8c3e10f47f1b4c2e6dfd52b4b0659099"
      },
      {
        "path": "red4ext/plugins/DDR/scripts/DrawDistanceReImagined.reds",
        "md5": "f06f94b0603beac5da3f1eee993a2a13"
      }
    ]
  }
};
const plan={appVersion:'2.12.0',gameId:'cyberpunk2077',schema:'tracked-owner-patched-launch/1',
  patchedPayloadFile:path.resolve('PATCHED-PAYLOAD.json'),patchedPayloadSHA256:'a'.repeat(64),
  exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
  appAsarSHA256:pins.candidateAsarSHA256,rows:[row]};

test('separate DDR renderer admits exactly one reviewed patched ZIP',()=>{
  assert.equal(isTrackedOwnerLaunchable(plan),true);
  for(const delta of [{rows:[]},{rows:[row,row]},{appVersion:'2.11.0',exeSHA256:'c'.repeat(64)},
    {schema:'tracked-owner-launch/1',rows:[{format:'zip'}]},
    {appAsarSHA256:JSON.parse(read(dir+'startup.json')).candidateAsarSHA256},
    {patchedPayloadFile:'other'},{patchedPayloadSHA256:null}]){
    assert.equal(isTrackedOwnerLaunchable({...plan,...delta}),false);
  }
  for(const mutate of [r=>r.selection.nexusFileId++,r=>r.selection.version='other',
    r=>r.files[1].sha256='a'.repeat(64),r=>r.collectionInstallSpec.fileList.pop(),
    r=>r.collectionInstallSpec.patches={},r=>r.format='rar5',r=>r.archiveSHA256='b'.repeat(64)]){
    const changed=structuredClone(row);mutate(changed);
    assert.equal(isTrackedOwnerLaunchable({...plan,rows:[changed]}),false);
  }
});

const repo=process.env.VORTEX_212_SOURCE_REPO;
test('exact DDR renderer closure matches reviewed startup and stock sources',{skip:!repo},()=>{
  const base=JSON.parse(read(dir+'tracked-owner-plain.json'));
  const startup=JSON.parse(read(dir+'startup.json'));
  const apply=(source,p,file)=>{
    const diff=read('./native-patches/'+p.patch);
    assert.equal(sha(diff),p.patchSHA256);
    return applyExact(source,diff.replace(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/gm,
      (_,a,b,c,d)=>'@@ -'+(+a+p.offset)+','+b+' +'+(+c+p.offset)+','+d+' @@'),file);
  };
  for(const p of pins.files){
    const file=p.path;
    let src=file.endsWith('.ts')||file.endsWith('.tsx')
      ?execFileSync('git',['-C',repo,'show',base.upstreamCommit+':'+file],{encoding:'utf8'})
      :read('./'+(file.endsWith('/tracked-startup.mjs')?dir:'')+path.basename(file));
    if(file==='src/renderer/src/strict-json.cjs')src=rendererStrictJSON(src);
    const first=base.files.find(x=>x.upstreamPath===file);
    if(first?.patch)src=apply(src,{...first,patch:'vortex-2.11.0/'+first.patch},file);
    if(startup.files[file]?.before){
      const diff=read(dir+'startup.patch').split(/(?=^--- a\/)/m).find(x=>x.startsWith('--- a/'+file+'\n'));
      src=applyExact(src,diff,file);
    }
    if(p.before)assert.equal(sha(src),p.before,file);
    if(p.patch)src=apply(src,p,file);
    assert.equal(sha(src),p.after,file);
    if(file.endsWith('/tracked-owner-host.mjs')){
      const ngHost=src.replaceAll('tracked-ddr','tracked-ng').replaceAll('isPatchedDDR212','isPatchedNG212');
      assert.equal(sha(ngHost),'d96e939cf6e324a3b091fa6e065cfcc6e31f56c8b608480f0503f0edda229118');
    }
  }
});
