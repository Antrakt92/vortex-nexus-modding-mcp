import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import paths from './paths.cjs';
export const PIN = 'd10277b8858ad6d411765aa93131219f4a24533e';
const CACHE = paths.cache;
const BUILD = paths.build;
const source = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.join(source, '../../../dependencies/vortex-mcp');
export const ADAPTED_ENTRYPOINT = `const { start, initializePrivateCollectionActivation } = require('./extension.cjs');
module.exports = function(context) { initializePrivateCollectionActivation(context); context.once(() => start(context.api)); return true; };
module.exports.start = start;
`;
const packageInputs = {
  'index.js': 'adapted-dist/index.js',
  'LICENSE.md': 'LICENSE.md',
  'THIRD-PARTY-NOTICES.md': 'THIRD-PARTY-NOTICES.md',
};
const packageNames = new Set([...Object.keys(packageInputs), 'info.json', 'provenance.json']);
const inventoryName = 'maintained-sources.json';
const inventoryPath = path.join(source, inventoryName);
await noReparsePaths(inventoryPath);
const inventoryBytes = await fs.readFile(inventoryPath);
const inventory = JSON.parse(inventoryBytes.toString('utf8'));
const modules = inventory?.bundleModules, provenanceOnly = inventory?.provenanceOnly;
if (!Array.isArray(modules) || !modules.length || !Array.isArray(provenanceOnly) || !provenanceOnly.length
  || Object.keys(inventory).length !== 2) throw Error('Invalid maintained source inventory');
const maintainedSources = [...modules, ...provenanceOnly, inventoryName];
if (maintainedSources.some(name => typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:cjs|mjs|py|json)$/.test(name))
  || new Set(maintainedSources.map(name => name.toLowerCase())).size !== maintainedSources.length)
  throw Error('Invalid maintained source inventory');
