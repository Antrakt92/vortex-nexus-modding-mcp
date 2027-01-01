import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import ownZip from './own-zip.cjs';
import receipts from './receipts.cjs';
import {validInventoryCapabilities} from './download-identity.cjs';
import {parseStrictJSON} from './strict-json.cjs';
import {createPlanJournal,canonicalPlanId} from './plan-journal.mjs';

// tsup may suffix the local binding when bundling new dependencies.
export function residentFixtureSource(source,lifecycle=false) {
  const starts=source.match(/\bcontext\d*\.once\(\(\) => start\(context\d*\.api\)\);/g)??[];
  assert.equal(starts.length,1,'WIZARD_FIXTURE_BOOTSTRAP_CHANGED');
  const name=starts[0].split('.')[0];
  const hook=name+'.once(() => start('+name+'.api));';
  const registration=['module.exports = function('+name+') {','  initializePrivateCollectionActivation('+name+');',
    '  '+hook,'  return true;','};','module.exports.start = start;'].join('\n');
  assert.ok(['context','context2'].includes(name) && source.includes(registration),'WIZARD_FIXTURE_BOOTSTRAP_CHANGED');
  return source.replace(hook,lifecycle
    ? 'module.exports.fixtureStart = (port, options) => start('+name+'.api, port, options);'
    : '/* Paired fixture calls the same exported start on port 3702. */');
}

// The curated mod list has no total count or pagination token. At the limit,
// equality of before/after slices cannot prove preservation of the inventory.
export const ORDINARY_MOD_LIMIT = 500;

// Neither the paired nor the stopped-host contract permits skipping its
// ordinary reads. Synthetic tracked archives have an exclusive contract.
export function isolatedFixtureMode(args) {
  const probes = ['--cleanup-batch-probe', '--tracked-zip-probe', '--tracked-rar5-probe', '--tracked-batch-probe',
    '--tracked-remainder-probe', '--owner-switch-probe', '--tracked-switch-probe']
    .filter(key => args.includes(key));
  if (!args.includes('--isolated-only') && !probes.length) return false;
  if (probes.length !== 1 || probes[0]==='--cleanup-batch-probe' && args.includes('--with-existing-mod')) throw Error('ISOLATED_FIXTURE_OPTIONS');
  const switches = new Set(['--run', '--isolated-only', probes[0], '--mcp-local-archive', '--with-existing-mod']);
  const values = new Set(['--host-version', '--vortex-exe-sha256', '--support-extension', '--support-index-sha256']);
  const seen = new Map();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key) || !switches.has(key) && !values.has(key)) throw Error('ISOLATED_FIXTURE_OPTIONS');
    const value = switches.has(key) ? true : args[++i];
    if (!value || value !== true && value.startsWith('--')) throw Error('ISOLATED_FIXTURE_OPTIONS');
    seen.set(key, value);
  }
  if (args[0] !== '--run' || seen.get('--host-version') !== '2.12.0'
      || [...switches, ...values].some(key => key !== '--with-existing-mod' && !seen.has(key)))
    throw Error('ISOLATED_FIXTURE_OPTIONS');
  return true;
}

export function assertIsolatedSupportCopy(support) {
  // Refuse an ordinary user plugin path before inspecting anything there.
  const file = support.replaceAll('\\', '/');
  if (!/^[a-z]:\/(?:[^/]+\/)*local-state\/vortex-agent-native-fixture\/native_\d{17}\/userdata\/plugins\/Cyberpunk 2077 Support for Vortex [^/]+$/i.test(file)
      || /\/\.{1,2}\//.test(file)) throw Error('ISOLATED_FIXTURE_SUPPORT_COPY_REQUIRED');
}

export function isolatedHostSnapshot(config, census, pin = pinOrdinaryFile) {
  const executable = pin(config.exe, 256 * 1024 * 1024);
  const appAsar = pin(path.join(path.dirname(config.exe), 'resources/app.asar'), 512 * 1024 * 1024);
  if (executable.sha256 !== config.expectedExe || appAsar.sha256 !== config.expectedAsar)
    throw Error('ISOLATED_FIXTURE_HOST_CHANGED');
  return { mode: 'isolated-only', executable, appAsar, processes: census(true).sort((a, b) => a.pid - b.pid) };
}

export function isolatedEnvironment(root, env) {
  const inherited = Object.fromEntries(Object.entries(env).filter(([key]) =>
    /^(?:SystemRoot|windir|ComSpec|OS|Path|PATHEXT|ProgramFiles(?:\(x86\))?|ProgramW6432|SystemDrive|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(key)));
  const home = path.join(root, 'home'), appData = path.join(root, 'appdata'), temp = path.join(root, 'temp');
  return { ...inherited, NEXUS_RUNTIME_WORKSPACE: root, NEXUS_WORKSPACE: root, USERPROFILE: home, HOME: home,
    HOMEDRIVE: path.parse(home).root.slice(0, -1), HOMEPATH: home.slice(2),
    VORTEX_E2E: '1', VORTEX_E2E_HEADLESS: '1', VORTEX_ENABLE_LOGGING: '1', VORTEX_AGENT_NATIVE_FIXTURE: root,
    ELECTRON_USERDATA: path.join(root, 'early-userdata'), ELECTRON_APPDATA: appData, APPDATA: appData,
    LOCALAPPDATA: path.join(root, 'localappdata'), TEMP: temp, TMP: temp, ProgramData: path.join(root, 'programdata') };
}

function verifyFixtureZip(bytes) {
  const zip = ownZip.inspectOwnZip(bytes);
  assert.equal(zip.payloadFiles, 35);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 10), 35);
  let cursor = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < 35; i++) {
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50);
    assert.equal(bytes[cursor + 5], 0, 'FAT host');
    assert.equal(bytes.readUInt16LE(cursor + 10), 8, 'Deflate member');
    assert.equal(bytes.readUInt32LE(cursor + 38), 0x01a40000, '0644 attributes');
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  assert.equal(cursor, end);
  return zip.payload;
}

