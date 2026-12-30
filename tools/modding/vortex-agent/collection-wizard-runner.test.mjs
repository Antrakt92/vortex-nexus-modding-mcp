import assert from 'node:assert/strict';
import test from 'node:test';
import {runCollectionWizard} from './collection-wizard-runner.mjs';
import {clientRemote} from './bridge.mjs';
import receipts from './receipts.cjs';

const context = {gameId: 'cyberpunk2077', profileId: 'fixture', gamePath: 'F:/fixture/game',
  stagingPath: 'F:/fixture/staging', downloadPath: 'F:/fixture/download',
  filesystemIds: {gamePath: '1:1', stagingPath: '1:2', downloadPath: '1:3'}};
const collection = {modId: 'owner', archiveId: 'archive', collectionId: 1, revisionId: 2, revisionNumber: 3};
const args = {context, ...collection, apply: true, startRequestId: 'fixture_start', doneRequestId: 'fixture_done'};
const unused = {protocol: 'vortex-agent/1', attempt: null, completion: null, failure: null, interlock: null,
  receiptIssues: [], incompleteCompletionObserved: false, terminalOperationVerified: false, adapterTerminalReceiptObserved: false};
const operation = 'advance_collection_wizard';

function fixture() {
  const records = new Map(), writes = [];
  const state = {dialogCount: 0, phase: 'install_now', identity: collection, loseAck: false, hold: false};
  const call = async (name, input) => {
    switch (name) {
      case 'reconcile_operation': return records.get(input.requestId) ?? unused;
      case 'wait_for_collection_activity':
        return {status: 'snapshot', cursor: 'a'.repeat(64), nativeEffects: false,
          nativeDialog: {available: true, count: state.dialogCount},
          renderer: {available: true, prompts: {installNow: state.phase === 'install_now', done: state.phase === 'done'}}};
      case 'read_collection_wizard':
        return {status: 'ready', action: state.phase, gameId: context.gameId, profileId: context.profileId, ...state.identity};
      case operation: {
        const {action, requestId} = input;
        assert.equal(action, state.phase);
        assert.equal(records.has(requestId), false);
        writes.push(action);
        const common = {protocol: 'vortex-agent/1', receiptVersion: receipts.VERSION, operation, requestId,
          gameId: input.gameId, profileId: input.profileId, at: '2026-01-01T00:00:00.000Z'};
        const record = {...unused, attempt: {...common, parameters: structuredClone(input)}};
        records.set(requestId, record);
        if (!state.hold) {
          Object.assign(record, {terminalOperationVerified: true, adapterTerminalReceiptObserved: true,
            completion: {...common, ...state.identity, action, nativeTransitionVerified: true,
              trackedReviewSHA256: input.trackedReviewSHA256, verificationRequired: receipts.VERIFICATION,
              operationCompleted: true, diskDeploymentVerified: false,
              transition: action === 'install_now' ? 'started' : 'finished'}});
          state.phase = action === 'install_now' ? 'done' : 'closed';
        }
        if (state.loseAck) throw Error('LOST_RESPONSE');
        return {};
      }
      default: assert.fail(name);
    }
  };
  return {call, state, records, writes};
}

test('bridge validates by default and exposes a fixed tool without contacting Vortex', async () => {
  const response = await clientRemote('tools/call',
    {name: 'run_collection_wizard', arguments: {...args, apply: undefined}}, () => assert.fail('offline validation'));
  assert.equal(response.structuredContent.status, 'validated');
  assert.equal(response.structuredContent.diskDeploymentVerified, false);
  const collision = await clientRemote('tools/call',
    {name: 'run_collection_wizard', arguments: {...args, doneRequestId: args.startRequestId.toUpperCase()}},
    () => assert.fail('invalid request'));
  assert.equal(collision.structuredContent.code, 'INVALID_WIZARD_REQUEST');
});

test('lost acknowledgements and a repeated client invocation reconcile both original receipts', async () => {
  const f = fixture();
  f.state.loseAck = true;
  const first = await runCollectionWizard(args, f);
  assert.deepEqual(first.verified, ['install_now', 'done']);
  assert.equal(first.status, 'complete');
  assert.deepEqual(await runCollectionWizard(args, f), first);
  assert.deepEqual(f.writes, ['install_now', 'done']);
  const changed = await runCollectionWizard({...args, revisionId: 99}, f);
  assert.equal(changed.code, 'WIZARD_RECEIPT_UNCERTAIN');
  assert.equal(f.writes.length, 2);
});

