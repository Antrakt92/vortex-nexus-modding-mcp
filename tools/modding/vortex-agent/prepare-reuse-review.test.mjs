import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareReuseReview } from './prepare-reuse-review.mjs';
import { identity } from './immutable-records.mjs';
import fixtureTools from './test-fixture-directory.cjs';
import paths from './paths.cjs';
import receipts from './receipts.cjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const stableId = file => identity(fs.lstatSync(file,{bigint:true}));
const startRequestId = 'private-start-archive-review';
const sessionId = 'private-collection-session';

function fixture(t) {
  const workspace = fixtureTools.fixtureDirectory(t, path.join(paths.sourceWorkspace,'local-state','vortex-agent-tests'), 'prepare-reuse-');
  const build = path.join(workspace,'local-state','vortex-agent-build');
  const reviewDir = path.join(build,'collection-review'), receiptsDir = path.join(build,'receipts');
  const stagingPath = path.join(workspace,'stage'), gamePath = path.join(workspace,'game'), downloadPath = path.join(workspace,'downloads');
  for (const dir of [reviewDir,receiptsDir,stagingPath,gamePath,downloadPath]) fs.mkdirSync(dir,{recursive:true});
  const context = {gameId:'cyberpunk2077',profileId:'profile',stagingPath,gamePath,downloadPath,
    filesystemIds:{stagingPath:stableId(stagingPath),gamePath:stableId(gamePath),downloadPath:stableId(downloadPath)}};
  const tags = ['plain-original','patched-original'], modIds = ['plain owner', 'patched owner'];
  const old = ['old-plain-archive','old-patched-archive'], canonical = ['selected-plain','selected-patched'];
  const pathsInMods = ['r6/file.txt','archive/pc/mod/updated.archive'];
  const recipeSHA256 = sha('recipe');
  const patch = {tag:tags[1],modId:32,fileId:42,destination:pathsInMods[1],originalCRC32:'33333333',
    assetPath:'patches/owner/' + pathsInMods[1] + '.diff',assetSHA256:sha('asset'),targetSHA256:sha('patched bytes')};
  const original = {
    schema:'required-nexus-collection-review/1', candidateArchiveSHA256:sha('candidate'),candidateArchiveBytes:500,
    recipeSHA256, stagedRootFiles:{'collection.json':recipeSHA256,[patch.assetPath]:patch.assetSHA256},
    required:tags.map((tag,index)=>({index,tag,modId:31+index,fileId:41+index,archiveBytes:123,
      originalMD5:'a'.repeat(32),originalSHA256:sha(canonical[index]),fileList:[]})),
    patches:[patch],
  };
  const rawOriginal = JSON.stringify(original), trackedReviewSHA256 = sha(rawOriginal);
  fs.writeFileSync(path.join(reviewDir,trackedReviewSHA256+'.json'),rawOriginal);
  const ownerContents = ['plain bytes','patched bytes'];
  const stagedFiles = modIds.map((id,index)=>path.join(stagingPath,id,...pathsInMods[index].split('/')));
  for (const [index,file] of stagedFiles.entries()) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,ownerContents[index]);
  }
  const proofFile = path.join(workspace,'local-state','independent-owner-proof.json');
  const proof = {schema:'collection-historical-owner-evidence/1',sourceReviewSHA256:trackedReviewSHA256,
    exactCurrentSessionBindingVerified:false,activationPermitted:false,reuseProof:tags.map((tag,index)=>({
      tag,modId:modIds[index],archiveId:old[index],canonicalDownloadId:canonical[index],canonicalArchiveSHA256:sha(canonical[index]),
      files:{[pathsInMods[index]]:sha(ownerContents[index])},patches:index === 1 ? [patch] : [],
    }))};
  const writeProof = () => {
    const bytes = JSON.stringify(proof);
    fs.writeFileSync(proofFile,bytes);
    return sha(bytes);
  };
  writeProof();
  const common = {protocol:'vortex-agent/1',receiptVersion:2,requestId:startRequestId,
    operation:'start_reviewed_private_collection',gameId:context.gameId,profileId:context.profileId};
  const root = {modId:'LocalRoot',downloadId:'tracked-root',trackedReviewSHA256};
  const attempt = {...common,at:'2030-01-01T00:00:00.000Z',parameters:{...context,...root,requestId:startRequestId}};
  const completion = {...common,at:'2030-01-01T00:00:01.000Z',operationCompleted:true,diskDeploymentVerified:false,
    verificationRequired:receipts.VERIFICATION,...root,sessionId,started:true,rejectedUnaddressableVote:true,
    requiredCount:tags.length,installationCompleted:false};
  const localStart = path.join(receiptsDir,startRequestId+'.attempt.json');
  fs.writeFileSync(localStart,JSON.stringify(attempt));
  fs.writeFileSync(path.join(receiptsDir,startRequestId+'.completion.json'),JSON.stringify(completion));
  const reconciled = {protocol:common.protocol,terminalOperationVerified:true,adapterTerminalReceiptObserved:true,
    incompleteCompletionObserved:false,failure:null,interlock:null,receiptIssues:[],attempt,completion};
  const health = {protocol:common.protocol,...context};
  const scope = {gameId:context.gameId,profileId:context.profileId};
  const diagnosis = {...scope,status:'observed',nativeEffects:false,sessionId,collectionModId:root.modId,
    dialogQueue:{count:0},
    collectionSession:{present:true,stalled:false,counters:{totalRequired:tags.length,installedCount:tags.length,
      totalOptional:0,failedCount:0,ignoredCount:0}},
    privateReview:{startRequestId,postprocessVerified:true,archiveMismatchesTruncated:false,
      archiveMismatchCount:tags.length,archiveMismatches:tags.map((tag,index)=>({
        tag,installedModId:modIds[index],expectedArchiveId:canonical[index],actualArchiveId:old[index],
      }))}};
  const metadata = {...scope,nativeEffects:false,raw:{
    mods:[{id:root.modId,type:'collection',enabled:true,state:'installed',archiveId:root.downloadId,recordSHA256:sha('root')},
      ...modIds.map((id,index)=>({id,type:'',enabled:true,state:'installed',archiveId:old[index],installationPath:id,
        recordSHA256:sha(id)}))],
    downloads:[root.downloadId,...canonical].map(id=>({id,state:'finished',recordSHA256:sha(id)})),
  }};
  const effects = [], calls = [];
  const onCall = {};
  const call = (name,args) => {
    calls.push(name);
    onCall[name]?.();
    switch (name) {
      case 'health': return structuredClone(health);
      case 'reconcile_operation':
        assert.deepEqual(args,{requestId:startRequestId});
        return structuredClone(reconciled);
      case 'diagnose_collection_install':
        assert.deepEqual(args,{...scope,collectionModId:root.modId,limit:20});
        return structuredClone(diagnosis);
      case 'read_collection_release_state':
        assert.deepEqual(args,scope);
        return structuredClone(metadata);
      default: effects.push(name); throw Error('UNPLANNED_EFFECT');
    }
  };
  const run = (options = {}) => prepareReuseReview({proofFile,proofSHA256:writeProof(),startRequestId,call,workspace,...options});
  const resultFiles = () => fs.readdirSync(reviewDir).filter(file=>file !== trackedReviewSHA256+'.json');
  return {run, resultFiles, trackedReviewSHA256, original, proof, diagnosis, metadata, health,
    reconciled, localStart, stagedFiles, pathsInMods, effects, calls, onCall, tags};
}

