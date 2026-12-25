// Trusted source controller only. Never accept an approved plan or interpreter
// from MCP arguments. The ordinary client supplies the authenticated read path.
import path from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import paths from './paths.cjs';
import {remote} from './bridge.mjs';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {readTrackedStartupProcesses,readTrackedStockListener} from './tracked-owner-start.mjs';
import {assertTrackedOwnerRoots} from './tracked-owner-host.mjs';
import {checkRouteState,createTrackedWindowReader,readTrackedNativeStatus,readTrackedWindowState} from './tracked-owner-preflight.mjs';

const check=(value,code)=>{if(!value)throw Error('TRACKED_INTERRUPTED_SESSION_'+code);};
const allowed=new Set(['health','read_collection_health','read_native_host_activity','read_inventory_page',
  'read_native_preflight','read_collection_release_state','read_tracked_nexus_original','read_deployment_automation',
  'read_native_dialog','read_local_install_readiness','reconcile_operation']);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function observeStock(plan){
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
  const listenerPid=readTrackedStockListener();
  const processes=readTrackedStartupProcesses();
  check(listenerPid===readTrackedStockListener(),'HOST');
  return {runtimeWorkspace,userData,stockExecutable,adapterSHA256,generation,listenerPid,processes};
}

async function sampleHost(plan,snapshot,observeHost){
  const {main}=snapshot;
  assertTrackedOwnerRoots(plan);
  const host=await observeHost(plan);
  const {listenerPid,processes}=host;
  const renderer=processes.find(row=>row.pid===listenerPid);
  check(host.runtimeWorkspace===plan.runtimeWorkspace && host.userData===plan.userData
    && main.exe===host.stockExecutable && host.adapterSHA256===snapshot.bundle
    && processes.every(p=>p.exe===main.exe && p.name.toLowerCase()==='vortex.exe')
    && same(processes.filter(p=>p.role==='main'),[main]) && renderer?.role==='renderer'
    && renderer.parent===main.pid && BigInt(renderer.generation)>=BigInt(main.generation),'HOST');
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
  async function checkSession(plan,snapshot,prior){
    signal?.throwIfAborted();
    const host=prior?.host??await sampleHost(plan,snapshot,observeHost);
    const {context}=snapshot;
    const scope={gameId:context.gameId,profileId:context.profileId};
    const readContext=async()=>{
      const health=await call('health',{});
      check(Object.keys(context).every(key=>same(context[key],health[key])),'CONTEXT');
      return health.inventoryMaxPageSize;
    };
    const maximum=await readContext();
    // Admission also verifies the official exe and app.asar with the loaded
    // adapter. No local archive is offered for installation.
    const hostProof=await call('read_local_install_readiness',{});
    check(hostProof.hostVersion==='2.12.0' && hostProof.sourceAdmissionVerified===true
      && hostProof.localArchiveInstallSupported===true && hostProof.nativeEffects===false,'ADMISSION');
    const dialog=await call('read_native_dialog',scope);
    check(dialog.schema==='native-dialog-readiness/1' && dialog.status==='empty'
      && dialog.queueSize===0 && same(dialog.eligibleActions,[]),'DIALOG');
    const automation=await call('read_deployment_automation',scope);
    check(automation.pendingDeployment===plan.deploymentPending,'DEPLOYMENT');
    const native=await readTrackedNativeStatus(call,context,true,async promises=>{
      const settled=await Promise.allSettled(promises);
      const failure=settled.find(item=>item.status==='rejected');
      if(failure)throw failure.reason;
      return settled.map(item=>item.value);
    });
    const state=await readTrackedWindowState(call,scope,plan.updateLocalDownloadIds);
    check(digest(state)===snapshot.stateSHA,'STATE');
    checkRouteState(context,state,native,automation);
    const sample={host,automation,native,maximum};
    if(prior){
      check(same(sample,prior) && await readContext()===maximum,'DRIFT');
      check(same(host,await sampleHost(plan,snapshot,observeHost)),'HOST');
    }
    signal?.throwIfAborted();
    return sample;
  }
  return {read:call,checkSession,signal};
}
