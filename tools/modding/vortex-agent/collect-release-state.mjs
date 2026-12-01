import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {captureDiskBaseline, LIMITS} from './capture-disk-baseline.mjs';
import {createToolCaller, validateContext} from './session.mjs';
import {CONTEXT_KEYS} from './plan-contract.mjs';

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function need(ok, code) {
  if (!ok) throw Error(code);
}

function activeContext(health) {
  need(health?.protocol === 'vortex-agent/1', 'RELEASE_CAPTURE_WRONG_PROTOCOL');
  const current = Object.fromEntries(CONTEXT_KEYS.map(key => [key, health[key]]));
  validateContext(current);
  need(current.gameId === 'cyberpunk2077', 'RELEASE_CAPTURE_WRONG_GAME');
  return current;
}

function checkMetadata(snapshot, context) {
  need(snapshot?.gameId === context.gameId && snapshot.profileId === context.profileId
    && snapshot.nativeEffects === false && snapshot.diskDeploymentVerified === false
    && Array.isArray(snapshot.tags) && Array.isArray(snapshot.raw?.mods)
    && Array.isArray(snapshot.raw?.profiles) && Array.isArray(snapshot.raw?.downloads)
    && snapshot.raw.serializationSchema === 'sorted-object-keys-arrays-ordered-Date-ISO-v1',
  'RELEASE_CAPTURE_NATIVE_STATE_UNAVAILABLE');
}

async function verifyFile(file, expected, limit) {
  const descriptor = await fs.open(file, 'r');
  try {
    const stat = await descriptor.stat();
    need(stat.isFile() && stat.size > 0 && stat.size <= limit, 'RELEASE_CAPTURE_FILE_REFUSED');
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    for await (const chunk of descriptor.createReadStream({autoClose:false,start:0,end:stat.size-1})) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    const after = await fs.lstat(file);
    need(after.isFile() && ['dev','ino','size','mtimeMs','ctimeMs'].every(key => after[key] === stat[key])
      && bytes === stat.size && hash.digest('hex') === expected, 'RELEASE_CAPTURE_FILE_CHANGED');
  } finally { await descriptor.close(); }
}

export async function collectReleaseState({input, inputSHA256, output, candidate, call = createToolCaller(),
    capture = captureDiskBaseline}) {
  need(typeof candidate?.path === 'string' && path.isAbsolute(candidate.path)
    && digest(candidate.sha256), 'RELEASE_CAPTURE_CANDIDATE_REQUIRED');
  await verifyFile(candidate.path, candidate.sha256, 512 * 1024 * 1024);
  const context = activeContext(await call('health'));
  const scope = {gameId:context.gameId, profileId:context.profileId};
  const activity = async () => {
    const state = await call('wait_for_collection_activity', {...scope, timeoutMs:1});
    need(state.collectionSession?.available === true && state.collectionSession.present === false
      && state.nativeDialog?.available === true && state.nativeDialog.count === 0
      && state.renderer?.available === true
      && ['installNow','done','downloadUpdate'].every(name => state.renderer.prompts?.[name] === false),
    'RELEASE_CAPTURE_COLLECTION_BUSY');
  };
  await activity();
  const before = await call('read_collection_release_state', scope);
  checkMetadata(before, context);
  const disk = await capture({input, inputSHA256, output, apply:true});
  const diskContext = validateContext(disk.health);
  need(disk.status === 'captured' && disk.noManagedWrites === true && disk.manifestPairs > 0
    && same(diskContext, context) && digest(disk.sha256)
    && path.resolve(disk.file) === path.resolve(output, 'ROOT-DISK-BEFORE.json'),
  'RELEASE_CAPTURE_DISK_CONTEXT_DIFFERS');
  await verifyFile(disk.file, disk.sha256, 64 * 1024 * 1024);
  const diskBytes = await fs.readFile(disk.file);
  need(sha(diskBytes) === disk.sha256, 'RELEASE_CAPTURE_FILE_CHANGED');
  const physical = JSON.parse(diskBytes);
  need(physical.schema === 'root-current-physical-ledger/1'
    && same(validateContext(physical.health), context)
    && digest(physical.manifestSHA256) && physical.records?.length === disk.manifestPairs,
  'RELEASE_CAPTURE_DISK_CONTEXT_DIFFERS');
  await verifyFile(path.join(context.gamePath, 'vortex.deployment.json'), physical.manifestSHA256, LIMITS.manifestBytes);
  await verifyFile(candidate.path, candidate.sha256, 512 * 1024 * 1024);
  const after = await call('read_collection_release_state', scope);
  checkMetadata(after, context);
  await activity();
  need(same(activeContext(await call('health')), context) && same(before, after), 'RELEASE_CAPTURE_NATIVE_STATE_CHANGED');
  await verifyFile(path.join(context.gamePath, 'vortex.deployment.json'), physical.manifestSHA256, LIMITS.manifestBytes);
  const record = {
    schema:'collection-release-state-and-disk/1', atUTC:new Date().toISOString(), context, candidate,
    disk:{path:disk.file, sha256:disk.sha256, manifestSHA256:physical.manifestSHA256},
    state:after, stateSHA256:sha(JSON.stringify(after)), nativeEffects:false,
  };
  const parent = await fs.lstat(output);
  need(parent.isDirectory() && !parent.isSymbolicLink(), 'RELEASE_CAPTURE_OUTPUT_REFUSED');
  const file = path.join(output, 'RELEASE-STATE-AND-DISK.json');
  const data = Buffer.from(JSON.stringify(record, null, 2) + '\n');
  const handle = await fs.open(file, 'wx');
  try { await handle.writeFile(data); await handle.sync(); }
  finally { await handle.close(); }
  await verifyFile(file, sha(data), 8 * 1024 * 1024);
  const afterParent = await fs.lstat(output);
  need(afterParent.isDirectory() && afterParent.dev === parent.dev && afterParent.ino === parent.ino,
    'RELEASE_CAPTURE_OUTPUT_REFUSED');
  return {file, sha256:sha(data), manifestPairs:disk.manifestPairs, nativeEffects:false,
    releaseBaseline:{candidateSHA256:candidate.sha256, manifestSHA256:physical.manifestSHA256,
      stateSHA256:record.stateSHA256}};
}

async function main(args) {
  const flags = ['--input','--input-sha256','--output','--candidate','--candidate-sha256'];
  need(args.length === 2 * flags.length && flags.every((flag,index) => args[index * 2] === flag),
    'RELEASE_CAPTURE_INVALID_ARGUMENTS');
  const [input, inputSHA256, output, candidatePath, candidateSHA256] = args.filter((_arg, index) => index % 2 === 1);
  return collectReleaseState({input,inputSHA256,output,candidate:{path:candidatePath,sha256:candidateSHA256}});
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(JSON.stringify({error:/^[A-Z_]{1,100}$/.test(error?.message ?? '') ? error.message : 'RELEASE_CAPTURE_REFUSED'}));
    process.exitCode = 1;
  });
}
