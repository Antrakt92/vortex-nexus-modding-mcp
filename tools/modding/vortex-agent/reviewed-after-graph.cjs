'use strict';

const need = (condition, code) => { if (!condition) throw Error('REVIEWED_AFTER_' + code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = id => typeof id === 'string' && id.length > 0 && !Object.hasOwn(Object.prototype,id);

// Vortex 2.12.0 a1de492, mod_management/util/{sort,findModByRef,testModReference}.ts.
// sort combines the first metadata result with persistent rules, even ignored
// ordering rows. Model every possible winner across subsets of installed mods,
// so disabling a previous winner cannot hide a reverse path. Do not pass a
// source to testModReference: resolving idHint with a source may write state.
function proveAfterGraph(mods, flags, priorId, newId, targetId, match, metadataById) {
  const ids = [priorId,newId,targetId];
  need(object(mods) && object(flags) && object(metadataById) && typeof match === 'function'
    && new Set(ids).size === 3 && ids.every(id => validId(id) && Object.hasOwn(mods,id)), 'GRAPH_INPUT');
  const all = Object.values(mods);
  need(all.length <= 4096, 'GRAPH_LIMIT');
  const edges = new Map();
  for (const [id,mod] of Object.entries(mods)) {
    need(validId(id) && mod?.id === id && mod.state === 'installed'
      && (mod.rules === undefined || Array.isArray(mod.rules)), 'GRAPH_OWNER');
    if (flags[id]?.enabled === true || id === newId)
      need(Object.hasOwn(metadataById,id) && Array.isArray(metadataById[id]), 'GRAPH_METADATA');
    edges.set(id,new Set());
  }
  const target = mods[targetId];
  need(flags[priorId]?.enabled === true && flags[targetId]?.enabled === true
    && (flags[newId] === undefined || flags[newId]?.enabled === false)
    && ids.every(id => mods[id].type !== 'collection')
    && typeof target.archiveId === 'string' && target.archiveId.length > 0, 'GRAPH_SCOPE');
  need((mods[newId].rules ?? []).length === 0, 'OWNER_HAS_RULES');
  const result = {type:'after',reference:{id:targetId,idHint:targetId,archiveId:target.archiveId}};
  let visits = 0, checks = 0, witnesses = 0;
  function matches(mod,ref) {
    need(++checks <= 250000, 'GRAPH_LIMIT');
    let value;
    try { value = match(mod,ref); } catch { throw Error('REVIEWED_AFTER_MATCHER_FAILED'); }
    need(typeof value === 'boolean', 'MATCHER_FAILED');
    return value;
  }
  need(matches(target,result.reference), 'TARGET_UNMATCHED');

  function visit(owner, rule, persisted) {
    need(++visits <= 65536, 'GRAPH_LIMIT');
    need(object(rule) && typeof rule.type === 'string', 'GRAPH_RULE');
    if (!['before','after','conflicts'].includes(rule.type)) return;
    const ref = rule.reference;
    need(object(ref) && Object.keys(ref).length > 0, 'GRAPH_RULE');
    // findModByRef also tries md5Hint without testing the other fields, and
    // can promote fileMD5 to that hint for fuzzy versions before matching.
    const fuzzy = ref.versionMatch !== undefined && ref.fileMD5 !== undefined
      && (ref.logicalFileName !== undefined || ref.fileExpression !== undefined);
    const alternate = fuzzy ? {...ref,md5Hint:ref.fileMD5} : undefined;
    if (fuzzy) delete alternate.fileMD5;
    const exact = ref.id !== undefined && ref.md5Hint === undefined && !fuzzy;
    if (exact) need(validId(ref.id), 'GRAPH_RULE');
    const candidates = exact ? (Object.hasOwn(mods,ref.id) ? [mods[ref.id]] : []) : all;
    for (const other of candidates) {
      if (!matches(other,ref) && !(ref.md5Hint !== undefined && other.attributes?.fileMD5 === ref.md5Hint)
          && !(fuzzy && (other.attributes?.fileMD5 === ref.fileMD5 || matches(other,alternate)))) continue;
      const pair = id => (owner === id && other.id === targetId) || (owner === targetId && other.id === id);
      need(!pair(newId), 'EDGE_COLLISION');
      if (pair(priorId)) {
        need(persisted && owner === priorId && rule.type === 'after'
          && (rule.ignored === undefined || rule.ignored === false)
          && ref.id === targetId && (ref.idHint === undefined || ref.idHint === targetId)
          && (ref.archiveId === undefined || ref.archiveId === target.archiveId)
          && Object.keys(ref).every(key => ['id','idHint','archiveId'].includes(key)), 'PRIOR_EDGE_AMBIGUOUS');
        ++witnesses;
      }
      if (rule.type === 'before') edges.get(owner).add(other.id);
      if (rule.type === 'after') edges.get(other.id).add(owner);
    }
  }
  for (const mod of all) {
    for (const rule of mod.rules ?? []) visit(mod.id,rule,true);
    if (Object.hasOwn(metadataById,mod.id)) {
      need(Array.isArray(metadataById[mod.id]), 'GRAPH_METADATA');
      for (const rule of metadataById[mod.id]) visit(mod.id,rule,false);
    }
  }
  need(witnesses === 1, 'PRIOR_EDGE_COUNT');
  const reachable = new Set([newId]);
  for (const id of reachable) {
    need(id !== targetId,'CYCLE');
    for (const next of edges.get(id)) reachable.add(next);
  }
  return result;
}

module.exports = {proveAfterGraph};
