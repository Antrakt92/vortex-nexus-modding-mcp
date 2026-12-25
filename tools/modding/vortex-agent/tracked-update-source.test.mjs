import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {applyExact, hunks} from './native-patch-test-fixture.mjs';
import {updateRenderer212} from './tracked-owner-start.mjs';
import {updateSchema} from './tracked-update-212.mjs';
import {updateCatalogSHA256} from './tracked-update-host.mjs';

const read = file => readFileSync(new URL(file,import.meta.url),'utf8');
const sha = data => createHash('sha256').update(data).digest('hex');
const dir = './native-patches/vortex-2.12.0/';
const root = 'src/renderer/src/';
const pins = JSON.parse(read(dir+'update.json'));
const [plain,startup,ddr] = pins.base.map(name => JSON.parse(read(dir+name)));
const repo = process.env.VORTEX_212_SOURCE_REPO;
const front = root+'renderer.tsx';

// Follow the exact offsets reviewed for the earlier renderer. No fuzzy hunk
// matching, worktree edits or fallback to a local version of an upstream file.
function patchText(file,row) {
  const data = read('./native-patches/'+row.patch);
  assert.equal(sha(data),row.patchSHA256,row.patch);
  const text = data.replace(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/gm,
    (_,a,b,c,d)=>'@@ -'+(+a+row.offset)+','+b+' +'+(+c+row.offset)+','+d+' @@');
  hunks(text,file);
  return text;
}

