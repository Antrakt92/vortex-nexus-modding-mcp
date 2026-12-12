import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { runTrackedOwnerMailbox } from './tracked-owner-mailbox.mjs';

const require=(condition,code)=>{if(!condition)throw Error(code);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const same=(left,right)=>typeof left === 'string' && typeof right === 'string' && path.relative(left,right)==='';
const hash=value=>typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function assertNativePath(value, directory) {
  require(typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value,
    'TRACKED_HOST_PATH');
  const stat=fs.lstatSync(value,{bigint:true});
  require((directory?stat.isDirectory():stat.isFile()&&stat.nlink===1n) && !stat.isSymbolicLink()
    && same(value,fs.realpathSync.native(value)),'TRACKED_HOST_PATH');
  return stat;
}

export function assertTrackedOwnerRoots(plan) {
  for (const [field, key] of [['game','gamePath'],['stage','stagingPath'],['downloads','downloadPath']]) {
    const stat=assertNativePath(plan[field],true);
    require(stat.ino>0n && `${stat.dev}:${stat.ino}`===plan.filesystemIds?.[key],
      'TRACKED_HOST_ROOT_GENERATION_CHANGED');
  }
}

export function assertTrackedArchiveGeneration(file,expected) {
  const stat=assertNativePath(file,false);
  const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
  require(stat.ino>0n && digest(stamp)===expected,'TRACKED_HOST_ARCHIVE_GENERATION_CHANGED');
}

function manifestDigest(file) {
  const before=assertNativePath(file,false);
  require(before.size>0n && before.size<=16n*1024n*1024n,'TRACKED_HOST_MANIFEST');
  const bytes=fs.readFileSync(file);
  const after=assertNativePath(file,false);
  require(before.dev===after.dev && before.ino===after.ino && before.ctimeNs===after.ctimeNs
    && BigInt(bytes.length)===before.size,'TRACKED_HOST_MANIFEST');
  return digest(bytes);
}

export function assertTrackedOwnerHostQuiet(state, profileId, expectedPending = false) {
  const gameId='cyberpunk2077',profiles=state.settings?.profiles,session=state.session;
  const activities=session?.base?.activity;
  const tools=session?.base?.toolsRunning;
  const pending=state.persistent?.deployment?.needToDeploy;
  const downloads=state.persistent?.downloads?.files;
  require(profiles?.activeProfileId===profileId && profiles.nextProfileId===profileId
    && state.persistent?.profiles?.[profileId]?.gameId===gameId
    && state.settings?.automation?.deploy===false
    && pending && typeof expectedPending==='boolean'
    && [true,false,undefined].includes(pending[gameId]) && (pending[gameId]===true)===expectedPending
    && tools && !Array.isArray(tools) && Object.keys(tools).length===0
    && activities && !Array.isArray(activities)
    && Object.values(activities).every(row=>Array.isArray(row)&&row.length===0)
    && downloads && !Array.isArray(downloads)
    && Object.values(downloads).every(row=>row && ['finished','failed','paused','redirect'].includes(row.state))
    && session?.collections && session.collections.activeSession===undefined
    && Array.isArray(session?.notifications?.dialogs) && session.notifications.dialogs.length===0,
  'TRACKED_HOST_BUSY_OR_PROFILE_CHANGED');
}

export function supportsTrackedOwnerHostPlan(plan) {
  return plan?.appVersion==='2.11.0' || (plan?.appVersion==='2.12.0'
    && plan.schema==='tracked-owner-launch/1'
    && !Object.hasOwn(plan,'patchedPayloadFile') && !Object.hasOwn(plan,'patchedPayloadSHA256')
    && Array.isArray(plan.rows) && plan.rows.length>0 && plan.rows.length<=8
    && plan.rows.every(row=>row?.format==='zip' && !Object.hasOwn(row,'collectionInstallSpec')));
}

async function runHost({launchFile,launchSHA256,actual,getState,register,readback},schema,bind) {
  require(hash(launchSHA256)&&assertNativePath(launchFile,false).size<=2n*1024n*1024n,'TRACKED_HOST_LAUNCH_PLAN');
  const bytes=fs.readFileSync(launchFile);
  require(digest(bytes)===launchSHA256,'TRACKED_HOST_LAUNCH_PLAN_CHANGED');
  const plan=JSON.parse(bytes);
  require(plan?.schema===schema && plan.approved === true && plan.gameId==='cyberpunk2077'
    && supportsTrackedOwnerHostPlan(plan) && Array.isArray(plan.rows) && plan.rows.length>0 && plan.rows.length<=8
    && hash(plan.deploymentManifestSHA256),
  'TRACKED_HOST_LAUNCH_PLAN');
  const root=path.dirname(launchFile);
  assertNativePath(root,true);
  const verifyHost=()=>{
    const identity=actual();
    require(plan.appVersion===identity.appVersion && same(plan.resources,identity.resources)
      && same(plan.userData,identity.userData) && same(plan.game,identity.game)
      && same(plan.stage,identity.stage) && same(plan.downloads,identity.downloads),
    'TRACKED_HOST_WRONG_INSTANCE');
    require(typeof plan.deploymentPending==='boolean','TRACKED_HOST_LAUNCH_PLAN');
    assertTrackedOwnerHostQuiet(getState(),plan.profileId,plan.deploymentPending);
    assertTrackedOwnerRoots(plan);
    require(manifestDigest(path.join(plan.game,'vortex.deployment.json'))===plan.deploymentManifestSHA256,
      'TRACKED_HOST_MANIFEST_CHANGED');
  };
  require(plan.rows.every(row=>row?.selection?.profileId===plan.profileId),
    'TRACKED_HOST_LAUNCH_TARGET');
  verifyHost();
  const handlers=bind ? await bind({plan,launchFile,register,readback}) : {register,readback};
  require(typeof handlers?.register==='function' && typeof handlers.readback==='function','TRACKED_HOST_HANDLERS');
  if(bind) verifyHost();
  return runTrackedOwnerMailbox({root,stage:plan.stage,downloads:plan.downloads,rows:plan.rows,
    deadline:plan.deadline,sessionId:plan.sessionId,verifyHost,
    verifyArchive: (file,row)=>assertTrackedArchiveGeneration(file,row.archiveGenerationSHA256),
    register:handlers.register,readback:handlers.readback});
}

/** Source-owned lifecycle hook. The fixed launcher supplies a one-use, digest-pinned plan. */
export function runTrackedOwnerHost(options) {
  return runHost(options,'tracked-owner-launch/1');
}

/** Fixed patched scope used by the renderer's dedicated patched entry. */
export function runTrackedPatchedOwnerHostWindow(options,bind) {
  require(typeof bind==='function','TRACKED_HOST_PATCHED_BINDER_REQUIRED');
  return runHost(options,'tracked-owner-patched-launch/1',bind);
}
