import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { runTrackedPatchedOwnerHostWindow } from './tracked-owner-host.mjs';
import { bindTrackedPatchedPayload } from './tracked-owner-patched-bindings.mjs';

function localStateForLaunch(file) {
  for (let dir=path.dirname(file); dir!==path.dirname(dir); dir=path.dirname(dir)) {
    if(path.basename(dir)==='local-state') return dir;
  }
  throw Error('TRACKED_PATCHED_HOST_LAUNCH_SCOPE');
}

/** Snapshot exactly the authenticated spec. Native registration still validates its own metadata. */
export function bindPatchedOwnerHandlers(rows,{register,readback}) {
  const selections=new Map(rows.map(({selection,collectionInstallSpec})=>[
    selection.ownerId,{
      selection:Object.freeze({...selection}),
      spec:Object.freeze({
        patches:Object.freeze({...collectionInstallSpec.patches}),
        fileList:Object.freeze(collectionInstallSpec.fileList.map(file=>Object.freeze({...file}))),
      }),
    },
  ]));
  if(selections.size!==rows.length || typeof register!=='function' || typeof readback!=='function')
    throw Error('TRACKED_PATCHED_HOST_HANDLERS');
  const lookup=selection=>{
    const admitted=selections.get(selection?.ownerId);
    if(!admitted || !same(selection,admitted.selection)) throw Error('TRACKED_PATCHED_HOST_SELECTION_CHANGED');
    return admitted;
  };
  return {
    register(selection,binding) {
      const admitted=lookup(selection);
      return register(admitted.selection,binding,admitted.spec);
    },
    readback(selection) {
      const admitted=lookup(selection);
      return readback(admitted.selection,admitted.spec);
    },
  };
}

/** Dedicated renderer entry. No registry or callback is exposed through MCP. */
export function runTrackedPatchedOwnerHost(options) {
  return runTrackedPatchedOwnerHostWindow(options,async ({plan,launchFile,register,readback})=>{
    await bindTrackedPatchedPayload(plan,{localStateRoot:localStateForLaunch(launchFile)});
    return bindPatchedOwnerHandlers(plan.rows,{register,readback});
  });
}
