import {settleReviewReads} from './settle-review-reads.mjs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {parseStrictJSON} from './strict-json.cjs';
import {proveTrackedOwnerZip,reviewedOwnerFiles} from './tracked-native-payload.mjs';
import {assertTrackedArchiveGeneration} from './tracked-owner-host.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_ZIP_'+code);};
const hash=data=>createHash('sha256').update(data).digest('hex');

function requireDense(rows){
  for(let i=0;i<rows.length;i++)check(Object.hasOwn(rows,i),'MISSING_ROW');
}

// The manifest digest covers the entire original document including whitespace.
export function bindZipReview(packages,bytes){
  return inspectZipManifest(packages,bytes).rows;
}

export function inspectZipManifest(packages,bytes){
  return inspectOriginalManifest(packages,bytes,['zip']);
}

export function inspectOriginalManifest(packages,bytes,formats=['zip','rar5']){
  check(Buffer.isBuffer(bytes) && bytes.length<=16*1024*1024 && Array.isArray(packages)
    && packages.length>=1 && packages.length<=8,'INPUT');
  requireDense(packages);
  const pin=hash(bytes);
  check(packages.every(p=>formats.includes(p.format) && p.manifestSHA256===pin),'MANIFEST_PIN');
  const doc=parseStrictJSON(bytes,{maxBytes:16*1024*1024,maxTokens:1000000});
  check(doc && same(Object.keys(doc),['packages']) && Array.isArray(doc.packages)
    && doc.packages.length===packages.length,'COUNT');
  const rows=packages.map((p,index)=>{
    const selection={nexusModId:p.modId,nexusFileId:p.fileId,md5:p.md5,size:p.bytes,version:p.version};
    const row={selection,archiveSHA256:p.sha256,format:p.format};
    const item=doc.packages[index];
    check(item && same(item,{nexusModId:p.modId,nexusFileId:p.fileId,archiveSHA256:p.sha256,
      archiveBytes:p.bytes,archiveMD5:p.md5,version:p.version,files:item.files}),'ROW_'+index);
    row.files=reviewedOwnerFiles(row,item.files);
    return row;
  });
  // This is a lower bound. The final launch still needs its own size check.
  check(Buffer.byteLength(JSON.stringify(rows))<=2*1024*1024,'LAUNCH_LIMIT');
  return {rows,items:doc.packages};
}

// Never run more than two stock decoders. Wait for both private directories
// to be cleaned up on error and never start the next pair after a failed row.
export async function inspectZipReview(downloadPath,planned,rows,signal){
  signal?.throwIfAborted();
  check(Array.isArray(rows) && Array.isArray(planned) && rows.length===planned.length
    && rows.length>=1 && rows.length<=8,'COUNT');
  rows=structuredClone(rows);
  planned=structuredClone(planned);
  requireDense(rows);
  requireDense(planned);
  return inspectArchivePairs(rows,'ZIP',async(row,index)=>{
    const p=planned[index];
    check(typeof p.archiveName==='string' && path.win32.basename(p.archiveName)===p.archiveName
      && p.archiveSHA256===row.archiveSHA256 && p.nexusFileId===row.selection.nexusFileId
      && p.nexusModId===row.selection.nexusModId && p.archiveBytes===row.selection.size,'BINDING');
    const file=path.join(downloadPath,p.archiveName);
    assertTrackedArchiveGeneration(file,p.archiveGenerationSHA256);
    const {proof,verifiedOnly}=await proveTrackedOwnerZip(file,row,signal);
    assertTrackedArchiveGeneration(file,p.archiveGenerationSHA256);
    return {index,archiveSHA256:proof.archiveSHA256,filesVerified:proof.files.length,
      bytesVerified:proof.total,managedFiles:row.files.length,verifiedOnly,
      proofSHA256:hash(JSON.stringify(proof)),decoderSHA256:proof.decoderSHA256};
  },signal);
}

export async function inspectArchivePairs(rows,scope,inspect,signal){
  const summaries=[];
  for(let offset=0;offset<rows.length;offset+=2){
    const results=await settleReviewReads(rows.slice(offset,offset+2).map(async(row,j)=>inspect(row,offset+j)));
    signal?.throwIfAborted();
    for(const [j,out] of results.entries()){
      if(out.status==='rejected'){
        const code=out.reason?.message;
        const reason=/^TRACKED_[A-Z0-9_]{1,72}$/.test(code)?code:'UNVERIFIED';
        throw Error('TRACKED_'+scope+'_'+(offset+j)+'_'+reason);
      }
      summaries.push(out.value);
    }
  }
  return summaries;
}
