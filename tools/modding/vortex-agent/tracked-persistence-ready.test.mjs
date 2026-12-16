import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import {initialLogIdentity,persistenceGuard} from './tracked-persistence-ready.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const scratch=fileURLToPath(new URL('../../../local-state/',import.meta.url));
const main={mainPid:134000,mainGeneration:'132525382240740000'};
const lines=[
  '2020-12-15T20:37:04.985Z [\x1b[32mINFO\x1b[39m] [MAIN] Vortex Version "2.12.0"',
  '2020-12-15T20:37:05.155Z [\x1b[34mDEBG\x1b[39m] [MAIN] initializing main persistence system ',
  '2020-12-15T20:37:05.162Z [\x1b[32mINFO\x1b[39m] [MAIN] Query system initialized {"queryCount":2}',
  '2020-12-15T20:37:05.292Z [\x1b[34mDEBG\x1b[39m] [MAIN] persistence setup complete ',
];
const text=lines.join('\r\n')+'\r\n';
async function sample(t){
  const root=fixtures.fixtureDirectory(t,scratch,'persistence-ready-');
  const file=path.join(root,'host-start.log');
  const writer=await fs.open(file,'wx');
  let hostLogIdentity;
  try {hostLogIdentity=await initialLogIdentity(file,writer);}
  finally {await writer.close();}
  const guard=(options={},ms=3000)=>persistenceGuard(root,{...main,hostLogIdentity,...options},Date.now()+ms);
  return {file,guard,root};
}

test('fresh 2.12 launch identity and append-only startup log survive repeated reads',async t=>{
  const {file,guard}=await sample(t);
  const check=guard();
  await fs.appendFile(file,text);
  const proof=await check();
  assert.equal(proof.sha256,hash(text));
  assert.equal(proof.persistenceVerified,false);
  assert.equal(proof.mainPid,main.mainPid);
  assert.equal(proof.queryReadyUTC,lines[2].slice(0,24));
  await fs.appendFile(file,'unrelated output\n');
  assert.equal((await check()).bytes,Buffer.byteLength(text+'unrelated output\n'));
  await fs.writeFile(file,text+'other unrelated output\n');
  await assert.rejects(check(),/LOG_CHANGED/);
});

test('hold on missing, stale, duplicate, malformed or failed Main readiness',async t=>{
  const {file,guard}=await sample(t);
  assert.throws(()=>guard({hostLogIdentity:undefined}),/LOG_BINDING/);
  await fs.appendFile(file,text);
  await assert.rejects(guard({mainGeneration:'132525382260740000'})(),/EVENT/);
  const existing=await fs.open(file,'r');
  try{await assert.rejects(initialLogIdentity(file,existing),/NOT_EMPTY/);}
  finally{await existing.close();}
  for(const [value,reason] of [
    [text.replace('2.12.0','2.11.0'),/EVENT/],
    [text.replace('queryCount":2','queryCount":\x1b[32m2\x1b[39m'),/EVENT/],
    [text.replace('\x1b[32mINFO','\x1b[34mINFO'),/EVENT/],
    [text.replace('queryCount":2','queryCount":0'),/EVENT/],
    [text+lines[2]+'\n',/EVENT/],
    [[lines[0],lines[2],lines[3]].join('\n')+'\n',/ORDER/],
    [text.replace(lines[2],lines[2].replace('[MAIN]','[RENDERER]')),/NOT_READY/],
    [text.slice(0,-2),/NOT_READY/],
    [text+'[MAIN] Vortex closing \n',/ERROR/],
    [text+'[MAIN] prefix [MAIN] Vortex closing \n',/EVENT/],
    [text+'\n'.repeat(65536),/LOG_LIMIT/],
    [text+'[MAIN] Failed to process persistence operations {}\n',/ERROR/],
    [text+'[MAIN] Failed to initialize query system {}\n',/ERROR/],
  ]){
    await fs.writeFile(file,value);
    await assert.rejects(guard({},reason.source==='NOT_READY'?95:3000)(),reason);
  }
  await fs.writeFile(file,text);
  const check=guard();
  await check();
  await fs.rename(file,path.join(path.dirname(file),'previous'));
  await fs.writeFile(file,text);
  await assert.rejects(check(),/LOG_CHANGED/);
});

test('bounded wait permits late query initialization but cancellation and hardlinks stop dispatch',async t=>{
  const {file,guard,root}=await sample(t);
  const check=guard();
  const late=lines[2].replace('05.162','05.362').replace(/\x1b\[\d+m/g,'');
  await fs.writeFile(file,[lines[0],lines[1],lines[3]].join('\n')+'\n');
  const controller=new AbortController();
  const aborted=check(controller.signal);
  controller.abort();
  await assert.rejects(aborted,{name:'AbortError'});
  const pending=check();
  await fs.appendFile(file,late+'\n');
  assert.equal((await pending).queryReadyUTC,late.slice(0,24));
  await fs.link(file,path.join(root,'alias'));
  await assert.rejects(check(),/LOG_FILE/);
});

test('a late Main write failure invalidates an already observed startup before sealing',async t=>{
  const {file,guard}=await sample(t);
  await fs.writeFile(file,text);
  const check=guard();
  await check();
  await fs.appendFile(file,'2020-12-15T20:37:05.391Z [ERRO] [MAIN] Failed to process persistence operations {}\n');
  await assert.rejects(check(),/PERSISTENCE_ERROR/);
});

const repo=process.env.VORTEX_212_SOURCE_REPO;
test('2.12 Main startup events bind the reviewed query and transaction setup sources',{skip:!repo},()=>{
  for(const [file,pin] of [
    ['Application','dd9873d027e7e13d3c488de71949860c4ef9c671b24aa2df5023cb38d0538787'],
    ['store/mainPersistence','7d3e28cb829914fb092774eca3fc357645fa7ef508177d1a0e3b32eed58f05fe'],
    ['store/ReduxPersistorIPC','2a86c8e57e643172e8babf3474bd2e697a1cf8b3f3e3f3ea1f44934781a737e3'],
  ]){
    const raw=execFileSync('git',['--no-replace-objects','-C',repo,'show',
      'a1de492abd5e1a6a93c3ff53fe042023e1537167:src/main/src/'+file+'.ts'],{windowsHide:true});
    assert.equal(hash(raw),pin);
  }
});
