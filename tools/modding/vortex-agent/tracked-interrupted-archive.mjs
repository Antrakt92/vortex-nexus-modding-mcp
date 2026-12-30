// Trusted in-process controller only. Never expose a caller-supplied plan,
// interpreter, filesystem path or archive authorization as an MCP argument.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {observeOrdinary} from './tracked-owner-close-readiness.mjs';
import {openInterruptedArchive} from './tracked-interrupted-update.mjs';

const check=(ok,code)=>{if(!ok)throw Error('TRACKED_ARCHIVE_'+code);};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// One bounded step. The worker cannot install a mod, clear an interlock,
// overwrite an existing record, rename an arbitrary path or remove a file.
const step=String.raw`import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import hashlib, json, os, struct, sys

def need(ok):
    if not ok: raise ValueError('archive evidence changed')

need(os.name == 'nt' and c.sizeof(c.c_void_p) == 8 and sys.version_info >= (3, 12))
p = json.load(sys.stdin.buffer)
base = Path(p['runtimeWorkspace']) / 'local-state' / 'vortex-agent-build'
out = base / ('tracked-owners-settled-' + p['sessionId'])
receipts = base / 'receipts'
parents = [receipts, receipts / 'native-dialog-control']
need(out == Path(p['settled']) and len(p['lanes']) == 2)
k = c.WinDLL('kernel32', use_last_error=True)
open_file = k.CreateFileW
open_file.argtypes = [w.LPCWSTR,w.DWORD,w.DWORD,c.c_void_p,w.DWORD,w.DWORD,w.HANDLE]
open_file.restype = w.HANDLE
k.GetFileInformationByHandleEx.argtypes = [w.HANDLE,c.c_int,c.c_void_p,w.DWORD]
k.SetFileInformationByHandle.argtypes = [w.HANDLE,c.c_int,c.c_void_p,w.DWORD]
k.ReadFile.argtypes = [w.HANDLE,c.c_void_p,w.DWORD,c.POINTER(w.DWORD),c.c_void_p]
k.CloseHandle.argtypes = [w.HANDLE]
handles = []
directories = {}

def query(handle, kind, size):
    data = c.create_string_buffer(size)
    need(k.GetFileInformationByHandleEx(handle,kind,data,size))
    return data.raw

def observe(file, folder, moving=False, metadata=False):
    # Metadata-only access skips share checks. Also request LIST_DIRECTORY
    # or READ_DATA to exclude renames and concurrent receipt writers.
    access = 0x81 if folder or metadata else 0x80000000
    if moving: access |= 0x10000
    h = open_file(str(file),access,3 if folder else 1,None,3,0x02200000,None)
    need(h != w.HANDLE(-1).value)
    handles.append(h)
    created,_,_modified,changed,attr = struct.unpack_from('<qqqqI',query(h,0,40))
    need(not attr & 0x400 and bool(attr & 0x10) == folder)
    volume,node,high = struct.unpack('<QQQ',query(h,18,24))
    need(not high and node)
    ns = lambda ticks: (ticks-116444736000000000)*100
    identity = f'{volume & 0xffffffff}:{node}:{ns(created)}'
    if folder: return identity,h
    _,size,links,pending,_ = struct.unpack_from('<qqIBB',query(h,1,24))
    need(not pending)
    if metadata:
        return identity, ':'.join(map(str,(ns(changed),ns(_modified),size,links)))
    need(links == 1 and 0 <= size <= 64 * 1024**2)
    if size == 0:
        need(not moving and str(file).endswith('.json.ready'))
        return h, identity + ':' + str(ns(changed)), hashlib.sha256(b'').hexdigest()
    body = c.create_string_buffer(size)
    count = w.DWORD()
    need(k.ReadFile(h,body,size,c.byref(count),None) and count.value == size)
    return h, identity + ':' + str(ns(changed)), hashlib.sha256(body.raw).hexdigest()

def pin(directory):
    for name in reversed((directory,*directory.parents)):
        if name not in directories: directories[name] = observe(name,True)
    return directories[directory][0]

def rename(h, destination):
    # FILE_RENAME_INFO on x64, no replacement of an existing destination.
    dest = str(destination).encode('utf-16-le')
    buf = struct.pack('<I4xQI',0,0,len(dest)) + dest + bytes(2)
    need(k.SetFileInformationByHandle(h,3,buf,len(buf)))

def encode(value):
    return (json.dumps(value,separators=(',',':'))+'\n').encode()

def stage(file, body, moving):
    with file.open('xb') as f:
        need(f.write(body) == len(body))
        f.flush()
        os.fsync(f.fileno())
    h,stamp,digest = observe(file,False,moving)
    need(digest == hashlib.sha256(body).hexdigest())
    return h,stamp,digest

def pending():
    return base / ('pending-' + p['sessionId'] + '-' + os.urandom(12).hex())

def save(name, value):
    h,stamp,_ = stage(pending(),encode(value),True)
    rename(h,out / name)
    need((out / name).lstat().st_ino == int(stamp.split(':')[1]))

def publish(directory, name, body):
    # An interrupted write must never occupy the canonical directory.
    # Windows requires the child handle closed for a directory rename.
    temp = pending()
    temp.mkdir()
    identity,folder = observe(temp,True,True)
    h,stamp,digest = stage(temp / name,body,False)
    need(os.listdir(temp) == [name])
    no_other_activity()
    need(handles.pop() == h and k.CloseHandle(h))
    rename(folder,directory)
    directories[directory] = (identity,folder)
    _,current,actual = observe(directory / name,False)
    need(stamp == current and digest == actual and os.listdir(directory) == [name])
    no_other_activity()

def exists(file):
    try:
        os.lstat(file)
        return True
    except FileNotFoundError:
        return False

# Pin prior evidence, including the first intent/result. A finished Cancel
# can leave a new receipt behind even after its control mutex is gone.
def hold_evidence():
    for parent,expected in zip(parents,p['controls']):
        need(pin(parent) == expected['root'])
        for name,identity,meta in expected['rows']:
            if meta is None: need(pin(parent / name) == identity)
            else: need(observe(parent / name,False,metadata=True) == (identity,meta))
    locks = {str(Path(e['intent'][n])) for e in p['lanes'] for n in ('source','destination')}
    for name,digest,stamp in p['pins']:
        if str(Path(name)) in locks: continue
        pin(Path(name).parent)
        _,generation,sha = observe(name,False)
        need(generation == stamp and sha == digest)

def no_other_activity(before_move=True):
    root = Path(p['journal']['root'])
    identity = pin(root)
    changed = struct.unpack_from('<q',query(directories[root][1],0,40),24)[0]
    need(f'{identity}:{(changed-116444736000000000)*100}' == p['journal']['rootGeneration'])
    for parent,expected in zip(parents,p['controls']):
        need(not exists(parent / 'unresolved.json'))
        if before_move:
            changed = struct.unpack_from('<q',query(directories[parent][1],0,40),24)[0]
            need(str((changed-116444736000000000)*100) == expected['changed'])
        names = {name for name,_,_ in expected['rows']}
        need(set(os.listdir(parent)) - {'mutation.lock'} == names)
    for entry in p['lanes']:
        intent = entry['intent']
        need(exists(intent['source']) != entry['moved'])
        need(exists(intent['destination']) == entry['moved'])

def archive():
    hold_evidence()
    if p['directoryId'] is not None:
        need(pin(out) == p['directoryId'])
        need(set(os.listdir(out)) == {Path(f).name for f,_,_ in p['pins'] if Path(f).parent == out})
    target = None
    for i,entry in enumerate(p['lanes']):
        info = entry['intent']
        name = info['lane']
        src,dst = Path(info['source']),Path(info['destination'])
        need(name == ('native-dialog','ordinary')[i] and src == parents[1-i] / 'mutation.lock')
        need(dst == out / (name + '.mutation.lock'))
        moving = not entry['moved'] and target is None
        h,stamp,digest = observe(dst if entry['moved'] else src,False,moving)
        need(stamp == entry['generation'] and digest == info['sha256'])
        if target is None and not entry['confirmed']: target = (h, entry)
    no_other_activity()
    if 'returnText' in p:
        # A separate approval publishes RETURN only. Keep both locks held.
        need(p['directoryId'] is None and not exists(out))
        need(all(not row['moved'] and not row['confirmed'] for row in p['lanes']))
        body = p['returnText'].encode('utf-8')
        need(hashlib.sha256(body).hexdigest() == p['terminal']['returnSHA256'])
        directory = base / ('tracked-owners-interrupted-' + p['sessionId'])
        publish(directory,'RETURN.json',body)
        return
    if p['directoryId'] is None:
        publish(out,'BINDING.json',encode(p['binding']))
    if target is None:
        save('INITIAL-CACHE.json' if p['terminal']['schema']=='tracked-cache-settlement/1' else 'INTERRUPTED.json',p['terminal'])
        return
    h,entry = target
    info = entry['intent']
    name = info['lane']
    if not entry['moved']:
        save(name + '.intent.json',dict(info,atUTC=p['atUTC']))
        no_other_activity()
        rename(h,info['destination'])
        entry['moved'] = True
        no_other_activity(False)
        need(Path(info['destination']).lstat().st_ino == int(entry['generation'].split(':')[1]))
    save(name + '.result.json',entry['result'])

try:
    archive()
finally:
    for handle in reversed(handles): k.CloseHandle(handle)
`;

