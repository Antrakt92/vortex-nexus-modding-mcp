import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {applyExact} from './native-patch-test-fixture.mjs';
import {admittedTrackedDecoder} from './tracked-native-payload.mjs';
import {isTrackedOwnerCandidate} from './tracked-owner-start.mjs';

const read = file => readFileSync(new URL(file,import.meta.url),'utf8');
const sha = data => createHash('sha256').update(data).digest('hex');
const manifest = JSON.parse(read('./native-patches/vortex-2.12.0/tracked-owner-plain.json'));
const repo = process.env.VORTEX_212_SOURCE_REPO;

test('2.12 re-signed decoder admits ZIP only with the exact companion library',()=>{
  const exe='9a664d93966c888be7d4a3d585e9d71aee98afa70796188a6f4ee2d4457693a9';
  const dll='bbd705e3b58ca7677c1e9e67473f166a6712da034dcb567d571fbb67507a443f';
  assert.ok(admittedTrackedDecoder('zip',exe,dll));
  for (const fmt of ['rar4','rar5','7z',undefined]) assert.equal(admittedTrackedDecoder(fmt,exe,dll),false);
  assert.equal(admittedTrackedDecoder('zip',dll,dll),false);
  assert.equal(admittedTrackedDecoder('zip',exe,exe),false);
});

test('2.12 candidate binds the two renderer inputs and shared source pins',()=>{
  assert.ok(isTrackedOwnerCandidate({schema:'tracked-owner-launch/1',appVersion:'2.12.0',
    exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
    appAsarSHA256:manifest.candidateAsarSHA256,rows:[{format:'zip'}]}));
  for (const row of manifest.files) {
    if (row.patch) assert.equal(sha(read('./native-patches/vortex-2.11.0/'+row.patch)),row.patchSHA256);
    else assert.equal(sha(read('./'+row.upstreamPath.split('/').at(-1))),row.outputSHA256);
  }
});

test('apply reviewed hunks to the exact 2.12 tree without fuzzy matching',{skip:!repo},()=>{
  for (const row of manifest.files.filter(row=>row.patch)) {
    const source=execFileSync('git',['-C',repo,'show',manifest.upstreamCommit+':'+row.upstreamPath],{encoding:'utf8'});
    assert.equal(sha(source),row.inputSHA256);
    const diff=read('./native-patches/vortex-2.11.0/'+row.patch).replace(
      /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/gm,
      (_,a,b,c,d)=>'@@ -'+(+a+row.offset)+','+b+' +'+(+c+row.offset)+','+d+' @@');
    assert.equal(sha(applyExact(source,diff,row.upstreamPath)),row.outputSHA256);
  }
});
