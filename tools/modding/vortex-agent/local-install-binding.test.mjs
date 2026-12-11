import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import manifest from './stock-vortex-2.9.1-admission.json' with { type: 'json' };

function fixture(version = '2.9.1') {
  const app = path.resolve('fixture-host/Vortex.exe'), own = path.resolve('fixture-user/plugins/vortex-agent');
  const userData = path.resolve('fixture-user'), ownHash = 'a'.repeat(64), calls = [];
  const known = manifest.extensions.find(e => e.kind === 'bundled');
  const loaded = [{ dynamic: true, path: own }, { dynamic: true,
    path: path.join(path.dirname(app), 'resources/app.asar.unpacked/bundledPlugins', known.folder) }];
  const api = { getState: () => ({ app: { appVersion: version } }), getLoadedExtensions: () => loaded }, module = { exports: {} };
  const sandbox = { module, exports: module.exports, process: { execPath: app }, __dirname: own,
    require(name) {
      if (name === 'node:path') return path;
      if (name === 'node:fs') return { readFileSync(file) {
        assert.equal(file, path.join(own, 'provenance.json'));
        return JSON.stringify({ pluginSha256: ownHash });
      } };
      if (name === 'original-fs') return { promises: {} };
      if (name === './official-vortex-hosts.cjs') return require(name);
      if (name === './local-install-host.cjs') return { createLocalInstallHostAdmission(binding) {
        calls.push(binding); return async () => ({ dynamicExtensions: binding.expected.dynamic.length });
      } };
      throw Error('Unexpected dependency ' + name);
    } };
  vm.runInNewContext(fs.readFileSync(new URL('./local-install-binding.cjs', import.meta.url), 'utf8'), sandbox);
  const read = override => module.exports.localInstallAdmission(api, { getVortexPath: id => {
    assert.equal(id, 'userData'); return userData;
  } }, override);
  return { app, own, loaded, calls, read, known, ownHash };
}

test('binds shipped reviewed sources to the running host and actual own installed provenance', async () => {
  const f = fixture(); await f.read()();
  const binding = f.calls[0];
  assert.equal(binding.packagePath, path.join(path.dirname(f.app), 'resources/app.asar'));
  assert.equal(binding.expected.appAsarSha256, manifest.appAsarSha256);
  assert.equal(binding.expected.dynamic[0].path, f.own);
  assert.equal(binding.expected.dynamic[0].files[0].sha256, f.ownHash);
  assert.equal(binding.expected.dynamic[1].files, f.known.files);
  await f.read()(); assert.equal(f.calls.length, 1);
});

test('unknown loaded extension cannot become admitted by discovery alone', async () => {
  const f = fixture(); f.loaded.push({ dynamic: true, path: path.resolve('fixture-user/plugins/unknown') });
  await assert.rejects(f.read()(), /LOCAL_INSTALL_HOST_UNKNOWN_EXTENSION/);
  assert.equal(f.calls.length, 0);
});

test('reviewed Cyberpunk Support 0.13.2 binds its executable pin while another version still refuses', async () => {
  const folder = 'Cyberpunk 2077 Support for Vortex 196 0.13.2 2026-11-04T06-36Z nTOxfVeWH';
  const f = fixture();
  f.loaded.push({ dynamic: true, path: path.resolve('fixture-user/plugins', folder) });
  await f.read()();
  assert.deepEqual(f.calls[0].expected.dynamic.at(-1).files, [{ path: 'index.js',
    sha256: '3111d15de0b5ac564319839ef9044e95b37f6d0cc83de4ac28f2d531f23277ae' }]);
  const unknown = fixture();
  unknown.loaded.push({ dynamic: true, path: path.resolve('fixture-user/plugins', folder.replace('0.13.2', '0.13.3')) });
  await assert.rejects(unknown.read()(), /LOCAL_INSTALL_HOST_UNKNOWN_EXTENSION/);
  assert.equal(unknown.calls.length, 0);
});

test('authentic host hash from another path cannot attest the running package', async () => {
  const f = fixture();
  await assert.rejects(f.read({ packagePath: path.resolve('retained-copy/app.asar'), expected: {
    appAsarSha256: manifest.appAsarSha256, dynamic: [] } })(), /LOCAL_INSTALL_HOST_RUNTIME_PATH_MISMATCH/);
  assert.equal(f.calls.length, 0);
});

test('reviewed Far Cry 6 1.2.3 retains its complete executable closure', async () => {
  const f = fixture();
  f.loaded.push({ dynamic: true, path: path.resolve('fixture-user/plugins/farcry6') });
  await f.read()();
  assert.deepEqual(f.calls[0].expected.dynamic.at(-1).files, [
    { path: 'base_browser.js', sha256: '5687de8e84348ee4e2a23dfbc3b8371bf13b53c641422ec5456aa2e9d3a785cf' },
    { path: 'fcmodding_browser.js', sha256: 'c3bf2888cfc23979c40e29c09c1fb93cd5cfbdd92aa78bb35e36adb7b7b85066' },
    { path: 'fcmodding_downloader.js', sha256: '28fff91b8fa4577d1ebbae5b27bbe466d3686559c4392f729879248484be818c' },
    { path: 'index.js', sha256: '656c1216a98c5fa2a06b999b4f509b980d879e6c1f06e4c57c18e45dc9407121' },
  ]);
});

