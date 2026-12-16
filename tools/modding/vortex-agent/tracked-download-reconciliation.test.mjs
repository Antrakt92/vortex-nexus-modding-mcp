import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {diagnoseTrackedDownloadDrift as diagnose} from './tracked-download-reconciliation.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const gameId = 'cyberpunk2077', profileId = 'active';
const md5 = 'a'.repeat(32);
const context = {gameId, profileId, gamePath:'F:\\Game', stagingPath:'F:\\Mods', downloadPath:'D:\\Downloads',
  filesystemIds:{gamePath:'1:2', stagingPath:'1:3', downloadPath:'2:4'}};
const deploymentManifestSHA256 = hash('manifest');
const selection = {profileId, ownerId:'new', downloadId:'target', nexusModId:1, nexusFileId:2,
  version:'2.0', size:1, md5};
const plan = {schema:'tracked-owner-launch/1', gameId, profileId, rows:[{selection}],
  deploymentManifestSHA256, game:context.gamePath, stage:context.stagingPath, downloads:context.downloadPath};

function fixture(count=2) {
  const proofs = Array.from({length:count}, (_,i) => ({
    id:'download-'+i, owner:'owner-'+i, md5, sha256:hash('archive'+i), files:i+1, differences:[],
    before:hash('before'+i), after:hash('after'+i),
  }));
  function observation(after) {
    const mods = proofs.map(({owner:id,id:archiveId}) => ({id, archiveId, state:'installed',
      ruleHash:hash('[]'), recordSHA256:hash(id), attributes:{fileMD5:md5, downloadGame:gameId}}));
    if (after) mods.push({id:'new', archiveId:'target', ruleHash:hash('[]'), recordSHA256:hash('new')});
    const downloads = [...proofs, {id:'target', before:hash('old'), after:hash('new')}].map(row => ({
      id:row.id, state:'finished', recordKeys:['installed'], recordSHA256:after ? row.after : row.before,
    }));
    const raw = {mods, downloads, gameDownloads:downloads.length,
      profiles:[{id:profileId, gameId, recordSHA256:hash(profileId), modState:{}}],
      serializationSchema:'sorted-object-keys-arrays-ordered-Date-ISO-v1'};
    const state = {raw, gameId, profileId, otherGames:{}, nativeEffects:false, diskDeploymentVerified:false,
      automation:{deploy:false}, tags:mods.map(({id}) => ({id, referenceTags:[]}))};
    return {state, context, deploymentManifestSHA256, stateSHA256:hash(JSON.stringify(state))};
  }
  const rendererLog = proofs.map(({id}) =>
    '2026-12-15T20:37:10.448Z [\x1b[32mINFO\x1b[39m] [RENDERER] lookup mod meta info '+JSON.stringify({dlId:id, md5})
  ).join('\r\n');
  return {plan, before:observation(false), after:observation(true), rendererLog, proofs:proofs.reverse()};
}

function run(input) {
  const archiveProof = Buffer.from(JSON.stringify(input.proofs));
  return diagnose({archiveProof, archiveProofSHA256:hash(archiveProof), ...input});
}

test('joins by exact ID, preserves the refusal and avoids exposing owner names or mutating evidence', () => {
  const input = fixture(32);
  const original = structuredClone(input);
  const result = run(input);
  assert.equal(result.status,'held');
  assert.equal(result.retryAuthorized,false);
  assert.equal(result.causeVerified,false);
  assert.equal(result.rows.length,32);
  assert.equal(result.rows[0].reportedFiles,1);
  assert(!JSON.stringify(result).includes('owner-'));
  assert.deepEqual(input, original);
  assert.throws(() => run(fixture(33)), /DRIFT_INCOMPLETE/);
});

