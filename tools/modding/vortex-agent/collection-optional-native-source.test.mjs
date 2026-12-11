import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const repo = process.env.VORTEX_EXTENSION_ADMISSION_REPO;
const commit = '9c785f8ae3741def2421d6a1ed66cf52b1035414';
const files = {
  driver: ['extensions/collections/util/InstallDriver.ts',
    '0bc0ef5ca94aac450952fdaa8e600164aed36c6ca204d4d66554be2d868d6f88'],
  installer: ['extensions/mod_management/InstallManager.ts',
    '85c5316e1082a0a4b3573e2b552cb3b4f796a959d007ae8093805694fc590169'],
  dependencies: ['extensions/mod_management/util/dependencies.ts',
    '570d8d86b5b622c2d79d0bbbcb1dfcac7fea4330841b692afb46c4c244c43e6e'],
  requeue: ['extensions/mod_management/util/requeueCandidates.ts',
    '3c4d5bc5f796d1501c1913d3da36d28f8f6c80ecfb4e42a4995f44d3b7a70841'],
  reconstruction: ['util/collectionInstallSession.ts',
    '17ae04ad718b417dd13d6be6bb058628db5345a61f8b379ce677086a87b701b1'],
};

function readSource([file, sha256], sourceRoot = repo, revision = commit) {
  const spec = `${revision}:src/renderer/src/${file}`;
  const bytes = execFileSync('git', ['-C', sourceRoot, 'show', spec]);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, spec);
  return bytes.toString('utf8').replace(/\r\n/g, '\n');
}

// The source hashes fix the exact method boundaries and dependency stubs below.
function slice(source, prefix, name, indentation = '') {
  const start = source.indexOf('\n' + indentation + prefix + name);
  assert.ok(start >= 0, `Missing source: ${name}`);
  const end = source.indexOf('\n' + indentation + '}', start);
  assert.ok(end >= 0, `Missing source end: ${name}`);
  return indentation + source.slice(start + 1 + indentation.length + prefix.length,
    end + indentation.length + 2);
}

function loadModel(context) {
  const sources = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, readSource(file)]));
  const code = [
    'class Driver {',
    slice(sources.driver, 'public ', 'installRecommended()', '  '),
    slice(sources.driver, 'public ', 'isInstallComplete(', '  '),
    slice(sources.driver, 'private ', 'async onDidInstallDependencies(', '  '),
    '}',
    'class Installer {',
    slice(sources.installer, 'private ', 'doInstallDependencyList(', '  '),
    slice(sources.installer, 'private ', 'async doInstallDependencies(', '  '),
    slice(sources.installer, 'private ', 'pollAllPhasesComplete(', '  '),
    slice(sources.installer, 'private ', 'driveSelectedOptionals(', '  '),
    '}',
    slice(sources.dependencies, 'export ', 'function selectedOptionalRules('),
    slice(sources.dependencies, '', 'function gatherDependencies('),
    slice(sources.requeue, 'export ', 'function selectRequeueCandidates('),
    slice(sources.reconstruction, 'export ', 'function reconstructModStatus('),
    slice(sources.reconstruction, 'export ', 'function isTerminalMemberStatus('),
    '({ Driver, Installer, gatherDependencies, reconstructModStatus, selectRequeueCandidates })',
  ].join('\n');
  return runInNewContext(stripTypeScriptTypes(code), context, {
    filename: 'vortex-stock-2.11.0-optional-source.ts', timeout: 1000,
  });
}