const sha = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function noReparsePaths(...files) {
  for (const file of files) {
    const ancestry = [];
    for (let entry = path.resolve(file); ; entry = path.dirname(entry)) {
      ancestry.unshift(entry);
      if (entry === path.dirname(entry)) break;
    }
    for (const entry of ancestry) {
      try {
        const info = await fs.lstat(entry);
        if (info.isSymbolicLink()) throw Error('Build reparse path refused');
        if (info.isFile() && info.nlink !== 1) throw Error('Build hardlink path refused');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

async function noReparseTree(directory) {
  await noReparsePaths(directory);
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    await noReparsePaths(file);
    if (entry.isDirectory()) await noReparseTree(file);
  }
}

export async function verifyPinnedSnapshot(tree) {
  await noReparsePaths(path.join(tree, 'UPSTREAM-PROVENANCE.json'));
  const provenance = JSON.parse(await fs.readFile(path.join(tree, 'UPSTREAM-PROVENANCE.json'), 'utf8'));
  if (provenance.upstream !== 'https://github.com/alandtse/vortex-mcp' || provenance.commit !== PIN
      || provenance.license !== 'GPL-3.0-only' || !provenance.currentFileSHA256
      || !provenance.originalFileSHA256 || !Array.isArray(provenance.localChanges))
    throw Error('Pinned upstream snapshot provenance is incomplete');
  const pins = provenance.currentFileSHA256;
  if (!Object.keys(pins).length) throw Error('Pinned upstream snapshot is empty');
  const changes = provenance.localChanges.map(change => typeof change === 'string' ? change : change?.path);
  const expected = [...Object.keys(pins), 'UPSTREAM-PROVENANCE.json'].sort();
  if (!Array.isArray(provenance.expectedPublicFiles)
      || JSON.stringify([...provenance.expectedPublicFiles].sort()) !== JSON.stringify(expected))
    throw Error('Pinned upstream public fileset differs');
  for (const [name, original] of Object.entries(provenance.originalFileSHA256)) {
    if (!Object.hasOwn(pins, name) || (pins[name] !== original && !changes.includes(name)))
      throw Error('Upstream original/accepted pins are inconsistent: ' + name);
  }
  for (const [name, pin] of Object.entries(pins)) {
    const parts = name.split('/');
    if (!name || /[\\:\x00-\x1f]/.test(name) || parts.some(p => !p || ['.', '..', '.git', 'node_modules', '.tooling'].includes(p))
        || !/^[a-f0-9]{64}$/.test(pin)) throw Error('Unsafe pinned upstream path');
    const file = path.join(tree, ...parts);
    for (let entry = file; entry !== path.dirname(entry); entry = path.dirname(entry)) {
      if ((await fs.lstat(entry)).isSymbolicLink()) throw Error('Pinned upstream reparse path refused');
      if (entry === path.resolve(tree)) break;
    }
    if (!(await fs.stat(file)).isFile() || await sha(file) !== pin) throw Error('Pinned upstream content differs: ' + name);
  }
  const accepted = crypto.createHash('sha256').update(JSON.stringify(Object.fromEntries(
    Object.keys(pins).sort().map(name => [name, pins[name]])))).digest('hex');
  if (accepted !== provenance.acceptedSourceTreeSHA256) throw Error('Accepted upstream source-tree pin differs');
  return provenance;
}

async function checkBuildTree(tree, { allowGitFallback = false } = {}) {
  let snapshot = false;
  try { await fs.access(path.join(tree, 'UPSTREAM-PROVENANCE.json')); snapshot = true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (snapshot) {
    // The pinned upstream commit stays the same across local dependency upgrades.
    // An older prepared tree can still pass every check against its own manifest.
    const prepared = await verifyPinnedSnapshot(tree);
    const current = await verifyPinnedSnapshot(vendor);
    if (!isDeepStrictEqual(prepared, current))
      throw Error('Prepared dependency snapshot differs from the current checkout. Prepare a fresh build workspace.');
    return prepared;
  }
  if (!allowGitFallback) throw Error('Adapter build requires the complete reviewed upstream snapshot');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tree, encoding: 'utf8' }).trim();
  if (head !== PIN) throw Error('Upstream pin differs');
  execFileSync('git', ['diff', '--exit-code', 'HEAD', '--', 'package.json', 'pnpm-lock.yaml', 'src/vortexControl.ts'], { cwd: tree, stdio: 'pipe' });
  return { commit: PIN, sourceMethod: 'pinned local Git clone' };
}

export function runtimeWorkspace(env = process.env) {
  return paths.absolute(env.NEXUS_RUNTIME_WORKSPACE === undefined ? paths.workspace
    : env.NEXUS_RUNTIME_WORKSPACE, 'NEXUS_RUNTIME_WORKSPACE');
}

export function adaptedConfig(config, workspace = runtimeWorkspace()) {
  if (!config.includes('entry: { index: "src/index.ts" }') || !config.includes('outDir: "dist"'))
    throw Error('Unexpected upstream build config');
  const root = paths.absolute(workspace, 'NEXUS_WORKSPACE');
  return config.replace('src/index.ts', 'src/adapted.cjs').replace('outDir: "dist"', 'outDir: "adapted-dist"')
    .replace('external: ["electron", "@nexusmods/vortex-api"]', 'external: ["electron", "original-fs", "@nexusmods/vortex-api"]')
    .replace('export default defineConfig({', () => 'export default defineConfig({\n  define: { __NEXUS_WORKSPACE__: '
      + JSON.stringify(JSON.stringify(root)) + ' },');
}

export async function compileInputs(tree, workspace = runtimeWorkspace()) {
  const runtime = paths.absolute(workspace, 'NEXUS_RUNTIME_WORKSPACE');
  const names = [...modules.map(n => 'src/' + n), 'src/adapted.cjs', 'tsup.adapted.config.ts',
    'tsup.config.ts', 'package.json', 'pnpm-lock.yaml', 'src/vortexControl.ts'];
  await noReparsePaths(...names.map(name => path.join(tree, name)));
  const config = await fs.readFile(path.join(tree, 'tsup.config.ts'), 'utf8');
  if (await fs.readFile(path.join(tree, 'tsup.adapted.config.ts'), 'utf8') !== adaptedConfig(config, runtime))
    throw Error('Workspace or generated build configuration changed; patch again');
  const inputs = {};
  for (const name of names) inputs[name] = await sha(path.join(tree, name));
  if (inputs['src/adapted.cjs'] !== crypto.createHash('sha256').update(ADAPTED_ENTRYPOINT).digest('hex'))
    throw Error('The generated build entrypoint changed; patch again');
  return { workspaceRoot: runtime, inputs };
}

export function assertCompileReceipt(receipt, current, bundleSha256) {
  if (!receipt || receipt.bundleSha256 !== bundleSha256 || JSON.stringify(receipt.inputs) !== JSON.stringify(current))
    throw Error('Compiled bundle/source/workspace proof differs; rebuild before packaging');
}
async function checkPackageOutput(plugin) {
  let entries;
  try { entries = await fs.readdir(plugin, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  for (const entry of entries) {
    if (!entry.isFile() || !packageNames.has(entry.name))
      throw Error('Unexpected package output: ' + entry.name);
  }
  return entries.map(entry => entry.name).sort();
}

const samePackage = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function packageGeneration(directory) {
  await noReparsePaths(directory);
  const names = await checkPackageOutput(directory);
  if (names === null) return null;
  const identity = await directoryIdentity(directory);
  const files = {};
  for (const name of names) {
    const file = path.join(directory, name);
    await noReparsePaths(file);
    files[name] = await sha(file);
  }
  if (await directoryIdentity(directory) !== identity || !samePackage(await checkPackageOutput(directory), names))
    throw Error('Package changed while being verified');
  return { identity, files };
}

async function publishPackage(plugin, packageFiles, hash) {
  const expected = Object.fromEntries(Object.keys(packageFiles).sort().map(name => [name, hash(packageFiles[name])]));
  const prior = await packageGeneration(plugin);
  if (samePackage(prior?.files, expected)) return;
  const parent = path.dirname(plugin);
  await fs.mkdir(parent, { recursive: true });
  const parentIdentity = await directoryIdentity(parent);
  const pending = await fs.mkdtemp(path.join(parent, 'vortex-agent-package-pending-'));
  const pendingIdentity = await directoryIdentity(pending);
  const next = path.join(pending, 'next'), previous = path.join(pending, 'previous');
  await fs.mkdir(next);
  for (const [name, data] of Object.entries(packageFiles))
    await fs.writeFile(path.join(next, name), data, { flag: 'wx', flush: true });
  const staged = await packageGeneration(next);
  if (!samePackage(staged?.files, expected)) throw Error('Staged package differs from the verified build');
  await preservePreviousBuild(plugin);
  const parentUnchanged = async () => {
    await noReparsePaths(parent, pending);
    if (await directoryIdentity(parent) !== parentIdentity || await directoryIdentity(pending) !== pendingIdentity)
      throw Error('Package publication directory changed');
  };
  const windows = process.platform === 'win32';
  try {
    await parentUnchanged();
    if (!samePackage(await packageGeneration(plugin), prior) || !samePackage(await packageGeneration(next), staged))
      throw Error('Package changed before publication');
    await requireNewTree(previous);
    if (prior) {
      await fs.rename(plugin, previous);
      if (!samePackage(await packageGeneration(previous), prior)) throw Error('Previous package changed during publication');
    }
    await parentUnchanged();
    await requireNewTree(plugin);
    if (windows) {
      await fs.rename(next, plugin);
    } else {
      // POSIX directory rename can replace an empty destination. Use exclusive
      // creation and copies instead of overwriting a competing directory.
      await fs.mkdir(plugin);
      for (const name of Object.keys(expected))
        await fs.copyFile(path.join(next, name), path.join(plugin, name), fs.constants.COPYFILE_EXCL);
    }
    const installed = await packageGeneration(plugin);
    if (!samePackage(installed?.files, expected) || windows && installed.identity !== staged.identity)
      throw Error('Published package differs from the verified build');
  } catch (error) {
    let preserved = false;
    try {
      await parentUnchanged();
      const current = await packageGeneration(plugin);
      const saved = await packageGeneration(previous);
      preserved = samePackage(current, prior) && saved === null;
      if (windows && prior && current === null && samePackage(saved, prior)
        && samePackage(await packageGeneration(next), staged)) {
        await requireNewTree(plugin);
        await fs.rename(previous, plugin);
        preserved = samePackage(await packageGeneration(plugin), prior);
      }
    } catch { /* Unknown or competing destination: retain the available packages. */ }
    if (preserved) throw error;
    throw Error('Package publication uncertain; inspect retained inputs at ' + pending, { cause: error });
  }
}

async function preservePreviousBuild(plugin) {
  let provenance;
  try { provenance = await fs.readFile(path.join(plugin, 'provenance.json')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const previous = JSON.parse(provenance.toString('utf8'));
  if (previous?.version === '1.1.0') return;
  if (!['1.0.3', '1.0.4'].includes(previous?.version) || !previous.sources
      || typeof previous.sources !== 'object' || Array.isArray(previous.sources))
    throw Error('Unsupported previous package provenance');
  const original = await packageGeneration(plugin);
  if (original?.files['provenance.json'] !== crypto.createHash('sha256').update(provenance).digest('hex'))
    throw Error('Previous package provenance changed while being verified');
  const allowedSources = new Set(maintainedSources);
  const sourceEntries = Object.entries(previous.sources);
  if (!sourceEntries.length || sourceEntries.some(([name, pin]) =>
    !allowedSources.has(name) || typeof pin !== 'string' || !/^[a-f0-9]{64}$/.test(pin)))
    throw Error('Invalid previous package source provenance');
  const retainedSources = sourceEntries.filter(([name]) => name.endsWith('.cjs'));
  const digest = original.files['index.js'];
  if (!digest || digest !== previous.pluginSha256) throw Error('Previous package provenance mismatch');
  const archive = path.join(BUILD, 'archives', previous.version + '-' + digest);
  const verifyArchiveInputs = async (sources, compiled) => {
    const pins = [[path.join(compiled, 'index.js'), digest],
      ...retainedSources.map(([name, pin]) => [path.join(sources, name), pin])];
    for (const [file, pin] of pins) {
      await noReparsePaths(file);
      if (await sha(file) !== pin) throw Error('Previous build copy differs');
    }
  };
  await noReparsePaths(archive);
  let existing;
  try { existing = await fs.lstat(archive); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const verifyArchive = async () => {
    try {
      const archived = await packageGeneration(path.join(archive, 'plugin'));
      if (!samePackage(archived?.files, original.files)) throw Error('Previous archived package differs');
      await verifyArchiveInputs(path.join(archive, 'src'), path.join(archive, 'adapted-dist'));
      if (!samePackage(await packageGeneration(plugin), original)) throw Error('Previous package changed');
    } catch (error) {
      throw Error('Previous archive incomplete or mismatched; inspect before rebuilding', { cause: error });
    }
  };
  if (existing) {
    if (!existing.isDirectory()) throw Error('Previous archive incomplete or mismatched; inspect before rebuilding');
    await verifyArchive();
    return;
  }
  const copiedSources = path.join(BUILD, 'upstream/src');
  const compiled = path.join(BUILD, 'upstream/adapted-dist');
  await verifyArchiveInputs(copiedSources, compiled);
  await fs.mkdir(path.dirname(archive), { recursive: true });
  await fs.mkdir(archive);
  await fs.cp(plugin, path.join(archive, 'plugin'), { recursive: true, errorOnExist: true, force: false });
  await fs.cp(compiled, path.join(archive, 'adapted-dist'), { recursive: true, errorOnExist: true, force: false });
  await fs.mkdir(path.join(archive, 'src'));
  for (const [name] of retainedSources)
    await fs.copyFile(path.join(copiedSources, name), path.join(archive, 'src', name), fs.constants.COPYFILE_EXCL);
  await verifyArchive();
}
const run = (cmd, args, cwd = BUILD) => execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' && cmd.endsWith('.cmd') });
async function directoryIdentity(directory) {
  const info = await fs.lstat(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Build directory changed');
  return `${info.dev}:${info.ino}`;
}

async function requireNewTree(tree) {
  try { await fs.lstat(tree); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw Error('Build tree already exists; inspect it rather than overwrite');
}

async function materializeBuildTree(target, snapshot) {
  if (snapshot) {
    for (const name of Object.keys(snapshot.currentFileSHA256)) {
      const destination = path.join(target, ...name.split('/'));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(path.join(vendor, ...name.split('/')), destination, fs.constants.COPYFILE_EXCL);
    }
    await fs.copyFile(path.join(vendor, 'UPSTREAM-PROVENANCE.json'), path.join(target, 'UPSTREAM-PROVENANCE.json'), fs.constants.COPYFILE_EXCL);
  } else {
    run('git', ['clone', '--no-hardlinks', CACHE, target]);
    run('git', ['checkout', '--detach', PIN], target);
  }
  const prepared = await checkBuildTree(target, { allowGitFallback: snapshot === null });
  if (snapshot && prepared.acceptedSourceTreeSHA256 !== snapshot.acceptedSourceTreeSHA256)
    throw Error('Pinned upstream source changed while copying');
}

async function prepareBuildTree(tree) {
  await fs.mkdir(BUILD, { recursive: true });
  const buildIdentity = await directoryIdentity(BUILD);
  await requireNewTree(tree);
  let hasVendor = true;
  try { await fs.access(vendor); }
  catch (error) { if (error.code !== 'ENOENT') throw error; hasVendor = false; }
  const snapshot = hasVendor ? await verifyPinnedSnapshot(vendor) : null;
  if (process.platform !== 'win32') {
    // POSIX rename can replace an empty competing directory. Retain exclusive
    // direct creation there rather than overwrite another writer's entry.
    await noReparsePaths(tree);
    if (await directoryIdentity(BUILD) !== buildIdentity) throw Error('Build directory changed during preparation');
    await fs.mkdir(tree);
    await materializeBuildTree(tree, snapshot);
    return;
  }

  const pending = await fs.mkdtemp(path.join(BUILD, 'upstream-pending-'));
  const pendingIdentity = await directoryIdentity(pending);
  await materializeBuildTree(pending, snapshot);

  await noReparsePaths(pending, tree);
  if (await directoryIdentity(BUILD) !== buildIdentity || await directoryIdentity(pending) !== pendingIdentity)
    throw Error('Build directory changed before publication');
  await requireNewTree(tree);
  // A complete tree is published at once. Windows rename cannot replace an
  // ordinary directory that was created by another writer at this path.
  await fs.rename(pending, tree);
  if (await directoryIdentity(BUILD) !== buildIdentity || await directoryIdentity(tree) !== pendingIdentity)
    throw Error('Prepared build directory changed during publication');
}

export async function main(argv = process.argv.slice(2)) {
  const phases = ['--prepare', '--regression', '--patch', '--compile', '--package'];
  const [phase] = argv;
  if (argv.length !== 1 || !phases.includes(phase))
    throw Error('Usage: build.mjs ' + phases.join(' | '));
  await noReparsePaths(BUILD);
  await fs.mkdir(BUILD, { recursive: true });
  // The package pathname belongs to this BUILD. Hold the same lock from its
  // first inspection through publication, readback and any rollback.
  const lock = path.join(BUILD, 'build-phase.lock');
  try { await fs.mkdir(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('Build phase already active or interrupted; inspect ' + lock);
    throw error;
  }
  const lockIdentity = await directoryIdentity(lock);
  try { await runBuildPhase(phase); }
  finally {
    if (await directoryIdentity(lock) !== lockIdentity) throw Error('Build phase lock changed; preserve and inspect');
    await fs.rmdir(lock);
  }
}

async function runBuildPhase(phase) {
  // COPYFILE_EXCL protects new files only. Existing adapted inputs and outputs
  // also need ancestry checks before any write can follow a planted link.
  const buildTree = path.join(BUILD, 'upstream');
  await noReparsePaths(BUILD, path.join(BUILD, 'adapted-compile.json'),
    ...[...modules, 'adapted.cjs', 'regression.test.ts'].map(name => path.join(buildTree, 'src', name)),
    path.join(buildTree, 'tsup.adapted.config.ts'));
  await noReparseTree(path.join(buildTree, 'adapted-dist'));
  await noReparseTree(path.join(BUILD, 'plugin/vortex-agent'));
if (phase === '--prepare') {
  await prepareBuildTree(buildTree);
} else if (phase === '--regression') {
  await fs.copyFile(path.join(source, 'regression.test.ts'), path.join(BUILD, 'upstream', 'src', 'regression.test.ts'));
} else if (phase === '--patch') {
  const tree = path.join(BUILD, 'upstream');
  await checkBuildTree(tree);
  await preservePreviousBuild(path.join(BUILD, 'plugin/vortex-agent'));
  for (const name of modules) await fs.copyFile(path.join(source, name), path.join(tree, 'src', name));
  await fs.writeFile(path.join(tree, 'src', 'adapted.cjs'), ADAPTED_ENTRYPOINT);
  const config = await fs.readFile(path.join(tree, 'tsup.config.ts'), 'utf8');
  await fs.writeFile(path.join(tree, 'tsup.adapted.config.ts'), adaptedConfig(config));
} else if (phase === '--compile') {
  const tree = path.join(BUILD, 'upstream');
  await checkBuildTree(tree);
  const inputs = await compileInputs(tree);
  run(process.execPath, [path.join(tree, 'node_modules/tsup/dist/cli-default.js'), '--config', 'tsup.adapted.config.ts'], tree);
  if (JSON.stringify(await compileInputs(tree)) !== JSON.stringify(inputs)) throw Error('Build inputs changed while compiling');
  await fs.writeFile(path.join(BUILD, 'adapted-compile.json'), JSON.stringify({ inputs,
    bundleSha256: await sha(path.join(tree, 'adapted-dist/index.js')) }, null, 2));
} else if (phase === '--package') {
  const tree = path.join(BUILD, 'upstream');
  const upstream = await checkBuildTree(tree);
  const current = await compileInputs(tree);
  const packageFiles = {};
  for (const [name, input] of Object.entries(packageInputs)) {
    const file = path.join(tree, input);
    await noReparsePaths(file);
    packageFiles[name] = await fs.readFile(file);
  }
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const bundleSha256 = hash(packageFiles['index.js']);
  assertCompileReceipt(JSON.parse(await fs.readFile(path.join(BUILD, 'adapted-compile.json'), 'utf8')), current, bundleSha256);
  const sources = {};
  for (const name of maintainedSources) {
    const file = path.join(source, name);
    await noReparsePaths(file);
    sources[name] = await sha(file);
  }
  if (sources[inventoryName] !== hash(inventoryBytes)) throw Error('Maintained source inventory changed');
  for (const name of modules) if (current.inputs['src/' + name] !== sources[name]) throw Error('Build copy differs: ' + name);
  const licenseFileSHA256 = {};
  for (const name of ['LICENSE.md', 'THIRD-PARTY-NOTICES.md']) {
    licenseFileSHA256[name] = hash(packageFiles[name]);
    if (licenseFileSHA256[name] !== upstream.currentFileSHA256[name])
      throw Error('Pinned upstream content differs: ' + name);
  }
  packageFiles['info.json'] = JSON.stringify({ id: 'vortex-agent', name: 'Vortex Agent (guarded MCP)', author: 'Alan Tse; local adapted fork', version: '1.1.0', description: 'DPAPI-authenticated curated MCP adapter; reviewed own-local ZIP installation; external deployment verification required', type: 'extension' }, null, 2);
  packageFiles['provenance.json'] = JSON.stringify({ upstream: 'https://github.com/alandtse/vortex-mcp', commit: PIN,
    maintainedSource: source, workspaceRoot: current.workspaceRoot, protocol: 'vortex-agent/1', version: '1.1.0', installSupported: false, receiptVersion: 2,
    packageSchemaVersion: 2, licenseFileSHA256,
    sourceOffer: { repository: 'https://github.com/Antrakt92/vortex-nexus-modding-mcp',
      description: 'Corresponding adapter source, build scripts, upstream source pins and dependency lockfile.' },
    authentication: 'Windows-DPAPI-CurrentUser-bearer', vortexSourceCommit: '41be6d4556568a605d6131b8c5ca90ff26dec6ac',
    pluginSha256: bundleSha256, lockfileSha256: current.inputs['pnpm-lock.yaml'],
    upstreamControlSha256: current.inputs['src/vortexControl.ts'], sources }, null, 2);
  const plugin = path.join(BUILD, 'plugin', 'vortex-agent');
  await publishPackage(plugin, packageFiles, hash);
  console.log(plugin);
}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  process.stderr.write(error.message + '\n'); process.exitCode = 1;
});