// Only this fixture: small one-byte vints, ordinary stored Windows files
// and CRCs for every header and member. No native decoder or installer data.
function verifyFixtureRar5(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '526172211a070100', 'RAR5 signature');
  let cursor = 8;
  const header = () => {
    const expected = bytes.readUInt32LE(cursor), size = bytes[cursor + 4];
    assert.ok(size > 0 && size < 128 && cursor + 5 + size <= bytes.length, 'RAR5 header length');
    const data = bytes.subarray(cursor + 4, cursor + 5 + size);
    assert.equal(crc32(data), expected, 'RAR5 header CRC');
    cursor += 5 + size;
    return data.subarray(1);
  };
  assert.deepEqual([...header()], [1, 0, 0]);
  const payload = Object.create(null);
  for (let i = 0; i < 35; i++) {
    const item = header(), size = item[2];
    assert.ok(size > 0 && size < 128 && cursor + size <= bytes.length);
    assert.deepEqual([...item.subarray(0, 6)], [2, 2, size, 4, size, 32]);
    assert.deepEqual([...item.subarray(10, 13)], [0, 0, item.length - 13]);
    const file = item.subarray(13).toString('utf8');
    assert.ok(!Object.hasOwn(payload, file), 'RAR5 duplicate member');
    const data = bytes.subarray(cursor, cursor + size);
    assert.equal(crc32(data), item.readUInt32LE(6), 'RAR5 member CRC');
    payload[file] = crypto.createHash('sha256').update(data).digest('hex');
    cursor += size;
  }
  assert.deepEqual([...header()], [5, 0, 0]);
  assert.equal(cursor, bytes.length, 'RAR5 trailing bytes');
  return payload;
}

// Check the actual archive after shutdown, independently of the installer's
// manifest and its choice to exclude the root document.
export function verifyTrackedFixtureDisk(input) {
  if (input.trackedBatchProbe || input.trackedRemainderProbe)
    return [verifyTrackedTree(input, false), verifyTrackedTree(input, true)];
  return verifyTrackedTree(input, !!input.trackedRar5Probe);
}
function verifyTrackedTree(input, rar5, restore = false) {
  const tweaks = (restore || input.trackedBatchProbe || input.trackedRemainderProbe) && rar5;
  const modId = tweaks ? 'Fixture Tweaks-990003-1-0' : 'Fixture Scripts-990001-1-0';
  const archive = path.join(input.downloads, modId + (rar5 ? '.rar' : '.zip'));
  const pin = pinOrdinaryFile(archive, 1024 * 1024);
  const bytes = fs.readFileSync(archive);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pin.sha256);
  const payload = rar5 ? verifyFixtureRar5(bytes) : verifyFixtureZip(bytes);
  // Stock can remove its last deployment manifest on purge. No deployed
  // scripts or document may remain in either representation of an empty game.
  const manifest = path.join(input.game, 'vortex.deployment.json');
  if (!restore && fs.lstatSync(manifest, {throwIfNoEntry:false})) {
    pinOrdinaryFile(manifest, 1024 * 1024);
    assert.deepEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')).files, []);
  }
  const digest = data => crypto.createHash('sha256').update(data).digest('hex');
  const document = tweaks ? 'LICENSE.txt' : 'ReadMe.txt';
  assert.equal(payload[document], digest(tweaks ? 'Synthetic archive-only license\n' : 'Synthetic archive-only document\n'));
  const absent = name => assert.equal(fs.lstatSync(path.join(input.game, name), {throwIfNoEntry:false}), undefined);
  absent(document);
  let folder = path.join(input.stage, modId);
  const parts = tweaks ? ['r6', 'tweaks', 'McpBatch'] : ['r6', 'scripts', 'McpFixture'];
  for (const part of parts) {
    assert.ok(fs.lstatSync(folder).isDirectory());
    assert.deepEqual(fs.readdirSync(folder), [part]);
    folder = path.join(folder, part);
  }
  assert.ok(fs.lstatSync(folder).isDirectory());
  const files = Array.from({length: 34}, (_, i) => 'file' + i + (tweaks ? '.yaml' : '.reds'));
  assert.deepEqual(fs.readdirSync(folder).sort(), [...files].sort());
  for (const [i, file] of files.entries()) {
    const relative = [...parts, file].join('/');
    assert.equal(payload[relative], digest((tweaks ? '# synthetic batch member ' : '// synthetic fixture member ') + i + '\n'));
    assert.equal(pinOrdinaryFile(path.join(folder, file), 1024).sha256, payload[relative]);
    // A combined switch restores exactly file0 of each previous version.
    // Its bytes and hardlink to the prior owner are checked independently below.
    if (!restore || i !== 0) absent(relative);
  }
  return { modId, sha256: pin.sha256, bytes: bytes.length };
}

export function verifyTrackedBatch(input, health, intent, result, observed) {
  assert.equal(input.trackedBatchProbe,true);
  assert.ok(!input.trackedRemainderProbe);
  verifyTrackedPair(input,health,intent,result,observed);
}

export function verifyTrackedRemainder(input,health,event) {
  assert.equal(input.trackedRemainderProbe,true);
  assert.ok(!input.trackedBatchProbe);
  const phase=name=>event('tracked-remainder-'+name);
  verifyTrackedPair(input,health,phase('intent'),phase('result').result,phase('disabled'),{
    stopped:phase('stopped'),reviewed:phase('reviewed'),preflight:phase('preflight')});
}

