import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';

// Shared by the plan builder, the controller and the separately pinned
// renderer. Neither the old plain nor the old patched launcher accepts this.
export const updateSchema='tracked-owner-update-launch/1';
const check=(ok,code)=>{if(!ok)throw Error('TRACKED_UPDATE_'+code);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const match=(pattern,value)=>typeof value==='string' && pattern.test(value);
const sha=value=>match(/^[0-9a-f]{64}$/,value);
const positive=value=>Number.isSafeInteger(value) && value>0;
const fields=(o,keys)=>o && typeof o==='object' && !Array.isArray(o)
  && same(Object.keys(o).sort(),keys.split(' ').sort());
const component=name=>match(/^[\x20-\x7e]{1,204}$/,name) && !/[~\\/:<>?"|*]/.test(name)
  && name.trim()===name && !/^[.]|[.]$/.test(name)
  && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9]|lpt[0-9]) *(?:[.]|$)/i.test(name)
  && !/^(?:__proto__|constructor|prototype|__folder_managed_by_vortex|fomod|vortex_override_instructions\.json)$/i.test(name);
const id=value=>match(/^[a-z0-9_-]{1,128}$/i,value) && component(value);
const runtime=/^(?:r6\/scripts\/.+\.reds|r6\/tweaks\/.+\.(?:yaml|yml|tweak|xl)|r6\/input\/[^/]+\.xml|archive\/pc\/mod\/[^/]+\.(?:archive|xl)|bin\/x64\/plugins\/cyber_engine_tweaks\/mods\/.+\.(?:lua|json|yaml|yml|txt|ini)|red4ext\/plugins\/.+\.(?:dll|reds|json|ini|toml|yaml|yml))$/i;

// These paths are part of the original Nexus package. They never become
// patch targets. A plugin in another row cannot supply the required anchor.
const pluginNames=new Map([[4197,'TweakXL'],[4198,'ArchiveXL'],[7780,'Codeware'],
  [32312,'RedFunctions'],[33442,'AudioXL']]);
const archiveBundle=['Migration','PhotoModeScope','PlayerBaseScope','PlayerCustomizationScope',
  'PlayerCustomizationBeardFix','PlayerCustomizationBeardScope','QuestBaseScope','VisualTags',
  ...['Brows','Eyes','Hair','Lashes'].flatMap(part=>
    ['Fix','Patch','Scope'].map(kind=>'PlayerCustomization'+part+kind))];

function frameworkFiles(modId,files){
  const paths=new Set(files.filter(f=>f.bytes>0).map(f=>f.path));
  if(modId===27040 && paths.has('r6/scripts/INCF-CORE/INCF-CORE.reds')
    && paths.has('archive/pc/mod/#INCF-CORE.archive'))return new Set(['r6/config/redsUserHints/INCF.toml']);
  const name=pluginNames.get(modId);
  const root='red4ext/plugins/'+name+'/';
  const allowed=new Set();
  if(!name || !paths.has(root+name+'.dll'))return allowed;
  if(name==='AudioXL' || name==='RedFunctions'){
    const config='r6/storages/RedscriptConfigFramework/'+name;
    allowed.add(config+'.card.json').add(config+'.docs.txt').add(root+'LICENSE.md');
    if(name==='AudioXL')allowed.add(root+'audioxl_routing.bnk');
    else{
      allowed.add(root+'tweakdb_names.dvns');
      if(paths.has('red4ext/plugins/RedRequire/RedRequire.dll'))allowed.add('red4ext/plugins/RedRequire/LICENSE.md');
    }
  }else{
    allowed.add(root+'LICENSE').add(root+'THIRD_PARTY_LICENSES');
    if(name==='TweakXL')allowed.add(root+'Data/ExtraFlats.dat').add(root+'Data/InheritanceMap.dat');
    if(name==='Codeware')allowed.add(root+'Data/KnownHashes.txt');
    if(name==='ArchiveXL'){
      allowed.add('r6/config/redsUserHints/ArchiveXL.toml').add(root+'Bundle/ArchiveXL.archive');
      for(const base of archiveBundle)allowed.add(root+'Bundle/'+base+'.xl');
    }
  }
  return allowed;
}