async function perform(plan,progress,binding,signal,returnBytes){
  const interpreter=await observeOrdinary(plan.python,64*1024**2);
  check(interpreter.sha256===plan.pythonSHA256,'INTERPRETER');
  signal?.throwIfAborted();
  const {runtimeWorkspace,sessionId,python}=plan;
  const {settled,directoryId,lanes,terminal,controls,pins,journal}=progress;
  const data={runtimeWorkspace,sessionId,settled,directoryId,lanes,terminal,controls,pins,journal,binding,
    atUTC:new Date().toISOString(),returnText:returnBytes?.toString('utf8')};
  try{
    execFileSync(python,['-I','-S','-B','-c',step],{input:JSON.stringify(data),timeout:10000,
      windowsHide:true,env:{SystemRoot:process.env.SystemRoot},stdio:['pipe','ignore','pipe']});
  }catch{
    // Do not assume failure before rename. Another review must inspect
    // the original journal and both names before allowing any continuation.
    throw Error('TRACKED_ARCHIVE_RECONCILE_ORIGINAL');
  }
}

function position({lanes,settledSHA256}){
  if(settledSHA256)return 5;
  return lanes.reduce((total,x)=>total+Number(x.moved)+Number(x.confirmed),0);
}

// A dry review returns only counts and hashes. Supply its exact archiveSHA256
// and original bindingSHA256 in a separate authorized invocation. Reentry needs a
// new review of the reached position, never a repeated registration.
export async function recoverInterruptedSession(input,records,services={}){
  const source=structuredClone(input),physical=structuredClone(records);
  const {approval,bindingSHA256,returnApproval,signal,...reads}=services;
  const preparing=Object.hasOwn(source,'returnReview');
  check(preparing?source.returnReview && !Object.hasOwn(source,'returnSHA256')
    && approval===undefined && bindingSHA256===undefined:returnApproval===undefined,'INPUT');
  const {approvedPlan:plan}=source;
  check(process.platform==='win32' && typeof plan?.runtimeWorkspace==='string'
    && path.isAbsolute(plan.runtimeWorkspace) && path.resolve(plan.runtimeWorkspace)===plan.runtimeWorkspace
    && Object.keys(reads).every(k=>k==='transport'||k==='observeHost'),'INPUT');
  if(approval!==undefined)check(typeof bindingSHA256==='string','BINDING');
  signal?.throwIfAborted();
  const inspect=await openInterruptedArchive(source,physical,{...reads,signal,bindingSHA256});
  if(preparing){
    const {summary,progress,binding,stamp,returnBytes}=await inspect();
    const {returnReview,...original}=source;
    const {returnSHA256}=summary;
    const returnApprovalSHA256=hash({binding,stamp,checkpointSHA256:returnReview.checkpointSHA256});
    if(returnApproval===undefined)return {status:'return_review_required',returnBytes,summary:{...summary,
      status:'return_review_required',returnApprovalSHA256,launchSHA256:source.launchSHA256,archiveSteps:0}};
    check(returnApproval===returnApprovalSHA256,'RETURN_APPROVAL');
    await perform(plan,progress,binding,signal,returnBytes);
    // Reopen the persisted bytes from their fixed path before proposing any
    // moves. After an interrupted publication, reconcile with this same pin.
    return recoverInterruptedSession({...original,returnSHA256},physical,{...reads,signal});
  }
  return archiveSteps(plan,inspect,approval,signal);
}

