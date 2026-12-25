'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readCollectionReleaseState, releaseRulesSHA256} = require('./collection-release-state.cjs');
const {safe} = require('./serialization.cjs');
const {verifyReleaseBaseline} = require('./private-collection-stage.cjs');
const {createHash} = require('node:crypto');

const args = {gameId:'cyberpunk2077', profileId:'active'};
const selectors = {activeGameId:() => args.gameId, activeProfileId:() => args.profileId};
function fixture() {
  const state = {
    settings:{automation:{deploy:true, install:false, enable:false, start:true, minimized:false}},
    persistent:{
      mods:{cyberpunk2077:{mod:{state:'installed', attributes:{modId:101,fileId:202,referenceTag:'release-tag',
        token:'private-mod-secret'},rules:[{type:'before',reference:{id:'another'}}],fileOverrides:['some.file']}},
        witcher3:{other:{state:'installed', hidden:'private-other-secret'}}},
      profiles:{active:{gameId:args.gameId,modState:{mod:{enabled:true, private:'private-profile-secret'}}},
        inactive:{gameId:args.gameId,modState:{mod:{enabled:false}}}},
      downloads:{files:{dl:{state:'finished',game:[args.gameId],url:'https://private.invalid/archive'}}},
      nexus:{userInfo:{account:'hidden account name'}},
    },
  };
  return {state, api:{getState:() => state}};
}

test('large catalogs keep complete download evidence in both projections and on the wire',async()=>{
  const {readReleaseWithPrivateRoots}=require('./private-collection-activation.cjs');
  const {createToolCaller}=await import('./session.mjs');
  const {MAX_RESPONSE_BYTES}=await import('./bridge.mjs');
  const {state,api}=fixture();
  const files=state.persistent.downloads.files;
  for(let i=1;i<10000;i++){
    const id='00000000-0000-4000-8000-'+String(i).padStart(12,'0');
    files[id]={game:[args.gameId],state:'finished',size:i,fileTime:1,received:i,
      localPath:'Example '+i+'.zip',fileMD5:'a'.repeat(32),modInfo:{},urls:[]};
  }
  const got=readCollectionReleaseState(api,selectors,args);
  assert.equal(got.raw.downloads.length,10000);
  assert.equal(got.raw.gameDownloads,10000);
  assert(Buffer.byteLength(JSON.stringify(got))>2*1024**2);
  const {privateRootMatches,...snapshot}=readReleaseWithPrivateRoots(api,selectors,{...args,includePrivateRoots:true});
  assert.deepEqual(privateRootMatches,[]);
  assert.deepEqual(snapshot,got);
  const response={content:[{type:'text',text:JSON.stringify(safe(got,api,'read_collection_release_state'))}]};
  assert(Buffer.byteLength(JSON.stringify(response))<MAX_RESPONSE_BYTES-16384);
  const call=createToolCaller(async()=>response);
  assert.deepEqual(await call('read_collection_release_state',args),got);
  const lastId='00000000-0000-4000-8000-000000009999';
  const original=got.raw.downloads.find(d=>d.id===lastId);
  files[lastId].received--;
  const changed=readCollectionReleaseState(api,selectors,args).raw.downloads.find(d=>d.id===lastId);
  assert.notEqual(changed.recordSHA256,original.recordSHA256);
  assert.deepEqual(changed.recordKeys,Object.keys(files[lastId]).sort());
});

test('extra download rows never pay for oversized variable metadata',()=>{
  const {state,api}=fixture();
  const files=state.persistent.downloads.files;
  for(let i=0;i<10000;i++)files['f'+i]={};
  state.persistent.mods.cyberpunk2077.mod.attributes.referenceTag='x'.repeat(2*1024**2);
  assert.throws(()=>readCollectionReleaseState(api,selectors,args),/COLLECTION_RELEASE_STATE_LIMIT/);
  delete state.persistent.mods.cyberpunk2077.mod.attributes.referenceTag;
  for(let i=10000;i<12000;i++)files['f'+i]={};
  assert.throws(()=>readCollectionReleaseState(api,selectors,args),/COLLECTION_RELEASE_STATE_LIMIT/);
});

