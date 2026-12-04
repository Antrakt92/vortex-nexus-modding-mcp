import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const repo = process.env.VORTEX_EXTENSION_ADMISSION_REPO;
const asar = process.env.VORTEX_NATIVE_DIALOG_2110_APP_ASAR;
const commit = '9c785f8ae3741def2421d6a1ed66cf52b1035414';
const stockSource = {
  installer: ['extensions/mod_management/InstallManager.ts',
    '85c5316e1082a0a4b3573e2b552cb3b4f796a959d007ae8093805694fc590169'],
  driver: ['extensions/collections/util/InstallDriver.ts',
    '0bc0ef5ca94aac450952fdaa8e600164aed36c6ca204d4d66554be2d868d6f88'],
  management: ['extensions/mod_management/index.ts',
    '2a1e48799d25b19874b8cf86dfe9965592e62f3250f8c377795b71cb6fd21dac'],
  batch: ['util/BatchContext.ts',
    '6e4976b7e7fe54b58a0e0a503715a2e2b4ee48b919aea64bb69982a36cc91d4f'],
  notifications: ['actions/notifications.ts',
    '7682acf28337ae7f7b7e978e9b504117bcb7f65565fc70ca9795634955bdea8d'],
};

const sourceTest = {
  skip: repo ? false : 'Set VORTEX_EXTENSION_ADMISSION_REPO to the existing pinned Vortex source clone',
  timeout: 5000,
};

function readSource(key) {
  assert.ok(path.isAbsolute(repo));
  const [file, hash] = stockSource[key];
  const spec = `${commit}:src/renderer/src/${file}`;
  const bytes = execFileSync('git', ['-C', repo, 'show', spec]);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, spec);
  return bytes.toString('utf8').replace(/\r\n/g, '\n');
}

function between(source, first, last) {
  const start = source.indexOf(first);
  assert.ok(start >= 0, `Missing source start: ${first}`);
  const end = source.indexOf(last, start + first.length);
  assert.ok(end >= 0, `Missing source end: ${last}`);
  return source.slice(start, end);
}

test('admitted stock 2.11 renderer matches the profile attribution source pins', {
  skip: asar ? false : 'Set VORTEX_NATIVE_DIALOG_2110_APP_ASAR to the admitted stock package',
  timeout: 5000,
}, () => {
  assert.ok(path.isAbsolute(asar));
  const bytes = readFileSync(asar);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '5b9e9d725775e1c7f507680fc89840cbad7e8a4c83e410b7be22ef66009c7e4d');
  const header = JSON.parse(bytes.subarray(16, 16 + bytes.readUInt32LE(12)));
  const entry = header.files['renderer.js.map'];
  const offset = 8 + bytes.readUInt32LE(4) + Number(entry.offset);
  const map = JSON.parse(bytes.subarray(offset, offset + entry.size));
  for (const [file, hash] of Object.values(stockSource)) {
    const matches = map.sources.flatMap((source, i) => source.endsWith('/' + file) ? [i] : []);
    assert.equal(matches.length, 1, file);
    assert.equal(createHash('sha256').update(map.sourcesContent[matches[0]]).digest('hex'), hash, file);
  }
});

test('stock dependency installs capture a profile while their shared context can be overwritten or stale', sourceTest, async () => {
  const installer = readSource('installer');
  const batch = between(readSource('batch'), 'export interface IBatchContext', 'export async function withBatchContext');
  const withDependenciesContext = between(installer, 'private withDependenciesContext', '  private hasFuzzyReference');
  const capture = between(installer,
    'const batchContext = getBatchContext(["install-dependencies", "install-recommendations"], "");',
    '    // lets attribute extractors');
  const program = [
    batch.replace(/^export /gm, ''),
    `class Installer { ${withDependenciesContext} }`,
    `function captureProfile(state) { ${capture} return currentProfile.id; }`,
    '({ installer: new Installer(), getBatchContext, captureProfile })',
  ].join('\n');
  const stock = runInNewContext(stripTypeScriptTypes(program), {
    profileById: (state, profileId) => state.profiles[profileId],
    activeProfile: state => state.profiles[state.active],
  }, { filename: 'stock-dependency-context.ts', timeout: 1000 });
  const state = {
    active: 'profile-ui',
    profiles: Object.fromEntries(['profile-ui', 'profile-A', 'profile-B', 'profile-C'].map(id => [id, { id }])),
  };
  const dependency = 'install-dependencies';
  const recommendation = 'install-recommendations';
  const pending = Promise.withResolvers();
  const context = stock.getBatchContext;

  assert.equal(stock.captureProfile(state), 'profile-ui');
  const first = stock.installer.withDependenciesContext(dependency, 'profile-A', async () => {
    const capturedBeforeQueue = stock.captureProfile(state);
    await pending.promise;
    return capturedBeforeQueue;
  });
  assert.equal(stock.captureProfile(state), 'profile-A');
  try {
    await assert.rejects(stock.installer.withDependenciesContext(dependency, 'profile-B', async () => {
      assert.equal(context(dependency, '').get('depth'), 2);
      assert.equal(stock.captureProfile(state), 'profile-B');
      throw new Error('Second operation cancelled');
    }), /Second operation cancelled/);
    assert.equal(context(dependency, '').get('depth'), 1);
    assert.equal(stock.captureProfile(state), 'profile-B');
  } finally {
    pending.resolve();
  }
  assert.equal(await first, 'profile-A');
  assert.equal(context(dependency, '').get('depth'), 0);
  assert.equal(stock.captureProfile(state), 'profile-B');
  await stock.installer.withDependenciesContext(recommendation, 'profile-C', async () => {
    assert.equal(context(recommendation, '').get('depth'), 1);
    assert.equal(context(recommendation, '').get('profileId'), 'profile-C');
    assert.equal(stock.captureProfile(state), 'profile-B');
  });
});