test('internal binding cannot authorize an unreviewed official-host generation', async () => {
  const f = fixture();
  await assert.rejects(f.read({ packagePath: path.join(path.dirname(f.app), 'resources/app.asar'), expected: {
    appAsarSha256: 'b'.repeat(64), dynamic: [] } })(), /LOCAL_INSTALL_HOST_UNREVIEWED_VERSION/);
  assert.equal(f.calls.length, 0);
});

test('2.10.1 admits the reviewed Unity and Far Cry extensions with their exact executable pins', async () => {
  const f = fixture('2.10.1');
  const folders = ['assassinscreedunity', 'farcry6'];
  for (const folder of folders) {
    f.loaded.push({ dynamic: true, path: path.resolve('fixture-user/plugins', folder) });
  }
  await f.read()();
  assert.deepEqual(Array.from(f.calls[0].expected.dynamic.slice(-2), ({ files }) => files),
    manifest.extensions.filter(entry => folders.includes(entry.folder)).map(({ files }) => files));
});

test('2.10.1 host reports its admitted version and refuses to use the 2.9.1 pin', async () => {
  const f = fixture('2.10.1');
  const verified = await f.read()();
  assert.equal(verified.hostVersion, '2.10.1');
  assert.equal(f.calls[0].expected.appAsarSha256,
    require('./stock-vortex-2.10.1-admission.json').appAsarSha256);
  const mismatch = fixture('2.10.1');
  await assert.rejects(mismatch.read({ packagePath: path.join(path.dirname(f.app), 'resources/app.asar'),
    expected: { appAsarSha256: manifest.appAsarSha256, dynamic: [] } })(), /UNREVIEWED_VERSION/);
});

test('2.11.0 admission is scoped to local install and uses only its own exact package pin', async () => {
  const { officialVortexHost, officialLocalInstallHost } = require('./official-vortex-hosts.cjs');
  assert.equal(officialVortexHost('2.11.0'), undefined);
  assert.equal(officialLocalInstallHost('2.11.1'), undefined);
  const pinned = require('./stock-vortex-2.11.0-admission.json');
  assert.equal(officialLocalInstallHost('2.11.0'), pinned);
  const f = fixture('2.11.0');
  const verified = await f.read()();
  assert.equal(verified.hostVersion, '2.11.0');
  assert.equal(f.calls[0].expected.appAsarSha256, pinned.appAsarSha256);
  const mismatch = fixture('2.11.0');
  await assert.rejects(mismatch.read({ packagePath: path.join(path.dirname(f.app), 'resources/app.asar'),
    expected: { appAsarSha256: officialVortexHost('2.10.1').appAsarSha256, dynamic: [] } })(),
  /LOCAL_INSTALL_HOST_UNREVIEWED_VERSION/);
});
test('2.12.0 binds the official EXE, package and updated bundled code without enabling a custom witness', async () => {
  const { officialVortexHost, officialLocalInstallHost, reviewedProfileWitnessHost } = require('./official-vortex-hosts.cjs');
  const version = '2.12.0';
  const pinned = officialLocalInstallHost(version);
  assert.equal(pinned?.appAsarSha256, '3d28030c189c8b2d25c51bd7878dd18dceb21bd2aff124a0e3053771d160f15a');
  assert.equal(officialVortexHost(version), undefined);
  assert.equal(reviewedProfileWitnessHost(version), undefined);
  assert.equal(officialLocalInstallHost('2.12.1'), undefined);
  const f = fixture(version);
  assert.equal((await f.read()()).hostVersion, version);
  const { expected } = f.calls[0];
  assert.equal(expected.appAsarSha256, pinned.appAsarSha256);
  assert.equal(expected.additionalSources.length, 1);
  assert.equal(expected.additionalSources[0].path, f.app);
  assert.equal(expected.additionalSources[0].sha256, '835ece1604e9c1a69489e68016f40f6623d6ea99c53ab51c06724457844a35ae');
  assert.notEqual(expected.dynamic[1].files[0].sha256, officialLocalInstallHost('2.11.0').extensions[0].files[0].sha256);
  const mismatch = fixture(version);
  await assert.rejects(mismatch.read({ packagePath: path.join(path.dirname(f.app), 'resources/app.asar'),
    expected: { appAsarSha256: officialLocalInstallHost('2.11.0').appAsarSha256, dynamic: [] } })(),
  /LOCAL_INSTALL_HOST_UNREVIEWED_VERSION/);
});

test('2.12.0 executable proof cannot silently replace malformed internal additional sources', async () => {
  const { appAsarSha256 } = require('./stock-vortex-2.12.0-admission.json');
  for (const additionalSources of [null, '', {}]) {
    const f = fixture('2.12.0');
    await assert.rejects(f.read({ packagePath: path.join(path.dirname(f.app), 'resources/app.asar'),
      expected: { appAsarSha256, dynamic: [], additionalSources } })(), /LOCAL_INSTALL_HOST_BINDING_INVALID/);
    assert.equal(f.calls.length, 0);
  }
});