test('opt-in private roots use one state read without changing the pinned catalog',()=>{
  const {readReleaseWithPrivateRoots}=require('./private-collection-activation.cjs');
  const {state,api}=fixture();
  const native=state.persistent;
  native.mods.cyberpunk2077.root={state:'installed',type:'collection',installationPath:'root',archiveId:'archive'};
  native.profiles.active.modState.root={enabled:true};
  const valid={state:'finished',game:[args.gameId],localPath:'root.zip'};
  function read(matches) {
    let calls=0;
    const raw=readReleaseWithPrivateRoots({getState(){ calls++;return state; }},selectors,{...args,includePrivateRoots:true});
    assert.equal(calls,1);
    const {privateRootMatches,...projection}=raw;
    assert.deepEqual(privateRootMatches,matches);
    const ordinary=readCollectionReleaseState(api,selectors,args);
    assert.equal(JSON.stringify(projection),JSON.stringify(ordinary));
    assert.deepEqual(safe(raw,api,'read_collection_release_state'),raw);
    assert.ok(ordinary.raw.gameDownloads>0);
    assert.doesNotMatch(JSON.stringify(raw),/other-private|private-name/);
  }
  native.downloads.files.archive=valid;
  read(['root']);
  for (const change of [{game:['other-private']},{game:[args.gameId,'other-private']},
      {game:args.gameId},{localPath:'private-name.zip'},{modInfo:{source:'nexus'}},{modInfo:{ids:{collectionId:1}}}]){
    native.downloads.files.archive={...valid,...change};
    read([]);
  }
  native.downloads.files.archive=valid;
  native.mods.cyberpunk2077.another={state:'installed',type:'collection',installationPath:'another',archiveId:'archive'};
  native.profiles.active.modState.another={enabled:true};
  read(['root']);
  native.profiles.active.modState.root.enabled=false;
  read([]);
});

test('capture is from one native state read and keeps only release fields', () => {
  const {state} = fixture();
  let reads = 0;
  const snapshot = readCollectionReleaseState({getState(){ reads++; return state; }},selectors,args);
  assert.equal(reads,1);
  assert.equal(snapshot.raw.gameDownloads,1);
  assert.deepEqual(snapshot.raw.profiles.map(row => row.modState.mod.enabled),[true,false]);
  assert.deepEqual(snapshot.raw.mods[0].rules,[{type:'before',reference:{id:'another'}}]);
  assert.deepEqual(snapshot.tags,[{id:'mod',referenceTag:'release-tag',referenceTags:[]}]);
  assert.equal(snapshot.diskDeploymentVerified,false);
  const text = JSON.stringify(snapshot);
  assert.doesNotMatch(text,/private-|private\.invalid|hidden account name/);
  assert.deepEqual(safe(snapshot,{getState:() => state},'read_collection_release_state'),snapshot);
  const before = snapshot.raw.mods[0].recordSHA256;
  state.persistent.mods.cyberpunk2077.mod.attributes.token = 'changed but still private';
  assert.notEqual(readCollectionReleaseState({getState:() => state},selectors,args).raw.mods[0].recordSHA256,before);
});

test('wrong active profile or unsupported ordering selectors fail closed', () => {
  const {state,api} = fixture();
  assert.throws(() => readCollectionReleaseState(api,selectors,{...args,profileId:'inactive'}),/STALE_ACTIVE_CONTEXT/);
  state.persistent.mods.cyberpunk2077.mod.rules[0].reference.versionMatch = '*';
  assert.throws(() => readCollectionReleaseState(api,selectors,args),/COLLECTION_RELEASE_ORDER_RULE_UNSUPPORTED/);
});

test('release download count includes scalar game domains and counts each archive once', () => {
  const {state,api} = fixture();
  Object.assign(state.persistent.downloads.files, {
    single:{state:'finished',game:args.gameId},
    multiple:{state:'finished',game:['witcher3',args.gameId,args.gameId]},
    other:{state:'finished',game:'witcher3'},
    unknown:{state:'finished'},
  });
  assert.equal(readCollectionReleaseState(api,selectors,args).raw.gameDownloads,3);
});

test('capture refuses a pending profile switch until the active context is settled', () => {
  const {state,api} = fixture();
  state.settings.profiles = {nextProfileId:'inactive'};
  assert.throws(() => readCollectionReleaseState(api,selectors,args), /PROFILE_TRANSITION_PENDING/);
  state.settings.profiles.nextProfileId = args.profileId;
  assert.equal(readCollectionReleaseState(api,selectors,args).profileId, args.profileId);
});

