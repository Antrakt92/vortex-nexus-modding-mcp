'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {fixtureDirectory} = require('./test-fixture-directory.cjs');
const paths = require('./paths.cjs');
const {assessPrivatePatchTargets} = require('./private-collection-patch-check.cjs');

const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const stage = fixtureDirectory(t,path.join(paths.workspace,'local-state','vortex-agent-tests'),'private-patch-check-');
  const rule = {type:'requires',reference:{tag:'one',description:'Member — One'},patches:{'r6\\payload':'00000000'}};
  const patch = {tag:'one',destination:'r6\\payload',assetPath:'patches/Member — One/r6/payload.diff',
    targetSHA256:digest('expected bytes')};
  const mods = {};
  const calls = [];
  const util = {
    ruleInstallSpec(value) { return {patches:value.patches}; },
    findModByRef(reference,owners,source,spec) {
      assert.equal(source,undefined);
      assert.deepEqual(spec,{patches:rule.patches});
      calls.push(Object.keys(owners));
      return Object.values(owners).find(owner => owner.attributes.referenceTag === reference.tag
        && JSON.stringify(owner.attributes.patches) === JSON.stringify(spec.patches));
    },
  };
  const install = (id,initial = 'expected bytes') => {
    mods[id] = {id,installationPath:id,state:'installed',archiveId:id + '-archive',
      attributes:{referenceTag:'one',patches:{...rule.patches}}};
    fs.mkdirSync(path.join(stage,id,'r6'),{recursive:true});
    const file = path.join(stage,id,'r6','payload');
    fs.writeFileSync(file,initial);
    return file;
  };
  const assess = options => assessPrivatePatchTargets({review:{patches:[patch]},rules:[rule],
    readInstalledMods:() => mods,stagingPath:stage,util,...options});
  return {stage,mods,util,install,assess,calls,rule,patch};
}

test('reuse is matched through the native install spec, then hashed with stable generations', async t => {
  const f = fixture(t);
  const file = f.install('reviewed-owner');
  const {rows,revalidate} = await f.assess();
  assert.deepEqual(rows,[{tag:'one',ownerId:'reviewed-owner',archiveId:'reviewed-owner-archive',
    destination:'r6/payload',targetSHA256:digest('expected bytes'),status:'verified'}]);
  assert.deepEqual(f.calls[0],['reviewed-owner']);
  assert.doesNotThrow(revalidate);
  fs.writeFileSync(file,'modified payload');
  assert.throws(revalidate,/TRACKED_REVIEW_STAGED_CHANGED/);
});

test('stale target and missing target are held without writes to the selected owner', async t => {
  const f = fixture(t), file = f.install('old-owner','old patched bytes');
  const mismatched = await f.assess();
  assert.equal(mismatched.rows[0].status,'stale');
  assert.equal(fs.readFileSync(file,'utf8'),'old patched bytes');
  fs.renameSync(file,file + '.held');
  assert.equal((await f.assess()).rows[0].status,'unavailable');
});

test('native first winner does not hide a second plausible owner, including a disabled variant', async t => {
  const f = fixture(t);
  f.install('first');
  f.install('second','old patched bytes');
  const result = await f.assess();
  assert.equal(result.rows[0].status,'ambiguous');
  assert.equal(result.rows[0].ownerId,null);
  assert.deepEqual(f.calls.slice(0,3),[['first','second'],['first'],['second']]);
});

test('no_reuse is revoked if a match appears or the selected owner changes before the effect', async t => {
  const f = fixture(t);
  const before = await f.assess();
  assert.equal(before.rows[0].status,'no_reuse');
  f.install('old');
  assert.throws(before.revalidate,/OWNER_SELECTION_CHANGED/);
  const after = await f.assess();
  f.mods.old.archiveId = 'new-archive';
  assert.throws(after.revalidate,/OWNER_SELECTION_CHANGED/);
});

test('malformed matchers and owner paths cannot establish a clean staged target', async t => {
  const f = fixture(t);
  f.install('old');
  const unavailable = await f.assess({util:{...f.util,findModByRef:() => ({id:'not-a-native-record'})}});
  assert.equal(unavailable.rows[0].status,'unavailable');
  assert.throws(unavailable.revalidate,/OWNER_SELECTION_CHANGED/);
  f.mods.old.installationPath = '../outside';
  assert.equal((await f.assess()).rows[0].status,'unavailable');
});

test('reviewed owners with different install specs require ordinary native installation', async t => {
  const f = fixture(t);
  f.install('old');
  f.mods.old.attributes.patches = {'r6\\payload':'11111111'};
  assert.equal((await f.assess()).rows[0].status,'no_reuse');
  const empty = await f.assess({review:{patches:[]},readInstalledMods() {assert.fail('read unpatched owner map');}});
  assert.deepEqual(empty.rows,[]);
});

test('patch readiness requires a safe stock label and its exact staged delta location', async t => {
  const f = fixture(t);
  assert.equal((await f.assess()).rows[0].status,'no_reuse');
  f.patch.assetPath = 'patches/different/r6/payload.diff';
  assert.equal((await f.assess()).rows[0].status,'unavailable');
  f.patch.assetPath = 'patches/Member — One/r6/payload.diff';
  delete f.rule.reference.description;
  assert.equal((await f.assess()).rows[0].status,'unavailable');
  f.install('old');
  f.rule.reference.description = '../outside';
  f.patch.assetPath = 'patches/../outside/r6/payload.diff';
  assert.equal((await f.assess()).rows[0].status,'unavailable');
});
