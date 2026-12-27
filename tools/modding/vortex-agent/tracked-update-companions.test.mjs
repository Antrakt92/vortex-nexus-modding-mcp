import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import hosts from './official-vortex-hosts.cjs';
import {patchCase} from './tracked-update-fixture.mjs';
import {assertUpdatePlan,assertUpdateTrees,unchangedTreeSHA256,updateRequestSHA256,updateSchema} from './tracked-update-212.mjs';
import {prepareTrackedUpdate,prepareWindowRows} from './tracked-update-plan.mjs';
import {inspectUpdateArchives,matchUpdateReview} from './tracked-update-materials.mjs';
import {prepareTrackedUpdateRemainder} from './tracked-update-remainder.mjs';
import {storedZip} from './stored-zip-test-fixture.mjs';
import {fixtureDirectory} from './test-fixture-directory.cjs';
import {isTrackedOwnerLaunchable,plainRenderer212} from './tracked-owner-start.mjs';
import {checkOwnerEvidencePlan} from './tracked-owner-persisted-readback.mjs';
import {updateRendererForSchema} from './tracked-update-renderers.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const file=(path,bytes=501)=>({path,bytes,sha256:hash(bytes?path:'')});
const script=file('r6/scripts/Example/Main.reds');
const sound='red4ext/plugins/AudioXL/sounds/Example/';
const audio=file(sound+'alarm.mp3'),config=file(sound+'sounds.json');
const profileId='fixture',schema='tracked-single-window/3';
const review=(...sources)=>({schema,profileId,sources});
function archive(modId){
  return {modId,fileId:modId+10000,format:'zip',sha256:hash('zip'+modId),md5:hash('md5'+modId).slice(0,32),
    version:'1.2.3',bytes:4096,archiveFilename:'Example-'+modId+'.zip',requestId:'download-'+modId,downloadId:'zip-'+modId};
}
function original(modId,files){
  const p=archive(modId);
  const payloadText=JSON.stringify({packages:[{nexusModId:modId,nexusFileId:p.fileId,archiveSHA256:p.sha256,
    archiveMD5:p.md5,version:p.version,archiveBytes:p.bytes,files}]});
  return {kind:'original',payloadText,packages:[{...p,manifestSHA256:hash(payloadText)}]};
}
function patched(){
  const other=[audio,config,file(sound+'second.mp3')];
  const fileList=[script,...other].map(f=>({path:f.path,md5:hash(f.path).slice(0,32)}));
  return patchCase(archive(7001),script,{other,fileList});
}
function launch(input){
  const {report,windows:[window]}=prepareTrackedUpdate(input);
  assert.equal(report.status,'review_required');
  assert.equal(report.registrationApproved,false);
  const draft=prepareWindowRows(window,{context:{profileId},observedAtUTC:'2026-01-02T03:04:05.000Z',
    deploymentManifestSHA256:hash('manifest'),protectedStateSHA256:hash('baseline'),
    planned:window.packages.map(p=>({ownerId:p.archiveFilename.slice(0,-4),archiveGenerationSHA256:hash(p.downloadId)}))});
  const {rows,updateReviewSHA256,updateBaselineSHA256,patchedPayloadFile,patchedPayloadSHA256}=draft;
  return {schema:updateSchema,gameId:'cyberpunk2077',appVersion:'2.12.0',profileId,approved:true,exclusiveWindow:true,
    appAsarSHA256:window.candidateAsarSHA256,exeSHA256:hosts.officialLocalInstallHost('2.12.0').provenance.vortexExeSha256,
    rows,updateReviewSHA256,updateBaselineSHA256,deploymentManifestSHA256:draft.manifestSHA256,
    ...(patchedPayloadFile?{patchedPayloadFile,patchedPayloadSHA256}:{})};
}

test('a remaining review must be re-bound to the new renderer even with identical trees',()=>{
  const input3=review(patched()), input4={...input3,schema:'tracked-single-window/4'};
  const three=launch(input3),four=launch(input4);
  assert.equal(three.rows[0].unchangedSHA256,four.rows[0].unchangedSHA256);
  assert.notEqual(three.rows[0].requestSHA256,four.rows[0].requestSHA256);
  assert.ok(isTrackedOwnerLaunchable(four));
  assert.equal(four.appAsarSHA256,updateRendererForSchema(input4.schema));
  assert.throws(()=>matchUpdateReview(four,input3),/UPDATE_REVIEW/);
  assert.throws(()=>matchUpdateReview(three,input4),/UPDATE_REVIEW/);
});

