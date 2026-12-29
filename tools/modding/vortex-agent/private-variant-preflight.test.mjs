import test from 'node:test';
import assert from 'node:assert/strict';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {provePrivateVariantMigration} from './private-collection-activation.cjs';
import {preflightPrivateVariants} from './private-variant-preflight.mjs';

const gameId = 'cyberpunk2077', profileId = 'current';
const selectors = {activeGameId:()=>gameId, activeProfileId:()=>profileId};
const binding = {tag:'member', status:'no_reuse', canonicalDownloadId:'exact'};
function fixture() {
  const mod = (id,archiveId) => ({id,archiveId,state:'installed'});
  const profile = (enabled,game=gameId) => ({gameId:game,modState:{old:{enabled}}});
  const native = {
    settings:{automation:{deploy:false,install:false,enable:false,start:true,minimized:false}},
    persistent:{
      mods:{[gameId]:{old:mod('old','exact'),legacy:mod('legacy','exact'),other:mod('other','Exact')}},
      profiles:{current:profile(false),backup:profile(false),foreign:profile(true,'other-game')},
      downloads:{files:{exact:{game:[gameId],state:'finished'},second:{game:[gameId],state:'finished'}}},
    },
  };
  const api = {getState:()=>native};
  const state = readCollectionReleaseState(api,selectors,{gameId,profileId});
  return {api,input:{gameId,profileId,state,reviewed:[{...binding}]}};
}

test('all disabled variants still collide at the native Start check', async () => {
  const {api,input} = fixture();
  input.reviewed.push({...binding,tag:'another',canonicalDownloadId:'second'});
  const before = structuredClone(input);
  const result = preflightPrivateVariants(input);
  assert.deepEqual(input,before);
  assert.equal(result.status,'observed');
  assert.equal(result.startApproved,false);
  assert.equal(result.nativeEffects,false);
  assert.deepEqual(result.rows.map(row=>row.reason),['DISABLED_ONLY','NO_ARCHIVE_COLLISION']);
  assert.deepEqual(result.rows[0].owners.map(owner=>owner.modId).sort(),['legacy','old']);
  assert.deepEqual(result.rows[0].owners.map(owner=>owner.enabledProfileIds),[[],[]]);
  assert.deepEqual(result.rows[1].owners,[]);
  await assert.rejects(provePrivateVariantMigration(api,{gameId,profileId},
    {review:{},rules:[],patchRows:[{tag:'member',status:'no_reuse'}]},
    [{tag:'member',downloadId:'exact'}],{}), /COLLECTION_WIZARD_PRIVATE_VARIANT_REVIEW_REQUIRED/);
});

test('same owner must be enabled in the named rollback and active profiles', () => {
  const {input:{reviewed},api} = fixture();
  const {current,backup} = api.getState().persistent.profiles;
  const inspect = () => preflightPrivateVariants({gameId,profileId,reviewed,
    state:readCollectionReleaseState(api,selectors,{gameId,profileId})});
  backup.modState.old.enabled = true;
  assert.equal(inspect().rows[0].reason,'OTHER_PROFILES_ONLY');
  current.modState.old.enabled = true;
  assert.equal(inspect().rows[0].reason,'ROLLBACK_OWNER_UNCONFIRMED');
  reviewed[0].rollbackProfileId = 'backup';
  const result = inspect();
  assert.equal(result.rows[0].reason,'ACTIVE_AND_ROLLBACK_REVIEW_REQUIRED');
  assert.deepEqual(result.rows[0].owners.find(row=>row.modId==='old').enabledProfileIds.sort(),['backup','current']);
  assert.equal(result.startApproved,false);
  backup.modState.old.enabled = false;
  backup.modState.legacy = {enabled:true};
  assert.equal(inspect().rows[0].reason,'ROLLBACK_OWNER_UNCONFIRMED');
  current.modState.legacy = {enabled:true};
  assert.equal(inspect().rows[0].reason,'MULTIPLE_ACTIVE_OWNERS');
});

test('incomplete scopes, inconsistent projections and ambiguous inputs never report a clear inventory', () => {
  for (const change of [
    input=>input.profileId='backup', input=>input.state.raw.truncated=true,
    input=>delete input.state.raw.mods[0].archiveId, input=>delete input.state.raw.profiles,
    input=>input.state.raw.profiles.push(input.state.raw.profiles[0]),
    input=>input.state.raw.profiles.find(row=>row.id===profileId).modState.old.enabled=true,
    input=>input.state.raw.mods.pop(), input=>input.state.raw.downloads=[],
    input=>input.state.raw.gameDownloads=0,
    input=>input.state.raw.downloads[0].state='started',
    input=>input.reviewed[0].status='verified', input=>input.reviewed=[],
    input=>input.reviewed.push({...binding,tag:'other'}),input=>input.reviewed.push({...binding,canonicalDownloadId:'second'}),
    ...['current','foreign','missing'].map(id=>input=>input.reviewed[0].rollbackProfileId=id),
  ]) {
    const {input} = fixture();
    change(input);
    const result = preflightPrivateVariants(input);
    assert.equal(result.status,'incomplete',String(change));
    assert.equal(result.startApproved,false);
    assert.equal(result.nativeEffects,false);
  }
});

test('a collection or non-installed owner stays visible and ineligible', () => {
  for (const delta of [{type:'collection'},{state:'installing'}]) {
    const {input} = fixture();
    Object.assign(input.state.raw.mods[1],delta);
    const row = preflightPrivateVariants(input).rows[0];
    assert.equal(row.reason,'INELIGIBLE_ARCHIVE_OWNER');
    assert.equal(row.owners.length,2);
  }
});

