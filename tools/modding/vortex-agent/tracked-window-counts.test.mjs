import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {fixture,id,generation} from './tracked-window-fixture.mjs';
import {inspectTrackedWindowCounts,inspectTrackedWindowEvidence} from './tracked-window-counts.mjs';
import {inspectTrackedBatchLedger} from './tracked-batch-ledger.mjs';
import {ddr} from './tracked-update-fixture.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';
import {updateRequestSHA256,updateSchema} from './tracked-update-212.mjs';
import candidate from './native-patches/vortex-2.12.0/update.json' with {type:'json'};
import {releaseRulesSHA256} from './collection-release-state.cjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const cli=fileURLToPath(new URL('./tracked-window-counts.mjs',import.meta.url));

async function updateLedger(t,edit=()=>{}){
  const profileId='profile-test';
  const pkg={nexusModId:100,nexusFileId:200,version:'1.0',archiveSHA256:hash('archive'),
    archiveMD5:hash('archive').slice(0,32),archiveBytes:100,files:[{path:'r6/scripts/a.reds',bytes:7,sha256:hash('member')}]};
  const payloadText=JSON.stringify({packages:[pkg]});
  const review={schema:'tracked-single-window/1',profileId,sources:[{kind:'original',payloadText,
    packages:[{format:'rar5',downloadId:'download-original',requestId:'download-request-original',archiveFilename:'owner.rar',
      version:pkg.version,bytes:pkg.archiveBytes,md5:pkg.archiveMD5,sha256:pkg.archiveSHA256,modId:pkg.nexusModId,
      fileId:pkg.nexusFileId,manifestSHA256:hash(payloadText)}]},ddr()]};
  const {windows:[window]}=prepareTrackedUpdate(review);
  const baseline={context:{profileId},observedAtUTC:'2026-01-01T00:00:00.000Z',
    deploymentManifestSHA256:hash('manifest'),protectedStateSHA256:hash('before'),
    planned:['owner','DDR'].map(ownerId=>({ownerId,archiveGenerationSHA256:hash(ownerId)}))};
  const {rows,updateReviewSHA256,updateBaselineSHA256,patchedPayloadFile,patchedPayloadSHA256}=prepareWindowRows(window,baseline);
  const {file,pins}=await fixture(t,2,{chain:{index:0,baseline,rows,candidate:candidate.candidateAsarSHA256},
    edit(name,row){
      if(name==='LAUNCH.json')Object.assign(row,{schema:updateSchema,updateReviewSHA256,updateBaselineSHA256,
        patchedPayloadFile,patchedPayloadSHA256});
      if(row?.comparison)row.comparison.installed.forEach((item,i)=>{
        const {selection:s,collectionInstallSpec}=rows[i];
        item.recordSHA256=releaseRulesSHA256({id:s.ownerId,state:'installed',type:'',installationPath:s.ownerId,
          archiveId:s.downloadId,attributes:{source:'nexus',name:s.ownerId,version:s.version,downloadGame:'cyberpunk2077',
            fileName:s.fileName,fileMD5:s.md5,fileSize:s.size,installTime:s.installTime,
            modId:s.nexusModId,fileId:s.nexusFileId,...collectionInstallSpec}});
      });
      edit(name,row);
    }});
  const saved=join(file,'..','UPDATE-REVIEW.json');
  await fs.writeFile(saved,JSON.stringify(review,null,2)+'\n',{flag:'wx'});
  return {input:{file,...pins},saved,review,ledger:()=>inspectTrackedBatchLedger(file,pins.launchSHA256)};
}

