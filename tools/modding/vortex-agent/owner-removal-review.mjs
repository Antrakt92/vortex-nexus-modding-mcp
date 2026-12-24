// Read-only candidate filter. This produces neither a mutation plan nor an
// approval. The projected state omits native fields and is not an atomic read.
import {captureDetachedOwnerTree} from './capture-disk-baseline.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {reviewContext,ownerKey as key,safeComponent,persistentSegment} from './owner-context.mjs';

const gameId='cyberpunk2077';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const positive=value=>Number.isSafeInteger(value) && value>0;
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const text=value=>typeof value==='string' && value.length>0 && value.length<=255 && !/[\x00-\x1f\x7f]/.test(value);
const need=(ok,code)=>{if(!ok)throw Error('OWNER_REMOVAL_'+code);};

function persistenceKey(id) {
  need(text(id) && persistentSegment(id),'PERSISTENCE_KEY');
}

function indexed(rows) {
  need(Array.isArray(rows) && rows.length<=12000,'INVENTORY');
  const ids=new Set();
  for(const row of rows){
    need(text(row?.id) && !ids.has(key(row.id)),'INVENTORY');
    persistenceKey(row.id);
    ids.add(key(row.id));
  }
  return new Map(rows.map(row=>[row.id,row]));
}

function stage(name) {
  need(safeComponent(name) && !name.includes('~') && name===name.trim(),'STAGE');
  return key(name);
}

// Stock refreshMods strips any one character followed by installing.
const refreshStage=name=>key(name.replace(/.installing$/i,''));

function checkProfiles(profiles,profileId,modId,observed) {
  const active=profiles.get(profileId);
  need(active?.gameId===gameId,'PROFILE');
  for(const profile of profiles.values()){
    need(text(profile.gameId) && sha(profile.recordSHA256) && record(profile.modState),'PROFILE');
    for(const id of Object.keys(profile.modState)){
      persistenceKey(id);
      if(key(id)!==key(modId)) continue;
      need(id===modId && profile.id===profileId && profile.modState[id]?.enabled===false,'PROFILE_USE');
    }
  }
  need(same(observed,[{id:profileId,gameId,present:Object.hasOwn(active.modState,modId),
    enabled:false,pendingRemove:false}]),'PROFILE_BINDING');
}

// The native lifecycle reader matches requires, including ignored rules.
// For other rule types, refuse opaque selectors instead of guessing at them.
function checkRules(mods,target,tags,lifecycle) {
  const tag=tags.get(target.id);
  need(tag?.referenceTag===null && same(tag.referenceTags,[]),'TAGGED');
  let rules=0,requires=0;
  for(const row of mods.values()){
    need(row.state==='installed' && sha(row.recordSHA256) && Array.isArray(row.rules)
      && tags.has(row.id),'INVENTORY');
    if(row.id!==target.id){
      need(stage(row.installationPath)!==key(target.installationPath)
        && refreshStage(row.installationPath)!==key(target.installationPath),'STAGE_ALIAS');
      need((row.archiveId===null || text(row.archiveId) && key(row.archiveId)!==key(target.archiveId))
        && !(Number(row.attributes?.modId)===target.attributes.modId &&
          Number(row.attributes?.fileId)===target.attributes.fileId),'SHARED_SOURCE');
    }
    for(const rule of row.rules){
      ++rules;
      if(rule?.type==='requires'){++requires;continue;}
      const ref=rule?.reference;
      need(['before','after'].includes(rule?.type) && record(ref) && Object.keys(ref).length>0,'OPAQUE_RULE');
      for(const [field,value] of Object.entries(ref)){
        need(['id','idHint','archiveId','fileMD5','tag'].includes(field) && text(value),'OPAQUE_RULE');
        need(![target.id,target.archiveId,target.attributes.fileMD5].some(v=>key(v)===key(value)),'ORDER_REFERENCE');
      }
    }
  }
  need(lifecycle.ruleCount===rules && lifecycle.matcherChecks===requires,'RULE_COVERAGE');
}

