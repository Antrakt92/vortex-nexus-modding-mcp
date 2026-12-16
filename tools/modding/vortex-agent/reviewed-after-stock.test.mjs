import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const repo = process.env.VORTEX_212_SOURCE_REPO;
const commit = JSON.parse(readFileSync(new URL('./stock-vortex-2.12.0-admission.json', import.meta.url))).provenance.vortexSourceCommit;
function source(file, sha256) {
  const blob = execFileSync('git', ['-C', repo, 'show', commit + ':src/renderer/src/' + file]);
  assert.equal(createHash('sha256').update(blob).digest('hex'), sha256);
  return blob.toString('utf8');
}
function section(text, start, end) {
  const from = text.indexOf(start), to = text.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, start);
  return text.slice(from, to).replaceAll('export ', '');
}

test('stock 2.12 ADD_MOD_RULE appends to a fresh owner but overwrites even requires on equal IDs',
  { skip: repo ? false : 'Set VORTEX_212_SOURCE_REPO to the reviewed stock repository' }, () => {
    const base = 'extensions/mod_management/';
    const barrel = source('actions/index.ts', 'c01e1c0a7fd7e04f0014d8462d6449639407bdfb56ead0aac1596b6e2b22c4ae');
    assert(barrel.includes('export * from "../extensions/mod_management/actions/mods"'));
    const actions = source(base + 'actions/mods.ts', '5bde49e93ee69bef9ff56d980c2938d2c8e0a263dbc786f8cc75d05552759055');
    const reducers = source(base + 'reducers/mods.ts', '45e6d0d9b1c1500d7ae3cfe0a08e63c9aedbcbe339aed65932128ee02e0db115');
    const refs = source(base + 'util/testModReference.ts', '88b871735b00c4be75987d156cb7669560f25d67c18a744b6491095511da978c');
    const code = [
      section(actions, 'export const addModRule =', '/**'),
      section(refs, 'export function idOnlyRef(', '/**'),
      section(reducers, 'function withMod(', '/**'),
      '({addModRule, reduce: ({', section(reducers, 'addModRule: (state,', 'removeModRule: (state,'), '}).addModRule})',
    ].join('\n');
    // Run the stock payload factory, ID-only reference comparison and reducer.
    // Model only redux-act's envelope and lodash helpers for these plain references.
    const { addModRule, reduce } = runInNewContext(stripTypeScriptTypes(code), {
      safeCreateAction: (type, payload) => (...args) => ({ type, payload: payload(...args) }),
      _: {
        isUndefined: value => value === undefined,
        omit: (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([key]) => !keys.includes(key))),
        omitBy: (obj, skip) => Object.fromEntries(Object.entries(obj).filter(([, value]) => !skip(value))),
      },
    });
    const gameId = 'cyberpunk2077', modId = 'new';
    const rule = { type: 'after', reference: { id: 'target', idHint: 'target', archiveId: 'original' } };
    const action = addModRule(gameId, modId, rule);
    assert.deepEqual(structuredClone(action), { type: 'ADD_MOD_RULE', payload: { gameId, modId, rule } });
    const prior = { id: 'prior', rules: [rule] };
    for (const rules of [undefined, [], [{ type: 'requires', reference: { id: 'target' } }]]) {
      const state = { [gameId]: { prior, [modId]: { id: modId, rules } } };
      const before = structuredClone(state);
      const output = reduce(state, action.payload);
      assert.deepEqual(structuredClone(output), { [gameId]: { prior, [modId]: { id: modId, rules: [rule] } } });
      assert.deepEqual(state, before);
      assert.equal(output[gameId].prior, prior);
    }
  });
