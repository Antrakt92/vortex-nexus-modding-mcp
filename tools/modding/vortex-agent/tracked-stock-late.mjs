// An observation of a previously spawned child is never a new launch or a
// persistence receipt. Use the same chronology checks online and on replay.
import {isDeepStrictEqual as same} from 'node:util';

const check=(condition,code)=>{if(!condition)throw Error('TRACKED_STOCK_LATE_'+code);};
const generationMs=value=>{
  check(typeof value==='string' && /^[1-9]\d{16,18}$/.test(value),'GENERATION');
  return Number(BigInt(value)/10000n)-11644473600000;
};
function ms(value){
  const n=Date.parse(value);
  check(Number.isFinite(n) && new Date(n).toISOString()===value,'TIME');
  return n;
}
export function lateHostIdentity({processes,listenerPid},stockExecutable){
  const mains=processes.filter(p=>p.role==='main');
  const renderer=processes.find(p=>p.pid===listenerPid);
  check(mains.length===1 && processes.every(p=>p.name.toLowerCase()==='vortex.exe' && p.exe===stockExecutable)
    && renderer?.role==='renderer' && renderer.parent===mains[0].pid,'HOST');
  const [main]=mains;
  return {mainPid:main.pid,mainGeneration:main.generation,mainCreationCim:main.creationCim,
    rendererPid:listenerPid,rendererGeneration:renderer.generation};
}

export function checkLateStock({stock,intent,spawn,intentSHA256,spawnSHA256,close,review,now=Date.now()}){
  const {mainPid,mainGeneration,mainCreationCim,rendererPid,rendererGeneration,lateObservedAtUTC}=stock;
  const {sessionId,launchSHA256,previousMainPid,previousMainGeneration,observedAtUTC,
    heldLockSHA256,heldDialogLockSHA256,stockExecutable,closeBindingSHA256,deadline}=intent;
  check(same(intent,{schema:'tracked-owner-restore-observation/1',sessionId,launchSHA256,previousMainPid,
    previousMainGeneration,observedAtUTC,heldLockSHA256,heldDialogLockSHA256,stockExecutable,
    closeBindingSHA256,deadline,persistenceVerified:false,approved:false})
    && same(spawn,{schema:'tracked-owner-stock-spawn/1',sessionId,intentSHA256,
      childPid:mainPid,spawnedAtUTC:spawn.spawnedAtUTC})
    && same(stock,{...intent,schema:'tracked-owner-stock-start-late/1',intentSHA256,spawnSHA256,
      lateObservation:true,lateObservedAtUTC,mainPid,mainGeneration,mainCreationCim,rendererPid,rendererGeneration}),
  'BINDING');
  const start=ms(observedAtUTC),created=generationMs(mainGeneration),spawned=ms(spawn.spawnedAtUTC);
  const observed=ms(lateObservedAtUTC);
  check([mainPid,rendererPid].every(x=>Number.isSafeInteger(x)&&x>0&&x<=0xffffffff)
    && mainPid!==rendererPid && typeof mainCreationCim==='string'
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,7}Z$/.test(mainCreationCim)
    && Date.parse(mainCreationCim)===created && generationMs(rendererGeneration)<=observed
    && BigInt(rendererGeneration)>=BigInt(mainGeneration),'IDENTITY');
  check(Number.isSafeInteger(deadline) && Date.parse(close.observedAtUTC)<=start
    && start<=created && created<=spawned && spawned<deadline && deadline<=observed && observed<=now
    && deadline<=Date.parse(close.observedAtUTC)+120000 && deadline<=Date.parse(review.expiresAtUTC),
  'CHRONOLOGY');
}