test('a script patch leaves the entire audio tree pinned to the original review',()=>{
  const input=review(patched()),plan=launch(input);
  const row=plan.rows[0];
  assert.equal(row.collectionInstallSpec.fileList.length,4);
  assert.deepEqual(row.collectionInstallSpec.patches,{[script.path]:'AABBCCDD'});
  const window=matchUpdateReview(plan,input);
  assert.equal(window.originals[0].find(f=>f.path===script.path).sha256,script.sha256);
  assert.equal(row.files.find(f=>f.path===script.path).sha256,hash('target'));
  const unchanged=[audio,file(sound+'second.mp3'),config];
  assert.equal(row.unchangedSHA256,hash(JSON.stringify(unchanged.map(f=>[f.path,f.bytes,f.sha256]))));
  assert.equal(unchangedTreeSHA256(row,[...row.files].reverse()),row.unchangedSHA256);
  assert.ok(isTrackedOwnerLaunchable(plan));
  checkOwnerEvidencePlan(plan);
  for(const change of [
    r=>r.files[0].path=sound+'renamed.mp3',r=>r.files[0].bytes++,r=>r.files[0].sha256=hash('changed'),
    r=>r.files[1].sha256=hash('config change'),r=>r.files.shift(),r=>r.files.push(file(sound+'new.mp3')),
    r=>r.collectionInstallSpec.patches[audio.path]='AABBCCDD',r=>delete r.unchangedSHA256,
  ]){
    const edited=structuredClone(row);
    change(edited);
    assert.throws(()=>assertUpdateTrees([edited]),/TRACKED_UPDATE_(UNCHANGED_TREE|AUDIO_SCOPE|MEMBER)/);
  }
  // Even a self-consistent new launch cannot replace an archived review.
  row.files[0].sha256=hash('changed');
  row.unchangedSHA256=unchangedTreeSHA256(row,row.files);
  assert.throws(()=>assertUpdatePlan(plan),/UPDATE_REQUEST/);
  const {requestSHA256,...body}=row;
  row.requestSHA256=updateRequestSHA256(body,plan.updateReviewSHA256,plan.updateBaselineSHA256,plan.deploymentManifestSHA256);
  assertUpdatePlan(plan);
  assert.throws(()=>matchUpdateReview(plan,input),/UPDATE_REVIEW/);
});

test('legacy renderers, reviews and evidence readers cannot reinterpret companion rows',()=>{
  for(const source of [patched(),original(7001,[script,audio])]){
    const input=review(source),plan=launch(input);
    for(const version of [1,2]){
      const old='tracked-single-window/'+version;
      assert.throws(()=>prepareTrackedUpdate({...input,schema:old}),/UPDATE_MEMBER/);
      const swapped={...plan,appAsarSHA256:updateRendererForSchema(old)};
      assert.equal(isTrackedOwnerLaunchable(swapped),false);
      assert.throws(()=>checkOwnerEvidencePlan(swapped),/READBACK_PLAN/);
      assert.throws(()=>matchUpdateReview(swapped,input),/UPDATE_REVIEW/);
    }
    const stripped={schema:'tracked-owner-launch/1',rows:plan.rows,
      appAsarSHA256:plainRenderer212([{format:'zip'}]).candidateAsarSHA256};
    assert.throws(()=>checkOwnerEvidencePlan(stripped),/READBACK_PLAN/);
  }
});

test('reject moving audio, a companion delta, wrong script namespace or out-of-scope archive members',()=>{
  for(const path of ['alarm.mp3',sound+'nested/ring.mp3',sound+'alarm.mp3.exe',sound+'alarm.mp3.',
    sound+'../ring.mp3',sound+'aux.mp3',sound+'alt.wav',sound+'../Example/other.mp3',
    sound.replace('Example','Other')+'ring.mp3',sound.replace('AudioXL','Audio')+'ring.mp3']){
    assert.throws(()=>prepareTrackedUpdate(review(original(7001,[script,file(path)]))),/TRACKED_/);
  }
  for(const files of [[audio],[script,{...audio,bytes:0}],[script,audio,file(sound+'Alarm.mp3')]])
    assert.throws(()=>prepareTrackedUpdate(review(original(7001,files))),/TRACKED_/);
  for(const target of [audio,config,file('r6/scripts/Other/Mod.reds')]){
    const other=[script,audio].filter(f=>f!==target);
    const input=review(patchCase(archive(7001),target,{other}));
    assert.throws(()=>prepareTrackedUpdate(input),/AUDIO_SCOPE/);
  }
  const changed=patchCase(archive(7001),script,{other:[audio]},({pkg})=>pkg.files[0].sha256=hash('wrong'));
  assert.throws(()=>prepareTrackedUpdate(review(changed)),/PATCH_MEMBER/);
});