test('stock 2.11 optional footer can return to review without importing its fresh bundle', {
  skip: repo ? false : 'Set VORTEX_EXTENSION_ADMISSION_REPO to an existing pinned Vortex source clone',
  timeout: 5000,
}, async () => {
  assert.ok(path.isAbsolute(repo));
  const game = 'cyberpunk2077';
  const profileId = 'owned-profile';
  const rootId = 'owned-collection';
  const required = { type: 'requires', reference: { tag: 'required' } };
  const optional = { type: 'recommends', reference: { tag: 'optional' },
    extra: { localPath: 'bundled/optional.zip' }, ignored: true };
  const root = { id: rootId, type: 'collection', installationPath: rootId, rules: [required, optional] };
  const installed = { id: 'required-mod', state: 'installed', attributes: { referenceTag: 'required' } };
  const mods = { [rootId]: root, [installed.id]: installed };
  const profile = { id: profileId, gameId: game, modState: { [installed.id]: { enabled: true } } };
  const state = { persistent: { mods: { [game]: mods }, profiles: { [profileId]: profile }, downloads: { files: {} } } };
  const ruleKey = rule => `${rule.type}_${rule.reference.tag}`;
  const session = { collectionId: rootId, gameId: game, profileId, mods: {
    [ruleKey(required)]: { rule: required, type: 'requires', status: 'installed', modId: installed.id, phase: 0 },
    [ruleKey(optional)]: { rule: optional, type: 'recommends', status: 'ignored', phase: 666 },
  } };
  const events = [], gathered = [];
  const api = {
    getState: () => state,
    store: { dispatch(action) {
      root.rules = root.rules.map(rule => ruleKey(rule) === ruleKey(action.rule) ? action.rule : rule);
    } },
    events: { emit: (...args) => events.push(args) },
    dismissNotification: () => {},
  };
  const model = loadModel({
    AbortController,
    INSTALLING_NOTIFICATION_ID: 'installing-',
    MOD_TYPE: 'collection',
    addModRule: (_game, _rootId, rule) => ({ rule }),
    batchDispatch: (store, actions) => actions.forEach(action => store.dispatch(action)),
    resyncCollectionSessionRules: (_api, rules) => {
      for (const rule of rules) {
        const member = session.mods[ruleKey(rule)];
        member.status = model.reconstructModStatus(rule, undefined, undefined);
      }
    },
    testModReference: (mod, reference) => mod.attributes.referenceTag === reference.tag,
    installPathForGame: () => 'unopened-stage-placeholder',
    createUserWaitTracker: () => () => false,
    getCollectionActiveSession: () => session,
    activeGameId: () => game,
    isOptionalRule: rule => rule.type === 'recommends',
    findModByRef: () => undefined,
    ruleInstallSpec: () => ({}),
    modRuleId: ruleKey,
    ConcurrencyLimiter: class { do(work) { return work(); } },
    gatherDependenciesGraph: async rule => {
      gathered.push(ruleKey(rule));
      return { reference: rule.reference, mod: installed };
    },
    tagDuplicates: async () => {},
    flatten: rows => rows,
    _: { omit: row => row },
    setTimeout: () => assert.fail('A missing phase tracker must return before scheduling another poll'),
    log: () => {},
  });
  const driver = Object.assign(new model.Driver(), {
    mCollection: root, mProfile: profile, mGameId: game, mApi: api, mStep: 'review',
    mProgressDebouncer: { clear: () => {} },
    initCollectionInfo: async () => {},
    finalizeInstalledCollection: async () => {},
    triggerUpdate: () => {},
  });
  const installer = Object.assign(new model.Installer(), {
    getTerminalModCount: () => 1,
    mDependencyInstalls: {},
    mOptionalDownloadsInFlight: new Set(),
    mPhaseTracker: new Map(),
    updateRules: async (_api, _game, _rootId, existing) => assert.equal(existing.length, 1),
  });

  driver.installRecommended();
  const [event, targetProfile, targetGame, owners, silent] = events[0];
  assert.deepEqual([event, targetProfile, targetGame, Array.from(owners), silent],
    ['install-dependencies', profileId, game, [rootId], true]);
  assert.equal(root.rules[1].ignored, false);
  assert.equal(driver.mStep, 'installing');
  const member = session.mods[ruleKey(optional)];
  assert.equal(member.rule.ignored, true, 'The session retains its original rule snapshot');
  assert.equal(member.status, 'downloaded', 'Bundled status does not require a download record');

  const dependencies = await model.gatherDependencies(root.rules, api, false);
  assert.deepEqual(gathered, [ruleKey(required)]);
  await installer.doInstallDependencyList(api, profile, game, rootId, rootId, dependencies, true);
  assert.equal(installer.mPhaseTracker.size, 0);
  installer.driveSelectedOptionals(api, rootId);
  assert.equal(installer.mOptionalDownloadsInFlight.size, 0);
  assert.equal(model.selectRequeueCandidates([member], 666, () => null).length, 0);
  assert.equal(model.selectRequeueCandidates([member], 666, () => 'registered-archive').length, 1);
  assert.equal(driver.isInstallComplete(false), true);
  assert.equal(driver.isInstallComplete(true), false);

  // stock installDependenciesImpl emits did-install-dependencies(game, root, false) in finally.
  await driver.onDidInstallDependencies(game, rootId, false);
  assert.equal(driver.mStep, 'review');
  assert.equal(member.status, 'downloaded');
  assert.equal(member.modId, undefined);
  assert.deepEqual(state.persistent.downloads.files, {});
  assert.equal(events.some(([name]) => name === 'did-install-collection'), false);
});

const stock212 = process.env.VORTEX_212_SOURCE_REPO;
test('stock 2.12 defers postprocessing only for an incomplete required round', {
  skip: stock212 ? false : 'Set VORTEX_212_SOURCE_REPO to the existing pinned stock clone',
}, async () => {
  assert.ok(path.isAbsolute(stock212));
  const read = pin => readSource(pin, stock212, 'a1de492abd5e1a6a93c3ff53fe042023e1537167');
  const driver = read([files.driver[0], '71516e211e4e89bdba56e833217254eee4845cab1af11a4acc20565e08423b26']);
  const code = [
    slice(read(files.reconstruction), 'export ', 'function isTerminalMemberStatus('),
    slice(driver, '', 'function membersSettled('),
    'class Driver {',
    slice(driver, 'public ', 'isInstallComplete(', '  '),
    slice(driver, 'private ', 'async onDidInstallDependencies(', '  '),
    '}',
    'Driver',
  ].join('\n');
  const root = { id:'reviewed', type:'collection' };
  const game = 'cyberpunk2077';
  const state = { persistent:{ mods:{ [game]:{ [root.id]:root } } } };
  const member = { type:'requires', status:'installing' };
  const session = { collectionId:root.id, mods:{ one:member } };
  const Driver = runInNewContext(stripTypeScriptTypes(code), {
    INSTALLING_NOTIFICATION_ID:'installing-', MOD_TYPE:'collection', log() {},
    getCollectionActiveSession:() => session,
  }, { filename:'vortex-stock-2.12.0-dependency-round.ts', timeout:1000 });
  let finalized = 0;
  const instance = Object.assign(new Driver(), {
    mCollection:root, mGameId:game,
    mApi:{ getState:() => state, dismissNotification() {}, events:{ emit() {} } },
    mProgressDebouncer:{ clear() {} }, triggerUpdate() {}, async initCollectionInfo() {},
    async finalizeInstalledCollection() { finalized++; },
  });
  for (const status of ['installing','downloaded','pending','installed']) {
    member.status = status;
    await instance.onDidInstallDependencies(game, root.id, false);
    assert.equal(finalized, status === 'installed' ? 1 : 0, status);
  }
});
