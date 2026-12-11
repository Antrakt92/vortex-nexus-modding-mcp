'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {readNativeInstallSpecs} = require('./native-install-specs.cjs');
const {safe} = require('./serialization.cjs');

const sha = data => createHash('sha256').update(data).digest('hex');
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'native-install-specs-'));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const gameId = 'cyberpunk2077', profileId = 'live', modId = 'Root', downloadId = 'root-archive';
  const stagingPath = path.join(tmp,'stage'), reviewRoot = path.join(tmp,'reviews');
  const recipePath = path.join(stagingPath,modId,'collection.json');
  const destination = 'r6/scripts/patch.reds', assetPath = 'patches/member/' + destination + '.diff';
  const postimage = path.join(stagingPath,'member-1',destination), crc = '0458FF28';
  const put = (file, bytes) => {fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);};
  const recipe = {mods:[],modRules:[{type:'after',source:{tag:'tag-0'},reference:{tag:'tag-1'}}]};
  const review = {schema:'required-nexus-collection-review/1',candidateArchiveSHA256:sha('archive'),
    candidateArchiveBytes:42,required:[],patches:[{tag:'tag-1',modId:101,fileId:201,destination,
      assetPath,originalCRC32:crc,targetSHA256:sha('expected output'),assetSHA256:sha('native delta')}]};
  const root = {state:'installed',type:'collection',archiveId:downloadId,installationPath:modId,rules:[]};
  const mods = {[modId]:root}, flags = {[modId]:{enabled:true}};
  for (let i=0;i<245;i++) {
    const tag = 'tag-'+i, md5 = i.toString(16).padStart(32,'0'), modId = 100+i, fileId = 200+i;
    const row = {source:{type:'nexus',tag,modId,fileId,md5}};
    if (i===1) row.patches = {[destination]:crc};
    recipe.mods.push(row);
    review.required.push({index:i,tag,modId,fileId,originalMD5:md5,originalSHA256:sha(tag),archiveBytes:42,fileList:[]});
    root.rules.push({type:'requires',phase:0,patches:row.patches,extra:{fileName:'member.zip'},
      reference:{gameId,tag,fileMD5:md5,fileSize:42,versionMatch:'1.0.0',
        repo:{repository:'nexus',gameId,campaign:'collection',modId,fileId}}});
    const id = 'member-'+i;
    mods[id] = {id,installationPath:id,state:'installed',archiveId:'archive-'+i,attributes:{modId,fileId,fileMD5:md5}};
    flags[id] = {enabled:true};
  }
  mods['member-0'].rules = [{type:'after',reference:{id:'historical',idHint:'historical',archiveId:'archive-1'}}];
  mods.historical = {...mods['member-1'],id:'historical',installationPath:'historical'};
  flags.historical = {enabled:false};
  const writeReview = () => {
    const bytes = JSON.stringify(recipe);
    review.recipeSHA256 = sha(bytes);
    review.stagedRootFiles = {'collection.json':review.recipeSHA256,[assetPath]:sha('native delta')};
    const reviewBytes = JSON.stringify(review);
    put(recipePath,bytes);
    put(path.join(reviewRoot,sha(reviewBytes)+'.json'),reviewBytes);
    return sha(reviewBytes);
  };
  put(postimage,'expected output');
  put(path.join(stagingPath,modId,assetPath),'native delta');
  const args = {gameId,profileId,modId,downloadId,stagingPath,trackedReviewSHA256:writeReview()};
  const model = {settings:{profiles:{nextProfileId:profileId}},persistent:{profiles:{live:{gameId,modState:flags}},
    mods:{[gameId]:mods},downloads:{files:{[downloadId]:{state:'finished',game:[gameId],localPath:modId+'.zip'}}}},
    session:{collections:{},notifications:{dialogs:[]}}};
  const api = {getState:() => model};
  const selectors = {activeGameId:() => gameId,activeProfileId:() => profileId};
  const proof = {sourceAdmitted:true,hostVersion:'2.11.0',appAsarSha256:sha('asar'),
    sources:[{path:path.join(__dirname,'index.js'),sha256:sha('loaded adapter')}]};
  const admission = Object.assign(async () => proof,{revalidate:p=>assert.equal(p,proof)});
  let matches = 0;
  const util = {findModByRef(ref, inventory, source, spec) {
    assert.equal(source,undefined);
    if (spec) matches++;
    return inventory[ref.id];
  }};
  return {api, model, args, mods, flags, util, recipe, recipePath, postimage, assetPath, proof, admission,
    rewrite() {args.trackedReviewSHA256 = writeReview();}, count:() => matches,
    read:() => readNativeInstallSpecs(api,selectors,util,args,admission,reviewRoot)};
}

