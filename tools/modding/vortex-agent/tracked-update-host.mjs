import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import release from './collection-release-state.cjs';
import {assertUpdatePlan} from './tracked-update-212.mjs';
import {bindTrackedPatchedPayload} from './tracked-owner-patched-bindings.mjs';
import {bindPatchedOwnerHandlers} from './tracked-owner-patched-host.mjs';
import {runTrackedPatchedOwnerHostWindow} from './tracked-owner-host.mjs';

const check=(condition,code)=>{if(!condition)throw Error('TRACKED_UPDATE_'+code);};

// Use the same sorted release projection as the original read-only review.
// The host verifies the active game and the imminent profile independently.
function catalog(state,plan){
  const activeProfileId=current=>current.settings.profiles.activeProfileId;
  const selectors={activeProfileId,activeGameId:current=>current.persistent.profiles[activeProfileId(current)]?.gameId};
  return release.readCollectionReleaseState({getState:()=>state},selectors,
    {gameId:plan.gameId,profileId:plan.profileId,localDownloadIds:plan.updateLocalDownloadIds});
}
const hash=text=>createHash('sha256').update(text).digest('hex');
export function updateCatalogSHA256(state,plan){
  return hash(JSON.stringify(catalog(state,plan)));
}

// Vortex 2.12 retrieveModInfo -> updateModAttributes dispatches this single
// batch asynchronously. No other lookup fields, repeats or partial results.
function withNexusMetadata(original,current){
  const {allowRating,author,category,description,endorsed,pictureUrl,shortDescription}=current.attributes;
  const added={allowRating,author,category,description,endorsed,pictureUrl,shortDescription};
  check(typeof allowRating==='boolean' && Number.isSafeInteger(category) && category>0
    && ['Endorsed','Undecided','Abstained','Disabled'].includes(endorsed)
    && [author,description,shortDescription].every(v=>typeof v==='string' && v.length<=1048576)
    && (pictureUrl===null || typeof pictureUrl==='string' && pictureUrl.length<=8192)
    && Object.keys(added).every(key=>!Object.hasOwn(original.attributes,key)),'CATALOG_CHANGED');
  const expected={...original,attributes:{...original.attributes,...added}};
  check(same(expected,current),'CATALOG_CHANGED');
  return expected;
}

// Only change an independent prediction. The real catalog always goes
// through the complete release projector and is hashed exactly as observed.
function expectedCatalog(snapshot,accepted){
  if(accepted.size===0)return hash(snapshot);
  const expected=JSON.parse(snapshot);
  for(const row of expected.raw.mods){
    const owner=accepted.get(row.id);
    if(owner)row.recordSHA256=release.releaseRulesSHA256(owner);
  }
  return hash(JSON.stringify(expected));
}

export async function bindUpdatePayload(plan,root){
  const patches=assertUpdatePlan(plan);
  const compiled=new Map();
  if(patches.length){
    // Project the patch subset into the exact legacy binder only after the
    // complete new contract passes. Keep the compiler's own package order.
    const packages=await bindTrackedPatchedPayload({...plan,schema:'tracked-owner-patched-launch/1',
      rows:patches},{localStateRoot:root});
    patches.forEach((row,index)=>compiled.set(row.selection.ownerId,packages[index]));
  }
  return compiled;
}

export function updateHandlers(input,{getState,register,readback,preview}){
  const plan=structuredClone(input);
  const patches=assertUpdatePlan(plan);
  const handlers=bindPatchedOwnerHandlers(patches,{register,readback});
  const rows=new Map(plan.rows.map(row=>[row.selection.ownerId,row]));
  let expected=plan.updateBaselineSHA256;
  let next=0,confirmed=0;
  let accepted=new Map();
  const unchanged=(between=false)=>{
    const state=getState(),actual=updateCatalogSHA256(state,plan);
    const additions=new Map(accepted);
    for(let i=0;i<next;++i){
      const {id,owner}=after[i];
      const current=state.persistent.mods[plan.gameId][id];
      if(same(current,accepted.get(id)??owner))continue;
      check(between && confirmed===next && !accepted.has(id) && current?.attributes,'CATALOG_CHANGED');
      additions.set(id,withNexusMetadata(owner,current));
    }
    const proposed=additions.size===accepted.size?expected:expectedCatalog(after[next-1].snapshot,additions);
    check(actual===proposed,'CATALOG_CHANGED');
    accepted=additions;
    expected=proposed;
  };
  unchanged();
  const lookup=selection=>{
    const row=rows.get(selection.ownerId);
    check(row && same(row.selection,selection),'SELECTION_CHANGED');
    return row;
  };
  const read=(row,selection)=>row.collectionInstallSpec
    ? handlers.readback(selection) : readback(Object.freeze({...selection}));
  // Fail the whole batch before the controller receives renderer-ready.
  // Mailbox reads below still verify each owner at dispatch and afterwards.
  for(const row of plan.rows)
    check(read(row,row.selection)?.status==='absent','NOT_FRESH');
  // Run the same pure reducer on a private chain of snapshots first.
  // This includes old dependency resolution, all games' owners and the
  // release reader's capacity after each marker. Nothing is dispatched.
  let predicted=getState();
  const after=plan.rows.map(row=>{
    const current=preview(predicted,row.selection,row.collectionInstallSpec);
    check(current && current!==predicted,'PREVIEW_REFUSED');
    predicted=current;
    const id=row.selection.ownerId;
    const owner=structuredClone(current.persistent.mods[plan.gameId][id]);
    check(owner?.id===id && owner.state==='installed','PREVIEW_REFUSED');
    return {id,owner,snapshot:JSON.stringify(catalog(current,plan))};
  });
  unchanged();
  return {
    register(selection,binding){
      const row=lookup(selection);
      check(row===plan.rows[next] && binding.requestSHA256===row.requestSHA256,'ORDER');
      unchanged();
      const receipt=row.collectionInstallSpec ? handlers.register(selection,binding)
        : register(Object.freeze({...selection}),binding);
      check(receipt?.disabled===true && receipt.protectedStateUnchanged===true
        && receipt.archiveMarkerMatched===true,'UNCERTAIN');
      // Only a synchronous, protected native CAS may advance this snapshot.
      expected=expectedCatalog(after[next++].snapshot,accepted);
      unchanged();
      return receipt;
    },
    readback(selection){
      const row=lookup(selection);
      unchanged(row===plan.rows[next]);
      const result=read(row,selection);
      if(row===plan.rows[confirmed] && next===confirmed+1 && result?.status==='registered-disabled')confirmed++;
      return result;
    },
  };
}

export function runTrackedUpdateHost(options){
  return runTrackedPatchedOwnerHostWindow(options,async ({plan,launchFile,register,readback})=>{
    let root=path.dirname(launchFile);
    while(root!==path.dirname(root) && path.basename(root)!=='local-state')root=path.dirname(root);
    check(path.basename(root)==='local-state','ROOT');
    await bindUpdatePayload(plan,root);
    return updateHandlers(plan,{getState:options.getState,register,readback,preview:options.preview});
  });
}
