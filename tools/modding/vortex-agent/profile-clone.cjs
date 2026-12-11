'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {readNativeHostActivity} = require('./native-preflight.cjs');

const cloneName = /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,62}[A-Za-z0-9])?$/;
const profileId = /^[A-Za-z0-9_-]{1,80}$/;
const limits = {entries:2048,depth:12,fileBytes:64*1024*1024,bytes:256*1024*1024};
const need = (value,reason) => { if (!value) throw Error('PROFILE_CLONE_' + reason); };
const sha = data => createHash('sha256').update(data).digest('hex');
const stamp = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
const own = (file) => fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});

function directory(file) {
  const stat = own(file);
  need(stat?.isDirectory() && !stat.isSymbolicLink() && stat.ino > 0n
    && path.relative(file,fs.realpathSync.native(file)) === '', 'PATH_CHANGED');
  return identity(stat);
}

function inventory(root) {
  if (!own(root)) return null;
  directory(root);
  const entries = [];
  let total = 0;
  const walk = (folder,depth) => {
    need(depth <= limits.depth, 'SIZE_LIMIT');
    const names = fs.readdirSync(folder).sort();
    need(new Set(names.map(name=>name.toLowerCase())).size === names.length, 'PATH_CHANGED');
    for (const name of names) {
      need(entries.length < limits.entries && !/[<>:"/\\|?*\x00-\x1f]/.test(name)
        && !/[ .]$/.test(name) && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name),'PATH_CHANGED');
      const file = path.join(folder,name), rel = path.relative(root,file);
      const stat = own(file);
      if (stat?.isDirectory()) {
        entries.push({rel,folder:true,stamp:directory(file)});
        walk(file,depth+1);
      } else {
        need(stat?.isFile() && !stat.isSymbolicLink() && stat.ino > 0n && stat.nlink === 1n
          && path.relative(file,fs.realpathSync.native(file)) === '', 'PATH_CHANGED');
        total += Number(stat.size);
        need(stat.size <= BigInt(limits.fileBytes) && total <= limits.bytes, 'SIZE_LIMIT');
        entries.push({rel,folder:false,stamp:stamp(stat),bytes:Number(stat.size)});
      }
    }
  };
  walk(root,0);
  return {node:directory(root),entries};
}

async function readFile(file,row) {
  const handle = await fs.promises.open(file,'r');
  try {
    need(stamp(await handle.stat({bigint:true})) === row.stamp,'FILE_CHANGED');
    const bytes = Buffer.alloc(row.bytes);
    for (let offset=0; offset<bytes.length;) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
      need(bytesRead > 0,'FILE_CHANGED');
      offset += bytesRead;
    }
    const {bytesRead} = await handle.read(Buffer.alloc(1),0,1,bytes.length);
    need(bytesRead === 0 && stamp(await handle.stat({bigint:true})) === row.stamp,'FILE_CHANGED');
    return bytes;
  } finally { await handle.close(); }
}

function inspectCloneDependencies(state,{gameId,profileId:sourceId}) {
  const source = state.persistent?.profiles?.[sourceId];
  const mods = state.persistent?.mods?.[gameId];
  need(source?.id === sourceId && source.gameId === gameId && source.modState && mods,'SOURCE_CHANGED');
  const ordinaryEnabled = new Set(Object.entries(source.modState)
    .filter(([id,flag])=>flag?.enabled === true && mods[id]?.type !== 'collection').map(([id])=>id));
  const blocked = [...ordinaryEnabled].filter(id=>{
    const rules = mods[id]?.rules ?? [];
    return mods[id]?.state !== 'installed' || !Array.isArray(rules) || !rules.every(rule=>rule?.reference
      && !(rule.reference.id !== undefined && !Object.hasOwn(mods,rule.reference.id)
        && ['fileExpression','fileMD5','logicalFileName'].some(key=>rule.reference[key] !== undefined))
      && (!['requires','recommends'].includes(rule.type) || rule.ignored === true));
  });
  return {ordinaryEnabled,blocked};
}

function readProfileCloneReadiness(api,selectors,util,args) {
  const {activity} = readNativeHostActivity(api,selectors,util,args);
  const {blocked} = inspectCloneDependencies(api.getState(),args);
  return {...args,nativeEffects:false,dependencyChecksClear:blocked.length===0,
    blockingOwnerCount:blocked.length,blockingOwners:blocked.slice(0,100),idle:activity.available
      && activity.runningToolCount===0 && activity.modActivityCount===0 && activity.otherActivityCount===0};
}