test('joins independently reviewed plain and patched trees to original live Start and publishes an immutable amendment', async t => {
  const f = fixture(t);
  const result = await f.run();
  assert.equal(result.status,'prepared');
  assert.equal(result.nativeEffects,false);
  assert.equal(result.trackedReviewSHA256,f.trackedReviewSHA256);
  assert.equal(result.sessionId,sessionId);
  assert.equal(result.reusedOwnerCount,2);
  const bytes = fs.readFileSync(result.file);
  assert.equal(sha(bytes),result.reuseReviewSHA256);
  const {reusedOwners,...unchanged} = JSON.parse(bytes);
  assert.deepEqual(unchanged,f.original);
  assert.deepEqual(reusedOwners,f.proof.reuseProof.map(({tag,modId,archiveId,files})=>({tag,modId,archiveId,files})));
  assert.deepEqual(await f.run(),result);
  assert.deepEqual(f.resultFiles(),[path.basename(result.file)]);
  assert.deepEqual(f.effects,[]);
});

for (const [name,change,error] of [
  ['different selected archive',f=>{f.proof.reuseProof[0].canonicalDownloadId='other';},'CANONICAL_OWNER_DIFFERS'],
  ['changed canonical archive SHA',f=>{f.proof.reuseProof[0].canonicalArchiveSHA256=sha('other');},'CANONICAL_OWNER_DIFFERS'],
  ['changed patch record',f=>{f.proof.reuseProof[1].patches = [];},'PATCH_POSTIMAGE_DIFFERS'],
  ['missing postimage',f=>{f.proof.reuseProof[1].files[f.pathsInMods[1]]=sha('preimage');},'PATCH_POSTIMAGE_DIFFERS'],
  ['missing proof row',f=>{f.proof.reuseProof.pop();},'PROOF_COVERAGE_DIFFERS'],
  ['same user-visible session under a different Start',f=>{f.diagnosis.privateReview.startRequestId='different-start';},'SESSION_NOT_SETTLED'],
  ['unsettled renderer',f=>{f.diagnosis.privateReview.postprocessVerified=false;},'SESSION_NOT_SETTLED'],
  ['unresolved mutation',f=>{f.reconciled.interlock={};},'START_UNVERIFIED'],
  ['different on-disk Start',f=>{fs.writeFileSync(f.localStart,'{}');},'RUNTIME_RECEIPT_MISMATCH'],
  ['incompatible active profile',f=>{f.health.profileId='other';},'CONTEXT_CHANGED'],
]) test(`refuses ${name} without publishing`, async t => {
  const f = fixture(t);
  change(f);
  await assert.rejects(f.run(),new RegExp(error));
  assert.deepEqual(f.resultFiles(),[]);
});

