import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createToolCaller } from './session.mjs';
import { assertTrackedArchiveGeneration } from './tracked-owner-host.mjs';

const require = (condition, code) => { if (!condition) throw Error(code); };
const digest = value => createHash('sha256').update(value).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const maximumMailboxArchiveBytes = 256 * 1024 ** 2;
const downloadId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const contextKeys = ['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'];

/** Read-only observation. This never approves a renderer or starts file custody. */
export async function inspectTrackedOwnerWindow(packages, profileId, call = createToolCaller(), {includeBaseline=false}={}) {
  require(downloadId(profileId) && Array.isArray(packages) && packages.length >= 1 && packages.length <= 8,
    'TRACKED_WINDOW_SCOPE');
  require(new Set(packages.map(row=>row.downloadId)).size === packages.length
    && new Set(packages.map(row=>row.fileId)).size === packages.length,
    'TRACKED_WINDOW_DUPLICATE');
  for (const row of packages) require(downloadId(row.downloadId) && [row.modId,row.fileId,row.bytes].every(positive)
    && row.bytes<=maximumMailboxArchiveBytes
    && sha(row.sha256) && sha(row.manifestSHA256) && ['zip','7z','rar4','rar5'].includes(row.format)
    && typeof row.archiveFilename === 'string' && /^[^ .<>:"/\\|?*~\x00-\x1f][^<>:"/\\|?*~\x00-\x1f]{0,192}\.(zip|7z|rar)$/i.test(row.archiveFilename),
  'TRACKED_WINDOW_ORIGINAL');
  const ownerIds=packages.map(({archiveFilename})=>path.basename(archiveFilename,path.extname(archiveFilename)));
  require(ownerIds.every(id=>id===id.trim() && !id.endsWith('.') && !/\.installing$/i.test(id)),
    'TRACKED_WINDOW_OWNER_NAME');
  require(new Set(ownerIds.map(id=>id.toLowerCase())).size===ownerIds.length,
    'TRACKED_WINDOW_DUPLICATE_OWNER');

  const health=await call('health',{});
  const scope={gameId:'cyberpunk2077',profileId};
  require(health.gameId === scope.gameId && health.profileId === profileId, 'TRACKED_WINDOW_PROFILE_CHANGED');
  const context=Object.fromEntries(contextKeys.map(key=>[key,health[key]]));
  const readState=()=>call('read_collection_release_state',scope);
  const manifestPath=path.join(context.gamePath,'vortex.deployment.json');
  const readManifest=async()=>digest(await fs.readFile(manifestPath));
  const readAutomation=()=>call('read_deployment_automation',scope);
  const readNativeStatus=async()=>{
    const [host,collection,native]=await Promise.all([
      call('read_native_host_activity',scope),call('read_collection_health',{}),call('read_native_preflight',{}),
    ]);
    return {activity:host.activity,activeCollection:collection.collectionSession?.present,
      updater:native.updater,appVersion:native.appVersion};
  };
  const [before,manifest,nativeBefore,automation]=await Promise.all([
    readState(),readManifest(),readNativeStatus(),readAutomation(),
  ]);
  const planned=await Promise.all(packages.map(async (row,index)=>{
    const proof=await call('read_tracked_nexus_original',{...context,downloadId:row.downloadId,
      nexusModId:row.modId,nexusFileId:row.fileId,size:row.bytes,sha256:row.sha256});
    require(proof.archiveSha256Verified === true && proof.format === row.format && sha(proof.archiveGenerationSHA256),
      'TRACKED_WINDOW_ARCHIVE_UNVERIFIED');
    require(sha(proof.archiveFilenameSHA256),'TRACKED_WINDOW_ARCHIVE_FILENAME_PROOF_UNAVAILABLE');
    require(proof.archiveFilenameSHA256===digest(row.archiveFilename),'TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED');
    const oldOwners=before.raw.mods.filter(owner=>Number(owner.attributes?.modId)===row.modId);
    const ownerId=ownerIds[index];
    const occupied=before.raw.mods.some(owner=>owner.archiveId===row.downloadId
      || (Number(owner.attributes?.modId)===row.modId && Number(owner.attributes?.fileId)===row.fileId)
      || [owner.id,owner.installationPath].some(name=>name?.toLowerCase()===ownerId.toLowerCase()));
    const present=await Promise.all(['','.installing'].map(suffix=>fs.lstat(path.join(context.stagingPath,ownerId+suffix))
      .then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;})));
    return {ownerId,nexusModId:row.modId,nexusFileId:row.fileId,archiveName:row.archiveFilename,downloadId:row.downloadId,
      archiveSHA256:row.sha256,archiveBytes:row.bytes,archiveGenerationSHA256:proof.archiveGenerationSHA256,
      manifestSHA256:row.manifestSHA256,expectedEnabled:false,occupied:occupied||present.some(Boolean),
      oldOwners:oldOwners.map(owner=>({modId:owner.id,ruleHash:owner.ruleHash,recordSHA256:owner.recordSHA256}))};
  }));
  const [after,newManifest,afterHealth,afterAutomation,nativeAfter]=await Promise.all([
    readState(),readManifest(),call('health',{}),readAutomation(),readNativeStatus(),
  ]);
  require(isDeepStrictEqual(nativeBefore,nativeAfter),'TRACKED_WINDOW_NATIVE_DRIFT');
  const protectedStateSHA256=digest(JSON.stringify(before));
  require(protectedStateSHA256===digest(JSON.stringify(after)) && manifest===newManifest
    && typeof automation.pendingDeployment==='boolean' && automation.enabled===before.automation.deploy
    && JSON.stringify(automation)===JSON.stringify(afterAutomation)
    && JSON.stringify(context)===JSON.stringify(Object.fromEntries(contextKeys.map(key=>[key,afterHealth[key]]))),
  'TRACKED_WINDOW_DRIFT');
  for (const row of planned) {
    try {
      assertTrackedArchiveGeneration(path.join(context.downloadPath,row.archiveName),row.archiveGenerationSHA256);
    } catch (error) {
      throw new Error('TRACKED_WINDOW_ARCHIVE_FILENAME_UNVERIFIED',{cause:error});
    }
  }
  const observation={schema:'tracked-side-by-side-window-observation/1',observedAtUTC:new Date().toISOString(),
    context,planned,deploymentManifestSHA256:manifest,protectedStateSHA256,
    ...nativeAfter,autoDeploy:before.automation.deploy,deploymentPending:automation.pendingDeployment,
    liveTransportVerified:false,approved:false};
  if(includeBaseline) observation.baseline={context,state:before,stateSHA256:protectedStateSHA256,
    deploymentManifestSHA256:manifest};
  return observation;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [input,profileId,option,...extra]=process.argv.slice(2);
    require(path.isAbsolute(input ?? '') && !extra.length && (option===undefined || option==='--include-baseline'),
      'Usage: tracked-owner-preflight.mjs ABSOLUTE_PLAN PROFILE_ID [--include-baseline]');
    const stat=await fs.lstat(input);
    require(stat.isFile() && !stat.isSymbolicLink() && stat.size<=2*1024*1024,'TRACKED_WINDOW_INPUT');
    const document=JSON.parse(await fs.readFile(input,'utf8'));
    console.log(JSON.stringify(await inspectTrackedOwnerWindow(document.packages,profileId,undefined,
      {includeBaseline:option==='--include-baseline'}),null,2));
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
