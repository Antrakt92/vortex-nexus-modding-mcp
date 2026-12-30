// Trusted source controller only. Never accept an approved plan or interpreter
// from MCP arguments. The ordinary client supplies the authenticated read path.
import {settleReviewReads} from './settle-review-reads.mjs';
import path from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import paths from './paths.cjs';
import {remote} from './bridge.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {observeTrackedBinary} from './tracked-owner-persisted-readback.mjs';
import {readTrackedStockHost} from './tracked-owner-start.mjs';
import {assertTrackedOwnerRoots} from './tracked-owner-host.mjs';
import {checkRouteState,createTrackedWindowReader,readTrackedNativeStatus,readTrackedWindowState} from './tracked-owner-preflight.mjs';

const check=(value,code)=>{if(!value)throw Error('TRACKED_INTERRUPTED_SESSION_'+code);};
const allowed=new Set(['health','read_collection_health','read_native_host_activity','read_inventory_page',
  'read_native_preflight','read_collection_release_state','read_tracked_nexus_original','read_deployment_automation',
  'read_native_dialog','read_cleanup_inventory','read_local_install_readiness','reconcile_operation']);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function observeStock(plan,candidate){
  const env=process.env;
  const runtimeWorkspace=paths.workspace;
  check(process.platform==='win32' && runtimeWorkspace===plan.runtimeWorkspace
    && (env.NEXUS_RUNTIME_WORKSPACE===undefined
      || paths.absolute(env.NEXUS_RUNTIME_WORKSPACE,'NEXUS_RUNTIME_WORKSPACE')===runtimeWorkspace),'WORKSPACE');
  const userData=path.join(env.APPDATA,'Vortex');
  const stockExecutable=path.join(env.ProgramFiles,'Vortex','Vortex.exe');
  check(userData===plan.userData,'HOST');
  const file=path.join(userData,'plugins','vortex-agent','index.js');
  const {sha256:adapterSHA256,generation}=await observeOrdinary(file,16*1024**2);
  let binaries;
  if(candidate){
    check(path.isAbsolute(plan.resources) && path.resolve(plan.resources)===plan.resources
      && path.relative(path.join(path.dirname(plan.exe),'resources'),plan.resources)==='','CANDIDATE');
    const exeSHA256=await observeTrackedBinary(plan.exe);
    const appAsarSHA256=await observeTrackedBinary(path.join(plan.resources,'app.asar'));
    binaries={exeSHA256,appAsarSHA256};
  }
  const {listenerPid,processes}=readTrackedStockHost();
  return {runtimeWorkspace,userData,stockExecutable,adapterSHA256,generation,listenerPid,processes,...binaries};
}

