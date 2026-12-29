'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual: same} = require('node:util');
const {readDeploymentAutomation} = require('./deployment-automation.cjs');
const {releaseRulesSHA256} = require('./collection-release-state.cjs');
const {prepareNativeInstallSpecs} = require('./native-install-specs.cjs');
const {validRebindParameters} = require('./receipts.cjs');

const need = (condition, code) => { if (!condition) throw Error('COLLECTION_ORDER_REBIND_' + code); };
const ruleFields = ['archiveId','id','idHint'];
const keys = value => Object.keys(value ?? {}).sort();

function manifestPin(gamePath, expected) {
  const file = path.join(gamePath,'vortex.deployment.json');
  const stamp = () => {
    const info = fs.lstatSync(file,{bigint:true});
    need(info.isFile() && !info.isSymbolicLink() && info.ino>0n && info.size>0n && info.size<=16n*1024n*1024n
      && path.relative(file,fs.realpathSync.native(file))==='', 'MANIFEST_CHANGED');
    return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
  };
  const before = stamp();
  need(createHash('sha256').update(fs.readFileSync(file)).digest('hex')===expected, 'MANIFEST_CHANGED');
  const verify = () => need(stamp()===before,'MANIFEST_CHANGED');
  verify();
  return verify;
}

function replacementPlan(args, ordering, mods, profiles) {
  const {ruleOwnerId, profileId, gameId} = args;
  const owner = mods[ruleOwnerId], flags = profiles[profileId].modState;
  need(owner?.id===ruleOwnerId && owner.state==='installed' && owner.type!=='collection'
    && flags[ruleOwnerId]?.enabled===true && Object.entries(profiles).every(([id, profile])=>
      id===profileId || profile?.gameId!==gameId || profile.modState?.[ruleOwnerId]?.enabled!==true), 'SHARED_OWNER');
  const rules = owner.rules;
  need(Array.isArray(rules) && rules.length<=4096 && releaseRulesSHA256(rules)===args.expectedRulesSHA256,'RULE_PREIMAGE_CHANGED');
  const missing = ordering.filter(row=>!row.matched);
  need(same(missing.map(row=>row.index),args.edgeIndexes),'EDGES_CHANGED');
  need(new Set(missing.map(row=>row.targetId)).size===missing.length
    && !missing.some(row=>row.targetId===ruleOwnerId),'REFERENCE_COLLISION');
  const replaced = new Set();
  const replacements = missing.map((row,index)=>{
    const oldId = args.oldTargetIds[index], old = mods[oldId], target = mods[row.targetId];
    need(row.type==='after' && row.sourceId===ruleOwnerId && row.matchingCount===0 && row.reverseCount===0
      && target?.id===row.targetId && target.state==='installed' && flags[target.id]?.enabled===true
      && old?.id===oldId && old.state==='installed' && flags[oldId]?.enabled!==true
      && oldId!==target.id && typeof target.archiveId==='string' && target.archiveId.length>0
      && old.archiveId===target.archiveId, 'TARGET_CHANGED');
    // The native reducer replaces on reference equality regardless of type
    // and removes by a reduced rule comparison. Admit only exact ID references.
    const collisions = rules.filter(rule=>rule?.reference?.id===oldId);
    need(collisions.length===1 && !rules.some(rule=>rule?.reference?.id===target.id),'REFERENCE_COLLISION');
    const [oldRule] = collisions;
    need(oldRule.type==='after' && (oldRule.ignored===undefined || oldRule.ignored===false)
      && same(keys(oldRule.reference),ruleFields) && oldRule.reference.idHint===oldId
      && oldRule.reference.archiveId===target.archiveId,'REFERENCE_SHAPE');
    need(!replaced.has(oldRule),'REFERENCE_COLLISION');
    replaced.add(oldRule);
    return {oldRule,newRule:{...oldRule,reference:{...oldRule.reference,id:target.id,idHint:target.id}}};
  });
  return {replacements, expectedRules:[...rules.filter(rule=>!replaced.has(rule)),...replacements.map(row=>row.newRule)]};
}

async function rebindPrivateCollectionOrdering(api, actions, selectors, util, args, admit, effect, beforeCompletion,
    prepare = prepareNativeInstallSpecs) {
  need(validRebindParameters(args) && typeof actions.modRulesReplaced==='function','INVALID_REQUEST');
  const {gameId, profileId, ruleOwnerId} = args;
  const {result,revalidate,verifyProofs} = await prepare(api,selectors,util,args,admit);
  const state = api.getState(), persistent = state.persistent, mods = persistent.mods[gameId];
  const {replacements,expectedRules} = replacementPlan(args,result.ordering,mods,persistent.profiles);
  const verifyManifest = manifestPin(args.gamePath,args.manifestSHA256);
  const expectedMods = structuredClone({...persistent.mods,[gameId]:{
    ...mods,[ruleOwnerId]:{...mods[ruleOwnerId],rules:expectedRules}}});
  const profileBaseline = structuredClone(persistent.profiles);
  const otherDeployment = ({needToDeploy,...fields}) => ({
    ...fields, needToDeploy:Object.fromEntries(Object.entries(needToDeploy).filter(([id])=>id!==gameId)),
  });
  const deploymentBaseline = structuredClone(otherDeployment(persistent.deployment));
  const checkCommon = () => {
    const current = api.getState(), observed = readDeploymentAutomation(api,selectors,util,{gameId,profileId});
    need(observed.idle,'HOST_BUSY');
    need(observed.enabled===false,'AUTO_DEPLOY_ENABLED');
    need(current.settings===state.settings,'SETTINGS_CHANGED');
    need(current.persistent.profiles===persistent.profiles && same(current.persistent.profiles,profileBaseline),'PROFILES_CHANGED');
    need(current.persistent.downloads===persistent.downloads,'DOWNLOADS_CHANGED');
    need(same(otherDeployment(current.persistent.deployment),deploymentBaseline),'DEPLOYMENT_STATE_CHANGED');
    need(current.persistent.collections===persistent.collections,'COLLECTIONS_CHANGED');
    verifyManifest();
    return current;
  };
  const before = () => {
    revalidate();
    const current = checkCommon();
    need(current.persistent.mods===persistent.mods
      && releaseRulesSHA256(current.persistent.mods[gameId][ruleOwnerId].rules)===args.expectedRulesSHA256,'RULE_PREIMAGE_CHANGED');
  };
  const after = () => {
    verifyProofs();
    need(same(checkCommon().persistent.mods,expectedMods),'NATIVE_RESULT_CHANGED');
  };
  before();
  const action = actions.modRulesReplaced(gameId,ruleOwnerId,structuredClone(replacements));
  need(action?.type==='MOD_RULES_REPLACED','NATIVE_ACTION_UNAVAILABLE');
  await effect(()=>api.store.dispatch(action),before);
  after();
  beforeCompletion(after);
  return {ruleOwnerId,replacedCount:replacements.length,previousRulesSHA256:args.expectedRulesSHA256,
    rulesSHA256:releaseRulesSHA256(expectedRules),manifestSHA256:args.manifestSHA256,profilesPreserved:true};
}

module.exports = {rebindPrivateCollectionOrdering};