test('reports mismatched and missing staged files without emitting expected bytes or a review',async t=>{
  const f = fixture(t);
  fs.writeFileSync(f.stagedFiles[0],'different');
  fs.unlinkSync(f.stagedFiles[1]);
  const result = await f.run();
  assert.equal(result.status,'staged_tree_differs');
  assert.deepEqual(result.differences.rows,[
    {tag:f.tags[0],file:f.pathsInMods[0],reason:'different_or_unreadable'},
    {tag:f.tags[1],file:f.pathsInMods[1],reason:'missing'},
  ]);
  assert.deepEqual(f.resultFiles(),[]);
});

test('detects an unexpected file and refuses to publish a partial owner proof',async t=>{
  const f = fixture(t);
  fs.writeFileSync(path.join(path.dirname(f.stagedFiles[0]),'extra.txt'),'extra');
  const result = await f.run();
  assert.equal(result.status,'staged_tree_differs');
  assert.equal(result.differences.inventoryChanged,true);
  assert.deepEqual(result.differences.rows,[{tag:f.tags[0],file:'r6/extra.txt',reason:'unexpected'}]);
  assert.deepEqual(f.resultFiles(),[]);
});

test('reports unexpected directories and links without traversing them',async t=>{
  const f = fixture(t);
  const ownerSubdir = path.dirname(f.stagedFiles[0]);
  const unexpected = path.join(ownerSubdir,'unexpected-folder');
  fs.mkdirSync(unexpected);
  fs.writeFileSync(path.join(unexpected,'must-not-observe.txt'),'extra');
  fs.symlinkSync(path.dirname(f.stagedFiles[1]),path.join(ownerSubdir,'unexpected-alias'),
    process.platform === 'win32' ? 'junction' : 'dir');
  const {status,differences} = await f.run();
  assert.equal(status,'staged_tree_differs');
  assert.deepEqual(differences.rows.map(row=>row.file).sort(),['r6/unexpected-alias','r6/unexpected-folder']);
  assert.ok(differences.rows.every(row=>row.tag === f.tags[0]));
  assert.deepEqual(f.resultFiles(),[]);
});

test('bounds unexpected path diagnostics and publishes no review',async t=>{
  const f = fixture(t);
  for (let index=0; index<25; index++) fs.writeFileSync(path.join(path.dirname(f.stagedFiles[0]),`extra-${index}.txt`),'extra');
  const {status,differences} = await f.run();
  assert.equal(status,'staged_tree_differs');
  assert.equal(differences.limitReached,true);
  assert.equal(differences.rows.length,20);
  assert.ok(differences.rows.every(row=>row.tag === f.tags[0] && /^r6\/extra-\d+\.txt$/.test(row.file)));
  assert.deepEqual(f.resultFiles(),[]);
});

test('malformed owner path cannot reveal another staged tree or publish evidence',async t=>{
  const f = fixture(t);
  f.metadata.raw.mods[1].installationPath = '../other-owner';
  const {status,differences} = await f.run();
  assert.equal(status,'staged_tree_differs');
  assert.ok(differences.rows.every(row=>f.pathsInMods.includes(row.file)));
  assert.deepEqual(f.resultFiles(),[]);
});

test('rejects native owner drift between physical walk and publication',async t=>{
  const f = fixture(t);
  let reads = 0;
  f.onCall.read_collection_release_state = () => {
    if (++reads === 2) f.metadata.raw.mods[1].recordSHA256 = sha('changed owner');
  };
  await assert.rejects(f.run(),/SESSION_OR_OWNER_CHANGED/);
  assert.deepEqual(f.resultFiles(),[]);
});

test('rejects a changed evidence SHA before any authenticated read',async t=>{
  const f = fixture(t);
  await assert.rejects(f.run({proofSHA256:sha('wrong evidence')}),/PROOF_SHA_MISMATCH/);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.resultFiles(),[]);
});
