'use strict';
// Private native driver: synthetic paths only. Never load into ordinary Vortex.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { isDeepStrictEqual } = require('node:util');
const input = require('./input.json');
const { actions, selectors, util } = require('@nexusmods/vortex-api');
const root = input.root, G = 'cyberpunk2077', P = 'native-agent-fixture';
const must = (ok, code) => { if (!ok) throw Error(code); };
// Independent fixture assertions: no identifiers or native payload in diagnostics.
function diagnosticProof(value, completed = false) {
  const phases = ['preflight', 'package', 'import', 'import_settle', 'install', 'native_hook', 'staged_proof', 'finalizing_receipt'];
  const metrics = ['context_checks', 'archive_proof', 'host_admission', 'metadata', 'native_import', 'import_settle', 'native_install', 'staged_proof', 'receipt_commit'];
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const numeric = v => Number.isSafeInteger(v) && v >= 0;
  must(exact(value, ['schema', 'phase', 'state', 'waitReason', 'reason', 'elapsedMs', 'budgetMs', 'remainingMs',
    'effectsMayHaveOccurred', 'nativeMayContinue', 'phaseTimes', 'metrics']) && value.schema === 'install-diagnostics/1'
    && phases.includes(value.phase) && ['running', 'finalizing', 'completed', 'failed_before_effect', 'held'].includes(value.state)
    && ['none', 'source_proof', 'metadata_reply', 'import_callback', 'download_finished', 'install_callback', 'receipt_commit'].includes(value.waitReason)
    && ['none', 'deadline', 'stage_timeout', 'native_failure', 'operation_error', 'receipt_cleanup'].includes(value.reason)
    && ['elapsedMs', 'budgetMs', 'remainingMs'].every(k => numeric(value[k])) && value.budgetMs > 0
    && value.remainingMs === Math.max(0, value.budgetMs - value.elapsedMs)
    && typeof value.effectsMayHaveOccurred === 'boolean' && typeof value.nativeMayContinue === 'boolean'
    && exact(value.phaseTimes, phases) && phases.every(k => numeric(value.phaseTimes[k]))
    && exact(value.metrics, metrics) && metrics.every(k => exact(value.metrics[k], ['calls', 'totalMs'])
      && numeric(value.metrics[k].calls) && numeric(value.metrics[k].totalMs)), 'INSTALL_DIAGNOSTICS_SCHEMA_INVALID');
  if (completed) {
    must(value.state === 'completed' && value.phase === 'finalizing_receipt' && value.reason === 'none'
      && value.waitReason === 'none' && value.effectsMayHaveOccurred && !value.nativeMayContinue, 'INSTALL_DIAGNOSTICS_NOT_COMPLETED');
    must(metrics.every(k => value.metrics[k].calls >= 1) && value.metrics.archive_proof.calls === 2
      && ['native_import', 'import_settle', 'native_install', 'staged_proof', 'receipt_commit'].every(k => value.metrics[k].calls === 1),
    'INSTALL_DIAGNOSTICS_COUNTS_INVALID');
  }
}
const stock212 = input.hostVersion === '2.12.0';
const reviewedModernStock = stock212 || input.hostVersion === '2.11.0';
const namedArchiveOrder = reviewedModernStock || input.hostVersion === '2.10.1';
const archiveOrderId = namedArchiveOrder ? 'cyberpunk2077-archive' : undefined;
const expectedOrder = namedArchiveOrder
  ? [input.payloadPath, ...(input.planPackages || []).map(item => item.payloadPath)].map(file => path.basename(file)).sort()
  : [];
const orderSourceBlobs = namedArchiveOrder ? {
  profiles: stock212 ? '938dee701269dfa8adffb6e3e13d8e719c419329'
      : reviewedModernStock ? '8093d79474e8dafdfdd66c3e52a9588b1b8ee624' : '6e8ba559e24efe4522019f41211469336f5e39fc',
  installManager: stock212 ? '3b1f0ed14ac1f5b3709e991c801566e59c0638dd'
      : reviewedModernStock ? 'e4f9054700ed02e6d344489d958092ce0212f74a' : '41889630b3ebc826e3ef8e3847bc6706bee9fa48',
  activity: '250cf30f897938ed1705cfec654b3b6b4f79d598', loadOrder: '493e510f653e5736de484e143dde7e57fd77a18e',
  loadOrderAction: '7ab7ff28037ab6a143cb783f8ede85145f617854',
  namedLoadOrderReducer: stock212 ? '631c2daa4e96f6080fdfe79576ebaf0505906e68' : '02675b153879c7cc809dcb3f59fe36c6b4cefeb5',
  validationAction: '3546403b98078e3e8904c1c99a6ddc4b04a04603',
  reduxWatcher: '5bde67b43af3c10ca70297129539e5ba1819cb8b',
} : {
  profiles: '4b4cddc08c29f5fa2d78b0e7f59ebea8dc3380c1', installManager: '6f847f3f878a0f8a8082b827d8b2bc4ebbcbe221',
  activity: '250cf30f897938ed1705cfec654b3b6b4f79d598', loadOrder: '8f3044cc73c8d97629da3f4f304382eb7fe71149',
  loadOrderAction: 'b8f88de149399ed01d346ae8e6b4788438078f30',
};
function observeProfileLoadOrder() {
  const orders = new Map([[archiveOrderId, { ids: expectedOrder, written: false, validated: false, validationRequired: false }]]);
  if (namedArchiveOrder) orders.set('cyberpunk2077-redmod', { ids: [], written: false, validated: false, validationRequired: false });
  const observations = [];
  const idsOf = entries => !Array.isArray(entries) ? null : {
    count: entries.length,
    rows: entries.slice(0, 12).map(entry => expectedOrder.includes(entry?.id)
      ? { id: entry.id, named: entry.name === entry.id, enabled: entry.enabled === true, managed: entry.modId !== undefined }
      : { id: '<unexpected fixture entry>' }),
  };
  const exactOrder = (entries, ids) => Array.isArray(entries) && entries.length === ids.length
    && entries.every((entry, i) => entry?.id === ids[i] && entry.name === ids[i]
      && entry.enabled === true && entry.modId === undefined);
  const stored = (state, id) => namedArchiveOrder
    ? state.persistent.loadOrders?.[P]?.[id] : state.persistent.loadOrder?.[P];
  return {
    observe(action, previousState) {
      const payload = action?.payload;
      if (payload?.profileId !== P) return;
      const order = orders.get(payload.loadOrderId);
      if (observations.length < 24 && ['SET_FB_LOAD_ORDER', 'SET_FB_VALIDATION_RESULT'].includes(action.type)) {
        observations.push({ type: action.type, id: order ? payload.loadOrderId ?? null : '<unexpected load order>',
          ...(action.type === 'SET_FB_LOAD_ORDER' ? { entries: idsOf(payload.loadOrder) }
            : { valid: payload.result === undefined }) });
      }
      if (!order) return;
      if (action.type === 'SET_FB_LOAD_ORDER') {
        order.written = exactOrder(payload.loadOrder, order.ids);
        if (namedArchiveOrder) {
          // ReduxWatcher uses deep equality, so an unchanged refresh never
          // reaches the named load-order change handler or validator.
          order.validationRequired = !isDeepStrictEqual(stored(previousState, payload.loadOrderId), payload.loadOrder);
          order.validated = false;
        }
      } else if (order.written && action.type === 'SET_FB_VALIDATION_RESULT' && payload.result === undefined) {
        order.validated = true;
      }
    },
    settled(state) {
      return [...orders].every(([id, order]) => order.written
        && (!order.validationRequired || order.validated) && exactOrder(stored(state, id), order.ids));
    },
    diagnostics(state) {
      return { observations, orders: [...orders].map(([id, order]) => ({
        id: id ?? null, expected: order.ids, written: order.written, validated: order.validated,
        validationRequired: order.validationRequired, persisted: idsOf(stored(state, id)),
      })) };
    },
    proof() {
      return { loadOrderCompletionObserved: true, sourceBlobs: orderSourceBlobs,
        ...(namedArchiveOrder ? { namedLoadOrders: [...orders].map(([id, order]) => ({
          id, entries: order.ids, validationRequired: order.validationRequired, validationObserved: order.validated,
        })) } : {}) };
    },
  };
}
const norm = p => path.resolve(p).toLowerCase();
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function verifyPlanClientSources() {
  const sourceRoot = input.planClientRoot, pins = input.planClientSources;
  const isolatedClient=input.trackedBatchProbe || input.trackedRemainderProbe || input.ownerSwitchProbe || input.trackedSwitchProbe;
  if (isolatedClient) must(sourceRoot===contained(path.join(root,'batch-client'))
    && pins?.['session.mjs'] && pins['plan-journal.mjs'] && pins['bridge.mjs'] && pins['tracked-batch.cjs']
    && isDeepStrictEqual(fs.readdirSync(sourceRoot).sort(),Object.keys(pins).sort()),
    'FIXTURE_BATCH_CLIENT_SCOPE');
  must(typeof sourceRoot === 'string' && path.isAbsolute(sourceRoot) && pins && typeof pins === 'object'
    && Object.keys(pins).length > 0 && Object.keys(pins).length <= 64, 'FIXTURE_CLIENT_SOURCE_SCOPE');
  const entry = input.wizardProbe?.releaseCaptureProbe ? 'collect-release-state.mjs' : 'session.mjs';
  const seen = new Set(), pending = [entry];
  if (input.wizardProbe?.privateStage?.reuse?.recoverAfterRefusal) pending.push('prepare-reuse-review.mjs');
  while (pending.length) {
    const relative = pending.pop(); if (seen.has(relative)) continue;
    must(/^[a-zA-Z0-9_.-]+\.(?:mjs|cjs|json)$/.test(relative) && pins[relative], 'FIXTURE_CLIENT_SOURCE_SCOPE');
    const file = path.join(sourceRoot, relative);
    for (let p = file; ; p = path.dirname(p)) { must(!fs.lstatSync(p).isSymbolicLink(), 'FIXTURE_CLIENT_SOURCE_REPARSE'); if (p === path.dirname(p)) break; }
    const stat = fs.statSync(file, { bigint: true });
    must(stat.isFile() && (!isolatedClient || stat.nlink===1n)
      && stat.size <= 1024n * 1024n && sha(file) === pins[relative].sha256
      && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') === pins[relative].generation,
    'FIXTURE_CLIENT_SOURCE_CHANGED');
    seen.add(relative);
    if (relative.endsWith('.json')) continue;
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(|\brequire\s*\(|\bnew\s+Worker\s*\(\s*new\s+URL\s*\()\s*['"]([^'"]+)['"]/g)) {
      if (match[1].startsWith('node:')) continue;
      must(/^\.\/[a-zA-Z0-9_.-]+\.(?:mjs|cjs|json)$/.test(match[1]), 'FIXTURE_CLIENT_EXTERNAL_IMPORT');
      pending.push(match[1].slice(2));
    }
  }
  must(seen.size === Object.keys(pins).length && Object.keys(pins).every(key => seen.has(key)), 'FIXTURE_CLIENT_SOURCE_CLOSURE');
}
function contained(p) {
  const rel = path.relative(root, p);
  must(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'FIXTURE_PATH_ESCAPE');
  let current = root;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    try { must(!fs.lstatSync(current).isSymbolicLink(), 'FIXTURE_REPARSE_POINT'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return p;
}
const diskProof = p => {
  contained(p); const s = fs.statSync(p, { bigint: true });
  return { path: p, size: Number(s.size), sha256: sha(p), filesystemId: `${s.dev}:${s.ino}`, links: Number(s.nlink) };
};
const wait = async (fn, code) => {
  const deadline = Date.now() + 45000;
  while (!fn()) { must(Date.now() < deadline, code); await new Promise(r => setTimeout(r, 200)); }
};
const bounded = (promise, code, ms = 90000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(code)), ms); })]).finally(() => clearTimeout(timer));
};
function native(api, name, args) {
  return bounded(new Promise((resolve, reject) => {
    const cb = (err, value) => err ? reject(Error('NATIVE_EVENT_FAILED_' + name)) : resolve(value);
    try { must(api.events.emit(name, ...args(cb)), 'NO_NATIVE_LISTENER_' + name); } catch (err) { reject(err); }
  }), 'NATIVE_EVENT_TIMEOUT_' + name);
}
// Synthetic Nexus downloads in a private database. Each setup import
// precedes the measured transaction and never uses MCP import.
function scriptsZip(rows) {
  const {crc32,deflateRawSync}=require('node:zlib');
  const chunks=[],headers=[];
  let offset=0;
  for (const [file,body] of rows) {
    const name=Buffer.from(file),data=Buffer.from(body),packed=deflateRawSync(data);
    const local=Buffer.alloc(30),central=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
    local.writeUInt32LE(crc32(data),14);local.writeUInt32LE(packed.length,18);
    local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);
    local.copy(central,6,4,30);
    central.writeUInt32LE(0x01a40000,38);central.writeUInt32LE(offset,42);
    chunks.push(local,name,packed);headers.push(central,name);
    offset+=local.length+name.length+packed.length;
  }
  const end=Buffer.alloc(22),table=Buffer.concat(headers);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(rows.length,8);end.writeUInt16LE(rows.length,10);
  end.writeUInt32LE(table.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...chunks,table,end]);
}

function scriptsRar5(rows) {
  const {crc32}=require('node:zlib');
  const checksum=bytes=>{
    const field=Buffer.alloc(4);
    field.writeUInt32LE(crc32(bytes));
    return field;
  };
  // Every integer in this synthetic recipe fits a single RAR5 vint.
  const header=body=>{
    must(body.length<128,'FIXTURE_RAR5_HEADER_LENGTH');
    const checked=Buffer.concat([Buffer.from([body.length]),body]);
    return Buffer.concat([checksum(checked),checked]);
  };
  const chunks=[Buffer.from('526172211a070100','hex'),header(Buffer.from([1,0,0]))];
  for (const [file,body] of rows) {
    const name=Buffer.from(file),data=Buffer.from(body);
    must(name.length<128 && data.length<128,'FIXTURE_RAR5_MEMBER_LENGTH');
    chunks.push(header(Buffer.concat([
      Buffer.from([2,2,data.length,4,data.length,32]),checksum(data),Buffer.from([0,0,name.length]),name,
    ])),data);
  }
  return Buffer.concat([...chunks,header(Buffer.from([5,0,0]))]);
}

async function seedTrackedArchive(api,boundary,rar5,tweaks=false) {
  boundary();
  must(stock212 && process.env.NEXUS_RUNTIME_WORKSPACE===root && process.env.NEXUS_WORKSPACE===root
    && sha(__filename)===input.fixtureWorkerSha256,'FIXTURE_TRACKED_SOURCE');
  const state=()=>api.getState().persistent;
  const scripts=Array.from({length:34},(_,i)=>tweaks
    ? ['r6/tweaks/McpBatch/file'+i+'.yaml','# synthetic batch member '+i+'\n']
    : ['r6/scripts/McpFixture/file'+i+'.reds','// synthetic fixture member '+i+'\n']);
  const doc=tweaks?['LICENSE.txt','Synthetic archive-only license\n']:['ReadMe.txt','Synthetic archive-only document\n'];
  const modId=tweaks?'Fixture Tweaks-990003-1-0':'Fixture Scripts-990001-1-0',name=modId+(rar5?'.rar':'.zip');
  const file=contained(path.join(root,'inbox',name));
  const bytes=(rar5?scriptsRar5:scriptsZip)([...scripts,doc]);
  fs.writeFileSync(file,bytes,{flag:'wx'});
  const imported=await native(api,'import-downloads',cb=>[[file],ids=>cb(null,ids),true]);
  must(Array.isArray(imported) && imported.length===1 && /^[A-Za-z0-9_-]{1,128}$/.test(imported[0]),'FIXTURE_TRACKED_IMPORT_IDS');
  const [downloadId]=imported;
  const download=()=>state().downloads.files[downloadId];
  await wait(()=>download()?.state==='finished' && !!download().fileMD5,'FIXTURE_TRACKED_IMPORT');
  const original=diskProof(path.join(input.downloads,name));
  must(original.sha256===sha(file) && download().localPath===name,'FIXTURE_TRACKED_ORIGINAL');
  const ids=tweaks?{modId:990003,fileId:990004}:{modId:990001,fileId:990002};
  const title=tweaks?'Private Synthetic Tweaks':'Private Synthetic Scripts';
  for (const [key,value] of Object.entries({...ids,source:'nexus',ids,'nexus.ids':{...ids,gameId:G},
    'nexus.modInfo':{name:title,mod_id:ids.modId,version:'1.0'},
    'nexus.fileInfo':{name:title,file_id:ids.fileId,version:'1.0'},
    meta:{domainName:G,details:ids}})) api.store.dispatch(actions.setDownloadModInfo(downloadId,key,value));
  return {scripts,document:doc[0],modId,original,source:{downloadId,nexusModId:ids.modId,nexusFileId:ids.fileId,
    size:bytes.length,sha256:original.sha256}};
}

async function waitTrackedIdle(token,boundary) {
  const deadline=Date.now()+20000;
  while(true) {
    boundary();
    const status=await rpc(token,'read_deployment_automation',{gameId:G,profileId:P});
    if(status.idle && !status.pendingDeployment) return;
    must(Date.now()<deadline,'FIXTURE_TRACKED_NOT_IDLE');
    await new Promise(resolve=>setTimeout(resolve,200));
  }
}

function trackedContext(health) {
  return Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds']
    .map(key=>[key,health[key]]));
}

async function trackedArchiveProbe(api,token,health,boundary,note) {
  const state=()=>api.getState().persistent;
  const rar5=input.trackedRar5Probe===true;
  const readPlan=rar5?'read_tracked_nexus_rar5_plan':'read_tracked_nexus_zip_plan';
  const install=rar5?'install_tracked_nexus_rar5':'install_tracked_nexus_zip';
  const errorPrefix=rar5?'TRACKED_RAR5_':'TRACKED_ZIP_';
  const phase=rar5?'tracked-rar5':'tracked-zip';
  const {scripts,modId,original,source}=await seedTrackedArchive(api,boundary,rar5);
  const {downloadId}=source;
  const requestId=input.runId+'_tracked_install';
  const context=trackedContext(health);
  const base={...context,...source};
  const idle=()=>waitTrackedIdle(token,boundary);
  await idle();
  const prior=structuredClone({mods:state().mods,profiles:state().profiles,downloads:state().downloads.files});
  let imports=0,dispatches=0;
  const imported=()=>imports++;
  const installed=(game,id,owner)=>{
    must(game===G && id===downloadId && owner===modId,'FIXTURE_TRACKED_DISPATCH');
    dispatches++;
  };
  api.events.on('import-downloads',imported);
  api.events.on('will-install-mod',installed);
  const manifest=contained(path.join(input.game,'vortex.deployment.json'));
  const manifestHash=()=>fs.existsSync(manifest)?sha(manifest):null;
  const oldManifest=manifestHash();
  try {
    const attempt=await rpc(token,readPlan,{...base,sha256:'0'.repeat(64)},['PACKAGE_PIN_MISMATCH']);
    must(attempt.refused==='PACKAGE_PIN_MISMATCH' && dispatches===0,'FIXTURE_TRACKED_HASH');
    const plan=await rpc(token,readPlan,base);
    must(plan.modId===modId && plan.downloadId===downloadId && plan.archiveFiles===35
      && plan.documentFiles===1 && plan.payloadFilesVerified===34 && plan.nativeEffects===false
      && plan.archiveCRCVerified===true && plan.archiveOnlyDocuments===true
      && plan.unclaimedAcrossGames===true && plan.conflictsChecked===true,'FIXTURE_TRACKED_PLAN');
    note(phase+'-plan',{plan});
    const args={...base,modId,reviewSHA256:plan.reviewSHA256,requestId};
    const stale={...args,requestId:input.runId+'_tracked_stale',reviewSHA256:'0'.repeat(64)};
    const rejected=await rpc(token,install,stale,[errorPrefix+'REVIEW_CHANGED']);
    const held=await rpc(token,'reconcile_operation',{requestId:stale.requestId});
    must(rejected.refused===held.failure?.errorCode && held.failure.effectsMayHaveOccurred===false
      && held.completion===null && held.interlock===null && held.trackedInstall?.archiveVerified===true
      && held.trackedInstall.installed===false && !held.trackedInstall.replayAllowed
      && dispatches===0 && imports===0 && !state().mods[G][modId]
      && !fs.existsSync(contained(path.join(input.stage,modId))),'FIXTURE_STALE_INSTALL');
    const fresh=await rpc(token,readPlan,base);
    must(isDeepStrictEqual(fresh,plan),'FIXTURE_TRACKED_REVIEW_CHANGED');
    const result=await rpc(token,install,args,[],true);
    must(result.operation===install && result.requestId===requestId && result.reviewSHA256===plan.reviewSHA256
      && result.modId===modId && result.enabled===false && result.downloadId===downloadId && result.documentFiles===1
      && result.payloadFilesVerified===34 && result.operationCompleted===true,'FIXTURE_TRACKED_INSTALL');
    const duplicate=await rpc(token,install,args,[errorPrefix+'REQUEST_EXISTS_RECONCILE']);
    const status=await rpc(token,'reconcile_operation',{requestId});
    must(status.terminalOperationVerified && status.trackedInstall?.stagedBytesVerified && status.trackedInstall.archiveVerified
      && status.trackedInstall.installed && status.trackedInstall.disabled && status.trackedInstall.soleOwnerVerified
      && status.trackedInstall.replayAllowed===false && status.interlock===null && status.failure===null
      && duplicate.refused===errorPrefix+'REQUEST_EXISTS_RECONCILE','FIXTURE_TRACKED_RECONCILE');
    const again=await rpc(token,readPlan,base,['TRACKED_ORIGINAL_IN_USE']);
    must(again.refused==='TRACKED_ORIGINAL_IN_USE','FIXTURE_TRACKED_REINSTALL');
    const current=structuredClone({mods:state().mods,profiles:state().profiles,downloads:state().downloads.files});
    must(current.profiles[P].modState?.[modId]?.enabled!==true && current.mods[G][modId]?.archiveId===downloadId
      && current.mods[G][modId].state==='installed' && current.downloads[downloadId]?.installed?.modId===modId,
      'FIXTURE_TRACKED_DISABLED');
    delete current.mods[G][modId]; delete current.profiles[P].modState[modId]; delete current.downloads[downloadId].installed;
    must(isDeepStrictEqual(prior,current) && oldManifest===manifestHash() && imports===0 && dispatches===1,
      'FIXTURE_TRACKED_PRESERVATION');
    for(const [rel,data] of scripts) {
      must(sha(contained(path.join(input.stage,modId,rel)))===crypto.createHash('sha256').update(data).digest('hex')
        && !fs.existsSync(contained(path.join(input.game,rel))),'FIXTURE_TRACKED_STAGE');
    }
    const step=async(suffix,enabled)=>{
      boundary();
      const isFlag=enabled!==undefined;
      const outcome=await rpc(token,isFlag?'set_mods_enabled':'deploy_mods',
        {...context,requestId:input.runId+'_tracked_'+suffix,...(isFlag?{modIds:[modId],enabled}:{})},[],true);
      must(outcome.operationCompleted && (!isFlag || state().profiles[P].modState[modId].enabled===enabled),
        'FIXTURE_TRACKED_STEP');
    };
    await step('enable',true);
    await step('deploy');
    const deployed=JSON.parse(fs.readFileSync(manifest));
    must(deployed.files.length===34,'FIXTURE_TRACKED_MANIFEST');
    let hardlinks=0;
    for(const [rel] of scripts) {
      const via=diskProof(path.join(input.game,rel)),source=diskProof(path.join(input.stage,modId,rel));
      must(deployed.files.some(row=>row.relPath.replaceAll('\\','/')===rel && row.source===modId)
        && via.sha256===source.sha256 && via.filesystemId===source.filesystemId && via.links>=2,'FIXTURE_TRACKED_LINK');
      hardlinks++;
    }
    await step('disable',false);
    await step('restore');
    await idle();
    must(scripts.every(([rel])=>!fs.existsSync(contained(path.join(input.game,rel))))
      && (!fs.existsSync(manifest) || JSON.parse(fs.readFileSync(manifest)).files.length===0)
      && isDeepStrictEqual(diskProof(original.path),original) && dispatches===1 && imports===0,'FIXTURE_TRACKED_ROLLBACK');
    note(phase+'-disabled-and-rollback',{requestId,downloadId,modId,archiveFiles:35,stagedFiles:34,documentFiles:1,
      hardlinks,dispatches,imports,disabled:true,staleRefused:true,reconciled:true,duplicateRefused:true,restored:true});
  } finally {
    api.events.removeListener('import-downloads',imported);
    api.events.removeListener('will-install-mod',installed);
  }
}

