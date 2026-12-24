import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {COLLECTION_HDIFF_PROVENANCE} from './collection-hdiff.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');

export function jinguji(){
  return {kind:'rar5',packages:[{archiveFilename:'Jinguji Personal Shopping Service - Full Version-8318-2-11-1773521603.rar',
    modId:8318,fileId:139622,version:'2.11',format:'rar5',bytes:17102,md5:'0dac2568f4fa3f3456f6b96bd0520332',
    sha256:'41b0992ee6934c044ad66738121b864992a031dd75fe4f5077be4ce24125c135',
    manifestSHA256:hash('pin'),requestId:'download-rar5',downloadId:'singleton'}]};
}

// Synthetic evidence only. No package is opened or replayed by these tests.
export function patchCase(p,f,{crc='AABBCCDD',targetSHA=hash('target'),other=[],fileList=[]}={},edit=()=>{}){
  const base={nexusModId:p.modId,nexusFileId:p.fileId,archiveSHA256:p.sha256,archiveBytes:p.bytes,
    archiveMD5:p.md5,version:p.version};
  const sourceRelative='member-'+String(other.length).padStart(4,'0'),id='p0-'+other.length;
  const delta={tag:'member',modId:p.modId,fileId:p.fileId,destination:f.path,originalCRC32:crc,
    originalSHA256:f.sha256,originalBytes:f.bytes,targetSHA256:targetSHA,postimageBytes:540,
    assetPath:'patches/one.diff',assetSHA256:hash('asset'),nativeReplayReport:path.resolve('report.json'),
    nativeReplayReportSHA256:hash('prior')};
  const collectionInstallSpec={patches:{[f.path]:delta.originalCRC32},fileList};
  const review={schema:'ptn-native-patch-review-input/1',proofScope:'offline-review-only',nativeEffects:false,
    reviewSHA256:hash('review'),packages:[{...base,canonicalArchive:path.resolve(p.archiveFilename),
      binaryPatches:[delta],collectionInstallSpec,originalAndFinalFullTree:[...other,f].map(item=>({
        path:item.path,originalSHA256:item.sha256,originalBytes:item.bytes,
        expectedSHA256:item===f?delta.targetSHA256:item.sha256}))}]};
  const op={action:'apply',id,output:id+'.patched',nativeSizeValidatorPassed:true,replaySHA256Matched:true,
    original:{sha256:f.sha256,crc32:delta.originalCRC32,bytes:f.bytes},patch:{sha256:delta.assetSHA256,bytes:105},
    postimage:{sha256:delta.targetSHA256,bytes:delta.postimageBytes}};
  const plan={schema:'collection-hdiff-plan/1',output:'replay',operations:[{id:op.id,action:'apply',
    original:{path:'original-0/'+sourceRelative,sha256:f.sha256,crc32:delta.originalCRC32},
    patch:{path:'original-0/'+id+'.diff',sha256:delta.assetSHA256},
    target:{sha256:delta.targetSHA256,bytes:delta.postimageBytes}}]};
  const replay={schema:'collection-hdiff-result/1',...COLLECTION_HDIFF_PROVENANCE,nativeEffects:false,
    planSHA256:hash(JSON.stringify(plan)+'\n'),operations:[op]};
  const pkg={...base,sourceRoot:fileURLToPath(new URL('../../../local-state/fixture-no-reads/payload-0',import.meta.url)),collectionInstallSpec:structuredClone(collectionInstallSpec),
    files:[...other.map((item,i)=>({...item,sourceRelative:'member-'+String(i).padStart(4,'0')})),
      {path:f.path,sourceRelative,bytes:delta.postimageBytes,sha256:delta.targetSHA256}]};
  edit({op,pkg,replay,delta});
  const evidenceText=JSON.stringify(review),replayText=JSON.stringify(replay);
  const target=JSON.stringify({schema:'tracked-owner-patched-payload/1',nativeEffects:false,
    evidenceSHA256:hash(evidenceText),nativeReplaySHA256:hash(replayText),patchArchiveSHA256:hash('asset-zip'),packages:[pkg]});
  p.manifestSHA256=hash(target);
  return {kind:'patched',packages:[p],payloadText:target,evidenceText,replayText};
}

export function ddr(){
  const p={modId:27210,fileId:191569,downloadId:'download-ddr',archiveFilename:'DDR.zip',
    format:'zip',version:'1.0.2',bytes:184392,md5:'8c98f3cced7b8537246408a45f35c5cc',
    sha256:'522e3460e43cf1be3dfd9abbddadc29abaa3f5f89ab34790198b8dcaf058f410',requestId:'download-ddr'};
  const dll='red4ext/plugins/DDR/DrawDistanceReImagined.dll';
  const script='red4ext/plugins/DDR/scripts/DrawDistanceReImagined.reds';
  return patchCase(p,{path:script,sha256:hash('original'),bytes:12345},{
    crc:'9C175463',targetSHA:'8e06670b1b232369d072f8fff2861b7a4ef20c2657a07771bf6b5352c1a04b1f',
    fileList:[{path:dll,md5:'8c3e10f47f1b4c2e6dfd52b4b0659099'},{path:script,md5:'f06f94b0603beac5da3f1eee993a2a13'}],
    other:[{path:dll,sha256:'ee24b09af862eacf3d2d901789066f33719ce3755c9e726238f39d1c44300ea7',bytes:10000}],
  });
}
