import {fitsReleaseCapture,readCollectionReleaseState} from './collection-release-state.cjs';

// The review itself is hashed into every launch. New catalog capacity
// requires a new review. Never select a renderer from observed data size.
export const updateRenderer212='243ee53b762b8b372003561dd776c91b83d192aacc7060cc7eaa8f295cc86550';
export const catalogRenderer212='0e6245b802a6610065b8b54c1943871ae7632ba30f7ddcb1b655a8b413d7a5ea';
export const companionRenderer212='39ed0971b243a7f1ba9954580a4f21cd44b9b0f35ddc14b82361f4372d7cf791';
export const metadataRenderer212='3302bb953fea9439087b4434aa888d34f31cdc2a864480e8fa7f25a868489274';

export function supportsUpdateCompanions(value){
  return value===companionRenderer212 || value===metadataRenderer212;
}

export function updateRendererForSchema(schema){
  if(schema==='tracked-single-window/1')return updateRenderer212;
  if(schema==='tracked-single-window/2')return catalogRenderer212;
  if(schema==='tracked-single-window/3')return companionRenderer212;
  if(schema==='tracked-single-window/4')return metadataRenderer212;
}

export function isUpdateRenderer(value){
  return value===updateRenderer212 || value===catalogRenderer212 || supportsUpdateCompanions(value);
}

export function checkUpdateCapacity(renderer,state){
  if(renderer===updateRenderer212 && Buffer.byteLength(JSON.stringify(state))>2*1024**2)
    throw Error('TRACKED_UPDATE_LEGACY_CATALOG_LIMIT');
  if((renderer===catalogRenderer212 || supportsUpdateCompanions(renderer)) && !fitsReleaseCapture(state))
    throw Error('TRACKED_UPDATE_CATALOG_LIMIT');
}

// Size only. Ask the same projector for the new visible fields, including
// the fixed-width hashes. Neither this model nor its digests leave preflight.
// The renderer still previews each step with the actual Redux reducer.
export function checkUpdateGrowth({route,packages,ownerIds},before){
  const {gameId,profileId,automation,raw}=before;
  if(raw.mods.length+packages.length>10000)throw Error('TRACKED_WINDOW_INVENTORY_LIMIT');
  const selected=new Set(packages.map(p=>p.downloadId));
  const owners=Object.fromEntries(packages.map((p,i)=>[ownerIds[i],{
    state:'installed',archiveId:p.downloadId,attributes:{source:'nexus',downloadGame:gameId,
      modId:p.modId,fileId:p.fileId,fileMD5:p.md5,version:p.version},
  }]));
  const preview=readCollectionReleaseState({getState:()=>({settings:{automation},persistent:{
    mods:{[gameId]:owners},profiles:{[profileId]:{gameId}},downloads:{files:{}},
  }})},{activeGameId:()=>gameId,activeProfileId:()=>profileId},{gameId,profileId});
  const downloads=raw.downloads.map(row=>selected.has(row.id)
    ? {...row,recordKeys:[...row.recordKeys,'installed']} : row);
  checkUpdateCapacity(route.candidateAsarSHA256,{...before,tags:[...before.tags,...preview.tags],
    raw:{...raw,mods:[...raw.mods,...preview.raw.mods],downloads}});
}
