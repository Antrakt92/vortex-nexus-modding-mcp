'use strict';
// Pure contract shared by the adapter, the client and the durable journal.
const {createHash}=require('node:crypto');
const {TRACKED_ARCHIVES}=require('./receipts.cjs');

const isOwnerName=name=>typeof name==='string' && /^[a-z0-9][a-z0-9 ._()+-]{0,179}$/i.test(name)
  && !/[ .]$/.test(name) && !Object.hasOwn(Object.prototype,name) && !/\.installing$/i.test(name);
const operations=new Set(TRACKED_ARCHIVES.map(route=>route.install));
const common=['operation','requestId','downloadId','nexusModId','nexusFileId','size','sha256'];
const full=[...common,'modId','sourceSHA256','archiveGenerationSHA256'];
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const positive=value=>Number.isSafeInteger(value) && value>0;
const need=(valid,code='INVALID_TRACKED_BATCH')=>{if(!valid)throw Error(code);};

function validate(rows,reviewed,remainder=false){
  const keys=reviewed ? full : common;
  const unique=['requestId','downloadId','nexusModId','nexusFileId','sha256'];
  if(reviewed)unique.push('modId','sourceSHA256','archiveGenerationSHA256');
  const seen=new Set();
  need(Array.isArray(rows) && rows.length>=(remainder?1:2) && rows.length<=(remainder?7:8) && Object.keys(rows).length===rows.length);
  let total=0;
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    need(Object.hasOwn(rows,i) && row && typeof row==='object' && !Array.isArray(row)
      && Object.keys(row).length===keys.length && keys.every(key=>Object.hasOwn(row,key))
      && operations.has(row.operation) && typeof row.requestId==='string' && /^[a-zA-Z0-9_-]{8,80}$/.test(row.requestId)
      && typeof row.downloadId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.downloadId)
      && positive(row.nexusModId) && positive(row.nexusFileId) && positive(row.size)
      && row.size<=64*1024**2 && sha(row.sha256));
    if(reviewed)need(sha(row.sourceSHA256) && sha(row.archiveGenerationSHA256) && isOwnerName(row.modId));
    for(const key of unique){
      // A registered owner can become a profile key even while disabled.
      // No download in the queue may alias that key.
      const identity=(key==='modId'?'downloadId':key)+':'+String(row[key]).toLowerCase();
      need(!seen.has(identity),'TRACKED_BATCH_DUPLICATE');
      seen.add(identity);
    }
    total+=row.size;
    need(total<=256*1024**2,'TRACKED_BATCH_SIZE_LIMIT');
  }
}

function validateBatchSources(sources){validate(sources,false);}
function validateBatchSteps(steps){validate(steps,true);}
function validateRemainderSteps(steps){validate(steps,true,true);}

// The reviewed source never changes. Only the exact state attested by
// the previous successful install may replace the original state pin.
function trackedReview(operation,sourceSHA256,stateSHA256){
  need(operations.has(operation) && sha(sourceSHA256) && sha(stateSHA256),'INVALID_TRACKED_REVIEW');
  const fields=['tracked-archive-review/2',operation,sourceSHA256,stateSHA256];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

module.exports={isOwnerName,trackedReview,validateBatchSources,validateBatchSteps,validateRemainderSteps};
