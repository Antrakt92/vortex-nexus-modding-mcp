import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectSession, inspectDownloadSession, readInventoryPages} from './session.mjs';

const gameId = 'cyberpunk2077';
const health = {protocol: 'vortex-agent/1', gameId, inventoryPageVersion: 1, profileId: 'active',
  gamePath: 'F:/Games/Cyberpunk', stagingPath: 'F:/Stage', downloadPath: 'F:/Downloads',
  filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '1:4'}};
const generationSHA256 = 'a'.repeat(64);
function fixture(total, mutate = () => {}) {
  const calls = [];
  let responses = 0;
  async function call(tool, args) {
    if (tool === 'health') return {...health, inventoryPageVersion: ++responses > 1 && mutate === null ? undefined : 1};
    if (tool !== 'read_inventory_page') return [];
    calls.push(args);
    const {kind, offset} = args;
    const rows = Array.from({length: Math.min(500, total - offset)}, (_, i) => ({id: 'item-' + (i + offset),
      ...(kind === 'list_downloads' ? {state:'finished'} : {enabled:false,installed:true})}));
    const page = {kind, offset, gameId, generationSHA256, total, rows};
    mutate?.(page);
    return page;
  }
  return {call, calls, gameId};
}

test('complete paged inventories include the boundary row without an extra request', async () => {
  for (const total of [0, 499, 500, 501, 605, 1000, 10000]) {
    const source = fixture(total);
    const snapshot = await inspectSession(source);
    assert.equal(snapshot.status, 'ok');
    assert.equal(snapshot.inventoryLimit, 10000);
    assert.equal(snapshot.snapshotAtomic, false);
    for (const kind of ['list_downloads', 'list_mods']) {
      const expected = [{kind, gameId, offset: 0}];
      for (let offset = 500; offset < total; offset += 500) expected.push({kind, gameId, offset, generationSHA256});
      assert.deepEqual(source.calls.filter(row => row.kind === kind), expected);
      assert.equal(snapshot.results[kind].length, total);
      if (total) assert.equal(snapshot.results[kind].at(-1).id, 'item-' + (total - 1));
    }
  }
});

test('reject incomplete, duplicate, malformed and cross-generation responses as a whole', async () => {
  for (const mutate of [
    p => p.rows.pop(), p => p.rows.push({id:'extra'}), p => p.total = 10001, p => p.total = 605.5,
    p => p.gameId = 'other', p => p.kind = 'list_mods', p => p.offset++, p => p.generationSHA256 = 'bad',
    p => p.rows[0] = null, p => p.rows[0].id = '', p => p.rows[0].id = 5,
    p => { if (p.offset) p.rows[0].id = 'item-1'; },
    p => { if (p.offset) p.total++; },
    p => { if (p.offset) p.generationSHA256 = 'f'.repeat(64); },
    p => { if (p.offset) throw Error('LOST_PAGE'); },
  ]) {
    const result = await inspectDownloadSession(fixture(605, mutate));
    assert.equal(result.status, 'partial', String(mutate));
    assert.equal(result.errors[0].tool, 'list_downloads');
    assert.equal(Object.hasOwn(result.results, 'list_downloads'), false);
  }
});

test('capability disappearance fails the closing context check', async () => {
  const result = await inspectSession(fixture(605, null));
  assert.deepEqual(result.errors, [{tool:'health', code:'INSPECTION_CONTEXT_DRIFT'}]);
});

test('download readers stop after crossing the aggregate byte limit and never expose partial rows', async () => {
  const name = 'x'.repeat(9000);
  const source = fixture(1500, p => { for (const row of p.rows) row.name = name; });
  const result = await inspectDownloadSession(source);
  assert.equal(source.calls.length, 2);
  assert.equal(result.results.list_downloads, undefined);
  assert.deepEqual(result.errors, [{tool:'list_downloads', code:'INSPECTION_RESPONSE_TOO_LARGE'}]);
  await assert.rejects(readInventoryPages(source.call, gameId, 'unexpected'), /INVALID_INVENTORY_KIND/);
  assert.equal(source.calls.length, 2);
});

test('oversized duplicate MCP encoding drops the largest inventory with explicit diagnostics', async () => {
  const name = 'x'.repeat(9000);
  const result = await inspectSession(fixture(500, p => {
    if (p.kind === 'list_mods') for (const row of p.rows) row.name = name;
  }));
  assert.equal(result.status, 'partial');
  assert.equal(result.results.list_downloads.length, 500);
  assert.equal(result.results.list_mods, undefined);
  assert.deepEqual(result.errors, [{tool:'list_mods', code:'INSPECTION_RESPONSE_TOO_LARGE'}]);
});

test('page reads reject malformed status even with a valid ID and generation',async()=>{
  const snapshot=await inspectSession(fixture(1,p=>Object.assign(p.rows[0],{state:'bad',enabled:1})));
  assert.equal(snapshot.status,'partial');
  assert.equal(snapshot.results.list_downloads,undefined);
  assert.equal(snapshot.results.list_mods,undefined);
});