// Removal affects every profile. A distinct disabled file is only a candidate.
// The projection cannot prove its contents, suitability or user acceptance.
function checkRollback(mods,profiles,downloads,target) {
  const enabled=new Set();
  for(const profile of profiles.values()) if(profile.gameId===gameId){
    for(const [id,flag] of Object.entries(profile.modState)) if(flag?.enabled===true) enabled.add(key(id));
  }
  const siblings=[...mods.values()].filter(row=>row.id!==target.id && row.attributes?.source==='nexus'
    && Number(row.attributes.modId)===target.attributes.modId);
  const active=siblings.filter(row=>row.enabled || enabled.has(key(row.id)));
  if(!active.length)return false;
  const activeFiles=new Set(active.map(row=>Number(row.attributes.fileId)));
  const activeArchives=new Set(active.map(row=>row.archiveId && key(row.archiveId)));
  const activeStages=new Set(active.map(row=>refreshStage(row.installationPath)));
  need(siblings.some(row=>row.enabled===false && !enabled.has(key(row.id)) && row.type===target.type
    && row.attributes.downloadGame===gameId && positive(row.attributes.fileId) && !activeFiles.has(row.attributes.fileId)
    && !/.installing$/i.test(row.installationPath) && !activeStages.has(key(row.installationPath))
    && text(row.archiveId) && !activeArchives.has(key(row.archiveId))
    && downloads.get(row.archiveId)?.state==='finished'),'ONLY_ROLLBACK');
  return true;
}

export function previewOwnerRemoval({before,modId,archive}) {
  const {context,state,lifecycle}=before;
  const {profileId}=reviewContext(context,'OWNER_REMOVAL_CONTEXT');
  need(context.gameId===gameId && state?.gameId===gameId && state.profileId===profileId
    && state.automation?.deploy===false && state.nativeEffects===false && state.diskDeploymentVerified===false
    && sha(before.deploymentManifestSHA256) && digest(state)===before.stateSHA256
    && state.raw?.serializationSchema==='sorted-object-keys-arrays-ordered-Date-ISO-v1','CONTEXT');
  const {raw}=state;
  const mods=indexed(raw.mods),profiles=indexed(raw.profiles),downloads=indexed(raw.downloads),tags=indexed(state.tags);
  const target=mods.get(modId);
  need(raw.mods.every(row=>!Object.hasOwn(row,'nativeIdMismatch')) && target?.type==='' && target.enabled===false && target.state==='installed'
    && same(target.rules,[]) && same(target.fileOverrides,[]) && target.ruleHash===digest([])
    && target.fileOverridesSHA256===digest([]) && target.installationPath===modId
    && modId.length<=200 && stage(modId) && !/.installing$/i.test(modId) && tags.size===mods.size,'OWNER');
  const attr=target.attributes,download=downloads.get(target.archiveId);
  need(attr?.source==='nexus' && attr.downloadGame===gameId && positive(attr.modId) && positive(attr.fileId)
    && typeof attr.fileMD5==='string' && /^[a-f0-9]{32}$/.test(attr.fileMD5)
    && typeof target.archiveId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(target.archiveId)
    && download?.state==='finished' && sha(download.recordSHA256) && positive(raw.gameDownloads)
    && raw.gameDownloads<=downloads.size,'SOURCE');
  need(archive?.gameId===gameId && archive.profileId===profileId && archive.nexusModId===attr.modId
    && archive.nexusFileId===attr.fileId && archive.downloadId===target.archiveId
    && archive.trackedMD5Verified===true && archive.md5===attr.fileMD5 && positive(archive.size) && archive.size<=16*1024**3
    && archive.archiveSha256Verified===true && sha(archive.sha256) && sha(archive.archiveFilenameSHA256)
    && sha(archive.archiveGenerationSHA256) && typeof archive.archiveFilesystemId==='string'
    && /^\d+:[1-9]\d*$/.test(archive.archiveFilesystemId) && ['zip','7z','rar4','rar5'].includes(archive.format)
    && archive.size>=({zip:4,'7z':6,rar4:7,rar5:8})[archive.format]
    && archive.archiveFilesystemId.split(':')[0]===context.filesystemIds.downloadPath.split(':')[0]
    && !Object.values(context.filesystemIds).includes(archive.archiveFilesystemId)
    && archive.nativeEffects===false && archive.installSupported===false && archive.archivePayloadVerified===false,'ARCHIVE');
  need(lifecycle?.protocol==='vortex-agent/1' && lifecycle.stateSHA256===before.stateSHA256 && lifecycle.gameId===gameId && lifecycle.profileId===profileId
    && lifecycle.metadataOnly===true && lifecycle.effectsAllowed===false && lifecycle.removalSupported===false
    && lifecycle.unknownProfileFlagCount===0 && lifecycle.profileCount===profiles.size
    && lifecycle.diskDeploymentVerified===false && lifecycle.installationSupported===false
    && lifecycle.modCount===mods.size && Number.isSafeInteger(lifecycle.allGameModCount)
    && lifecycle.allGameModCount>=mods.size && Array.isArray(lifecycle.mods) && lifecycle.mods.length===1,'LIFECYCLE');
  const [owner]=lifecycle.mods;
  need(owner?.id===modId && owner.installationState==='installed' && owner.type===target.type
    && owner.activeEnabled===false && owner.archiveId===target.archiveId
    && same(owner.archiveReferences,[{gameId,modId}]) && same(owner.incomingRequires,[]),'CONSUMERS');
  checkProfiles(profiles,profileId,modId,owner.profiles);
  checkRules(mods,target,tags,lifecycle);
  const activeSibling=checkRollback(mods,profiles,downloads,target);
  return {status:'review_required',metadataOnly:true,removalSupported:false,effectsAllowed:false,
    nativeEffects:false,diskDeploymentVerified:false,gameId,profileId,modId,downloadId:target.archiveId,
    stateSHA256:before.stateSHA256,recordSHA256:target.recordSHA256,downloadRecordSHA256:download.recordSHA256,
    deploymentManifestSHA256:before.deploymentManifestSHA256,contextSHA256:digest(context),
    lifecycleSHA256:digest(lifecycle),archiveProofSHA256:digest(archive),
    mandatoryChecks:['fresh_exclusive_idle_stock_2_12_context_no_pending_jobs',
      ...(activeSibling?['independently_verify_retained_nexus_rollback']:[]),
      'native_record_paths_rules_profiles_and_all_game_archive_consumers',
      'unlinked_stage_tree_and_verified_restorable_keeper',
      'no_deployed_paths_or_links_manifest_and_backup_baseline',
      'exact_stock_remove_mod_event_only_no_archive_removal',
      'callback_and_terminal_activity_settlement_record_and_directory_absent',
      'recheck_all_profiles_other_mods_download_records_archive_bytes_and_settings',
      'verify_deployed_bytes_links_and_both_manifests_allow_only_deployment_time',
      'reconcile_any_partial_result_before_retry']};
}