// /3 binds every unpatched member, including sounds.json and the anchors.
// The planner derives this from the source. Both sides independently hash
// the projected tree, so this also binds spelling, membership and length.
export function unchangedTreeSHA256(row,files){
  const extra=files.filter(f=>!runtime.test(f.path));
  if(!extra.length)return;
  const targets=new Set(Object.keys(row.collectionInstallSpec?.patches??{}));
  const sound=/^red4ext\/plugins\/AudioXL\/sounds\/([A-Za-z0-9_-]+)\/[A-Za-z0-9_ -]+\.mp3$/;
  const group=sound.exec(extra[0].path)?.[1];
  if(group){
    const script=p=>p.startsWith('r6/scripts/'+group+'/') && p.endsWith('.reds');
    check(extra.every(f=>sound.exec(f.path)?.[1]===group && f.bytes>0)
      && files.some(f=>script(f.path) && f.bytes>0)
      && [...targets].every(script),'AUDIO_SCOPE');
  }else{
    const allowed=frameworkFiles(row.selection?.nexusModId,files);
    check(!Object.hasOwn(row,'collectionInstallSpec') && extra.every(f=>allowed.has(f.path)),'FRAMEWORK_SCOPE');
  }
  return hash(files.filter(f=>!targets.has(f.path)).map(f=>[f.path,f.bytes,f.sha256])
    .sort(([a],[b])=>a<b?-1:a>b?1:0));
}

export function assertUpdateTrees(rows){
  const paths=new Map();
  let total=0;
  check(Array.isArray(rows) && rows.length>=1 && rows.length<=8,'COUNT');
  for(const row of rows){
    check(['zip','rar5'].includes(row?.format) && Array.isArray(row.files)
      && row.files.length>=1 && row.files.length<=2048,'FORMAT');
    const companions=Object.hasOwn(row,'unchangedSHA256');
    const dirs=new Set();
    for(const file of row.files){
      check(fields(file,'path bytes sha256') && sha(file.sha256)
        && Number.isSafeInteger(file.bytes) && file.bytes>=0 && file.bytes<=64*1024**2
        && (total+=file.bytes)<=256*1024**2 && typeof file.path==='string'
        && file.path.length<=512 && (runtime.test(file.path) || companions),'MEMBER');
      const parts=file.path.split('/');
      check(parts.length<=32 && parts.every(component),'PATH');
      for(let i=1;i<=parts.length;i++){
        const prefix=parts.slice(0,i).join('/'),key=prefix.toLowerCase();
        const leaf=i===parts.length;
        if(!leaf)dirs.add(key);
        check(!paths.has(key) || !leaf && paths.get(key)===prefix,'PATH_COLLISION');
        paths.set(key,leaf?null:prefix);
      }
    }
    if(companions)check(sha(row.unchangedSHA256)
      && unchangedTreeSHA256(row,row.files)===row.unchangedSHA256,'UNCHANGED_TREE');
    // owned-file-transfer.py holds both files, every output directory,
    // the two bounded root chains and the destination until release.
    check(dirs.size+row.files.length*2+67<=16384,'HANDLE_LIMIT');
  }
}

export function updateRequestSHA256(row,reviewSHA256,baselineSHA256,manifestSHA256){
  return hash([updateSchema,reviewSHA256,baselineSHA256,manifestSHA256,row]);
}

