import {createHash} from 'node:crypto';
import {ownerKey, safeComponent} from './owner-context.mjs';
import {win32} from 'node:path';
import {reviewDestinations} from './owner-destinations.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {captureSwitchTrees} from './capture-disk-baseline.mjs';
import {checkSwitchInventory,switchOwners} from './owner-deployed-rollback.mjs';
import {previewOwnerUpdate,previewOwnerRollback} from './owner-update-plan.mjs';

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

function orderReview(enabled) {
  const order=ordering(enabled), reasons=[];
  // Release projections omit the reference of a declared conflict.
  if ([...enabled.values()].some(row => row.rules.some(rule => rule.type === 'conflicts')))
    reasons.push('UNRESOLVED_CONFLICT_RULE');
  if (order.cycleDetected) reasons.push('ORDER_CYCLE');
  if (order.unresolved) reasons.push('UNRESOLVED_ORDER');
  return {order,reasons};
}

// Offline preparation. Keep the names in the private review, never in the
// shareable conflict summary. A selection does not authorize file reads.
export function prepareSwitchSelection({before,pairs,requestPrefix}) {
  const {planId,lifecycleSHA256}=previewOwnerUpdate({before,pairs,requestPrefix});
  const directories=switchOwners(before,pairs).map(mod=>mod.installationPath);
  const selection={schema:'owner-switch-selection/1',planId,lifecycleSHA256,context:structuredClone(before.context),
    stateSHA256:before.stateSHA256,manifestSHA256:before.deploymentManifestSHA256,directories};
  return {status:'review_required',selection,selectionSHA256:digest(selection),nativeEffects:false};
}

// Trusted local controller only. Use independently reviewed inputs for every
// disk read. No stdin entry point, runtime resolution or managed writes.
export function captureSwitchReview(input,{context,directories,selectionSHA256,diskSHA256,runtime}) {
  const {before,pairs,requestPrefix,disk,sourceText,manifestText}=input;
  const expected=prepareSwitchSelection({before,pairs,requestPrefix});
  need(expected.selectionSHA256===selectionSHA256 && same(context,expected.selection.context)
    && same(directories,expected.selection.directories),'SELECTION');
  const pin=expected.selection.manifestSHA256;
  const sha=text=>typeof text==='string' && createHash('sha256').update(text).digest('hex');
  need(same(disk?.health,context) && digest(disk)===diskSHA256
    && disk.manifestSHA256===pin && sha(manifestText)===pin
    && typeof sourceText==='string' && sha(sourceText)===disk.sourceProofSHA256,'LEDGER');
  const dormant=directories.slice(2*pairs.length,before.lifecycle.mods.length);
  const trees=captureSwitchTrees(context,directories,pin,runtime,dormant);
  const proof={disk,sourceText,manifestText,trees};
  const packet={before,pairs,requestPrefix,proof};
  const review=previewSwitchConflicts(packet);
  const priorProof=structuredClone({...proof,trees:{...trees,owners:trees.owners.slice(0,before.lifecycle.mods.length)}});
  delete priorProof.trees.destinationProbe;
  need(digest(priorProof)===review.rollbackProofSHA256,'ROLLBACK');
  return {packet,review,priorProof};
}