async function archiveSteps(plan,inspect,approval,signal){
  let previous=-1,steps=0;
  for(;;){
    signal?.throwIfAborted();
    const {summary,progress,binding,stamp:receiptSHA256,complete}=await inspect();
    const {terminal,lanes,settledSHA256}=progress;
    const retained=hash(binding);
    const current=position(progress);
    check(previous===-1 || current===(previous===4?5:previous%2?previous+1:previous+2),'PROGRESS');
    const archiveSHA256=hash({binding,receiptSHA256,position:current,directoryId:progress.directoryId});
    signal?.throwIfAborted();
    if(settledSHA256){
      complete.summary.archiveSteps=steps;
      complete.summary.bindingSHA256=retained;
      return complete;
    }
    if(approval===undefined)return {status:'archive_review_required',summary:{...summary,
      status:'archive_review_required',archiveSHA256,bindingSHA256:retained,launchSHA256:terminal.launchSHA256,
      confirmedLanes:lanes.filter(l=>l.confirmed).length,movedLanes:lanes.filter(l=>l.moved).length,
      installedDisabled:terminal.installedDisabled,archiveSteps:0}};
    if(!steps)check(approval===archiveSHA256,'APPROVAL');
    await perform(plan,progress,binding,signal);
    previous=current;
    steps++;
  }
}