test('a known host refusal is diagnostic only after an unused readback, without a second dispatch', async () => {
  for(const reason of ['GAME_RUNNING','untrusted transport text']){
    const f=fixture();
    let attempts=0, reads=0;
    const call=async(name,input)=>{
      if(name===operation){attempts++;throw Error(reason);}
      if(name==='reconcile_operation'&&attempts)reads++;
      return f.call(name,input);
    };
    const result=await runCollectionWizard(args,{call});
    assert.equal(result.code,'WIZARD_EFFECT_UNVERIFIED');
    assert.equal(result.observedRefusal,reason==='GAME_RUNNING'?reason:undefined);
    assert.deepEqual(result.verified,[]);
    assert.equal(attempts,1);
    assert.equal(reads,1);
  }
});

test('a late game refusal cannot override a held or completed receipt',async()=>{
  for(const hold of [true,false]){
    const f=fixture();
    f.state.hold=hold;
    const call=async(name,input)=>{
      const value=await f.call(name,input);
      if(name===operation)throw Error('GAME_RUNNING');
      return value;
    };
    const result=await runCollectionWizard(args,{call});
    assert.equal(result.observedRefusal,undefined);
    assert.equal(result.status,hold?'stopped':'complete');
    assert.deepEqual(f.writes,hold?['install_now']:['install_now','done']);
  }
});

test('Done cannot precede the verified Start completion, either on dispatch or resume', async () => {
  const f = fixture();
  const call = async (name, input) => {
    const response = await f.call(name, input);
    if (name === operation && input.action === 'install_now')
      f.records.get(input.requestId).completion.at = '2026-01-01T00:00:00.001Z';
    return response;
  };
  for (const code of ['WIZARD_EFFECT_UNVERIFIED', 'WIZARD_RECEIPT_UNCERTAIN']) {
    const result = await runCollectionWizard(args, {call});
    assert.equal(result.code, code);
    assert.deepEqual(result.verified, ['install_now']);
    assert.deepEqual(f.writes, ['install_now', 'done']);
  }
});

const trackedPreflightRequired = 'COLLECTION_WIZARD_REQUIRED_TRACKED_DISK_PROOF_REQUIRED';

function trackedFixture() {
  const f = fixture();
  const read = async (name, input) => {
    const response = await f.call(name, input);
    if (name !== 'read_collection_wizard' || f.state.phase !== 'install_now') return response;
    return {...response, status: 'held', phase: 'start', sourceAdmitted: true, bindingReady: true,
      writesAvailable: false, reason: trackedPreflightRequired};
  };
  return {...f, read};
}

test('a pinned tracked wizard proceeds from native disk-proof-required readiness to guarded advance', async () => {
  const f = trackedFixture();
  const digest = 'b'.repeat(64);
  const result = await runCollectionWizard({...args, trackedReviewSHA256: digest, waitMs: 1000}, f);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.verified, ['install_now', 'done']);
  assert.deepEqual(f.writes, ['install_now', 'done']);
  for (const record of f.records.values()) assert.equal(record.attempt.parameters.trackedReviewSHA256, digest);
});

test('tracked disk preflight requires a digest and the same collection identity', async () => {
  const f = trackedFixture();
  assert.equal((await runCollectionWizard({...args, waitMs: 1000}, f)).code, trackedPreflightRequired);
  f.state.identity = {...collection, revisionId: 99};
  assert.equal((await runCollectionWizard({...args, trackedReviewSHA256: 'b'.repeat(64), waitMs: 1000}, f)).code,
    'WIZARD_IDENTITY_CHANGED');
  assert.deepEqual(f.writes, []);
});

test('uncertain native acceptance halts both the immediate run and subsequent resumption', async () => {
  const f = fixture();
  f.state.hold = true;
  f.state.loseAck = true;
  assert.equal((await runCollectionWizard(args, f)).code, 'WIZARD_EFFECT_UNVERIFIED');
  assert.equal((await runCollectionWizard(args, f)).code, 'WIZARD_RECEIPT_UNCERTAIN');
  assert.deepEqual(f.writes, ['install_now']);
});

