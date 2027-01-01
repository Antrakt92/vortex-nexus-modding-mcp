// Optional local diagnostics only. A capture cannot replace a strict readback,
// a settlement receipt or evidence of why metadata changed.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {readTrackedContext} from './tracked-owner-markers.mjs';
import {validateContext} from './plan-contract.mjs';
import {indexReleaseRows} from './release-inventory.mjs';
import {LOCAL_DOWNLOAD} from './collection-release-state.cjs';
import {validateLocalDownloadFingerprints,isLocalFingerprintRow,compareValidatedLocalRows} from './tracked-download-reconciliation.mjs';

const schema='tracked-metadata-snapshot/1';
const limits={nativeEffects:false,diskDeploymentVerified:false,settlementAllowed:false,retryAllowed:false};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sha=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string' && x.length>0 && x.length<=512 && !/[\x00-\x1f\x7f]/.test(x);
const tagged=x=>hash(['string',x]);
const check=(ok,code)=>{if(!ok)throw Error('TRACKED_METADATA_'+code);};
const names=new Map(['id','archiveId','attributes','state','installationPath','type','rules','fileOverrides',
  'modId','fileId','fileMD5','fileName','logicalFileName','version','source','downloadGame','installTime',
  'allowRating','author','category','description','endorsed','pictureUrl','shortDescription','customFileName',
  'name','newestVersion','newestFileId','lastUpdateTime','referenceTag','referenceTags','patches','fileList']
  .map(name=>[tagged(name),name]));

function inventory(state,scope,requested){
  const raw=state?.raw;
  check(state?.gameId===scope.gameId && state.profileId===scope.profileId && state.nativeEffects===false
    && state.diskDeploymentVerified===false && raw?.serializationSchema==='sorted-object-keys-arrays-ordered-Date-ISO-v1'
    && Array.isArray(raw.profiles),'CONTEXT');
  indexReleaseRows(state,scope,{validId:id,invalid:'TRACKED_METADATA_INVENTORY',duplicate:'TRACKED_METADATA_DUPLICATE'});
  for(const rows of [raw.mods,raw.downloads]){
    check(rows.every((r,i)=>!i || rows[i-1].id<r.id),'INVENTORY');
  }
  check(raw.mods.length>0 && raw.mods.every(r=>r.state==='installed' && !r.nativeIdMismatch),'NOT_INSTALLED');
  const {localDownloadFingerprints,...base}=state;
  if(requested || localDownloadFingerprints!==undefined)
    validateLocalDownloadFingerprints(state,requested??localDownloadFingerprints?.rows?.map(r=>r?.downloadId));
  return base;
}

export function bindMetadataBaseline(baseline){
  const {context,state,stateSHA256,deploymentManifestSHA256}=baseline;
  check(context?.gameId==='cyberpunk2077' && id(context.profileId) && sha(deploymentManifestSHA256)
    && sha(stateSHA256) && hash(state)===stateSHA256,'BASELINE');
  validateContext(context);
  const scope={gameId:context.gameId,profileId:context.profileId};
  return {scope,base:inventory(state,scope),pin:hash([schema,context,stateSHA256,deploymentManifestSHA256]),
    embedded:state.localDownloadFingerprints?.rows??[]};
}

function select(ids,{base,embedded}){
  const available=new Set(base.raw.downloads.map(r=>r.id));
  check(Array.isArray(ids) && ids.length<=available.size && new Set(ids).size===ids.length
    && ids.every(x=>typeof x==='string' && LOCAL_DOWNLOAD.id.test(x) && available.has(x))
    && embedded.every(x=>ids.includes(x.downloadId)),'LOCAL_SELECTION');
  return [...ids].sort();
}

function fields(rows){
  check(Array.isArray(rows) && rows.length<=100000 && rows.every(r=>sha(r?.keyDigest) && sha(r.valueDigest)
    && same(r,{keyDigest:r.keyDigest,valueDigest:r.valueDigest}))
    && new Set(rows.map(r=>r.keyDigest)).size===rows.length,'FIELDS');
  return rows;
}