// Independently reconstruct the link from the stopped journal and both
// original adapter records. Only the canonical plan encoding has a newline.
function verifyRemainderLink(split,parent,attempt,completion) {
  const {plan,planId,events}=parent, {review,rarReview}=split.reviewed;
  const canonical=value=>Array.isArray(value)?value.map(canonical):value && typeof value==='object'
    ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
  const digest=(value,end='')=>crypto.createHash('sha256').update(JSON.stringify(canonical(value))+end).digest('hex');
  const evidenceSHA256=digest(['tracked-remainder/1',planId,events,[[attempt,completion]]]);
  const step=plan.steps[1],stateSHA256=completion.stateSHA256;
  const expected={version:2,context:plan.context,initialStateSHA256:stateSHA256,steps:[step],deploy:null,
    remainingOf:{planId,evidenceSHA256}};
  assert.equal(planId,digest(plan,'\n'));
  assert.deepEqual(review.plan,expected);
  assert.equal(review.remainingPlanId,digest(expected,'\n'));
  assert.equal(rarReview.stateSHA256,stateSHA256);
  for(const key of ['modId','downloadId','nexusModId','nexusFileId','sourceSHA256','archiveGenerationSHA256'])
    assert.equal(rarReview[key],step[key],key);
  assert.match(rarReview.reviewSHA256,/^[a-f0-9]{64}$/);
  for(const [key,value] of Object.entries({archiveFiles:35,payloadFilesVerified:34,documentFiles:1,nativeEffects:false,
    archiveCRCVerified:true,archiveSha256Verified:true,archiveOnlyDocuments:true,conflictsChecked:true,
    unclaimedAcrossGames:true})) assert.equal(rarReview[key],value,key);
}

function readPinnedRecord(file,limit) {
  const pin=pinOrdinaryFile(file,limit),bytes=fs.readFileSync(file);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),pin.sha256);
  return parseStrictJSON(bytes);
}

// Read each immutable journal from disk and bind the actual request arguments
// to the preceding completion, whether the two steps share a journal or not.
function verifyTrackedPair(input,health,intent,result,observed,split,restoredPair) {
  const {root,runId,adapterReceipts}=input, {plan,planId}=intent;
  assert.equal(plan.version,2); assert.equal(plan.deploy,null); assert.equal(plan.steps.length,2);
  assert.ok(!Object.hasOwn(plan,'remainingOf'));
  assert.equal(canonicalPlanId(plan),planId);
  assert.equal(plan.context.gameId,'cyberpunk2077'); assert.equal(plan.context.profileId,'native-agent-fixture');
  for (const [key,expected] of Object.entries(plan.context)) assert.deepEqual(health[key],expected);
  const journalRoot=path.join(root,'batch-journals');
  const journal=createPlanJournal({root:journalRoot}),parent=journal.read(planId);
  assert.deepEqual(parent.plan,plan);
  if(split) {
    const {stopped,reviewed:{review},preflight:{preflight}}=split;
    assert.equal(parent.state,'stopped'); assert.equal(parent.terminal.code,'PLAN_CANCELLED');
    assert.equal(parent.observed,1); assert.equal(parent.pending,null);
    assert.deepEqual(parent.events.map(e=>e.kind),['intent','observed','terminal']);
    assert.deepEqual(parent.events,stopped.events);
    assert.equal(stopped.result.status,'stopped'); assert.equal(stopped.result.code,'PLAN_CANCELLED');
    assert.equal(stopped.result.planId,planId); assert.equal(stopped.result.completed.length,1);
    assert.equal(stopped.result.diskDeploymentVerified,false);
    assert.equal(stopped.protectedSHA256,intent.protectedSHA256);
    assert.equal(review.status,'review_required'); assert.equal(review.planId,planId);
    for (const key of ['applied','nativeEffects','diskDeploymentVerified','retryAllowed','resumeSupported','snapshotAtomic'])
      assert.equal(review[key],false,key);
    assert.equal(review.completedCount,1); assert.equal(review.remainingCount,1);
    assert.equal(review.remainingPlanId,canonicalPlanId(review.plan)); assert.notEqual(review.remainingPlanId,planId);
    assert.equal(preflight.status,'ready'); assert.equal(preflight.operationCount,1);
    assert.equal(preflight.planId,review.remainingPlanId);
    assert.equal(preflight.applied,false); assert.equal(preflight.nativeEffects,false);
    assert.equal(split.preflight.protectedSHA256,intent.protectedSHA256);
    assert.equal(observed.parentDuplicateCode,'PLAN_JOURNAL_EXISTS_HOLD');
  }
  const lastId=split?split.reviewed.review.remainingPlanId:planId,count=split?1:2;
  const final=split?journal.read(lastId):parent;
  const expectedFiles=[planId];
  if(split) {
    const lock='remaining-'+planId+'.json',stat=fs.lstatSync(journalRoot,{bigint:true});
    assert.equal(journal.remainingId(planId),lastId);
    assert.deepEqual(final.events[0].reviewedCounts,{payloadFilesVerified:34,documentFiles:1});
    assert.deepEqual(readPinnedRecord(path.join(journalRoot,lock),4096),
      {schema:'mod-plan-child/1',parentId:planId,planId:lastId,rootId:stat.dev+':'+stat.ino});
    expectedFiles.push(lock,lastId);
  }
  assert.deepEqual(fs.readdirSync(journalRoot).sort(),expectedFiles.sort());
  assert.equal(final.state,'completed'); assert.equal(final.observed,count); assert.equal(final.pending,null);
  assert.equal(final.events.length,2*count+1); assert.deepEqual(final.events,observed.events);
  assert.deepEqual(final.plan,split?split.reviewed.review.plan:plan);
  assert.equal(result.status,'completed'); assert.equal(result.planId,lastId);
  assert.equal(result.diskDeploymentVerified,false); assert.equal(result.completed.length,count);
  assert.match(intent.protectedSHA256,/^[a-f0-9]{64}$/); assert.equal(observed.protectedSHA256,intent.protectedSHA256);
  for (const [key,value] of Object.entries({imports:0,deploys:0,disabled:2,stagedFiles:68,documentFiles:2,
    duplicateCode:'PLAN_JOURNAL_EXISTS_HOLD',replayCalls:0})) assert.equal(observed[key],value,key);
  assert.equal(intent.archives.length,2);
  assert.deepEqual(observed.writes,plan.steps.map(({operation,requestId})=>({operation,requestId})));
  assert.deepEqual(observed.dispatches,plan.steps.map(({modId,downloadId})=>({game:'cyberpunk2077',id:downloadId,owner:modId})));
  const files=[],read=name=>{
    files.push(name);
    return readPinnedRecord(path.join(adapterReceipts,name),1024*1024);
  };
  let state=plan.initialStateSHA256, last=0;
  for (const [i,archive] of (restoredPair?.archives??verifyTrackedFixtureDisk(input)).entries()) {
    const stored=i===0?parent:final,index=split?0:i;
    const outcome=split && i===0?split.stopped.result:result;
    const suffix=i?'rar5':'zip', operation='install_tracked_nexus_'+suffix, requestId=runId+'_batch_'+suffix;
    const file=path.join(input.downloads,archive.modId+(i?'.rar':'.zip'));
    const stat=fs.lstatSync(file,{bigint:true});
    assert.deepEqual(intent.archives[i],{path:file,filesystemId:stat.dev+':'+stat.ino,links:1,
      size:archive.bytes,sha256:archive.sha256});
    const {sourceSHA256,downloadId,modId,nexusModId,nexusFileId,size,sha256}=plan.steps[i];
    assert.equal(plan.steps[i].operation,operation); assert.equal(plan.steps[i].requestId,requestId);
    assert.equal(nexusModId,i?990003:990001); assert.equal(nexusFileId,nexusModId+1);
    assert.equal(modId,archive.modId); assert.equal(size,archive.bytes); assert.equal(sha256,archive.sha256);
    const reviewSHA256=crypto.createHash('sha256')
      .update(JSON.stringify(['tracked-archive-review/2',operation,sourceSHA256,state])).digest('hex');
    const args={...plan.context,requestId,downloadId,modId,nexusModId,nexusFileId,size,sha256,reviewSHA256};
    const attempt=read(requestId+'.attempt.json'), completion=read(requestId+'.completion.json');
    assert.ok(receipts.validAttempt(attempt) && receipts.validCompletion(completion,attempt),operation);
    assert.equal(attempt.operation,operation);
    assert.deepEqual(attempt.parameters,args); assert.deepEqual(stored.events[2*index].args,args);
    assert.ok(Date.parse(attempt.at)>=last); last=Date.parse(completion.at);
    if(restoredPair) {
      assert.ok(fixtureMs(intent.at)<=Date.parse(attempt.at));
      assert.ok(last<=fixtureMs(restoredPair.finished));
    }
    assert.equal(completion.payloadFilesVerified,34); assert.equal(completion.documentFiles,1);
    assert.equal(completion.enabled,false); assert.equal(completion.reviewSHA256,reviewSHA256);
    const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
    assert.equal(completion.archiveGenerationSHA256,crypto.createHash('sha256').update(stamp).digest('hex'));
    assert.equal(plan.steps[i].archiveGenerationSHA256,completion.archiveGenerationSHA256);
    state=completion.stateSHA256;
    assert.equal(stored.events[2*index+1].stateSHA256,state);
    if(split && i===0)verifyRemainderLink(split,parent,attempt,completion);
    assert.deepEqual(outcome.completed[index],{operation,requestId,adapterReceiptVerified:true,modId,downloadId,
      installedRecordVerified:true,enabled:false,archiveSha256Verified:true,payloadFilesVerified:34,documentFiles:1,
      stateSHA256:state});
  }
  assert.deepEqual(fs.readdirSync(adapterReceipts).filter(name=>name.startsWith(runId+'_batch_')).sort(),files.sort());
  return {state,last};
}