export function assertUpdatePlan(plan){
  check(plan?.schema===updateSchema && plan.appVersion==='2.12.0' && plan.gameId==='cyberpunk2077'
    && id(plan.profileId) && plan.approved===true && plan.exclusiveWindow===true
    && sha(plan.updateReviewSHA256) && sha(plan.updateBaselineSHA256)
    && sha(plan.deploymentManifestSHA256),'PLAN');
  if(Object.hasOwn(plan,'updateLocalDownloadIds')){
    const ids=plan.updateLocalDownloadIds;
    check(Array.isArray(ids) && ids.length>0 && ids.length<=32 && ids.every(id)
      && new Set(ids.map(value=>value.toLowerCase())).size===ids.length,'LOCAL_IDS');
  }
  assertUpdateTrees(plan.rows);
  const claims=new Set(),patched=[];
  const claim=(key,value)=>{
    const identity=key+String(value).toLowerCase();
    check(!claims.has(identity),'DUPLICATE');
    claims.add(identity);
  };
  for(const row of plan.rows){
    const patch=Object.hasOwn(row,'collectionInstallSpec');
    check(fields(row,'selection archiveSHA256 archiveGenerationSHA256 requestSHA256 files format'
      +(patch?' collectionInstallSpec':'')+(Object.hasOwn(row,'unchangedSHA256')?' unchangedSHA256':''))
      && sha(row.archiveSHA256) && sha(row.archiveGenerationSHA256),'ROW');
    const s=row.selection;
    check(fields(s,'profileId downloadId ownerId fileName nexusModId nexusFileId size md5 version installTime')
      && s.profileId===plan.profileId && id(s.downloadId) && positive(s.nexusModId) && positive(s.nexusFileId)
      && positive(s.size) && s.size<=64*1024**2 && match(/^[a-f0-9]{32}$/,s.md5)
      && component(s.ownerId) && !/.installing$/i.test(s.ownerId)
      && !(/^(?:0|[1-9]\d{0,9})$/.test(s.ownerId) && Number(s.ownerId)<0xffffffff)
      && component(s.fileName) && s.fileName.slice(0,-4)===s.ownerId
      && s.fileName.slice(-4).toLowerCase()===(row.format==='zip'?'.zip':'.rar')
      && match(/^[a-z0-9.+_-]{1,64}$/i,s.version) && typeof s.installTime==='string'
      && Number.isFinite(Date.parse(s.installTime)) && new Date(s.installTime).toISOString()===s.installTime,
    'SELECTION');
    check(!plan.updateLocalDownloadIds?.some(key=>key.toLowerCase()===s.downloadId.toLowerCase()),'LOCAL_IDS');
    for(const k of ['downloadId','ownerId'])claim('name',s[k]);
    for(const k of ['nexusModId','nexusFileId','md5'])claim(k,s[k]);
    claim('archive',row.archiveSHA256);
    const {requestSHA256,...input}=row;
    check(requestSHA256===updateRequestSHA256(input,plan.updateReviewSHA256,plan.updateBaselineSHA256,
      plan.deploymentManifestSHA256),'REQUEST');
    if(patch){
      const spec=row.collectionInstallSpec;
      const files=new Set(row.files.map(file=>file.path));
      check(fields(spec,'patches fileList') && spec.patches && typeof spec.patches==='object'
        && !Array.isArray(spec.patches) && Object.keys(spec.patches).length>0
        && Object.keys(spec.patches).length<=64 && Object.entries(spec.patches)
          .every(([file,crc])=>files.has(file) && match(/^[A-F0-9]{8}$/,crc))
        && Array.isArray(spec.fileList) && [0,files.size].includes(spec.fileList.length)
        && spec.fileList.length<=256 && spec.fileList.every(f=>fields(f,'path md5')
          && files.delete(f.path) && match(/^[a-f0-9]{32}$/,f.md5)),'SPEC');
      patched.push(row);
    }
  }
  check(patched.length ? sha(plan.patchedPayloadSHA256) && typeof plan.patchedPayloadFile==='string'
    && path.isAbsolute(plan.patchedPayloadFile) && path.resolve(plan.patchedPayloadFile)===plan.patchedPayloadFile
    && path.basename(plan.patchedPayloadFile)==='PATCHED-PAYLOAD.json'
    : !Object.hasOwn(plan,'patchedPayloadFile') && !Object.hasOwn(plan,'patchedPayloadSHA256'),'PATCH_SCOPE');
  return patched;
}