async function trackedBatchProbe(api,token,health,boundary,note,client,journalClient) {
  const split=input.trackedRemainderProbe===true;
  const phase=split?'tracked-remainder':'tracked-batch';
  const stop=split?new AbortController():undefined;
  const context=trackedContext(health), digest=data=>crypto.createHash('sha256').update(data).digest('hex');
  const check=()=>{
    boundary();
    verifyPlanClientSources();
    must(sha(__filename)===input.fixtureWorkerSha256,'FIXTURE_DRIVER_SOURCE_CHANGED');
  };
  check();
  const manifest=contained(path.join(input.game,'vortex.deployment.json'));
  const snapshot=()=>{
    const {persistent,settings}=api.getState();
    return structuredClone({mods:persistent.mods,profiles:persistent.profiles,downloads:persistent.downloads.files,
      automation:settings.automation,pending:persistent.deployment?.needToDeploy,
      manifest:fs.existsSync(manifest)?diskProof(manifest):null});
  };
  await waitTrackedIdle(token,boundary);
  const baseline=snapshot();
  const members=[await seedTrackedArchive(api,boundary,false),await seedTrackedArchive(api,boundary,true,true)];
  const sources=members.map(({source},i)=>({...source,operation:i?'install_tracked_nexus_rar5':'install_tracked_nexus_zip',
    requestId:input.runId+(i?'_batch_rar5':'_batch_zip')}));
  must(sources[0].downloadId!==sources[1].downloadId && sources[0].sha256!==sources[1].sha256,
    'FIXTURE_BATCH_DUPLICATE_SOURCE');
  await waitTrackedIdle(token,boundary);
  const before=snapshot(), protectedSHA256=digest(JSON.stringify(before));
  const retained=structuredClone(before);
  for (const {downloadId} of sources) delete retained.downloads[downloadId];
  must(isDeepStrictEqual(retained,baseline),'FIXTURE_BATCH_SETUP_DRIFT');
  const dispatches=[], writes=[];
  let imports=0,deploys=0;
  const imported=()=>imports++, deployed=()=>deploys++;
  const installed=(game,id,owner)=>dispatches.push({game,id,owner});
  const checkpoint=count=>{
    const current=snapshot();
    must(imports===0 && deploys===0 && dispatches.length===count,'FIXTURE_BATCH_EFFECT_COUNT');
    for (const [i,{modId,source:{downloadId},scripts,document,original}] of members.entries()) {
      const owner=current.mods[G][modId], stage=contained(path.join(input.stage,modId));
      must(isDeepStrictEqual(diskProof(original.path),original)
        && !fs.existsSync(contained(path.join(input.game,document)))
        && scripts.every(([name])=>!fs.existsSync(contained(path.join(input.game,name)))),'FIXTURE_BATCH_ORIGINAL');
      if(i>=count) {
        must(!owner && !fs.existsSync(stage),'FIXTURE_BATCH_PREEXISTING');
        continue;
      }
      const flags=current.profiles[P].modState;
      must(isDeepStrictEqual(dispatches[i],{game:G,id:downloadId,owner:modId})
        && owner?.state==='installed' && owner.installationPath===modId && owner.archiveId===downloadId
        && (!Object.hasOwn(flags,modId) || flags[modId]?.enabled===false)
        && current.downloads[downloadId]?.installed?.modId===modId,'FIXTURE_BATCH_DISABLED');
      must(!fs.existsSync(contained(path.join(stage,document))) && scripts.every(([name,body])=>{
        const file=diskProof(path.join(stage,name));
        return file.links===1 && file.sha256===digest(body);
      }),'FIXTURE_BATCH_STAGE');
      delete current.mods[G][modId]; delete flags[modId]; delete current.downloads[downloadId].installed;
    }
    must(isDeepStrictEqual(current,before),'FIXTURE_BATCH_PRESERVATION');
    return digest(JSON.stringify(current));
  };
  api.events.on('import-downloads',imported);
  api.events.on('deploy-mods',deployed);
  api.events.on('will-install-mod',installed);
  try {
    checkpoint(0);
    const review={context,sources};
    const plan=await rpc(token,'read_tracked_nexus_batch_plan',review);
    must(plan.version===2 && plan.deploy===null && isDeepStrictEqual(plan.context,context)
      && plan.steps?.length===2 && plan.steps.every(({sourceSHA256,archiveGenerationSHA256,modId,...source},i)=>
        modId===members[i].modId && /^[a-f0-9]{64}$/.test(sourceSHA256)
        && /^[a-f0-9]{64}$/.test(archiveGenerationSHA256) && isDeepStrictEqual(source,sources[i])),
    'FIXTURE_BATCH_PLAN');
    check();
    const planId=journalClient.canonicalPlanId(plan);
    const journalRoot=contained(path.join(root,'batch-journals'));
    must(!fs.existsSync(journalRoot),'FIXTURE_BATCH_JOURNAL_EXISTS');
    const journal=journalClient.createPlanJournal({root:journalRoot});
    let prior=plan.initialStateSHA256,reviewed=false;
    let parent,remaining,rarReview,allowRemainder=false;
    const call=async(name,args={})=>{
      boundary();
      if(name==='health' && isDeepStrictEqual(args,{})) return rpc(token,name,args);
      if(name==='reconcile_operation' && sources.some(({requestId})=>isDeepStrictEqual(args,{requestId})))
        return rpc(token,name,args);
      if(name==='read_tracked_nexus_batch_plan' && !writes.length && isDeepStrictEqual(args,review)) {
        const fresh=await rpc(token,name,args);
        must(isDeepStrictEqual(fresh,plan),'FIXTURE_BATCH_REVIEW_DRIFT');
        reviewed=true;
        return fresh;
      }
      if(split && parent && writes.length===1 && name==='read_tracked_nexus_rar5_plan'
         && isDeepStrictEqual(args,{...context,...members[1].source})) {
        check();
        checkpoint(1);
        const fresh=await rpc(token,name,args);
        const step=plan.steps[1];
        must(['modId','downloadId','nexusModId','nexusFileId','sourceSHA256','archiveGenerationSHA256']
          .every(key=>fresh[key]===step[key]) && fresh.stateSHA256===prior
          && /^[a-f0-9]{64}$/.test(fresh.reviewSHA256) && fresh.nativeEffects===false
          && fresh.archiveFiles===35 && fresh.payloadFilesVerified===34 && fresh.documentFiles===1
          && fresh.archiveCRCVerified===true && fresh.archiveSha256Verified===true
          && fresh.unclaimedAcrossGames===true && fresh.conflictsChecked===true && fresh.archiveOnlyDocuments===true
          && (!rarReview || isDeepStrictEqual(fresh,rarReview)),'FIXTURE_REMAINDER_REVIEW_DRIFT');
        rarReview=structuredClone(fresh);
        return fresh;
      }
      // The client may only issue these two exact writes in order. Bind step
      // two to the state actually attested by step one's acknowledgement.
      check();
      const i=writes.length;
      must(reviewed && i<2,'FIXTURE_BATCH_UNEXPECTED_CALL');
      if(split && i===1) must(allowRemainder && isDeepStrictEqual(journal.read(planId),parent)
        && journal.read(remaining.remainingPlanId)?.pending===0,'FIXTURE_REMAINDER_AUTHORITY');
      const {operation,sourceSHA256,archiveGenerationSHA256,...pins}=plan.steps[i];
      const reviewSHA256=digest(JSON.stringify(['tracked-archive-review/2',operation,sourceSHA256,prior]));
      must(name===operation && isDeepStrictEqual(args,{...context,...pins,reviewSHA256}),'FIXTURE_BATCH_ARGUMENTS');
      checkpoint(i);
      writes.push({operation,requestId:pins.requestId});
      const ack=await rpc(token,name,args,[],true);
      must(ack.operation===operation && ack.requestId===pins.requestId && ack.reviewSHA256===reviewSHA256
        && ack.enabled===false && ack.payloadFilesVerified===34 && ack.documentFiles===1
        && ack.modId===pins.modId && ack.downloadId===pins.downloadId && ack.stateSHA256!==prior
        && ack.archiveGenerationSHA256===archiveGenerationSHA256
        && /^[a-f0-9]{64}$/.test(ack.stateSHA256),'FIXTURE_BATCH_ACK');
      prior=ack.stateSHA256;
      checkpoint(i+1);
      // The session must still reconcile this acknowledgement, append its
      // observation and stop without creating a second intent.
      if(i===0) stop?.abort();
      return ack;
    };
    note(phase+'-intent',{plan,planId,protectedSHA256,archives:members.map(m=>m.original)});
    let result=await client.runPlan(plan,{apply:true,call,journal,signal:stop?.signal});
    if(split) {
      parent=journal.read(planId);
      must(result.status==='stopped' && result.code==='PLAN_CANCELLED' && result.planId===planId
        && result.diskDeploymentVerified===false && result.completed?.length===1
        && result.completed[0].requestId===sources[0].requestId && result.completed[0].stateSHA256===prior
        && result.completed[0].adapterReceiptVerified===true && writes.length===1
        && parent?.state==='stopped' && parent.observed===1 && parent.pending===null
        && parent.terminal?.code==='PLAN_CANCELLED' && parent.stateSHA256===prior
        && isDeepStrictEqual(parent.events.map(e=>e.kind),['intent','observed','terminal']),
      'FIXTURE_REMAINDER_STOP');
      await waitTrackedIdle(token,boundary);
      check();
      note(phase+'-stopped',{result,events:parent.events,protectedSHA256:checkpoint(1)});
      remaining=await client.reviewTrackedRemainder(planId,{call,journal});
      const evidenceSHA256=remaining.plan?.remainingOf?.evidenceSHA256;
      must(remaining.status==='review_required' && remaining.planId===planId
        && remaining.applied===false && remaining.nativeEffects===false && remaining.diskDeploymentVerified===false
        && remaining.retryAllowed===false && remaining.resumeSupported===false && remaining.snapshotAtomic===false
        && remaining.completedCount===1 && remaining.remainingCount===1 && !!rarReview
        && /^[a-f0-9]{64}$/.test(evidenceSHA256)
        && isDeepStrictEqual(remaining.plan,{version:2,context,initialStateSHA256:prior,steps:[plan.steps[1]],
          deploy:null,remainingOf:{planId,evidenceSHA256}})
        && remaining.remainingPlanId===journalClient.canonicalPlanId(remaining.plan)
        && remaining.remainingPlanId!==planId,'FIXTURE_REMAINDER_PLAN');
      note(phase+'-reviewed',{review:remaining,rarReview});
      const preflight=await client.preflightPlan(remaining.plan,{call,journal});
      must(preflight.status==='ready' && preflight.planId===remaining.remainingPlanId && preflight.operationCount===1
        && preflight.applied===false && preflight.nativeEffects===false && writes.length===1
        && journal.read(remaining.remainingPlanId)===null && isDeepStrictEqual(journal.read(planId),parent),
      'FIXTURE_REMAINDER_PREFLIGHT');
      check();
      note(phase+'-preflight',{preflight,protectedSHA256:checkpoint(1)});
      allowRemainder=true;
      result=await client.runPlan(remaining.plan,{apply:true,call,journal});
      allowRemainder=false;
    }
    note(phase+'-result',{result});
    const finalPlanId=split?remaining.remainingPlanId:planId,count=split?1:2;
    must(result.status==='completed' && result.planId===finalPlanId && result.completed?.length===count
      && result.diskDeploymentVerified===false && writes.length===2,'FIXTURE_BATCH_INCOMPLETE');
    const stored=journal.read(finalPlanId);
    must(stored?.state==='completed' && stored.observed===count && stored.pending===null
      && stored.events.length===2*count+1 && stored.stateSHA256===prior,'FIXTURE_BATCH_JOURNAL');
    let replayCalls=0;
    const refuseReplay=async expected=>{
      const duplicate=await client.runPlan(expected.plan,{apply:true,journal,call:async()=>{
        replayCalls++; throw Error('FIXTURE_BATCH_REPLAY');
      }});
      must(replayCalls===0 && duplicate.status==='stopped' && duplicate.code==='PLAN_JOURNAL_EXISTS_HOLD'
        && duplicate.planId===expected.planId && isDeepStrictEqual(expected,journal.read(expected.planId)),
      'FIXTURE_BATCH_REPLAY');
      return duplicate.code;
    };
    const parentDuplicateCode=split?await refuseReplay(parent):undefined;
    const duplicateCode=await refuseReplay(stored);
    await waitTrackedIdle(token,boundary);
    check();
    note(phase+'-disabled',{events:stored.events,protectedSHA256:checkpoint(2),dispatches,writes,imports,deploys,
      disabled:2,stagedFiles:68,documentFiles:2,duplicateCode,replayCalls,...(split?{parentDuplicateCode}:{})});
    if(input.trackedSwitchProbe)return {members,stateSHA256:stored.events[3].stateSHA256};
  } finally {
    api.events.removeListener('import-downloads',imported);
    api.events.removeListener('deploy-mods',deployed);
    api.events.removeListener('will-install-mod',installed);
  }
}

// Bootstrap two unrelated local archive names before attaching synthetic
// lineage, so stock never has to replace another installed version. All files
// under staging and the synthetic game are written by stock Vortex.
async function seedSwitchOwners(api,boundary,batch) {
  const relative='r6/scripts/FixtureSwitch/owner.reds';
  // The resident batch only admits new projects. Add the rollback controls
  // afterwards. Do not assign or repair any metadata on batch-installed mods.
  const seeded=batch?[
    {modId:'fixture-script-previous',relative:'r6/scripts/McpFixture/file0.reds',
      body:'// previous script\n',project:990001,fileId:990005,version:'0.9'},
    {modId:'fixture-tweak-previous',relative:'r6/tweaks/McpBatch/file0.yaml',
      body:'# previous tweak\n',project:990003,fileId:990006,version:'0.9'},
  ]:[
    {modId:'fixture-legacy-alpha',relative,body:'// synthetic owner one\n',fileId:990012,version:'1.0'},
    {modId:'fixture-candidate-beta',relative,body:'// synthetic owner two\n',fileId:990013,version:'2.0'},
  ];
  const dev={modId:'fixture-preserved-dev',relative:'r6/scripts/FixtureDev/keep.reds',body:'// synthetic local DEV\n'};
  const state=()=>api.getState().persistent;
  for(const item of [...seeded,dev]) {
    boundary();
    const name=item.modId+'.zip',file=contained(path.join(root,'inbox',name));
    const bytes=scriptsZip([[item.relative,item.body]]);
    fs.writeFileSync(file,bytes,{flag:'wx'});
    const imported=await native(api,'import-downloads',cb=>[[file],ids=>cb(null,ids),true]);
    must(Array.isArray(imported) && imported.length===1 && /^[A-Za-z0-9_-]{1,128}$/.test(imported[0]),
      'FIXTURE_SWITCH_IMPORT_IDS');
    item.downloadId=imported[0];
    const archived=()=>state().downloads.files[item.downloadId];
    await wait(()=>archived()?.state==='finished' && !!archived().fileMD5,'FIXTURE_SWITCH_IMPORT');
    item.archive=diskProof(path.join(input.downloads,name));
    must(item.archive.sha256===sha(file) && archived().localPath===name && archived().size===bytes.length
      && archived().fileMD5===crypto.createHash('md5').update(bytes).digest('hex'),'FIXTURE_SWITCH_ORIGINAL');
    boundary();
    const installed=await native(api,'start-install-download',cb=>[item.downloadId,{allowAutoEnable:false,profileId:P},cb]);
    must(installed===item.modId && state().profiles[P].modState?.[installed]?.enabled!==true
      && state().mods[G]?.[installed]?.state==='installed' && state().mods[G][installed].archiveId===item.downloadId
      && state().mods[G][installed].installationPath===installed,'FIXTURE_SWITCH_INSTALL');
    await wait(()=>state().mods[G][installed].attributes?.modSize===Buffer.byteLength(item.body),'FIXTURE_SWITCH_SIZE');
  }
  const candidates=batch?.members.map(({modId,scripts,original:archive,source})=>({
    modId,scripts,archive,project:source.nexusModId,fileId:source.nexusFileId,downloadId:source.downloadId}));
  const members=batch?[seeded[0],candidates[0],seeded[1],candidates[1],dev]:[...seeded,dev];
  must(new Set(members.map(m=>m.downloadId)).size===members.length,'FIXTURE_SWITCH_ARCHIVE_ALIAS');
  for(const {modId,downloadId,project=990011,fileId,version} of seeded) {
    const ids={modId:project,fileId}, name='Private Synthetic Switch';
    for(const [key,value] of Object.entries({...ids,source:'nexus',ids,'nexus.ids':{...ids,gameId:G},
      'nexus.modInfo':{name,mod_id:ids.modId,version},'nexus.fileInfo':{name,file_id:fileId,version},meta:{domainName:G,details:ids}}))
      api.store.dispatch(actions.setDownloadModInfo(downloadId,key,value));
    for(const [key,value] of Object.entries({...ids,source:'nexus',version,downloadGame:G}))
      api.store.dispatch(actions.setModAttribute(G,modId,key,value));
  }
  const inactive='fixture-switch-inactive';
  must(!state().profiles[inactive],'FIXTURE_SWITCH_PROFILE_EXISTS');
  api.store.dispatch(actions.setProfile({id:inactive,gameId:G,name:'PRIVATE switch control',lastActivated:0,
    modState:Object.fromEntries(members.map(({modId},i)=>[modId,{enabled:!!batch && i<4 && i%2===0}])),features:{}}));
  must(state().profiles[inactive]?.gameId===G,'FIXTURE_SWITCH_INACTIVE');
  return members;
}

function emptySwitchManifest(file) {
  if(!fs.lstatSync(contained(file),{throwIfNoEntry:false}))return null;
  const pin=diskProof(file);
  must(pin.links===1 && pin.size>0 && pin.size<=1024*1024,'FIXTURE_SWITCH_MANIFEST_PIN');
  const text=fs.readFileSync(file,'utf8'), model=JSON.parse(text);
  must(isDeepStrictEqual(pin,diskProof(file)) && crypto.createHash('sha256').update(text).digest('hex')===pin.sha256
    && model.gameId===G && model.deploymentMethod==='hardlink_activator'
    && norm(model.targetPath)===norm(input.game) && norm(model.stagingPath)===norm(input.stage)
    && isDeepStrictEqual(model.files,[]),'FIXTURE_SWITCH_UNEXPECTED_MANIFEST');
  return {...pin,text};
}

// Use the same state projection as the tracked completion, before any
// additional fixture setup. The switch guard has a different projection.
function trackedSwitchJoin(api,batch,manifest,digest,added) {
  const {persistent,settings}=api.getState();
  const {mods,profiles,downloads,deployment}=persistent;
  const snapshot=structuredClone({mods,profiles,files:downloads.files,checkpoints:downloads.checkpoints,
    automation:settings.automation,pending:deployment?.needToDeploy});
  if(added) {
    const {modState}=snapshot.profiles[P];
    delete snapshot.profiles['fixture-switch-inactive'];
    for(const {modId,downloadId} of added) {
      must(!modState[modId]?.enabled,'FIXTURE_SWITCH_SETUP_ENABLED');
      delete snapshot.mods[G][modId];
      delete snapshot.files[downloadId];
      delete modState[modId];
    }
  }
  must(digest(JSON.stringify(snapshot))===batch.stateSHA256,'FIXTURE_SWITCH_BATCH_STATE');
  const owners=batch.members.map(({modId,source,original,scripts})=>{
    const mod=mods[G][modId],attrs=mod.attributes;
    must(mod.archiveId===source.downloadId && attrs.source==='nexus' && attrs.downloadGame===G
      && attrs.modId===source.nexusModId && attrs.fileId===source.nexusFileId
      && isDeepStrictEqual(downloads.files[mod.archiveId].installed,{gameId:G,modId})
      && !profiles[P].modState[modId]?.enabled,'FIXTURE_SWITCH_BATCH_SOURCE');
    const archive=diskProof(original.path);
    must(isDeepStrictEqual(archive,original),'FIXTURE_SWITCH_BATCH_ARCHIVE');
    const files=scripts.map(([file,body])=>{
      const pin=diskProof(path.join(input.stage,modId,file));
      must(pin.links===1 && pin.sha256===digest(body),'FIXTURE_SWITCH_BATCH_STAGE');
      return pin;
    });
    return {modId,...source,archive,files};
  });
  return {stateSHA256:batch.stateSHA256,manifest:emptySwitchManifest(manifest),owners};
}

async function ownerSwitchProbe(api,token,health,boundary,note,client,journalClient) {
  const context=trackedContext(health), digest=data=>crypto.createHash('sha256').update(data).digest('hex');
  const check=()=>{
    boundary();
    must((input.ownerSwitchProbe===true || input.trackedSwitchProbe===true) && stock212 && process.env.NEXUS_RUNTIME_WORKSPACE===root
      && process.env.NEXUS_WORKSPACE===root && sha(__filename)===input.fixtureWorkerSha256,'FIXTURE_SWITCH_SOURCE');
    verifyPlanClientSources();
  };
  check();
  const idle=async(deployed=false)=>{
    const deadline=Date.now()+20000;
    while(true) {
      boundary();
      const status=await rpc(token,'read_deployment_automation',{gameId:G,profileId:P});
      must(status.enabled===false,'FIXTURE_SWITCH_AUTOMATION');
      if(status.idle && (!deployed || status.pendingDeployment===false))return;
      must(Date.now()<deadline,'FIXTURE_SWITCH_NOT_IDLE');
      await new Promise(resolve=>setTimeout(resolve,200));
    }
  };
  const manifest=contained(path.join(input.game,'vortex.deployment.json'));
  await idle(true);
  let batch,joined;
  if(input.trackedSwitchProbe) {
    const empty=emptySwitchManifest(manifest);
    note('tracked-switch-start',{manifest:empty});
    batch=await trackedBatchProbe(api,token,health,boundary,note,client,journalClient);
    check();
    joined=trackedSwitchJoin(api,batch,manifest,digest);
    must(isDeepStrictEqual(empty,joined.manifest),'FIXTURE_SWITCH_INSTALL_DEPLOY');
    note('tracked-switch-installed',joined);
  }
  const members=await seedSwitchOwners(api,boundary,batch);
  const dev=members.at(-1), prefix=input.runId+'_switch_';
  const priors=members.filter((m,i)=>m!==dev && i%2===0);
  const candidates=members.filter((_,i)=>i%2===1);
  const ids=list=>list.map(m=>m.modId);
  await idle();
  if(batch) {
    check();
    const after=trackedSwitchJoin(api,batch,manifest,digest,[...priors,dev]);
    must(isDeepStrictEqual(joined,after),'FIXTURE_SWITCH_BATCH_DRIFT');
    note('tracked-switch-controls',{...after,priorIds:ids(priors),devId:dev.modId});
  }
  const perform=async(suffix,enable)=>{
    check();
    const operation=enable?'set_mods_enabled':'deploy_mods',requestId=prefix+suffix;
    const outcome=await rpc(token,operation,{...context,requestId,...(enable?{modIds:ids([...priors,dev]),enabled:true}:{})},[],true);
    must(outcome.operationCompleted===true && outcome.requestId===requestId && outcome.operation===operation
      && (enable?outcome.enabledFlagsVerified:outcome.deploymentPromiseResolved)===true,'FIXTURE_SWITCH_SETUP_OPERATION');
    await idle(!enable);
  };
  const protectedState=(changing=[...priors,...candidates])=>{
    const {persistent,settings}=api.getState();
    const profiles=structuredClone(persistent.profiles);
    for(const {modId} of changing)delete profiles[P].modState[modId];
    return structuredClone({profiles,mods:persistent.mods,downloads:persistent.downloads.files,
      checkpoints:persistent.downloads.checkpoints,automation:settings.automation,modsSettings:settings.mods,
      downloadSettings:settings.downloads,discovered:settings.gameMode.discovered});
  };
  // The Cyberpunk support extension refreshes just this timestamp during a
  // Deploy. Compare the rest of the state before accepting any new baseline.
  const tool=view=>view.discovered[G]?.tools?.['V2077-game-exe-modded'];
  const checkProtected=(current,before,previousStamp,deployStarted,code)=>{
    const stamp=tool(current)?.timestamp;
    if(stamp!==previousStamp) {
      must(Number.isSafeInteger(deployStarted) && Number.isSafeInteger(previousStamp) && Number.isSafeInteger(stamp)
        && previousStamp<stamp && stamp>=deployStarted && stamp<=Date.now(),'FIXTURE_SWITCH_TOOL_REFRESH');
    }
    if(tool(current) && stamp!==tool(before)?.timestamp)tool(current).timestamp=tool(before)?.timestamp;
    must(isDeepStrictEqual(current,before) && current.automation.deploy===false,code);
    return stamp;
  };
  const expectedActive=[...priors,dev];
  const setup=protectedState(expectedActive);
  const inactive=setup.profiles['fixture-switch-inactive'];
  must(inactive?.gameId===G && isDeepStrictEqual(inactive.modState,Object.fromEntries(members.map(m=>
    [m.modId,{enabled:!!batch && priors.includes(m)}]))),'FIXTURE_SWITCH_INACTIVE');
  const verifySetup=deployStarted=>{
    boundary();
    const flags=api.getState().persistent.profiles[P].modState;
    must(expectedActive.every(m=>flags[m.modId]?.enabled===true)
      && candidates.every(m=>flags[m.modId]?.enabled!==true),'FIXTURE_SWITCH_SETUP_DRIFT');
    checkProtected(protectedState(expectedActive),setup,tool(setup)?.timestamp,deployStarted,'FIXTURE_SWITCH_SETUP_DRIFT');
  };
  await perform('setup',true);
  verifySetup();
  if(batch)must(isDeepStrictEqual(emptySwitchManifest(manifest),joined.manifest),'FIXTURE_SWITCH_SETUP_DEPLOY');
  const baselineStarted=Date.now();
  await perform('baseline');
  verifySetup(baselineStarted);
  const before=protectedState();
  let lastStamp=tool(before)?.timestamp;
  const checkpoint=(active,deployed,deployStarted)=>{
    boundary();
    const current=protectedState(),{mods,profiles}=api.getState().persistent;
    const stamp=checkProtected(current,before,lastStamp,deployStarted,'FIXTURE_SWITCH_PROTECTED');
    lastStamp=stamp;
    const manifestText=fs.readFileSync(manifest,'utf8'), model=JSON.parse(manifestText), manifestPin=diskProof(manifest);
    must(manifestPin.sha256===digest(manifestText) && model.gameId===G && model.deploymentMethod==='hardlink_activator'
      && norm(model.targetPath)===norm(input.game) && norm(model.stagingPath)===norm(input.stage)
      && Array.isArray(model.files) && model.files.every(row=>row.target===undefined || row.target==='')
      && model.files.length===deployed.reduce((n,m)=>n+(m.scripts?.length??1),1),'FIXTURE_SWITCH_MANIFEST');
    const used=new Set();
    const rows=members.flatMap(member=>{
      const {modId,downloadId,relative,body,fileId,archive,project=990011}=member,owner=mods[G][modId];
      const enabled=profiles[P].modState[modId]?.enabled===true;
      const linked=member===dev || deployed.includes(member);
      must(enabled===(member===dev || !!active?.includes(member)) && owner.state==='installed' && owner.archiveId===downloadId
        && current.downloads[downloadId].state==='finished' && isDeepStrictEqual(diskProof(archive.path),archive)
        && (!fileId || owner.attributes.source==='nexus' && owner.attributes.downloadGame===G
          && owner.attributes.modId===project && owner.attributes.fileId===fileId),'FIXTURE_SWITCH_OWNER');
      return (member.scripts??[[relative,body]]).map(([name,data])=>{
        const staged=diskProof(path.join(input.stage,modId,name));
        must(staged.sha256===digest(data) && staged.links===(linked?2:1),'FIXTURE_SWITCH_STAGE');
        const game=linked?diskProof(path.join(input.game,name)):null;
        if(linked) {
          must(!used.has(name) && game.sha256===staged.sha256 && game.filesystemId===staged.filesystemId && game.links===2
            && model.files.some(row=>row.source===modId && row.relPath.replaceAll('\\','/')===name),'FIXTURE_SWITCH_HARDLINK');
          used.add(name);
        }
        return {modId,downloadId,enabled,archive,staged,game};
      });
    });
    if(batch) {
      for(const {document,scripts} of batch.members)for(const file of [document,...scripts.map(([name])=>name)])
        if(!used.has(file))must(!fs.lstatSync(contained(path.join(input.game,file)),{throwIfNoEntry:false}),'FIXTURE_SWITCH_EXTRA');
    }
    return {rows,manifest:manifestPin,protectedSHA256:digest(JSON.stringify(current)),toolTimestamp:stamp??null,
      ...(batch?{manifestText,inactive:current.profiles['fixture-switch-inactive'].modState}:{})};
  };
  const baseline=checkpoint(priors,priors);
  note('owner-switch-baseline',baseline);
  const journalRoot=contained(path.join(root,'switch-journals'));
  must(!fs.existsSync(journalRoot),'FIXTURE_SWITCH_JOURNAL_EXISTS');
  const journal=journalClient.createPlanJournal({root:journalRoot});
  for(const [direction,prior,target] of [['forward',priors,candidates],['reverse',candidates,priors]]) {
    check();
    const start=checkpoint(prior,prior);
    const pairs=prior.map((m,i)=>({priorId:m.modId,nextId:target[i].modId}));
    const requestPrefix=prefix+(direction==='forward'?'forward':'forward-undo');
    const review={context,pairs,requestPrefix};
    const proposed=await rpc(token,'read_installed_switch_plan',review);
    const {plan,stateSHA256,lifecycleSHA256,deploymentManifestSHA256:manifestSHA256,switchFilesSHA256:filesSHA256}=proposed;
    const switchGuard={requestPrefix,pairs,stateSHA256,lifecycleSHA256,manifestSHA256,filesSHA256};
    const steps=[false,true].map(enabled=>({operation:'set_mods_enabled',enabled,switchGuard,
      requestId:requestPrefix+(enabled?'-enable':'-disable'),modIds:ids(enabled?target:prior)}));
    must(proposed.nativeEffects===false && proposed.status==='review_required'
      && isDeepStrictEqual(plan,{version:1,context,steps,deploy:null})
      && [stateSHA256,lifecycleSHA256,filesSHA256].every(value=>/^[a-f0-9]{64}$/.test(value))
      && manifestSHA256===start.manifest.sha256,'FIXTURE_SWITCH_PLAN');
    const planId=journalClient.canonicalPlanId(plan);
    note('owner-switch-'+direction+'-intent',{proposed,planId,start});
    const writes=[];
    let deployEvents=0;
    const onDeploy=()=>deployEvents++;
    const unchangedDisk=active=>{
      const snap=checkpoint(active,prior);
      must(deployEvents===0 && isDeepStrictEqual(snap.manifest,start.manifest)
        && snap.rows.every(({enabled,...row},i)=>{
          const {enabled:_,...original}=start.rows[i];
          return isDeepStrictEqual(row,original);
        }),'FIXTURE_SWITCH_DEPLOY_DURING_PLAN');
      return snap;
    };
    const rollbackReads=[requestPrefix+'-restore'];
    if(direction==='reverse')rollbackReads.push(prefix+'forward-recover');
    let ownersRead=false;
    const modIds=pairs.flatMap(({priorId,nextId})=>[priorId,nextId]);
    const call=async(name,args={})=>{
      boundary();
      if(name==='health' && isDeepStrictEqual(args,{}))return rpc(token,name,args);
      if(name==='read_mod_lifecycle' && writes.length===2 && !ownersRead && writes[1].stateSHA256
          && isDeepStrictEqual(args,{gameId:G,modIds,expectedStateSHA256:writes[1].stateSHA256})){
        ownersRead=true;
        return rpc(token,name,args);
      }
      if(name==='reconcile_operation' && (steps.some(({requestId})=>isDeepStrictEqual(args,{requestId}))
        || !writes.length && rollbackReads.some(requestId=>isDeepStrictEqual(args,{requestId}))))return rpc(token,name,args);
      if(name==='read_installed_switch_plan' && !writes.length && isDeepStrictEqual(args,review)) {
        const fresh=await rpc(token,name,args);
        must(isDeepStrictEqual(fresh,proposed),'FIXTURE_SWITCH_REVIEW_DRIFT');
        return fresh;
      }
      check();
      must(writes.length<2,'FIXTURE_SWITCH_UNEXPECTED_CALL');
      const {operation,...pins}=steps[writes.length];
      must(name===operation && isDeepStrictEqual(args,{...context,...pins}),'FIXTURE_SWITCH_ARGUMENTS');
      unchangedDisk(writes.length?null:prior);
      const previousStateSHA256=writes.at(-1)?.stateSHA256 ?? stateSHA256;
      writes.push({operation,requestId:pins.requestId,previousStateSHA256});
      const ack=await rpc(token,name,args,[],true);
      must(ack.operation===operation && ack.requestId===pins.requestId && ack.enabledFlagsVerified===true
        && ack.enabled===pins.enabled && isDeepStrictEqual(ack.modIds,pins.modIds)
        && ack.previousStateSHA256===previousStateSHA256 && ack.stateSHA256!==previousStateSHA256
        && /^[a-f0-9]{64}$/.test(ack.stateSHA256),'FIXTURE_SWITCH_ACK');
      writes.at(-1).stateSHA256=ack.stateSHA256;
      unchangedDisk(writes.length===1?null:target);
      return ack;
    };
    api.events.on('deploy-mods',onDeploy);
    try {
      const result=await client.runPlan(plan,{apply:true,call,journal});
      note('owner-switch-'+direction+'-result',{result});
      must(result.status==='completed' && result.planId===planId && result.completed?.length===2
        && result.diskDeploymentVerified===false && writes.length===2
        && ownersRead,'FIXTURE_SWITCH_INCOMPLETE');
      const stored=journal.read(planId);
      must(stored?.state==='completed' && stored.observed===2 && stored.pending===null
        && stored.events.length===5 && isDeepStrictEqual(stored.plan,plan),'FIXTURE_SWITCH_JOURNAL');
      const inspection=await client.inspectPlan(planId,{call,journal});
      must(inspection.status==='completed' && inspection.planId===planId && inspection.steps.length===2
        && inspection.steps.every(item=>item.state==='adapter_completed' && item.remoteChecked)
        && inspection.journalAdvanced===false,'FIXTURE_SWITCH_INSPECT');
      await idle();
      note('owner-switch-'+direction+'-flags',{inspection,writes,events:stored.events,flags:unchangedDisk(target),deployEvents});
    } finally {api.events.removeListener('deploy-mods',onDeploy);}
    const deployStarted=Date.now();
    await perform(requestPrefix.slice(prefix.length)+'-deploy');
    const after=checkpoint(target,target,deployStarted);
    must(isDeepStrictEqual(after.rows.at(-1),baseline.rows.at(-1)),'FIXTURE_SWITCH_DEV_DRIFT');
    note('owner-switch-'+direction+'-deployed',after);
  }
  check();
}

