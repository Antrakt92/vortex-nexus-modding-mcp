import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {applyExact} from './native-patch-test-fixture.mjs';
import {createTrackedStartupGuard} from './native-patches/vortex-2.12.0/tracked-startup.mjs';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
const read=f=>fs.readFileSync(new URL('./native-patches/vortex-2.12.0/'+f,import.meta.url),'utf8');
const sha=x=>createHash('sha256').update(x).digest('hex');
const rev=JSON.parse(read('./startup.json'));
const profile={id:'primary',gameId:'cyberpunk2077'};
const plan=()=>({profileId:profile.id,gameId:profile.gameId,stage:path.resolve('fake-stage'),deadline:Date.now()+1500});
test('startup patch and local renderer modules match the review without upstream access',()=>{
  assert.equal(sha(read('startup.patch')),rev.patchSHA256);
  assert.equal(sha(read('tracked-startup.mjs')),rev.files['src/renderer/src/tracked-startup.mjs'].after);
  const host=fs.readFileSync(new URL('./tracked-owner-host.mjs',import.meta.url));
  assert.equal(sha(host),rev.files['src/renderer/src/tracked-owner-host.mjs'].before);
});
const repo=process.env.VORTEX_212_SOURCE_REPO;
test('all startup patches replay exactly on pinned inputs',{skip:!repo},()=>{
 const diff=read('startup.patch');assert.equal(sha(diff),rev.patchSHA256);
 const patches=diff.split(/(?=^--- a\/)/m);
 for(const [name,row] of Object.entries(rev.files)){
   if(!row.before){assert.equal(sha(read('tracked-startup.mjs')),row.after);continue;}
   const source=name.endsWith('/tracked-owner-host.mjs')
     ? fs.readFileSync(new URL('./tracked-owner-host.mjs',import.meta.url),'utf8')
     : execFileSync('git',['-C',repo,'show',rev.upstream+':'+name],{encoding:'utf8'});
   assert.equal(sha(source),row.before);
   const patch=patches.find(x=>x.startsWith('--- a/'+name+'\n'));
   assert.equal(sha(applyExact(source,patch,name)),row.after);
 }
});
test('startup and unrelated health checks cannot publish ready before native refresh',async()=>{
 const p=plan(),g=createTrackedStartupGuard();
 let ready=false;
 const run=g.wait(p).then(()=>{g.check(p);ready=true});
 await delay(55);assert.equal(ready,false);
 g.begin(profile,p.gameId);
 await delay(55);assert.equal(ready,false);
 g.finish(p.stage);await run;assert.equal(ready,true);
 g.invalidate();assert.throws(()=>g.check(p),/UNVERIFIED/);
});
test('late subscriber sees same completed activation',async()=>{
 const p=plan(),g=createTrackedStartupGuard();g.begin(profile,p.gameId);g.finish(p.stage);await g.wait(p);
});
for (const reason of ['wrong-game','wrong-profile','stage-drift','overlap','changed-disk','duplicate','no-activation','timeout']) {
 test('fail closed '+reason,async()=>{
  const p=plan(),g=createTrackedStartupGuard();
  if(reason!=='no-activation')g.begin(reason==='wrong-profile'?{...profile,id:'other'}:profile,reason==='wrong-game'?'other':p.gameId);
  if(reason==='overlap')g.begin(profile,p.gameId);
  if(reason==='changed-disk')g.invalidate();
  if(reason!=='timeout')g.finish(reason==='stage-drift'?p.stage+'-other':p.stage);
  if(reason==='duplicate')g.finish(p.stage);
  if(reason==='timeout')p.deadline=Date.now()+1;
  await assert.rejects(g.wait(p),/TRACKED_STARTUP_REFRESH/);
 });
}
