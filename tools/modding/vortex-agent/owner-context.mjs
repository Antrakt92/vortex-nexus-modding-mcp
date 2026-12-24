import {validateContext} from './plan-contract.mjs';
import {checkOwnerPaths} from './owner-switch.cjs';
export {ownerKey,persistentSegment,safeComponent} from './owner-switch.cjs';

export function reviewContext(context,code) {
  return checkOwnerPaths(validateContext(context),code);
}
