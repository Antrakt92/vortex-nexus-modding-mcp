import {applyRendererCancellationStage} from './native-cancellation-source-fixture.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {types as nativeTypes} from 'node:util';
import {applyExact,extractClassDeclaration} from './native-patch-test-fixture.mjs';
import {createRendererInputs} from './native-renderer-inputs-fixture.mjs';
const base=new URL('./native-patches/vortex-persistence-2.9.1/',import.meta.url);
const am=JSON.parse(readFileSync(new URL('renderer-owned-mod-adoption.json',base))),mm=JSON.parse(readFileSync(new URL('renderer-persistence-adoption.json',base)));
const ap=readFileSync(new URL('renderer-owned-mod-adoption.patch',base),'utf8'),mp=readFileSync(new URL('renderer-persistence-adoption.patch',base),'utf8');
const sha=x=>createHash('sha256').update(x).digest('hex');
const repo=process.env.VORTEX_EXTENSION_ADMISSION_REPO,deps=process.env.VORTEX_EXTENSION_ADMISSION_DEPS;
const {prepareRenderer,m}=createRendererInputs(repo,deps);
export function createRendererInertReleaseFixture({observeArms,timerFailure,timerHook,timerSync=false,managerState,archiveRows,absentGame=false,baseline=false,downloadExtra={},profiles={p:{gameId:'game'}},row={},extra={},getApi,outer}={}) {
 const {i,executable,computeStateDiff,held}=prepareRenderer(mm);
 const timers=new Map(),sent=[],acks=[],notifications=[];let timer=0;
 const adopted=applyExact(held,mp,mm.upstreamPath);assert.equal(sha(adopted),mm.outputSHA256);const releaseMid=JSON.parse(readFileSync(new URL('renderer-persistence-release.json',base))),mid=applyExact(adopted,readFileSync(new URL('renderer-persistence-release.patch',base),'utf8'),mm.upstreamPath);assert.equal(sha(mid),releaseMid.outputSHA256);
 const names=['createPersistDiffMiddleware','acquireNativePersistenceFlushHold','checkNativePersistenceFlushHold','releaseNativePersistenceFlushHold'];const helperNames=['prepareNativePersistenceInertRelease','checkNativePersistenceInertRelease','armNativePersistenceInertRelease','failNativePersistenceInertRelease','createNativePersistenceAdoption','consumeNativePersistenceAdoption','finishNativePersistenceAdoption','failNativePersistenceAdoption','failNativePersistenceFlushAdoption','checkNativeAdoptionRecord','checkNativeAdoptionDownload','prepareNativePersistenceRegistrationRelease','checkNativePersistenceRegistrationRelease','armNativePersistenceRegistrationRelease','failNativePersistenceRegistrationRelease'];
 const ctx={nativeAdoptionHash:createHash,nativeAdoptionTypes:nativeTypes,Buffer,TextEncoder,computeStateDiff,getErrorMessageOrDefault:()=> 'fixture',log:()=>{},setTimeout:fn=>{if(timerFailure?.())throw Error('fixture timer');timerHook?.();if(timerSync)fn();timers.set(++timer,fn);return timer;},clearTimeout:id=>timers.delete(id)};
 const middleware=new Function(...Object.keys(ctx),executable(candidate('middleware',mid))+'\nreturn ({'+names.concat(baseline?[]:helperNames).join(',')+'});')(...Object.values(ctx));
 const adoptedRoot=applyExact(i.out,ap,am.upstreamPath);assert.equal(sha(adoptedRoot),am.outputSHA256);const releaseRoot=JSON.parse(readFileSync(new URL('renderer-registration-release.json',base))),root=applyExact(adoptedRoot,readFileSync(new URL('renderer-registration-release.patch',base),'utf8'),am.upstreamPath);assert.equal(sha(root),releaseRoot.outputSHA256);
 const rootContext={...middleware,nativeTypes,combineReducers:i.redux.combineReducers,createReducer:i.act.createReducer,enableBatching:i.batching.enableBatching,
 pick:(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]])),unknownToError:x=>x,deepMerge:i.deepMerge,setSafe:i.setSafe,deleteOrNop:i.deleteOrNop,getSafe:i.getSafe,rehydrate:i.rehydrate,setImmediate:fn=>notifications.push(fn),log:()=>{},...Object.fromEntries(['appReducer','devToolsReducer','downloadsReducer','loReducer','notificationsReducer','notificationSettingsReducer','sessionReducer','tableReducer','toolbarReducer','userReducer','windowReducer'].map(k=>[k,{reducers:{},defaults:{}}]))};
 // Passive test instrumentation retains ACTUAL returned source finalizers.
 for(const name of ['armNativePersistenceRegistrationRelease','armNativePersistenceInertRelease']){
  rootContext[name]=(...args)=>{const child=middleware[name](...args);observeArms?.(name,child);return child;};
 }
 const api=new Function(...Object.keys(rootContext),executable(candidate('root',root))+'\nreturn ({reducers,reserveNativeRendererTarget,checkNativeRendererTarget,getNativeRendererTargetStatus,bindNativeRendererStore'+',prepareNativeRendererTargetInertRelease,checkNativeRendererTargetInertRelease,armNativeRendererTargetInertRelease,failNativeRendererTargetInertRelease,adoptNativeRendererTarget,prepareNativeRendererTargetRelease,checkNativeRendererTargetRelease,armNativeRendererTargetRelease,failNativeRendererTargetRelease'+'});')(...Object.values(rootContext));
 const archive={state:'finished',game:['game'],localPath:'own.zip',size:12,fileMD5:'a'.repeat(32),other:{preserve:true},...row};
 const exts=[{path:['persistent','mods'],reducer:{defaults:absentGame?{}:{game:{}},reducers:{ADD:(s,p)=>i.setSafe(s,['game',p.id],p),REMOVE:(s,p)=>i.deleteOrNop(s,['game',p.id]),IMPURE:(s,p)=>{s.game.new.state=p;return s;},...extra}}},
 {path:['persistent','profiles'],reducer:{defaults:profiles,reducers:{FLAGS:(s,p)=>i.setSafe(s,[p.profile,'modState',p.id],{enabled:false})}}},
 {path:['persistent','downloads'],reducer:{defaults:{files:archiveRows??{archive,archive2:{...archive,localPath:"own2.zip"}}},reducers:{DOWNLOAD:(s,p)=>i.setSafe(s,['files','archive',p.key],p.value),...downloadExtra}}},
 {path:['settings'],reducer:{defaults:{},reducers:{SETTING:(s,p)=>i.setSafe(s,[p.key],p.value)}}}];
 const transport={sendDiff:(hive,ops)=>sent.push({hive,operations:structuredClone(ops)}),sendDiffAcknowledged:async batches=>{acks.push(structuredClone(batches));}};
 let actualMiddlewareAPI;const factory=middleware.createPersistDiffMiddleware(()=>getApi?getApi(transport):transport),enhancers=[api=>{actualMiddlewareAPI=api;return factory(api);}];if(outer)enhancers.push(outer);
 const store=i.redux.createStore(api.reducers(exts,()=>{}),i.redux.applyMiddleware(...enhancers));assert.equal(api.bindNativeRendererStore(store),true);store.dispatch({type:'NOOP'});
 const fire=()=>{for(const[id,fn]of [...timers]){timers.delete(id);fn();}};
 const life=new URL('./native-patches/vortex-2.9.1/',import.meta.url),managerPath='src/renderer/src/extensions/mod_management/InstallManager.ts';
 const graph=JSON.parse(readFileSync(new URL('./native-source-series.json',import.meta.url))),managerOriginal=graph.files.find(r=>r.path===managerPath);assert.ok(managerOriginal);
 let managerSource=execFileSync('git',['-C',repo,'show',m.upstreamCommit+':'+managerPath],{maxBuffer:2e6}).toString('utf8');assert.equal(sha(managerSource),managerOriginal.originalSHA256);
 for(const row of graph.patches.filter(r=>r.path===managerPath)){
  if(row.name==='native-manager-registration-release')break;
  assert.equal(row.packet,'lifecycle');const manifest=JSON.parse(readFileSync(new URL(row.name+'.json',life)));assert.equal(sha(managerSource),manifest.inputSHA256);managerSource=applyExact(managerSource,readFileSync(new URL(row.name+'.patch',life),'utf8'),managerPath);assert.equal(sha(managerSource),manifest.outputSHA256);
 }
 const rm=JSON.parse(readFileSync(new URL('native-manager-registration-release.json',life)));assert.equal(sha(managerSource),rm.inputSHA256);managerSource=applyExact(managerSource,readFileSync(new URL('native-manager-registration-release.patch',life),'utf8'),managerPath);assert.equal(sha(managerSource),rm.outputSHA256);
 class ProcessCanceled extends Error {}
 const managerGlobals={...api,randomBytes,utilTypes:nativeTypes,ProcessCanceled};
 for(const name of ['armNativeRendererTargetRelease','armNativeRendererTargetInertRelease']){
  managerGlobals[name]=(...args)=>{const child=api[name](...args);observeArms?.(name,child);return child;};
 }
 const Manager=new Function(...Object.keys(managerGlobals),extractClassDeclaration(candidate('manager',managerSource))+'\nreturn InstallManager;')(...Object.values(managerGlobals));
 // Actual source methods on a controlled prototype fixture; no constructor/host.
 const manager=Object.create(Manager.prototype);Object.assign(manager,{mApi:{getState:()=>managerState?managerState(store.getState()):store.getState()},mPendingInstalls:new Map(),mActiveInstalls:new Map(),mNativeInstallActivities:new Map(),mOptionalDownloadsInFlight:new Set(),mDependencyInstalls:{},mNativeRegistrationReleaseDepth:0,mNativeInertReleaseDepth:0});
 return {api,middleware,store,actualMiddlewareAPI,archive,sent,acks,fire,timers,manager,Manager,...i,
  async owners(modId='new'){const managerOwner=manager.reserveNativeInstallExclusion(),flush=await middleware.acquireNativePersistenceFlushHold(),root=api.reserveNativeRendererTarget('game',modId);return{root,flush,manager:managerOwner};},
  adopt(o,response=makeTrackedObservation()){api.adoptNativeRendererTarget(o.root,o.flush,response);},
  prepare(o){return manager.prepareNativeInertRelease(o.manager,o.root,o.flush);},
  check(ticket){manager.checkNativeInertRelease(ticket);},finalize(ticket){manager.finalizeNativeInertRelease(ticket);},
  prepareSuccess(o){return manager.prepareNativeRegistrationRelease(o.manager,o.root,o.flush);},
  finalizeSuccess(ticket){manager.finalizeNativeRegistrationRelease(ticket);}};
}
export function makeTrackedObservation({modId='new',archiveId='archive',operation='1',job='2',request='3',recordChange,markerChange,change,archive={}}={}) {
 const baseRecord={id:modId,state:'installed',type:'',installationPath:modId,archiveId};
 const projection={id:archiveId,state:'finished',game:['game'],localPath:'own.zip',size:12,fileMD5:'a'.repeat(32),archiveSHA256:'b'.repeat(64),...archive};
 const marker={schema:'native-tracked-mod-registration/2',operationId:'op_'+operation.repeat(32),nativeJobId:'exec_'+job.repeat(32),requestSHA256:request.repeat(64),planId:'4'.repeat(64),payloadSHA256:'5'.repeat(64),recordSHA256:sha(JSON.stringify(baseRecord)),archiveId,archiveSHA256:projection.archiveSHA256,downloadProjectionSHA256:sha(JSON.stringify(projection)),...markerChange};
 const record={...baseRecord,attributes:{__nmtNativeRegistration:marker},...recordChange},recordJSON=JSON.stringify(record);
 return JSON.stringify({schema:'native-tracked-mod-registration-observed/2',operationId:marker.operationId,nativeJobId:marker.nativeJobId,requestSHA256:marker.requestSHA256,recordSHA256:marker.recordSHA256,recordJSON,fullRecordSHA256:sha(recordJSON),commitObserved:true,readbackVerified:true,trackedAssociationVerified:true,trackedInstallComplete:false,effectsAllowed:false,installationPermit:false,powerLossPersistenceVerified:false,...change});
}


// Actual source candidates with real pinned Redux/stateDiff and actual manager class methods.
// Constructor/native/API/reducer registry are explicit inherited public-fixture facades.
const INERT_NAMES={middleware:'native-renderer-inert-flush-release',root:'native-renderer-inert-target-release',manager:'native-manager-inert-release'};
function candidate(name,baseline){return applyRendererCancellationStage(baseline,INERT_NAMES[name]);}
