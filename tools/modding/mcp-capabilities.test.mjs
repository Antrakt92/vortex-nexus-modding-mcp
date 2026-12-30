import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {INSPECT_QUEUE_TOOL, RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL} from './vortex-agent/plan-tool.mjs';
import { checkCatalog, checkSource, collectPages, compareTools, loadCatalog, renderGuide,
  sourceContract, toolSchema } from './mcp-capabilities.mjs';

const read = file => fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
const catalog = loadCatalog();
const snapshot = () => structuredClone(catalog.tools.map(t => toolSchema(catalog, t)));

test('complete source and guide agree with the reviewed registry', () => {
  assert.deepEqual(checkSource(catalog), []);
  assert.deepEqual(checkCatalog(catalog), []);
  assert.equal(renderGuide(catalog), read('tools/modding/references/mcp-capabilities.md').replaceAll('\r\n', '\n'));
  assert.equal(catalog.tools.length, 76);
  assert.equal(catalog.tools.filter(t => t.annotations.readOnlyHint).length, 49);
  for (const name of ['run_mod_plan', 'run_collection_wizard'])
    assert.equal(catalog.tools.find(t => t.name === name).annotations.readOnlyHint, false);
  for (const tool of [INSPECT_QUEUE_TOOL, RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL]) {
    const card = catalog.tools.find(t => t.name === tool.name);
    assert.deepEqual(tool.inputSchema, card.inputSchema);
    assert.deepEqual(tool.annotations, card.annotations);
  }
  assert.deepEqual(compareTools(catalog, snapshot().reverse()), []);
});

test('registration, format dispatch, bridge-local declarations and filtering all matter', () => {
  const cases = [
    ['extension.cjs', 'add(install,', '// add(install,', 'install_tracked_nexus_zip', 'removed'],
    ['receipts.cjs', "plan:'read_tracked_nexus_rar5_plan'", "plan:'different_plan'", 'different_plan', 'added'],
    ['plan-tool.mjs', "name: 'run_mod_plan'", "name: 'other_plan'", 'run_mod_plan', 'removed'],
    ['bridge.mjs', "tool.name !== 'install_download' &&", 'true &&', 'install_download', 'added'],
  ];
  for (const [file, from, to, target, key] of cases) {
    const issues = checkSource(catalog, f => f.endsWith(file) ? read(f).replace(from, to) : read(f));
    assert.ok(issues.find(i => i.code === 'REVIEW_OPERATION_CHANGE')[key].includes(target));
    assert.ok(issues.some(i => i.code === 'REVIEW_DECLARATION_CHANGE'));
  }
  for (const phrase of ['activity.deploymentPending', 'Filtered sample only', 'Never force-kill']) {
    const issues = checkSource(catalog, f => f.endsWith('bridge.mjs') ? read(f).replace(phrase, 'changed') : read(f));
    assert.deepEqual(issues, [{code: 'REVIEW_DECLARATION_CHANGE', field: 'metadata'}]);
  }
  assert.throws(() => sourceContract(() => ''), /DECLARATION_BOUNDARY/);
  assert.deepEqual(checkSource(catalog, f => read(f).replace(/\r?\n/g, '\r\n')), []);
  const changed = checkSource(catalog, f => read(f).replace('function register(', 'function register( '));
  assert.deepEqual(changed, [{ code: 'REVIEW_DECLARATION_CHANGE', field: 'register' }]);
});

test('owner, guard, duplicate and procedure errors fail closed', () => {
  for (const patch of [{skill:'unowned'}, {onFailure:''}, {name:'install_download'},
    {name:'list_mods'}, {annotations:{readOnlyHint:true, destructiveHint:true}}, {output:'missing'}]) {
    const copy = structuredClone(catalog);
    Object.assign(copy.tools[0], patch);
    assert.ok(checkCatalog(copy).some(i => i.code === 'INVALID_CARD'));
  }
  assert.ok(checkCatalog(catalog, () => '').some(i => i.code === 'MISSING_GUIDE'));
});

test('detect added, removed and duplicate tools and reject bad responses', () => {
  const tools = snapshot(), removed = tools.pop().name;
  tools.push({name:'new_operation'});
  assert.deepEqual(compareTools(catalog, tools), [
    {code:'REVIEW_OPERATION_CHANGE', added:['new_operation'], removed:[removed]}]);
  for (const invalid of [tools[0], {}, null])
    assert.throws(() => compareTools(catalog, [...tools, invalid]), /INVALID_TOOL_LIST/);
});

test('semantic changes identify the affected input, annotation or output without echoing values', () => {
  for (const [key, change] of [
    ['inputSchema.required', t => t.inputSchema.required.pop()],
    ['inputSchema.properties.offset.minimum', t => t.inputSchema.properties.offset.minimum = 1],
    ['inputSchema.properties.pageSize.const', t => t.inputSchema.properties.pageSize.const = 999],
    ['inputSchema.properties.kind.enum', t => t.inputSchema.properties.kind.enum.push('third')],
    ['inputSchema.properties.kind.type', t => t.inputSchema.properties.kind.type = 'number'],
    ['inputSchema.properties.description', t => t.inputSchema.properties.description = {type:'string'}],
    ['annotations.readOnlyHint', t => t.annotations.readOnlyHint = false],
    ['outputSchema', t => t.outputSchema = {type:'object'}],
  ]) {
    const tools = snapshot();
    change(tools.find(t => t.name === 'read_inventory_page'));
    const issues = compareTools(catalog, tools);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].skill, 'vortex-nexus-api-audit');
    assert.ok(issues[0].fields.some(s => s.startsWith(key)), key);
    assert.ok(!JSON.stringify(issues).includes('999'));
  }
  const tools = snapshot();
  delete tools.find(t => t.name === 'download_nexus').outputSchema;
  assert.deepEqual(compareTools(catalog, tools)[0].fields, ['outputSchema']);
});

test('wording, JSON key order and order in enum and required do not change the interface', () => {
  const tools = snapshot();
  const t = tools.find(t => t.name === 'read_inventory_page');
  t.description = 'Updated.';
  t.inputSchema.properties.kind.description = 'Wording only.';
  t.inputSchema.properties.kind.enum.reverse();
  t.inputSchema.required.reverse();
  t.annotations = Object.fromEntries(Object.entries(t.annotations).reverse());
  assert.deepEqual(compareTools(catalog, tools), []);
});

test('list traversal forwards opaque cursors and fails on partial or looping pages', async () => {
  const requests = [];
  const result = await collectPages(async params => {
    requests.push(params);
    return params.cursor ? { tools: [2] } : { tools: [1], nextCursor: 'opaque' };
  });
  assert.deepEqual(result, [1, 2]);
  assert.deepEqual(requests, [{}, {cursor:'opaque'}]);
  await assert.rejects(collectPages(async () => ({ tools: [], nextCursor:'loop' })), /INVALID_CURSOR/);
  await assert.rejects(collectPages(async () => ({})), /INVALID_PAGE/);
  let page = 0;
  await assert.rejects(collectPages(async () => ({ tools: [], nextCursor:String(++page) })), /PAGE_LIMIT/);
});