test('update ledger observes the review generation and binds the exact strict document to a complete mixed window',async t=>{
  const {input,saved,review,ledger}=await updateLedger(t);
  const {counts,revalidate,baseline,deployment,receiptPins}=await inspectTrackedWindowEvidence(input);
  assert.deepEqual(baseline.files,deployment);
  assert.ok(receiptPins.some(([file,pin])=>file===input.file && pin===input.launchSHA256));
  assert.equal(Object.hasOwn(counts,'receiptPins'),false);
  assert.equal(counts.installedDisabled,2);
  assert.equal(counts.stagedFiles,3);
  await fs.writeFile(saved,JSON.stringify(review));
  await assert.rejects(revalidate(),/TRACKED_COUNTS_CHANGED/);
  assert.notEqual((await ledger()).report.ledgerSHA256,counts.ledgerSHA256);
  await fs.writeFile(saved,'{"profileId":"duplicate",'+JSON.stringify(review).slice(1));
  await assert.rejects(ledger());
  review.sources[0].packages[0].requestId='substituted-request';
  await fs.writeFile(saved,JSON.stringify(review));
  await assert.rejects(ledger(),/REVIEW/);
  await fs.unlink(saved);
  await assert.rejects(ledger(),/GAP/);
});

for(const [label,change] of [
  ['missing compiler root',row=>delete row.sourceRoot],
  ['batch ordinal instead of patch ordinal',row=>row.sourceRoot=join(row.sourceRoot,'..','payload-1')],
  ['different compiler task',row=>row.sourceRoot=join(row.sourceRoot,'../..','other-task','payload-0')],
  ['missing source identity',row=>delete row.sourceIdentity],
  ['invalid source identity',row=>row.sourceIdentity=id(0)],
  ['source identical to stage',row=>row.sourceIdentity=row.parentIdentity],
  ['renumbered members',row=>{
    row.files.reverse();
    row.files.forEach((f,i)=>f.sourceRelative='member-'+String(i).padStart(4,'0'));
  }],
])test('mixed ledger refuses patched custody with '+label,async t=>{
  const {ledger}=await updateLedger(t,(_,row)=>{
    if(row?.schema==='tracked-owner-custody/1' && row.ownerId==='DDR')change(row);
  });
  await assert.rejects(ledger(),/TRACKED_BATCH_PATCH_CUSTODY/);
});

for(const [label,edit] of [
  ['missing plain fingerprint',row=>delete row[0].recordSHA256],
  ['replaced plain fingerprint',row=>row[0].recordSHA256=hash('wrong owner')],
  ['replaced patched fingerprint',row=>row[1].recordSHA256=hash('wrong patch')],
])test('update counts reject two identical snapshots with '+label,async t=>{
  const {input}=await updateLedger(t,(_,row)=>{if(row?.comparison)edit(row.comparison.installed);});
  await assert.rejects(inspectTrackedWindowCounts(input),/TRACKED_COUNTS_(?:INSTALLED|FINGERPRINT)/);
});

test('legacy ledger cannot consume an update review',async t=>{
  const input=await fixture(t,1);
  await fs.writeFile(join(input.file,'..','UPDATE-REVIEW.json'),'{}',{flag:'wx'});
  await assert.rejects(inspectTrackedWindowCounts(input),/TRACKED_BATCH_(?:UNCONSUMED|UNEXPECTED)/);
});

test('update ledger refuses a newly sealed patch selection outside the reviewed recipe',async t=>{
  const {ledger}=await updateLedger(t,(name,plan)=>{
    if(name!=='LAUNCH.json')return;
    const {requestSHA256,...row}=plan.rows[1];
    row.collectionInstallSpec.fileList.reverse();
    plan.rows[1].requestSHA256=updateRequestSHA256(row,plan.updateReviewSHA256,plan.updateBaselineSHA256,
      plan.deploymentManifestSHA256);
  });
  await assert.rejects(ledger(),/TRACKED_UPDATE_REVIEW/);
});

for(const count of [1,3,8])test('all released rows counted after stock readback: '+count,async t=>{
  const input=await fixture(t,count,{patched:count===3});
  const result=await inspectTrackedWindowCounts(input);
  for(const key of ['planned','dispatched','released','installedDisabled','stagedOwners','stagedFiles'])
    assert.equal(result[key],count,key);
  for(const key of ['nativeEffects','settlementAllowed','retryAllowed'])assert.equal(result[key],false,key);
  assert.deepEqual(result.durationsMs,{stockClose:2000,stockClosedToWindowIntent:8000,
    windowIntentToCandidateCloseIntent:50000,candidateClose:2500});
  assert.doesNotMatch(JSON.stringify(result),/Owner |download-|profile-test|Synthetic|\.reds/);
});

