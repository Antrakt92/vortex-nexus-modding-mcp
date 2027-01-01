import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {collectReleaseState, runReleaseInstallation} from './collect-release-state.mjs';
import {collectionWorkflowStatus, registerCollectionWorkflow, runCollectionWorkflow} from './collection-workflow.mjs';
import downloads from './download-identity.cjs';
import fixtureTools from './test-fixture-directory.cjs';
import receipts from './receipts.cjs';
import releaseProjection from './collection-release-state.cjs';
import {readReleaseWithPrivateRoots} from './private-collection-activation.cjs';

const scratch = fileURLToPath(new URL('../../../local-state/', import.meta.url));
const memberCount = 244;
const pathCount = process.env.VORTEX_WORKFLOW_LARGE_FIXTURE === '1' ? 1365 : memberCount;
const downloadCount = 461;
const steps = {
  stage:'stage_reviewed_collection', start:'start_reviewed_private_collection',
  finish:'finish_reviewed_private_collection', deploy:'deploy_mods', conflicts:'refresh_private_collection_conflicts',
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = async file => JSON.parse(await fs.readFile(file,'utf8'));
const identity = async file => {
  const {dev,ino} = await fs.lstat(file,{bigint:true});
  return `${dev}:${ino}`;
};
const emptyReceipt = {protocol:'vortex-agent/1',attempt:null,completion:null,failure:null,interlock:null,
  receiptIssues:[],incompleteCompletionObserved:false,adapterTerminalReceiptObserved:false,terminalOperationVerified:false};

async function writePinned(file, record) {
  const bytes = JSON.stringify(record);
  await fs.writeFile(file,bytes,{flag:'wx'});
  return {path:file,sha256:sha(bytes)};
}

async function benchmarkFixture(t, {dropReplies = [], delayStartReceipt = false, unknownDeploy = false} = {}) {
  const setupAt = performance.now();
  const directory = fixtureTools.fixtureDirectory(t, scratch, 'collection-benchmark-');
  const gamePath = path.join(directory,'game'), stagingPath = path.join(directory,'stage');
  const downloadPath = path.join(directory,'downloads'), evidence = path.join(directory,'evidence');
  const relative = 'archive/pc/mod';
  for (const dir of [path.join(gamePath,relative),path.join(gamePath,'bin/x64/plugins/cyber_engine_tweaks/mods'),
    path.join(gamePath,'red4ext/plugins'),stagingPath,downloadPath]) await fs.mkdir(dir,{recursive:true});
  const context = {gameId:'cyberpunk2077',profileId:'fixture-active',gamePath,stagingPath,downloadPath,
    filesystemIds:{gamePath:await identity(gamePath),stagingPath:await identity(stagingPath),downloadPath:await identity(downloadPath)}};
  const files = [];
  for (let index = 0; index < pathCount; index++) {
    const owner = `Synthetic-Owner-${index % memberCount}`;
    const destination = `${relative}/member-${index}.archive`;
    const stage = path.join(stagingPath, owner, destination);
    const payload = Buffer.from(`synthetic archive member ${index}\n`.repeat(16));
    await fs.mkdir(path.dirname(stage),{recursive:true});
    await fs.writeFile(stage,payload,{flag:'wx'});
    files.push({path:destination,owner,bytes:payload.length,sha256:sha(payload)});
  }
  const writeManifest = async selected => {
    const manifest = {gameId:context.gameId,deploymentMethod:'hardlink_activator',targetPath:gamePath,stagingPath,
      files:selected.map(file => ({relPath:file.path,source:file.owner,target:''}))};
    const data = JSON.stringify(manifest);
    await fs.writeFile(path.join(gamePath,'vortex.deployment.json'),data);
    return sha(data);
  };
  await fs.link(path.join(stagingPath,files[0].owner,files[0].path),path.join(gamePath,files[0].path));
  const manifestSHA256 = await writeManifest(files.slice(0,1));
  const setting = path.join(gamePath,'synthetic.ini');
  await fs.writeFile(setting,'baseline=true\n');
  const candidatePath = path.join(directory,'candidate.zip'), candidateData = 'modeled collection archive pin';
  await fs.writeFile(candidatePath,candidateData,{flag:'wx'});
  const candidate = {path:candidatePath,sha256:sha(candidateData)};
  const expected = await writePinned(path.join(directory,'expected.json'),{
    schema:'collection-expected-deployment/1',candidateSHA256:candidate.sha256,files});
  const root = {modId:'synthetic-collection',trackedReviewSHA256:sha('review pin')};
  const owner = {...root,downloadId:'synthetic-collection-download'};
  let requests;
  const selectedIds = [];
  const rawDownloads = Object.fromEntries(Array.from({length:downloadCount},(_,index) => {
    const ids = {gameId:context.gameId,modId:1000+index,fileId:2000+index};
    return [`synthetic-${index}`,{game:[context.gameId],state:'finished',modInfo:{nexus:{ids}}}];
  }));
  const owners = new Set(files.map(file => file.owner));
  assert.equal(owners.size,memberCount);
  const state = {
    settings:{automation:{deploy:false,install:false,enable:false,start:false,minimized:true}},
    persistent:{
      mods:{[context.gameId]:Object.fromEntries([...owners].map(id => [id,{id,state:'installed'}]))},
      profiles:{[context.profileId]:{gameId:context.gameId,
        modState:Object.fromEntries([...owners].map(id => [id,{enabled:true}]))}},
      downloads:{files:rawDownloads},
    },
  };
  const selectors = {activeGameId:()=>context.gameId,activeProfileId:()=>context.profileId};
  const metrics = {setupMs:performance.now()-setupAt,downloadIdentityJoinMs:0,baselineMs:0,releaseMs:[],
    snapshotMs:[],rpcCounts:{},effectMs:{},lostReplies:[],transportInstances:0};
  const records = new Map(), effectOrder = [];
  let membersReady = false, bound = false, deferredStartReceipt;
  const transport = () => {
    metrics.transportInstances++;
    return async (name, args) => {
      metrics.rpcCounts[name] = (metrics.rpcCounts[name] ?? 0)+1;
      if (name === 'health') return {...context,protocol:'vortex-agent/1',privateRootCheckVersion:1};
      if (name === 'read_collection_release_state') {
        const read=args.includePrivateRoots ? readReleaseWithPrivateRoots : releaseProjection.readCollectionReleaseState;
        return read({getState:()=>state},selectors,args);
      }
      if (name === 'read_private_collection_start') return {...args,status:'ready',nativeEffects:false};
      if (name === 'read_private_collection_patch_readiness') return {...args,status:'ready',nativeEffects:false,blockingTargets:0,rows:[]};
      if (name === 'wait_for_collection_activity') return {
        collectionSession:{available:true,present:bound,stalled:false,counters:{totalRequired:memberCount,
          installedCount:membersReady ? memberCount : 0,failedCount:0,ignoredCount:0,totalOptional:0}},
        nativeDialog:{available:true,count:0},
        renderer:{available:true,prompts:{installNow:false,done:bound && membersReady,downloadUpdate:false}},
      };
      if (name === 'diagnose_collection_install') return {status:'observed',sessionId:'fixture-session',
        issueCount:0,requiredIssueCount:0,issuesTruncated:false,issues:[],
        gameId:context.gameId,profileId:context.profileId,collectionModId:args.collectionModId,nativeEffects:false,
        dialogQueue:{count:0},collectionSession:{available:true,present:bound,stalled:false,counters:{totalRequired:memberCount,
          installedCount:membersReady ? memberCount : 0,failedCount:0,ignoredCount:0,totalOptional:0}},
        privateReview:{startRequestId:requests.start,doneControlReady:membersReady,archiveMismatchCount:0,postprocessRequired:false}};
      if (name === 'reconcile_operation') return records.get(args.requestId) ?? emptyReceipt;

      const step = Object.keys(steps).find(id => steps[id] === name);
      assert.ok(step,`unexpected call: ${name}`);
      assert.equal(args.requestId,requests[step]);
      assert.equal(effectOrder.includes(step),false,`replayed ${step}`);
      const intent = await read(path.join(evidence,`RELEASE-INTENT-${args.requestId}.json`));
      assert.equal(intent.step,step);
      assert.equal(intent.requestId,args.requestId);
      effectOrder.push(step);
      const effectAt = performance.now();
      const at = new Date().toISOString();
      const identity = {protocol:'vortex-agent/1',receiptVersion:receipts.VERSION,
        requestId:args.requestId,operation:name,gameId:args.gameId,profileId:args.profileId};
      const attempt = {...identity,at,parameters:args};
      if (step === 'deploy' && unknownDeploy) {
        metrics.lostReplies.push('deploy-before-terminal');
        throw Error('modeled transport loss with no terminal receipt');
      }

      const results = {
        stage:{...owner,enabled:false,installedRecordVerified:true,payloadFilesVerified:1},
        start:{...owner,stageRequestId:requests.stage,started:true,sessionId:'fixture-session',
          rejectedUnaddressableVote:true,requiredCount:memberCount,installationCompleted:false},
        finish:{...owner,sessionId:'fixture-session',transition:'finished',nativeTransitionVerified:true},
        deploy:{deploymentPromiseResolved:true},
        conflicts:{...owner,recalculationVerified:true,count:0,hasUnsolvedConflicts:false,
          manifestSHA256:args.manifestSHA256},
      };
      if (step === 'stage') {
        const {gameId} = context;
        state.persistent.mods[gameId][root.modId] = {id:root.modId,state:'installed',
          installationPath:root.modId,type:'collection',archiveId:owner.downloadId};
        rawDownloads[owner.downloadId] = {state:'finished',game:[gameId],localPath:root.modId+'.zip',
          installed:{gameId,modId:root.modId}};
      } else if (step === 'start') {
        state.persistent.profiles[context.profileId].modState[root.modId] = {enabled:true};
        bound = true;
        const joinedAt = performance.now();
        const lookup = downloads.matchingDownloadIndex(rawDownloads, {}, {});
        for (let index = 0; index < memberCount; index++) {
          const matches = lookup({gameId:context.gameId,nexusModId:1000+index,nexusFileId:2000+index});
          assert.equal(matches.length,1);
          assert.equal(matches[0][0],`synthetic-${index}`);
          selectedIds.push(matches[0][0]);
        }
        metrics.downloadIdentityJoinMs = performance.now()-joinedAt;
      } else if (step === 'finish') {
        assert.equal(args.startRequestId,requests.start);
        assert.equal(args.sessionId,'fixture-session');
        bound = false;
      } else if (step === 'deploy') {
        for (const file of files.slice(1)) await fs.link(path.join(stagingPath,file.owner,file.path),path.join(gamePath,file.path));
        await writeManifest(files);
      }
      const completion = {...identity,at:new Date().toISOString(),operationCompleted:true,diskDeploymentVerified:false,
        verificationRequired:receipts.VERIFICATION,...results[step]};
      assert.ok(receipts.validAttempt(attempt),`invalid modeled ${step} attempt`);
      assert.ok(receipts.validCompletion(completion,attempt),`invalid modeled ${step} completion`);
      const observedReceipt = {...emptyReceipt,attempt,completion,
        adapterTerminalReceiptObserved:true,terminalOperationVerified:true};
      if (step === 'start' && delayStartReceipt) deferredStartReceipt = observedReceipt;
      else records.set(args.requestId,observedReceipt);
      metrics.effectMs[step] = performance.now()-effectAt;
      if (dropReplies.includes(step)) {
        metrics.lostReplies.push(step);
        throw Error('modeled loss of successful native reply');
      }
      return completion;
    };
  };
  const input = await writePinned(path.join(directory,'input.json'),{schema:'read-capture-disk-input/1',health:context,
    observedAtUTC:new Date().toISOString(),manifestSHA256,preferenceCandidates:[setting]});
  const baselineAt = performance.now();
  const baseline = await collectReleaseState({input:input.path,inputSHA256:input.sha256,output:evidence,candidate,call:transport()});
  metrics.baselineMs = performance.now()-baselineAt;
  const before = {path:baseline.file,sha256:baseline.sha256};
  await fs.mkdir(path.join(directory,'local-state'));
  const plan = await writePinned(path.join(directory,'workflow.json'),{
    schema:'collection-workflow/1',before,root,deployment:{expected},
  });
  const registered = await registerCollectionWorkflow({file:plan.path,sha256:plan.sha256,workspace:directory});
  assert.equal(registered.status,'registered');
  assert.equal(registered.nativeEffects,false);
  assert.match(registered.workflowId,/^[a-f0-9]{64}$/);
  const workflow = {workflowId:registered.workflowId,workspace:directory};
  requests = Object.fromEntries(Object.keys(steps).map(step => [step,`cw_${workflow.workflowId}_${step}`]));
  const inspect = () => collectionWorkflowStatus({...workflow,call:transport()});
  const resume = async () => {
    const started = performance.now();
    const result = await runCollectionWorkflow({...workflow,call:transport(),waitMs:0,
      run:options => runReleaseInstallation({...options,takeSnapshot:async args => {
        const snapshotAt = performance.now();
        const snapshot = await collectReleaseState(args);
        metrics.snapshotMs.push(performance.now()-snapshotAt);
        return snapshot;
      }})});
    assert.equal(result.workflowId,workflow.workflowId);
    metrics.releaseMs.push({status:result.status,elapsedMs:performance.now()-started});
    return result;
  };
  return {resume,inspect,evidence,files,metrics,records,requests,selectedIds,effectOrder,
    ready() { membersReady = true; },
    publishStartReceipt() {
      assert.ok(deferredStartReceipt);
      records.set(requests.start,deferredStartReceipt);
      deferredStartReceipt = undefined;
    }};
}

test('modeled 244-member workflow preserves ownership and reconciles lost Start, Done and Deploy replies', async t => {
  const f = await benchmarkFixture(t,{dropReplies:['start','finish','deploy'],delayStartReceipt:true});
  const lostStart = await f.resume();
  assert.equal(lostStart.status,'reconciliation_required');
  assert.deepEqual(lostStart.next,{step:'start',requestId:f.requests.start});
  assert.deepEqual(await f.resume(),lostStart);
  assert.deepEqual(f.effectOrder,['stage','start']);
  const startIntent = await read(path.join(f.evidence,`RELEASE-INTENT-${f.requests.start}.json`));
  assert.equal(startIntent.requestId,f.requests.start);
  assert.equal(f.records.has(f.requests.start),false);
  f.publishStartReceipt();
  assert.equal((await f.resume()).status,'waiting_for_members');
  assert.equal((await f.inspect()).next.requestId,f.requests.finish);
  assert.deepEqual(f.effectOrder,['stage','start']);
  await assert.rejects(fs.lstat(path.join(f.evidence,`RELEASE-INTENT-${f.requests.finish}.json`)),{code:'ENOENT'});
  assert.equal(f.selectedIds.length,memberCount);
  assert.equal(new Set(f.selectedIds).size,memberCount);

  f.ready();
  const result = await f.resume();
  assert.equal(result.status,'native_chain_ready');
  const finalChain = await read(result.chain.file);
  const finalState = await read(finalChain.after.path);
  const proof = await read(finalState.disk.path);
  assert.equal(finalState.state.raw.mods.length,memberCount+1);
  assert.equal(finalState.state.raw.downloads.length,downloadCount+1);
  const collection=finalState.state.raw.mods.find(mod=>mod.type==='collection');
  assert.equal(collection.enabled,true);
  assert.equal(collection.archiveId,'synthetic-collection-download');
  assert.equal(proof.records.length,pathCount);
  assert.equal(new Set(proof.records.map(file => file.nodeId)).size,pathCount);
  for (const [index,file] of proof.records.entries()) {
    assert.equal(file.sha256,f.files[index].sha256);
    assert.equal(file.bytes,f.files[index].bytes);
    assert.ok(file.links >= 2);
    assert.equal(await identity(file.game),await identity(file.stage));
  }
  assert.deepEqual(await f.resume(),result);
  assert.deepEqual(f.effectOrder,Object.keys(steps));
  assert.deepEqual(f.metrics.lostReplies,['start','finish','deploy']);
  assert.equal(f.records.size,Object.keys(steps).length);
  assert.ok(f.metrics.transportInstances >= 6);
  assert.ok(f.metrics.rpcCounts.reconcile_operation <= 110,'receipt reads should remain bounded on the 244-member run');
  t.diagnostic(JSON.stringify({fixture:'modeled-vortex-with-real-fixture-filesystem',
    memberCount,downloadCount,physicalOwnerPairs:proof.records.length,...f.metrics}));
});

test('modeled transport loss after the Deploy intent with no receipt holds the same request on new clients', async t => {
  const f = await benchmarkFixture(t,{unknownDeploy:true});
  assert.equal((await f.resume()).status,'waiting_for_members');
  f.ready();
  const held = await f.resume();
  assert.equal(held.status,'reconciliation_required');
  assert.deepEqual(held.next,{step:'deploy',requestId:f.requests.deploy});
  assert.deepEqual(held.completed,['stage','start','finish']);
  const intent = await read(path.join(f.evidence,`RELEASE-INTENT-${f.requests.deploy}.json`));
  assert.equal(intent.requestId,f.requests.deploy);
  assert.equal(f.records.has(f.requests.deploy),false);
  assert.ok(f.records.has(f.requests.finish));
  assert.equal((await f.inspect()).next.requestId,f.requests.deploy);
  assert.deepEqual(await f.resume(),held);
  assert.deepEqual(f.effectOrder,['stage','start','finish','deploy']);
  assert.deepEqual(f.metrics.lostReplies,['deploy-before-terminal']);
  await assert.rejects(fs.lstat(path.join(f.evidence,`RELEASE-INTENT-${f.requests.conflicts}.json`)),{code:'ENOENT'});
});