function project(record,modId){
  check(record?.modId===modId && sha(record.recordDigest),'MOD_BINDING');
  const topLevelFields=fields(record.topLevelFields),attributeFields=fields(record.attributeFields);
  const keys=new Map(topLevelFields.map(r=>[r.keyDigest,r.valueDigest]));
  check(keys.get(tagged('state'))===tagged('installed') && (!keys.has(tagged('id'))
    || keys.get(tagged('id'))===tagged(modId)) && (!attributeFields.length || keys.has(tagged('attributes'))),'MOD_FIELDS');
  return {modId,recordDigest:record.recordDigest,topLevelFields,attributeFields};
}

function summary(state){
  const {mods,downloads,...other}=state.raw;
  const records=rows=>rows.map(({id,recordSHA256})=>({id,recordSHA256}));
  return {releaseSHA256:hash(state),contextSHA256:hash([state.automation,state.otherGames,other]),
    mods:records(mods),downloads:records(downloads)};
}

function validate(snapshot,binding,before){
  const {snapshotSHA256,...body}=snapshot;
  check(sha(snapshotSHA256) && hash(body)===snapshotSHA256 && body.schema===schema
    && body.baselineSHA256===binding.pin && body.beforeSHA256===(before?.snapshotSHA256??null)
    && Object.entries(limits).every(([k,v])=>body[k]===v),'SNAPSHOT_BINDING');
  const {mods,downloads}=binding.base.raw;
  const {release:current,records,local}=body;
  check(sha(current?.releaseSHA256) && sha(current.contextSHA256)
    && Array.isArray(current.mods) && current.mods.length<=12000 && current.mods.every((r,i)=>id(r?.id)
      && sha(r.recordSHA256) && (!i || current.mods[i-1].id<r.id))
    && Array.isArray(current.downloads) && current.downloads.length===downloads.length
    && current.downloads.every((r,i)=>r?.id===downloads[i].id && sha(r.recordSHA256)),'COVERAGE');
  if(!before)check(same(current,summary(binding.base)),'BEFORE');
  const currentIds=new Set(current.mods.map(r=>r.id));
  check(Array.isArray(records) && records.length===mods.length && records.every((r,i)=>
    currentIds.has(mods[i].id) && same(r,project(r,mods[i].id))),'MOD_COVERAGE');
  check(Array.isArray(local) && local.length<=downloads.length,'LOCAL_COVERAGE');
  const selected=before?before.local.map(r=>r.downloadId):select(local.map(r=>r?.downloadId),binding);
  const byId=new Map(current.downloads.map(r=>[r.id,r.recordSHA256]));
  check(local.length===selected.length && local.every((r,i)=>
    isLocalFingerprintRow(r,selected[i],byId.get(selected[i]))),'LOCAL_COVERAGE');
  if(!before)check(binding.embedded.every(r=>same(local[selected.indexOf(r.downloadId)],r)),'LOCAL_BASELINE');
}

