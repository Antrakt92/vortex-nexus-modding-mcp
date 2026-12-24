import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePlan, planQueue, resolvePlanItem } from './plan-contract.mjs';
import { canonicalPlanId, createPlanJournal } from './plan-journal.mjs';
import { RUN_PLAN_TOOL, PREFLIGHT_PLAN_TOOL } from './plan-tool.mjs';
import { trackedReview } from './tracked-batch.cjs';

const digest = n => n.toString(16).padStart(64, '0');
const operations = ['install_tracked_nexus_zip', 'install_tracked_nexus_rar5'];
function plan(count = 2) {
  const context = {gameId: 'cyberpunk2077', profileId: 'profile', gamePath: 'F:/Game', stagingPath: 'F:/Stage',
    downloadPath: 'D:/Downloads', filesystemIds: {gamePath: '1:2', stagingPath: '1:3', downloadPath: '4:5'}};
  const steps = Array.from({length: count}, (_, i) => ({
    operation: operations[i % 2], requestId: 'tracked_install_' + i, downloadId: 'original-' + i,
    nexusModId: 100 + i, nexusFileId: 200 + i, size: 32 * 1024 ** 2, sha256: digest(i + 1),
    modId: 'Tracked Scripts (v1.0)-' + i, sourceSHA256: digest(i + 20), archiveGenerationSHA256: digest(i + 70),
  }));
  return {version: 2, context, initialStateSHA256: digest(40), steps, deploy: null};
}

function journal(t, value) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tracked-plan-test-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const writer = createPlanJournal({root}).begin(value);
  const dir = path.join(root, writer.planId);
  const read = () => createPlanJournal({root}).read(writer.planId);
  return {root, dir, writer, read};
}

test('both plan tools separate tracked installs from all legacy operations and deployment', () => {
  const schema = RUN_PLAN_TOOL.inputSchema.properties.plan;
  assert.deepEqual(PREFLIGHT_PLAN_TOOL.inputSchema.properties.plan, schema);
  const [legacy, guarded] = schema.oneOf.filter(row => row.properties.version.const === 1);
  const tracked = schema.oneOf.find(row => row.properties.version.const === 2 && !row.required.includes('remainingOf'));
  const child = schema.oneOf.find(row => row.properties.version.const === 2 && row.required.includes('remainingOf'));
  assert.equal(schema.oneOf.length, 4);
  for (const shape of [legacy, guarded]) assert.deepEqual(shape.not.anyOf,
    [{required: ['initialStateSHA256']}, {required: ['remainingOf']}]);
  assert.deepEqual(tracked.not, {required: ['remainingOf']});
  assert.deepEqual(child.required, ['initialStateSHA256', 'remainingOf']);
  assert.deepEqual(child.properties, {...tracked.properties, steps: {...tracked.properties.steps, minItems: 1, maxItems: 7}});
  const link = schema.properties.remainingOf;
  assert.equal(link.additionalProperties, false);
  assert.deepEqual(link.required, ['planId','evidenceSHA256']);
  for (const name of link.required) assert.deepEqual(link.properties[name], schema.properties.initialStateSHA256);
  assert.deepEqual(legacy.properties.steps.items.not,{required:['switchGuard']});
  assert.equal(guarded.properties.version.const,1);
  assert.deepEqual(guarded.properties.steps,{minItems:1,maxItems:2,items:{required:['switchGuard']}});
  assert.equal(guarded.properties.deploy.type,'null');
  const flagShapes=schema.properties.steps.items.oneOf.filter(s=>s.properties.operation.const==='set_mods_enabled');
  assert.equal(flagShapes.length,2);
  assert.equal(flagShapes.filter(s=>s.required.includes('switchGuard')).length,1);
  assert.equal(legacy.properties.version.const, 1);
  assert.equal(tracked.properties.version.const, 2);
  assert.deepEqual(tracked.required, ['initialStateSHA256']);
  const {steps, context, deploy} = tracked.properties;
  assert.equal(context.properties.gameId.const, 'cyberpunk2077');
  assert.equal(deploy.type, 'null');
  assert.deepEqual([steps.minItems, steps.maxItems], [2, 8]);
  assert.deepEqual(steps.items.properties.operation.enum, operations);
  for (const step of plan().steps) {
    assert(!legacy.properties.steps.items.properties.operation.enum.includes(step.operation));
    const shape = schema.properties.steps.items.oneOf.find(s => s.properties.operation.const === step.operation);
    assert.equal(shape.additionalProperties, false);
    assert.deepEqual([...shape.required].sort(), Object.keys(step).sort());
    assert.equal(shape.properties.size.maximum, 64 * 1024 ** 2);
  }
});