test('rejects conflicting duplicate proof fields even under a matching byte pin', () => {
  const input = fixture();
  for (const field of ['"differences"', '"differ\\u0065nces"']) {
    const archiveProof = Buffer.from(JSON.stringify(input.proofs).replace('"differences":[]',
      field + ':["mismatch"],"differences":[]'));
    assert.throws(() => diagnose({...input,archiveProof,archiveProofSHA256:hash(archiveProof)}), /DRIFT_PROOF_PARSE/);
  }
});

test('rejects stale, incomplete and ambiguous proof sets', () => {
  for (const [edit,code] of [
    [x => x.archiveProofSHA256 = hash('wrong'), /PROOF_PIN/],
    [x => x.proofs.pop(), /PROOF_COUNT/],
    [x => x.proofs[1] = x.proofs[0], /PROOF_ROW/],
    [x => x.proofs[0].differences.push('secret'), /PROOF_ROW/],
    [x => x.proofs[0].files = 0, /PROOF_ROW/],
    [x => x.proofs[0].id = 'target', /DRIFT_PAIR/],
    [x => x.proofs[0].before = hash('stale'), /DRIFT_PAIR/],
    [x => x.proofs[0].after = hash('other'), /DRIFT_PAIR/],
    [x => x.proofs[0].owner = 'wrong', /DRIFT_OWNER/],
    [x => x.rendererLog = '', /LOOKUP_MISSING/],
    [x => x.rendererLog += '\n'+x.rendererLog.replace(md5,'b'.repeat(32)), /LOOKUP_CONFLICT/],
    [x => x.rendererLog = x.rendererLog.replace(md5,'secret'), /LOG_FORMAT/],
  ]) {
    const input = fixture();
    edit(input);
    assert.throws(() => run(input),code);
  }
});

test('propagates readback failures and checks after-owner uniqueness even for matching digest pairs', () => {
  for (const [edit,code] of [
    [raw => raw.mods.at(-1).archiveId = 'download-1', /DRIFT_OWNER/],
    [raw => raw.profiles[0].modState = {changed:true}, /PROFILES_CHANGED/],
    [raw => raw.downloads[0].recordKeys.push('changed'), /DRIFT_PAIR/],
    [raw => raw.mods[0].recordSHA256 = hash('other'), /OLD_MOD_CHANGED/],
  ]) {
    const input = fixture();
    edit(input.after.state.raw);
    input.after.stateSHA256 = hash(JSON.stringify(input.after.state));
    assert.throws(() => run(input),code);
  }
});

test('requires a finished download, a distinct old owner and matching owner MD5', () => {
  for (const [edit,code] of [
    [raw => raw.downloads[0].state = 'failed', /DRIFT_PAIR/],
    [raw => raw.mods[0].attributes.fileMD5 = 'b'.repeat(32), /DRIFT_OWNER/],
    [raw => raw.mods[0].state = 'installing', /DRIFT_OWNER/],
  ]) {
    const input = fixture();
    for (const observation of [input.before, input.after]) {
      edit(observation.state.raw);
      observation.stateSHA256 = hash(JSON.stringify(observation.state));
    }
    assert.throws(() => run(input),code);
  }
  const input = fixture();
  input.plan = structuredClone(plan);
  input.plan.rows[0].selection.ownerId = 'OWNER-0';
  assert.throws(() => run(input), /DRIFT_OWNER/);
});

test('offline review command preserves opaque hold and never echoes logs',async()=>{
  const {reviewOwnerInput}=await import('./owner-review.mjs');
  const {plan,before,after,proofs,rendererLog}=fixture();
  const archiveProofText=JSON.stringify(proofs);
  const bytes=Buffer.from(JSON.stringify({plan,before,after,rendererLog,archiveProofText,archiveProofSHA256:hash(archiveProofText)}));
  const result=await reviewOwnerInput(['drift',hash(bytes)],[bytes]);
  assert.equal(result.status,'held');
  assert.equal(result.retryAuthorized,false);
  assert.equal(result.rows.length,2);
  assert.ok(!JSON.stringify(result).includes('lookup mod meta info'));
});
