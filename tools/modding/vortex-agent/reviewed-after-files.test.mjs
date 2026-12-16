import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {prepareAfterFiles} from './reviewed-after-files.cjs';

const sha = data => createHash('sha256').update(data).digest('hex');
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'after-'));
  t.after(() => fs.rmSync(base,{recursive:true,force:true}));
  const gamePath = path.join(base,'game'), stagingPath = path.join(base,'stage');
  const conflictPath = 'r6/scripts/test.reds';
  const mods = ['old','new','other'].map(installationPath=>({installationPath,state:'installed'}));
  const paths = mods.map(({installationPath})=>{
    const file = path.join(stagingPath,installationPath,conflictPath);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,installationPath);
    return file;
  });
  const deployed = path.join(gamePath,conflictPath);
  fs.mkdirSync(path.dirname(deployed),{recursive:true});
  fs.linkSync(paths[0],deployed);
  const manifest = path.join(gamePath,'vortex.deployment.json');
  const data = {gameId:'cyberpunk2077',targetPath:gamePath,stagingPath,deploymentMethod:'hardlink_activator',
    files:[{relPath:'r6\\scripts\\test.reds',source:'old'}]};
  const save = ()=>fs.writeFileSync(manifest,JSON.stringify(data));
  save();
  const id = file => {
    const s = fs.statSync(file,{bigint:true});
    return [s.dev,s.ino].join(':');
  };
  const args = {gameId:data.gameId,gamePath,stagingPath,conflictPath,
    filesystemIds:{gamePath:id(gamePath),stagingPath:id(stagingPath)}};
  return {paths,args,mods,manifest,data,deployed,save,base,prepare:()=>prepareAfterFiles(args,...mods)};
}

test('proves winner by path, physical identity and bytes, and pins the same generation', async t=>{
  const f = setup(t), a = await f.prepare();
  assert.deepEqual(a.proof,{priorSHA256:sha('old'),ownerSHA256:sha('new'),targetSHA256:sha('other'),
    manifestSHA256:sha(JSON.stringify(f.data)),generationSHA256:(await f.prepare()).proof.generationSHA256});
  assert.match(a.proof.generationSHA256,/^[a-f0-9]{64}$/);
  a.verify();
});
for (const [label,change] of Object.entries({
  'root identity': f => f.args.filesystemIds.gamePath = '0:0',
  'absent target': f => fs.unlinkSync(f.paths[2]),
  'different target directory': f => f.mods[2].type='other',
  'candidate file excluded': f => f.mods[1].fileOverrides=[f.deployed],
  'prior file excluded': f => f.mods[0].fileOverrides=['unverified'],
  'stale owner': f => f.mods[0].state='installing',
  'folder traversal': f => f.mods[1].installationPath = 'new/../new',
  'target alias': f => f.mods[2].installationPath = 'new',
  'hidden additional hardlink': f => fs.linkSync(f.paths[1],path.join(f.base,'extra')),
  'copy instead of link': f => {fs.unlinkSync(f.deployed);fs.copyFileSync(f.paths[0],f.deployed);},
  'oversize conflict': f => fs.truncateSync(f.paths[2],64*1024*1024+1),
  'custom output': f => f.data.files[0].target = 'extra',
  'duplicate case': f => f.data.files.push({source:'old',relPath:f.args.conflictPath.toUpperCase()}),
  'wrong winner': f => f.data.files[0].source = 'other',
  'other manifest root': f => f.data.stagingPath = f.args.gamePath,
  'missing entry': f => f.data.files.length = 0,
  'invalid deployment method': f => f.data.deploymentMethod='copy',
  'traversal': f => f.args.conflictPath = '../test.reds',
  'backslash': f => f.args.conflictPath = f.data.files[0].relPath,
  'directory junction': f => {
    const dir = path.join(f.args.stagingPath,'new'), dest = path.join(f.base,'external');
    fs.renameSync(dir,dest);
    fs.symlinkSync(dest,dir,'junction');
  },
})) test('refuses '+label,async t=>{
  const f = setup(t);
  change(f); f.save();
  await assert.rejects(f.prepare(),/^Error: REVIEWED_AFTER_FILES_[A-Z_]+$/);
});
for (const which of ['manifest','deployed',0,1,2]) test('synchronous verification rejects replacement of '+which,async t=>{
  const f = setup(t), a = await f.prepare();
  const file = f.paths[which] ?? f[which];
  fs.renameSync(file,file+'.bak');
  fs.copyFileSync(file+'.bak',file);
  assert.throws(a.verify,/REVIEWED_AFTER_FILES_CHANGED/);
});
test('rejects repeated manifest keys',async t=>{
  const f = setup(t);
  fs.writeFileSync(f.manifest,'{"files":[],'+JSON.stringify(f.data).slice(1));
  await assert.rejects(f.prepare(),/REVIEWED_AFTER_FILES_UNVERIFIED/);
});