function assemble(includeUpstream) {
  const original = read(dir+'startup.patch');
  assert.equal(sha(original),startup.patchSHA256);
  const parts = original.split(/(?=^--- a\/)/m);
  const result = new Map();
  for (const row of pins.files) {
    const file = row.path;
    const base = ddr.files.find(p=>p.path===file);
    if (base) assert.equal(row.before,base.after,file);
    const diff = row.patch && patchText(file,row);
    let source;
    if (/\.tsx?$/.test(file)) {
      if (!includeUpstream) continue;
      source = execFileSync('git',['--no-replace-objects','-C',repo,'show',pins.upstream+':'+file],
        {encoding:'utf8',env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
    } else {
      source = read((file===root+'tracked-startup.mjs'?dir:'./')+path.posix.basename(file));
    }
    const first = plain.files.find(p=>p.upstreamPath===file);
    if (first?.patch) {
      assert.equal(sha(source),first.inputSHA256,file);
      source = applyExact(source,patchText(file,{...first,patch:'vortex-2.11.0/'+first.patch}),file);
    }
    if (first) assert.equal(sha(source),first.outputSHA256,file);
    const boot = startup.files[file];
    if (boot?.before) {
      assert.equal(sha(source),boot.before,file);
      source = applyExact(source,parts.find(p=>p.startsWith('--- a/'+file+'\n')),file);
    }
    if (boot) assert.equal(sha(source),boot.after,file);
    if (base?.before) assert.equal(sha(source),base.before,file);
    if (base?.patch) source = applyExact(source,patchText(file,base),file);
    if (row.before) assert.equal(sha(source),row.before,file);
    if (diff) source = applyExact(source,diff,file);
    assert.equal(sha(source),row.after,file);
    result.set(file,source);
  }
  return result;
}

test('update review pins the stock host, DDR inputs and exact webpack source inventory',()=>{
  const stock = JSON.parse(read('./stock-vortex-2.12.0-admission.json'));
  assert.deepEqual(pins.base,['tracked-owner-plain.json','startup.json','ddr.json']);
  assert.equal(pins.upstream,stock.provenance.vortexSourceCommit);
  assert.equal(pins.upstream,plain.upstreamCommit);
  assert.equal(pins.upstream,startup.upstream);
  assert.equal(pins.stockExeSHA256,stock.provenance.vortexExeSha256);
  assert.equal(pins.originalAsarSHA256,stock.appAsarSha256);
  assert.equal(pins.launchSchema,updateSchema);
  assert.equal(pins.candidateAsarSHA256,updateRenderer212);
  assert.equal(pins.nativeValidated,true);
  assert.equal(pins.installationApproved,false);
  assert.equal(pins.candidateAsarSHA256,'243ee53b762b8b372003561dd776c91b83d192aacc7060cc7eaa8f295cc86550');
  assert.deepEqual(pins.files.filter(p=>p.patch).map(p=>p.path),[
    root+'collection-release-state.cjs',root+'reducers/index.ts',front,root+'tracked-owner-host.mjs',
  ]);
  assert.deepEqual(Object.keys(pins.replacementSHA256).sort(),['renderer.js','renderer.js.LICENSE.txt','renderer.js.map']);
  for (const value of Object.values(pins.replacementSHA256)) assert.match(value,/^[a-f0-9]{64}$/);
  assert.deepEqual(pins.removed,[root+'tracked-ddr-212.mjs']);
  const names = ddr.files.map(p=>p.path).filter(name=>!pins.removed.includes(name));
  names.push(root+'collection-release-state.cjs',root+'tracked-update-212.mjs',root+'tracked-update-host.mjs');
  assert.deepEqual(pins.files.map(p=>p.path),names.sort());
  const files = pins.files.map(({path:upstreamPath,after:outputSHA256})=>({upstreamPath,outputSHA256}));
  assert.equal(sha(JSON.stringify({files},null,2)+'\n'),pins.fixtureSourcesSHA256);
});

// Load the patched modules in memory. Loading the stock helper by relative
// path here would silently test the old host and its unmodified dependencies.
test('assembled update imports the pinned modules and preserves the local download proxy guard',async t=>{
  const sources = assemble(false);
  const base = new URL('./update-source-model/',import.meta.url).href;
  const seen = new Set(), externals = new Set();
  const hooks = registerHooks({
    resolve(name,context,next) {
      if (name.startsWith(base)) return {url:name,shortCircuit:true};
      if (!context.parentURL?.startsWith(base)) return next(name,context);
      if (name.startsWith('./')) return {url:new URL(name,context.parentURL).href,shortCircuit:true};
      assert.ok(['node:fs','node:fs/promises','node:path','node:crypto','node:util','url'].includes(name),name);
      externals.add(name);
      return next(name,context);
    },
    load(url,context,next) {
      if (!url.startsWith(base)) return next(url,context);
      const file = root+url.slice(base.length);
      assert.ok(sources.has(file),file);
      seen.add(file);
      return {format:file.endsWith('.cjs')?'commonjs':'module',source:sources.get(file),shortCircuit:true};
    },
  });
  t.after(()=>hooks.deregister());
  const built = await import(base+'tracked-update-host.mjs');
  assert.deepEqual(seen,new Set(sources.keys()));
  assert.ok(externals.has('node:util'));
  const {supportsTrackedOwnerHostPlan} = await import(base+'tracked-owner-host.mjs');
  for (const schema of ['tracked-owner-launch/1','tracked-owner-patched-launch/1'])
    assert.throws(()=>supportsTrackedOwnerHostPlan({schema}),/TRACKED_UPDATE_/);

  const gameId='cyberpunk2077', profileId='fixture', fileMD5='a'.repeat(32);
  const plan={gameId,profileId,updateLocalDownloadIds:['local']};
  const item={fileMD5,fileTime:1,game:[gameId],installed:{gameId,modId:'old'},localPath:'old.zip',
    modInfo:{},received:1,size:1,state:'finished',urls:[]};
  const state={settings:{profiles:{activeProfileId:profileId},
    automation:{deploy:false,enable:false,install:false,start:false,minimized:false}},persistent:{
    profiles:{[profileId]:{gameId}},downloads:{files:{local:item}},
    mods:{[gameId]:{old:{state:'installed',archiveId:'local',attributes:{downloadGame:gameId,fileMD5}}}},
  }};
  assert.equal(built.updateCatalogSHA256(state,plan),updateCatalogSHA256(state,plan));
  item.modInfo = new Proxy({},{});
  for (const project of [built.updateCatalogSHA256,updateCatalogSHA256])
    assert.throws(()=>project(state,plan),/COLLECTION_RELEASE_LOCAL_DOWNLOAD_UNSUPPORTED/);
});

test('apply exact 2.12 stock, startup, DDR and update hunks through the final renderer',{skip:!repo},()=>{
  const sources=assemble(true);
  assert.equal(sources.size,pins.files.length);
  assert.ok(sources.has(front));
});
