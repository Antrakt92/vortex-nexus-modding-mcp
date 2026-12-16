// Read only the exclusive stdout/stderr file created by our own launcher.
// This is startup evidence, never a commit acknowledgement.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error('TRACKED_PERSISTENCE_'+code);};
const limit=8*1024*1024;
function identity(stat){
  need(stat.isFile() && stat.nlink===1n && stat.ino>0n && stat.birthtimeNs>0n,'LOG_FILE');
  return [stat.dev,stat.ino,stat.birthtimeNs].join(':');
}

export async function initialLogIdentity(file,handle){
  const stat=await handle.stat({bigint:true});
  need(stat.size===0n,'LOG_NOT_EMPTY');
  const pin=identity(stat);
  need(await inspect(file,pin)===0,'LOG_NOT_EMPTY');
  return pin;
}

async function inspect(file,pin){
  need(path.relative(await fs.realpath(file),file)==='','LOG_PATH');
  const stat=await fs.lstat(file,{bigint:true});
  need(identity(stat)===pin && stat.size<=BigInt(limit),'LOG_CHANGED');
  return Number(stat.size);
}

const events=[
  ['INFO','Vortex Version "2.12.0"'],
  ['DEBG','initializing main persistence system'],
  ['INFO','Query system initialized {"queryCount":2}'],
  ['DEBG','persistence setup complete'],
];
const blocked=/^(?:Vortex closing|clean application end|DuckDBSingleton not initialized|No query files found|No queries found|Failed to initialize query system|Failed to process persistence operations|Failed to rollback transaction|Failed to load hydration data|Received diff for unknown hive|invalid application state|Failed to store application state)/i;
const relevant=/^(?:Vortex Version|initializing main persistence system|Query system initialized|persistence setup complete)/i;
const linePattern=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z) \[([A-Z]+)\] \[MAIN\] (.*)$/;

function parse(bytes,start){
  need(Number.isSafeInteger(start.mainPid) && start.mainPid>0 && start.mainPid<=0xffffffff,'PROCESS');
  need(typeof start.mainGeneration==='string' && /^[1-9]\d{16,18}$/.test(start.mainGeneration),'PROCESS');
  const born=Number(BigInt(start.mainGeneration)/10000n-11644473600000n);
  const seen=new Map();
  const lines=bytes.toString('utf8').split('\n',65537);
  need(lines.length<=65536,'LOG_LIMIT');
  const unfinished=lines.pop();
  let last=born;
  for(const raw of lines){
    if(!raw.includes('[MAIN] '))continue;
    const line=raw.replace(/\r$/,'').replace(/ $/,'')
      .replace('[\x1b[32mINFO\x1b[39m] [MAIN] ','[INFO] [MAIN] ')
      .replace('[\x1b[34mDEBG\x1b[39m] [MAIN] ','[DEBG] [MAIN] ');
    const marker=line.indexOf('[MAIN] ');
    need(line.indexOf('[MAIN] ',marker+7)<0,'EVENT');
    const message=line.slice(marker+7);
    const clean=message.replace(/\x1b\[[\d;]*m/g,'').trimStart();
    need(!blocked.test(clean),'ERROR');
    need(clean===message || !relevant.test(clean),'EVENT');
    if(!relevant.test(message))continue;
    const match=linePattern.exec(line);
    need(match,'EVENT');
    const [,at,level,text]=match;
    const i=events.findIndex(([l,t])=>l===level && t===text);
    const ms=Date.parse(at);
    need(i>=0 && !seen.has(i) && ms>=last && ms<=Date.now() && new Date(ms).toISOString()===at,'EVENT');
    need(i===0?seen.size===0:i===1?seen.has(0):seen.has(1),'ORDER');
    last=ms;
    seen.set(i,at);
  }
  if(unfinished || seen.size!==events.length)return;
  return {queryReadyUTC:seen.get(2),setupCompleteUTC:seen.get(3)};
}

// Re-read bounded append-only prefixes. A growing log may have a partial
// last line. Do not ignore it or consume a prefix from a different launch.
export function persistenceGuard(root,start,deadline){
  const file=path.join(root,'host-start.log'), pin=start.hostLogIdentity;
  need(typeof pin==='string' && /^\d+:[1-9]\d*:[1-9]\d*$/.test(pin),'LOG_BINDING');
  let previous,confirmed=false;
  return async signal=>{
    const until=Math.min(deadline,Date.now()+(confirmed?250:3000));
    for(;;){
      signal?.throwIfAborted();
      need(Date.now()<until,'NOT_READY');
      const length=await inspect(file,pin);
      const handle=await fs.open(file,'r');
      let bytes;
      try{
        need(identity(await handle.stat({bigint:true}))===pin,'LOG_CHANGED');
        bytes=Buffer.alloc(length);
        for(let offset=0;offset<length;){
          const {bytesRead}=await handle.read(bytes,offset,length-offset,offset);
          need(bytesRead>0,'LOG_CHANGED');
          offset+=bytesRead;
        }
        need(identity(await handle.stat({bigint:true}))===pin,'LOG_CHANGED');
      }finally{await handle.close();}
      const after=await inspect(file,pin);
      need(after>=length && (!previous || length>=previous.bytes
        && sha(bytes.subarray(0,previous.bytes))===previous.sha256),'LOG_CHANGED');
      previous={bytes:length,sha256:sha(bytes)};
      const ready=parse(bytes,start);
      if(ready && after===length){
        signal?.throwIfAborted();
        need(Date.now()<until,'NOT_READY');
        confirmed=true;
        return {...previous,...ready,mainPid:start.mainPid,mainGeneration:start.mainGeneration,
          hostLogIdentity:pin,persistenceVerified:false};
      }
      await delay(50,undefined,{signal});
    }
  };
}