const plugin='red4ext/plugins/';
const hints='r6/config/redsUserHints/';
const settings='r6/storages/RedscriptConfigFramework/';
const framework=(id,name,...extras)=>original(id,[file(plugin+name+'/'+name+'.dll'),
  ...extras.map(f=>typeof f==='string'?file(plugin+name+'/'+f):f)]);
const tweak=()=>framework(4197,'TweakXL','LICENSE','THIRD_PARTY_LICENSES','Data/ExtraFlats.dat','Data/InheritanceMap.dat');

test('batch-plan CLI returns the specific hold without printing the review or approving an action',()=>{
  const tool=fileURLToPath(new URL('./owner-review.mjs',import.meta.url));
  for(const [doc,code] of [
    [review(patched()),null],
    [review(original(7001,[audio])),'TRACKED_UPDATE_AUDIO_SCOPE'],
    [review(framework(4197,'TweakXL','Data/Extra.dat')),'TRACKED_UPDATE_FRAMEWORK_SCOPE'],
    [{...review(patched()),schema:'tracked-single-window/2'},'TRACKED_UPDATE_MEMBER'],
  ]){
    const input=JSON.stringify(doc);
    const result=spawnSync(process.execPath,[tool,'batch-plan',hash(input)],{input,encoding:'utf8',windowsHide:true,timeout:15000});
    assert.equal(result.status,code?1:0,result.stderr);
    assert.equal(result.stderr,'');
    const report=JSON.parse(result.stdout);
    if(code)assert.deepEqual(report,{status:'held',code});
    else{
      assert.equal(report.status,'review_required');
      assert.equal(report.nativeEffects,false);
      assert.equal(report.registrationApproved,false);
    }
  }
});

test('one review admits exact original framework layouts, empty markers and an independent patched ZIP',()=>{
  const input=review(tweak(),patched(),
    framework(4198,'ArchiveXL','LICENSE','THIRD_PARTY_LICENSES','Bundle/ArchiveXL.archive',
      'Bundle/PlayerCustomizationLashesFix.xl',file(plugin+'ArchiveXL/Bundle/PlayerCustomizationScope.xl',0),
      file(hints+'ArchiveXL.toml',0)),
    framework(7780,'Codeware','LICENSE','THIRD_PARTY_LICENSES','Data/KnownHashes.txt'),
    original(27040,[file('r6/scripts/INCF-CORE/INCF-CORE.reds'),file('archive/pc/mod/#INCF-CORE.archive'),file(hints+'INCF.toml')]),
    framework(32312,'RedFunctions','LICENSE.md','tweakdb_names.dvns',file(plugin+'RedRequire/RedRequire.dll'),
      file(plugin+'RedRequire/LICENSE.md'),file(settings+'RedFunctions.card.json'),file(settings+'RedFunctions.docs.txt')),
    framework(33442,'AudioXL','LICENSE.md','audioxl_routing.bnk',file(settings+'AudioXL.card.json'),
      file(settings+'AudioXL.docs.txt')),original(123,[file('r6/scripts/Plain.reds')]));
  const plan=launch(input);
  assert.equal(assertUpdatePlan(plan).length,1);
  assert.equal(matchUpdateReview(plan,input).rows.length,8);
  assert.equal(plan.rows.filter(r=>r.unchangedSHA256).length,7);
  assert.equal(Object.hasOwn(plan.rows.at(-1),'unchangedSHA256'),false);
  for(const row of plan.rows.filter(r=>r.unchangedSHA256 && !r.collectionInstallSpec)){
    const changed=structuredClone(row);
    changed.files.at(-1).sha256=hash('replacement');
    assert.throws(()=>assertUpdateTrees([changed]),/UNCHANGED_TREE/);
  }
});

test('a confirmed prefix preserves the remaining companion hashes, never its launch approval',()=>{
  const input=review(original(8000,[file('r6/scripts/Plain.reds')]),patched(),tweak());
  const parent=launch(input);
  for(const count of [1,2]){
    const released=parent.rows.slice(0,count).map(r=>r.selection.downloadId);
    const result=prepareTrackedUpdateRemainder(input,{released});
    assert.equal(result.status,'review_required');
    assert.equal(result.approved,false);
    assert.equal(result.retryAllowed,false);
    const child=launch(result.input);
    assert.notEqual(child.updateReviewSHA256,parent.updateReviewSHA256);
    assert.deepEqual(child.rows.map(r=>r.unchangedSHA256),parent.rows.slice(count).map(r=>r.unchangedSHA256));
    child.rows.forEach((r,i)=>assert.notEqual(r.requestSHA256,parent.rows[i+count].requestSHA256));
  }
});

