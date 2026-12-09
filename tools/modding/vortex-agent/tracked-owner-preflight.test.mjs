import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectTrackedOwnerWindow } from './tracked-owner-preflight.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tracked-preflight-')));
  const gamePath = path.join(root, 'game');
  const stagingPath = path.join(root, 'staging');
  const downloadPath = path.join(root, 'downloads');
  const archiveFilename = 'Nexus Original.zip';
  const file = path.join(downloadPath, archiveFilename);
  const archive = 'ordinary fixture archive';
  t.after(async () => {
    for (const entry of await fs.readdir(downloadPath)) await fs.unlink(path.join(downloadPath, entry));
    await fs.unlink(path.join(gamePath, 'vortex.deployment.json'));
    for (const dir of [gamePath, stagingPath, downloadPath, root]) await fs.rmdir(dir);
  });
  await Promise.all([gamePath, stagingPath, downloadPath].map(dir => fs.mkdir(dir)));
  await fs.writeFile(path.join(gamePath, 'vortex.deployment.json'), '{}');
  await fs.writeFile(file, archive);
  const {dev, ino, size, mtimeNs, ctimeNs} = await fs.stat(file, {bigint: true});
  const packageRow = {archiveFilename, downloadId:'exact-download', modId:100, fileId:200,
    format:'zip', bytes:archive.length, sha256:digest(archive), manifestSHA256:digest('fixture manifest')};
  const archiveGenerationSHA256 = digest([dev, ino, size, mtimeNs, ctimeNs].join(':'));
  const context = {gameId:'cyberpunk2077', profileId:'exact-profile', gamePath, stagingPath, downloadPath,
    filesystemIds:{}};
  const answers = {
    health: context,
    read_collection_release_state: {raw:{mods:[]}, automation:{deploy:false}},
    read_native_host_activity: {activity:{}},
    read_collection_health: {collectionSession:{present:false}},
    read_native_preflight: {appVersion:{available:true,value:'2.11.0'},updater:{available:true,state:'idle',sequence:0}},
    read_deployment_automation: {enabled:false, pendingDeployment:false},
    read_tracked_nexus_original: {format:'zip', archiveSha256Verified:true, archiveGenerationSHA256,
      archiveFilenameSHA256:digest(archiveFilename)},
  };
  const inspect = (row, after = {}) => {
    const reads = new Map();
    return inspectTrackedOwnerWindow([row], context.profileId, async name => {
      const repeat = reads.has(name);
      reads.set(name, true);
      return repeat && Object.hasOwn(after,name) ? after[name] : answers[name];
    });
  };
  return {downloadPath, archive, packageRow, archiveGenerationSHA256, inspect};
}

test('preflight joins the supplied filename to the exact tracked archive generation', async t => {
  const {packageRow, archiveGenerationSHA256, inspect} = await fixture(t);
  const result = await inspect(packageRow, {read_native_preflight:{
    appVersion:{available:true,value:'2.11.0'},updater:{available:true,state:'idle',sequence:0},
    observedAtUTC:'2026-12-09T12:00:00.000Z',
  }});
  assert.equal(result.planned[0].archiveName, packageRow.archiveFilename);
  assert.equal(result.planned[0].archiveGenerationSHA256, archiveGenerationSHA256);
  assert.equal(result.planned[0].occupied, false);
  assert.equal(result.approved, false);
});

test('preflight rejects a missing file and a different physical generation with identical archive bytes', async t => {
  const {downloadPath, archive, packageRow, inspect} = await fixture(t);
  const file = path.join(downloadPath, packageRow.archiveFilename);
  await fs.rename(file, file + '.old');
  await assert.rejects(inspect(packageRow), /TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED/);
  await fs.writeFile(file, archive);
  await assert.rejects(inspect(packageRow), /TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED/);
});

test('preflight requires literal tracked filename spelling even for the same Windows file',
  {skip: process.platform !== 'win32'}, async t => {
    const {downloadPath, packageRow, inspect} = await fixture(t);
    const archiveFilename = packageRow.archiveFilename.toLowerCase();
    const names = [packageRow.archiveFilename, archiveFilename];
    const [tracked, alternate] = await Promise.all(names.map(name =>
      fs.stat(path.join(downloadPath, name), {bigint: true})));
    assert.equal(alternate.ino, tracked.ino);
    await assert.rejects(inspect({...packageRow, archiveFilename}), /TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED/);
  });

test('preflight rejects unsafe and colliding derived owner IDs before consulting MCP', async t => {
  const {packageRow} = await fixture(t);
  const remote = async () => { throw Error('UNEXPECTED_MCP_READ'); };
  for (const archiveFilename of ['Nexus Original .zip', 'Nexus Original..zip', 'Nexus Original.installing.zip']) {
    await assert.rejects(inspectTrackedOwnerWindow([{...packageRow,archiveFilename}], 'exact-profile', remote),
      /TRACKED_WINDOW_OWNER_NAME/);
  }
  const duplicate = {...packageRow,archiveFilename:'NEXUS ORIGINAL.7z',format:'7z',downloadId:'second-download',fileId:201};
  await assert.rejects(inspectTrackedOwnerWindow([packageRow,duplicate], 'exact-profile', remote),
    /TRACKED_WINDOW_DUPLICATE_OWNER/);
});

test('preflight refuses newly active host, collection or updater state after proving archives', async t => {
  const {packageRow,inspect} = await fixture(t);
  for (const after of [
    {read_native_host_activity:{activity:{available:true,otherActivityCount:1}}},
    {read_collection_health:{collectionSession:{present:true}}},
    {read_native_preflight:{appVersion:{available:true,value:'2.11.0'},updater:{available:true,state:'downloaded',sequence:1}}},
  ]) await assert.rejects(inspect(packageRow,after), /TRACKED_WINDOW_NATIVE_DRIFT/);
});
