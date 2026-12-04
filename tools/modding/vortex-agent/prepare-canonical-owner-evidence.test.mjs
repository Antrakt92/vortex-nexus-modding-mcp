import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import ownZip from './own-zip.cjs';
import fixtureTools from './test-fixture-directory.cjs';
import { COLLECTION_HDIFF_PROVENANCE, runOfflineCollectionHdiff } from './collection-hdiff.mjs';
import { prepareCanonicalOwnerEvidence } from './prepare-canonical-owner-evidence.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const md5 = bytes => createHash('md5').update(bytes).digest('hex');
const crc = bytes => crc32(bytes).toString(16).toUpperCase().padStart(8,'0');
const scratch = fileURLToPath(new URL('../../../local-state/',import.meta.url));
const patchedFile = 'r6/scripts/Local/Test.reds';
const ordinaryFile = 'archive/pc/mod/Test.archive';

function storedZip(entries) {
  const localRecords = [], centralRecords = [];
  let length = 0;
  for (const [file,content] of entries) {
    const name = Buffer.from(file), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt32LE(crc32(content),14);
    local.writeUInt32LE(content.length,18);
    local.writeUInt32LE(content.length,22);
    local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt32LE(crc32(content),16);
    central.writeUInt32LE(content.length,20);
    central.writeUInt32LE(content.length,24);
    central.writeUInt16LE(name.length,28);
    central.writeUInt32LE(length,42);
    localRecords.push(local,name,content);
    centralRecords.push(central,name);
    length += local.length + name.length + content.length;
  }
  const table = Buffer.concat(centralRecords), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length,8);
  end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(table.length,12);
  end.writeUInt32LE(length,16);
  return Buffer.concat([...localRecords,table,end]);
}