async function cloneActiveCyberpunkProfile(api,actions,selectors,util,args,admit,effect,beforeCompletion) {
  need(args.gameId === 'cyberpunk2077' && profileId.test(args.profileId) && cloneName.test(args.cloneName), 'INPUT_INVALID');
  const admission = await admit();
  need(['2.11.0','2.12.0'].includes(admission.hostVersion) && typeof actions.setProfile === 'function', 'HOST_UNREVIEWED');
  const cloneId = 'mcp-' + sha(JSON.stringify([args.profileId,args.requestId])).slice(0,24);
  const userData = util.getVortexPath('userData');
  need(path.isAbsolute(userData),'PATH_CHANGED');
  const gameData = path.join(userData,args.gameId), parent = path.join(gameData,'profiles');
  const parents = [userData,gameData,parent], parentIds = parents.map(directory);
  const source = path.join(parent,args.profileId), target = path.join(parent,cloneId);
  const initial = api.getState();
  const protectedState = state => ({profiles:state.persistent.profiles,settings:state.settings.profiles,
    mods:state.persistent.mods,downloads:state.persistent.downloads,
    collections:state.persistent.collections,deployment:state.persistent.deployment});
  const baseline = structuredClone(protectedState(initial));
  const original = baseline.profiles[args.profileId];
  need(original?.id === args.profileId && original.gameId === args.gameId && !original.pendingRemove
    && original.modState && typeof original.modState === 'object', 'SOURCE_CHANGED');
  const {ordinaryEnabled,blocked} = inspectCloneDependencies(initial,args);
  need(blocked.length === 0,'DEPENDENCIES_UNREVIEWED');
  const clone = {...original,id:cloneId,name:args.cloneName};
  const expected = {...baseline,profiles:{...baseline.profiles,[cloneId]:clone}};
  need(!Object.hasOwn(baseline.profiles,cloneId) && !own(target) && Object.values(baseline.profiles).every(profile=>
    typeof profile.name !== 'string' || profile.name.trim().toLowerCase() !== args.cloneName.toLowerCase()), 'DESTINATION_EXISTS');
  const sourceTree = inventory(source);
  const manifest = path.join(args.gamePath,'vortex.deployment.json');
  const manifestStamp = () => {
    const stat = own(manifest);
    if (!stat) return null;
    need(stat.isFile() && !stat.isSymbolicLink() && stat.ino > 0n
      && path.relative(manifest,fs.realpathSync.native(manifest)) === '', 'MANIFEST_CHANGED');
    return stamp(stat);
  };
  const manifestBefore = manifestStamp();
  const validate = (applied = false,settling = false) => {
    const now = api.getState();
    const {activity} = readNativeHostActivity(api,selectors,util,args);
    admit.revalidate(admission);
    const allowedChecks = settling && Object.entries(now.session.base.activity).every(([kind,ids])=>
      ids.length === 0 || kind === 'installing_dependencies' && ids.every(id=>ordinaryEnabled.has(id)));
    need(activity.available && activity.runningToolCount === 0 && activity.modActivityCount === 0
      && (activity.otherActivityCount === 0 || allowedChecks) && now.session?.collections?.activeSession === undefined
      && now.session?.notifications?.dialogs?.length === 0
      && Object.values(now.persistent.downloads.files).every(row=>['finished','failed','paused','redirect'].includes(row.state))
      && Object.values(now.persistent.mods[args.gameId]).every(row=>row.state === 'installed'), 'HOST_BUSY');
    need(isDeepStrictEqual(protectedState(now),applied ? expected : baseline),'STATE_CHANGED');
    need(isDeepStrictEqual(parents.map(directory),parentIds) && isDeepStrictEqual(inventory(source),sourceTree), 'SOURCE_CHANGED');
    need(manifestStamp() === manifestBefore, 'MANIFEST_CHANGED');
    return activity.otherActivityCount === 0;
  };
  validate();
  const rows = [], entries = [];
  const directories = new Map();
  let targetId;
  const checkParent = file => {
    const folder = path.dirname(file);
    need(directory(folder) === directories.get(folder) && directory(target) === targetId,'PATH_CHANGED');
  };
  await effect(async () => {
    fs.mkdirSync(target);
    targetId = directory(target);
    directories.set(target,targetId);
    for (const row of sourceTree?.entries ?? []) {
      const copy = path.join(target,row.rel);
      checkParent(copy);
      if (row.folder) {
        fs.mkdirSync(copy);
        const saved = directory(copy);
        directories.set(copy,saved);
        entries.push({...row,stamp:saved});
      } else {
        const bytes = await readFile(path.join(source,row.rel),row);
        checkParent(copy);
        const handle = await fs.promises.open(copy,'wx');
        try { await handle.writeFile(bytes); await handle.sync(); }
        finally { await handle.close(); }
        const after = own(copy);
        need(after?.isFile() && after.nlink === 1n && after.size === BigInt(bytes.length), 'COPY_CHANGED');
        const contentSHA256 = sha(bytes);
        const copied = {...row,stamp:stamp(after)};
        need(sha(await readFile(copy,copied)) === contentSHA256,'COPY_CHANGED');
        entries.push(copied);
        rows.push([row.rel,contentSHA256]);
      }
    }
  }, () => { validate(); need(!own(target),'DESTINATION_EXISTS'); });
  const copied = {node:targetId,entries};
  const check = (applied = false,settling = false) => {
    const idle = validate(applied,settling);
    need(isDeepStrictEqual(inventory(target),copied),'COPY_CHANGED');
    return idle;
  };
  await effect(() => api.store.dispatch(actions.setProfile(clone)), () => check());
  // Stock emits mod-enabled for copied enabled flags, even on an inactive
  // profile. The reviewed owners have no actionable automatic install rules.
  const deadline = performance.now() + 15000;
  let consecutiveIdle = 0;
  do {
    need(performance.now() < deadline,'SETTLEMENT_TIMEOUT');
    consecutiveIdle = check(true,true) ? consecutiveIdle+1 : 0;
    if (consecutiveIdle < 2) await new Promise(resolve=>setTimeout(resolve,100));
  } while (consecutiveIdle < 2);
  beforeCompletion(() => check(true));
  return {clonedProfileId:cloneId,cloneName:args.cloneName,profileFileCount:rows.length,
    profileFilesSHA256:sha(JSON.stringify(rows)),modStateSHA256:sha(JSON.stringify(clone.modState)),profileActivated:false};
}

module.exports = {cloneActiveCyberpunkProfile,readProfileCloneReadiness,cloneName};