test('read-only CLI requires all four pins and leaves the ledger unchanged',async t=>{
  const input=await fixture(t,3,{patched:true}),dir=join(input.file,'..');
  const args=Object.values(input);
  const names=await fs.readdir(dir,{recursive:true});
  const run=args=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  const result=run(args);
  assert.equal(result.status,0,result.stderr+result.stdout);
  assert.equal(JSON.parse(result.stdout).installedDisabled,3);
  assert.deepEqual(await fs.readdir(dir,{recursive:true}),names);
  for(const key of Object.keys(input).slice(1))
    await assert.rejects(inspectTrackedWindowCounts({...input,[key]:hash('wrong')}),/PIN/);
  const bad=run(args.slice(0,-1));
  assert.equal(bad.status,1);
  assert.doesNotMatch(bad.stdout+bad.stderr,/installedDisabled|Synthetic|LAUNCH\.json/);
});

test('a stale matching stock process in both receipts still predates the shutdown',async t=>{
  const input=await fixture(t,1,{edit(name,row){
    const creationCim='2025-12-31T23:59:49.000Z';
    if(name==='restore/stock-start-observed.json')Object.assign(row,{mainGeneration:generation(creationCim),mainCreationCim:creationCim});
    if(name==='restore/PERSISTED-READBACK.json')Object.assign(row.snapshot.main,{generation:generation(creationCim),creationCim});
  }});
  await assert.rejects(inspectTrackedWindowCounts(input),/TRACKED_COUNTS_/);
});

test('missing timestamp omits only dependent intervals',async t=>{
  const input=await fixture(t,1,{edit(name,row){if(name==='window-intent.json')delete row.atUTC;}});
  assert.deepEqual((await inspectTrackedWindowCounts(input)).durationsMs,{stockClose:2000,candidateClose:2500});
});

test('historical Windows timestamp and large file ID fields are read without a new identity claim',async t=>{
  const input=await fixture(t,1,{edit(name,row){
    if(name==='RESTART-CLOSE-INTENT.json')row.atUTC=row.atUTC.replace('.000Z','.0000000Z');
    if(name==='PROTECTED-DEPLOY-BASELINE.json')row.files['existing.dat'].fileIndex=2**57;
  }});
  const r=await inspectTrackedWindowCounts(input);
  assert.equal(r.durationsMs.stockClose,2000);
  assert.equal(r.status,'evidence_only');
});