function fixture(t) {
  const root = fixtureTools.fixtureDirectory(t,scratch,'canonical-evidence-test-');
  const task = path.join(root,'task');
  fs.mkdirSync(task);
  const old = Buffer.alloc(8192,0x61), patched = Buffer.from(old);
  patched.write('changed',400);
  const normal = Buffer.from('archive bytes');
  const entries = [[patchedFile,old],[ordinaryFile,normal]];
  const planPath = path.join(task,'plan.json');
  const review = {schema:'required-nexus-collection-review/1',candidateArchiveSHA256:'a'.repeat(64),
    candidateArchiveBytes:1,recipeSHA256:'b'.repeat(64),stagedRootFiles:{'collection.json':'b'.repeat(64)},
    required:[],patches:[]};
  const member = {tag:'member-tag',modId:'Installed mod',archiveId:'old-archive',canonicalDownloadId:'new-archive',
    archive:'original.zip',patches:[]};
  const plan = {schema:'collection-canonical-owner-plan/1',layout:'cyberpunk-direct-zip/1',
    review:{path:'review.json'},members:[member]};
  function write(relative,bytes) {
    const file = path.join(task,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(JSON.stringify(bytes));
    fs.writeFileSync(file,buffer);
    return sha(buffer);
  }
  function setZip(files) {
    const archive = storedZip(files);
    write(member.archive,archive);
    review.required = [{
      index:0,tag:member.tag,modId:31,fileId:42,originalSHA256:sha(archive),originalMD5:md5(archive),
      archiveBytes:archive.length,fileList:files.filter(([file])=>!file.endsWith('/'))
        .map(([file,bytes])=>({path:file,md5:md5(bytes)})),
    }];
    return archive;
  }
  function options() {
    plan.review.sha256 = write(plan.review.path,review);
    return {planPath,planSHA256:write('plan.json',plan),approvedRoots:[root]};
  }
  function result() {
    return prepareCanonicalOwnerEvidence(options());
  }
  const archive = setZip(entries);
  const listOutputs = () => fs.readdirSync(task).filter(name=>name.startsWith('canonical-owner-evidence-'));
  function setPatch(assetSHA256, replayReceiptSHA256) {
    const assetPath = 'patches/member/' + patchedFile + '.diff';
    const patch = {tag:member.tag,modId:31,fileId:42,destination:patchedFile,originalCRC32:crc(old),assetPath,
      assetSHA256,targetSHA256:sha(patched)};
    review.patches = [patch];
    review.stagedRootFiles[assetPath] = assetSHA256;
    member.patches = [{destination:patchedFile,receipt:{path:'replay/NATIVE-HDIFF.json',sha256:replayReceiptSHA256},
      operationId:'verify',postimage:'replay/verify.patched'}];
  }
  function modelPatch() {
    const receipt = {schema:'collection-hdiff-result/1',planSHA256:'c'.repeat(64),...COLLECTION_HDIFF_PROVENANCE,
      nativeEffects:false,operations:[{
        id:'verify',action:'apply',original:{sha256:sha(old),crc32:crc(old),bytes:old.length},
        patch:{sha256:'d'.repeat(64),crc32:'99887700',bytes:100},
        postimage:{sha256:sha(patched),crc32:crc(patched),bytes:patched.length},
        output:'verify.patched',nativeSizeValidatorPassed:true,replaySHA256Matched:true,
      }]};
    setPatch('d'.repeat(64),write('replay/NATIVE-HDIFF.json',receipt));
    write('replay/verify.patched',patched);
    return receipt;
  }
  return {root,task,old,patched,normal,entries,archive,plan,review,member,options,result,listOutputs,
    setZip,setPatch,write,modelPatch};
}

test('ordinary ZIP generates deterministic independent canonical evidence and retains the original', t => {
  const f = fixture(t);
  const result = f.result();
  const evidence = JSON.parse(fs.readFileSync(result.file));
  assert.deepEqual(evidence,{
    schema:'collection-historical-owner-evidence/1',sourceReviewSHA256:f.plan.review.sha256,
    exactCurrentSessionBindingVerified:false,activationPermitted:false,reuseProof:[{
      tag:f.member.tag,modId:f.member.modId,archiveId:f.member.archiveId,canonicalDownloadId:f.member.canonicalDownloadId,
      canonicalArchiveSHA256:sha(f.archive),files:{[patchedFile]:sha(f.old),[ordinaryFile]:sha(f.normal)},patches:[],
    }],
  });
  assert.equal(sha(fs.readFileSync(result.file)),result.proofSHA256);
  assert.equal(result.nativeEffects,false);
  assert.deepEqual(f.result(),result);
  assert.deepEqual(f.listOutputs(),[path.basename(result.file)]);
  assert.deepEqual(fs.readFileSync(path.join(f.task,f.member.archive)),f.archive);
  assert.equal(Object.hasOwn(ownZip.inspectOwnZip(f.archive),'fileDigests'),false);
});

for (const [name,mutate,code] of [
  ['missing full file list', f=>{f.review.required[0].fileList=[];}, /FULL_REVIEW_FILE_LIST_REQUIRED/],
  ['invented staged path', f=>{f.review.required[0].fileList[0].path='r6/scripts/Wrong.reds';}, /REVIEW_FILE_LIST_DIFFERS/],
  ['changed expected file MD5', f=>{f.review.required[0].fileList[0].md5='0'.repeat(32);}, /REVIEW_FILE_LIST_DIFFERS/],
  ['installer choices', f=>{f.review.required[0].installerChoices={};}, /REVIEW_MEMBER_INVALID/],
  ['archive trust MD5', f=>{f.review.required[0].originalMD5='0'.repeat(32);}, /REVIEW_ARCHIVE_MD5_DIFFERS/],
  ['archive trust pin', f=>{f.review.required[0].originalSHA256='0'.repeat(64);}, /REVIEW_ARCHIVE_SHA_DIFFERS/],
  ['FOMOD contents', f=>{f.setZip([...f.entries,['fomod/ModuleConfig.xml',Buffer.from('config')]]);}, /UNSUPPORTED_INSTALLER/],
  ['archive wrapper', f=>{f.setZip([['outer/' + patchedFile,f.old]]);}, /PLAIN_CYBERPUNK_LAYOUT_REQUIRED/],
  ['unproved empty directory', f=>{f.setZip([...f.entries,['r6/scripts/Unused/',Buffer.alloc(0)]]);}, /PLAIN_CYBERPUNK_LAYOUT_REQUIRED/],
  ['payload case alias', f=>{f.setZip([...f.entries,[patchedFile.toUpperCase(),f.old]]);}, /DUPLICATE_ZIP_PATH/],
  ['aliased archive ID', f=>{f.member.archiveId=f.member.canonicalDownloadId.toUpperCase();}, /PLAN_MEMBER_INVALID/],
  ['non-ZIP input', f=>{f.member.archive='wrong.7z';f.write('wrong.7z',f.archive);}, /PLAN_MEMBER_AMBIGUOUS/],
]) {
  test(`refuses ${name} without publishing canonical evidence`, t => {
    const f = fixture(t);
    mutate(f);
    assert.throws(f.result,code);
    assert.deepEqual(f.listOutputs(),[]);
  });
}

test('same-byte hardlink, path escape and destination clobber are refused', t => {
  const f = fixture(t), input = path.join(f.task,f.member.archive);
  const alias = path.join(f.task,'alias.zip');
  fs.linkSync(input,alias);
  assert.throws(f.result,/INPUT_PATH_INVALID/);
  fs.unlinkSync(alias);
  const name = f.member.archive;
  f.member.archive = '../original.zip';
  assert.throws(f.result,/UNSAFE_PAYLOAD_PATH/);
  assert.deepEqual(f.listOutputs(),[]);
  f.member.archive = name;
  const existing = f.result();
  fs.writeFileSync(existing.file,'{"protected":"changed"}');
  assert.throws(f.result,/RECORD_CHANGED/);
  assert.equal(fs.readFileSync(existing.file,'utf8'),'{"protected":"changed"}');
});

test('a symlink or junction to an archive directory outside the task is refused', t => {
  const f = fixture(t), external = path.join(f.root,'outside-task'), alias = path.join(f.task,'linked');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external,'original.zip'),f.archive);
  fs.symlinkSync(external,alias,process.platform === 'win32' ? 'junction' : 'dir');
  f.member.archive = 'linked/original.zip';
  assert.throws(f.result,/INPUT_PATH_INVALID/);
  assert.deepEqual(f.listOutputs(),[]);
});

