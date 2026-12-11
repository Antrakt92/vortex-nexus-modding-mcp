'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { fixtureDirectory } = require('./test-fixture-directory.cjs');
const { createPrivateCollectionRetirement } = require('./private-collection-retirement.cjs');
const { readModRecordFingerprints } = require('./mod-record-fingerprints.cjs');
const receipts = require('./receipts.cjs');
const { safe } = require('./serialization.cjs');
const { createOperations, identity } = require('./guard.cjs');

const gameId = 'cyberpunk2077', profileId = 'profile', modId = 'PTN-Old', archiveId = 'root-archive';
const recipe = Buffer.from('{"info":{"name":"Old collection"},"mods":[]}');
const text = 'This collection will be removed from Vortex and unlinked from any associated mods. '
  + 'You can also choose to uninstall mods related to this collection and delete the downloaded archives.\n'
  + '\nPlease note, some mods may be required by multiple collections.\n'
  + '\nAre you sure you want to remove "{{collectionName}}" from your collections?';

function collectionZip() {
  const name = Buffer.from('collection.json');
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(recipe), 14);
  local.writeUInt32LE(recipe.length, 18);
  local.writeUInt32LE(recipe.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc32(recipe), 16);
  central.writeUInt32LE(recipe.length, 20);
  central.writeUInt32LE(recipe.length, 24);
  central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + recipe.length, 16);
  return Buffer.concat([local, name, recipe, central, name, end]);
}

function fixture(t, { hostVersion = '2.11.0', linked = true, alterDialog = () => {}, alterConfirmation = () => {}, afterEffect = () => {} } = {}) {
  const dataRoot = fixtureDirectory(t, os.tmpdir(), 'vortex-retire-');
  const [gamePath, stagingPath, downloadPath, keeperDir] =
    ['game', 'stage', 'downloads', 'collection-retirement-keepers'].map(name => {
      const dir = path.join(dataRoot, name);
      fs.mkdirSync(dir);
      return dir;
    });
  const dir = path.join(stagingPath, modId);
  const target = path.join(dir, 'collection.json');
  const archive = path.join(downloadPath, 'old.zip');
  const manifest = path.join(gamePath, 'vortex.deployment.json');
  const zip = collectionZip();
  const keeperSHA256 = createHash('sha256').update(zip).digest('hex');
  fs.mkdirSync(dir);
  fs.writeFileSync(target, recipe);
  fs.writeFileSync(manifest, JSON.stringify({ files:[{ source:'member', relPath:'some.lua' }] }));
  fs.writeFileSync(path.join(keeperDir, keeperSHA256 + '.zip'), zip);
  if (linked) fs.writeFileSync(archive, zip);

  const root = { type:'collection', state:'installed', installationPath:modId, archiveId,
    attributes:{ name:'Old collection' }, rules:[{ type:'requires', reference:{ id:'member' } }] };
  const state = {
    settings:{ profiles:{ nextProfileId:profileId }, gameMode:{ discovered:{ [gameId]:{path:gamePath} } } },
    session:{ base:{ toolsRunning:{}, activity:{ mods:[] } }, collections:{}, notifications:{ dialogs:[] } },
    persistent:{ mods:{ [gameId]:{ [modId]:root, member:{ state:'installed', installationPath:'member',
      archiveId:'member-download' } } }, profiles:{ [profileId]:{ gameId, modState:{ [modId]:{ enabled:false },
      member:{ enabled:true } } }, other:{ gameId, modState:{ member:{enabled:true} } } },
    downloads:{ files:{ 'member-download':{ state:'finished', game:[gameId], localPath:'member.zip' },
      ...(linked ? { [archiveId]:{ state:'finished', game:[gameId], localPath:'old.zip' } } : {}) } } },
  };
  const events = new EventEmitter(), calls = [];
  events.on('remove-collection', id => {
    calls.push(['prompt', id]);
    const dialog = { id:'reviewed', title:'Are you sure you want to remove the collection?', type:'question',
      actions:['Close','Remove collection'], content:{ text, parameters:{ collectionName:'Old collection' },
        checkboxes:[{ id:'delete_mods', text:'Remove mods', value:false },
          { id:'delete_archives', text:'Delete mod archives', value:false }] } };
    alterDialog(dialog, state);
    state.session.notifications.dialogs.push(dialog);
  });
  const api = { events, translate: label => label, getState: () => state,
    closeDialog(id, action, flags) {
      calls.push(['confirm', id, action, flags]);
      state.session.notifications.dialogs = [];
      alterConfirmation(state);
      delete state.persistent.mods[gameId][modId];
      delete state.persistent.profiles[profileId].modState[modId];
      delete state.persistent.downloads.files[archiveId];
      fs.unlinkSync(target);
      fs.rmdirSync(dir);
      if (linked) fs.unlinkSync(archive);
    } };
  const selectors = { activeGameId: () => gameId, activeProfileId: () => profileId,
    discoveryByGame: () => ({ path:gamePath }), installPathForGame: () => stagingPath,
    downloadPathForGame: () => downloadPath };
  const util = { renderModName: m => m.attributes.name, getGame: () => ({ getModPaths: () => ({ '':gamePath }) }),
    testModReference: (mod, ref) => mod.id === ref?.id, findDownloadByRef: ref => ref.id + '-download',
    findModByRef: (ref, mods) => mods[ref.id] };
  const admit = Object.assign(async () => ({ hostVersion }), { revalidate() {} });
  const expectedRootSHA256 = readModRecordFingerprints(api, selectors, { gameId, profileId, modIds:[modId] }).records[0].recordDigest;
  const args = { gameId, profileId, modId, expectedRootSHA256, keeperSHA256, gamePath, stagingPath, downloadPath,
    requestId:'retire_test_01', filesystemIds:{ gamePath:identity(gamePath), stagingPath:identity(stagingPath), downloadPath:identity(downloadPath) } };
  let clock = 0;
  let complete;
  const retire = createPrivateCollectionRetirement(api, selectors, util, admit, { dataRoot, now:() => clock,
    sleep:async ms => { clock += ms; } });
  const run = () => retire(args, async (perform, eligible) => {
    eligible();
    const result = perform();
    afterEffect(calls, state);
    return result;
  }, verify => { complete = verify; });
  const ledger = path.join(dataRoot, 'receipts');
  const ops = createOperations(api, {}, selectors, { receipts:ledger, stopped:() => {}, privateCollectionRetire:retire });
  return { args, root, state, calls, run, manifest, archive, target, util, ledger, ops, complete:() => complete() };
}