function fixtureMs(at) {
  const ms=Date.parse(at);
  assert.ok(Number.isFinite(ms) && new Date(ms).toISOString()===at,'fixture UTC');
  return ms;
}

// Bind the two installs to both switch targets without comparing different
// state projections. Reconstruct the expected staging rows from fixed fixture
// paths and the two actual archives, never from a path in a receipt.
function trackedSwitchTargets(input,health,event,readFile) {
  const intent=event('tracked-batch-intent'),installed=event('tracked-switch-installed');
  const controls=event('tracked-switch-controls'), {root,stage,game,downloads}=input;
  const pair=[false,true].map(rar=>verifyTrackedTree(input,rar,true));
  const {state,last}=verifyTrackedPair(input,health,intent,event('tracked-batch-result').result,
    event('tracked-batch-disabled'),undefined,{archives:pair,finished:event('tracked-batch-result').at});
  assert.equal(installed.stateSHA256,state);
  assert.deepEqual(controls.owners,installed.owners);
  const rollback=event('independent-rollback-proof');
  const empty=rollback.emptyManifest;
  if(empty===null)assert.deepEqual(rollback.manifest,{files:[],manifestAbsent:true});
  else {
    assert.equal(empty.path,path.join(game,'vortex.deployment.json'));
    assert.deepEqual(parseStrictJSON(Buffer.from(empty.text)),rollback.manifest);
  }
  assert.deepEqual(event('tracked-switch-start').manifest,empty);
  assert.deepEqual(controls.manifest,empty);
  assert.deepEqual(installed.manifest,empty);
  assert.equal(controls.stateSHA256,state);
  assert.equal(installed.owners.length,2);
  assert.deepEqual(controls.priorIds,['fixture-script-previous','fixture-tweak-previous']);
  assert.equal(controls.devId,'fixture-preserved-dev');
  const targets=pair.map(({modId},i)=>{
    const step=intent.plan.steps[i],{downloadId,nexusModId,nexusFileId,size,sha256}=step;
    const name=modId+(i?'.rar':'.zip');
    const archive=readFile(path.join(downloads,name));
    assert.equal(archive.pin.sha256,sha256);
    assert.equal(readFile(path.join(root,'inbox',name)).pin.sha256,sha256);
    const payload=i?verifyFixtureRar5(archive.data):verifyFixtureZip(archive.data);
    const files=Array.from({length:34},(_,n)=>{
      const rel=i?'r6/tweaks/McpBatch/file'+n+'.yaml':'r6/scripts/McpFixture/file'+n+'.reds';
      const staged=readFile(path.join(stage,modId,rel)).pin;
      assert.equal(staged.sha256,payload[rel]);
      return {modId,downloadId,target:path.join(game,rel),archive:archive.pin,staged};
    });
    assert.deepEqual(installed.owners[i],{modId,downloadId,nexusModId,nexusFileId,size,sha256,
      archive:archive.pin,files:files.map(row=>row.staged)});
    return files;
  });
  return {targets,last,empty};
}