function rpc(token, name, args = {}, acceptedToolErrors = [], requireStructuredResult = false) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const req = http.request('http://127.0.0.1:3702/mcp', { method: 'POST', headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token,
    } }, res => {
      let text = '', bytes = 0;
      res.on('data', chunk => { bytes += chunk.length; if (bytes > 8 * 1024 * 1024) req.destroy(Error('HTTP_TOO_LARGE')); else text += chunk; });
      res.on('end', () => {
        try {
          must(res.statusCode === 200, 'FIXTURE_HTTP_STATUS_' + res.statusCode);
          const payload = text.startsWith('{') ? JSON.parse(text) : JSON.parse(text.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n'));
          const resultText = payload.result?.content?.[0]?.text;
          must(!payload.error && typeof resultText === 'string', 'FIXTURE_TOOL_ERROR_' + name + '_RPC');
          if (payload.result.isError) {
            let refused;
            try { refused = JSON.parse(resultText)?.error; }
            catch { throw Error('FIXTURE_TOOL_ERROR'); }
            // Session journals admit uppercase codes only. Never persist an RPC body.
            must(acceptedToolErrors.includes(refused),
              typeof refused === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(refused) ? refused : 'FIXTURE_TOOL_ERROR');
            resolve({ refused });
          } else {
            const result = JSON.parse(resultText);
            must(!requireStructuredResult || isDeepStrictEqual(payload.result.structuredContent,result),
              'FIXTURE_TOOL_STRUCTURED_RESULT_UNVERIFIED_' + name);
            resolve(result);
          }
        } catch (err) { reject(err); }
      });
    });
    req.setTimeout(90000, () => req.destroy(Error('FIXTURE_HTTP_TIMEOUT')));
    req.on('error', reject); req.end(body);
  });
}
module.exports = context => {
  must(process.env.VORTEX_AGENT_NATIVE_FIXTURE === root, 'NOT_FIXTURE_PROCESS');
  context.once(() => { setTimeout(() => { void run(context.api); }, 3000); });
  return true;
};
// A synthetic Nexus origin must survive the stock first-lookup cache on restart.
function markFixtureOriginal(api, actions, archiveId, ids) {
  for (const [key,value] of Object.entries({...ids,source:'nexus',ids,
    'nexus.ids':{...ids,gameId:G},meta:{domainName:G,details:ids}}))
    api.store.dispatch(actions.setDownloadModInfo(archiveId,key,value));
}

function fixtureRepository(api, source, boundary) {
  let lookups = 0;
  must(typeof api.registerRepositoryLookup === 'function', 'FIXTURE_REPOSITORY_LOOKUP_UNAVAILABLE');
  api.registerRepositoryLookup('nexus',true, async reference => {
    boundary();
    must(reference.repository === 'nexus' && reference.gameId === G
      && String(reference.modId) === String(source.modId) && String(reference.fileId) === String(source.fileId),
      'FIXTURE_UNREVIEWED_REPOSITORY_LOOKUP');
    lookups++;
    return [{key:'isolated-fixture-original',value:{gameId:G,domainName:G,fileName:source.archiveName,
      fileMD5:source.md5,fileSizeBytes:source.archiveBytes,fileVersion:'1.0.0',
      sourceURI:'https://fixture.invalid/locally-installed',details:{modId:String(source.modId),fileId:String(source.fileId)}}}];
  });
  return () => lookups;
}

