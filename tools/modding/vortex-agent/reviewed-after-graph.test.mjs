import test from 'node:test';
import assert from 'node:assert/strict';
import {proveAfterGraph} from './reviewed-after-graph.cjs';

const rule = (type,id) => ({type,reference:{id}});
const match = (mod,ref) => mod.id === ref.id || ref.logicalFileName === mod.id;
function setup() {
  const mods = Object.fromEntries(['old','fresh','target','aux'].map(id =>
    [id,{id,archiveId:'zip-'+id,state:'installed',rules:[]}]));
  mods.old.rules.push(rule('after','target'));
  const flags = {old:{enabled:true},target:{enabled:true},fresh:{enabled:false}};
  const metadata = {old:[],target:[],fresh:[]};
  const prove = (matcher = match) => proveAfterGraph(mods,flags,'old','fresh','target',matcher,metadata);
  return {mods,flags,metadata,prove};
}
test('exact canonical after edge tolerates unrelated unresolved links and preserves rows', () => {
  const {mods,flags,metadata,prove} = setup();
  delete flags.fresh;
  delete mods.fresh.rules;
  mods.old.rules.push(rule('after','missing'));
  mods.aux.rules.push(rule('requires','fresh'));
  Object.assign(mods.old.rules[0].reference,{archiveId:'zip-target',idHint:'target'});
  const before = structuredClone({mods,flags,metadata});
  const result = prove();
  assert.deepEqual(result,{type:'after',reference:{id:'target',idHint:'target',archiveId:'zip-target'}});
  result.reference.id = 'changed';
  assert.deepEqual({mods,flags,metadata},before);
});
for (const type of ['after','before','conflicts']) {
  test('direct target '+type+' collision including ignored ordering', () => {
    const {mods,prove} = setup();
    mods.target.rules.push({...rule(type,'fresh'),ignored:true});
    assert.throws(prove,/EDGE_COLLISION/);
  });
}
test('indirect reverse path through disabled mod and ignored native metadata', () => {
  const {mods,metadata,prove} = setup();
  mods.aux.rules.push({...rule('after','fresh'),ignored:true});
  metadata.target.push(rule('after','aux'));
  assert.throws(prove,/CYCLE/);
  metadata.target.length = 0;
  metadata.fresh.push(rule('before','aux'));
  mods.aux.rules = [rule('before','target')];
  assert.throws(prove,/CYCLE/);
});
test('hint and fuzzy target alternatives are considered even if the primary winner is unrelated', () => {
  const {mods,metadata,prove} = setup();
  mods.fresh.attributes = {fileMD5:'H'};
  for (const reference of [{id:'aux',md5Hint:'H'}, {fileMD5:'H',versionMatch:'*',logicalFileName:'aux'}]) {
    metadata.target = [{type:'after',reference}];
    assert.throws(prove,/EDGE_COLLISION/);
  }
  metadata.target = [{type:'before',reference:{logicalFileName:'fresh',versionMatch:'*',fileMD5:'X'}}];
  assert.throws(()=>prove((mod,ref)=>!ref.fileMD5 && match(mod,ref)),/EDGE_COLLISION/);
});
test('refuse noncanonical or ambiguous prior evidence', () => {
  for (const delta of [{ignored:true},{type:'before'}, {reference:{logicalFileName:'target'}},
    {reference:{id:'target',idHint:'other'}},{reference:{id:'target',archiveId:'other'}}]) {
    const {mods,prove} = setup();
    Object.assign(mods.old.rules[0],delta);
    assert.throws(prove,/PRIOR_EDGE_AMBIGUOUS/);
  }
  const {mods,prove} = setup();
  mods.old.rules = [];
  assert.throws(prove,/PRIOR_EDGE_COUNT/);
  mods.old.rules = [rule('after','target'),rule('after','target')];
  assert.throws(prove,/PRIOR_EDGE_COUNT/);
});
test('protect preexisting owner rules, context, metadata availability and strict matcher contract', () => {
  const {mods,flags,metadata,prove} = setup();
  assert.throws(()=>prove(()=>null),/MATCHER_FAILED/);
  assert.throws(()=>prove(()=>{throw Error('private');}),/MATCHER_FAILED/);
  mods.fresh.rules.push(rule('requires','target'));
  assert.throws(prove,/OWNER_HAS_RULES/);
  mods.fresh.rules = [];
  flags.fresh.enabled = true;
  assert.throws(prove,/GRAPH_SCOPE/);
  flags.fresh.enabled = false;
  delete metadata.target;
  assert.throws(prove,/GRAPH_METADATA/);
});
test('exact ID links need only one matcher check each even across hundreds of installed rows', () => {
  const {mods,prove} = setup();
  let calls = 0;
  for (let i=0;i<450;i++) {
    const id = 'disabled-'+i;
    mods[id] = {id,state:'installed',rules:[rule('before','aux')]};
  }
  prove((mod,ref)=>{calls++;return match(mod,ref);});
  assert.equal(calls,452);
});
test('every subset of six directed links through two intermediates agrees with path oracle', () => {
  // With no rules on fresh, other owners can still put themselves after it.
  for (let mask=0;mask<64;mask++) {
    const {mods,prove} = setup();
    mods.alt = {id:'alt',state:'installed',rules:[]};
    const has = bit => Boolean(mask & (1 << bit));
    if (has(0)) mods.aux.rules.push(rule('after','fresh'));
    if (has(1)) mods.alt.rules.push(rule('after','fresh'));
    if (has(2)) mods.aux.rules.push(rule('before','alt'));
    if (has(3)) mods.alt.rules.push(rule('before','aux'));
    if (has(4)) mods.target.rules.push(rule('after','aux'));
    if (has(5)) mods.target.rules.push(rule('after','alt'));
    const cycle = (has(0) && (has(4) || (has(2) && has(5))))
      || (has(1) && (has(5) || (has(3) && has(4))));
    if (cycle) assert.throws(prove,/CYCLE/);
    else assert.doesNotThrow(prove);
  }
});