const shaText=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function verifySwitchManifest(frame,context) {
  const identity=frame.manifest.filesystemId;
  assert.ok(typeof identity==='string' && /^(?:0|[1-9]\d*):[1-9]\d*$/.test(identity));
  assert.ok(!Object.values(context.filesystemIds).includes(identity)
    && !frame.rows.some(row=>[row.staged,row.archive,row.game].some(pin=>pin?.filesystemId===identity)));
  assert.equal(typeof frame.manifestText,'string');
  assert.equal(shaText(frame.manifestText),frame.manifest.sha256);
  assert.equal(Buffer.byteLength(frame.manifestText),frame.manifest.size);
  assert.equal(frame.manifest.links,1);
  const model=parseStrictJSON(Buffer.from(frame.manifestText));
  assert.equal(model.gameId,context.gameId);
  assert.equal(model.deploymentMethod,'hardlink_activator');
  assert.equal(path.relative(context.gamePath,model.targetPath),'');
  assert.equal(path.relative(context.stagingPath,model.stagingPath),'');
  assert.ok(model.files.every(row=>row.target===undefined || row.target===''));
  const entries=model.files.map(row=>[row.source,row.relPath.replaceAll('\\','/')]);
  const expected=frame.rows.filter(row=>row.game)
    .map(row=>[row.modId,path.relative(context.gamePath,row.game.path).replaceAll('\\','/')]);
  assert.deepEqual(entries.sort(),expected.sort());
}

