// Synthetic data only. The same fixture drives projection and pinned source tests.
import {createHash} from 'node:crypto';
import {inventoryPage} from './inspection.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
export function inventory(native) {
  const api={getState:()=>native},gameId='cyberpunk2077';
  const selectors={knownGames:()=>[{id:gameId}],activeProfile:()=>native.persistent.profiles.active};
  const page=kind=>inventoryPage(api,selectors,{renderModName:m=>m.id},{gameId,kind,offset:0}).rows;
  return {ownerOrder:page('list_mods').map(m=>m.id),marker:page('list_downloads')[0]};
}

export function ownerFixture(present=true,edit=()=>{}) {
  const gameId='cyberpunk2077',profileId='active',modId='Original 1.0',downloadId='file-1';
  const context={gameId,profileId,gamePath:'F:\\Game',stagingPath:'F:\\Mods',downloadPath:'D:\\Downloads',
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'2:4'}};
  const selection={profileId,ownerId:modId,downloadId,fileName:'Example.zip',size:5000,md5:'a'.repeat(32),
    nexusModId:100,nexusFileId:150,version:'1.0',installTime:'2026-12-01T10:00:00.000Z'};
  const owner={id:modId,archiveId:downloadId,type:'',installationPath:modId,state:'installed',
    attributes:{name:modId,source:'nexus',downloadGame:gameId,fileName:'Example.zip',fileMD5:selection.md5,
      fileSize:5000,modId:100,fileId:150,version:'1.0',installTime:selection.installTime}};
  const flag={enabled:false,enabledTime:1000,disabledTime:1500};
  const profiles={active:{id:profileId,gameId,modState:present?{[modId]:flag}:{}},
    other:{id:'other',gameId,modState:{Other:{enabled:true}}}};
  const mods={[gameId]:{[modId]:owner,Other:{id:'Other',state:'installed',type:'',rules:[]}}};
  const files={[downloadId]:{game:[gameId],state:'finished',size:5000,localPath:selection.fileName,
    fileMD5:selection.md5,modInfo:{source:'nexus',nexus:{ids:{gameId,modId:100,fileId:150}}},
    installed:{gameId,modId}}};
  const native={persistent:{profiles,mods,downloads:{files}},settings:{
    automation:{deploy:false,install:false,enable:true,start:false,minimized:true},
    profiles:{activeProfileId:profileId,nextProfileId:profileId,lastActiveProfile:{[gameId]:profileId}}}};
  edit(owner,native);
  const api={getState:()=>native};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const state=readCollectionReleaseState(api,selectors,{gameId,profileId});
  const stateSHA256=hash(JSON.stringify(state)),modIds=[modId];
  const lifecycle=readModLifecycle(api,selectors,{testModReference:()=>false},{modIds,expectedStateSHA256:stateSHA256});
  const fingerprints=readModRecordFingerprints(api,selectors,{gameId,profileId,modIds});
  const before={...inventory(native),state,stateSHA256,context,lifecycle,deploymentManifestSHA256:hash('manifest')};
  const archive={gameId,profileId,downloadId,nexusModId:100,nexusFileId:150,size:5000,format:'zip',
    md5:selection.md5,trackedMD5Verified:true,sha256:hash('original'),archiveFilesystemId:'2:98',
    archiveSha256Verified:true,archiveGenerationSHA256:hash('generation'),archiveFilenameSHA256:hash('Example.zip'),
    nativeEffects:false,installSupported:false,archivePayloadVerified:false};
  return {input:{before,archive,modId},selection,fingerprints,native};
}
