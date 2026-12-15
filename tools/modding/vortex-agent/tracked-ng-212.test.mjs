import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {isTrackedOwnerLaunchable} from './tracked-owner-start.mjs';

test('NG+ renderer matches the reviewed inline build and admits only the pinned patched row',()=>{
  // The qualified webpack input inlined both lists using Python json.dumps spacing.
  const source=readFileSync(new URL('./tracked-ng-212.mjs',import.meta.url),'utf8');
  const [guard,data]=source.split('\nconst files=');
  const [files,spec]=data.trim().slice(0,-1).split(';\nconst spec=').map(value=>JSON.parse(value));
  const inline=value=>JSON.stringify(value).replaceAll('":','": ').replaceAll(',',', ');
  const built=guard.replace('row.files,files','row.files,'+inline(files))
    .replace('row.collectionInstallSpec,spec','row.collectionInstallSpec,'+inline(spec));
  assert.equal(createHash('sha256').update(built).digest('hex'),
    'e6b1311a40c7cf210198cff3aa612a89095c96251263d9dcf6865434c0b5addb');
  assert.equal(files.length,42);
  assert.equal(spec.fileList.length,42);
  const row={format:'zip',files,collectionInstallSpec:spec,
    selection:{nexusModId:15043,nexusFileId:191786,version:'1.5.0',size:4446116,md5:'34d54e6e9d200af4b61e3f8ac87a29c8'},
    archiveSHA256:'7444ca60764f5841fcd748339a0a3b4bdcdd4cd41da4f07ac1bbbc1f41d9a3f0'};
  const plan={appVersion:'2.12.0',schema:'tracked-owner-patched-launch/1',gameId:'cyberpunk2077',
    exeSHA256:'835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae',
    appAsarSHA256:'b523c58c151ecb3cee1790787b851a9a357c1e3daa6d7af7998d67af4b63a4c5',
    patchedPayloadFile:path.resolve('PATCHED-PAYLOAD.json'),
    patchedPayloadSHA256:'dc8d9737bc8e988ecd7b7f997c2c13e6c6e433b5d349c20307e643ea5a0cf6b1',rows:[row]};
  assert(isTrackedOwnerLaunchable(plan));
  for(const change of [p=>p.appVersion='2.11.0',p=>p.exeSHA256='0'.repeat(64),p=>p.rows.push(row),
    p=>p.schema='tracked-owner-launch/1',p=>p.rows[0].selection.nexusFileId++,
    p=>p.rows[0].collectionInstallSpec.patches={},p=>p.rows[0].collectionInstallSpec.fileList.pop(),
    p=>p.rows[0].files[6].sha256='0'.repeat(64),p=>p.patchedPayloadSHA256='1'.repeat(64)]){
    const changed=structuredClone(plan);
    change(changed);
    assert.equal(isTrackedOwnerLaunchable(changed),false);
  }
});