// Read the actual closed fixture files and plan journals. The transient
// forward deployment evidence must reference the very same staged identities
// as the final reverse deployment, including the unchanged DEV hardlink.
export function verifyOwnerSwitch(input,health,event) {
  const combined=input.trackedSwitchProbe===true;
  assert.equal(Number(combined)+Number(input.ownerSwitchProbe===true),1);
  const {root,runId,adapterReceipts,stage,game,downloads}=input;
  const context=Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds']
    .map(key=>[key,health[key]]));
  assert.equal(context.gameId,'cyberpunk2077'); assert.equal(context.profileId,'native-agent-fixture');
  for(const [key,p] of [['gamePath',game],['stagingPath',stage],['downloadPath',downloads]])
    assert.equal(path.resolve(context[key]).toLowerCase(),path.resolve(p).toLowerCase());
  const digest=data=>crypto.createHash('sha256').update(data).digest('hex');
  const readFile=(file,links=1)=>{
    ordinaryParentPins(file);
    const stat=fs.lstatSync(file,{bigint:true});
    realOrdinaryPath(file,stat);
    assert.ok(stat.isFile() && stat.size>0n && stat.size<1024n*1024n && stat.nlink===BigInt(links));
    const data=fs.readFileSync(file);
    assert.equal(fileGeneration(fs.lstatSync(file,{bigint:true})),fileGeneration(stat));
    return {data,pin:{path:file,size:data.length,sha256:digest(data),filesystemId:stat.dev+':'+stat.ino,links}};
  };
  const manifest=readFile(path.join(game,'vortex.deployment.json')), model=JSON.parse(manifest.data);
  assert.equal(model.gameId,context.gameId);
  assert.equal(model.deploymentMethod,'hardlink_activator'); assert.equal(model.files.length,combined?3:2);
  assert.equal(path.relative(stage,model.stagingPath),''); assert.equal(path.relative(game,model.targetPath),'');
  const joined=combined?trackedSwitchTargets(input,health,event,readFile):null;
  const dev='fixture-preserved-dev';
  const base=event('owner-switch-baseline');
  assert.match(base.protectedSHA256,/^[a-f0-9]{64}$/);
  const priors=combined?['fixture-script-previous','fixture-tweak-previous']:['fixture-legacy-alpha'];
  const candidates=combined?joined.targets.map(group=>group[0].modId):['fixture-candidate-beta'];
  const active=new Set([...priors,dev]);
  const inactive=Object.fromEntries([...active,...candidates].map(id=>[id,{enabled:priors.includes(id)}]));
  const control=(modId,rel,body,index)=>{
    const {downloadId}=base.rows[index];
    assert.match(downloadId,/^[A-Za-z0-9_-]{1,128}$/);
    const file=modId+'.zip', archive=readFile(path.join(downloads,file));
    assert.equal(readFile(path.join(root,'inbox',file)).pin.sha256,archive.pin.sha256);
    const zip=ownZip.inspectOwnZip(archive.data);
    assert.equal(zip.payloadFiles,1); assert.equal(zip.payload[rel],digest(body));
    let folder=path.join(stage,modId);
    for(const part of rel.split('/')) {
      assert.ok(fs.lstatSync(folder).isDirectory());
      assert.deepEqual(fs.readdirSync(folder),[part]);
      folder=path.join(folder,part);
    }
    const staged=readFile(folder,active.has(modId)?2:1).pin;
    assert.equal(staged.sha256,digest(body));
    const target=path.join(game,rel);
    if(active.has(modId)) {
      assert.deepEqual(readFile(target,2).pin,{...staged,path:target});
      assert.ok(model.files.some(row=>row.source===modId && row.relPath.replaceAll('\\','/')===rel));
    }
    return {modId,downloadId,target,archive:archive.pin,staged};
  };
  const shared='r6/scripts/FixtureSwitch/owner.reds';
  const owners=combined?[
    control(priors[0],'r6/scripts/McpFixture/file0.reds','// previous script\n',0),...joined.targets[0],
    control(priors[1],'r6/tweaks/McpBatch/file0.yaml','# previous tweak\n',35),...joined.targets[1],
  ]:[control(priors[0],shared,'// synthetic owner one\n',0),control(candidates[0],shared,'// synthetic owner two\n',1)];
  owners.push(control(dev,'r6/scripts/FixtureDev/keep.reds','// synthetic local DEV\n',owners.length));
  const uniqueOwners=combined?5:3;
  assert.equal(new Set(owners.map(row=>row.downloadId)).size,uniqueOwners);
  assert.equal(new Set(owners.map(row=>row.archive.filesystemId)).size,uniqueOwners);
  assert.equal(new Set(owners.flatMap(row=>[row.archive.filesystemId,row.staged.filesystemId])).size,uniqueOwners+owners.length);
  // At the controls checkpoint every archive and staged file already exists,
  // but no owner is deployed. An empty manifest cannot share any of their IDs.
  if(joined?.empty)verifySwitchManifest({rows:owners,manifest:joined.empty,manifestText:joined.empty.text},context);
  const checkFrame=(frame,enabled,deployed)=>{
    assert.ok(frame.toolTimestamp===null || Number.isSafeInteger(frame.toolTimestamp));
    assert.equal(frame.protectedSHA256,base.protectedSHA256);
    assert.equal(frame.manifest.path,manifest.pin.path); assert.match(frame.manifest.sha256,/^[a-f0-9]{64}$/);
    assert.deepEqual(frame.rows,owners.map(({modId,downloadId,target,archive,staged})=>{
      const linked=deployed.includes(modId) || modId===dev;
      return {modId,downloadId,enabled:enabled.includes(modId) || modId===dev,archive,
        staged:{...staged,links:linked?2:1},game:linked?{...staged,path:target,links:2}:null};
    }));
    if(combined) {
      assert.deepEqual(frame.inactive,inactive);
      verifySwitchManifest(frame,context);
    }
  };
  checkFrame(base,priors,priors);
  const journalRoot=path.join(root,'switch-journals'),journal=createPlanJournal({root:journalRoot});
  const journalIds=[], receiptFiles=[], prefix=runId+'_switch_';
  let last=joined?.last??0;
  const operation=(name,args,start,end)=>{
    const get=kind=>{
      const file=args.requestId+'.'+kind+'.json';
      receiptFiles.push(file);
      return JSON.parse(readFile(path.join(adapterReceipts,file)).data);
    };
    const attempt=get('attempt'), completion=get('completion');
    assert.ok(receipts.validAttempt(attempt) && receipts.validCompletion(completion,attempt),args.requestId);
    assert.equal(attempt.operation,name); assert.deepEqual(attempt.parameters,{...context,...args});
    assert.ok(Date.parse(attempt.at)>=last); last=Date.parse(completion.at);
    if(combined)assert.ok(fixtureMs(start.at)<=Date.parse(attempt.at) && last<=fixtureMs(end.at),args.requestId);
    return completion;
  };
  const setup=combined?event('tracked-switch-controls'):null;
  operation('set_mods_enabled',{requestId:prefix+'setup',modIds:[...priors,dev],enabled:true},setup,base);
  operation('deploy_mods',{requestId:prefix+'baseline'},setup,base);
  let previous=base,switchedState;
  for(const [direction,prior,next] of [['forward',priors,candidates],['reverse',candidates,priors]]) {
    const get=phase=>event('owner-switch-'+direction+'-'+phase);
    const {proposed,planId,start}=get('intent'),{result}=get('result');
    const {inspection,events,writes,flags,deployEvents}=get('flags'),after=get('deployed');
    const {plan,stateSHA256,lifecycleSHA256,deploymentManifestSHA256:manifestSHA256,switchFilesSHA256:filesSHA256}=proposed;
    const requestPrefix=prefix+(direction==='forward'?'forward':'forward-undo');
    const pairs=prior.map((priorId,i)=>({priorId,nextId:next[i]}));
    if(direction==='reverse')assert.equal(stateSHA256,switchedState);
    assert.equal(proposed.nativeEffects,false); assert.equal(proposed.status,'review_required');
    checkFrame(start,prior,prior); checkFrame(flags,next,prior); checkFrame(after,next,next);
    assert.equal(deployEvents,0); assert.deepEqual(start.manifest,previous.manifest);
    assert.deepEqual(flags.manifest,start.manifest); assert.equal(manifestSHA256,start.manifest.sha256);
    assert.notEqual(after.manifest.sha256,manifestSHA256);
    const switchGuard={requestPrefix,pairs,stateSHA256,lifecycleSHA256,manifestSHA256,filesSHA256};
    const steps=[false,true].map(enabled=>({operation:'set_mods_enabled',enabled,switchGuard,
      requestId:requestPrefix+(enabled?'-enable':'-disable'),modIds:enabled?next:prior}));
    assert.deepEqual(plan,{version:1,context,steps,deploy:null}); assert.equal(canonicalPlanId(plan),planId);
    const stored=journal.read(planId);
    journalIds.push(planId);
    assert.equal(stored.state,'completed'); assert.equal(stored.observed,2); assert.equal(stored.pending,null);
    assert.equal(stored.events.length,5); assert.deepEqual(stored.events,events); assert.deepEqual(stored.plan,plan);
    assert.equal(result.status,'completed'); assert.equal(result.planId,planId);
    assert.equal(result.completed.length,2); assert.equal(result.diskDeploymentVerified,false);
    assert.equal(inspection.status,'completed'); assert.equal(inspection.planId,planId);
    assert.equal(inspection.journalAdvanced,false); assert.equal(inspection.journalState,'completed');
    assert.equal(inspection.steps.length,2); assert.equal(inspection.retryAllowed,false);
    assert.equal(writes.length,2);
    for(const [index,{operation:name,...args}] of steps.entries()) {
      const completed=operation(name,args,get('intent'),get('result'));
      assert.equal(completed.enabledFlagsVerified,true); assert.match(completed.stateSHA256,/^[a-f0-9]{64}$/);
      const previousStateSHA256=index?writes[index-1].stateSHA256:stateSHA256;
      assert.equal(completed.previousStateSHA256,previousStateSHA256);
      assert.deepEqual(stored.events[index*2].args,{...context,...args});
      assert.equal(stored.events[index*2+1].stateSHA256,completed.stateSHA256);
      if(direction==='forward' && index===1)switchedState=completed.stateSHA256;
      assert.deepEqual(writes[index],{operation:name,requestId:args.requestId,previousStateSHA256,stateSHA256:completed.stateSHA256});
      const resultStep=result.completed[index];
      assert.equal(resultStep.operation,name); assert.equal(resultStep.requestId,args.requestId);
      assert.equal(resultStep.adapterReceiptVerified,true);
      assert.deepEqual(inspection.steps[index],{index,operation:name,requestId:args.requestId,
        state:'adapter_completed',remoteChecked:true});
    }
    assert.equal(start.toolTimestamp,previous.toolTimestamp);
    assert.equal(flags.toolTimestamp,start.toolTimestamp);
    const deployId=requestPrefix+'-deploy';
    const deploy=operation('deploy_mods',{requestId:deployId},get('flags'),after);
    if(after.toolTimestamp!==start.toolTimestamp) {
      const attempt=JSON.parse(readFile(path.join(adapterReceipts,deployId+'.attempt.json')).data);
      assert.ok(Number.isSafeInteger(start.toolTimestamp) && Number.isSafeInteger(after.toolTimestamp)
        && after.toolTimestamp>start.toolTimestamp && after.toolTimestamp>=Date.parse(attempt.at)
        && after.toolTimestamp<=Date.parse(deploy.at));
    }
    previous=after;
  }
  assert.deepEqual(previous.manifest,manifest.pin);
  assert.deepEqual(fs.readdirSync(journalRoot).sort(),journalIds.sort());
  if(combined) {
    // Enumerate this entire private receipt directory. A third request with
    // an unrelated prefix is an unexpected effect, even when it succeeded.
    const add=(id,...kinds)=>receiptFiles.push(...kinds.map(kind=>runId+'_'+id+'.'+kind+'.json'));
    for(const id of ['batch_zip','batch_rar5'])add(id,'attempt','completion');
    if(input.installRoute==='mcp-local-archive') {
      for(const id of ['install','enable','deploy','disable','restore'])add(id,'attempt','completion');
      add('install','diagnostics');
      if(input.withExistingMod)add('collision','attempt','failed','diagnostics');
    }
    assert.deepEqual(fs.readdirSync(adapterReceipts).sort(),receiptFiles.sort());
    const marks=[
      ['archivePreparation','tracked-switch-start'],['batch','tracked-batch-intent'],
      ['disabledReadback','tracked-batch-result'],['fixtureControls','tracked-switch-installed'],
      ['fixtureBaseline','tracked-switch-controls'],['forwardReview','owner-switch-baseline'],
      ['forwardFlags','owner-switch-forward-intent'],['forwardDeploy','owner-switch-forward-flags'],
      ['reverseReview','owner-switch-forward-deployed'],['reverseFlags','owner-switch-reverse-intent'],
      ['reverseDeploy','owner-switch-reverse-flags'],['end','owner-switch-reverse-deployed'],
    ];
    const times=marks.map(([,phase])=>fixtureMs(event(phase).at));
    const phasesMs=Object.fromEntries(marks.slice(0,-1).map(([name],i)=>[name,times[i+1]-times[i]]));
    assert.ok(Object.values(phasesMs).every(ms=>ms>=0));
    const stagedFiles=joined.targets.reduce((n,group)=>n+group.length,0);
    return {schema:'isolated-tracked-switch/1',pairs:priors.length,stagedFiles,
      archiveFiles:stagedFiles+event('tracked-batch-disabled').documentFiles,
      deployedFiles:event('owner-switch-forward-deployed').rows.filter(row=>row.game).length,
      restoredFiles:model.files.length,totalMs:times.at(-1)-times[0],phasesMs};
  } else assert.deepEqual(fs.readdirSync(adapterReceipts).filter(name=>name.startsWith(prefix)).sort(),receiptFiles.sort());
}