for(const [name,target,edit] of [
  ['archive without hash','request',r=>delete r.archiveSHA256],
  ['archive without generation','request',r=>delete r.archiveGenerationSHA256],
  ['member without installation time','request',r=>delete r.selection.installTime],
  ['member timestamp after stock close began','request',r=>r.selection.installTime='2026-01-01T00:00:00.001Z'],
  ['substituted archive under prior request','LAUNCH.json',r=>r.rows[0].archiveSHA256=hash('other')],
  ['missing deployment identity','PROTECTED-DEPLOY-BASELINE.json',r=>delete r.files['existing.dat'].fileIndex],
  ['invalid protected path','PROTECTED-DEPLOY-BASELINE.json',r=>r.files={'../other':r.files['existing.dat']}],
  ['short dispatch','window-dispatched.json',r=>r.results.pop()],
  ['missing installed owner','both',r=>r.comparison.installed.pop()],
  ['reordered installed owners','both',r=>r.comparison.installed.reverse()],
  ['duplicate installed owner','both',r=>r.comparison.installed[2]=r.comparison.installed[1]],
  ['enabled owner','both',r=>r.comparison.installed[0].enabled=true],
  ['missing patched fingerprint','both',r=>delete r.comparison.installed[0].recordSHA256],
  ['wrong staged files','both',r=>r.staging.owners[1].files++],
  ['changed staging identity','both',r=>r.staging.owners[1].destinationIdentity=id(999)],
  ['stock generation','restore/PERSISTED-READBACK.json',r=>r.snapshot.main.generation='134410178000000000'],
  ['forced stock dispatch','RESTART-CLOSE-DISPATCH.json',r=>r.forceUsed=true],
  ['forced candidate dispatch','restore/RESTART-CLOSE-DISPATCH.json',r=>r.forceUsed=true],
  ['no dispatch proof','close-binding.json',r=>delete r.closeDispatchSHA256],
  ['bad dispatch hash','restore/close-binding.json',r=>r.closeDispatchSHA256=hash('other')],
  ['unapproved first close','ROOT-RESTART-REVIEW.json',r=>r.nativeCloseApproved=false],
  ['approval later in the same millisecond','ROOT-RESTART-REVIEW.json',r=>r.issuedAtUTC='2026-01-01T00:00:00.0000001Z'],
  ['expired return review','restore/ROOT-RESTART-REVIEW.json',r=>r.expiresAtUTC='2026-01-01T00:01:01.000Z'],
  ['unrelated lock','restore/ROOT-RESTART-REVIEW.json',r=>r.trackedOwnerOrdinaryLockSHA256=hash('other')],
  ['both lock generations claim the same file','restore/ROOT-RESTART-REVIEW.json',r=>r.trackedOwnerDialogLockGeneration='1:2:3:5'],
  ['other stock lock','restore/stock-start-observed.json',r=>r.heldDialogLockSHA256=hash('other')],
  ['missing stock executable','restore/stock-start-observed.json',r=>delete r.stockExecutable],
  ['wrong original ASAR','start-observed.json',r=>r.stockAppAsarSHA256=hash('other')],
  ['inconsistent process creation','restore/stock-start-observed.json',r=>r.mainCreationCim='2026-01-01T00:01:05.000Z'],
  ['missing stock observation','restore/stock-start-observed.json',r=>delete r.observedAtUTC],
  ['missing approval field','restore/stock-start-observed.json',r=>delete r.approved],
  ['premature persistence claim','restore/stock-start-observed.json',r=>r.persistenceVerified=true],
  ['wrong before-state in both captures','both',r=>r.comparison.beforeStateSHA256=hash('other')],
  ['wrong before process','before-native.json',r=>r.main.pid++],
  ['changed patched fingerprint','restore/PERSISTED-READBACK.json',r=>r.comparison.installed[0].recordSHA256=hash('other')],
  ['protected download drift','both',r=>r.comparison.otherDownloadsUnchanged=false],
  ['deployment changed','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.newOwnersDeployed=true],
  ['missing deployment count','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>delete r.files],
  ['zero deployment count','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.files=0],
  ['extra deployment count','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.files++],
  ['wrong deployed bytes','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.bytes++],
  ['bad deployment baseline','restore/PROTECTED-DEPLOYMENT-READBACK.json',r=>r.baselineSHA256=hash('other')],
  ['newly installed owner already deployed','PROTECTED-DEPLOY-BASELINE.json',r=>r.files['existing.dat'].owner='OWNER 1'],
  ['cross-session evidence','restore/close-binding.json',r=>r.sessionId='f'.repeat(32)],
  ['different roots in both captures','both',r=>r.snapshot.context.filesystemIds.stagingPath='763:99'],
  ['explicit strict hold','both',r=>r.comparison.strictReadbackRefused=true],
  ['reversed timestamps','window-intent.json',r=>r.atUTC='2026-01-01T00:00:01.000Z'],
])test('refuses '+name,async t=>{
  const input=await fixture(t,3,{patched:true,edit(file,row){
    if(file===target || target==='both' && ['restore/before-native.json','restore/PERSISTED-READBACK.json'].includes(file))
      edit(row);
  }});
  await assert.rejects(inspectTrackedWindowCounts(input),/^Error: TRACKED_(BATCH|COUNTS|START)_/);
});