test('the 1–7 item exception requires exactly two digest pins and cannot enable or deploy', () => {
  const remainingOf={planId:digest(15),evidenceSHA256:digest(16)};
  for(let n=0;n<=9;n++) {
    const child={...plan(n),remainingOf};
    if(n>=1 && n<=7)assert.deepEqual(validatePlan(child),child);
    else assert.throws(()=>validatePlan(child));
  }
  for(const bad of [null, [], {}, {planId:digest(8)}, {...remainingOf,extra:1},
    {...remainingOf,planId:12}, {...remainingOf,evidenceSHA256:digest(16).slice(1)}])
    assert.throws(()=>validatePlan({...plan(1),remainingOf:bad}));
  assert.throws(()=>validatePlan({...plan(2),remainingOf,deploy:{requestId:'deploy_01'}}));
  const activation={operation:'set_mods_enabled',modIds:['Older'],enabled:true,requestId:'activate_01'};
  for(const version of [1,2]) {
    const input={version,context:plan().context,steps:[activation],deploy:null,remainingOf};
    if(version===2)input.initialStateSHA256=digest(17);
    assert.throws(()=>validatePlan(input));
  }
});

test('tracked plans are detached, bounded and reject invalid pins even when reading history', () => {
  const full = plan(8), checked = validatePlan(full);
  full.steps[0].size++;
  assert.equal(checked.steps[0].size, 32 * 1024 ** 2);
  for (const invalid of [plan(0), plan(1), plan(9), full]) assert.throws(() => validatePlan(invalid));
  for (const edit of [
    p => {p.context.gameId = 'other';}, p => {delete p.context.filesystemIds.gamePath;},
    p => {p.initialStateSHA256 = 'A'.repeat(64);}, p => {delete p.initialStateSHA256;},
    p => {p.deploy = {requestId: 'plan_deploy'};}, p => {p.apply = true;},
    p => {delete p.steps[1];}, p => {p.steps[1].size = 64 * 1024 ** 2 + 1;},
    p => {p.steps[1].operation = 'install_local_archive';}, p => {p.steps[1].enabled = true;},
    p => {p.steps[1].reviewSHA256 = digest(99);}, p => {p.steps[1].sourceSHA256 = 'bad';},
    p => {p.steps[1].modId = 'temp.installing';}, p => {p.steps[1].downloadId = '../original';},
    p => {p.steps[0].modId = p.steps[1].downloadId.toUpperCase();},
    p => {p.steps[1].nexusFileId = 0;}, p => {p.steps[1].requestId = 'short';},
    p => {p.version = 1; delete p.initialStateSHA256;},
    p => {p.steps[1] = {operation: 'set_mods_enabled', modIds: ['a'], enabled: true, requestId: 'activate'};},
  ]) {
    const p = plan(); edit(p);
    assert.throws(() => planQueue(p));
    assert.throws(() => canonicalPlanId(p), /PLAN_JOURNAL_INVALID_PLAN/);
  }
  for (const key of ['requestId', 'downloadId', 'modId', 'nexusModId', 'nexusFileId', 'sha256', 'sourceSHA256', 'archiveGenerationSHA256']) {
    const p = plan(), value = p.steps[0][key];
    p.steps[1][key] = ['requestId', 'downloadId', 'modId'].includes(key) ? value.toUpperCase() : value;
    assert.throws(() => validatePlan(p, {historical: true}), /TRACKED_BATCH_DUPLICATE/);
  }
});