async function sameRendererPrivateProbe(api, token, health, boundary, note) {
  const {privateStage:probe,members:[expectedMember]} = input.wizardProbe;
  const {archivePath,previous,stalePatch,patchVariant} = probe.sameRenderer, source = probe.lifecycle;
  const state = () => api.getState(), context = Object.fromEntries(
    ['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'].map(key=>[key,health[key]]));
  must(sha(contained(archivePath)) === source.archiveSHA256 && state().session.collections.activeSession === undefined,
    'FIXTURE_SAME_RENDERER_INPUT_CHANGED');
  const [selectedArchiveId] = await native(api,'import-downloads',cb=>[[archivePath],values=>cb(null,values),true]);
  await wait(()=>state().persistent.downloads.files[selectedArchiveId]?.state === 'finished','FIXTURE_SAME_RENDERER_IMPORT_TIMEOUT');
  const original = state().persistent.downloads.files[selectedArchiveId];
  must(original.localPath === source.archiveName && original.size === source.archiveBytes && original.fileMD5 === source.md5
    && sha(contained(path.join(input.downloads,original.localPath))) === source.archiveSHA256,
    'FIXTURE_SAME_RENDERER_ARCHIVE_UNVERIFIED');
  const fixtureIds = {modId:source.modId,fileId:source.fileId};
  let staleOwnerId;
  if (stalePatch) {
    // Install the pristine bytes through the fixture's native installer, then seed
    // the same metadata stock would retain after applying an older patch from
    // that original. The actual staged bytes must differ from the new postimage.
    staleOwnerId = await native(api,'start-install-download', cb => [selectedArchiveId,
      {allowAutoEnable:false,profileId:P},cb]);
    must(state().persistent.mods[G]?.[staleOwnerId]?.archiveId === selectedArchiveId
      && state().persistent.profiles[P]?.modState?.[staleOwnerId]?.enabled !== true,
      'FIXTURE_STALE_PATCH_OWNER_INSTALL_UNVERIFIED');
    const attrs = {...fixtureIds,source:'nexus',version:'1.0.0',fileMD5:source.md5,referenceTag:source.tag,
      patches:{[stalePatch.relativePath]:stalePatch.sourceCrc32},...(patchVariant && !patchVariant.rollbackRootId && {fileList:patchVariant.oldFileList})};
    for (const [key,value] of Object.entries(attrs)) api.store.dispatch(actions.setModAttribute(G,staleOwnerId,key,value));
    if (patchVariant) {
      const automation = await rpc(token,'read_deployment_automation',{gameId:G,profileId:P});
      if (automation.enabled === true) {
        const changed = await rpc(token,'set_deployment_automation',{...context,requestId:input.runId+'_variant_auto_off',
          expectedEnabled:true,enabled:false});
        must(changed.enabled === false && changed.previousEnabled === true && changed.deploymentManifestPreserved === true,
          'FIXTURE_AUTO_DEPLOY_DISABLE_UNVERIFIED');
      }
      const legacyArchive = await native(api,'import-downloads',cb=>[[contained(patchVariant.legacyArchive)],values=>cb(null,values),true]);
      const [legacyArchiveId] = legacyArchive;
      const legacyOwner = await native(api,'start-install-download', cb => [legacyArchiveId,
        {allowAutoEnable:false,profileId:P},cb]);
      must(legacyOwner === patchVariant.legacyModId && legacyArchiveId !== selectedArchiveId,'FIXTURE_LEGACY_OWNER_UNVERIFIED');
      api.store.dispatch(actions.setModArchiveId(G,legacyOwner,selectedArchiveId));
      await rpc(token,'set_mods_enabled',{...context,requestId:input.runId+'_variant_old_enable',modIds:[staleOwnerId],enabled:true});
      await rpc(token,'deploy_mods',{...context,requestId:input.runId+'_variant_old_deploy'});
      if (patchVariant.rollbackRootId) {
        const root = {id:patchVariant.rollbackRootId,state:'installed',type:'collection',
          installationPath:patchVariant.rollbackRootId,rules:[{type:'requires',
            reference:{id:staleOwnerId,tag:patchVariant.rollbackTag}}]};
        api.store.dispatch(actions.addMod(G,root));
        await rpc(token,'set_mods_enabled',{...context,requestId:input.runId+'_variant_old_root_enable',modIds:[root.id],enabled:true});
      }
      const profileDir = contained(path.join(input.userData,G,'profiles',P));
      fs.mkdirSync(profileDir,{recursive:true});
      const profileFile = path.join(profileDir,'variant-profile-fixture.txt');
      fs.writeFileSync(profileFile,'private fixture preference',{flag:'wx'});
      // Let the stock mod-enabled dependency callback finish before cloning.
      await new Promise(resolve=>setTimeout(resolve,6500));
      const quiet = await rpc(token,'read_native_host_activity',{gameId:G,profileId:P});
      must(quiet.activity.available && quiet.activity.modActivityCount === 0
        && quiet.activity.otherActivityCount === 0,'FIXTURE_CLONE_HOST_NOT_IDLE');
      const cloned = await rpc(token,'clone_active_cyberpunk_profile',{...context,
        requestId:patchVariant.cloneRequestId,cloneName:patchVariant.cloneName});
      const active = state().persistent.profiles[P], rollback = state().persistent.profiles[patchVariant.profileId];
      const cloneFile = contained(path.join(input.userData,G,'profiles',patchVariant.profileId,path.basename(profileFile)));
      const copyProof = diskProof(cloneFile), sourceProof = diskProof(profileFile);
      must(cloned.clonedProfileId === patchVariant.profileId && cloned.profileActivated === false
        && rollback.name === patchVariant.cloneName && isDeepStrictEqual(rollback.modState,active.modState)
        && rollback.modState[staleOwnerId]?.enabled === true && copyProof.sha256 === sourceProof.sha256
        && copyProof.filesystemId !== sourceProof.filesystemId,'FIXTURE_PROFILE_CLONE_UNVERIFIED');
      note('private-release-native-rollback-cloned',{cloned,copyProof,sourceProof,legacyOwner,selectedArchiveId});
      if (patchVariant.rollbackRootId) {
        must(rollback.modState[patchVariant.rollbackRootId]?.enabled === true,'FIXTURE_CLONE_ROOT_UNVERIFIED');
        await rpc(token,'set_mods_enabled',{...context,requestId:input.runId+'_variant_old_root_disable',
          modIds:[patchVariant.rollbackRootId],enabled:false});
      }
    }
  }
  markFixtureOriginal(api,actions,selectedArchiveId,fixtureIds);
  const lookups = fixtureRepository(api,source,boundary);
  const request = suffix => input.runId + '_same_renderer_' + suffix;
  const memberInstallEvents=[];
  if(previous)api.onAsync('will-install-mod',async(gameId,archiveId,modId,info)=>{
    if(gameId!==G||archiveId!==selectedArchiveId)return;
    const ref=info?.modReference,repo=ref?.repo;
    memberInstallEvents.push({gameId,archiveId,modId,hasExplicitProfile:Object.hasOwn(info??{},'profileId'),
      profileId:info?.profileId??null,tag:ref?.tag??null,repo:repo&&{
        repository:repo.repository,gameId:repo.gameId,modId:Number(repo.modId),fileId:Number(repo.fileId),
      }});
  });
  let old;
  if (previous) {
    const installed = await rpc(token,'install_local_archive',{...context,requestId:request('old_install'),
      archivePath:previous.archivePath,size:previous.archiveBytes,sha256:previous.archiveSHA256});
    const {modId,downloadId} = installed;
    must(installed.installedRecordVerified === true && installed.enabled === false
      && state().persistent.mods[G]?.[modId]?.archiveId === downloadId,'FIXTURE_PRIVATE_PREVIOUS_INSTALL_UNVERIFIED');
    const installedPath = state().persistent.mods[G][modId].installationPath;
    const staged = diskProof(contained(path.join(input.stage,installedPath,expectedMember.payloadPath)));
    must(staged.sha256 === previous.payloadSHA256,'FIXTURE_PRIVATE_PREVIOUS_BYTES_DIFFERS');
    // Both mod payloads are installed by stock Vortex. Only the local fixture's
    // synthetic Nexus identifiers are seeded, like the tracked member above.
    for (const [key,value] of Object.entries({modId:source.modId,fileId:source.fileId-1,newestFileId:source.fileId,version:'0.9.0'}))
      api.store.dispatch(actions.setModAttribute(G,modId,key,value));
    const inactiveProfile = {id:previous.profileId,gameId:G,name:'PRIVATE previous fixture profile',
      modState:{[modId]:{enabled:true,enabledTime:1}},lastActivated:0,features:{}};
    api.store.dispatch(actions.setProfile(inactiveProfile));
    if (!previous.cancelProbe)
      await rpc(token,'set_mods_enabled',{...context,requestId:request('old_enable'),modIds:[modId],enabled:true});
    must((state().persistent.profiles[P]?.modState?.[modId]?.enabled === true) === !previous.cancelProbe
      && state().persistent.profiles[previous.profileId]?.modState?.[modId]?.enabled === true,
    'FIXTURE_PRIVATE_PREVIOUS_PROFILES_UNVERIFIED');
    old={modId,downloadId,staged,installRequestId:request('old_install'),
      ...(!previous.cancelProbe && {enableRequestId:request('old_enable')}),
      inactiveProfile:structuredClone(state().persistent.profiles[previous.profileId])};
    note('private-release-native-previous-owner',{...old,fileId:source.fileId-1,selectedArchiveId});
  }
  const rootPins = {modId:probe.modId,trackedReviewSHA256:probe.trackedReviewSHA256};
  let pendingDeploymentProbe;
  if (previous?.cancelPauseProbe) {
    const deploymentScope={gameId:G,profileId:P};
    const before=await rpc(token,'read_deployment_automation',deploymentScope);
    must(before.idle && !before.pendingDeployment,'FIXTURE_PAUSE_AUTOMATION_BASELINE_BUSY');
    if (before.enabled) await rpc(token,'set_deployment_automation',{...context,
      requestId:request('autodeploy_off'),expectedEnabled:true,enabled:false});
    const probeModId='native-agent-synthetic', target=contained(path.join(input.game,input.payloadPath));
    must(sha(target)===input.sentinelSha256,'FIXTURE_PENDING_DEPLOYMENT_BASELINE_CHANGED');
    await rpc(token,'set_mods_enabled',{...context,requestId:request('pending_payload_on'),modIds:[probeModId],enabled:true});
    await new Promise(resolve=>setTimeout(resolve,6500));
    const parked=await rpc(token,'read_deployment_automation',deploymentScope);
    must(!parked.enabled && parked.pendingDeployment && parked.idle && sha(target)===input.sentinelSha256,
      'FIXTURE_PENDING_DEPLOYMENT_NOT_PARKED');
    pendingDeploymentProbe={probeModId,target,before:diskProof(target),originalAutoDeploy:before.enabled};
  }
  const stage = await rpc(token,'stage_reviewed_collection',{...context,...rootPins,requestId:request('stage')});
  must(stage.enabled === false && stage.modId === probe.modId && state().session.collections.activeSession === undefined,
    'FIXTURE_SAME_RENDERER_STAGE_UNVERIFIED');
  const readPatchOwner = () => state().persistent.mods[G][staleOwnerId];
  let variantBaseline;
  if (patchVariant) {
    const mods = state().persistent.mods[G], rule = mods[probe.modId].rules.find(r => r.reference.tag === source.tag);
    const oldRule = patchVariant.rollbackRootId ? mods[patchVariant.rollbackRootId].rules[0] : {...rule,fileList:patchVariant.oldFileList};
    must(isDeepStrictEqual(rule.fileList,patchVariant.fileList)
      && util.findModByRef(rule.reference,mods,undefined,util.ruleInstallSpec(rule)) === undefined
      && util.findModByRef(oldRule.reference,mods,undefined,util.ruleInstallSpec(oldRule)) === readPatchOwner(),
      'FIXTURE_VARIANT_RULES_NOT_EXCLUSIVE');
    const ready = await rpc(token,'read_private_collection_patch_readiness',{gameId:G,profileId:P,...rootPins,downloadId:stage.downloadId});
    must(ready.status === 'ready' && ready.rows[0]?.status === 'no_reuse','FIXTURE_VARIANT_NOT_READY');
    const captureFiles = owner=>patchVariant.oldFileList.map(({path:relative})=>
      diskProof(contained(path.join(input.stage,owner.installationPath,relative))));
    const files = captureFiles(readPatchOwner()), legacyFiles = captureFiles(mods[patchVariant.legacyModId]);
    variantBaseline = {owner:structuredClone(readPatchOwner()),legacy:structuredClone(mods[patchVariant.legacyModId]),profile:structuredClone(state().persistent.profiles[patchVariant.profileId]),
      rules:structuredClone(mods[probe.modId].rules),files,legacyFiles,oldRule};
  }
  const readinessArgs = {gameId:G,profileId:P,...rootPins,downloadId:stage.downloadId,stageRequestId:request('stage')};
  const readinessDeadline = Date.now() + 15000;
  let readiness;
  for (;;) {
    readiness = await rpc(token,'read_private_collection_start',readinessArgs);
    must(readiness.nativeEffects === false && Object.keys(readinessArgs).every(key=>readiness[key]===readinessArgs[key]),
      'FIXTURE_SAME_RENDERER_READINESS_SCOPE_CHANGED');
    if (readiness.status === 'ready') break;
    must(readiness.status === 'pending' && Date.now() < readinessDeadline,
      'FIXTURE_SAME_RENDERER_READINESS_' + readiness.status + '_' + readiness.reason);
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  if (stalePatch && !patchVariant) {
    const members = state().persistent.mods[G];
    const rule = members[probe.modId].rules.find(rule => rule.reference.tag === source.tag);
    const owner = members[staleOwnerId];
    must(rule?.type === 'requires' && owner?.state === 'installed' && owner.archiveId === selectedArchiveId
      && util.findModByRef(rule.reference,members,undefined,util.ruleInstallSpec(rule)) === owner,
      'FIXTURE_STALE_PATCH_NATIVE_MATCH_UNVERIFIED');
    const staged = diskProof(contained(path.join(input.stage,owner.installationPath,stalePatch.relativePath)));
    const deployed = contained(path.join(input.game,stalePatch.relativePath));
    must(staged.sha256 === stalePatch.sourceSha256 && !fs.existsSync(deployed), 'FIXTURE_STALE_PATCH_INPUT_UNVERIFIED');
    const before = structuredClone({mods:members,profiles:state().persistent.profiles,downloads:state().persistent.downloads.files});
    const report = await rpc(token,'read_private_collection_patch_readiness',
      {gameId:G,profileId:P,...rootPins,downloadId:stage.downloadId});
    const expected = {tag:source.tag,ownerId:staleOwnerId,archiveId:selectedArchiveId,
      destination:stalePatch.relativePath,targetSHA256:stalePatch.expectedSha256,status:'stale'};
    const startRequestId = request('start');
    must(report.status === 'held' && report.nativeEffects === false && report.blockingTargets === 1
      && report.remediation === 'isolated_clean_install_required' && report.rows?.length === 1
      && Object.entries(expected).every(([key,value]) => report.rows[0][key] === value)
      && state().session.collections.activeSession === undefined
      && !fs.readdirSync(input.adapterReceipts).some(name => name.startsWith(startRequestId))
      && isDeepStrictEqual(before,{mods:state().persistent.mods[G],profiles:state().persistent.profiles,downloads:state().persistent.downloads.files})
      && isDeepStrictEqual(staged,diskProof(staged.path)) && !fs.existsSync(deployed), 'FIXTURE_STALE_PATCH_HOLD_UNVERIFIED');
    // Verify the mutation's own check independently of the read-only stop.
    const directRequestId = request('direct_refusal');
    const refusalCode = 'COLLECTION_WIZARD_PRIVATE_PATCH_TARGETS_HELD';
    const refused = await rpc(token,'start_reviewed_private_collection',{...context,...rootPins,downloadId:stage.downloadId,
      stageRequestId:request('stage'),requestId:directRequestId},[refusalCode]);
    const direct = await rpc(token,'reconcile_operation',{requestId:directRequestId});
    must(refused.refused === refusalCode && direct.failure?.errorCode === refusalCode
      && direct.failure.effectsMayHaveOccurred === false && direct.interlock === null && direct.completion === null
      && state().session.collections.activeSession === undefined
      && isDeepStrictEqual(before,{mods:state().persistent.mods[G],profiles:state().persistent.profiles,downloads:state().persistent.downloads.files})
      && isDeepStrictEqual(staged,diskProof(staged.path)) && !fs.existsSync(deployed), 'FIXTURE_STALE_PATCH_DIRECT_GUARD_UNVERIFIED');
    note('private-release-native-stale-patch-held',{report,staged,rendererPid:process.pid,
      stageRequestId:request('stage'),startRequestId,directRequestId,nativeMatcherSelectedOwner:staleOwnerId,
      rootDownloadId:stage.downloadId});
    return;
  }
  const {stageRequestId,gameId,profileId,...origin} = readinessArgs;
  const start = await rpc(token,'start_reviewed_private_collection',{...context,...origin,stageRequestId,requestId:request('start')});
  must(start.stageRequestId === stageRequestId && start.started === true, 'FIXTURE_SAME_RENDERER_START_UNVERIFIED');
  note('private-release-same-renderer-start-verified',{rendererPid:process.pid, readiness,
    stageRequestId,requestId:request('start'),sessionId:start.sessionId});
  if (old) {
    const readyDeadline = Date.now()+15000;
    let question, observed;
    do {
      question = await rpc(token,'read_private_collection_dialog',{});
      observed = state().session.notifications.dialogs?.[0];
      if (observed && question.reason === 'COLLECTION_DIALOG_PRIVATE_INSTALL_PROFILE_UNVERIFIED') break;
      await new Promise(resolve=>setTimeout(resolve,200));
    } while (Date.now() < readyDeadline);
    const actualDialog=observed&&{id:observed.id,type:observed.type,title:observed.title,actions:observed.actions};
    note('private-release-native-version-question',{question,actualDialog,memberInstallEvents});
    const after=state(),active=after.session.collections.activeSession;
    const currentProfile=after.persistent.profiles[P],inactiveProfile=after.persistent.profiles[previous.profileId];
    const answerRequestId=request('version_answer');
    const answerIntentAbsent=['attempt','completion','failed'].every(state=>
      !fs.existsSync(contained(path.join(input.adapterReceipts,answerRequestId+'.'+state+'.json'))));
    const answerLedgers=fs.readdirSync(input.adapterReceipts).filter(name=>name.startsWith(answerRequestId));
    must(question.status === 'held' && question.sourceAdmitted === true
      && question.reason === 'COLLECTION_DIALOG_PRIVATE_INSTALL_PROFILE_UNVERIFIED'
      && question.callbackOriginVerified === false && actualDialog?.type === 'question'
      && actualDialog.id === after.session.notifications.dialogs?.[0]?.id
      && isDeepStrictEqual(actualDialog.actions,['Cancel','Update all profiles','Update current profile'])
      && memberInstallEvents.length === 1 && memberInstallEvents[0].hasExplicitProfile === false
      && memberInstallEvents[0].profileId === null && memberInstallEvents[0].tag === source.tag
      && isDeepStrictEqual(memberInstallEvents[0].repo,{repository:'nexus',gameId:G,modId:source.modId,fileId:source.fileId})
      && active?.sessionId === start.sessionId && active.mods['requires_'+source.tag]?.status === 'installing'
      && after.persistent.mods[G]?.[old.modId]?.archiveId === old.downloadId
      && (currentProfile?.modState?.[old.modId]?.enabled === true) === !previous.cancelProbe
      && isDeepStrictEqual(inactiveProfile,old.inactiveProfile)
      && diskProof(old.staged.path).sha256 === previous.payloadSHA256
      && sha(contained(path.join(input.downloads,source.archiveName))) === source.archiveSHA256
      && answerIntentAbsent && answerLedgers.length === 0,'FIXTURE_PRIVATE_VERSION_HOLD_UNVERIFIED');
    note('private-release-native-version-held',{rendererPid:process.pid,stageRequestId,startRequestId:request('start'),
      sessionId:start.sessionId,answerRequestId,answerIntentAbsent,frontDialogStillPresent:true,
      oldCurrentEnabled:!previous.cancelProbe,inactiveProfile,oldArchiveId:old.downloadId,selectedArchiveId});
    if (previous.cancelProbe) {
      const snapshot = () => {
        const live = state();
        return structuredClone({ profiles:live.persistent.profiles,
          root:live.persistent.mods[G][probe.modId], old:live.persistent.mods[G][old.modId],
          downloads:live.persistent.downloads.files, staging:diskProof(old.staged.path) });
      };
      const before = snapshot(), cancellations = [];
      const seen = new Set(), deadline = Date.now()+(previous.cancelPauseProbe ? 12000 : 60000);
      let outcome = 'not_settled';
      for (;;) {
        const live = state();
        const session = live.session.collections.activeSession;
        must(session?.sessionId === start.sessionId && isDeepStrictEqual(snapshot(),before),
          'FIXTURE_PRIVATE_CANCEL_PROTECTED_CHANGED');
        const queue = live.session.notifications.dialogs ?? [];
        const member = session.mods['requires_'+source.tag];
        if (queue.length === 0 && member?.status === 'failed') {
          outcome = 'member_failed';
          break;
        }
        if (Date.now() >= deadline) break;
        if (queue.length) {
          const dialog = await rpc(token,'read_native_dialog',{gameId:G,profileId:P});
          must(queue.length === 1 && dialog.dialogId === queue[0].id && dialog.family === 'previous_version'
            && dialog.title === actualDialog.title && !seen.has(dialog.dialogId)
            && cancellations.length < 4,'FIXTURE_PRIVATE_CANCEL_UNEXPECTED_QUESTION');
          const requestId = request('cancel_'+cancellations.length);
          const result = await rpc(token,'respond_native_dialog',{...context, requestId,
            dialogId:dialog.dialogId, fingerprint:dialog.fingerprint, action:'cancel'});
          const ledger = await rpc(token,'read_native_dialog_operation',{requestId});
          must(result.abortOnly === true && result.nativeDialogDismissalVerified === true
            && ledger.status === 'complete','FIXTURE_PRIVATE_CANCEL_RECEIPT_UNVERIFIED');
          seen.add(dialog.dialogId);
          cancellations.push({requestId,dialogId:dialog.dialogId});
        }
        await new Promise(resolve=>setTimeout(resolve,300));
      }
      const settled = state().session.collections.activeSession;
      const host = await rpc(token,'read_native_host_activity',{gameId:G,profileId:P});
      must(isDeepStrictEqual(snapshot(),before),'FIXTURE_PRIVATE_CANCEL_PROTECTED_CHANGED');
      note('private-release-native-version-cancel-observation',{cancellations,outcome,
        memberStatus:settled.mods['requires_'+source.tag].status,
        dialogCount:state().session.notifications.dialogs?.length ?? 0,
        hostActivity:host.activity,protectedUnchanged:true});
      must(cancellations.length > 0,'FIXTURE_PRIVATE_CANCEL_NEVER_DISPATCHED');
      if (previous.cancelPauseProbe) {
        const quiet = (activity, otherActivityCount) => activity?.available === true && activity.modActivityCount === 0
          && activity.otherActivityCount === otherActivityCount && activity.runningToolCount === 0
          && activity.deploying === false && activity.purging === false;
        const activityBefore = structuredClone(state().session.base.activity);
        must(quiet(host.activity,1) && (state().session.notifications.dialogs?.length ?? 0) === 0
          && isDeepStrictEqual(activityBefore.installing_dependencies,[probe.modId])
          && Object.values(state().persistent.mods[G]).every(row=>row.state === 'installed')
          && Object.values(state().persistent.downloads.files).every(row=>row.state === 'finished')
          && api.events.listenerCount('pause-collection') === 1,'FIXTURE_PRIVATE_CANCEL_PAUSE_HOST_BUSY');
        const expected = structuredClone(before);
        const attrs = expected.root.attributes;
        attrs.collectionPauseCount = (attrs.collectionPauseCount ?? 0)+1;
        const manifest = contained(path.join(input.game,'vortex.deployment.json'));
        const pinManifest = () => fs.existsSync(manifest) ? diskProof(manifest) : null;
        const manifestBefore = pinManifest();
        let postprocessCompleted = false;
        let deploymentRequests = 0;
        const dependencyRounds = [];
        const onDependencies = (game, mod, recommendations) => {
          dependencyRounds.push({ game, mod, recommendations });
        };
        const settingsBefore = previous.typedEarlyPauseProbe ? structuredClone(state().settings) : undefined;
        const onDeploy = (_callback,_profileId,_progress,options)=>{
          if (stock212 || options?.isCollectionPostprocessCall === true) deploymentRequests++;
        };
        const onPostprocess = (game,mod)=>{
          if (game !== G || mod !== probe.modId) return;
          postprocessCompleted = true;
          if (settingsBefore) {
            const changed = (before,after,prefix=[],depth=0)=>{
              if (isDeepStrictEqual(before,after)) return [];
              if (depth>=6 || !before || !after || typeof before!=='object' || typeof after!=='object'
                || Array.isArray(before) || Array.isArray(after)) return [prefix.join('.')];
              return [...new Set([...Object.keys(before),...Object.keys(after)])]
                .flatMap(key=>changed(before[key],after[key],[...prefix,key],depth+1));
            };
            note('typed-early-pause-postprocess-settings',{changed:changed(settingsBefore,state().settings).sort()});
          }
        };
        api.events.on('deploy-mods',onDeploy);
        api.events.on('collection-postprocess-complete',onPostprocess);
        if (stock212) api.events.on('did-install-dependencies',onDependencies);
        const earlyPauseRequestId = previous.typedEarlyPauseProbe ? request('early_pause') : undefined;
        try {
          if (earlyPauseRequestId !== undefined) {
            const result = await rpc(token,'pause_collection_install',{...context, modId:probe.modId,
              downloadId:stage.downloadId, trackedReviewSHA256:probe.trackedReviewSHA256, sessionId:start.sessionId,
              startRequestId:request('start'), requestId:earlyPauseRequestId,
              earlyPause:{acceptNativePostprocess:true,pendingMemberKeys:['requires_'+source.tag]}});
            must(result.earlyPause === true && result.paused === true && result.nativePostprocessObserved === !stock212
              && (!stock212 || (result.nativePostprocessDeferred === true
                && result.nativeToolDiscoveryTimestampRefreshed === false && result.deploymentManifestPreserved === true))
              && result.installationCompleted === false,'FIXTURE_TYPED_EARLY_PAUSE_UNVERIFIED');
          } else {
            must(api.events.emit('pause-collection',G,probe.modId,'user'),'FIXTURE_PRIVATE_CANCEL_PAUSE_HANDLER_MISSING');
          }
          // 2.12 defers postprocessing until a resume completes all required members.
          await wait(()=>(stock212 ? dependencyRounds.length > 0 : postprocessCompleted)
            && state().session.collections.activeSession === undefined
            && (!stock212 || !state().session.base.activity.installing_dependencies?.length),
            'FIXTURE_PRIVATE_CANCEL_PAUSE_POSTPROCESS_NOT_SETTLED');
          if (stock212) {
            await new Promise(resolve=>setTimeout(resolve,500));
            must(isDeepStrictEqual(dependencyRounds,[{game:G,mod:probe.modId,recommendations:false}])
              && !postprocessCompleted && deploymentRequests === 0 && isDeepStrictEqual(pinManifest(),manifestBefore),
              'FIXTURE_PRIVATE_PAUSE_DEFERRED_UNVERIFIED');
          }
        } finally {
          if (stock212) api.events.removeListener('did-install-dependencies',onDependencies);
          api.events.removeListener('deploy-mods',onDeploy);
          api.events.removeListener('collection-postprocess-complete',onPostprocess);
        }
        const paused = state().session.collections.sessionHistory?.[start.sessionId];
        const pausedMember = paused?.mods?.['requires_'+source.tag];
        const afterHost = await rpc(token,'read_native_host_activity',{gameId:G,profileId:P});
        must(paused && quiet(afterHost.activity,0) && (state().session.notifications.dialogs?.length ?? 0) === 0
          && isDeepStrictEqual(snapshot(),expected),'FIXTURE_PRIVATE_CANCEL_PAUSE_PROTECTED_CHANGED');
        const {probeModId,target,before:targetBefore,originalAutoDeploy}=pendingDeploymentProbe;
        const targetAfter=diskProof(target);
        const autoDeployEnabled=state().settings.automation.deploy;
        must(autoDeployEnabled===false && [input.sentinelSha256,input.payloadSha256].includes(targetAfter.sha256)
          && (!stock212 || isDeepStrictEqual(targetAfter,targetBefore)),
          'FIXTURE_PAUSE_PENDING_DEPLOYMENT_UNEXPECTED_RESULT');
        note('private-release-native-version-cancel-paused',{sessionId:start.sessionId,
          ...(earlyPauseRequestId !== undefined && {earlyPauseRequestId}),
          memberStatus:pausedMember?.status,paused:true,queueEmpty:true,protectedUnchanged:true,
          onlyRootPauseCountChanged:attrs.collectionPauseCount,activityBefore,activityAfter:afterHost.activity,
          postprocessCompleted,deploymentRequests,manifestBefore,manifestAfter:pinManifest(),
          ...(stock212 && {dependencyRounds}),
          autoDeployEnabled,targetBefore,targetAfter,pendingPayloadDeployed:targetAfter.sha256===input.payloadSha256});
        await rpc(token,'set_mods_enabled',{...context,requestId:request('pending_payload_restore'),modIds:[probeModId],enabled:false});
        await rpc(token,'deploy_mods',{...context,requestId:request('pending_payload_restore_deploy')});
        must(sha(target)===input.sentinelSha256,'FIXTURE_PAUSE_RESTORE_BYTES_CHANGED');
        if (originalAutoDeploy) {
          await new Promise(resolve=>setTimeout(resolve,6500));
          await rpc(token,'set_deployment_automation',{...context,requestId:request('autodeploy_restore'),
            expectedEnabled:false,enabled:true});
        }
      }
    }
    return;
  }
  let settled;
  const settleDeadline = Date.now() + 30000;
  do {
    settled = await rpc(token,'diagnose_collection_install',{gameId,profileId,collectionModId:probe.modId});
    if (settled.privateReview?.postprocessVerified === true && settled.renderer?.prompts?.done === true) break;
    await new Promise(resolve=>setTimeout(resolve,250));
  } while (Date.now() < settleDeadline);
  const active = state().session.collections.activeSession;
  const member = active?.mods?.['requires_' + source.tag];
  const installed = state().persistent.mods[G]?.[member?.modId];
  must(lookups() > 0 && settled.privateReview?.postprocessVerified === true && active?.sessionId === start.sessionId
    && member?.status === 'installed' && installed?.archiveId === selectedArchiveId, 'FIXTURE_SAME_RENDERER_MEMBER_UNVERIFIED');
  const {inspect} = require('./collection-wizard-dom.cjs');
  const observeDone = expectedTarget => {
    const {candidate,...view} = inspect(document,{t:(...args)=>api.translate(...args)});
    const modal = document.querySelector('#install-finished-dialog');
    const styleChain = [];
    for (let node=modal; node && styleChain.length<12; node=node.parentElement) {
      const style = document.defaultView.getComputedStyle(node);
      styleChain.push({tag:node.tagName,id:node.id,classes:node.getAttribute('class'),display:style.display,
        opacity:style.opacity,visibility:style.visibility,hidden:node.hidden,ariaHidden:node.getAttribute('aria-hidden'),
        rectangles:node.getClientRects().length});
    }
    return {view,hasCandidate:Boolean(candidate),styleChain,
      ...(expectedTarget && {clickedExactCandidate:candidate?.element === expectedTarget})};
  };
  const firstView = observeDone();
  const rootOwner = state().persistent.mods[G][probe.modId];
  const expectedControl = {expectedName:util.renderModName(rootOwner,{version:false}),
    expectedRevision:rootOwner.attributes?.version ?? '0'};
  note('private-release-same-renderer-early-done',{firstView,doneControlReady:settled.privateReview.doneControlReady,...expectedControl});
  must(settled.privateReview.doneControlReady === false && firstView.view.reason === 'wizard_not_visible'
    && firstView.styleChain[0]?.opacity === '0','FIXTURE_SAME_RENDERER_FINISH_FADE_NOT_OBSERVED');
  // Dispatch immediately through MCP; production waits for the actual enabled
  // control. The fixture observes that click without steering the renderer.
  let clickedView, clickCount = 0;
  const observeClick = event => {
    if (event.target?.closest?.('#install-finished-dialog')) {
      clickCount++;
      clickedView = observeDone(event.target.closest('button'));
    }
  };
  document.addEventListener('click',observeClick,true);
  let finish;
  try {
    finish = await rpc(token,'finish_reviewed_private_collection',{...context,...origin,requestId:request('finish'),
      sessionId:start.sessionId,startRequestId:request('start')},[],true);
  } finally { document.removeEventListener('click',observeClick,true); }
  note('private-release-same-renderer-finish-control',{clickedView,clickCount,...expectedControl});
  must(clickCount === 1 && clickedView?.clickedExactCandidate === true && clickedView.view.phase === 'finish'
    && clickedView.view.buttons?.length === 1 && clickedView.view.buttons[0].action === 'done'
    && clickedView.styleChain[0]?.opacity !== '0', 'FIXTURE_SAME_RENDERER_VISIBLE_FINISH_NOT_OBSERVED');
  must(finish.nativeTransitionVerified === true && finish.sessionId === start.sessionId
    && state().session.collections.activeSession === undefined
    && state().session.collections.sessionHistory?.[start.sessionId]?.mods?.['requires_' + source.tag]?.modId === member.modId,
    'FIXTURE_SAME_RENDERER_FINISH_UNVERIFIED');
  await rpc(token,'deploy_mods',{...context,requestId:request('deploy')});
  const manifestSHA256 = sha(contained(path.join(input.game,'vortex.deployment.json')));
  const conflicts = await rpc(token,'refresh_private_collection_conflicts',{...context,...origin,requestId:request('conflicts'),manifestSHA256});
  const payloadPath = patchVariant ? stalePatch.relativePath : expectedMember.payloadPath;
  const expectedSHA = patchVariant ? stalePatch.expectedSha256 : expectedMember.payloadSha256;
  const staged = diskProof(contained(path.join(input.stage,installed.installationPath,payloadPath)));
  const deployed = diskProof(contained(path.join(input.game,payloadPath)));
  if (patchVariant) {
    const now = state(), mods = now.persistent.mods[G], [rule] = mods[probe.modId].rules;
    must(member.modId !== staleOwnerId && isDeepStrictEqual(readPatchOwner(),variantBaseline.owner)
      && isDeepStrictEqual(mods[patchVariant.legacyModId],variantBaseline.legacy)
      && now.persistent.profiles[P].modState[patchVariant.legacyModId]?.enabled !== true
      && isDeepStrictEqual(now.persistent.profiles[patchVariant.profileId],variantBaseline.profile)
      && isDeepStrictEqual(mods[probe.modId].rules,variantBaseline.rules)
      && [...variantBaseline.files,...variantBaseline.legacyFiles].every(file=>{
        const observed = diskProof(file.path);
        return observed.sha256 === file.sha256 && observed.filesystemId === file.filesystemId;
      })
      && util.findModByRef(rule.reference,mods,undefined,util.ruleInstallSpec(rule))?.id === member.modId
      && util.findModByRef(variantBaseline.oldRule.reference,mods,undefined,util.ruleInstallSpec(variantBaseline.oldRule))?.id === staleOwnerId
      && now.persistent.profiles[P].modState[member.modId]?.enabled === true
      && now.persistent.profiles[P].modState[staleOwnerId]?.enabled !== true,'FIXTURE_VARIANT_MIGRATION_UNVERIFIED');
    const automation = await rpc(token,'read_deployment_automation',{gameId:G,profileId:P});
    must(automation.enabled === false && automation.pendingDeployment === false,'FIXTURE_AUTO_DEPLOY_PENDING');
    const restored = await rpc(token,'set_deployment_automation',{...context,requestId:input.runId+'_variant_auto_on',
      expectedEnabled:false,enabled:true});
    must(restored.enabled === true && restored.deploymentManifestPreserved === true,'FIXTURE_AUTO_DEPLOY_RESTORE_UNVERIFIED');
    note('private-release-native-variant-verified',{staleOwnerId,newOwnerId:member.modId,selectedArchiveId,staged,deployed,
      oldFiles:variantBaseline.files,legacyFiles:variantBaseline.legacyFiles,rollbackProfile:variantBaseline.profile.id});
  }
  must(conflicts.recalculationVerified === true && conflicts.count === 0 && staged.sha256 === expectedSHA
    && staged.sha256 === deployed.sha256 && staged.filesystemId === deployed.filesystemId
    && staged.links >= 2 && deployed.links >= 2,
    'FIXTURE_SAME_RENDERER_DEPLOYMENT_UNVERIFIED');
  note('private-release-same-renderer-verified',{rendererPid:process.pid, readiness,
    requests:Object.fromEntries(['stage','start','finish','deploy','conflicts'].map(step=>[step,request(step)])),
    sessionId:start.sessionId, memberModId:member.modId, selectedArchiveId, fixtureLookups:lookups(),
    manifestSHA256, staged,deployed});
}

async function requiredWizardProbe(api, token, health, boundary, note) {
  boundary();
  const probe = input.wizardProbe, state = () => api.getState();
  must(reviewedModernStock && sha(contained(probe.collectionPath)) === probe.sha256,
    'WIZARD_PROBE_INPUT_CHANGED');
  const readiness = await rpc(token, 'read_collection_wizard');
  note('required-wizard-idle', { readiness });
  must(readiness.status === 'idle' && readiness.sourceAdmitted === true, 'WIZARD_PROBE_NOT_SOURCE_ADMITTED');

  // The stock driver uses the metadata embedded in this fixture download.
  // This fixture account has no credentials and no real account identity.
  const user = { memberId: 1000000000, name: 'Private Fixture' };
  must(state().persistent.nexus?.userInfo == null, 'FIXTURE_NEXUS_ACCOUNT_PRESENT');
  api.store.dispatch({ type: 'SET_USER_INFO', payload: { userId: user.memberId, name: user.name } });
  const version = await util.getGame(G).getInstalledVersion(selectors.discoveryByGame(state(), G));
  must(typeof version === 'string' && version !== '0.0.0' && version.length > 0, 'WIZARD_PROBE_VERSION_UNAVAILABLE');
  if (probe.privateStage?.sameRenderer) {
    await sameRendererPrivateProbe(api,token,health,boundary,note);
    return;
  }
  const ids = { collectionId: 1000000001, revisionId: 1000000002, revisionNumber: 1,
    collectionSlug: 'offline-required-vortex-fixture' };
  const collectionInfo = { id: ids.collectionId, slug: ids.collectionSlug, name: probe.collectionName ?? 'Private Required Wizard Fixture',
    game: { domainName: G }, user, summary: 'Private offline fixture', description: 'Private offline fixture' };
  const revisionInfo = { id: ids.revisionId, revisionNumber: ids.revisionNumber, collection: collectionInfo,
    modFiles: [], gameVersions: [{ reference: version }] };
  const [archiveId] = await native(api, 'import-downloads', cb => [[probe.collectionPath], values => cb(null, values), true]);
  await wait(() => state().persistent.downloads.files[archiveId]?.state === 'finished', 'WIZARD_PROBE_ROOT_IMPORT_TIMEOUT');
  const imported = contained(path.join(input.downloads, state().persistent.downloads.files[archiveId].localPath));
  must(sha(imported) === probe.sha256, 'WIZARD_PROBE_IMPORTED_BYTES_CHANGED');
  for (const [key, value] of Object.entries({ name: collectionInfo.name, version: '1',
    'nexus.ids': ids, 'nexus.collectionInfo': collectionInfo, 'nexus.revisionInfo': revisionInfo }))
    api.store.dispatch(actions.setDownloadModInfo(archiveId, key, value));
  const modId = await native(api, 'start-install-download', cb => [
    archiveId, { allowAutoEnable: false, profileId: P }, cb,
  ]);
  const owner = state().persistent.mods[G]?.[modId];
  must(owner?.archiveId === archiveId && owner.type === 'collection', 'WIZARD_PROBE_NATIVE_OWNER_UNVERIFIED');
  const recipe = diskProof(path.join(input.stage, owner.installationPath, 'collection.json'));
  must(recipe.sha256 === probe.recipeSha256, 'WIZARD_PROBE_RECIPE_CHANGED');
  note('required-wizard-root-installed', { archiveId, modId, version, imported: diskProof(imported), recipe,
    collectionId: ids.collectionId, revisionId: ids.revisionId, revisionNumber: ids.revisionNumber });
  if (probe.binaryPatchOnly) {
    // The public stock wizard role continues to refuse patched rules.
    const deadline = Date.now() + 20000;
    let held;
    for (;;) {
      held = await rpc(token, 'read_collection_wizard');
      must(held.status !== 'ready', 'WIZARD_PROBE_BINARY_PATH_UNEXPECTEDLY_READY');
      if (held.status === 'held' && held.reason === 'COLLECTION_WIZARD_REQUIRED_BUNDLE_NOT_REVIEWED') break;
      if (Date.now() >= deadline) {
        note('owned-native-patch-readiness-unverified', { held });
        throw Error('WIZARD_PROBE_BINARY_PATH_NOT_HELD');
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    note('owned-native-patch-agent-refused', { reason: held.reason });
    const { runOwnedPatchProbe } = require('./native-collection-patch-probe.cjs');
    const { inspect } = require('./collection-wizard-dom.cjs');
    await runOwnedPatchProbe({ api, input, probe, owner, modId, archiveId, boundary, contained, inspect, note });
    return;
  }
  const optional = probe.optionalMember;
  const expectedRules = probe.members.map(member => ({ ...member, type: 'requires' }));
  if (optional) expectedRules.push({ ...optional, type: 'recommends' });
  const matchesRule = (rule, member) => rule.type === member.type && member.tag === rule.reference.tag
    && member.archiveName === rule.reference.fileExpression;
  must(owner.rules?.length === expectedRules.length
    && expectedRules.every(member => owner.rules.filter(rule => matchesRule(rule, member)).length === 1),
    'WIZARD_PROBE_NATIVE_OWNER_UNVERIFIED');

  async function readReady(action) {
    const deadline = Date.now() + 20000;
    for (;;) {
      const observed = await rpc(token, 'read_collection_wizard');
      if (observed.status === 'ready' && observed.action === action) return observed;
      if (Date.now() >= deadline) {
        note('required-wizard-readiness-held', { action, observed });
        throw Error('WIZARD_PROBE_READINESS_' + observed.reason);
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  const context = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds']
    .map(key => [key, health[key]]));
  const args = { ...context, modId, archiveId, collectionId: ids.collectionId, revisionId: ids.revisionId,
    revisionNumber: ids.revisionNumber };
  async function click(action, transition) {
    const observed = await readReady(action);
    for (const key of ['modId', 'archiveId', 'collectionId', 'revisionId', 'revisionNumber'])
      must(observed[key] === args[key], 'WIZARD_PROBE_OBSERVED_IDENTITY_CHANGED');
    boundary();
    const requestId = input.runId + '_wizard_' + action;
    const acknowledgement = await rpc(token, 'advance_collection_wizard', { ...args, action, requestId });
    const reconciliation = await rpc(token, 'reconcile_operation', { requestId });
    must(acknowledgement.transition === transition && acknowledgement.nativeTransitionVerified === true
      && reconciliation.terminalOperationVerified === true && !reconciliation.interlock
      && reconciliation.completion?.requestId === requestId, 'WIZARD_PROBE_TRANSITION_UNVERIFIED');
    note('required-wizard-' + action, { observed, acknowledgement, reconciliation });
    return reconciliation.completion;
  }
  async function waitForRendererMarker(marker, afterCursor) {
    const scope = {gameId:G, profileId:P};
    for (let i = 0; i < 5; i++) {
      const snapshot = await rpc(token, 'wait_for_collection_activity', {...scope, afterCursor, timeoutMs:4000});
      must(snapshot.renderer.available && snapshot.nativeEffects === false, 'WIZARD_RENDERER_ACTIVITY_UNAVAILABLE');
      if (snapshot.renderer.prompts[marker]) {
        note('required-wizard-renderer-activity', {marker, status:snapshot.status, nativeEffects:false});
        return snapshot.cursor;
      }
      afterCursor = snapshot.cursor;
    }
    throw Error('WIZARD_RENDERER_ACTIVITY_TIMEOUT');
  }
  const finishAction = optional ? 'finish_without_optionals' : 'done';
  async function recordHealth() {
    const { collectionSession } = await rpc(token, 'read_collection_health');
    must(collectionSession?.available === true && collectionSession.present === true
      && collectionSession.stalled === false && collectionSession.counters?.totalRequired === probe.members.length
      && collectionSession.counters.installedCount === probe.members.length
      && (!optional || collectionSession.counters.totalOptional === 1 && collectionSession.counters.ignoredCount === 1),
      'WIZARD_PROBE_COLLECTION_HEALTH_UNVERIFIED');
    note('required-wizard-collection-health', { collectionSession });
    return state().session.collections.activeSession;
  }
  let session, finished;
  if (input.wizardRunner) {
    verifyPlanClientSources();
    const {clientRemote} = await import(pathToFileURL(path.join(input.planClientRoot, 'bridge.mjs')).href);
    verifyPlanClientSources();
    const observed = new Map(), acknowledgements = new Map(), markers = new Set();
    const transport = async (method, params) => {
      must(method === 'tools/call', 'WIZARD_RUNNER_UNEXPECTED_METHOD');
      const { name, arguments: paramsArgs } = params;
      if (name === 'advance_collection_wizard') {
        boundary();
        if (paramsArgs.action === 'done') session = await recordHealth();
        const acknowledgement = await rpc(token, name, paramsArgs, ['GAME_RUNNING']);
        if (acknowledgement.refused === 'GAME_RUNNING') throw Error('GAME_RUNNING');
        acknowledgements.set(paramsArgs.requestId, acknowledgement);
        // Lose the start acknowledgement after the real host accepted it.
        if (paramsArgs.action === 'install_now') throw Error('FIXTURE_LOST_ACKNOWLEDGEMENT');
        return {structuredContent: acknowledgement};
      }
      const value = await rpc(token, name, paramsArgs);
      if (name === 'wait_for_collection_activity') {
        for (const marker of ['installNow', 'done']) {
          if (value.renderer?.prompts?.[marker] && !markers.has(marker)) {
            markers.add(marker);
            note('required-wizard-renderer-activity', { marker, status: value.status, nativeEffects: value.nativeEffects });
          }
        }
      }
      if (name === 'read_collection_wizard' && value.status === 'ready') observed.set(value.action, value);
      if (name === 'reconcile_operation' && value.terminalOperationVerified && acknowledgements.has(paramsArgs.requestId)) {
        const { action } = value.completion;
        note('required-wizard-' + action, { observed: observed.get(action),
          acknowledgement: acknowledgements.get(paramsArgs.requestId), reconciliation: value });
        acknowledgements.delete(paramsArgs.requestId);
        if (action === 'done') finished = value.completion;
      }
      return {structuredContent: value};
    };
    const request = {name: 'run_collection_wizard', arguments: {context, modId, archiveId,
      collectionId: ids.collectionId, revisionId: ids.revisionId, revisionNumber: ids.revisionNumber, apply: true,
      startRequestId: input.runId + '_wizard_install_now', doneRequestId: input.runId + '_wizard_done'}};
    const first = (await clientRemote('tools/call', request, transport)).structuredContent;
    must(first.status === 'complete' && finished?.transition === 'finished',
      'WIZARD_RUNNER_NATIVE_UNVERIFIED_' + (first.observedRefusal ?? first.code));
    const resumed = (await clientRemote('tools/call', request, transport)).structuredContent;
    must(isDeepStrictEqual(first, resumed), 'WIZARD_RUNNER_RESUME_MISMATCH');
    note('required-wizard-runner-verified', { first, resumed, discardedStartAcknowledgement: true });
  } else {
    const installCursor = await waitForRendererMarker('installNow');
    await click('install_now', 'started');
    await waitForRendererMarker('done', installCursor);
    await readReady(finishAction);
    session = await recordHealth();
  }
  const members = Object.values(session?.mods ?? {});
  must(session?.collectionId === modId && session.profileId === P && members.length === expectedRules.length,
    'WIZARD_PROBE_SESSION_MEMBERS_UNVERIFIED');
  const verifiedMembers = probe.members.map(expected => {
    const rows = members.filter(row => row.rule?.reference?.tag === expected.tag
      && row.rule.reference.fileExpression === expected.archiveName);
    const member = state().persistent.mods[G]?.[rows[0]?.modId];
    must(rows.length === 1 && rows[0].status === 'installed' && member?.state === 'installed',
      'WIZARD_PROBE_MEMBER_UNVERIFIED');
    const staged = diskProof(path.join(input.stage, member.installationPath, expected.payloadPath));
    must(staged.sha256 === expected.payloadSha256, 'WIZARD_PROBE_MEMBER_BYTES_CHANGED');
    return { tag: expected.tag, memberModId: member.id, installationPath: member.installationPath, staged };
  });
  must(new Set(verifiedMembers.map(member => member.memberModId)).size === verifiedMembers.length,
    'WIZARD_PROBE_MEMBER_IDS_AMBIGUOUS');
  if (optional) {
    const [expected] = expectedRules.filter(rule => rule.type === 'recommends');
    const [skipped] = members.filter(row => matchesRule(row.rule, expected));
    const writtenRules = state().persistent.mods[G]?.[modId]?.rules;
    const absent = typeof util.findModByRef === 'function'
      && util.findModByRef(skipped?.rule?.reference, state().persistent.mods[G]) === undefined;
    must(skipped?.status === 'ignored' && skipped.modId === undefined && absent
      && writtenRules?.filter(rule => matchesRule(rule, expected) && rule.ignored === true).length === 1,
      'WIZARD_PROBE_OPTIONAL_WRONG_STATE');
    note('required-wizard-optional-skipped', { tag: optional.tag, status: skipped.status, absent });
  }
  if (!input.wizardRunner) finished = await click(finishAction, 'finished');
  const collections = state().session.collections;
  const historical = collections.sessionHistory?.[session.sessionId];
  must(collections.activeSession === undefined && collections.lastActiveSessionId === session.sessionId
    && historical?.collectionId === modId && historical.profileId === P
    && isDeepStrictEqual(Object.values(historical.mods ?? {}), members)
    && verifiedMembers.every(({ staged }) => isDeepStrictEqual(diskProof(staged.path), staged)),
    'WIZARD_PROBE_HISTORY_UNVERIFIED');
  note('required-wizard-member-verified', { sessionId: session.sessionId, rootModId: modId,
    historyVerified: true, members: verifiedMembers });
  if (probe.releaseStateProbe) {
    const snapshot = await rpc(token, 'read_collection_release_state', { gameId: G, profileId: P });
    const owners = [modId, ...verifiedMembers.map(member => member.memberModId)].map(id => {
      const observed = snapshot.raw?.mods?.find(row => row.id === id);
      const live = state().persistent.mods[G]?.[id];
      must(observed?.state === 'installed' && observed.archiveId === live.archiveId
        && observed.installationPath === live.installationPath
        && observed.enabled === (state().persistent.profiles[P].modState?.[id]?.enabled === true),
      'WIZARD_RELEASE_STATE_OWNER_MISMATCH');
      return { id, archiveId: observed.archiveId, enabled: observed.enabled };
    });
    must(snapshot.gameId === G && snapshot.profileId === P && snapshot.nativeEffects === false
      && snapshot.diskDeploymentVerified === false, 'WIZARD_RELEASE_STATE_SCOPE_MISMATCH');
    note('required-wizard-release-state-verified', { gameId: snapshot.gameId, profileId: snapshot.profileId,
      nativeEffects: snapshot.nativeEffects, diskDeploymentVerified: snapshot.diskDeploymentVerified, owners });
  }
  if (probe.releaseCaptureProbe) {
    boundary();
    const privateProbe = probe.privateStage;
    if (privateProbe?.lifecycle || privateProbe?.retirement) {
      const source = privateProbe.lifecycle || privateProbe.retirement;
      const member = state().persistent.mods[G][verifiedMembers[0].memberModId];
      let originalArchiveId = member.archiveId;
      if (privateProbe.reuse) {
        const historical = state().persistent.downloads.files[member.archiveId];
        must(historical?.state === 'finished'
          && sha(contained(path.join(input.downloads,historical.localPath))) === privateProbe.reuse.historicalSHA256
          && sha(contained(privateProbe.reuse.archivePath)) === source.archiveSHA256
          && privateProbe.reuse.historicalSHA256 !== source.archiveSHA256, 'FIXTURE_REUSE_INPUTS_UNVERIFIED');
        [originalArchiveId] = await native(api, 'import-downloads', cb => [
          [privateProbe.reuse.archivePath], values => cb(null, values), true,
        ]);
        await wait(() => state().persistent.downloads.files[originalArchiveId]?.state === 'finished',
          'FIXTURE_REUSE_CANONICAL_IMPORT_TIMEOUT');
        must(originalArchiveId && originalArchiveId !== member.archiveId, 'FIXTURE_REUSE_ARCHIVES_NOT_DISTINCT');
        // Model the historical collection's prior reference to this owner. Native
        // installation already bound its real archiveId; retain that identity.
        api.store.dispatch(actions.setModAttribute(G,member.id,'referenceTag',source.tag));
      }
      const file = state().persistent.downloads.files[originalArchiveId];
      must(file?.state === 'finished' && file.size === source.archiveBytes && file.fileMD5 === source.md5
        && sha(contained(path.join(input.downloads,file.localPath))) === source.archiveSHA256
        && file.localPath === source.archiveName, 'FIXTURE_PRIVATE_ORIGINAL_UNVERIFIED');
      const fixtureIds = {modId:source.modId,fileId:source.fileId};
      markFixtureOriginal(api,actions,originalArchiveId,fixtureIds);
      for (const [key,value] of Object.entries({...fixtureIds,...(!privateProbe.reuse ? {fileMD5:source.md5} : {}),source:'nexus'}))
        api.store.dispatch(actions.setModAttribute(G,member.id,key,value));
      if (privateProbe.lifecycle) {
        const requestId = input.runId + '_disable_public_fixture_root';
        await rpc(token,'set_mods_enabled',{...context,requestId,modIds:[modId],enabled:false});
        const confirmed = await rpc(token,'reconcile_operation',{requestId});
        must(confirmed.terminalOperationVerified === true && confirmed.completion.enabled === false,
          'FIXTURE_PUBLIC_ROOT_DISABLE_UNVERIFIED');
      }
      note('private-release-fixture-original-prepared',{archiveId:originalArchiveId,memberModId:member.id,
        archiveSHA256:source.archiveSHA256,sha256:verifiedMembers[0].staged.sha256,
        ...(privateProbe.reuse ? {historicalArchiveId:member.archiveId} : {})});
    }
    verifyPlanClientSources();
    const collector = path.join(input.planClientRoot, 'collect-release-state.mjs');
    const { collectReleaseState, inspectReleaseCapture, recoverReleaseCapture, runReleaseInstallation } = await import(pathToFileURL(collector).href);
    const packet = contained(path.join(root, 'release-disk-input.json'));
    const manifestFile = contained(path.join(input.game, 'vortex.deployment.json'));
    fs.writeFileSync(packet, JSON.stringify({ schema: 'read-capture-disk-input/1',
      observedAtUTC: new Date().toISOString(), health: context,
      manifestSHA256: sha(manifestFile),
      preferenceCandidates: [contained(path.join(input.game, 'fixture-preferences.json'))] }), { flag: 'wx' });
    const options = { input: packet, inputSHA256: sha(packet), output: contained(path.join(root, 'release-capture')),
      candidate: { path: probe.collectionPath, sha256: probe.sha256 } };
    const captured = await collectReleaseState({ ...options, call: (name, args) => rpc(token, name, args) });
    const recovered = await recoverReleaseCapture(options);
    must(captured.manifestPairs === verifiedMembers.length
      && isDeepStrictEqual(recovered, { ...captured, recovered: true }), 'WIZARD_RELEASE_DISK_CAPTURE_UNVERIFIED');
    note('required-wizard-release-capture-verified', { captured, recovered });
    if (probe.privateStage) {
      const {modId:privateModId, candidate, trackedReviewSHA256, recipeSHA256} = probe.privateStage;
      const before = await collectReleaseState({ ...options, candidate, output:contained(path.join(root, 'private-stage-before')),
        call: (name, args) => rpc(token, name, args) });
      const scope = {gameId:G, profileId:P};
      const privateArgs = { ...context, modId:privateModId, trackedReviewSHA256 };
      const rejectedId = input.runId + '_private_stage_drift', requestId = input.runId + '_private_stage';
      const plan = {before:{path:before.file,sha256:before.sha256},root:{modId:privateModId,trackedReviewSHA256},requests:{stage:requestId,
        start:input.runId + '_private_start', finish:input.runId + '_private_finish',
        deploy:input.runId + '_private_deploy', conflicts:input.runId + '_private_conflicts'}};
      if (privateProbe.lifecycle) {
        const files = probe.members.map((member,index) => ({path:member.payloadPath,owner:'native-required-' + (index + 1),
          bytes:Buffer.byteLength('OWN REQUIRED COLLECTION MEMBER ' + (index + 1) + '\n'),sha256:member.payloadSha256}));
        const expected = contained(path.join(root,'private-expected-deployment.json'));
        fs.writeFileSync(expected,JSON.stringify({schema:'collection-expected-deployment/1',candidateSHA256:candidate.sha256,files}),{flag:'wx'});
        plan.deployment = {expected:{path:expected,sha256:sha(expected)}};
      }
      const planFile = contained(path.join(root, 'release-chain-plan.json'));
      const planHandle = fs.openSync(planFile, 'wx');
      try { fs.writeFileSync(planHandle, JSON.stringify(plan)); fs.fsyncSync(planHandle); }
      finally { fs.closeSync(planHandle); }
      const planSHA256 = sha(planFile);
      const baselineError = 'COLLECTION_WIZARD_PRIVATE_RELEASE_BASELINE_DIFFERS';
      const stateSHA256 = before.releaseBaseline.stateSHA256;
      const differentState = (stateSHA256[0] === '0' ? '1' : '0') + stateSHA256.slice(1);
      const rejected = await rpc(token, 'stage_reviewed_collection', { ...privateArgs, requestId:rejectedId,
        releaseBaseline:{...before.releaseBaseline,stateSHA256:differentState} }, [baselineError]);
      const failed = await rpc(token, 'reconcile_operation', {requestId:rejectedId});
      const live = await rpc(token, 'read_collection_release_state', scope);
      must(rejected.refused === baselineError && failed.failure?.errorCode === baselineError
        && failed.failure.effectsMayHaveOccurred === false && failed.interlock === null
        && crypto.createHash('sha256').update(JSON.stringify(live)).digest('hex') === stateSHA256
        && sha(manifestFile) === before.releaseBaseline.manifestSHA256,
      'WIZARD_PRIVATE_STAGE_DRIFT_NOT_REFUSED');
      let discardedResponse = false;
      const automated = await runReleaseInstallation({...plan,stopAfterStage:true,call:async (name,args) => {
        const response = await rpc(token,name,args);
        if (name !== 'stage_reviewed_collection') return response;
        discardedResponse = true;
        throw Error('FIXTURE_STAGE_RESPONSE_DISCARDED');
      }});
      must(discardedResponse && automated.status === 'staged' && isDeepStrictEqual(automated.completed,['stage']),
        'WIZARD_PRIVATE_AUTOMATED_STAGE_UNVERIFIED');
      note('required-wizard-private-automated-stage', {automated,discardedResponse});
      const observed = await rpc(token, 'reconcile_operation', {requestId});
      const owner = state().persistent.mods[G]?.[privateModId];
      must(observed.terminalOperationVerified === true && observed.interlock === null
        && observed.completion?.modId === privateModId && observed.completion.enabled === false
        && owner?.archiveId === observed.completion.downloadId
        && sha(manifestFile) === before.releaseBaseline.manifestSHA256,
      'WIZARD_PRIVATE_STAGE_COMPLETION_UNVERIFIED');
      const stagedRecipe = diskProof(path.join(input.stage, privateModId, 'collection.json'));
      must(stagedRecipe.sha256 === recipeSHA256, 'WIZARD_PRIVATE_STAGE_RECIPE_CHANGED');
      note('required-wizard-private-stage-verified', {before, rejectedId, requestId, stagedRecipe});
      const status = await inspectReleaseCapture({ ...plan, call: (name, args) => rpc(token, name, args) });
      must(status.status === 'awaiting_receipt' && isDeepStrictEqual(status.completed, ['stage'])
        && status.next?.requestId === plan.requests.start && status.root?.modId === privateModId
        && status.root.downloadId === observed.completion.downloadId && status.replayAllowed === false,
      'WIZARD_PRIVATE_RELEASE_STATUS_UNVERIFIED');
      note('required-wizard-private-release-status', {planSHA256, status});
      if (privateProbe.retirement) {
        const keepers = contained(path.join(path.dirname(input.adapterReceipts), 'collection-retirement-keepers'));
        fs.mkdirSync(keepers);
        const keeper = contained(path.join(keepers, candidate.sha256 + '.zip'));
        fs.copyFileSync(candidate.path, keeper, fs.constants.COPYFILE_EXCL);
        const fingerprint = await rpc(token, 'read_mod_record_fingerprints', { ...scope, modIds:[privateModId] });
        const retireRequestId = input.runId + '_private_retire';
        const result = await rpc(token, 'retire_reviewed_collection', { ...context, modId:privateModId,
          expectedRootSHA256:fingerprint.records[0].recordDigest, keeperSHA256:candidate.sha256, requestId:retireRequestId });
        const reconciled = await rpc(token, 'reconcile_operation', { requestId:retireRequestId });
        must(result.rootRemoved && result.rootArchiveRemoved && result.memberModsPreserved
          && result.memberDownloadsPreserved && result.profilesPreserved && result.settingsPreserved
          && reconciled.terminalOperationVerified && sha(manifestFile) === before.releaseBaseline.manifestSHA256
          && fs.existsSync(stagedRecipe.path) === false && sha(keeper) === candidate.sha256,
        'WIZARD_PRIVATE_RETIREMENT_UNVERIFIED');
        note('required-wizard-private-retirement-verified', { retireRequestId, keeper, result });
      }
    }
    verifyPlanClientSources();
    boundary();
  }
  if (probe.manualOptional) {
    const { runOwnedOptionalMemberProbe } = require('./native-collection-optional-probe.cjs');
    const verifyDeployment = async evidence => {
      const requestId = input.runId + '_manual_optional_deploy';
      const completion = await rpc(token, 'deploy_mods', { ...context, requestId });
      const reconciliation = await rpc(token, 'reconcile_operation', { requestId });
      must(completion.deploymentPromiseResolved === true && reconciliation.terminalOperationVerified === true,
        'MANUAL_OPTIONAL_DEPLOY_RECEIPT');
      const manifest = JSON.parse(fs.readFileSync(contained(path.join(input.game, 'vortex.deployment.json')), 'utf8'));
      must(manifest.gameId === G && norm(manifest.stagingPath) === norm(input.stage)
        && norm(manifest.targetPath) === norm(input.game) && manifest.deploymentMethod === 'hardlink_activator',
      'MANUAL_OPTIONAL_MANIFEST');
      const matches = manifest.files.filter(row => row.relPath.replaceAll('\\', '/') === evidence.payloadPath);
      must(matches.length === 1 && matches[0].source === evidence.installationPath && matches[0].target === '',
        'MANUAL_OPTIONAL_OWNER');
      return { deployed: diskProof(evidence.target), manifestSource: matches[0].source };
    };
    await runOwnedOptionalMemberProbe({ api, actions, util, input, probe, root, modId, archiveId, session,
      finished, boundary, contained, diskProof, bounded, wait, verifyDeployment, note });
  }
}
async function downloadRetirementProbe(api, token, health, boundary, note) {
  const [targetSource, siblingSource] = input.downloadRetirementProbe;
  must(reviewedModernStock && input.installRoute === 'mcp-local-archive' && targetSource.role === 'target'
    && siblingSource.role === 'sibling' && targetSource.name !== siblingSource.name, 'FIXTURE_DOWNLOAD_RETIREMENT_SCOPE');
  const pins = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds']
    .map(key => [key, health[key]]));
  const manifest = contained(path.join(input.game, 'vortex.deployment.json'));
  const context = { gameId: G, profileId: P };
  const state = () => api.getState().persistent;
  async function seed(source) {
    boundary();
    const archive = contained(source.archive);
    must(sha(archive) === source.sha256, 'FIXTURE_RETIREMENT_SOURCE_CHANGED');
    const [downloadId] = await native(api, 'import-downloads', cb => [[archive], values => cb(null, values), true]);
    await wait(() => state().downloads.files[downloadId]?.state === 'finished', 'FIXTURE_RETIREMENT_IMPORT_TIMEOUT');
    const identity = { modId: source.nexusModId, fileId: source.nexusFileId };
    for (const [key, value] of Object.entries({ ...identity, source: 'nexus', ids: identity,
      'nexus.ids': { ...identity, gameId: G }, meta: { domainName: G, details: identity } })) {
      api.store.dispatch(actions.setDownloadModInfo(downloadId, key, value));
    }
    const archiveFile = contained(path.join(input.downloads, source.name));
    must(state().downloads.files[downloadId]?.localPath === path.basename(archiveFile)
      && sha(archiveFile) === source.sha256, 'FIXTURE_RETIREMENT_IMPORTED_ARCHIVE_UNVERIFIED');
    return { ...context, downloadId, nexusModId: identity.modId, nexusFileId: identity.fileId };
  }
  async function ready(identity) {
    const deadline = Date.now() + 20000;
    for (;;) {
      const result = await rpc(token, 'read_download_retirement_readiness', identity, ['DOWNLOAD_RETIRE_HOST_BUSY']);
      if (!result.refused) return result;
      must(Date.now() < deadline, 'FIXTURE_RETIREMENT_HOST_NOT_IDLE');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  const siblingIdentity = await seed(siblingSource);
  const siblingBeforeInstall = await ready(siblingIdentity);
  const targetIdentity = await seed(targetSource);
  const owned = await native(api, 'start-install-download', cb => [
    siblingIdentity.downloadId, { allowAutoEnable: false, profileId: P }, cb,
  ]);
  must(state().mods[G]?.[owned]?.archiveId === siblingIdentity.downloadId
    && state().profiles[P]?.modState?.[owned]?.enabled !== true, 'FIXTURE_RETIREMENT_INSTALLED_CONSUMER_UNVERIFIED');
  const targetReady = await ready(targetIdentity);
  function args(identity, proof, requestId) {
    const file = contained(proof.file);
    must(norm(path.dirname(file)) === norm(input.downloads) && proof.downloadId === identity.downloadId
      && proof.trackedConsumersAbsent === true && proof.downloadNameUnique === true,
    'FIXTURE_RETIREMENT_READINESS_UNVERIFIED');
    return { ...pins, ...identity, requestId, archivePath: file,
      size: proof.size, sha256: proof.sha256, archiveGenerationSHA256: proof.archiveGenerationSHA256,
      manifestSHA256: sha(manifest) };
  }
  const target = args(targetIdentity, targetReady, targetSource.requestId);
  const sibling = args(siblingIdentity, siblingBeforeInstall, siblingSource.requestId);
  const stale = { ...target, requestId: target.requestId.replace(/_target$/, '_stale'), archiveGenerationSHA256: '0'.repeat(64) };
  const manifestBefore = diskProof(manifest);
  const siblingBefore = diskProof(sibling.archivePath);
  const originalBefore = diskProof(target.archivePath);
  const protectedBefore = snapshot(true);
  function snapshot(withoutTarget) {
    const persistent = state();
    const files = { ...persistent.downloads.files };
    if (withoutTarget) delete files[target.downloadId];
    return structuredClone({ files, checkpoints: persistent.downloads.checkpoints, mods: persistent.mods,
      profiles: persistent.profiles, settings: api.getState().settings,
      deployment: persistent.deployment, collections: persistent.collections });
  }
  async function rejectBeforeEffects(request, accepted) {
    boundary();
    const before = snapshot(false);
    const refusal = await rpc(token, 'retire_download', request, accepted);
    const reconciled = await rpc(token, 'reconcile_operation', { requestId: request.requestId });
    must(accepted.includes(refusal.refused) && reconciled.failure?.effectsMayHaveOccurred === false
      && reconciled.completion === null && reconciled.interlock === null && reconciled.receiptIssues.length === 0
      && isDeepStrictEqual(snapshot(false), before) && isDeepStrictEqual(diskProof(sibling.archivePath), siblingBefore)
      && isDeepStrictEqual(diskProof(target.archivePath), originalBefore) && isDeepStrictEqual(diskProof(manifest), manifestBefore),
    'FIXTURE_RETIREMENT_REFUSAL_CHANGED_STATE');
    return { requestId: request.requestId, error: refusal.refused };
  }
  const refused = [
    await rejectBeforeEffects(sibling, ['DOWNLOAD_RETIRE_INSTALLED_LINK_PRESENT', 'DOWNLOAD_RETIRE_TARGET_IN_USE']),
    await rejectBeforeEffects(stale, ['DOWNLOAD_RETIRE_ARCHIVE_PIN_CHANGED']),
  ];
  const dispatch = api.store.dispatch;
  const removals = [];
  let completed;
  try {
    api.store.dispatch = function(action, ...rest) {
      if (action?.type === 'REMOVE_DOWNLOAD') {
        const stack = String(new Error().stack).split('\n').slice(2);
        removals.push({ id: action.payload?.id, stockRendererFrame: stack.some(line => /[\\/]app\.asar[\\/]/i.test(line)) });
      }
      return dispatch.call(this, action, ...rest);
    };
    boundary();
    if (input.cleanupBatchProbe) {
      must(input.hostVersion==='2.12.0' && process.env.VORTEX_AGENT_NATIVE_FIXTURE===root,'CLEANUP_FIXTURE_SCOPE');
      const inventory=await rpc(token,'read_cleanup_inventory',context);
      must(inventory.metadataOnly && inventory.archives.some(a=>a.downloadId===sibling.downloadId && a.reasons.includes('OWNED'))
        && inventory.archives.some(a=>a.downloadId===target.downloadId && a.status==='needs_review'),'CLEANUP_FIXTURE_INVENTORY');
      const {gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,manifestSHA256,...item}=target;
      const reviewArgs={context:{gameId,profileId,gamePath,stagingPath,downloadPath,filesystemIds,manifestSHA256},targets:[item]};
      const plan=await rpc(token,'read_cleanup_batch',reviewArgs);
      must(plan.status==='reviewed','CLEANUP_FIXTURE_REVIEW_'+plan.code);
      const apply={...reviewArgs,reviewSHA256:plan.reviewSHA256,externalInputsAndRollbackExcluded:true};
      boundary();
      const first=await rpc(token,'apply_cleanup_batch',apply,[],true);
      must(first.status==='completed' && first.results[0].status==='verified','CLEANUP_FIXTURE_APPLY_'+first.code);
      const repeat=await rpc(token,'apply_cleanup_batch',apply,[],true);
      must(repeat.status==='completed' && repeat.results[0].status==='previously_verified','CLEANUP_FIXTURE_REPEAT_'+repeat.code);
      note('cleanup-batch-verified',{first,repeat,reviewSHA256:plan.reviewSHA256});
    } else completed = await rpc(token, 'retire_download', target, [], true);
  } finally { api.store.dispatch = dispatch; }
  const reconciliation = await rpc(token, 'reconcile_operation', { requestId: target.requestId });
  if(input.cleanupBatchProbe){
    const {receiptVersion,at,gameId,profileId,...ack}=reconciliation.completion;
    completed=ack;
  }
  const downloads = await rpc(token, 'list_downloads', { gameId: G, states: ['finished'], limit: 500 });
  const manifestAfter = diskProof(manifest), siblingAfter = diskProof(sibling.archivePath);
  boundary();
  must(completed.downloadId === target.downloadId && completed.archiveRecycled === true && completed.downloadRecordRemoved === true
    && completed.protectedStatePreserved === true && completed.deploymentManifestPreserved === true
    && /^[a-f0-9]{64}$/.test(completed.recycleProofSHA256 ?? '')
    && reconciliation.terminalOperationVerified === true && reconciliation.interlock === null
    && reconciliation.receiptIssues.length === 0 && reconciliation.completion?.requestId === target.requestId,
  'FIXTURE_RETIREMENT_COMPLETION_UNVERIFIED');
  must(isDeepStrictEqual(removals, [{ id:target.downloadId, stockRendererFrame:true }])
    && !Object.hasOwn(state().downloads.files, target.downloadId) && !fs.existsSync(target.archivePath)
    && !downloads.some(row => row.id === target.downloadId) && downloads.some(row => row.id === sibling.downloadId)
    && isDeepStrictEqual(snapshot(true), protectedBefore) && isDeepStrictEqual(manifestAfter, manifestBefore)
    && isDeepStrictEqual(siblingAfter, siblingBefore), 'FIXTURE_RETIREMENT_NATIVE_TRANSITION_UNVERIFIED');
  const manifestSnapshot = contained(path.join(root, 'retirement-manifest.json'));
  fs.copyFileSync(manifest, manifestSnapshot, fs.constants.COPYFILE_EXCL);
  must(sha(manifestSnapshot) === manifestBefore.sha256, 'FIXTURE_RETIREMENT_MANIFEST_SNAPSHOT_CHANGED');
  note('native-download-retirement', { requestId:target.requestId, downloadId:target.downloadId,siblingId:sibling.downloadId,
    completed, refused, removals, originalBefore, manifestBefore, manifestAfter, siblingBefore, siblingAfter,
    protectedNativeStatePreserved:true, siblingInstalledOwner:owned, authenticatedTargetAbsent:true });
}
async function run(api) {
  const restartSHA256 = process.env.VORTEX_AGENT_FIXTURE_RESTART_PLAN_SHA256;
  const receiptPath = contained(path.join(root, restartSHA256 ? 'restart-native-receipt.json' : 'native-receipt.json'));
  must(!fs.existsSync(receiptPath), 'FIXTURE_ALREADY_ATTEMPTED');
  const nexusReuse = input.downloadRetirementProbe
    ? {status:'fixture-only',reason:'Synthetic tracked Nexus metadata on locally imported archives; no Nexus acquisition or reuse.'}
    : input.wizardProbe?.privateStage?.lifecycle
    ? {status:'fixture-only',reason:'Synthetic identity and metadata provider in the isolated host; no authenticated Nexus reuse.'}
    : {status:'skipped',reason:'Local import has no legitimate Nexus IDs; no synthetic IDs fabricated.'};
  const receipt = {status:'running',rendererPid:process.pid,started:new Date().toISOString(),events:[],nexusReuse};
  function save() { const h = fs.openSync(receiptPath, 'w'); try { fs.writeFileSync(h, JSON.stringify(receipt, null, 2)); fs.fsyncSync(h); } finally { fs.closeSync(h); } }
  function note(phase, data = {}) { receipt.events.push({ phase, at: new Date().toISOString(), ...data }); save(); }
  function boundary(active = true) {
    must(norm(process.env.NEXUS_WORKSPACE) === norm(root), 'FIXTURE_WORKSPACE_MISMATCH');
    must(process.env.VORTEX_E2E === '1' && process.env.VORTEX_E2E_HEADLESS === '1', 'E2E_REQUIRED');
    must(norm(util.getVortexPath('userData')) === norm(input.userData), 'ACTUAL_USERDATA_MISMATCH');
    must(norm(process.env.ELECTRON_USERDATA) === norm(input.earlyData), 'EARLY_USERDATA_MISMATCH');
    must(norm(process.env.ELECTRON_APPDATA) === norm(path.join(root, 'appdata')), 'APPDATA_MISMATCH');
    const s = api.getState();
    for (const [id, d] of Object.entries(s.settings.gameMode.discovered || {})) if (d.path) must(id === G && norm(d.path) === norm(input.game), 'EXTERNAL_DISCOVERY');
    if (active) {
      must(selectors.activeProfileId(s) === P && selectors.activeGameId(s) === G, 'ACTIVE_CONTEXT_MISMATCH');
      must(norm(selectors.installPathForGame(s, G)) === norm(input.stage), 'STAGING_MISMATCH');
      must(norm(selectors.downloadPathForGame(s, G)) === norm(input.downloads), 'DOWNLOADS_MISMATCH');
    }
    for (const p of [input.userData, input.earlyData, input.game, input.stage, input.downloads]) contained(p);
  }
  let listener;
  let planClient, planJournalClient;
  try {
    must(restartSHA256 === undefined || input.wizardProbe?.privateStage?.restart === true
      && /^[a-f0-9]{64}$/.test(restartSHA256), 'FIXTURE_RESTART_NOT_ADMITTED');
    const switchProbe=input.ownerSwitchProbe || input.trackedSwitchProbe;
    const trackedProbes=[input.trackedZipProbe,input.trackedRar5Probe,input.trackedBatchProbe,
      input.trackedRemainderProbe,input.ownerSwitchProbe,input.trackedSwitchProbe].filter(Boolean);
    if (trackedProbes.length) {
      must(trackedProbes.length===1 && trackedProbes[0]===true
        && stock212 && process.env.NEXUS_RUNTIME_WORKSPACE===root && input.installRoute==='mcp-local-archive'
        && !input.wizardProbe && !input.downloadRetirementProbe && !input.nativeDialogProbe
        && !input.inputLoaderProbe && !input.ownLocalPlan && !input.candidateAssessment,'FIXTURE_TRACKED_MODE');
    }
    must(['tracked-download', 'local-archive', 'mcp-local-archive'].includes(input.installRoute || 'tracked-download'), 'INSTALL_ROUTE_INVALID');
    must(!input.withExistingMod || input.installRoute === 'mcp-local-archive', 'EXISTING_MOD_REQUIRES_CURATED_ROUTE');
    must(!input.candidateAssessment || input.installRoute === 'mcp-local-archive' && input.withExistingMod,
      'CANDIDATE_ASSESSMENT_REQUIRES_EXISTING_CURATED_FIXTURE');
    must(!input.ownLocalPlan || input.installRoute === 'mcp-local-archive' && input.withExistingMod && !input.candidateAssessment,
      'OWN_LOCAL_PLAN_REQUIRES_EXCLUSIVE_EXISTING_CURATED_FIXTURE');
    must(input.nativeDialogProbeMode === undefined || input.nativeDialogProbeMode === 'all-actions/1'
      && input.nativeDialogProbe === true && reviewedModernStock
      && input.installRoute === 'mcp-local-archive', 'FIXTURE_NATIVE_DIALOG_MODE_INVALID');
    boundary(false); save();
    if (input.ownLocalPlan || input.trackedBatchProbe || input.trackedRemainderProbe || switchProbe) {
      // Preflight actual Electron ESM support before any fixture installation.
      verifyPlanClientSources(); must(sha(__filename) === input.fixtureWorkerSha256, 'FIXTURE_DRIVER_SOURCE_CHANGED');
      try {
        planClient = await import(pathToFileURL(path.join(input.planClientRoot, 'session.mjs')).href);
        planJournalClient = await import(pathToFileURL(path.join(input.planClientRoot, 'plan-journal.mjs')).href);
      } catch { throw Error('FIXTURE_ELECTRON_CLIENT_ESM_UNAVAILABLE'); }
      must(typeof planClient.runPlan === 'function' && (!switchProbe || typeof planClient.inspectPlan === 'function')
        && (!input.trackedRemainderProbe || typeof planClient.reviewTrackedRemainder==='function'
          && typeof planClient.preflightPlan==='function')
        && typeof planJournalClient.createPlanJournal === 'function'
        && typeof planJournalClient.canonicalPlanId === 'function', 'FIXTURE_CLIENT_API_UNAVAILABLE');
      verifyPlanClientSources();
      const probeName=input.trackedSwitchProbe?'tracked-switch':input.ownerSwitchProbe?'owner-switch':input.trackedRemainderProbe?'tracked-remainder'
        :input.trackedBatchProbe?'tracked-batch':'own-local-plan';
      note(probeName+'-client-preflight', { entry: 'session.mjs', sources: input.planClientSources,
        fixtureWorkerSha256: input.fixtureWorkerSha256, nativeEffects: false });
    }
    await wait(() => util.getGames().filter(g => g.id === G).length === 1 && typeof api.ext.awaitModsDeployment === 'function', 'PROVIDER_TIMEOUT');
    if (!restartSHA256) {
      must(Object.keys(api.getState().persistent.profiles || {}).length === 0, 'NONEMPTY_FIXTURE_PROFILES');
      must(Object.keys(api.getState().persistent.mods?.[G] || {}).length === 0, 'NONEMPTY_FIXTURE_MODS');
      if (input.nativeDialogProbe || input.wizardProbe || input.downloadRetirementProbe || trackedProbes.length) {
        // Stock Vortex checks both tags during activation, before the dialog probe.
        // Initialize markers only in fresh synthetic fixture directories.
        const instance = api.getState().app.instanceId;
        must(typeof instance === 'string' && instance.length > 0, 'FIXTURE_INSTANCE_UNAVAILABLE');
        const tag = contained(path.join(input.stage, '__vortex_staging_folder'));
        fs.writeFileSync(tag, JSON.stringify({ instance, game: G }), { flag: 'wx' });
        const downloadsTag = contained(path.join(path.dirname(input.downloads), '__vortex_downloads_folder'));
        fs.writeFileSync(downloadsTag, JSON.stringify({ instance }), { flag: 'wx' });
      }
      for (const name of ['setAutoDeployment', 'setAutoInstall', 'setAutoEnable', 'setAutoStart', 'setConfirmPurge']) api.store.dispatch(actions[name](false));
      api.store.dispatch(actions.addDiscoveredGame(G, { path: input.game, pathSetManually: true, store: 'steam', executable: 'bin/x64/Cyberpunk2077.exe' }));
      api.store.dispatch(actions.setInstallPath(G, input.stage));
      api.store.dispatch(actions.setDownloadPath(path.join(root, 'downloads')));
      api.store.dispatch(actions.setActivator(G, 'hardlink_activator'));
      api.store.dispatch(actions.setProfile({ id: P, gameId: G, name: 'PRIVATE Synthetic Agent Fixture', modState: {}, lastActivated: 0, features: {} }));
      api.store.dispatch(actions.setNextProfile(P));
    }
    await wait(() => selectors.activeProfileId(api.getState()) === P, 'PROFILE_ACTIVATION_TIMEOUT');
    boundary();
    const adapter = path.join(input.userData, 'plugins/vortex-agent');
    const residentAdapter = input.wizardProbe || input.downloadRetirementProbe || switchProbe;
    const supportFolder = input.wizardProbe?.supportFolder ?? (residentAdapter
      ? contained(switchProbe ? input.ownerSwitchSupportFolder : input.downloadRetirementSupportFolder) : path.join(input.userData, 'plugins/fixture-cyberpunk-support'));
    const bundle = require(residentAdapter ? contained(path.join(adapter, 'index.js')) : './runtime.cjs');
    const token = crypto.randomBytes(32).toString('hex');
    note('native-source-inventory', { loaded: api.getLoadedExtensions().map(e => ({ name: e.name, path: e.path, dynamic: e.dynamic })) });
    const sourceBinding = { packagePath: path.join(path.dirname(process.execPath), 'resources/app.asar'), expected: {
      ...(input.hostVersion ? { appVersion: input.hostVersion } : {}),
      appAsarSha256: input.appAsarSha256 || 'ec3a29d58ea65a1ca84e456742c894a19efe96920a6710063d221d451a26d59a',
      dynamic: [
        ...(input.dynamicSources || []).filter(e => ![__dirname, supportFolder].includes(e.path)),
        { path: __dirname, files: [{ path: 'index.js', sha256: sha(__filename) }, ...(residentAdapter
          ? [{ path: 'input.json', sha256: sha(path.join(__dirname, 'input.json')) }]
          : [{ path: 'runtime.cjs', sha256: input.runtimeSourceSha256 }])] },
        ...(residentAdapter ? [{ path: adapter, files: [{ path: 'index.js', sha256: sha(path.join(adapter, 'index.js')) }] }] : []),
        { path: supportFolder, files: input.supportSources || [{ path: 'index.js', sha256: '59d7d12179f30b2e77cab28bb5d417479e5f39269e9ce71e49ea5fac5782269a' }] },
      ],
    } };
    const listenerOptions = { tokenProvider: async () => token, localInstallHostBinding: sourceBinding };
    listener = input.wizardProbe?.privateStage?.lifecycle
      ? bundle.fixtureStart(3702,listenerOptions) : bundle.start(api,3702,listenerOptions);
    await bounded(new Promise((resolve, reject) => { if (listener.listening) resolve(); else { listener.once('listening', resolve); listener.once('error', () => reject(Error('FIXTURE_BIND_FAILED'))); } }), 'BIND_TIMEOUT', 10000);
    const health = await rpc(token, 'health');
    must(health.extensionVersion === input.runtimeVersion, 'FIXTURE_RUNTIME_VERSION_MISMATCH');
    note('authenticated-native-health', { health, listenerPort: 3702 });
    if (restartSHA256) {
      const state = api.getState();
      const probe = input.wizardProbe.privateStage;
      const planFile = contained(path.join(root, 'release-chain-plan.json'));
      const planBytes = fs.readFileSync(planFile);
      must(crypto.createHash('sha256').update(planBytes).digest('hex') === restartSHA256, 'FIXTURE_RESTART_PLAN_CHANGED');
      const plan = JSON.parse(planBytes);
      const prior = JSON.parse(fs.readFileSync(contained(path.join(root, 'native-receipt.json'))));
      const checkpoint = prior.events.find(row => row.phase === 'required-wizard-private-release-status');
      must(prior.status === 'passed' && prior.rendererPid !== process.pid
        && checkpoint?.planSHA256 === restartSHA256 && checkpoint.status.root.modId === probe.modId,
      'FIXTURE_RESTART_PREVIOUS_CHECKPOINT_UNVERIFIED');
      verifyPlanClientSources();
      const collector = path.join(input.planClientRoot, 'collect-release-state.mjs');
      const { inspectReleaseCapture, runReleaseInstallation } = await import(pathToFileURL(collector).href);
      const status = await inspectReleaseCapture({ ...plan, call: (name, args) => rpc(token, name, args) });
      const owner = state.persistent.mods[G]?.[probe.modId];
      const recipe = diskProof(path.join(input.stage, probe.modId, 'collection.json'));
      const manifestSHA256 = sha(contained(path.join(input.game, 'vortex.deployment.json')));
      const stagedBefore = prior.events.find(row => row.phase === 'required-wizard-private-stage-verified');
      const privateFlags = state.persistent.profiles[P]?.modState?.[probe.modId];
      must(isDeepStrictEqual(status, checkpoint.status) && state.session.collections?.activeSession === undefined
        && owner?.state === 'installed' && owner.type === 'collection' && owner.archiveId === status.root.downloadId
        && privateFlags?.enabled !== true && recipe.sha256 === probe.recipeSHA256
        && manifestSHA256 === stagedBefore?.before.releaseBaseline.manifestSHA256,
      'FIXTURE_RESTART_PRIVATE_STAGE_CHANGED');
      verifyPlanClientSources();
      boundary();
      note('private-release-status-after-native-restart', {planSHA256:restartSHA256,status,recipe,manifestSHA256});
      if (probe.lifecycle) {
        const prepared = prior.events.find(row => row.phase === 'private-release-fixture-original-prepared');
        const narrowed = state.persistent.downloads.files[prepared.archiveId];
        const info = narrowed?.modInfo;
        const ids = value => ({modId:value?.modId ?? null,fileId:value?.fileId ?? null,gameId:value?.gameId ?? null});
        note('private-release-fixture-original-readback', {game:narrowed?.game ?? null,
          source:info?.source ?? null,providerDomain:util.getGame(G)?.details?.nexusPageId ?? null,metaDomain:info?.meta?.domainName ?? null,
          top:ids(info),nexus:ids(info?.nexus?.ids),native:ids(info?.ids),details:ids(info?.meta?.details),
          metaGame:info?.meta?.gameId ?? null,downloadCount:Object.keys(state.persistent.downloads.files).length});
        // Stock dependency gathering awaits its repository provider even when the member
        // is installed. This isolated fixture has no Nexus credentials or real file IDs.
        const source = probe.lifecycle;
        const fixtureLookups = fixtureRepository(api,source,boundary);
        if (probe.pause) {
          const scoped = { ...health, gameId:G, profileId:P };
          const context = Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds']
            .map(key=>[key,scoped[key]]));
          const identity = { modId:probe.modId, downloadId:status.root.downloadId, trackedReviewSHA256:probe.trackedReviewSHA256 };
          let postprocessed=0;
          const observePostprocess=(game,mod)=>{ if(game===G && mod===probe.modId) postprocessed++; };
          api.events.on('collection-postprocess-complete',observePostprocess);
          const started = await rpc(token, 'start_reviewed_private_collection', { ...context, ...identity, requestId:plan.requests.start });
          await wait(() => {
            const view=require('./collection-wizard-dom.cjs').inspect(document,{ t:(...args)=>api.translate(...args) });
            const c=api.getState().session.collections.activeSession;
            return postprocessed===1 && c?.sessionId===started.sessionId && c.installedCount===c.totalRequired
              && view.status==='observed' && view.phase==='finish' && view.buttons?.length===1
              && view.buttons[0].action==='done' && view.buttons[0].enabled===true;
          },'FIXTURE_PAUSE_REVIEW_NOT_SETTLED');
          api.events.removeListener('collection-postprocess-complete',observePostprocess);
          const snap = () => {
            const live = api.getState(), {mods,profiles,downloads}=live.persistent;
            return structuredClone({mods,profiles,downloads,settings:live.settings});
          };
          const before=snap();
          const nativeSession=structuredClone(api.getState().session.collections.activeSession);
          const manifestFile=contained(path.join(input.game,'vortex.deployment.json'));
          const beforeManifest=sha(manifestFile), requestId=input.runId+'_pause';
          const result=await rpc(token,'pause_collection_install',{ ...context, ...identity, requestId,
            sessionId:started.sessionId, startRequestId:plan.requests.start });
          const settled=await rpc(token,'reconcile_operation',{requestId});
          const after=snap();
          const postCollections=api.getState().session.collections;
          before.mods[G][probe.modId].attributes.collectionPauseCount=(before.mods[G][probe.modId].attributes.collectionPauseCount??0)+1;
          must(result.paused===true && result.installationCompleted===false && settled.terminalOperationVerified===true
            && isDeepStrictEqual(before,after) && beforeManifest===sha(manifestFile)
            && postCollections.activeSession===undefined
            && isDeepStrictEqual(postCollections.sessionHistory[started.sessionId],nativeSession)
            && fixtureLookups()>0,'FIXTURE_PAUSE_TERMINAL_UNVERIFIED');
          note('private-release-native-pause-verified',{started, result, requestId, protectedPlanVerified:true,
            manifestSHA256:beforeManifest, terminalHistoryVerified:true});
          receipt.status='passed';
          return;
        }
        const [shape] = await Promise.allSettled([Promise.resolve(true)]);
        note('private-release-host-promises',{standard:shape?.status === 'fulfilled' && shape.value === true,
          inspection:typeof shape?.isFulfilled === 'function'});
        let reuseAcknowledgement;
        const options = {...plan,restartConfirmed:true,call:async (name,args) => {
          if (name === 'finish_reviewed_private_collection') {
            const view = require('./collection-wizard-dom.cjs').inspect(document,{t:(...args) => api.translate(...args)});
            const owner = api.getState().persistent.mods[G][probe.modId];
            const {candidate, ...safe} = view;
            note('private-release-fixture-finish-control',{view:safe,hasCandidate:!!candidate,
              expectedName:util.renderModName(owner,{version:false}),expectedRevision:owner.attributes?.version ?? '0'});
          }
          const reviewedReuse = name === 'finish_reviewed_private_collection' && args.reuseReviewSHA256 !== undefined;
          const result = await rpc(token,name,args,[],reviewedReuse);
          if (reviewedReuse) reuseAcknowledgement = result;
          return result;
        }};
        const deadline = Date.now() + 45000;
        const waiting = new Set(['waiting_for_members','waiting_for_done_control','waiting_for_postprocess']);
        const follow = async (value, requestPlan) => {
          while (waiting.has(value.status) && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve,300));
            value = await runReleaseInstallation(requestPlan);
          }
          return value;
        };
        let qualification = await follow(await runReleaseInstallation(options),options);
        if (probe.reuse) {
          const {tag} = source, {historicalArchiveId,memberModId,archiveId} = prepared;
          const expected = {tag, installedModId:memberModId, expectedArchiveId:archiveId, actualArchiveId:historicalArchiveId};
          const active = api.getState().session.collections.activeSession;
          const member = active?.mods?.['requires_' + tag];
          const stagedOwner = api.getState().persistent.mods[G]?.[memberModId];
          const finishIntent = contained(path.join(path.dirname(plan.before.path),`RELEASE-INTENT-${plan.requests.finish}.json`));
          must(qualification.status === 'reuse_review_required' && qualification.privateReview.archiveMismatchCount === 1
            && isDeepStrictEqual(qualification.privateReview.archiveMismatches,[expected])
            && !fs.existsSync(finishIntent) && member?.status === 'installed' && member.modId === memberModId
            && stagedOwner?.archiveId === historicalArchiveId && archiveId !== historicalArchiveId,
            'FIXTURE_NATIVE_HISTORICAL_OWNER_NOT_REUSED');
          const reviewDir = contained(path.join(path.dirname(input.adapterReceipts),'collection-review'));
          const original = JSON.parse(fs.readFileSync(contained(path.join(reviewDir,probe.trackedReviewSHA256 + '.json'))));
          const expectedPayload = input.wizardProbe.members[0];
          const staged = diskProof(contained(path.join(input.stage,stagedOwner.installationPath,expectedPayload.payloadPath)));
          must(staged.sha256 === expectedPayload.payloadSha256, 'FIXTURE_REUSE_PAYLOAD_CHANGED');
          const amendment = {...original,reusedOwners:[{tag,modId:memberModId,archiveId:historicalArchiveId,
            files:{[input.wizardProbe.members[0].payloadPath]:staged.sha256}}]};
          let reuseReviewSHA256;
          if (probe.reuse.recoverAfterRefusal) {
            const scope = {gameId:G,profileId:P,collectionModId:probe.modId,limit:20};
            let observed;
            do {
              observed = await rpc(token,'diagnose_collection_install',scope);
              if (observed.privateReview?.postprocessVerified === true) break;
              await new Promise(resolve=>setTimeout(resolve,200));
            } while (Date.now() < deadline);
            must(observed.privateReview?.postprocessVerified === true && observed.sessionId === active.sessionId,
              'FIXTURE_REUSE_PREPARER_POSTPROCESS_UNVERIFIED');
            const evidenceFile = contained(path.join(root,'local-state','reuse-canonical-evidence.json'));
            const proof = {schema:'collection-historical-owner-evidence/1',sourceReviewSHA256:probe.trackedReviewSHA256,
              exactCurrentSessionBindingVerified:false,activationPermitted:false,reuseProof:[{tag,modId:memberModId,
                archiveId:historicalArchiveId,canonicalDownloadId:archiveId,canonicalArchiveSHA256:source.archiveSHA256,
                files:{[expectedPayload.payloadPath]:expectedPayload.payloadSha256},patches:[]}]};
            const proofBytes = Buffer.from(JSON.stringify(proof));
            const proofSHA256 = crypto.createHash('sha256').update(proofBytes).digest('hex');
            fs.writeFileSync(evidenceFile,proofBytes,{flag:'wx'});
            verifyPlanClientSources();
            const module = path.join(input.planClientRoot,'prepare-reuse-review.mjs');
            const {prepareReuseReview} = await import(pathToFileURL(module).href);
            const preparedReview = await prepareReuseReview({proofFile:evidenceFile,proofSHA256,startRequestId:plan.requests.start,
              call:(name,args)=>rpc(token,name,args),workspace:root});
            must(preparedReview.status === 'prepared' && preparedReview.sessionId === active.sessionId
              && preparedReview.reusedOwnerCount === 1 && preparedReview.nativeEffects === false
              && sha(contained(preparedReview.file)) === preparedReview.reuseReviewSHA256
              && isDeepStrictEqual(JSON.parse(fs.readFileSync(preparedReview.file)),amendment),
              'FIXTURE_REUSE_PREPARER_RESULT_UNVERIFIED');
            reuseReviewSHA256 = preparedReview.reuseReviewSHA256;
            note('private-release-historical-review-prepared',{evidenceFile,proofSHA256,preparedReview});
          } else {
            const bytes = Buffer.from(JSON.stringify(amendment));
            reuseReviewSHA256 = crypto.createHash('sha256').update(bytes).digest('hex');
            fs.writeFileSync(contained(path.join(reviewDir,reuseReviewSHA256 + '.json')),bytes,{flag:'wx'});
          }
          const sessionId = active.sessionId;
          note('private-release-historical-owner-confirmed',{...expected,sessionId,
            startRequestId:qualification.privateReview.startRequestId,staged,reuseReviewSHA256,doneIntentAbsent:true});
          let finishRequestId = plan.requests.finish, withReuse = {...options,reuseReviewSHA256}, refusalFiles;
          if (probe.reuse.recoverAfterRefusal) {
            const initialRequestId = plan.requests.finish;
            const identity = {modId:probe.modId,downloadId:status.root.downloadId,trackedReviewSHA256:probe.trackedReviewSHA256,
              startRequestId:plan.requests.start,sessionId};
            const scope = Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds']
              .map(key=>[key,health[key]]));
            const code = 'COLLECTION_WIZARD_PRIVATE_FINISH_SESSION_UNVERIFIED_ARCHIVE';
            const intent = {schema:'collection-release-install-intent/1',before:plan.before,
              requestId:initialRequestId,step:'finish',root:plan.root};
            // Recreate the legacy runner's durable local intent before its one explicit Done call.
            const handle = fs.openSync(finishIntent,'wx');
            try { fs.writeFileSync(handle,JSON.stringify(intent)); fs.fsyncSync(handle); }
            finally { fs.closeSync(handle); }
            const refusal = await rpc(token,'finish_reviewed_private_collection',{...scope,...identity,requestId:initialRequestId},[code]);
            const observed = await rpc(token,'reconcile_operation',{requestId:initialRequestId});
            must(refusal.refused === code && observed.adapterTerminalReceiptObserved === true
              && observed.failure?.errorCode === code && observed.failure.effectsMayHaveOccurred === false
              && observed.interlock === null && observed.completion === null
              && api.getState().session.collections.activeSession?.sessionId === sessionId,
              'FIXTURE_REUSE_ORIGINAL_REFUSAL_NOT_SETTLED');
            refusalFiles = [finishIntent,...['attempt','failed'].map(suffix =>
              contained(path.join(input.adapterReceipts,`${initialRequestId}.${suffix}.json`)))].map(file=>({file,sha256:sha(file)}));
            finishRequestId = input.runId + '_private_finish_recovery';
            withReuse = {...options,finishRecovery:{requestId:finishRequestId,reuseReviewSHA256}};
            note('private-release-original-done-refused',{originalRequestId:initialRequestId,sessionId,code,refusalFiles});
          }
          qualification = await runReleaseInstallation(withReuse);
          if (waiting.has(qualification.status)) {
            const replacementIntent = contained(path.join(path.dirname(plan.before.path),`RELEASE-INTENT-${finishRequestId}.json`));
            const replacementAttempt = contained(path.join(input.adapterReceipts,`${finishRequestId}.attempt.json`));
            must(api.getState().session.collections.activeSession?.sessionId === sessionId
              && !fs.existsSync(replacementIntent) && !fs.existsSync(replacementAttempt),
              'FIXTURE_REUSE_SESSION_OR_INTENT_CHANGED_WHILE_WAITING');
            note('private-release-historical-control-wait',{status:qualification.status,requestId:finishRequestId,
              sessionId,replacementIntentAbsent:true,replacementAttemptAbsent:true});
            qualification = await follow(qualification,withReuse);
          }
          const finish = await rpc(token,'reconcile_operation',{requestId:finishRequestId});
          const history = api.getState().session.collections.sessionHistory?.[sessionId];
          must(reuseAcknowledgement?.requestId === finishRequestId && reuseAcknowledgement.sessionId === sessionId
            && reuseAcknowledgement.reuseReviewSHA256 === reuseReviewSHA256 && reuseAcknowledgement.transition === 'finished'
            && reuseAcknowledgement.nativeTransitionVerified === true
            && finish.terminalOperationVerified === true && finish.completion?.reuseReviewSHA256 === reuseReviewSHA256
            && finish.completion.sessionId === sessionId && history?.mods?.['requires_' + tag]?.modId === memberModId
            && (!refusalFiles || refusalFiles.every(({file,sha256})=>sha(file)===sha256))
            && api.getState().persistent.mods[G]?.[memberModId]?.archiveId === historicalArchiveId,
            'FIXTURE_NATIVE_HISTORICAL_FINISH_UNVERIFIED');
          note('private-release-historical-owner-finished',{sessionId,requestId:finishRequestId,
            reuseReviewSHA256,archiveId:historicalArchiveId,acknowledgement:{
              requestId:reuseAcknowledgement.requestId,sessionId:reuseAcknowledgement.sessionId,
              reuseReviewSHA256:reuseAcknowledgement.reuseReviewSHA256,transition:reuseAcknowledgement.transition,
              nativeTransitionVerified:reuseAcknowledgement.nativeTransitionVerified}});
        }
        if (qualification.status === 'reconciliation_required') {
          const held = await rpc(token,'reconcile_operation',{requestId:qualification.next.requestId});
          note('private-release-lifecycle-held',{qualification,failure:held.failure?.errorCode ?? null});
        }
        if (waiting.has(qualification.status) || qualification.status === 'dialog_pending') {
          const activity = await rpc(token,'wait_for_collection_activity',{gameId:G,profileId:P,timeoutMs:1});
          note('private-release-lifecycle-wait',{status:qualification.status,
            collectionSession:activity.collectionSession,renderer:activity.renderer,nativeDialog:activity.nativeDialog});
        }
        must(qualification.status === 'native_chain_ready','FIXTURE_PRIVATE_LIFECYCLE_' + qualification.status.toUpperCase());
        must(fixtureLookups() > 0,'FIXTURE_REPOSITORY_LOOKUP_UNOBSERVED');
        note('private-release-native-chain-verified',{qualification,fixtureLookups:fixtureLookups()});
      }
      receipt.status = 'passed';
      return;
    }
    if (input.installRoute === 'mcp-local-archive' && input.supportIndexSha256) {
      const readiness = await rpc(token, 'read_local_install_readiness');
      must(readiness.localArchiveInstallSupported === true && readiness.sourceAdmissionVerified === true
        && readiness.hostVersion === input.hostVersion, 'FIXTURE_INSTALL_READINESS_NOT_VERIFIED');
      note('authenticated-local-install-readiness', { readiness });
      const collectionHealth = await rpc(token, 'read_collection_health');
      must(health.gameId === G && health.profileId === P && collectionHealth.collectionSession?.available === true
        && collectionHealth.collectionSession.present === false, 'FIXTURE_COLLECTION_CONTEXT_MISMATCH');
      note('authenticated-collection-health', { collectionHealth });
    }
    if (input.hostVersion === '2.10.1' || input.nativeDialogProbe) {
      const queue = await rpc(token, 'list_dialogs');
      must(Array.isArray(queue) && queue.length <= 128, 'FIXTURE_NATIVE_DIALOG_QUEUE_INVALID');
      const nativeDialog = await rpc(token, 'read_native_dialog', { gameId: G, profileId: P },
        queue.length ? ['NATIVE_DIALOG_QUESTION_INVALID', 'NATIVE_DIALOG_UNSUPPORTED_QUESTION'] : []);
      if (nativeDialog.refused) {
        const actual = await rpc(token, 'list_dialogs');
        const projection = values => values.map(row => [row.id, row.type, row.title, row.actions.length]);
        must(Array.isArray(actual) && isDeepStrictEqual(projection(actual), projection(queue)),
          'FIXTURE_NATIVE_DIALOG_QUEUE_CHANGED');
        const first = queue[0];
        must(typeof first.type === 'string' && Array.isArray(first.actions), 'FIXTURE_NATIVE_DIALOG_QUEUE_INVALID');
        const title = typeof first.title === 'string' && /^[A-Za-z0-9 _?'!.()-]{1,120}$/.test(first.title)
          ? first.title : null;
        note('authenticated-native-dialog-readiness', { nativeDialog, unchangedQueueSize: queue.length,
          first: { type: first.type, title, actionCount: first.actions.length } });
      } else {
        must(queue.length === 0 && nativeDialog.schema === 'native-dialog-readiness/1' && nativeDialog.status === 'empty'
          && nativeDialog.queueSize === 0 && Array.isArray(nativeDialog.eligibleActions)
          && nativeDialog.eligibleActions.length === 0 && nativeDialog.installationCompleted === false,
        'FIXTURE_NATIVE_DIALOG_QUEUE_NOT_EMPTY');
        note('authenticated-native-dialog-readiness', { nativeDialog });
      }
      if (input.nativeDialogProbe) {
        must(nativeDialog.status === 'empty', 'FIXTURE_DIALOG_PROBE_REQUIRES_EMPTY_QUEUE');
        const dependency = {
          title: 'Updating may break dependencies', family: 'dependency_warning',
          text: "You're updating a mod that others depend upon and the update doesn't seem to be compatible (according to the dependency information). If you continue we have to disable these dependencies, otherwise you'll continually get warnings about it.",
          labels: ['Cancel', 'Ignore'], allowed: ['cancel', 'ignore_dependencies'],
        };
        const pins = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds'].map(k => [k, health[k]]));
        async function answer(question, suffix, action, label) {
          const requestId = input.runId + '_dialog_' + suffix;
          const dialogId = input.runId + '_synthetic_question' + (suffix === 'cancel' ? '' : '_' + suffix);
          const scope = { gameId:G, profileId:P };
          const idle = await rpc(token, 'wait_for_collection_activity', scope);
          must(idle.status === 'snapshot' && idle.nativeDialog.count === 0 && idle.nativeEffects === false,
            'FIXTURE_COLLECTION_ACTIVITY_BASELINE_INVALID');
          const opening = rpc(token, 'wait_for_collection_activity', { ...scope, afterCursor:idle.cursor, timeoutMs:5000 });
          // The paired native client gets time to enter its wait before opening the native question.
          await new Promise(resolve => setTimeout(resolve, 100));
          const callback = api.showDialog('question', question.title, {
            text: question.text, options: { wrap: true },
            checkboxes: [{ id: 'remember', value: false, text: 'Remember my choice' }],
          }, question.labels.map(label => ({ label })), dialogId);
          const opened = await opening;
          must(opened.status === 'changed' && opened.nativeDialog.count === 1 && opened.cursor !== idle.cursor
            && opened.nativeEffects === false, 'FIXTURE_COLLECTION_ACTIVITY_DIALOG_NOT_OBSERVED');
          const active = await rpc(token, 'read_native_dialog', { gameId: G, profileId: P });
          must(active.dialogId === dialogId && active.family === question.family && active.queueSize === 1
            && isDeepStrictEqual(active.eligibleActions, question.allowed), 'FIXTURE_DIALOG_PROBE_WRONG_QUESTION');
          const response = await rpc(token, 'respond_native_dialog', {
            ...pins, requestId, dialogId, fingerprint: active.fingerprint, action,
          });
          const native = await bounded(callback, 'FIXTURE_DIALOG_CALLBACK_TIMEOUT', 5000);
          const ledger = await rpc(token, 'read_native_dialog_operation', { requestId });
          must(response.nativeDialogDismissalVerified === true && response.abortOnly === (action === 'cancel')
            && response.installationCompleted === false && isDeepStrictEqual(native, { action: label, input: { remember: false } })
            && ledger.status === 'complete', 'FIXTURE_DIALOG_PROBE_RESPONSE_NOT_VERIFIED');
          must((await rpc(token, 'list_dialogs')).length === 0, 'FIXTURE_DIALOG_PROBE_QUEUE_NOT_EMPTY');
          const closed = await rpc(token, 'wait_for_collection_activity', { ...scope, afterCursor:opened.cursor, timeoutMs:5000 });
          must(closed.status === 'changed' && closed.nativeDialog.count === 0 && closed.nativeEffects === false,
            'FIXTURE_COLLECTION_ACTIVITY_DISMISSAL_NOT_OBSERVED');
          note('authenticated-collection-activity-watch', { action, opened:opened.status, closed:closed.status, nativeEffects:false });
          return { requestId, dialogId, active, response, native, ledger };
        }
        const cancel = await answer(dependency, 'cancel', 'cancel', 'Cancel');
        note('authenticated-native-dialog-cancel', { requestId: cancel.requestId, dialogId: cancel.dialogId,
          response: cancel.response, native: cancel.native, ledgerStatus: cancel.ledger.status });
        if (input.nativeDialogProbeMode === 'all-actions/1') {
          const second = { id: 'native-agent-dialog-second', gameId: G, name: 'PRIVATE inactive dialog fixture',
            modState: {}, lastActivated: 0, features: {} };
          api.store.dispatch(actions.setProfile(second));
          boundary();
          const snapshot = () => {
            const s = api.getState();
            return structuredClone({ profiles: s.persistent.profiles, mods: s.persistent.mods[G] ?? {} });
          };
          const before = snapshot();
          must(isDeepStrictEqual(before.profiles[second.id], second) && Object.keys(before.mods).length === 0,
            'FIXTURE_DIALOG_PROFILE_BASELINE_INVALID');
          const previous = {
            title: 'PRIVATE synthetic earlier mod version', family: 'previous_version',
            text: 'An older version of this mod is already installed. You can replace the existing one - which will update all profiles - or install this one alongside it. In the latter case both versions will be available and only the active profile will be updated. ',
            labels: ['Cancel', 'Update all profiles', 'Update current profile'], allowed: ['cancel', 'update_current_profile'],
          };
          for (const [question, suffix, action, label] of [
            [dependency, 'ignore', 'ignore_dependencies', 'Ignore'],
            [previous, 'update', 'update_current_profile', 'Update current profile'],
          ]) {
            const observed = await answer(question, suffix, action, label);
            const reconciliation = await rpc(token, 'reconcile_operation', { requestId: observed.requestId });
            boundary();
            const after = snapshot();
            must(isDeepStrictEqual(before, after) && reconciliation.terminalOperationVerified === true
              && reconciliation.interlock === null, 'FIXTURE_DIALOG_ORDINARY_PROOF_INVALID');
            note('authenticated-native-dialog-' + suffix, { ...observed, reconciliation, before, after });
          }
        }
      }
    }
    const target = contained(path.join(input.game, input.payloadPath));
    must(sha(target) === input.sentinelSha256, 'SENTINEL_BASELINE_MISMATCH');
    let existingBaseline;
    function existingSnapshot(excludeId) {
      const s = api.getState(), id = existingBaseline.modId;
      const profileFlags = Object.fromEntries(Object.entries(s.persistent.profiles || {}).map(([profileId, profile]) =>
        [profileId, Object.fromEntries(Object.entries(profile.modState || {}).filter(([modId]) => modId !== excludeId)
          .map(([modId, flags]) => [modId, flags.enabled === true]))]));
      return { modId: id, mod: structuredClone(s.persistent.mods[G][id]), profileFlags,
        staged: diskProof(existingBaseline.staged.path) };
    }
    function verifyExisting(excludeId) {
      if (!existingBaseline) return;
      const after = existingSnapshot(excludeId);
      const beforeJSON = JSON.stringify(existingBaseline), afterJSON = JSON.stringify(after);
      if (beforeJSON !== afterJSON) {
        const bounded = (value, text) => text.length <= 32768 ? value : {
          snapshotBytes: Buffer.byteLength(text), sha256: crypto.createHash('sha256').update(text).digest('hex') };
        note('existing-mod-preservation-mismatch', {
          before: bounded(existingBaseline, beforeJSON), after: bounded(after, afterJSON) });
        throw Error('EXISTING_MOD_OR_FLAGS_CHANGED');
      }
      must(!fs.existsSync(contained(path.join(input.game, input.existingMod.payloadPath))), 'EXISTING_MOD_AUTO_DEPLOYED');
      return after;
    }
    if (input.withExistingMod) {
      const archive = contained(input.existingMod.archivePath);
      must(sha(archive) === input.existingMod.archiveSha256 && fs.statSync(archive).size === input.existingMod.archiveSize,
        'EXISTING_ARCHIVE_MISMATCH');
      let didInstall = false;
      const installed = (gameId, archiveId, modId) => {
        if (gameId === G && archiveId === null && modId === 'native-agent-existing') didInstall = true;
      };
      api.events.on('did-install-mod', installed);
      try {
        const id = await native(api, 'start-install', cb => [archive, cb]);
        boundary();
        const mod = api.getState().persistent.mods[G][id];
        must(typeof id === 'string' && id === 'native-agent-existing' && mod?.state === 'installed'
          && mod.installationPath === id, 'EXISTING_MOD_INSTALL_UNVERIFIED');
        const staged = contained(path.join(input.stage, id, input.existingMod.payloadPath));
        must(sha(staged) === input.existingMod.payloadSha256, 'EXISTING_MOD_BYTES_MISMATCH');
        must(typeof actions.setModEnabled === 'function', 'EXISTING_MOD_DISABLE_ACTION_UNAVAILABLE');
        api.store.dispatch(actions.setModEnabled(P, id, false));
        // Stock InstallManager starts setModSize without awaiting it before the
        // install callback. Capture only after its exact one-file size settles.
        const expectedSize = fs.statSync(staged).size;
        await wait(() => didInstall && api.getState().persistent.mods[G][id]?.attributes?.modSize === expectedSize,
          'EXISTING_MOD_POST_INSTALL_PENDING');
        boundary();
        must(api.getState().persistent.profiles[P].modState[id]?.enabled === false, 'EXISTING_MOD_DISABLE_UNVERIFIED');
        if (input.ownLocalPlan) {
          const second = { id: 'native-agent-plan-second', gameId: G, name: 'PRIVATE inactive plan preservation',
            modState: { [id]: { enabled: true, enabledTime: 1 } }, lastActivated: 0, features: {} };
          const dispatch = api.store.dispatch; let complete, released = false, starts = 0, stops = 0;
          const order = observeProfileLoadOrder();
          const settled = new Promise(resolve => { complete = resolve; });
          function observe(...args) {
            if (released) return api.store.dispatch.apply(api.store, args);
            const action = args[0];
            order.observe(action, api.getState());
            const result = dispatch.apply(this, args);
            if (action?.payload?.group === 'installing_dependencies' && action.payload.activityId === id) {
              if (action.type === 'START_ACTIVITY') starts++;
              if (action.type === 'STOP_ACTIVITY') stops++;
            }
            const state = api.getState();
            if (order.settled(state) && starts === 2 && stops === 2
              && (state.session.base.activity?.installing_dependencies ?? []).length === 0) complete();
            return result;
          }
          api.store.dispatch = observe;
          try {
            api.store.dispatch(actions.setProfile(second));
            // Even without rules, the stock enabled-mod observer runs both
            // dependency/recommendation activities. Join both exact lifecycles
            // and active-profile load order, independent of completion order.
            try { await bounded(settled, 'PLAN_SECOND_PROFILE_SETUP_UNOBSERVED', 15000); }
            catch (error) {
              note('own-local-plan-profile-setup-timeout', { starts, stops, ...order.diagnostics(api.getState()) });
              throw error;
            }
            must(order.settled(api.getState()) && starts === 2 && stops === 2 && selectors.activeProfileId(api.getState()) === P
              && isDeepStrictEqual(api.getState().persistent.profiles[second.id], second), 'PLAN_SECOND_PROFILE_SETUP_CHANGED');
            note('own-local-plan-second-profile-baseline', { profile: structuredClone(second), activeProfileId: P,
              starts, stops, ...order.proof() });
          } finally { api.store.dispatch = dispatch; released = true; }
        }
        existingBaseline = { modId: id, staged: { path: staged } };
        existingBaseline = existingSnapshot();
        note('existing-mod-baseline-settled', { modId: id, didInstall, modSize: expectedSize, enabled: false });
      } finally { api.events.removeListener('did-install-mod', installed); }
      must(Object.entries(existingBaseline.profileFlags).every(([profile, flags]) =>
        input.ownLocalPlan && profile === 'native-agent-plan-second' ? flags[existingBaseline.modId] === true
          : flags[existingBaseline.modId] !== true), 'EXISTING_MOD_AUTO_ENABLED');
      verifyExisting();
      note('existing-mod-baseline', existingBaseline);
    }
    const direct = input.installRoute === 'local-archive';
    // Doodlebot localMod.ts (3b78fdf): same stock event, without its UI responders.
    let modId;
    if (input.installRoute === 'mcp-local-archive') {
      const pins = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds'].map(k => [k, health[k]]));
      note('mcp-local-install-intent');
      const requestId = input.runId + '_install', samples = [];
      let settled = false, observationError;
      // Handle rejection immediately while the read-only observer runs independently.
      const installing = rpc(token, 'install_local_archive', { ...pins, requestId,
        archivePath: input.archive, size: input.archiveSize, sha256: input.archiveSha256 })
        .then(result => { settled = true; return { result }; }, error => { settled = true; return { error }; });
      while (!settled && samples.length < 90) {
        const started = Date.now();
        try {
          const observed = await rpc(token, 'reconcile_operation', { requestId });
          if (observed.attempt) must(observed.attempt.requestId === requestId
            && observed.attempt.operation === 'install_local_archive', 'LIVE_INSTALL_ATTEMPT_MISMATCH');
          if (observed.installDiagnostics) diagnosticProof(observed.installDiagnostics);
          samples.push({ source: observed.installDiagnosticsSource || 'unavailable',
            attemptAt: observed.attempt?.at || null, diagnostics: observed.installDiagnostics || null });
        } catch (error) { observationError = error; break; }
        if (!settled && samples.length < 90) {
          let timer;
          try { await Promise.race([installing, new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, 1000 - (Date.now() - started))); })]); }
          finally { clearTimeout(timer); }
        }
      }
      const outcome = await installing;
      if (outcome.error) throw outcome.error;
      if (observationError) throw observationError;
      const result = outcome.result;
      must(result.operationCompleted === true, 'LOCAL_INSTALL_NOT_COMPLETED');
      diagnosticProof(result.installDiagnostics, true);
      note('mcp-local-install-completed', { result });
      must(samples.some(sample => sample.source === 'live' && sample.diagnostics), 'LIVE_INSTALL_DIAGNOSTICS_NOT_OBSERVED');
      const retained = await rpc(token, 'reconcile_operation', { requestId });
      const sidecar = JSON.parse(fs.readFileSync(contained(path.join(input.adapterReceipts, requestId + '.diagnostics.json')), 'utf8'));
      must(retained.attempt?.requestId === requestId && retained.attempt.operation === 'install_local_archive'
        && retained.installDiagnosticsSource === 'retained' && retained.terminalOperationVerified === true,
      'RETAINED_INSTALL_DIAGNOSTICS_UNAVAILABLE');
      diagnosticProof(retained.installDiagnostics, true);
      must(sidecar.schema === 'install-diagnostic-record/1' && sidecar.requestId === requestId
        && sidecar.operation === 'install_local_archive' && sidecar.attemptAt === retained.attempt.at
        && samples.filter(sample => sample.diagnostics).every(sample => sample.attemptAt === retained.attempt.at)
        && isDeepStrictEqual(sidecar.diagnostics, retained.installDiagnostics)
        && isDeepStrictEqual(sidecar.diagnostics, result.installDiagnostics), 'INSTALL_DIAGNOSTICS_SIDECAR_MISMATCH');
      note('mcp-local-install-diagnostics', { requestId, samples,
        retained: { source: retained.installDiagnosticsSource, attemptAt: retained.attempt.at, diagnostics: retained.installDiagnostics } });
      modId = result.modId;
    }
    const curated = input.installRoute === 'mcp-local-archive';
    if (direct) {
      note('native-local-install-intent', { archive: diskProof(input.archive) });
      modId = await native(api, 'start-install', cb => [input.archive, cb]);
      boundary();
    }
    const ids = direct ? [] : curated ? [api.getState().persistent.mods[G][modId].archiveId]
      : await native(api, 'import-downloads', cb => [[input.archive], values => cb(null, values), true]);
    boundary(); must(Array.isArray(ids) && ids.length === (direct ? 0 : 1), 'IMPORT_COUNT_MISMATCH');
    const downloadId = ids[0];
    if (!direct) await wait(() => api.getState().persistent.downloads.files[downloadId]?.state === 'finished', 'DOWNLOAD_FINISHED_TIMEOUT');
    const record = direct ? null : api.getState().persistent.downloads.files[downloadId];
    if (!direct) must(record.game?.length === 1 && record.game[0] === G, 'IMPORTED_GAME_MISMATCH');
    const archive = direct ? input.archive : contained(path.join(input.downloads, record.localPath));
    must((direct || path.dirname(norm(archive)) === norm(input.downloads)) && sha(archive) === input.archiveSha256 && fs.statSync(archive).size === input.archiveSize, 'IMPORTED_ARCHIVE_MISMATCH');
    note(direct ? 'native-local-archive-finished' : 'native-import-finished', { downloadId, archive: diskProof(archive), trackedDownloadCount: Object.keys(api.getState().persistent.downloads.files).length });
    boundary(); must(Object.keys(api.getState().persistent.mods?.[G] || {}).length
      === (input.withExistingMod ? 1 : 0) + (direct || curated ? 1 : 0), 'INSTALL_COLLISION');
    if (!direct && !curated) modId = await native(api, 'start-install-download', cb => [downloadId, { allowAutoEnable: false, profileId: P }, cb]);
    boundary();
    must(typeof modId === 'string' && modId.length > 0, 'INSTALL_MOD_ID_INVALID');
    const mod = api.getState().persistent.mods[G][modId];
    must(mod?.state === 'installed' && (direct || mod.archiveId === downloadId), 'INSTALLED_RECORD_MISMATCH');
    must(api.getState().persistent.profiles[P].modState[modId]?.enabled !== true, 'INSTALL_AUTO_ENABLED');
    const staged = contained(path.join(input.stage, mod.installationPath, input.payloadPath));
    must(sha(staged) === input.payloadSha256 && sha(target) === input.sentinelSha256, 'INSTALL_ONLY_BYTES_MISMATCH');
    note('native-install-only', { modId, installationPath: mod.installationPath, downloadId, staged: diskProof(staged), original: diskProof(target) });
    if (input.installRoute === 'mcp-local-archive') {
      // Query the installed fixture through the public reads before enabling it.
      const reads = ['list_profiles', 'list_mods', 'list_downloads', 'read_mod_lifecycle', 'read_mod_record_fingerprints'];
      const [profiles, mods, downloads, lifecycle, fingerprints] = await Promise.all([
        rpc(token, reads[0], { gameId: G }),
        rpc(token, reads[1], { gameId: G, limit: 20 }),
        rpc(token, reads[2], { gameId: G, states: ['finished'], limit: 20 }),
        rpc(token, reads[3], { gameId: G, modIds: [modId] }),
        rpc(token, reads[4], { gameId: G, profileId: P, modIds: [modId] }),
      ]);
      must(profiles.some(row => row.id === P && row.gameId === G && row.active === true)
        && mods.some(row => row.id === modId && row.installed === true && row.enabled === false)
        && downloads.some(row => row.id === downloadId && row.state === 'finished')
        && lifecycle.gameId === G && lifecycle.profileId === P && lifecycle.mods.length === 1
        && lifecycle.mods[0].id === modId && lifecycle.mods[0].archiveId === downloadId
        && lifecycle.mods[0].activeEnabled !== true
        && fingerprints.schema === 'mod-record-fingerprints/1' && fingerprints.gameId === G
        && fingerprints.profileId === P && fingerprints.nativeEffects === false
        && fingerprints.records.length === 1 && fingerprints.records[0].modId === modId,
        'FIXTURE_INSTALLED_READBACK_MISMATCH');
      boundary();
      note('authenticated-installed-readback', { reads, gameId: G, profileId: P, modId, downloadId, enabled: false });
    }
    if (existingBaseline) {
      note('existing-mod-preserved-after-install', verifyExisting(modId));
      const modsBefore = JSON.stringify(api.getState().persistent.mods), profilesBefore = JSON.stringify(api.getState().persistent.profiles);
      const downloadsBefore = JSON.stringify(api.getState().persistent.downloads.files);
      const pins = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds'].map(k => [k, health[k]]));
      let refusal;
      try {
        await rpc(token, 'install_local_archive', { ...pins, requestId: input.runId + '_collision',
          archivePath: input.archive, size: input.archiveSize, sha256: input.archiveSha256 });
      } catch (error) { refusal = String(error.message); }
      must(refusal?.includes('LOCAL_ARCHIVE_MOD_COLLISION'), 'SECOND_INSTALL_NOT_REFUSED');
      const failed = JSON.parse(fs.readFileSync(path.join(input.adapterReceipts, input.runId + '_collision.failed.json')));
      must(failed.effectsMayHaveOccurred === false && failed.inspectBeforeRetry === false
        && failed.errorCode === 'LOCAL_ARCHIVE_MOD_COLLISION', 'COLLISION_REFUSAL_HAS_EFFECTS');
      must(!fs.existsSync(path.join(input.adapterReceipts, 'unresolved.json')), 'COLLISION_LEFT_UNRESOLVED');
      must(JSON.stringify(api.getState().persistent.mods) === modsBefore
        && JSON.stringify(api.getState().persistent.profiles) === profilesBefore
        && JSON.stringify(api.getState().persistent.downloads.files) === downloadsBefore, 'COLLISION_CHANGED_STATE');
      note('same-archive-collision-refused', { failed, installedMods: Object.keys(api.getState().persistent.mods[G]).length,
        unresolved: false, existing: verifyExisting(modId) });
    }
    async function operation(name, suffix, extra = {}) {
      if (input.ownLocalPlan) verifyPlanClientSources();
      boundary(); const h = await rpc(token, 'health');
      for (const [key, expected] of Object.entries({ gameId: G, profileId: P, gamePath: input.game, stagingPath: input.stage, downloadPath: input.downloads })) must(key.endsWith('Path') ? norm(h[key]) === norm(expected) : h[key] === expected, 'HTTP_HEALTH_PIN_DRIFT');
      const pins = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds'].map(k => [k, h[k]]));
      const result = await rpc(token, name, { ...pins, requestId: input.runId + '_' + suffix, ...extra });
      boundary(); must(result.operationCompleted === true, 'OPERATION_NOT_COMPLETED'); note(name + '_' + suffix, { result, pins });
    }
    await operation('set_mods_enabled', 'enable', { modIds: [modId], enabled: true });
    await operation('deploy_mods', 'deploy');
    const manifestPath = contained(path.join(input.game, 'vortex.deployment.json'));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    must(manifest.gameId === G && norm(manifest.targetPath) === norm(input.game) && norm(manifest.stagingPath) === norm(input.stage), 'MANIFEST_PATH_MISMATCH');
    const entry = manifest.files.find(f => f.relPath.replace(/\\/g, '/') === input.payloadPath);
    must(entry?.source === mod.installationPath && manifest.files.length === 1, 'MANIFEST_OWNER_MISMATCH');
    const a = diskProof(target), b = diskProof(staged), backup = diskProof(target + '.vortex_backup');
    must(a.sha256 === input.payloadSha256 && b.sha256 === a.sha256 && a.filesystemId === b.filesystemId && a.links >= 2, 'HARDLINK_DEPLOYMENT_UNPROVEN');
    must(backup.sha256 === input.sentinelSha256, 'ORIGINAL_BACKUP_MISMATCH');
    note('independent-disk-deployment-proof', { manifest, manifestSha256: sha(manifestPath), game: a, staging: b, backup });
    if (input.downloadRetirementProbe) {
      await downloadRetirementProbe(api, token, health, boundary, note);
      if(input.devProbe){
        boundary();
        const pins=Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'].map(k=>[k,health[k]]));
        const ctx={gameId:G,profileId:P};
        const auto=await rpc(token,'read_deployment_automation',ctx);
        if(auto.enabled)await rpc(token,'set_deployment_automation',{...pins,requestId:input.runId+'_off',expectedEnabled:true,enabled:false});
        const rows=[], timings=[];
        for(const [i,src] of input.devProbe.entries()){
          const dev=await rpc(token,'install_local_archive',{...pins,...src,requestId:input.runId+'_dev_install_'+i});
          rows.push({modId:dev.modId,downloadId:dev.downloadId,size:src.size,sha256:src.sha256});
        }
        const candidates=await rpc(token,'read_cleanup_inventory',ctx);
        must(rows.every(r=>candidates.rows.some(c=>c.modId===r.modId && c.status==='needs_dev_review'
          && c.downloadId===r.downloadId)), 'DEV_INVENTORY_MISMATCH');
        for(const group of [rows.slice(0,1),rows.slice(1)]){
          const raw=(await rpc(token,'read_collection_release_state',ctx)).raw;
          for(const row of group)row.reviewSHA256=raw.mods.find(m=>m.id===row.modId).recordSHA256;
          const requestId=input.runId+'_dev_remove_'+group.length;
          const args={...pins,requestId,...group[0],keepArchive:true,confirmedObsolete:true,
            manifestSHA256:sha(manifestPath),...(group.length>1?{additional:group.slice(1)}:{})};
          boundary();
          const checked=await rpc(token,'read_cleanup_inventory',{...ctx,devReview:args});
          must(checked.verified && checked.nativeEffects===false && checked.modIds.length===group.length,'DEV_REVIEW_MISSING');
          if(group.length>1){
            const stale=JSON.parse(JSON.stringify(args));
            stale.additional.at(-1).reviewSHA256='0'.repeat(64);
            let refused=false;
            try{await rpc(token,'read_cleanup_inventory',{...ctx,devReview:stale});}
            catch(err){refused=String(err.message).includes('DEV_RETIRE_OWNER');}
            must(refused && group.every(r=>api.getState().persistent.mods[G][r.modId]),'DEV_STALE_REVIEW');
          }
          const start=Date.now();
          const completed=await rpc(token,'retire_local_dev',args);
          const elapsedMs=Date.now()-start;
          const observed=await rpc(token,'reconcile_operation',{requestId});
          must(observed.terminalOperationVerified && !observed.interlock && completed.payloadFilesVerified===group.length
            && isDeepStrictEqual(completed.modIds??[completed.modId],group.map(r=>r.modId))
            && group.every(r=>!api.getState().persistent.mods[G][r.modId] && api.getState().persistent.downloads.files[r.downloadId]
              && sha(path.join(input.downloads,r.modId+'.zip'))===r.sha256),'DEV_PROBE_UNVERIFIED');
          timings.push({completed,elapsedMs});
        }
        if(auto.enabled)await rpc(token,'set_deployment_automation',{...pins,requestId:input.runId+'_on',expectedEnabled:false,enabled:true});
        note('dev-retired',{timings});
      }
      must(isDeepStrictEqual(diskProof(target),a) && isDeepStrictEqual(diskProof(staged),b)
        && isDeepStrictEqual(diskProof(target + '.vortex_backup'),backup), 'FIXTURE_RETIREMENT_DEPLOYED_BYTES_CHANGED');
    }
    await operation('set_mods_enabled', 'disable', { modIds: [modId], enabled: false });
    await operation('deploy_mods', 'restore');
    must(sha(target) === input.sentinelSha256 && !fs.existsSync(target + '.vortex_backup'), 'ORIGINAL_NOT_RESTORED');
    // Native activationStore removes the deployment manifest when no files remain.
    const restored = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { files: [], manifestAbsent: true };
    must(restored.files.length === 0 && sha(staged) === input.payloadSha256, 'RESTORED_MANIFEST_MISMATCH');
    const trackedDownloads = Object.keys(api.getState().persistent.downloads.files).length;
    const probeSibling = input.downloadRetirementProbe ? 1 : 0;
    const installedMods = (input.withExistingMod ? 2 : 1) + probeSibling;
    must(trackedDownloads === (direct ? 0 : 1) + probeSibling + (input.devProbe?.length??0) && Object.keys(api.getState().persistent.mods[G]).length === installedMods, 'DUPLICATE_RECORDS');
    note('independent-rollback-proof', { original: diskProof(target), staging: diskProof(staged), manifest: restored,
      ...(input.trackedSwitchProbe?{emptyManifest:emptySwitchManifest(manifestPath)}:{}),
      enabled: api.getState().persistent.profiles[P].modState[modId].enabled, trackedDownloads, installedMods });
    if (existingBaseline) note('existing-mod-preserved-after-rollback', verifyExisting(modId));
    if (input.ownLocalPlan) {
      verifyPlanClientSources(); boundary();
      must(Array.isArray(input.planPackages) && input.planPackages.length === 2, 'PLAN_PACKAGES_INVALID');
      const originals = { mods: [modId, existingBaseline.modId].map(id => structuredClone(api.getState().persistent.mods[G][id])),
        flags: [modId, existingBaseline.modId].map(id => structuredClone(api.getState().persistent.profiles[P].modState[id])),
        secondProfile: structuredClone(api.getState().persistent.profiles['native-agent-plan-second']),
        game: diskProof(target), staged: diskProof(staged), existing: diskProof(existingBaseline.staged.path) };
      const packages = input.planPackages.map(item => {
        const archive = diskProof(item.archivePath), original = diskProof(contained(path.join(input.game, item.payloadPath)));
        must(archive.sha256 === item.archiveSha256 && archive.size === item.archiveSize
          && original.sha256 === item.sentinelSha256 && !api.getState().persistent.mods[G][item.modId], 'PLAN_PACKAGE_BASELINE_INVALID');
        return { ...item, original };
      });
      const context = Object.fromEntries(['gameId', 'profileId', 'gamePath', 'stagingPath', 'downloadPath', 'filesystemIds'].map(k => [k, health[k]]));
      const request = suffix => input.runId + '_plan_' + suffix;
      const plan = { version: 1, context, steps: [
        ...packages.map((item, index) => ({ operation: 'install_local_archive', requestId: request('install_' + index),
          archivePath: item.archivePath, size: item.archiveSize, sha256: item.archiveSha256 })),
        { operation: 'set_mods_enabled', requestId: request('enable'), modIds: packages.map(p => p.modId), enabled: true },
      ], deploy: { requestId: request('deploy') } };
      const journalRoot = contained(path.join(root, 'plan-journals'));
      const journal = planJournalClient.createPlanJournal({ root: journalRoot });
      const writes = [], checkpoints = [];
      const disabledFlags = id => {
        const flags = api.getState().persistent.profiles[P].modState;
        return !Object.hasOwn(flags, id) || flags[id] !== null && typeof flags[id] === 'object'
          && !Array.isArray(flags[id]) && flags[id].enabled === false;
      };
      const mutationNames = ['install_local_archive', 'set_mods_enabled', 'deploy_mods'];
      const call = async (name, args = {}) => {
        if (mutationNames.includes(name)) {
          verifyPlanClientSources(); must(sha(__filename) === input.fixtureWorkerSha256, 'FIXTURE_DRIVER_SOURCE_CHANGED'); boundary();
          if (name === 'set_mods_enabled' && args.enabled === true) {
            must(checkpoints.length === 2 && packages.every(item =>
              disabledFlags(item.modId)
              && isDeepStrictEqual(diskProof(item.original.path), item.original)), 'PLAN_ACTIVATION_BEFORE_DISABLED_BATCH_PROOF');
            note('own-local-plan-before-activation', { disabledModIds: packages.map(item => item.modId),
              allSentinelsPreserved: true, installedCheckpoints: checkpoints.length });
          }
          writes.push({ operation: name, requestId: args.requestId });
        }
        const result = await rpc(token, name, args);
        if (name === 'install_local_archive') {
          const item = packages.find(p => p.archivePath === args.archivePath);
          must(item && result.modId === item.modId && result.enabled === false && result.payloadFilesVerified === 1,
            'PLAN_INSTALL_ACK_MISMATCH');
          const state = api.getState(), mod = state.persistent.mods[G][item.modId];
          const installed = diskProof(contained(path.join(input.stage, mod.installationPath, item.payloadPath)));
          const original = diskProof(contained(path.join(input.game, item.payloadPath)));
          const profileStates = state.persistent.profiles[P].modState, flags = profileStates[item.modId];
          const flagProof = { entryPresent: Object.hasOwn(profileStates, item.modId),
            enabledType: typeof flags?.enabled, enabled: typeof flags?.enabled === 'boolean' ? flags.enabled : null };
          const installedValid = mod.state === 'installed' && mod.archiveId === result.downloadId
            && disabledFlags(item.modId) && installed.sha256 === item.payloadSha256
            && isDeepStrictEqual(original, item.original) && !fs.existsSync(original.path + '.vortex_backup');
          if (!installedValid) note('own-local-plan-install-check-failed', { modId: item.modId,
            state: typeof mod.state === 'string' ? mod.state.slice(0, 32) : null,
            archiveId: typeof mod.archiveId === 'string' ? mod.archiveId.slice(0, 100) : null,
            expectedDownloadId: result.downloadId, flagProof, effectiveDisabled: disabledFlags(item.modId),
            installed, original, expectedOriginal: item.original, expectedPayloadSha256: item.payloadSha256,
            backupAbsent: !fs.existsSync(original.path + '.vortex_backup') });
          must(installedValid, 'PLAN_INSTALL_NOT_DISABLED_OR_PAYLOAD_INVALID');
          const download = state.persistent.downloads.files[result.downloadId];
          must(download?.state === 'finished', 'PLAN_DOWNLOAD_NOT_FINISHED');
          const imported = diskProof(contained(path.join(input.downloads, download.localPath)));
          must(imported.sha256 === item.archiveSha256 && imported.size === item.archiveSize, 'PLAN_IMPORTED_ARCHIVE_INVALID');
          checkpoints.push({ requestId: args.requestId, modId: item.modId, downloadId: result.downloadId,
            enabled: false, flagProof, installed, original, imported });
          note('own-local-plan-disabled-install-' + checkpoints.length, checkpoints.at(-1));
        }
        return result;
      };
      note('own-local-plan-intent', { plan, planId: planJournalClient.canonicalPlanId(plan), journalRoot,
        packages, originals, sources: input.planClientSources });
      const result = await planClient.runPlan(plan, { apply: true, call, journal });
      note('own-local-plan-result', { result });
      verifyPlanClientSources(); boundary();
      must(result.status === 'completed' && result.completed?.length === 4 && checkpoints.length === 2
        && result.diskDeploymentVerified === false, 'OWN_LOCAL_PLAN_NOT_COMPLETED');
      must(isDeepStrictEqual(writes.map(v => v.operation), ['install_local_archive', 'install_local_archive', 'set_mods_enabled', 'deploy_mods']),
        'PLAN_EFFECT_ORDER_MISMATCH');
      const observed = journal.read(result.planId);
      must(observed?.state === 'completed' && observed.observed === 4 && observed.pending === null, 'PLAN_JOURNAL_NOT_COMPLETED');
      note('own-local-plan-completed', { result, writes, events: observed.events, checkpoints });
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      must(manifest.files.length === 2 && manifest.deploymentMethod === 'hardlink_activator', 'PLAN_MANIFEST_INVALID');
      const deployed = packages.map(item => {
        const checkpoint = checkpoints.find(p => p.modId === item.modId);
        const game = diskProof(item.original.path), installed = diskProof(checkpoint.installed.path), backup = diskProof(game.path + '.vortex_backup');
        const owner = manifest.files.find(f => f.relPath.replace(/\\/g, '/') === item.payloadPath);
        must(owner?.source === api.getState().persistent.mods[G][item.modId].installationPath
          && game.sha256 === item.payloadSha256 && installed.sha256 === game.sha256
          && game.filesystemId === installed.filesystemId && game.links >= 2
          && backup.sha256 === item.sentinelSha256 && backup.filesystemId === item.original.filesystemId
          && api.getState().persistent.profiles[P].modState[item.modId]?.enabled === true, 'PLAN_DEPLOYMENT_UNPROVEN');
        return { modId: item.modId, game, installed, backup };
      });
      note('own-local-plan-disk-deployment-proof', { manifest, deployed });
      await operation('set_mods_enabled', 'plan_disable', { modIds: packages.map(p => p.modId), enabled: false });
      await operation('deploy_mods', 'plan_restore');
      const restoredManifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { files: [], manifestAbsent: true };
      must(restoredManifest.files.length === 0, 'PLAN_RESTORE_MANIFEST_NOT_EMPTY');
      const restoredPackages = packages.map(item => {
        const checkpoint = checkpoints.find(p => p.modId === item.modId);
        const original = diskProof(item.original.path), installed = diskProof(checkpoint.installed.path);
        must(isDeepStrictEqual(original, item.original) && installed.sha256 === item.payloadSha256
          && !fs.existsSync(original.path + '.vortex_backup')
          && api.getState().persistent.profiles[P].modState[item.modId]?.enabled === false, 'PLAN_ORIGINAL_NOT_RESTORED');
        return { modId: item.modId, original, installed, enabled: false };
      });
      const current = api.getState();
      must(isDeepStrictEqual([modId, existingBaseline.modId].map(id => current.persistent.mods[G][id]), originals.mods)
        && isDeepStrictEqual([modId, existingBaseline.modId].map(id => current.persistent.profiles[P].modState[id]), originals.flags)
        && isDeepStrictEqual(current.persistent.profiles['native-agent-plan-second'], originals.secondProfile)
        && isDeepStrictEqual(diskProof(target), originals.game) && isDeepStrictEqual(diskProof(staged), originals.staged)
        && isDeepStrictEqual(diskProof(existingBaseline.staged.path), originals.existing)
        && Object.keys(current.persistent.mods[G]).length === 4
        && Object.keys(current.persistent.downloads.files).length === 3, 'PLAN_BASELINE_CHANGED');
      verifyPlanClientSources();
      note('own-local-plan-rollback-proof', { restoredPackages, manifest: restoredManifest, originals,
        installedMods: 4, trackedDownloads: 3, sourceGenerationVerified: true });
    }
    if (input.candidateAssessment) {
      must(typeof actions.addMod === 'function' && typeof actions.setProfile === 'function'
        && ['testModReference', 'modRuleId', 'ruleInstallSpec', 'findModByRef'].every(key => typeof util[key] === 'function'),
      'ASSESSMENT_NATIVE_API_UNAVAILABLE');
      must(sha(__filename) === input.fixtureWorkerSha256, 'ASSESSMENT_DRIVER_SOURCE_MISMATCH');
      const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const collectionId = 'native-assessment-collection', secondProfileId = 'native-assessment-second';
      const localCollectionId = 'native-assessment-local-collection';
      const id = suffix => 'native-assessment-' + suffix;
      const md5 = text => crypto.createHash('md5').update('fixture metadata only:' + text).digest('hex');
      const choices = selected => ({ type: 'fomod', options: [{ name: 'fixture-step',
        groups: [{ name: 'fixture-group', choices: [{ name: selected, idx: selected === 'old' ? 0 : 1 }] }] }] });
      const record = (suffix, hash, extra = {}) => ({ id: id(suffix), state: 'installed', type: '',
        installationPath: id(suffix), archiveId: 'assessment_' + suffix.replace(/-/g, '_'),
        attributes: { fileMD5: hash, version: '1.0.0', game: [G], ...extra } });
      // These are deliberate Redux test records, NOT native installations or payload proof.
      // Exact version avoids fuzzy-version semantics suppressing the bare MD5 marker.
      const rule = (hash, extra = {}) => ({ type: 'requires',
        reference: { fileMD5: hash, versionMatch: '1.0.0' }, ...extra });
      const records = [record('old-vanilla', md5('vanilla')), record('candidate-vanilla', md5('vanilla')),
        record('candidate-conflict', md5('different')), record('old-choices', md5('choices'), { installerChoices: choices('old') }),
        record('candidate-choices', md5('choices'), { installerChoices: choices('new') }),
        record('old-ignored', md5('ignored')), record('candidate-ignored', md5('ignored')),
        { id: collectionId, state: 'installed', type: 'collection', installationPath: collectionId,
          attributes: { collectionId: 900001, collectionSlug: 'private-fixture-metadata',
            revisionId: 900002, revisionNumber: 1, downloadGame: G },
          rules: [rule(md5('vanilla')), rule(md5('choices'), { installerChoices: choices('old') }), rule(md5('ignored'), { ignored: true })] },
        { id: localCollectionId, state: 'installed', type: 'collection', installationPath: localCollectionId,
          attributes: {}, rules: [rule(md5('vanilla'))] }];
      for (const value of records) {
        must(!api.getState().persistent.mods[G][value.id] && !fs.existsSync(contained(path.join(input.stage, value.id))), 'ASSESSMENT_SETUP_COLLISION');
        api.store.dispatch(actions.addMod(G, value));
      }
      const second = { id: secondProfileId, gameId: G, name: 'PRIVATE Metadata Assessment Fixture',
        modState: { [id('old-vanilla')]: { enabled: true }, [id('candidate-vanilla')]: { enabled: false } },
        lastActivated: 0, features: {}, pendingRemove: false };
      must(!api.getState().persistent.profiles[secondProfileId], 'ASSESSMENT_PROFILE_COLLISION');
      let lateSetupDispatches = 0;
      async function settleProfileSetup(profile, enabling, phase) {
        // In both reviewed releases the profile observer starts dependencies and
        // recommendations for an enabled mod. Wait for those exact activities and
        // the active profile's load-order refresh before measuring read-only calls.
        const dispatch = api.store.dispatch, order = observeProfileLoadOrder();
        let starts = 0, stops = 0, released = false, complete;
        const settled = new Promise(resolve => { complete = resolve; });
        const required = enabling ? 2 : 0;
        function observeDispatch(...args) {
          if (released) {
            lateSetupDispatches++;
            // withActivityTracking may retain this function. Forward to the current
            // read-window observer so late callbacks cannot evade its zero count.
            return api.store.dispatch.apply(api.store, args);
          }
          const action = args[0];
          order.observe(action, api.getState());
          const result = dispatch.apply(this, args);
          if (action?.payload?.group === 'installing_dependencies'
            && action.payload.activityId === id('old-vanilla')) {
            if (action.type === 'START_ACTIVITY') starts++;
            if (action.type === 'STOP_ACTIVITY') stops++;
          }
          // Independent observers may finish in either order: join all their
          // exact completions, without assuming activity precedes load order.
          const state = api.getState();
          if (order.settled(state) && starts === required && stops === required
            && (state.session.base.activity?.installing_dependencies ?? []).length === 0) complete();
          return result;
        }
        api.store.dispatch = observeDispatch;
        try {
          api.store.dispatch(actions.setProfile(profile));
          try { await bounded(settled, 'ASSESSMENT_SETUP_PROFILE_REFRESH_UNOBSERVED', 15000); }
          catch (error) {
            note('candidate-assessment-profile-setup-timeout', { phase, starts, stops, ...order.diagnostics(api.getState()) });
            throw error;
          }
          must(lateSetupDispatches === 0, 'ASSESSMENT_LATE_SETUP_DISPATCH');
          note(phase, { profileId: secondProfileId, activeProfileId: P, starts, stops,
            ...order.proof(), emptyLoadOrderObserved: expectedOrder.length === 0, loadOrderHash: digest(expectedOrder) });
        } finally { api.store.dispatch = dispatch; released = true; }
      }
      await settleProfileSetup(second, true, 'candidate-assessment-setup-profile-settled');
      const stateProjection = () => {
        const state = api.getState();
        return { mods: state.persistent.mods, profiles: state.persistent.profiles,
          downloads: state.persistent.downloads, settings: state.settings,
          activeGameId: selectors.activeGameId(state), activeProfileId: selectors.activeProfileId(state) };
      };
      // Log field paths only. Unrecognized/dynamic keys are masked; no values,
      // account identifiers, settings contents or action payloads are persisted.
      const diagnosticFields = new Set(['mods', 'profiles', 'downloads', 'settings', 'activeGameId', 'activeProfileId',
        'gameMode', 'discovered', 'tools', 'toolsRunning', 'interface', 'automation', 'collections', 'nexus', 'window',
        'deployment', 'needToDeploy', 'modState', 'enabled', 'enabledTime', 'disabledTime', 'pendingRemove',
        'lastActivated', 'features', 'id', 'gameId', 'state', 'type', 'archiveId', 'installationPath', 'attributes',
        'rules', 'reference', 'version', 'fileMD5', 'fileList', 'installerChoices', 'patches', 'modSize', 'source',
        'referenceTag', 'referenceTags', 'installPath', 'downloadPath', 'stagingPath', 'path', 'autoDeployment',
        'autoInstall', 'autoEnable', 'autoStart', 'files', 'modInfo', 'localPath', 'downloadGame', G, P,
        secondProfileId, modId, existingBaseline.modId, ...records.map(value => value.id)]);
      function changedPaths(before, after) {
        const paths = []; let visited = 0, truncated = false;
        function walk(a, b, prefix = '', depth = 0) {
          if (isDeepStrictEqual(a, b)) return;
          if (paths.length >= 32 || ++visited > 50000) { truncated = true; return; }
          if (depth >= 12 || !a || !b || typeof a !== 'object' || typeof b !== 'object'
            || Array.isArray(a) !== Array.isArray(b)) { paths.push(prefix || '<root>'); return; }
          for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            const label = Array.isArray(a) ? '[]' : diagnosticFields.has(key) ? key : '<field>';
            walk(a[key], b[key], prefix ? prefix + '.' + label : label, depth + 1);
            if (truncated) break;
          }
        }
        walk(before, after); return { paths, truncated };
      }
      const preserved = { nativeMod: structuredClone(api.getState().persistent.mods[G][modId]),
        existingMod: structuredClone(api.getState().persistent.mods[G][existingBaseline.modId]),
        targetProfile: structuredClone(api.getState().persistent.profiles[P]),
        original: diskProof(target), staging: diskProof(staged), existingStaging: diskProof(existingBaseline.staged.path) };
      note('candidate-assessment-fixture-setup', { metadataRecordsOnly: true, payloadVerified: false,
        collectionModId: collectionId, localCollectionId, secondProfileId, records, secondProfile: second, preserved,
        fixtureWorkerSha256: input.fixtureWorkerSha256, candidateAssessmentSourceSha256: input.candidateAssessmentSourceSha256 });
      async function assessmentCase(name, oldSuffix, candidateSuffix, expected, targetCollection = collectionId) {
        boundary();
        must(lateSetupDispatches === 0, 'ASSESSMENT_LATE_SETUP_DISPATCH');
        const expectedRevisionId = targetCollection === collectionId ? 900002 : undefined;
        const args = { gameId: G, profileId: P, collectionModId: targetCollection, expectedRevisionId,
          comparisons: [{ oldModId: id(oldSuffix), candidateModId: id(candidateSuffix) }] };
        const beforeState = structuredClone(stateProjection()), before = digest(beforeState), dispatch = api.store.dispatch;
        const actionTypes = []; let actionTypesTruncated = false;
        let dispatches = 0, nativeEffects = 0, result;
        const effects = ['import-downloads', 'start-install', 'start-install-download', 'remove-mod', 'remove-mods', 'deploy-mods'];
        const countEffect = () => { nativeEffects++; };
        let wrapped = false;
        try {
          api.store.dispatch = function(...args) {
            dispatches++;
            const type = args[0]?.type;
            if (actionTypes.length < 32) actionTypes.push(typeof type === 'string'
              && /^[A-Z][A-Z0-9_ :()./-]{0,159}$/.test(type) ? type : 'UNRECOGNIZED_ACTION_TYPE');
            else actionTypesTruncated = true;
            return dispatch.apply(this, args);
          }; wrapped = true;
          for (const name of effects) api.events.on(name, countEffect);
          result = await rpc(token, 'assess_installed_candidates', args);
        } finally {
          if (wrapped) api.store.dispatch = dispatch;
          for (const name of effects) api.events.removeListener(name, countEffect);
        }
        const afterState = structuredClone(stateProjection()), after = digest(afterState);
        if (before !== after || dispatches !== 0 || nativeEffects !== 0 || lateSetupDispatches !== 0) {
          const changed = changedPaths(beforeState, afterState);
          note('candidate-assessment-state-mismatch', { case: name, dispatches, nativeEffects,
            actionTypes, actionTypesTruncated, lateSetupDispatches, changedPaths: changed.paths, changedPathsTruncated: changed.truncated,
            before, after, originalRecordsUnchanged: isDeepStrictEqual(beforeState.mods[G][modId], afterState.mods[G][modId])
              && isDeepStrictEqual(beforeState.mods[G][existingBaseline.modId], afterState.mods[G][existingBaseline.modId]),
            originalProfileUnchanged: isDeepStrictEqual(beforeState.profiles[P], afterState.profiles[P]) });
        }
        must(before === after && dispatches === 0 && nativeEffects === 0 && lateSetupDispatches === 0, 'ASSESSMENT_RPC_CHANGED_STATE');
        must(result.schema === 'installed-candidate-assessment/1' && result.gameId === G && result.profileId === P
          && result.collection?.modId === targetCollection && result.collection.revisionId === (expectedRevisionId ?? null)
          && result.metadataOnly === true && result.effectsAllowed === false && result.migrationReady === false
          && result.diskDeploymentVerified === false && result.comparisons?.length === 1, 'ASSESSMENT_RESPONSE_INVALID');
        const row = result.comparisons[0];
        must(row.oldModId === args.comparisons[0].oldModId && row.candidateModId === args.comparisons[0].candidateModId
          && expected.includes(row.status) && /^[a-f0-9]{64}$/.test(row.selectedRule?.ruleIdHash || '')
          && /^[a-f0-9]{64}$/.test(row.selectedRule?.fingerprint || '') && /^[a-f0-9]{64}$/.test(row.fingerprint || ''),
        'ASSESSMENT_OUTCOME_MISMATCH');
        must(!JSON.stringify(result).includes('"ruleId":'), 'ASSESSMENT_RAW_RULE_ID_EXPOSED');
        note('candidate-assessment-' + name, { args, result, before, after, dispatches, nativeEffects });
        return row;
      }
      const vanilla = await assessmentCase('vanilla', 'old-vanilla', 'candidate-vanilla', ['compatible_installed_variant']);
      must(vanilla.reasons.length === 0 && vanilla.profiles.old.some(p => p.id === secondProfileId && p.enabled === true)
        && vanilla.archiveReferences.old.some(r => r.gameId === G && r.modId === id('old-vanilla'))
        && vanilla.archiveReferences.candidate.some(r => r.gameId === G && r.modId === id('candidate-vanilla')), 'ASSESSMENT_CLOSURE_UNPROVEN');
      const exact = await assessmentCase('exact-conflict', 'old-vanilla', 'candidate-conflict', ['conflict']);
      must(exact.reasons.includes('CANDIDATE_IDENTITY_CONFLICT'), 'ASSESSMENT_EXACT_CONFLICT_UNPROVEN');
      const customized = await assessmentCase('choices', 'old-choices', 'candidate-choices', ['conflict', 'insufficient_evidence']);
      must(customized.reasons.includes('CUSTOMIZATIONS_REVIEW_REQUIRED')
        && customized.incomingRequires.some(r => r.oldInstallSpecMatches === true && r.installSpecMatches === false), 'ASSESSMENT_CHOICES_MISMATCH_UNPROVEN');
      const ignored = await assessmentCase('ignored', 'old-ignored', 'candidate-ignored', ['insufficient_evidence']);
      must(ignored.reasons.includes('IGNORED_REQUIREMENT_REVIEW_REQUIRED'), 'ASSESSMENT_IGNORED_REVIEW_UNPROVEN');
      await settleProfileSetup({ ...second, pendingRemove: true }, false, 'candidate-assessment-pending-profile-settled');
      const pending = await assessmentCase('pending-profile', 'old-vanilla', 'candidate-vanilla', ['insufficient_evidence']);
      must(pending.reasons.includes('PROFILE_PENDING_REMOVE')
        && pending.profiles.old.some(p => p.id === secondProfileId && p.pendingRemove === true), 'ASSESSMENT_PENDING_PROFILE_UNPROVEN');
      const local = await assessmentCase('local-collection', 'old-vanilla', 'candidate-vanilla', ['insufficient_evidence'], localCollectionId);
      must(isDeepStrictEqual(local.reasons, pending.reasons), 'ASSESSMENT_LOCAL_COLLECTION_NATIVE_GATE_MISMATCH');
      const state = api.getState();
      must(isDeepStrictEqual(state.persistent.mods[G][modId], preserved.nativeMod)
        && isDeepStrictEqual(state.persistent.mods[G][existingBaseline.modId], preserved.existingMod)
        && isDeepStrictEqual(state.persistent.profiles[P], preserved.targetProfile)
        && isDeepStrictEqual(diskProof(target), preserved.original) && isDeepStrictEqual(diskProof(staged), preserved.staging)
        && isDeepStrictEqual(diskProof(existingBaseline.staged.path), preserved.existingStaging)
        && !fs.existsSync(target + '.vortex_backup'), 'ASSESSMENT_ORIGINAL_PROOF_CHANGED');
      note('candidate-assessment-fixture-finished', { metadataRecordsOnly: true, noAdditionalDeployment: true,
        records: records.map(value => structuredClone(state.persistent.mods[G][value.id])),
        secondProfile: structuredClone(state.persistent.profiles[secondProfileId]), preserved });
    }
    if (input.wizardProbe) await requiredWizardProbe(api, token, health, boundary, note);
    if (input.inputLoaderProbe) {
      const probe = input.inputLoaderProbe, modId = probe.name.slice(0, -4);
      const readiness = await rpc(token, 'read_local_install_readiness');
      must(readiness.localArchiveInstallSupported === true && readiness.sourceAdmissionVerified === true && readiness.hostVersion === input.hostVersion, 'INPUT_LOADER_SOURCE_NOT_ADMITTED');
      boundary();
      const beforeProfiles = structuredClone(api.getState().persistent.profiles);
      const beforeMods = structuredClone(api.getState().persistent.mods[G]);
      const manifestPath = contained(path.join(input.game, 'vortex.deployment.json'));
      const manifestBefore = fs.existsSync(manifestPath) ? diskProof(manifestPath) : null;
      const requestId = input.runId + '_input_loader';
      const pins = Object.fromEntries(['gameId','profileId','gamePath','stagingPath','downloadPath','filesystemIds'].map(k => [k, health[k]]));
      const completed = await rpc(token, 'install_local_archive', {
        ...pins, requestId, archivePath: probe.archive, sha256: probe.sha256, size: probe.size,
      });
      const reconciliation = await rpc(token, 'reconcile_operation', { requestId });
      const state = api.getState().persistent, installed = state.mods[G][modId];
      const otherMods = { ...state.mods[G] };
      delete otherMods[modId];
      const afterProfiles = structuredClone(state.profiles);
      must(!afterProfiles[P].modState[modId]?.enabled, 'INPUT_LOADER_ENABLED');
      delete afterProfiles[P].modState[modId];
      const manifestAfter = fs.existsSync(manifestPath) ? diskProof(manifestPath) : null;
      must(completed.modId === modId && completed.enabled === false && completed.payloadFilesVerified === Object.keys(probe.payload).length
        && reconciliation.terminalOperationVerified === true && reconciliation.completion?.requestId === requestId
        && installed?.state === 'installed' && installed.installationPath === modId && installed.archiveId === completed.downloadId
        && isDeepStrictEqual(otherMods, beforeMods) && isDeepStrictEqual(afterProfiles, beforeProfiles)
        && isDeepStrictEqual(manifestAfter, manifestBefore), 'INPUT_LOADER_DISABLED_INSTALL_UNVERIFIED');
      const imported = diskProof(path.join(input.downloads, probe.name));
      must(imported.sha256 === probe.sha256, 'INPUT_LOADER_IMPORTED_HASH_MISMATCH');
      for (const [relative, expected] of Object.entries(probe.payload)) {
        must(diskProof(path.join(input.stage, modId, relative)).sha256 === expected
          && !fs.existsSync(contained(path.join(input.game, relative))), 'INPUT_LOADER_DISK_PROOF_FAILED');
      }
      note('input-loader-disabled-install', { modId, requestId, downloadId: completed.downloadId, imported,
        manifestsMatch: true, otherProfilesAndModsMatch: true });
    }
    if (switchProbe) {
      await ownerSwitchProbe(api,token,health,boundary,note,planClient,planJournalClient);
      receipt.nexusReuse={status:'synthetic',actualNexusDownload:false,
        reason:input.trackedSwitchProbe
          ? 'Synthetic ZIP and RAR5 installed first. Prior builds and a DEV control added separately for the switch.'
          : 'Two native installs with synthetic project IDs, plus a separate local DEV control.'};
    } else if (input.trackedBatchProbe || input.trackedRemainderProbe) {
      await trackedBatchProbe(api,token,health,boundary,note,planClient,planJournalClient);
      receipt.nexusReuse={status:'synthetic',actualNexusDownload:false,
        reason:input.trackedRemainderProbe
          ? 'Synthetic ZIP installed disabled before cancellation, then the original RAR5 under a separate reviewed remainder.'
          : 'Two synthetic existing downloads installed disabled by the isolated batch client.'};
    } else if (input.trackedZipProbe || input.trackedRar5Probe) {
      await trackedArchiveProbe(api,token,health,boundary,note);
      receipt.nexusReuse={status:'synthetic',actualNexusDownload:false,
        reason:'Only a test '+(input.trackedRar5Probe?'RAR5':'ZIP')+' with synthetic IDs was installed from its existing download record.'};
    }
    receipt.status = 'passed';
  } catch (err) {
    receipt.status = 'failed'; receipt.error = String(err.message).slice(0, 1000);
  } finally {
    receipt.finished = new Date().toISOString(); save();
    if (listener) listener.close();
    // Window close follows the host's normal persistence/finalization path.
    try {
      const ipc = require('electron').ipcRenderer;
      const response = await ipc.invoke('window:getId');
      const id = typeof response === 'number' ? response : response.data;
      must(Number.isInteger(id) && id > 0, 'WINDOW_ID_INVALID');
      note('graceful-fixture-window-close-request', { windowId: id });
      await ipc.invoke('window:close', id);
    } catch { note('graceful-close-unavailable'); }
  }
}