test('a contradictory terminal wizard receipt blocks Done even if the host marks it verified', async () => {
  for (const change of [
    record => {record.attempt.requestId = 'wrong_attempt';},
    record => {record.completion.profileId = 'wrong-profile';},
    record => {record.completion.revisionId++;},
    record => {record.completion.archiveId = 'wrong-archive';},
    record => {record.completion.trackedReviewSHA256 = 'a'.repeat(64);},
    record => {record.completion.diskDeploymentVerified = true;},
  ]) {
    const f = fixture();
    const call = async (name, input) => {
      const value = await f.call(name, input);
      if (name === operation && input.action === 'install_now') change(f.records.get(input.requestId));
      return value;
    };
    const result = await runCollectionWizard(args, {call});
    assert.equal(result.code, 'WIZARD_EFFECT_UNVERIFIED');
    assert.deepEqual(result.verified, []);
    assert.equal((await runCollectionWizard(args, f)).code, 'WIZARD_RECEIPT_UNCERTAIN');
    assert.deepEqual(f.writes, ['install_now']);
  }
});

test('a native dialog pauses after verified Install Now and can be resumed with the same IDs', async () => {
  const f = fixture();
  const call = async (name, input) => {
    const value = await f.call(name, input);
    if (name === operation && input.action === 'install_now') f.state.dialogCount = 1;
    return value;
  };
  const stopped = await runCollectionWizard(args, {call});
  assert.equal(stopped.code, 'NATIVE_DIALOG_PENDING');
  assert.deepEqual(stopped.verified, ['install_now']);
  f.state.dialogCount = 0;
  assert.equal((await runCollectionWizard(args, {call})).status, 'complete');
  assert.deepEqual(f.writes, ['install_now', 'done']);
});

test('wrong collection identity and cancellation never produce native effects', async () => {
  const f = fixture();
  f.state.identity = {...collection, revisionId: 42};
  assert.equal((await runCollectionWizard(args, f)).code, 'WIZARD_IDENTITY_CHANGED');
  const controller = new AbortController();
  const read = (name, data) => {
    if (name === 'read_collection_wizard') controller.abort();
    return f.call(name, data);
  };
  f.state.identity = collection;
  assert.equal((await runCollectionWizard(args, {call: f.call, read, signal: controller.signal})).code, 'WIZARD_CANCELLED');
  assert.deepEqual(f.writes, []);
});

for (const action of ['install_now', 'done']) {
  for (const reason of ['WIZARD_CANCELLED', 'WIZARD_WAIT_EXPIRED']) {
    test(action + ' checks ' + reason + ' after asynchronous write preparation', async t => {
      const f = fixture(), controller = new AbortController();
      const clock = t.mock.method(performance, 'now', () => 0);
      const call = async (name, input, beforeSend) => {
        if (name === operation && input.action === action) {
          await Promise.resolve();
          if (reason === 'WIZARD_CANCELLED') controller.abort();
          else clock.mock.mockImplementation(() => 1000);
          beforeSend?.(true);
        }
        return f.call(name, input);
      };
      const result = await runCollectionWizard({...args, waitMs: 1000}, {call, signal: controller.signal});
      const expected = action === 'done' ? ['install_now'] : [];
      assert.deepEqual(f.writes, expected);
      assert.deepEqual(result.verified, expected);
      assert.equal(result.code, reason);
      assert.equal((await runCollectionWizard(args, f)).status, 'complete');
      assert.deepEqual(f.writes, ['install_now', 'done']);
    });
  }

  test(action + ' still reconciles an in-flight write after cancellation', async () => {
    const f = fixture(), controller = new AbortController();
    const call = async (name, input, beforeSend) => {
      if (name === operation && input.action === action) {
        beforeSend?.(true);
        await f.call(name, input);
        controller.abort();
        throw Error('WIZARD_CANCELLED_BEFORE_DISPATCH');
      }
      return f.call(name, input);
    };
    const result = await runCollectionWizard(args, {call, signal: controller.signal});
    assert.deepEqual(f.writes, action === 'done' ? ['install_now', 'done'] : ['install_now']);
    assert.deepEqual(result.verified, f.writes);
    assert.equal(result.status, action === 'done' ? 'complete' : 'stopped');
  });
}

test('bridge stops a stalled read at the observation deadline', async () => {
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    const reply = await clientRemote('tools/call',
      {name: 'run_collection_wizard', arguments: {...args, waitMs: 1000}},
      (_method, params) => {
        assert.equal(params.name, 'reconcile_operation');
        return new Promise(() => {});
      });
    assert.equal(reply.structuredContent.code, 'WIZARD_WAIT_EXPIRED');
  } finally { clearTimeout(keepAlive); }
});