// 2.12 InstallDriver skips finalization on an incomplete required round.
// Prove the round actually ended, not merely that the deploy event was absent.
export function assertPauseRound(version, modId, paused) {
  assert.ok(['2.11.0', '2.12.0'].includes(version));
  const deferred = version === '2.12.0';
  assert.equal(paused.postprocessCompleted, !deferred);
  assert.equal(paused.deploymentRequests, deferred ? 0 : 1);
  if (deferred) {
    assert.deepEqual(paused.dependencyRounds, [{ game: 'cyberpunk2077', mod: modId, recommendations: false }]);
    assert.notEqual(paused.manifestBefore, undefined);
    assert.deepEqual(paused.manifestAfter, paused.manifestBefore);
    assert.deepEqual(paused.targetAfter, paused.targetBefore);
    assert.equal(paused.pendingPayloadDeployed, false);
  }
}

export function observeFixtureTerminal(child) {
  let terminal = null;
  child.once('exit', (code, signal) => { terminal ??= { event: 'exit', code, signal }; });
  child.once('error', error => {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)
      ? error.code : 'FIXTURE_CHILD_ERROR';
    terminal ??= { event: 'error', code };
  });
  return () => terminal;
}

export function hasGracefulFixtureClose(receipt) {
  if (!Array.isArray(receipt?.events) || receipt.events.some(row => row?.phase === 'graceful-close-unavailable')) return false;
  const requests = receipt.events.filter(row => row?.phase === 'graceful-fixture-window-close-request');
  return requests.length === 1 && Number.isSafeInteger(requests[0].windowId) && requests[0].windowId > 0;
}

// A restart creates a second process tree. Walk the returned rows in linear
// time even if a child precedes its parent or its recorded root has exited.
export function remainingFixturePids(before, processes, ...roots) {
  if (!Array.isArray(processes)) return null;
  const previous = new Map(before.map(row => [row.pid,row]));
  const children = new Map(), owned = new Set(roots.filter(pid => Number.isSafeInteger(pid) && pid > 0));
  for (const row of processes) {
    const {pid,parent} = row;
    // Windows may reuse the ID of an ordinary process's long-gone parent.
    // That cannot turn a pre-existing, identical process into a new child.
    if (sameProcess(row,previous.get(pid))) continue;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(pid);
  }
  for (const pid of owned) for (const child of children.get(pid) ?? []) owned.add(child);
  return processes.filter(row => owned.has(row.pid)).map(row => row.pid);
}