// Predict overlaps before changing flags. Never reuse this as a native
// conflict result or a substitute for checking the real post-switch state.
export function previewSwitchConflicts({before,pairs,requestPrefix,proof}) {
  const reviewed=previewOwnerUpdate({before,pairs,requestPrefix});
  const {rows,rollback}=checkSwitchInventory(before,proof,pairs);
  const old=new Set(pairs.map(p=>p.priorId)), next=new Set(pairs.map(p=>p.nextId));
  const enabled=new Map(), files=new Map(), dirs=new Set(), blockers=new Set();
  const prior=new Map(), priorDirs=new Set(), preferences=new Map(), protectedDirs=new Set();
  function parents(key,set) {
    for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1)) set.add(key.slice(0,i));
  }
  const discovery=proof.disk.preferenceDiscovery;
  const reserved=new Set([ownerKey('vortex.deployment.json')]);
  const gameKey=path=>ownerKey(win32.relative(before.context.gamePath,path).replaceAll('\\','/'));
  for(const root of discovery.roots) {
    const key=gameKey(root);
    protectedDirs.add(key);
    parents(key,protectedDirs);
  }
  for(const link of discovery.excludedLogLinks) {
    const key=gameKey(link.path);
    reserved.add(key);
    parents(key,protectedDirs);
  }
  for(const setting of proof.disk.settings) {
    const rel=win32.relative(before.context.gamePath,setting.path);
    if(!rel || win32.isAbsolute(rel) || rel==='..' || rel.startsWith('..\\')) continue;
    const key=ownerKey(rel.replaceAll('\\','/'));
    need(!preferences.has(key),'SETTING_ALIAS');
    preferences.set(key,setting);
    parents(key,protectedDirs);
  }
  let added=0, changed=0, unchanged=0, candidates=0;
  for(const [index,{mod,tree}] of rows.entries()) {
    if(old.has(mod.id)) {
      for(const file of tree.files) {
        const key=ownerKey(file.relativePath);
        prior.set(key,{file,index});
        parents(key,priorDirs);
        if(preferences.has(key)) blockers.add('PROTECTED_SETTING');
      }
      if(mod.type!=='') blockers.add('CUSTOM_DEPLOYMENT_TYPE');
    }
  }
  for(const [index,{mod,tree}] of rows.entries()) {
    if(old.has(mod.id) || (!mod.enabled && !next.has(mod.id))) continue;
    enabled.set(mod.id,mod);
    if(mod.type!=='') blockers.add('CUSTOM_DEPLOYMENT_TYPE');
    if(!Array.isArray(mod.fileOverrides) || mod.fileOverrides.length) blockers.add('FILE_OVERRIDES');
    for(const file of tree.files) {
      const key=ownerKey(file.relativePath);
      parents(key,dirs);
      if(!files.has(key)) files.set(key,[]);
      files.get(key).push(index);
      if(!next.has(mod.id)) {
        const setting=preferences.get(key);
        if(setting && (file.links!==2 || !['nodeId','bytes','sha256','links'].every(k=>file[k]===setting[k])))
          blockers.add('PROTECTED_SETTING');
        if(prior.has(key)) blockers.add('PREVIOUSLY_SHADOWED_PROVIDER');
        continue;
      }
      candidates++;
      if(preferences.has(key)) blockers.add('PROTECTED_SETTING');
      const previous=prior.get(key);
      if(!previous) { added++; continue; }
      if(previous.index!==index-1) blockers.add('CROSS_PROJECT_PATH');
      if(previous.file.relativePath!==file.relativePath) blockers.add('PATH_SPELLING_CHANGED');
      if(previous.file.sha256===file.sha256 && previous.file.bytes===file.bytes) unchanged++;
      else changed++;
    }
  }
  const {order,reasons}=orderReview(enabled);
  const overlaps=[];
  let removed=0;
  for(const key of prior.keys()) {
    if(!files.has(key)) removed++;
    if(dirs.has(key)) blockers.add('FILE_DIRECTORY_COLLISION');
  }
  for(const key of preferences.keys()) if(dirs.has(key)) blockers.add('PROTECTED_SETTING');
  for(const key of reserved) if(dirs.has(key) || files.has(key) || prior.has(key) || priorDirs.has(key))
    blockers.add('RESERVED_PATH');
  for(const [key,indices] of files) {
    if(protectedDirs.has(key)) blockers.add('PROTECTED_DIRECTORY');
    if(dirs.has(key) || priorDirs.has(key)) blockers.add('FILE_DIRECTORY_COLLISION');
    if(indices.length>1) {
      blockers.add('COMPETING_OWNERS');
      overlaps.push({ownerIndices:indices,pathSHA256:digest(key)});
    }
  }
  const dormant=rollback.trees.owners.slice(2*pairs.length).map(tree=>tree.directory);
  const destinations=reviewDestinations(proof.trees,proof.disk,dormant);
  if(destinations.occupied.length) blockers.add('UNMANAGED_DESTINATION');
  if(destinations.count && !destinations.observed) blockers.add('DESTINATIONS_NOT_OBSERVED');
  reasons.push(...blockers);
  return {status:reasons.length?'held':'review_required',reasons,order,overlaps,
    projectedOwners:enabled.size,projectedPaths:files.size,candidates,added,changed,unchanged,removed,
    planId:reviewed.planId,stateSHA256:before.stateSHA256,proofSHA256:digest(proof),
    rollbackProofSHA256:digest(rollback),nativeEffects:false,nativeOrderVerified:false,
    destinations,unmanagedPathsVerified:false,winnerVerified:false,deploymentAuthorized:false,flagsAuthorized:false};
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
  const {order,reasons}=orderReview(enabled);
  if (overlaps.length) reasons.push('COMPETING_OWNERS');
  return {status: reasons.length ? 'held' : 'review_required', reasons, order, overlaps, affected,
    stateSHA256:after.stateSHA256, scanSHA256:digest(scan), planId:input.reviewed.planId,
    scanScopeVerified:false, nativeOrderVerified:false, winnerVerified:false, deploymentAuthorized:false, nativeEffects:false};
}