for (const hostVersion of ['2.11.0','2.12.0']) test(hostVersion+' removes just the disabled root with two false options and verifies a terminal receipt', async t => {
  const f = fixture(t, {hostVersion});
  const result = await f.run();
  assert.deepEqual(f.calls, [['prompt', modId], ['confirm','reviewed','Remove collection',
    { delete_mods:false, delete_archives:false }]]);
  assert.equal(result.rootArchiveRemoved, true);
  assert.equal(f.state.persistent.profiles.other.modState.member.enabled, true);
  assert.equal(f.state.persistent.downloads.files['member-download'].state, 'finished');
  assert.equal(fs.existsSync(f.archive), false);
  assert.equal(fs.existsSync(f.target), false);
  f.complete();
  const header = { protocol:'vortex-agent/1', receiptVersion:2, requestId:f.args.requestId, gameId, profileId,
    operation:'retire_reviewed_collection', at:new Date().toISOString() };
  const attempt = safe({ ...header, parameters:f.args }, undefined, 'receipt');
  assert.equal(receipts.validAttempt(attempt), true);
  const done = safe({ ...header, ...result, operationCompleted:true, diskDeploymentVerified:false,
    verificationRequired:receipts.VERIFICATION }, undefined, 'receipt');
  assert.equal(receipts.validCompletion(done, attempt), true);
  assert.equal(receipts.validCompletion({ ...done, memberDownloadsPreserved:false }, attempt), false);
});

test('allows an exact staged keeper when the local root archive was already absent', async t => {
  const f = fixture(t, { linked:false });
  assert.equal((await f.run()).rootArchiveRemoved, false);
});