test('stage validates the exact archive, manifest and native state together', () => {
  const {state,api} = fixture();
  const read = () => readCollectionReleaseState(api,selectors,args);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const manifest = Buffer.from('initial deployment');
  const baseline = {candidateSHA256:'a'.repeat(64),manifestSHA256:digest(manifest),
    stateSHA256:digest(JSON.stringify(read()))};
  assert.doesNotThrow(() => verifyReleaseBaseline(baseline,baseline.candidateSHA256,manifest,read));
  assert.throws(() => verifyReleaseBaseline(baseline,'b'.repeat(64),manifest,read),/BASELINE_DIFFERS/);
  assert.throws(() => verifyReleaseBaseline(baseline,baseline.candidateSHA256,Buffer.from('drift'),read),
    /BASELINE_DIFFERS/);
  state.persistent.profiles.active.modState.mod.enabled = false;
  assert.throws(() => verifyReleaseBaseline(baseline,baseline.candidateSHA256,manifest,read),/BASELINE_DIFFERS/);
});

test('large release capture preserves canonical record and rule hashes across mutable snapshots', () => {
  const {state,api} = fixture();
  const native = state.persistent;
  const item = native.mods.cyberpunk2077.mod;
  // Prior serialization is the compatibility oracle for persisted review hashes.
  function original(value) {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(original);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key,original(value[key])]));
  }
  const digest = value => createHash('sha256').update(JSON.stringify(original(value))).digest('hex');
  item.rules = Array.from({length:245},(_,i) => ({
    type:'requires', reference:{tag:'mod-'+i, nested:[null,undefined,new Date(1000+i)]},
  }));
  const weird = JSON.parse('{"__proto__":{"secret":123},"constructor":false,"toString":42,"10":1,"2":3}');
  item.rules[0].reference.extra = weird;
  item.fileOverrides = [];
  native.downloads.files.dl.metadata = weird;
  function verify() {
    const {raw} = readCollectionReleaseState(api,selectors,args);
    assert.equal(raw.mods[0].recordSHA256,digest(item));
    assert.equal(raw.mods[0].ruleHash,digest(item.rules));
    assert.equal(releaseRulesSHA256(item.rules),digest(item.rules));
    assert.equal(raw.mods[0].fileOverridesSHA256,digest(item.fileOverrides));
    assert.equal(raw.downloads[0].recordSHA256,digest(native.downloads.files.dl));
    assert.equal(raw.profiles[0].recordSHA256,digest(native.profiles.active));
    return raw.mods[0].ruleHash;
  }
  const first = verify();
  weird.__proto__.secret = 999;
  item.fileOverrides.push('new-file');
  assert.notEqual(verify(),first);
  Object.defineProperty(item,'rules',{enumerable:false});
  verify();
  item.rules.length = 0;
  verify();
});

test('accessor-backed rule projections preserve the digest of the actual projected list', () => {
  const {state,api} = fixture();
  const item = state.persistent.mods.cyberpunk2077.mod;
  const first = item.rules;
  let reads = 0;
  Object.defineProperty(item,'rules',{enumerable:true,get:() => ++reads === 1 ? first : [{type:'requires'}]});
  const [mod] = readCollectionReleaseState(api,selectors,args).raw.mods;
  assert.deepEqual(mod.rules,first);
  assert.equal(mod.ruleHash,releaseRulesSHA256(first));
});

function localFixture() {
  const {state,api} = fixture();
  const {mods,downloads} = state.persistent;
  const md5 = 'a'.repeat(32);
  mods.cyberpunk2077.mod.archiveId = 'local';
  mods.cyberpunk2077.mod.attributes = {fileMD5:md5,downloadGame:args.gameId};
  const file = downloads.files.local = {
    state:'finished',game:[args.gameId],localPath:'mod.zip',urls:[],fileMD5:md5,
    fileTime:1234,size:12345,received:12345,installed:{gameId:args.gameId,modId:'mod'},
    modInfo:{source:'unknown',meta:{fileMD5:md5,fileSizeBytes:12345,gameId:args.gameId,
      sourceURI:'',fileVersion:'',expires:123456}},
  };
  const read = (localDownloadIds=['local']) =>
    readCollectionReleaseState(api,selectors,{...args,localDownloadIds});
  return {api,state,file,read};
}

