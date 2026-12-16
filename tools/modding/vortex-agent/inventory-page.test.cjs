'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {inventoryPage} = require('./inspection.cjs');
const {safe} = require('./serialization.cjs');

const gameId = 'cyberpunk2077';
const selectors = {knownGames:()=>[{id:gameId}],activeProfile:s=>s.profile};
function setup(count) {
  const mods = Object.fromEntries(Array.from({length:count}, (_,i)=>['owner'+i,{state:'installed'}]));
  const state = {persistent:{mods:{[gameId]:mods},nexus:{userInfo:{name:'owner'}}},
    profile:{id:'profile',gameId,modState:{}}};
  const api = {getState:()=>state};
  const read = (offset=0,generationSHA256) => safe(inventoryPage(api,selectors,
    {renderModName:m=>m.id},{kind:'list_mods',gameId,offset,generationSHA256}),api,'read_inventory_page');
  return {state,read};
}
test('paged inspection binds the entire projection and retains operational IDs only',()=>{
  const {read,state}=setup(605);
  const first=read();
  assert.equal(first.rows.length,500);
  assert.equal(first.total,605);
  assert.equal(first.rows[0].id,'owner0');
  assert.equal(first.rows[0].name,'[redacted]0');
  const second=read(500,first.generationSHA256);
  assert.equal(second.rows.length,105);
  assert.equal(second.rows[104].id,'owner604');
  state.profile.modState.owner0={enabled:true};
  assert.throws(()=>read(500,first.generationSHA256),/GENERATION/);
});
test('reject unbound or unaligned pages, excessive catalogs and impossible cursors',()=>{
  const {read}=setup(500);
  const {generationSHA256}=read();
  for(const args of [[500],[1,generationSHA256],[500,generationSHA256],[0,generationSHA256]])
    assert.throws(()=>read(...args),/INVENTORY/);
  assert.equal(setup(0).read().total,0);
  assert.throws(()=>setup(10001).read(),/INVENTORY/);
});

test('account name overlap keeps exact page labels and download states but never credentials',()=>{
  const api={getState:()=>({persistent:{nexus:{userInfo:{name:'downloads',other:'finished'}}}})};
  const page={kind:'list_downloads',rows:[{state:'finished',name:'downloads'}]};
  const result=safe(page,api,'read_inventory_page');
  assert.equal(result.kind,page.kind);
  assert.deepEqual(result.rows,[{state:'finished',name:'[redacted]'}]);
  assert.throws(()=>safe(page,api,'read_inventory_page',['finished']),/SECRET_OVERLAP/);
  assert.throws(()=>safe({...page,kind:'other'},api,'read_inventory_page'),/NOT_CURATED/);
});

test('malformed catalogs cannot produce a successful empty or shortened download page',()=>{
  for (const files of [null, [], {bad:null}, {bad:{state:'unexpected'}}]) {
    const api={getState:()=>({persistent:{downloads:{files}}})};
    assert.throws(()=>inventoryPage(api,selectors,{}, {gameId,kind:'list_downloads',offset:0}),
      /INVENTORY_DOWNLOAD_STATE_INVALID/);
  }
});

test('unscoped downloads and missing mod state cannot look like empty inventories',()=>{
  const api={getState:()=>({persistent:{downloads:{files:{unknown:{state:'finished',game:123}}}}})};
  const known={...selectors,knownGames:()=>[{id:gameId,details:{nexusPageId:gameId}}]};
  assert.throws(()=>inventoryPage(api,known,{}, {gameId,kind:'list_downloads',offset:0}), /INVENTORY_DOWNLOAD_GAME_UNKNOWN/);
  assert.throws(()=>inventoryPage(api,known,{}, {gameId,kind:'list_mods',offset:0}), /INVENTORY_MOD_STATE_INVALID/);
});