// 'read' is the caller's existing scoped tool reader. Both release-state
// bookends must agree, including every profile and unselected download.
// The mod fingerprint codec is tagged, unlike the release-state JSON hash.
export async function captureTrackedMetadata({read,baseline,before,localDownloadIds}){
  baseline=structuredClone(baseline);
  const binding=bindMetadataBaseline(baseline),{base,scope}=binding;
  if(before!==undefined){
    before=structuredClone(before);
    validate(before,binding);
    check(localDownloadIds===undefined,'LOCAL_SELECTION');
  }
  const ids=select(before?.local.map(r=>r.downloadId)??localDownloadIds??binding.embedded.map(r=>r.downloadId),binding);
  const release=async args=>structuredClone(await read('read_collection_release_state',{...scope,...args}));
  await readTrackedContext(read,baseline.context);
  const first=inventory(await release(),scope);
  if(!before)check(same(first,base),'BASELINE_DRIFT');
  else {
    const currentIds=new Set(first.raw.mods.map(r=>r.id));
    check(base.raw.mods.every(r=>currentIds.has(r.id)) && first.raw.downloads.length===base.raw.downloads.length
      && first.raw.downloads.every((r,i)=>r.id===base.raw.downloads[i].id),'COVERAGE');
  }
  const local=[],records=[];
  for(let i=0;i<ids.length;i+=LOCAL_DOWNLOAD.limit){
    const batch=ids.slice(i,i+LOCAL_DOWNLOAD.limit);
    const state=await release({localDownloadIds:[...batch]});
    check(same(inventory(state,scope,batch),first),'UNSTABLE');
    local.push(...state.localDownloadFingerprints.rows);
  }
  for(let i=0;i<base.raw.mods.length;i+=20){
    const modIds=base.raw.mods.slice(i,i+20).map(r=>r.id);
    const result=structuredClone(await read('read_mod_record_fingerprints',{...scope,modIds:[...modIds]}));
    check(result?.schema==='mod-record-fingerprints/1' && result.gameId===scope.gameId
      && result.profileId===scope.profileId && result.nativeEffects===false && result.compatibilityVerified===false
      && Array.isArray(result.records) && result.records.length===modIds.length,'MOD_BATCH');
    for(const [index,row] of result.records.entries())records.push(project(row,modIds[index]));
  }
  check(same(inventory(await release(),scope),first),'UNSTABLE');
  await readTrackedContext(read,baseline.context);
  const body={schema,baselineSHA256:binding.pin,beforeSHA256:before?.snapshotSHA256??null,
    release:summary(first),records,local,...limits};
  const snapshot={...body,snapshotSHA256:hash(body)};
  validate(snapshot,binding,before);
  return snapshot;
}

const pair=(previous,current)=>({beforeSHA256:previous,afterSHA256:current});
function differences(a,b){
  const left=new Map(a.map(r=>[r.keyDigest,r.valueDigest])),right=new Map(b.map(r=>[r.keyDigest,r.valueDigest]));
  const changed=[];
  for(const keyDigest of new Set([...left.keys(),...right.keys()])){
    if(left.get(keyDigest)!==right.get(keyDigest))changed.push({keyDigest,key:names.get(keyDigest)??null,
      ...pair(left.get(keyDigest)??null,right.get(keyDigest)??null)});
  }
  return changed;
}

export function compareTrackedMetadata({baseline,before,after}){
  const binding=bindMetadataBaseline(baseline);
  validate(before,binding);
  validate(after,binding,before);
  const mods=[],downloads=[];
  const observed=new Map(after.release.mods.map(r=>[r.id,r.recordSHA256]));
  for(const [i,{id,recordSHA256}] of before.release.mods.entries()){
    const a=before.records[i],b=after.records[i],next=observed.get(id);
    observed.delete(id);
    const topLevel=differences(a.topLevelFields,b.topLevelFields);
    const attributes=differences(a.attributeFields,b.attributeFields);
    if(recordSHA256!==next || a.recordDigest!==b.recordDigest || topLevel.length || attributes.length)
      mods.push({id,release:pair(recordSHA256,next),tagged:pair(a.recordDigest,b.recordDigest),topLevel,attributes});
  }
  const locals=new Map(before.local.map((r,i)=>[r.downloadId,[r,after.local[i]]]));
  for(const [i,{id,recordSHA256}] of before.release.downloads.entries()){
    const next=after.release.downloads[i].recordSHA256;
    const row={id,...pair(recordSHA256,next)};
    if(locals.has(id)){
      const [a,b]=locals.get(id);
      row.fields=compareValidatedLocalRows(a,b).changedFields
        .map(key=>({key,...pair(a.fieldSHA256[key],b.fieldSHA256[key])}));
      row.remainder=pair(a.remainderSHA256,b.remainderSHA256);
    }
    if(recordSHA256!==next)downloads.push(row);
  }
  return {schema:'tracked-metadata-diff/1',baselineSHA256:binding.pin,...pair(before.snapshotSHA256,after.snapshotSHA256),
    coverage:{mods:before.records.length,downloads:before.release.downloads.length,local:locals.size},
    contextChanged:before.release.contextSHA256!==after.release.contextSHA256,
    addedModIds:[...observed.keys()],mods,downloads,...limits};
}
