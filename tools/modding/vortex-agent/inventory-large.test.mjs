import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectSession, inspectDownloadSession, readInventoryPages, readInventorySnapshot} from './session.mjs';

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

test('snapshot consumers share the complete generation and never expose a partial page set', async () => {
  for(const kind of ['list_mods','list_downloads']){
    const source=fixture(503);
    const snapshot=await readInventorySnapshot(source.call,gameId,kind,500);
    assert.equal(snapshot.total,503);
    assert.equal(snapshot.generationSHA256,generationSHA256);
    assert.equal(snapshot.rows.at(-1).id,'item-502');
    assert.deepEqual(source.calls.map(r=>r.offset),[0,500]);
    const changed=fixture(503,page=>{if(page.offset)page.generationSHA256='b'.repeat(64);});
    await assert.rejects(readInventorySnapshot(changed.call,gameId,kind,500),/INVENTORY_GENERATION_CHANGED/);
  }
});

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
    p => { if (!p.offset) p.rows[0].id = 'bad\x7f'; }, p => { if (!p.offset) p.rows[0].id = 'x'.repeat(513); },
    p => p.rows[0].gameId = 'other', p => { if (p.offset) p.truncated = true; },
    p => p.rows[0].identityVerified = true,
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

test('later page reads cannot replace already validated inventory rows', async () => {
  let first;
  const result = await inspectDownloadSession(fixture(501, p => {
    if (!p.offset) first = p.rows[0];
    else first.id = p.rows[0].id;
  }));
  assert.equal(result.status, 'ok');
  assert.equal(result.results.list_downloads[0].id, 'item-0');
  assert.equal(result.results.list_downloads.at(-1).id, 'item-500');
});

test('capability disappearance fails the closing context check', async () => {
  const result = await inspectSession(fixture(605, null));
  assert.deepEqual(result.errors, [{tool:'health', code:'INSPECTION_CONTEXT_DRIFT'}]);
});

test('unsupported paging claims cannot silently fall back to a capped legacy read', async () => {
  for (const claims of [
    {inventoryPageVersion: 2}, {inventoryPageVersion: '1'}, {inventoryPageVersion: null},
    {inventoryPageVersion: undefined, inventoryMaxPageSize: 2000}, {inventoryMaxPageSize: 1000},
    {inventoryMaxPageSize: '2000'}, {inventoryMaxPageSize: 0},
  ]) {
    const calls = [];
    const result = await inspectSession({call: async name => {
      calls.push(name);
      return name === 'health' ? {...health, ...claims} : [];
    }});
    assert.deepEqual(calls, ['health']);
    assert.deepEqual(result.errors, [{tool: 'health', code: 'INVALID_INVENTORY_CAPABILITIES'}]);
  }
  await assert.rejects(readInventoryPages(() => assert.fail('transport called'), gameId, 'list_downloads', 1000),
    /INVALID_INVENTORY_CAPABILITIES/);
  const source = fixture(501);
  const rows = await readInventoryPages(source.call, gameId, 'list_downloads', 500);
  assert.equal(rows.length, 501);
  assert.ok(source.calls.every(args => !Object.hasOwn(args, 'pageSize')));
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

test('larger inventory pages require explicit support and preserve the original generation',async()=>{
  for(const total of [0,500,501,2000,2001,10000]){
    const calls=[];
    const call=async(name,args)=>{
      if(name==='health')return {...health,inventoryMaxPageSize:2000};
      assert.equal(name,'read_inventory_page');
      assert.equal(args.pageSize,2000);
      assert.equal(args.generationSHA256,args.offset?generationSHA256:undefined);
      calls.push(args.offset);
      return {...args,total,generationSHA256,rows:Array.from({length:Math.min(2000,total-args.offset)},
        (_,i)=>({id:'i'+(args.offset+i),state:'finished'}))};
    };
    const result=await inspectDownloadSession({call,gameId});
    assert.equal(result.status,'ok');
    assert.equal(result.results.list_downloads.length,total);
    assert.deepEqual(calls,Array.from({length:Math.max(1,Math.ceil(total/2000))},(_,i)=>2000*i));
  }
});

test('smaller encoded page stays pinned and invalid page sizes or capability drift never restart a read',async()=>{
  for(const fault of ['none','generation','size','short','missing','capability']){
    let reads=0;
    const offsets=[];
    const call=async(name,args)=>{
      if(name==='health')return {...health,inventoryMaxPageSize:++reads===2 && fault==='capability'?undefined:2000};
      offsets.push(args.offset);
      assert.equal(args.pageSize,args.offset>2000?undefined:2000);
      const n=args.offset===0?2000:500;
      const page={...args,total:3000,generationSHA256,rows:Array.from({length:n},(_,i)=>({id:'i'+(args.offset+i),state:'finished'}))};
      if(args.offset===2000){
        page.pageSize=500;
        if(fault==='size')page.pageSize=750;
        if(fault==='missing')delete page.pageSize;
        if(fault==='generation')page.generationSHA256='b'.repeat(64);
        if(fault==='short')page.rows.pop();
      }
      return page;
    };
    const result=await inspectDownloadSession({call,gameId});
    assert.equal(result.status,fault==='none'?'ok':'partial');
    if(fault==='none')assert.equal(result.results.list_downloads.length,3000);
    else if(fault==='capability')assert.equal(result.errors[0].code,'INSPECTION_CONTEXT_DRIFT');
    else assert.equal(result.results.list_downloads,undefined);
    assert.deepEqual(offsets,['none','capability'].includes(fault)?[0,2000,2500]:[0,2000]);
  }
});

// Time the actual projection, generation, redaction and local JSON roundtrip.
// No HTTP or live Vortex. Correctness gates on equality and calls, not timing.
test('large catalogs have identical ordered projections with fewer full passes',async t=>{
  const {inventoryPage}=await import('./inspection.cjs');
  const {safe}=await import('./serialization.cjs');
  const profile={id:'active',gameId,modState:{}};
  const selectors={knownGames:()=>[{id:gameId}],activeProfile:()=>profile};
  const util={renderModName:mod=>mod.id};
  const measure=process.env.VORTEX_INVENTORY_BENCHMARK==='1';
  for(const n of [605,10000]){
    const files={},mods={};
    for(let i=0;i<n;i++){
      const id='item-'+i;
      files[id]={game:[gameId],state:'finished',size:i+1,startTime:i,modInfo:{nexus:{ids:{modId:i+1,fileId:i+2}}}};
      mods[id]={id,state:'installed',attributes:{version:'1.0'},type:''};
    }
    const state={persistent:{downloads:{files},mods:{[gameId]:mods}}};
    const api={getState:()=>state};
    for(const kind of ['list_downloads','list_mods']){
      const times={500:[],2000:[]};
      for(let j=0;j<(measure?10:1);j++){
        let expected;
        for(const size of j%2?[2000,500]:[500,2000]){
          let calls=0;
          const begin=performance.now();
          const rows=await readInventoryPages(async(name,args)=>{
            calls++;
            const page=safe(inventoryPage(api,selectors,util,args),api,name);
            const text=JSON.stringify(page);
            assert.ok(Buffer.byteLength(JSON.stringify(text))<8*1024*1024-16384);
            return JSON.parse(text);
          },gameId,kind,size===500?undefined:size);
          if(j>=2)times[size].push(performance.now()-begin);
          assert.equal(calls,Math.ceil(n/size));
          assert.equal(rows.length,n);
          if(expected)assert.deepEqual(rows,expected);
          expected=rows;
        }
      }
      if(measure)t.diagnostic(JSON.stringify({kind,n,times}));
    }
  }
});
