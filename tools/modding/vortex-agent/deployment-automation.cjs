'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {readNativeHostActivity,isPlainNativeRecord} = require('./native-preflight.cjs');

const need = (condition,code) => { if (!condition) throw Error(`DEPLOYMENT_AUTOMATION_${code}`); };

function readDeploymentAutomation(api,selectors,util,args) {
  const state = api.getState();
  const {activity} = readNativeHostActivity(api,selectors,util,args);
  const pending = state.persistent?.deployment?.needToDeploy;
  const enabled = state.settings?.automation?.deploy;
  need(args.gameId === 'cyberpunk2077' && typeof enabled === 'boolean'
    && isPlainNativeRecord(pending),'SOURCE_UNAVAILABLE');
  const flag = Object.getOwnPropertyDescriptor(pending,args.gameId);
  need(!flag || (Object.hasOwn(flag,'value') && [true,false,undefined].includes(flag.value)),'SOURCE_UNAVAILABLE');
  return {gameId:args.gameId,profileId:args.profileId,enabled,pendingDeployment:flag?.value === true,
    idle:activity.available && activity.runningToolCount === 0 && activity.modActivityCount === 0
      && activity.otherActivityCount === 0 && state.session?.collections?.activeSession === undefined
      && state.session?.notifications?.dialogs?.length === 0,globalSetting:true,nativeEffects:false};
}

async function setDeploymentAutomation(api,actions,selectors,util,args,admit,effect,beforeCompletion) {
  need(typeof args.expectedEnabled === 'boolean' && typeof args.enabled === 'boolean' && args.enabled !== args.expectedEnabled,
    'TRANSITION_REQUIRED');
  const admission = await admit();
  need(['2.11.0','2.12.0'].includes(admission.hostVersion) && typeof actions.setAutoDeployment === 'function','SOURCE_UNAVAILABLE');
  const manifest = path.join(args.gamePath,'vortex.deployment.json');
  const manifestGeneration = () => {
    const s = fs.lstatSync(manifest,{bigint:true,throwIfNoEntry:false});
    if (!s) return null;
    need(s.isFile() && !s.isSymbolicLink() && s.ino > 0n && path.relative(manifest,fs.realpathSync.native(manifest)) === '',
      'MANIFEST_CHANGED');
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  };
  const manifestBefore = manifestGeneration();
  const project = state => {
    const {deploy,...automation} = state.settings.automation;
    const {profiles,mods,downloads,collections,deployment} = state.persistent;
    return {settings:{...state.settings,automation},profiles,mods,downloads,collections,deployment};
  };
  const baseline = structuredClone(project(api.getState()));
  const check = (applied = false) => {
    admit.revalidate(admission);
    const observed = readDeploymentAutomation(api,selectors,util,args);
    need(observed.idle,'HOST_BUSY');
    need(observed.enabled === (applied ? args.enabled : args.expectedEnabled),'FLAG_CHANGED');
    // Stock immediately schedules a deploy on false -> true with pending changes.
    need(!args.enabled || !observed.pendingDeployment,'DEPLOYMENT_PENDING');
    need(isDeepStrictEqual(project(api.getState()),baseline) && manifestGeneration() === manifestBefore,'STATE_CHANGED');
  };
  check();
  await effect(() => api.store.dispatch(actions.setAutoDeployment(args.enabled)), () => check());
  check(true);
  beforeCompletion(() => check(true));
  return {enabled:args.enabled,previousEnabled:args.expectedEnabled,globalSetting:true,deploymentManifestPreserved:true};
}
module.exports = {readDeploymentAutomation,setDeploymentAutomation};