test('a missing canonical download leaves all corresponding installed owners visible', () => {
  const {input} = fixture();
  input.state.raw.downloads = input.state.raw.downloads.filter(row=>row.id!=='exact');
  input.state.raw.gameDownloads = 1;
  const result = preflightPrivateVariants(input);
  assert.equal(result.status,'incomplete');
  assert.equal(result.rows[0].reason,'CANONICAL_DOWNLOAD_UNCONFIRMED');
  assert.equal(result.rows[0].owners.length,2);
});

function migrationReport(counts, deploy=false) {
  const {api} = fixture();
  const {settings,persistent:{mods,downloads,profiles}} = api.getState();
  settings.automation.deploy = deploy;
  const reviewed = counts.map((count,i) => {
    const archiveId = 'download-'+i;
    downloads.files[archiveId] = {game:[gameId],state:'finished'};
    for (let j=0; j<count; j++) {
      const id = 'variant-'+i+'-'+j;
      mods[gameId][id] = {id,archiveId,state:'installed'};
      if (j === 0) for (const profile of [profiles.current,profiles.backup]) profile.modState[id] = {enabled:true};
    }
    return {...binding,tag:'tag-'+i,canonicalDownloadId:archiveId,rollbackProfileId:'backup'};
  });
  return preflightPrivateVariants({gameId,profileId,reviewed,
    state:readCollectionReleaseState(api,selectors,{gameId,profileId})});
}

test('only colliding tags count toward migration limits and manual deployment', () => {
  assert.deepEqual(migrationReport([0,0],true).blockers,[]);
  assert.deepEqual(migrationReport([9,5,1,1,1,1,1,1,0]).blockers,[]);
  assert.deepEqual(migrationReport([10]).blockers,
    [{code:'LEGACY_OWNER_LIMIT',tag:'tag-0',count:9,limit:8}]);
  assert.deepEqual(migrationReport(Array(9).fill(1)).blockers,[]);
  assert.deepEqual(migrationReport(Array(10).fill(1)).blockers,
    [{code:'MIGRATION_LIMIT',count:10,limit:9}]);
  assert.deepEqual(migrationReport([9,9,3]).blockers,
    [{code:'TOTAL_OWNER_LIMIT',count:21,limit:20}]);
  assert.deepEqual(migrationReport([1],true).blockers,[{code:'VARIANT_AUTODEPLOY_ENABLED'}]);
});

test('multiple migration blockers preserve all owners and per-tag observations', () => {
  const report = migrationReport([10,10,1,1,1,1,1,1,1,1],true);
  assert.deepEqual(report.blockers.map(row=>row.code),[
    'LEGACY_OWNER_LIMIT','LEGACY_OWNER_LIMIT','MIGRATION_LIMIT','TOTAL_OWNER_LIMIT','VARIANT_AUTODEPLOY_ENABLED']);
  assert.equal(report.rows.flatMap(row=>row.owners).length,28);
  assert.equal(report.rows.every(row=>row.reason==='ACTIVE_AND_ROLLBACK_REVIEW_REQUIRED'),true);
  assert.equal(report.startApproved,false);
});

test('retained draft binds a shared backup, inactive siblings and a separate working ZIP', async () => {
  const {planRetainedVariants} = await import('./private-variant-preflight.mjs');
  const {api,input}=fixture();
  const native=api.getState().persistent;
  native.mods[gameId].other.archiveId='second';
  const flags=native.profiles.backup.modState;
  flags.other={enabled:true};
  const files={'file.reds':'a'.repeat(64)};
  const options={rollbackProfileId:'backup',workingOwners:new Map([['member','other']]),
    trees:new Map(['old','legacy','other'].map(id=>[id,files]))};
  const inspect=()=>planRetainedVariants({...input,state:readCollectionReleaseState(api,selectors,{gameId,profileId})},options);
  assert.equal(inspect().draft,null);
  assert.equal(inspect().blockers[0].code,'VARIANT_CANONICAL_RETENTION_UNPROVEN');
  native.profiles.witness={id:'witness',gameId,modState:{old:{enabled:true}}};
  const result=inspect();
  assert.equal(result.startApproved,false);
  assert.equal(result.draft[0].retainedRollback.modId,'other');
  assert.equal(result.draft[0].legacyOwners.length,1);
  assert.notEqual(result.draft[0].files,files);
  native.profiles.current.modState.other={enabled:true};
  assert.equal(inspect().draft,null);
  native.profiles.current.modState.other.enabled=false;
  flags.old.enabled=true;
  assert.equal(inspect().draft,null);
  flags.other.enabled=false;
  options.workingOwners.set('member','old');
  assert.equal(inspect().draft[0].modId,'old');
  native.mods[gameId].root={id:'root',type:'collection',state:'installed',archiveId:'root-zip'};
  native.profiles.current.modState.root={enabled:true};
  assert.equal(inspect().draft,null);
  assert.deepEqual(inspect().blockers,[{code:'COMPETING_COLLECTION_ENABLED',modId:'root'}]);
  native.profiles.current.modState.root.enabled=false;
  options.trees.delete('legacy');
  assert.equal(inspect().draft,null);
  options.rollbackProfileId='foreign';
  assert.equal(inspect().draft,null);
});