test('stock decoder verifies the source tree independently of consistent review and launch hashes',
  {skip:process.platform!=='win32'||!process.env.VORTEX_TRACKED_RAR_DECODER_DIRECTORY},async t=>{
    const dir=fixtureDirectory(t,os.tmpdir(),'companion-zip-');
    const members=[script.path,audio.path,config.path].map(p=>[p,Buffer.from(p)]);
    const data=storedZip(members);
    const files=members.map(([p,b])=>file(p,b.length));
    const source=path.join(dir,archive(7001).archiveFilename);
    await fs.writeFile(source,data,{flag:'wx'});
    const stat=await fs.lstat(source,{bigint:true});
    const generation=hash([stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'));
    const inspect=expected=>{
      const doc=original(7001,expected),p=doc.packages[0];
      const payload=JSON.parse(doc.payloadText);
      p.bytes=payload.packages[0].archiveBytes=data.length;
      p.sha256=payload.packages[0].archiveSHA256=hash(data);
      p.md5=payload.packages[0].archiveMD5=createHash('md5').update(data).digest('hex');
      doc.payloadText=JSON.stringify(payload);
      p.manifestSHA256=hash(doc.payloadText);
      const {windows:[window]}=prepareTrackedUpdate(review(doc));
      return inspectUpdateArchives(window,dir,[{nexusFileId:p.fileId,nexusModId:p.modId,archiveName:p.archiveFilename,
        downloadId:p.downloadId,archiveBytes:p.bytes,archiveSHA256:p.sha256,archiveGenerationSHA256:generation}]);
    };
    const [result]=await inspect([...files].reverse());
    assert.equal(result.filesVerified,3);
    for(const edit of [list=>list[1].sha256=hash('replacement'),list=>list[1].path=sound+'other.mp3',
      list=>list.splice(1,1),list=>list.push(file(sound+'extra.mp3'))]){
      const changed=structuredClone(files);
      edit(changed);
      await assert.rejects(inspect(changed),/TRACKED_UPDATE_0_TRACKED_PAYLOAD_(MEMBER_BYTES|MANIFEST)_MISMATCH/);
    }
    assert.deepEqual(await fs.readFile(source),data);
  });

test('scope is per archive and per project with no extension-wide allowance',()=>{
  for(const source of [
    framework(1111,'TweakXL','LICENSE'),framework(4197,'TweakXL','Data/Other.dat'),
    framework(4197,'TweakXL','Data/extraFlats.dat'),framework(4197,'TweakXL','LICENSE.md'),
    framework(4198,'ArchiveXL','Bundle/Unreviewed.xl'),framework(4198,'ArchiveXL',file(hints+'Other.toml')),
    framework(32312,'RedFunctions',file(plugin+'RedRequire/LICENSE.md')),
    framework(33442,'AudioXL','other.bnk'),framework(7780,'Codeware','Data/ExtraFlats.dat'),
    original(27040,[file('r6/scripts/INCF-CORE/INCF-CORE.reds'),file(hints+'INCF.toml')]),
    original(4197,[file(plugin+'TweakXL/TweakXL.dll',0),file(plugin+'TweakXL/LICENSE')]),
    patchCase(archive(4197),script,{other:[file(plugin+'TweakXL/TweakXL.dll'),file(plugin+'TweakXL/LICENSE')]}),
  ])assert.throws(()=>prepareTrackedUpdate(review(source)),/FRAMEWORK_SCOPE/);
  assert.throws(()=>prepareTrackedUpdate(review(original(4197,[file(plugin+'TweakXL/LICENSE')]),
    original(1111,[file(plugin+'TweakXL/TweakXL.dll')]))),/FRAMEWORK_SCOPE/);
  assert.throws(()=>prepareTrackedUpdate(review(original(7001,[script,audio]),original(7002,[script,audio]))),/PATH_COLLISION/);
  assert.throws(()=>prepareTrackedUpdate(review(original(7001,[audio]),original(7002,[script]))),/AUDIO_SCOPE/);
  const [plain]=launch(review(original(7001,[script]))).rows;
  assert.throws(()=>assertUpdateTrees([{...plain,unchangedSHA256:hash('unexpected')}]),/UNCHANGED_TREE/);
});