function sameProcess(row,other) {
  return other !== undefined && typeof row.generation === 'string'
    && ['pid','parent','exe','type','generation'].every(key => row[key] === other[key]);
}

export function inventoryDiagnostic(error) {
  const stage = error?.inventoryStage;
  return error?.message === 'FIXTURE_PROCESS_LIST_UNVERIFIABLE' && [
    'WINDOWS_ROOT','TIMEOUT','SIGNAL','HELPER','CHANGED','ENUMERATION','EXITED','GENERATION',
    'EXECUTABLE','ROOT','SYSTEM','JSON','ENVELOPE','IDENTITY','LINEAGE',
  ].includes(stage) ? {processInventoryStage:stage} : {};
}

export function ordinaryProcessesPreserved(before, after) {
  const valid = rows => Array.isArray(rows) && rows.length > 0 && rows.length <= 65536
    && new Set(rows.map(row => row?.pid)).size === rows.length
    && rows.every(row => Number.isSafeInteger(row?.pid) && row.pid > 0
      && typeof row.generation === 'string' && /^[1-9][0-9]{14,18}$/.test(row.generation));
  if (!valid(before) || !valid(after)) return false;
  const observed = new Map(after.map(row => [row.pid, row]));
  return before.every(row => sameProcess(row,observed.get(row.pid)));
}

// The host cursor covers the original names. Bind the actual returned
// projection to it separately so the privacy filter can redact display names.
export function ordinaryModProof({gameId,profileId},{rows,total,generationSHA256}) {
  const projectionSHA256=crypto.createHash('sha256').update(JSON.stringify(
    ['list_mods',gameId,profileId,generationSHA256,total,rows])).digest('hex');
  return {total,generationSHA256,projectionSHA256};
}

export function assertOrdinaryModSnapshot(mods,health,generation) {
  if (!Array.isArray(mods) || mods.some(mod => !mod || typeof mod !== 'object'
      || Array.isArray(mod) || typeof mod.id !== 'string' || !mod.id)
      || new Set(mods.map(mod => mod.id)).size !== mods.length)
    throw Error('ORDINARY_MOD_INVENTORY_INVALID');
  if (health !== undefined && !validInventoryCapabilities(health))
    throw Error('ORDINARY_MOD_CAPABILITIES_INVALID');
  if (generation !== undefined || health?.inventoryPageVersion === 1) {
    if (health?.inventoryPageVersion !== 1 || health.gameId !== 'cyberpunk2077'
        || typeof health.profileId !== 'string' || !health.profileId || mods.length > 10000
        || generation?.total !== mods.length || typeof generation.generationSHA256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(generation.generationSHA256)
        || generation.projectionSHA256 !== ordinaryModProof(health,{
          rows:mods,total:mods.length,generationSHA256:generation.generationSHA256}).projectionSHA256)
      throw Error('ORDINARY_MOD_GENERATION_CHANGED');
  } else if (mods.length >= ORDINARY_MOD_LIMIT)
    throw Error('ORDINARY_MOD_INVENTORY_INCOMPLETE');
}


// The empty inventory is admitted explicitly by the complete native process reader.
export function stoppedOrdinaryCohort(rows, fixturePid) {
  if (!Array.isArray(rows)) return false;
  if (!rows.length) return fixturePid === undefined;
  return Number.isSafeInteger(fixturePid) && fixturePid > 0
    && rows.filter(row => row.type === '').length === 1
    && rows.some(row => row.type === '' && row.pid === fixturePid);
}

const requirePin = (condition, code) => { if (!condition) throw Error(code); };

function realOrdinaryPath(file, info) {
  requirePin(!info.isSymbolicLink() && fs.realpathSync.native(file).toLowerCase() === file.toLowerCase(),
    'STOPPED_ORDINARY_FILE_ALIAS');
}
function ordinaryParentPins(file) {
  const parents = [];
  for (let parent = path.dirname(file); ; parent = path.dirname(parent)) {
    parents.unshift(parent);
    if (parent === path.dirname(parent)) break;
  }
  return parents.map(parent => {
    const info = fs.lstatSync(parent, { bigint: true });
    realOrdinaryPath(parent, info);
    requirePin(info.isDirectory(), 'STOPPED_ORDINARY_PARENT_REFUSED');
    return `${info.dev}:${info.ino}`;
  });
}

function fileGeneration(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.nlink].join(':');
}

export function pinOrdinaryFile(file, limit) {
  ordinaryParentPins(file);
  const expected = fs.lstatSync(file, { bigint: true });
  realOrdinaryPath(file, expected);
  requirePin(expected.isFile() && expected.size > 0n && expected.size <= BigInt(limit) && expected.nlink === 1n,
    'STOPPED_ORDINARY_FILE_REFUSED');
  const fd = fs.openSync(file, 'r');
  try {
    const generation = fileGeneration(expected);
    requirePin(generation === fileGeneration(fs.fstatSync(fd, { bigint: true })), 'STOPPED_ORDINARY_FILE_CHANGED');
    const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(256 * 1024);
    for (let remaining = Number(expected.size); remaining > 0;) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null);
      requirePin(count > 0, 'STOPPED_ORDINARY_FILE_CHANGED');
      digest.update(buffer.subarray(0, count));
      remaining -= count;
    }
    requirePin(generation === fileGeneration(fs.fstatSync(fd, { bigint: true }))
      && generation === fileGeneration(fs.lstatSync(file, { bigint: true })), 'STOPPED_ORDINARY_FILE_CHANGED');
    return { file, generation, sha256: digest.digest('hex') };
  } finally { fs.closeSync(fd); }
}

export function observeOrdinaryHold(file) {
  const parentPins = ordinaryParentPins(file);
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return pinOrdinaryFile(file, 1024 * 1024);
  const currentParents = ordinaryParentPins(file);
  requirePin(parentPins.every((pin, index) => pin === currentParents[index])
    && !fs.lstatSync(file, { throwIfNoEntry: false }), 'STOPPED_ORDINARY_HOLD_CHANGED');
  return { file, present: false, parentPins };
}
