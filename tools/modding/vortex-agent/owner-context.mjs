import {validateContext} from './plan-contract.mjs';
import {checkOwnerPaths,ownerKey} from './owner-switch.cjs';
export {ownerKey,persistentSegment,safeComponent} from './owner-switch.cjs';

export function reviewContext(context,code) {
  return checkOwnerPaths(validateContext(context),code);
}

// Stock refreshMods treats the character before "installing" as a wildcard.
// Match both discovery comparisons, including names with Unicode case aliases.
export const discoveredLeaf=id=>id.replace(/.installing$/i,'');
export function claimsName(id,ownerId) {
  if(typeof id!=='string')return false;
  const leaf=discoveredLeaf(id);
  return ownerKey(leaf)===ownerKey(ownerId) || leaf.toLowerCase()===ownerId.toLowerCase();
}

export function installedLinksCovered(raw,visibleIds){
  return raw.downloads.every(row=>!row.recordKeys?.includes('installed')
    || visibleIds.has(row.id) || row.installedForOtherGame===true);
}