// Separate authority for a complete plain ZIP window. No operation here can
// replay registration, synthesize strict success, enable owners or deploy.
export async function archiveInitialCacheWindow(source,observations,records,options={}){
  const {approvedPlan:plan,requestIds,...pins}=structuredClone(source);
  const pair=structuredClone(observations),physical=structuredClone(records);
  const {approval,bindingSHA256,signal}=options;
  check(process.platform==='win32' && plan?.schema==='tracked-owner-launch/1'
    && /^[a-f0-9]{32}$/.test(plan.sessionId) && path.isAbsolute(plan.runtimeWorkspace)
    && path.resolve(plan.runtimeWorkspace)===plan.runtimeWorkspace
    && Object.keys(options).every(k=>['approval','bindingSHA256','signal'].includes(k))
    && (approval===undefined || typeof bindingSHA256==='string'),'INPUT');
  const {isDeepStrictEqual:same}=await import('node:util');
  const {parseStrictJSON}=await import('./strict-json.cjs');
  const {inspectInitialCacheWindowEvidence}=await import('./tracked-window-counts.mjs');
  const {inspectArchiveProgress}=await import('./tracked-archive-observation.mjs');
  const {checkStartup}=await import('./tracked-switch-review.mjs');
  const {verifyStock}=await import('./tracked-cache-stock.mjs');
  const {sessionId,runtimeWorkspace}=plan;
  const {launchSHA256,readbackSHA256,deploymentSHA256,stockSHA256}=pins;
  const root=path.dirname(path.resolve(pins.file));
  const settled=path.join(runtimeWorkspace,'local-state','vortex-agent-build','tracked-owners-settled-'+sessionId);
  const memo={};
  let retained;
  async function inspect(){
    const evidence=await inspectInitialCacheWindowEvidence(pins,pair);
    check(same(evidence.plan,plan),'PLAN');
    checkStartup(evidence);
    const {counts,review,window,stock,baseline,post,journal}=evidence;
    const original=new Map();
    for(const entry of [...evidence.receiptPins,...journal.pins]){
      check(!original.has(entry[0]) || same(original.get(entry[0]),entry),'CHANGED');
      original.set(entry[0],entry);
    }
    const before=path.join(root,'baseline.json');
    const data=await observeOrdinary(before,64*1024**2);
    check(data.sha256===plan.preflightSHA256,'BASELINE');
    const baselinePin=[before,data.sha256,data.generation];
    const files=[...original.values(),baselinePin];
    const originalSHA256=hash([journal.rootGeneration,files]);
    const terminal={schema:'tracked-cache-settlement/1',sessionId,launchSHA256,stockSHA256,
      readbackSHA256,deploymentSHA256,installedDisabled:counts.installedDisabled,
      initialCaches:counts.initialCaches,strictReadbackRefused:true,strictCode:counts.strictCode,
      ordinaryLockArchived:true,dialogLockArchived:true,retryAllowed:false};
    const observeProgress=async()=>{
      const archivePins=[];
      const load=async(file,pin)=>{
        const item=await observeOrdinary(file,16384);
        check(pin===undefined || item.sha256===pin,'PIN');
        archivePins.push([file,item.sha256,item.generation]);
        return {row:parseStrictJSON(item.buffer,{maxBytes:16384,maxTokens:1000}),
          generation:item.generation,sha256:item.sha256};
      };
      const progress=await inspectArchiveProgress({root,settled,sessionId,stock,review,window,
        launchSHA256,readbackSHA256,deploymentSHA256},{after:post,baseline},load,terminal);
      return {progress,archivePins};
    };
    const observed=await observeProgress();
    const {progress}=observed;
    const live=await verifyStock({...evidence,requestIds,baselineBytes:data.buffer,signal},pair,physical,memo);
    check(/^\d+:[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(live.generation),'ADAPTER');
    await evidence.revalidate();
    // A preview or terminal read has no subsequent worker holding handles.
    // Reopen both lanes, controls and archive files after the stock round trip.
    for(const [file,pin,generation] of [baselinePin,live.manifestPin]){
      const current=await observeOrdinary(file,64*1024**2);
      check(current.sha256===pin && current.generation===generation,'CHANGED');
    }
    check(same(observed,await observeProgress()),'CHANGED');
    files.push(...observed.archivePins,live.manifestPin);
    const binding={schema:'tracked-cache-archive/1',sessionId,launchSHA256,originalSHA256,
      pairSHA256:hash(pair),requestsSHA256:hash(requestIds),physicalSHA256:live.physicalSHA256,
      adapterGeneration:live.generation,manifestGeneration:live.manifestPin[2],
      controlsSHA256:hash(progress.controls.map(({root,rows})=>[root,rows]))};
    if(progress.directoryId!==null || bindingSHA256!==undefined)check(hash(binding)===bindingSHA256,'BINDING');
    retained??=binding;
    check(same(binding,retained) && same(progress.binding,progress.directoryId===null?null:binding),'BINDING');
    progress.journal={root,rootGeneration:journal.rootGeneration};
    progress.pins=files;
    const summary={initialCaches:counts.initialCaches,installedDisabled:counts.installedDisabled,
      strictReadbackRefused:true,strictCode:counts.strictCode,retryAllowed:false};
    const status='initial_cache_settled';
    return {summary,progress,binding,stamp:hash(files),complete:{status,
      summary:{...summary,status,settledSHA256:progress.settledSHA256}}};
  }
  return archiveSteps(plan,inspect,approval,signal);
}