test('stock 2.11 private previous-version question has no authoritative link from its native event to the affected profile', sourceTest, () => {
  const installer = readSource('installer');
  const install = between(installer, 'const batchContext = getBatchContext(["install-dependencies", "install-recommendations"], "");',
    'fullInfo.previous = existingMod.attributes;');
  // The actual profile is captured before queuing, can be overridden after queuing,
  // and is consumed by the callback without being assigned to the emitted options.
  assert.match(install, /const currentProfile = [^\n]+;[\s\S]*?this\.mInstallLimit\s*\.do\(/);
  assert.match(install, /const fullInfo = \{ \.\.\.info, modReference: installingReference \};[\s\S]*?let installProfile = currentProfile;/);
  const overrides = between(install, 'if (installGameId !== currentProfile?.gameId)', 'setAttribute("mod.installGameId"');
  assert.match(overrides, /installProfile = profileById\(state, installProfileId\);/);
  assert.match(overrides, /installProfile = profileById\(state, info\.profileId\);/);
  assert.match(overrides, /"will-install-mod",\s*installGameId,\s*archiveId,\s*modId,\s*fullInfo,\s*\);/);
  assert.match(install, /this\.userVersionChoice\(existingMod, api\.store\)\.then\([\s\S]*?setModsEnabled\(api, installProfile\.id,/);

  const driver = readSource('driver');
  assert.match(driver, /\.events\.emit\(\s*"install-dependencies",\s*this\.mProfile\.id,\s*this\.mGameId,\s*\[this\.mCollection\.id\]/);
  const memberInstall = between(installer, 'this.installModAsync(\n                  currentDep.reference,',
    '          const modId =');
  assert.match(memberInstall, /\{\s*choices: currentDep\.installerChoices,\s*patches: currentDep\.patches,\s*\},/);
  assert.match(installer, /this\.install\(\s*downloadId,\s*fullPath,\s*downloadGame,\s*api,\s*\{ \.\.\.modInfo, download \},/);
  const enabled = between(readSource('management'), 'api.events.on("mod-enabled"', 'api.showErrorNotification');
  assert.match(enabled, /\.installDependencies\(api, profile, profile\.gameId, modId, true, false\)/);
  const fromDependencies = between(installer, '"install-from-dependencies",', 'const instPath = this.mGetInstallPath');
  assert.match(fromDependencies, /batchedContext\?\.set\("profileId", profileId\);[\s\S]*?if \(collection === undefined\)/);

  const question = between(installer, 'private userVersionChoice(', '  private queryUserReplace(');
  assert.match(question, /userVersionChoice\(oldMod: IMod, store: ThunkStore<IState>\)/);
  assert.match(question, /\[\{ label: "Cancel" \}, \{ label: REPLACE_ACTION \}, \{ label: INSTALL_ACTION \}\],\s*\),/);
  const notifications = readSource('notifications');
  const show = between(notifications, 'export function showDialog(', 'export function closeDialog(');
  assert.match(show, /const id = inId \|\| shortid\(\);/);
  assert.match(show, /addDialog\(\s*id,\s*type,\s*title,\s*content,\s*defaultLabel,\s*actions\.map\(\(action\) => action\.label\),\s*\)/);
  assert.match(notifications, /DialogCallbacks\.instance\(\)\[id\]\(actionKey, input\);[\s\S]*?delete DialogCallbacks\.instance\(\)\[id\];/);
});
