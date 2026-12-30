// Private diagnostic output goes to stdout. Never write into a source ledger
// or turn a diff into an authorization to continue a held operation.
import {pathToFileURL} from 'node:url';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {parseStrictJSON} from './strict-json.cjs';
import {captureTrackedMetadata,compareTrackedMetadata} from './tracked-metadata-snapshot.mjs';

const limits={maxBytes:64*1024*1024,maxTokens:2000000};

async function pinned(file,pin){
  const {buffer,sha256}=await observeOrdinary(file,limits.maxBytes);
  if(sha256!==pin)throw Error('TRACKED_METADATA_PIN');
  return parseStrictJSON(buffer,limits);
}

// Refuse a snapshot that the next command could not read back, including
// the line ending added by stdout redirection on Windows.
export function metadataOutput(result){
  const text=JSON.stringify(result);
  try {parseStrictJSON(Buffer.from(text+'\r\n'),limits);}
  catch {throw Error('TRACKED_METADATA_SNAPSHOT_LIMIT');}
  return text;
}

export async function inspectMetadataArgs(args,read){
  const [mode,file,pin,second,secondPin,third,thirdPin]=args;
  const valid=mode==='--before'?(args.length===3 || args.length===5)
    :mode==='--after'?args.length===5:mode==='--compare' && args.length===7;
  if(!valid)throw Error('TRACKED_METADATA_USAGE');
  const {baseline}=await pinned(file,pin);
  const input=second===undefined?undefined:await pinned(second,secondPin);
  if(mode==='--compare')return compareTrackedMetadata({baseline,before:input,after:await pinned(third,thirdPin)});
  if(mode==='--before' && second!==undefined && !Array.isArray(input))throw Error('TRACKED_METADATA_LOCAL_SELECTION');
  read??=(await import('./session.mjs')).createToolCaller();
  return captureTrackedMetadata({baseline,read,...(mode==='--before'?{localDownloadIds:input}:{before:input})});
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  inspectMetadataArgs(process.argv.slice(2)).then(result=>console.log(metadataOutput(result))).catch(error=>{
    console.error(/^[A-Z][A-Z0-9_]{1,96}$/.test(error.message)?error.message:'TRACKED_METADATA_FAILED');
    process.exitCode=1;
  });
}