for (const [title, change, reason] of [
  ['another profile enables the root', f => { f.state.persistent.profiles.other.modState[modId] = {enabled:true}; }, 'ROOT_STILL_IN_USE'],
  ['an old rule would remove an unfinished download', f => { f.state.persistent.downloads.files['member-download'].state = 'paused'; }, 'MEMBER_DOWNLOAD_WOULD_CHANGE'],
  ['another game shares the exact staging directory entry', f => {
    f.state.persistent.mods.other = { unrelated:{ state:'installed', installationPath:modId } };
  }, 'FOREIGN_STAGING_OVERLAPS_ROOT'],
  ['another mod refers to the same archive', f => { f.state.persistent.mods[gameId].member.archiveId = archiveId; }, 'ROOT_HAS_CONSUMERS'],
  ['another mod refers to the root', f => { f.state.persistent.mods[gameId].member.rules = [{type:'requires', reference:{id:modId}}]; }, 'ROOT_HAS_CONSUMERS'],
  ['root rule drifted after user review', f => { f.root.rules.push({type:'requires', reference:{id:'other'}}); }, 'ROOT_FINGERPRINT_CHANGED'],
  ['live installation differs from keeper', f => fs.appendFileSync(f.target, '!'), 'STAGED_ROOT_DIFFERS_FROM_KEEPER'],
  ['managed archive belongs to Nexus', f => { f.state.persistent.downloads.files[archiveId].modInfo = { source:'nexus' }; }, 'ROOT_ARCHIVE_UNSUPPORTED'],
  ['managed archive is the exact keeper path', f => {
    f.args.downloadPath = path.join(path.dirname(f.args.gamePath), 'collection-retirement-keepers');
    f.state.persistent.downloads.files[archiveId].localPath = f.args.keeperSHA256 + '.zip';
  }, 'ROOT_ARCHIVE_IS_KEEPER'],
  ['managed root archive differs from keeper', f => fs.appendFileSync(f.archive, '!'), 'ROOT_ARCHIVE_DIFFERS_FROM_KEEPER'],
  ['root deployment is enabled by the game extension', f => { f.util.getGame = () => ({getModPaths:() => ({collection:'x'})}); }, 'COLLECTION_TYPE_CAN_DEPLOY'],
  ['root appears in deployed manifest', f => fs.writeFileSync(f.manifest, JSON.stringify({files:[{source:modId}]})), 'ROOT_PRESENT_IN_DEPLOYMENT'],
]) {
  test('refuses before opening a dialog when ' + title, async t => {
    const f = fixture(t);
    change(f);
    await assert.rejects(f.run(), { message:'COLLECTION_RETIRE_' + reason });
    assert.deepEqual(f.calls, []);
  });
}

test('does not confirm a changed native prompt', async t => {
  const f = fixture(t, { alterDialog: d => { d.content.checkboxes[0].value = true; } });
  await assert.rejects(f.run(), /NATIVE_PROMPT_UNREVIEWED/);
  assert.deepEqual(f.calls, [['prompt',modId]]);
});

test('does not confirm after profile drift between prompt and dispatch', async t => {
  const f = fixture(t, { afterEffect: (calls, state) => {
    if (calls.length === 1) state.persistent.profiles.other.modState.member.enabled = false;
  } });
  await assert.rejects(f.run(), /PROTECTED_STATE_CHANGED/);
  assert.deepEqual(f.calls, [['prompt',modId]]);
});

test('holds the attempt when the native action changes protected settings', async t => {
  const f = fixture(t, { alterConfirmation: state => { state.settings.automation = { enable:true }; } });
  await assert.rejects(f.run(), /PROTECTED_STATE_CHANGED/);
  assert.equal(f.calls.length, 2);
});


test('durable mutation guard records the original intent and reconciles successful root-only removal', async t => {
  const f = fixture(t);
  const marker = path.join(f.ledger, 'unresolved.json');
  f.state.session.notifications.dialogs = [];
  const status = await f.ops.retire_reviewed_collection(f.args);
  assert.equal(status.rootRemoved, true);
  assert.equal(fs.existsSync(marker), false);
  const settled = await f.ops.reconcile_operation({ requestId:f.args.requestId });
  assert.equal(settled.completion.rootRemoved, true);
});

test('unexpected prompt leaves the original uncertainty marker and blocks a second request', async t => {
  const f = fixture(t, { alterDialog: d => { d.title = 'unrelated'; } });
  await assert.rejects(f.ops.retire_reviewed_collection(f.args), /NATIVE_PROMPT_UNREVIEWED/);
  const marker = JSON.parse(fs.readFileSync(path.join(f.ledger, 'unresolved.json')));
  assert.equal(marker.requestId, f.args.requestId);
  await assert.rejects(f.ops.retire_reviewed_collection({ ...f.args, requestId:'retire_retry_02' }),
    /UNRESOLVED_OPERATION_INTERLOCK/);
  assert.deepEqual(f.calls, [['prompt',modId]]);
});
