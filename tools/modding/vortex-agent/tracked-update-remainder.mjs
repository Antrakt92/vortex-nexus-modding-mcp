// Pure review preparation. The caller must independently verify the confirmed
// download IDs, settlement, live generations and all files before any new plan.
import {createHash} from 'node:crypto';
import path from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {ownerKey,safeComponent} from './owner-context.mjs';
import {parseStrictJSON} from './strict-json.cjs';
import {prepareTrackedUpdate} from './tracked-update-plan.mjs';
import {updateRendererForSchema} from './tracked-update-renderers.mjs';

const check=(condition,reason)=>{if(!condition)throw Error('TRACKED_UPDATE_REMAINDER_'+reason);};
const digest=text=>createHash('sha256').update(text).digest('hex');
const parse=text=>parseStrictJSON(Buffer.from(text),{maxBytes:16*1024**2,maxTokens:1000000});
const noEffects={approved:false,nativeEffects:false,retryAllowed:false};

function reviewedWindow(input){
  check(updateRendererForSchema(input?.schema),'SCHEMA');
  const {report,windows}=prepareTrackedUpdate(input);
  check(report.status==='review_required' && windows.length===1 && windows[0].kind==='reviewed-update','WINDOW');
  return windows[0];
}

// The planner already binds every operation to its exact generated ID, output
// and plan digest. Compare the remaining measurements under their new indices.
function replayPins(text,skip){
  const {planSHA256,operations,...codec}=parse(text);
  const measurements=new Map();
  for(const {id,output,...operation} of operations){
    const [,index,member]=/^p([0-7])-(\d+)$/.exec(id);
    if(Number(index)>=skip)measurements.set('p'+(Number(index)-skip)+'-'+member,operation);
  }
  return {codec,measurements};
}

function checkRecompilation(parent,child,skip){
  const before=parse(parent.evidenceText);
  check(same(parse(child.evidenceText),{...before,packages:before.packages.slice(skip)}),'PATCH_EVIDENCE');
  const previous=parse(parent.payloadText),current=parse(child.payloadText);
  check(previous.patchArchiveSHA256===current.patchArchiveSHA256,'PATCH_ARCHIVE');
  // Both outputs have already been constrained to direct local-state tasks.
  const task=doc=>path.basename(path.dirname(doc.packages[0].sourceRoot));
  check([previous,current].every(doc=>safeComponent(task(doc)))
    && ownerKey(task(previous))!==ownerKey(task(current)),'PATCH_TASK');
  check(same(replayPins(parent.replayText,skip),replayPins(child.replayText,0)),'PATCH_REPLAY');
}

export function prepareTrackedUpdateRemainder(input,options){
  check(options && typeof options==='object' && !Array.isArray(options)
    && Object.keys(options).every(k=>k==='released'||k==='recompiled'),'OPTIONS');
  const {released,recompiled}=structuredClone(options);
  return prepareConfirmedRemainder(input,released,recompiled);
}

// A verified, persisted prefix can include a sealed but unreleased last
// operation. Never label that operation as released in the caller's ledger.
export function prepareConfirmedRemainder(input,confirmed,recompiled){
  const parent=structuredClone(input);
  const window=reviewedWindow(parent);
  check(Array.isArray(confirmed) && confirmed.length>0 && confirmed.length<window.packages.length
    && same(confirmed,window.packages.slice(0,confirmed.length).map(p=>p.downloadId)),'PREFIX');

  let skip=confirmed.length,index=0;
  while(skip>=parent.sources[index].packages.length){
    skip-=parent.sources[index].packages.length;
    index++;
  }
  const sources=parent.sources.slice(index),first=sources[0];
  const splitPatch=skip>0 && first.kind==='patched';
  if(!splitPatch)check(recompiled===undefined,'UNEXPECTED_RECOMPILATION');
  if(skip){
    const pending=first.packages.slice(skip);
    let documents;
    if(splitPatch){
      if(recompiled===undefined)return {status:'recompile_required',
        patchDownloadIds:pending.map(p=>p.downloadId),...noEffects};
      check(recompiled && typeof recompiled==='object' && !Array.isArray(recompiled)
        && same(Object.keys(recompiled).sort(),['evidenceText','payloadText','replayText'])
        && Object.values(recompiled).every(text=>typeof text==='string' && text.isWellFormed()
          && Buffer.byteLength(text)<=1024**2),'RECOMPILATION');
      documents=recompiled;
    }else{
      const {packages}=parse(first.payloadText);
      documents={payloadText:JSON.stringify({packages:packages.slice(skip)})};
    }
    // Keep the original download_nexus receipt IDs. Only the group manifest
    // changes. Registration hashes require a later, fresh stock observation.
    const manifestSHA256=digest(documents.payloadText);
    sources[0]={...first,...documents,packages:pending.map(p=>({...p,manifestSHA256}))};
  }
  const next={...parent,sources};
  const child=reviewedWindow(next);
  if(splitPatch)checkRecompilation(first,sources[0],skip);
  check(same(child.rows,window.rows.slice(confirmed.length))
    && same(child.originals,window.originals.slice(confirmed.length)),'TREES');
  return {status:'review_required',input:next,...noEffects};
}