test('optional local download evidence preserves legacy bytes and never emits nested keys or values', () => {
  const {state,file} = localFixture();
  file.modInfo.meta.unreviewedField = {a:'https://private.invalid/?key=secret'};
  const original = structuredClone(state);
  const old = readCollectionReleaseState({getState:() => state},selectors,args);
  let calls = 0;
  const snapshot = readCollectionReleaseState({getState(){ calls++; return state; }},
    selectors,{...args,localDownloadIds:['local']});
  assert.equal(calls,1);
  assert.deepEqual(state,original);
  const {localDownloadFingerprints:proof,...legacy} = snapshot;
  assert.equal(JSON.stringify(legacy),JSON.stringify(old));
  assert.equal(proof.schema,'local-download-fingerprints/1');
  assert.equal(proof.rows.length,1);
  const [row] = proof.rows;
  assert.equal(row.downloadId,'local');
  assert.equal(row.recordSHA256,old.raw.downloads.find(x=>x.id==='local').recordSHA256);
  for (const digest of [row.remainderSHA256,row.bindingSHA256,row.fieldSHA256['modInfo.meta.expires']])
    assert.match(digest,/^[0-9a-f]{64}$/);
  assert.deepEqual(safe(snapshot,{getState:() => state},'read_collection_release_state'),snapshot);
  assert.doesNotMatch(JSON.stringify(proof),/private|secret|unreviewedField|sourceURI|mod\.zip|unknown/);
});

test('local download evidence refuses ambiguous selection, unsupported sources and non-data records', () => {
  const {read} = localFixture();
  for (const ids of [null, [], ['local','local'], ['dl'], ['missing'], ['local\n'], Array(33).fill('local')])
    assert.throws(()=>read(ids),/COLLECTION_RELEASE_LOCAL_DOWNLOAD/);
  for (const edit of [
    ({file})=>file.state='started',
    ({file})=>file.game.push('other'),
    ({file})=>file.installed.modId='other',
    ({file})=>file.modInfo.source='nexus',
    ({file})=>file.modInfo.meta.details={modId:'42'},
    ({file})=>file.urls.push('https://private.invalid/'),
    ({file})=>file.localPath='other.zip',
    ({file})=>file.newPrivateField='value',
    ({file})=>file.modInfo.meta.expires='not numeric',
    ({file})=>file.modInfo.meta.extra=undefined,
    ({file})=>file.modInfo.meta.extra=NaN,
    ({file})=>file.modInfo.meta.extra=Array(2),
    ({file})=>Object.defineProperty(file.modInfo.meta,'extra',{enumerable:true,get(){ throw Error('getter called'); }}),
    ({state})=>state.persistent.mods.witcher3.other.archiveId='local',
    ({state})=>state.persistent.mods.cyberpunk2077.mod.attributes.modId=42,
  ]) {
    const f=localFixture();
    edit(f);
    assert.throws(()=>f.read(),/COLLECTION_RELEASE_LOCAL_DOWNLOAD/);
  }
});

test('other-game installed links have a minimal proof without disclosing the other owner',()=>{
  const {api,state}=fixture();
  const extra={state:'finished',game:['skyrim'],installed:{gameId:'skyrim',modId:'other-private-owner'}};
  state.persistent.downloads.files.extra=extra;
  const observe=()=>safe(readCollectionReleaseState(api,selectors,args),api,'read_collection_release_state')
    .raw.downloads.find(row=>row.id==='extra');
  const initial=observe();
  assert.equal(initial.installedForOtherGame,true);
  assert(!JSON.stringify(initial).includes('other-private-owner'));
  for(const gameId of ['Cyberpunk2077','cyberpunk2077','','unrelated',undefined]){
    extra.installed.gameId=gameId;
    assert.equal(Object.hasOwn(observe(),'installedForOtherGame'),false);
  }
  extra.game=['cyberpunk2077','skyrim'];
  extra.installed.gameId='skyrim';
  assert.equal(observe().installedForOtherGame,true);
});