for (const version of ['2.11.0','2.12.0']) test(version+' complete 245-member native projection attributes the bytes and exposes a disabled historical ordering target', async t => {
  const f = fixture(t), before = JSON.stringify(f.model);
  f.proof.hostVersion = version;
  const result = await f.read();
  assert.equal(f.count(),245);assert.equal(result.nativeInstallSpecs.rows.length,245);
  assert.equal(result.nativeInstallSpecs.helperSHA256,sha('loaded adapter'));
  assert.equal(result.nativeInstallSpecs.rows[1].recipeSpecSHA256,
    sha('{"fileList":null,"installerChoices":null,"patches":{"r6/scripts/patch.reds":"0458FF28"}}'));
  assert.deepEqual(result.stagedPatchTargets,
    [{assetPath:f.assetPath,nativeId:'member-1',path:f.postimage,sha256:sha('expected output')}]);
  assert.deepEqual(result.ordering,[{index:0,type:'after',sourceId:'member-0',targetId:'member-1',
    matchingCount:0,reverseCount:0,matched:false}]);
  assert.equal(JSON.stringify(f.model),before);
  assert.deepEqual(safe(result,f.api,'read_private_collection_install_specs'),result);
  f.mods['member-0'].rules = [{type:'after',reference:{id:'member-1',idHint:'member-1',archiveId:'archive-1'}}];
  assert.equal((await f.read()).ordering[0].matched,true);
});

test('enabled duplicate, native spec rejection, stale recipe and stale patch never return complete evidence', async t => {
  const f = fixture(t);
  f.flags.historical.enabled = true;
  await assert.rejects(f.read(),/ENABLED_OWNER_NOT_UNIQUE/);
  f.flags.historical.enabled = false;
  const matcher = f.util.findModByRef;
  f.util.findModByRef = (...args) => args[0].id==='member-1'&&args[3] ? undefined : matcher(...args);
  await assert.rejects(f.read(),/NATIVE_MATCH_FAILED/);
  f.util.findModByRef = matcher;
  fs.writeFileSync(f.postimage,'old partial output');
  await assert.rejects(f.read(),/TRACKED_REVIEW_STAGED_CHANGED/);
  fs.writeFileSync(f.postimage,'expected output');
  fs.appendFileSync(f.recipePath,' ');
  await assert.rejects(f.read(),/TRACKED_REVIEW_STAGED_CHANGED/);
  f.recipe.mods.pop(); f.rewrite();
  await assert.rejects(f.read(),/COLLECTION_INSTALL_SPECS_INVENTORY/);
});

test('final profile, native matcher and admitted-source generation are rechecked', async t => {
  const f = fixture(t), prior = f.model.persistent.profiles.live;
  f.admission.revalidate = () => {f.model.persistent.profiles.live = structuredClone(prior);};
  await assert.rejects(f.read(),/CONTEXT_CHANGED_OR_BUSY/);
  f.model.persistent.profiles.live = prior;
  f.admission.revalidate = () => {throw Error('SOURCE_GENERATION_CHANGED');};
  await assert.rejects(f.read(),/SOURCE_GENERATION_CHANGED/);
  f.proof.sourceAdmitted = false;
  await assert.rejects(f.read(),/SOURCE_UNVERIFIED/);
});
