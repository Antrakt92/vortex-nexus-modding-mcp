import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readTrackedContext,readTrackedOwnerMarkers} from './tracked-owner-markers.mjs';

function setup({legacy=false, drift=false, oldHost=false, missing=false, collision=false, competing, capabilities={}}={}) {
  const gameId='cyberpunk2077', profileId='profile', requestId='request-123', downloadId='asset';
  const context={gameId, profileId, gamePath:'F:/Game', stagingPath:'F:/Stage', downloadPath:'F:/Downloads',
    filesystemIds:{gamePath:'1:2',stagingPath:'1:3',downloadPath:'1:4'}};
  const selection={profileId,downloadId,nexusModId:5,nexusFileId:8,ownerId:'owner',size:12,
    fileName:'asset.zip',md5:'a'.repeat(32)};
  const original={...context,nexusModId:5,nexusFileId:8,size:12,sha256:'b'.repeat(64)};
  const row={selection,archiveSHA256:original.sha256,archiveGenerationSHA256:'e'.repeat(64),format:'zip'};
  const list=Array.from({length:604},(_,i)=>({id:'extra-'+i,state:'finished'}));
  list.push({id:downloadId,gameId,nexusModId:5,nexusFileId:8,size:12,identityVerified:true,
    identityAmbiguous:false,state:'finished',installedModId:missing ? undefined : 'owner'});
  if(collision)list.splice(0,604,{...list.at(-1),id:'redirect',installedModId:undefined,state:'redirect'});
  if(competing){
    if(legacy)list.splice(0,603);
    Object.assign(list.at(-2),{gameId,nexusModId:15,nexusFileId:18,identityVerified:true,
      identityAmbiguous:false,installedModId:competing});
  }
  const raw={gameDownloads:list.length,downloads:list.map(({id,state})=>({id,state})),mods:[]};
  const owner={id:'owner',archiveId:downloadId,state:'installed',attributes:{modId:5,fileId:8}};
  const calls=[];
  let checks=0;
  async function read(tool,args) {
    calls.push(tool);
    switch(tool) {
      case 'health':return {...context,inventoryPageVersion:legacy || (++checks === 2 && oldHost) ? undefined : 1,...capabilities};
      case 'read_collection_release_state':return {gameId,profileId,nativeEffects:false,raw:{...raw,mods:[owner]}};
      case 'list_downloads':return list.filter(r=>r.state!=='redirect'||args.states?.includes('redirect')).slice(0,args.limit);
      case 'read_inventory_page': {
        const {offset}=args;
        assert.equal(args.generationSHA256,offset ? '1'.repeat(64) : undefined);
        return {...args,total:list.length,rows:list.slice(offset,offset+500),
          generationSHA256:drift && offset ? '2'.repeat(64) : '1'.repeat(64)};
      }
      case 'reconcile_operation':return {
        terminalOperationVerified:true,adapterTerminalReceiptObserved:true,incompleteCompletionObserved:false,
        receiptIssues:[],failure:null,interlock:null,
        attempt:{operation:'download_nexus',requestId,parameters:{...original,requestId,reuseOnly:false}},
        completion:{operation:'download_nexus',operationCompleted:true,downloadId,requestId,archiveSha256Verified:true,autoInstall:false},
        download:[{id:downloadId,state:'finished',terminalObserved:true}],
      };
      case 'read_tracked_nexus_original':return {...original,downloadId,archiveSha256Verified:true,md5:selection.md5,
        format:'zip',archiveGenerationSHA256:row.archiveGenerationSHA256,
        archiveFilenameSHA256:createHash('sha256').update(selection.fileName).digest('hex')};
      default:throw Error(tool);
    }
  }
  return {calls,run:()=>readTrackedOwnerMarkers(read,{gameId,profileId,rows:[row]},{context,state:{raw}},[requestId])};
}

test('a missing health observation returns a context diagnostic without further reads',async()=>{
  for (const response of [null,undefined,{},[]]){
    const calls=[];
    await assert.rejects(readTrackedContext(async name=>{calls.push(name);return response;},
      {gameId:'cyberpunk2077',profileId:'profile'}),/TRACKED_MARKER_CONTEXT_CHANGED/);
    assert.deepEqual(calls,['health']);
  }
});
test('inspect the selected installed marker beyond row 500 without another health request',async()=>{
  const {run,calls}=setup();
  const result=await run();
  assert.equal(result.files[0].candidates[0].installedModId,'owner');
  assert.deepEqual(calls,['health','read_collection_release_state','read_inventory_page','read_inventory_page',
    'reconcile_operation','read_tracked_nexus_original','read_collection_release_state','health']);
});
test('leave the original visibility hold on legacy hosts and never fallback after drift',async()=>{
  const {run,calls}=setup({legacy:true});
  await assert.rejects(run(),/TRACKED_VISIBLE_MARKER_REQUIRED/);
  assert(!calls.includes('read_inventory_page'));
  const current=setup({drift:true});
  await assert.rejects(current.run(),/INVENTORY_GENERATION_CHANGED/);
  assert(!current.calls.includes('list_downloads'));
  await assert.rejects(setup({oldHost:true}).run(),/TRACKED_MARKER_CONTEXT_CHANGED/);
  await assert.rejects(setup({missing:true}).run(),assert.AssertionError);
});

test('legacy markers reject a competing redirect and unsupported page protocols before any original read',async()=>{
  const competing=setup({legacy:true,collision:true});
  await assert.rejects(competing.run(),/TRACKED_VISIBLE_MARKER_REQUIRED/);
  assert(!competing.calls.includes('read_tracked_nexus_original'));
  for(const capabilities of [{inventoryPageVersion:2},{inventoryMaxPageSize:2000}]){
    const unknown=setup({legacy:true,capabilities});
    await assert.rejects(unknown.run(),/INVENTORY_CAPABILITIES/);
    assert.deepEqual(unknown.calls,['health']);
  }
});

test('a different Nexus file claiming the same owner blocks positive readback on either protocol',async()=>{
  for(const legacy of [false,true]){
    for(const competing of ['owner','OWNER','Owner.installing','OwnerXinstalling']){
      const {calls,run}=setup({legacy,competing});
      await assert.rejects(run(),/TRACKED_MARKER_OWNER_CONFLICT/);
      assert(!calls.includes('reconcile_operation'));
    }
    assert.equal((await setup({legacy,competing:'Owner Other'}).run()).status,'ok');
  }
});
