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
export function updateCatalogSHA256(state,plan){
  const activeProfileId=current=>current.settings.profiles.activeProfileId;
  const selectors={activeProfileId,activeGameId:current=>current.persistent.profiles[activeProfileId(current)]?.gameId};
  const snapshot=release.readCollectionReleaseState({getState:()=>state},selectors,
    {gameId:plan.gameId,profileId:plan.profileId,localDownloadIds:plan.updateLocalDownloadIds});
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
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
  let next=0;
  const unchanged=()=>check(updateCatalogSHA256(getState(),plan)===expected,'CATALOG_CHANGED');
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
    return updateCatalogSHA256(current,plan);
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
      expected=after[next++];
      unchanged();
      return receipt;
    },
    readback(selection){
      const row=lookup(selection);
      unchanged();
      return read(row,selection);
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