test('pinned worker receipt replaces only the exact approved postimage', t => {
  const f = fixture(t);
  f.modelPatch();
  const result = f.result(), evidence = JSON.parse(fs.readFileSync(result.file));
  assert.deepEqual(evidence.reuseProof[0].files,{[patchedFile]:sha(f.patched),[ordinaryFile]:sha(f.normal)});
  assert.deepEqual(evidence.reuseProof[0].patches,f.review.patches);
});

for (const [name,mutate,code] of [
  ['different postimage bytes', f=>{f.write('replay/verify.patched',f.old);}, /POSTIMAGE_BYTES_DIFFER/],
  ['patch destination omitted', f=>{f.member.patches=[];}, /POSTIMAGE_COVERAGE_DIFFERS/],
  ['wrong original CRC in review', f=>{f.review.patches[0].originalCRC32='00000000';}, /REVIEW_PATCH_BOUNDARY_DIFFERS/],
  ['wrong replay receipt provenance', (f,receipt)=>{
    receipt.wasmSHA256='0'.repeat(64);
    f.member.patches[0].receipt.sha256=f.write('replay/NATIVE-HDIFF.json',receipt);
  }, /REPLAY_RECEIPT_INVALID/],
  ['duplicate case-folded replay operation', (f,receipt)=>{
    receipt.operations.push({...receipt.operations[0],id:'VERIFY'});
    f.member.patches[0].receipt.sha256=f.write('replay/NATIVE-HDIFF.json',receipt);
  }, /REPLAY_OPERATION_AMBIGUOUS/],
  ['wrong archived preimage SHA in replay', (f,receipt)=>{
    receipt.operations[0].original.sha256='0'.repeat(64);
    f.member.patches[0].receipt.sha256=f.write('replay/NATIVE-HDIFF.json',receipt);
  }, /REPLAY_OPERATION_DIFFERS/],
  ['same named postimage outside worker output', f=>{
    f.member.patches[0].postimage='elsewhere/verify.patched';
    f.write('elsewhere/verify.patched',f.patched);
  }, /REPLAY_OPERATION_DIFFERS/],
]) {
  test(`patch evidence refuses ${name}`, t=>{
    const f = fixture(t), receipt = f.modelPatch();
    mutate(f,receipt);
    assert.throws(f.result,code);
    assert.deepEqual(f.listOutputs(),[]);
  });
}

test('stock Vortex WASI replay produces usable evidence without a running host',
  {skip:!fs.existsSync('C:/Program Files/Vortex/resources/app.asar')}, async t=>{
  const f = fixture(t);
  f.write('original.bin',f.old);
  f.write('target.bin',f.patched);
  const original = {path:'original.bin',sha256:sha(f.old),crc32:crc(f.old)};
  async function run(output,operations) {
    const name = output + '.json';
    const planSHA256 = f.write(name,{schema:'collection-hdiff-plan/1',output,operations});
    return runOfflineCollectionHdiff({planPath:path.join(f.task,name),planSHA256,allowedRoots:[f.root]});
  }
  const created = await run('generated',[{id:'built',action:'create',original,target:{path:'target.bin',sha256:sha(f.patched)}}]);
  const assetSHA256 = created.operations[0].patch.sha256;
  await run('replay',[{id:'verify',action:'apply',original,patch:{path:'generated/built.diff',sha256:assetSHA256},
    target:{sha256:sha(f.patched),bytes:f.patched.length}}]);
  f.setPatch(assetSHA256,sha(fs.readFileSync(path.join(f.task,'replay/NATIVE-HDIFF.json'))));
  const result = f.result(), evidence = JSON.parse(fs.readFileSync(result.file));
  assert.equal(evidence.reuseProof[0].files[patchedFile],sha(f.patched));
  assert.equal(evidence.reuseProof[0].files[ordinaryFile],sha(f.normal));
  assert.equal(result.nativeEffects,false);
});