async function sampleHost(plan,snapshot,observeHost,expected){
  assertTrackedOwnerRoots(plan);
  const intent=expected?.intent;
  const host=await observeHost(plan,Boolean(intent));
  const {listenerPid,processes}=host;
  const renderer=processes.find(row=>row.pid===listenerPid);
  const main=snapshot.main??processes.find(row=>row.role==='main');
  const executable=intent?plan.exe:host.stockExecutable;
  check(host.runtimeWorkspace===plan.runtimeWorkspace && host.userData===plan.userData
    && main?.exe===executable && host.adapterSHA256===snapshot.bundle
    && processes.every(p=>p.exe===executable && p.name.toLowerCase()==='vortex.exe')
    && same(processes.filter(p=>p.role==='main'),[main]) && renderer?.role==='renderer'
    && renderer.parent===main.pid && BigInt(renderer.generation)>=BigInt(main.generation),'HOST');
  if(expected){
    const {mainPid,mainGeneration,mainCreationCim}=expected.process;
    check(main.pid===mainPid && main.generation===mainGeneration && main.creationCim===mainCreationCim
      && typeof host.generation==='string' && /^\d+:[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(host.generation),'HOST');
    if(intent)check(listenerPid===intent.rendererPid && renderer.generation===intent.rendererGeneration
      && path.relative(plan.exe,host.stockExecutable)!=='' && host.exeSHA256===plan.exeSHA256
      && host.appAsarSHA256===plan.appAsarSHA256,'CANDIDATE');
  }
  return {main,renderer,adapter:host.adapterSHA256,generation:host.generation};
}

// A historical return proof cannot establish the current stock PID, adapter
// or automation state. Check both edges even for an empty or held remainder.
export function stockSession({signal,transport=remote,observeHost=observeStock}={}){
  const request=createTrackedWindowReader(async(method,params)=>{
    signal?.throwIfAborted();
    check(method==='tools/list' || method==='tools/call' && allowed.has(params.name),'READ_ONLY');
    const reply=await (transport===remote?remote(method,params,undefined,undefined,signal):transport(method,params));
    signal?.throwIfAborted();
    return reply;
  });
  async function call(name,args){
    const value=await request(name,args);
    if(name==='health')check(value?.protocol==='vortex-agent/1' && value.rendererAppVersion==='2.12.0','CONTEXT');
    return value;
  }
  async function sample(plan,snapshot,prior,expected){
    signal?.throwIfAborted();
    const host=prior?.host??await sampleHost(plan,snapshot,observeHost,expected);
    const {context}=snapshot;
    const scope={gameId:context.gameId,profileId:context.profileId};
    const readContext=async()=>{
      const health=await call('health',{});
      check(Object.keys(context).every(key=>same(context[key],health[key])),'CONTEXT');
      return health.inventoryMaxPageSize;
    };
    const maximum=await readContext();
    // Only stock has dialog and local-install admission. On the exact
    // update renderer read_deployment_automation.idle also requires an
    // empty dialog queue and no active collection.
    if(!expected?.intent){
      const hostProof=await call('read_local_install_readiness',{});
      check(hostProof.hostVersion==='2.12.0' && hostProof.sourceAdmissionVerified===true
        && hostProof.localArchiveInstallSupported===true && hostProof.nativeEffects===false,'ADMISSION');
      const dialog=await call('read_native_dialog',scope);
      check(dialog.schema==='native-dialog-readiness/1' && dialog.status==='empty'
        && dialog.queueSize===0 && same(dialog.eligibleActions,[]),'DIALOG');
    }
    const automation=await call('read_deployment_automation',scope);
    check(automation.pendingDeployment===plan.deploymentPending,'DEPLOYMENT');
    let extensions;
    const nativeRead=async(name,args)=>{
      const value=await call(name,args);
      if(name==='read_native_preflight'){
        const e=value.extensions;
        const adapters=e?.loadedRows?.filter(row=>row.effectiveId==='vortex-agent');
        const adapter=adapters?.[0],root=path.join(plan.userData,'plugins','vortex-agent');
        check(e?.available===true && e.complete===true && e.pendingRemovalCount===0
          && adapters?.length===1 && adapter.dynamic?.present===true && adapter.dynamic.value===true
          && adapter.path?.present===true && typeof adapter.path.value==='string'
          && path.isAbsolute(adapter.path.value) && path.resolve(adapter.path.value)===adapter.path.value
          && path.relative(root,adapter.path.value)==='','EXTENSIONS');
        extensions=digest(e);
      }
      return value;
    };
    const native=await readTrackedNativeStatus(expected?nativeRead:call,context,true,async promises=>{
      const settled=await settleReviewReads(promises);
      const failure=settled.find(item=>item.status==='rejected');
      if(failure)throw failure.reason;
      return settled.map(item=>item.value);
    });
    const state=await readTrackedWindowState(call,scope,plan.updateLocalDownloadIds);
    const stateSHA=digest(state);
    if(!expected || prior)check(stateSHA===snapshot.stateSHA,'STATE');
    checkRouteState(context,state,native,automation);
    const sample={host,automation,native,extensions,maximum,stateSHA,inventoryCount:state.raw.downloads.length};
    if(prior){
      check(same(sample,prior) && await readContext()===maximum,'DRIFT');
      check(same(host,await sampleHost(plan,snapshot,observeHost,expected)),'HOST');
    }
    signal?.throwIfAborted();
    return sample;
  }
  // The trusted launcher supplies a fresh, independent main process identity.
  // Only the candidate is bound to the renderer from the original intent.
  async function captureWindow(plan,context,start,expected){
    const snapshot={main:undefined,bundle:start.retainedBundleSHA256,manifest:plan.deploymentManifestSHA256,context};
    const before=await sample(plan,snapshot,undefined,expected);
    Object.assign(snapshot,{main:before.host.main,stateSHA:before.stateSHA,inventoryCount:before.inventoryCount});
    return {snapshot,finish:()=>sample(plan,snapshot,before,expected)};
  }
  const checkSession=(plan,snapshot,prior)=>sample(plan,snapshot,prior);
  return {read:call,checkSession,captureWindow,signal};
}
