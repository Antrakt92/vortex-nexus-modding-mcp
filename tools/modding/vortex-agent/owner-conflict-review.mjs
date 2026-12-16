import {createHash} from 'node:crypto';
import {ownerKey, safeComponent} from './owner-context.mjs';
import {previewOwnerRollback} from './owner-update-plan.mjs';

const need = (condition,code) => {if (!condition) throw Error('OWNER_CONFLICT_' + code);};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const exact = (row, keys) => row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row,key));

// Only an exact enabled ID is an unambiguous edge in the release projection.
// Hints, tags, inactive IDs and compound references need the native matcher.
function ordering(enabled) {
  const edges = new Map(), incoming = new Map();
  for (const id of enabled.keys()) {
    edges.set(id,new Set());
    incoming.set(id,0);
  }
  let edgeCount = 0, unresolved = 0;
  for (const {id,rules} of enabled.values()) for (const {type,reference} of rules) {
    if (type !== 'before' && type !== 'after') continue;
    if (!exact(reference,['id']) || !enabled.has(reference.id)) { unresolved++; continue; }
    const [from,to] = type === 'before' ? [id,reference.id] : [reference.id,id];
    if (edges.get(from).has(to)) continue;
    edges.get(from).add(to);
    incoming.set(to,incoming.get(to)+1);
    edgeCount++;
  }
  const queue = [...enabled.keys()].filter(id => !incoming.get(id));
  for (let i=0; i<queue.length; i++) {
    for (const target of edges.get(queue[i])) {
      incoming.set(target,incoming.get(target)-1);
      if (!incoming.get(target)) queue.push(target);
    }
  }
  return {edgeCount, unresolved, cycleDetected:queue.length !== enabled.size};
}

// Post-switch, before Deploy. The caller supplies an unfiltered list_file_conflicts
// result from the same exclusive window. Its wire schema does not attest to the
// game, profile, collection time or filter. Even an empty scan grants no action.
export function previewOwnerConflicts(input) {
  // Verify original receipts and the complete projected flag delta including
  // inactive profiles. Do not return or execute the inverse plan.
  previewOwnerRollback(input);
  const {after,pairs,scan} = input;
  const enabled = new Map(after.state.raw.mods.filter(row => row.enabled).map(row => [row.id,row]));
  const replacements = new Set(pairs.map(pair => pair.nextId));
  need(enabled.size <= 500 && [...enabled.values()].every(row => row.state === 'installed'), 'ENABLED');
  need(new Set([...enabled.values()].map(row => ownerKey(row.installationPath))).size === enabled.size,
    'STAGE_ALIAS');
  need(exact(scan,['conflicts','entriesScanned','totalCount','truncated','winnerVerified'])
    && scan.winnerVerified === false && scan.truncated === false && Array.isArray(scan.conflicts)
    && scan.totalCount === scan.conflicts.length && scan.totalCount <= 500
    && Number.isSafeInteger(scan.entriesScanned) && scan.entriesScanned > 0 && scan.entriesScanned <= 20000,
    'SCAN_INCOMPLETE');

  const paths = new Set(), overlaps = [];
  let entries = 0, affected = 0;
  for (const row of scan.conflicts) {
    need(exact(row,['modIds','path']) && typeof row.path === 'string' && row.path.length <= 32767
      && row.path.split('/').every(safeComponent) && !paths.has(ownerKey(row.path)), 'PATH');
    paths.add(ownerKey(row.path));
    const {modIds} = row;
    need(Array.isArray(modIds) && modIds.length >= 2 && modIds.length <= enabled.size
      && new Set(modIds).size === modIds.length && modIds.every(id => enabled.has(id)), 'OWNERS');
    entries += modIds.length;
    need(entries <= scan.entriesScanned, 'SCAN_COUNT');
    const changed = modIds.filter(id => replacements.has(id)).length;
    if (changed) affected++;
    // Use scan indices so callers can inspect paths privately.
    overlaps.push({index:overlaps.length, providers:modIds.length, replacements:changed});
  }
  const order = ordering(enabled);
  const reasons = [];
  // Release projections omit the reference of a declared conflict.
  if ([...enabled.values()].some(row => row.rules.some(rule => rule.type === 'conflicts')))
    reasons.push('UNRESOLVED_CONFLICT_RULE');
  if (order.cycleDetected) reasons.push('ORDER_CYCLE');
  if (order.unresolved) reasons.push('UNRESOLVED_ORDER');
  if (overlaps.length) reasons.push('COMPETING_OWNERS');
  return {status: reasons.length ? 'held' : 'review_required', reasons, order, overlaps, affected,
    stateSHA256:after.stateSHA256, scanSHA256:digest(scan), planId:input.reviewed.planId,
    scanScopeVerified:false, nativeOrderVerified:false, winnerVerified:false, deploymentAuthorized:false, nativeEffects:false};
}
