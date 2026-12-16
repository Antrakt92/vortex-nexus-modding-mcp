// Synthetic data only. The same fixture drives projection and pinned source tests.
import {createHash} from 'node:crypto';
import {inventoryPage} from './inspection.cjs';
import {readModLifecycle} from './lifecycle-inspection.cjs';
import {readCollectionReleaseState} from './collection-release-state.cjs';
import {readModRecordFingerprints} from './mod-record-fingerprints.cjs';

import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fixtures from './test-fixture-directory.cjs';
import assert from 'node:assert/strict';
import {prepareRemovalRehearsal,previewOwnerRemoval} from './owner-removal-review.mjs';

export function rehearsalFixture(t,input) {
  assert.equal(input.modId,'Original 1.0');
  const digest=v=>hash(JSON.stringify(v));
  const scratch=fileURLToPath(new URL('../../../local-state/',import.meta.url));
  const root=fixtures.fixtureDirectory(t,scratch,'removal-rehearsal-');
  const {modId,before:{context:c}}=input, {gameId}=c;
  for(const name of ['gamePath','stagingPath','downloadPath']) {
    c[name]=path.join(root,name);
    fs.mkdirSync(c[name]);
    const st=fs.statSync(c[name],{bigint:true});
    c.filesystemIds[name]=st.dev+':'+st.ino;
  }
  input.archive.archiveFilesystemId=c.filesystemIds.downloadPath.split(':')[0]+':98';
  const file=path.join(c.stagingPath,modId,'data','file.reds');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'example');
  const active=path.join(c.stagingPath,'Other','other.reds');
  fs.mkdirSync(path.dirname(active));
  fs.writeFileSync(active,'other');
  fs.linkSync(active,path.join(c.gamePath,'other.reds'));
  const manifest={gameId,deploymentMethod:'hardlink_activator',targetPath:c.gamePath,stagingPath:c.stagingPath,
    files:[{relPath:'other.reds',source:'Other',target:''}]};
  fs.writeFileSync(path.join(c.gamePath,'vortex.deployment.json'),JSON.stringify(manifest));
  input.before.deploymentManifestSHA256=digest(manifest);
  const reviewed=previewOwnerRemoval(input);
  const entry={relativePath:'data/file.reds',bytes:7,sha256:createHash('sha256').update('example').digest('hex')};
  const packet=prepareRemovalRehearsal(input,reviewed,[entry]);
  const output=path.join(root,'scratch');
  fs.mkdirSync(output);
  function invoke(packet,receipt,receiptSHA256) {
    const program=`
import importlib.util,json,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location('rehearsal',sys.argv[1])
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
r._SCRATCH=Path(sys.argv[2])
p=json.loads(sys.stdin.buffer.read())
args=p['context'],p['modId'],p['tree']
result=(r.verify_rehearsal(*args,p['receipt'],p['receiptSHA256']) if 'receipt' in p
        else r.rehearse(*args,'restore-test'))
print(json.dumps(result))
`;
    const run=spawnSync('python',['-I','-S','-B','-c',program,
      fileURLToPath(new URL('./owner-restore-rehearsal.py',import.meta.url)),output],
      {encoding:'utf8',maxBuffer:8388608,input:JSON.stringify({...packet,receipt,receiptSHA256}),timeout:20000,windowsHide:true});
    assert.equal(run.status,0,run.stderr);
    return JSON.parse(run.stdout);
  }
  const proof=invoke(packet),pin=digest(proof);
  const reopened=invoke(packet,proof,pin);
  assert.equal(reopened.reopenedVerified,true);
  assert.equal(reopened.contextSHA256,packet.contextSHA256);
  assert.equal(reopened.treeSHA256,packet.treeSHA256);
  assert.equal(reopened.receiptSHA256,pin);
  assert.equal(reopened.removalAuthorized,false);
  return {root,file,packet,reviewed,entry,proof,recheck:()=>invoke(packet,proof,pin)};
}

const hash=s=>createHash('sha256').update(s).digest('hex');
export function ownerSnapshot(input,state) {
  const {modId,before:{context:{gameId,profileId}}}=input;
  // The fingerprint reader and the Redux objects share one realm in Vortex.
  // Bring the VM-created maps into the reader's realm, retaining undefined fields.
  const observed=structuredClone(state), reader={getState:()=>observed};
  const selectors={activeGameId:()=>gameId,activeProfileId:()=>profileId};
  const projection=readCollectionReleaseState(reader,selectors,{gameId,profileId});
  const stateSHA256=createHash('sha256').update(JSON.stringify(projection)).digest('hex');
  const args={gameId,profileId,modIds:[modId]};
  return {...inventory(observed),state:projection,stateSHA256,context:input.before.context,archive:input.archive,
    deploymentManifestSHA256:input.before.deploymentManifestSHA256,
    ...(Object.hasOwn(observed.persistent.mods[gameId],modId) && {fingerprints:readModRecordFingerprints(reader,selectors,args),
      lifecycle:readModLifecycle(reader,selectors,{testModReference:()=>false},
        {modIds:[modId],expectedStateSHA256:stateSHA256})})};
}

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