// Internal disk reader only. The stdin metadata tool cannot select a path to read.
// payload must come from an independent review of the intended installed bytes.
export function prepareRemovalRehearsal(input, reviewed, payload) {
  const review=previewOwnerRemoval(input);
  need(same(review,reviewed),'REVIEW_CHANGED');
  need(Array.isArray(payload) && payload.length>0 && payload.length<=4096,'PAYLOAD');
  const portable=part=>safeComponent(part) && /^[\x20-\x7e]+$/.test(part)
    && !part.includes('~') && part===part.trim() && !/^(?:com0|lpt0) *(?:\.|$)/i.test(part);
  need(portable(review.modId),'REHEARSAL_OWNER');
  const expected=new Map();
  let total=0;
  for(const entry of payload) {
    const {relativePath,bytes,sha256}=entry;
    need(typeof relativePath==='string' && relativePath.length<=512 && relativePath.split('/').length<=32
      && relativePath.split('/').every(portable)
      && !expected.has(key(relativePath)) && sha(sha256) && Number.isSafeInteger(bytes) && bytes>=0
      && (total+=bytes)<=256*1024**2,'PAYLOAD');
    expected.set(key(relativePath),{relativePath,bytes,sha256});
  }
  const context=structuredClone(input.before.context);
  const tree=captureDetachedOwnerTree(context,review.modId,review.deploymentManifestSHA256,expected);
  need(tree.files.length===expected.size && tree.files.every(({relativePath,bytes,sha256})=>
    same(expected.get(key(relativePath)),{relativePath,bytes,sha256})),'PAYLOAD_CHANGED');
  return {schema:'owner-restore-input/1',context,modId:review.modId,tree,
    atUTC:new Date().toISOString(),deploymentManifestSHA256:review.deploymentManifestSHA256,
    contextSHA256:review.contextSHA256,reviewSHA256:digest(review),treeSHA256:digest(tree),payloadSHA256:digest(payload),
    nativeEffects:false,removalSupported:false};
}
