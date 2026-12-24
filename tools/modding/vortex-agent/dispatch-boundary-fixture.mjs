import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {handler} from './bridge.mjs';
import {createToolCaller} from './session.mjs';
import credential from './credential.cjs';
import {canonicalPlanId, createPlanJournal} from './plan-journal.mjs';
import {fixtureDirectory} from './test-fixture-directory.cjs';

const unused = {protocol: 'vortex-agent/1', receiptIssues: [], incompleteCompletionObserved: false,
  adapterTerminalReceiptObserved: false, terminalOperationVerified: false,
  attempt: null, completion: null, failure: null, interlock: null};

// Use the real HTTP transport with only the credential and fetch boundaries
// mocked. A recorded intent does not prove that the request has left the bridge.
export function registerDispatchBoundaryTests(batchInventory, batchFixture) {
  test('library readers may pass their observation signal as the third argument', async t => {
    t.mock.method(credential,'readToken',async ()=>'synthetic');
    t.mock.method(globalThis,'fetch',async ()=>Response.json({jsonrpc:'2.0',id:1,
      result:{content:[{type:'text',text:'{"protocol":"vortex-agent/1"}'}]}}));
    const reply=await createToolCaller()('health',{},new AbortController().signal);
    assert.equal(reply.protocol,'vortex-agent/1');
  });
  for (const first of ['zip', 'rar5']) for (const phase of ['during fetch','during writer credential lookup','during failed credential lookup']) {
    const dispatched=phase==='during fetch';
    test('run_mod_plan cancels ' + first + ' ' + phase, {timeout: 5000}, async t => {
      const inventory = batchInventory(), {plan, context} = batchFixture();
      const {steps} = plan;
      if (first === 'rar5') steps.reverse();
      const planId = canonicalPlanId(plan);
      const journal = createPlanJournal({root: path.join(fixtureDirectory(t, tmpdir(), 'dispatch-'), 'journal')});
      const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
      const writes = [], readsAfterWrite = [];
      const hold = () => {waiting.resolve(); return resume.promise;};
      t.mock.method(credential, 'readToken', async () => {
        if (!dispatched && !writes.length && journal.read(planId)?.pending === 0) {
          await hold();
          if (phase==='during failed credential lookup') throw Error('unavailable');
        }
        return 'synthetic';
      });
      t.mock.method(globalThis, 'fetch', async (_, {body, signal}) => {
        const {method, params} = JSON.parse(body);
        const reply = result => Response.json({jsonrpc: '2.0', id: 1, result});
        const text = value => reply({content: [{type: 'text', text: JSON.stringify(value)}]});
        if (method === 'tools/list') return reply(inventory);
        if (params.name === 'health') return text({protocol: 'vortex-agent/1', ...context});
        if (params.name === 'read_tracked_nexus_batch_plan') return text(plan);
        if (params.name === 'reconcile_operation') {
          if (writes.length) readsAfterWrite.push(params.arguments);
          return text(unused);
        }
        writes.push({params, signal});
        if (dispatched) await hold();
        return new Response(null, {status: 503});
      });
      const handle = handler(undefined, {journal});
      assert.ok((await handle({jsonrpc: '2.0', id: 1, method: 'initialize'})).result);
      const running = handle({jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: {name: 'run_mod_plan', arguments: {plan, apply: true}}});
      try {
        assert.equal(await Promise.race([waiting.promise, running]), undefined);
        assert.equal(journal.read(planId).pending, 0);
        await handle({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 2}});
      } finally {resume.resolve();}
      const result = (await running).result.structuredContent, record = journal.read(planId);
      assert.equal(record.state, 'stopped');
      assert.deepEqual(record.events.map(event => event.kind), ['intent', 'terminal']);
      assert.equal(result.status, 'stopped');
      assert.equal(result.requestId, steps[0].requestId);
      assert.equal(writes.length, dispatched ? 1 : 0);
      assert.equal(result.invocationAttempted, dispatched);
      if (dispatched) {
        assert.equal(writes[0].signal.aborted, false);
        assert.deepEqual(writes[0].params, {name: steps[0].operation, arguments: record.events[0].args});
        assert.deepEqual(readsAfterWrite, [{requestId: steps[0].requestId}]);
        assert.equal(result.reconciliation.terminalOperationVerified, false);
      } else {
        assert.equal(result.code, 'PLAN_CANCELLED');
        assert.equal(record.terminal.code, 'PLAN_CANCELLED');
      }
    });
  }
}
