import test from 'node:test';
import assert from 'node:assert/strict';
import {combinePlans, groupResults} from './plan-group.mjs';
import {canonicalPlanId} from './plan-journal.mjs';
import {switchPlan} from './owner-switch.cjs';
import {runPlan} from './session.mjs';

const local = name => ({version: 1, context: {gameId: 'cyberpunk2077', profileId: 'profile', gamePath: 'F:/Game',
  stagingPath: 'F:/Stage', downloadPath: 'D:/Downloads', filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '4:5'}},
steps: [
  {operation: 'install_local_archive', requestId: 'install_' + name, size: 53,
    archivePath: 'F:/Builds/' + name + '.zip', sha256: name[0].repeat(64)},
  {operation: 'set_mods_enabled', requestId: 'activate_' + name, modIds: [name], enabled: true},
], deploy: {requestId: 'deploy_shared'}});

test('group preserves each install/enable sequence, detaches inputs and plans one shared deployment', async () => {
  const sources = ['a', 'b', 'c'].map(local);
  const {plan, members} = combinePlans(sources);
  assert.deepEqual(members.map(member => member.sourcePlanId), sources.map(canonicalPlanId));
  sources[0].steps[0].size++;
  sources[1].steps[1].modIds.push('a');
  assert.equal(plan.steps[0].size, 53);
  assert.deepEqual(plan.steps[4].modIds, ['b']);
  const result = await runPlan(plan);
  assert.deepEqual(result.requestIds, ['install_a','install_b','install_c','activate_a','activate_b','activate_c','deploy_shared']);
  assert.deepEqual(groupResults(members, result).map(row => row.status), Array(3).fill('validated'));
  assert.deepEqual(members[1].requestIds, ['install_b', 'activate_b', 'deploy_shared']);
});

test('reject context drift, lost deploy consent, ID alias, owner aliases, shared bytes and switch plans', () => {
  const a = local('a');
  const reject = (edit, reason) => {
    const b = local('b');
    edit(b);
    assert.throws(() => combinePlans([a,b]), reason);
  };
  reject(b => b.context.profileId = 'other', /CONTEXT_MISMATCH/);
  reject(b => b.context.filesystemIds.gamePath = '1:4', /CONTEXT_MISMATCH/);
  reject(b => b.deploy = null, /DEPLOY_MISMATCH/);
  reject(b => b.deploy.requestId = 'other_deploy', /DEPLOY_MISMATCH/);
  reject(b => b.steps[0].requestId = 'ACTIVATE_A', /DUPLICATE_REQUEST_ID/);
  reject(b => b.steps[0].archivePath = 'D:/Other/A.zip', /OVERLAP/);
  reject(b => b.steps[0].sha256 = 'a'.repeat(64), /OVERLAP/);
  reject(b => b.steps[1].modIds = ['A'], /OVERLAP/);
  reject(b => b.steps[1].modIds = ['a.'], /OWNER_INVALID/);
  const digest = '3'.repeat(64);
  const guarded = switchPlan(a.context, {requestPrefix:'reviewed-test', pairs:[{priorId:'old',nextId:'new'}],
    stateSHA256:digest, lifecycleSHA256:digest, manifestSHA256:digest, filesSHA256:digest});
  assert.throws(() => combinePlans([a, guarded]), /PLAN_GROUP_UNSUPPORTED/);
});

test('enforce source count, merged plan limits and distinct Nexus file IDs', () => {
  const a = local('a'), b = local('b');
  assert.throws(() => combinePlans([a]), /GROUP_SIZE/);
  assert.throws(() => combinePlans(Array(11).fill(a)), /GROUP_SIZE/);
  const download = i => ({operation:'download_nexus', requestId:'download_' + i, nexusModId:i,
    nexusFileId:i, size:123, sha256:i.toString(16).padStart(64,'0'), reuseOnly:true});
  a.steps = [download(1)];
  b.steps = [download(2)];
  a.deploy = b.deploy = null;
  assert.equal(combinePlans([a,b]).plan.deploy, null);
  b.steps[0].nexusFileId = 1;
  assert.throws(() => combinePlans([a,b]), /OVERLAP/);
  b.steps = Array.from({length:100}, (_,i) => download(i+2));
  assert.throws(() => combinePlans([a,b]), /INVALID_PLAN_STEPS/);
});

test('verified prefixes stay attributable after a stop and never imply successful deployment', () => {
  const {members} = combinePlans([local('a'),local('b')]);
  const completed = ['install_a','install_b','activate_a','activate_b','deploy_shared']
    .map(requestId => ({requestId, adapterReceiptVerified:true}));
  const reports = groupResults(members, {status:'completed', completed});
  assert.ok(reports.every(row => row.status === 'completed' && !row.diskDeploymentVerified));
  completed[2].adapterReceiptVerified = false;
  const stopped = groupResults(members, {status:'stopped', completed:completed.slice(0,3)});
  assert.deepEqual(stopped.map(row => row.completedRequestIds), [['install_a'], ['install_b']]);
  assert.ok(stopped.every(row => row.status === 'stopped'));
});

test('an occupied shared deploy receipt stops the complete group before any install intent', async () => {
  const {plan, members} = combinePlans([local('a'),local('b')]);
  const events = [];
  const journal = {begin: input => ({planId: canonicalPlanId(input),
    intent() { events.push('intent'); }, observed() { events.push('observed'); },
    finish(status) { events.push(status); }})};
  const result = await runPlan(plan, {apply:true, journal, call:async (name, {requestId}) => {
    events.push(name);
    return {protocol:'vortex-agent/1', receiptIssues:[], incompleteCompletionObserved:false,
      adapterTerminalReceiptObserved:false, terminalOperationVerified:false, interlock:null,
      attempt:requestId === 'deploy_shared' ? {requestId} : null, completion:null, failure:null};
  }});
  assert.equal(result.code, 'REQUEST_ID_USED_OR_RECEIPT_UNCERTAIN');
  assert.equal(result.requestId, 'deploy_shared');
  assert.deepEqual(events, [...Array(5).fill('reconcile_operation'), 'stopped']);
  assert.ok(groupResults(members, result).every(row => row.status === 'stopped' && !row.completedRequestIds.length));
});