test('tracked intents bind each immutable source to the preceding observed state across a cold read', t => {
  const p = plan(3), queue = planQueue(p), {writer, read, root} = journal(t, p);
  let state = p.initialStateSHA256;
  assert.equal(read().stateSHA256, state);
  for (const [i, step] of p.steps.entries()) {
    const {operation, sourceSHA256, archiveGenerationSHA256, ...pins} = step;
    const item = resolvePlanItem(queue[i], state);
    const args = {...p.context, ...pins, reviewSHA256: trackedReview(operation, sourceSHA256, state)};
    assert.deepEqual(item, {operation, sourceSHA256, archiveGenerationSHA256, args});
    assert.equal(queue[i].args.reviewSHA256, trackedReview(operation, sourceSHA256, p.initialStateSHA256));
    writer.intent(i, operation, item.args);
    item.args.filesystemIds.gamePath = '9:9';
    assert.deepEqual(read().events.at(-1).args, args);
    state = digest(50 + i);
    writer.observed(i, state);
    assert.equal(read().stateSHA256, state);
  }
  writer.finish('completed');
  const record = read();
  assert.equal(record.state, 'completed');
  assert.deepEqual(record.plan, p);
  assert(record.events.every(e => e.schema === 'mod-plan-event/2'));
  assert.throws(() => createPlanJournal({root}).begin(p), /PLAN_JOURNAL_EXISTS_HOLD/);
});

test('no missing, malformed or unchanged observation can advance a tracked journal', t => {
  const p = plan(), [first] = planQueue(p);
  for (const invalid of [undefined, 'not-a-digest', p.initialStateSHA256]) {
    const {writer, read} = journal(t, p);
    writer.intent(0, first.operation, first.args);
    assert.throws(() => writer.observed(0, invalid), /PLAN_JOURNAL_CORRUPT/);
    assert.equal(read().state, 'inflight');
    assert.throws(() => writer.observed(0, digest(55)), /PLAN_JOURNAL_HELD/);
  }
});

test('a stale intent, source substitution or altered observation breaks the tracked chain', t => {
  const p = plan(), [a, b] = planQueue(p), afterA = digest(51);
  for (const mode of ['stale', 'source', 'state', 'downgrade']) {
    const {writer, read, dir} = journal(t, p);
    writer.intent(0, a.operation, a.args);
    writer.observed(0, afterA);
    const next = resolvePlanItem(b, afterA);
    if (mode === 'stale' || mode === 'source') {
      const bad = mode === 'stale' ? b : resolvePlanItem({...b, sourceSHA256: a.sourceSHA256}, afterA);
      assert.throws(() => writer.intent(1, b.operation, bad.args), /PLAN_JOURNAL_CORRUPT/);
      assert.equal(read().events.length, 2);
    } else {
      writer.intent(1, b.operation, next.args);
      writer.finish('stopped', 'TRANSPORT_LOST');
      assert.equal(read().pending, 1);
      const file = path.join(dir, '000002.json'), event = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (mode === 'state') event.stateSHA256 = digest(52);
      else {event.schema = 'mod-plan-event/1'; delete event.stateSHA256;}
      fs.writeFileSync(file, JSON.stringify(event));
      assert.throws(read, /PLAN_JOURNAL_CORRUPT/);
    }
  }
});

test('v1 keeps its semantic ID, event shape and original queue', t => {
  const p = {version: 1, context: plan().context, steps: [], deploy: {requestId: 'deploy_only'}};
  const [item] = planQueue(p), {writer, read} = journal(t, p);
  assert.equal(writer.planId, '21fbc5499e62b8c27a9bca2fddddae07194e06d30f369d464a804ae1c3834c30');
  assert.equal(resolvePlanItem(item, digest(99)), item);
  writer.intent(0, item.operation, item.args);
  writer.observed(0);
  writer.finish('completed');
  const record = read();
  assert.equal(record.state, 'completed');
  assert(!Object.hasOwn(record, 'stateSHA256'));
  assert(record.events.every(e => e.schema === 'mod-plan-event/1' && !Object.hasOwn(e, 'stateSHA256')));
});
