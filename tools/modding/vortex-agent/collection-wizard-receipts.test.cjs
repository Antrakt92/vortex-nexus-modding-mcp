'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const R=require('./receipts.cjs');
function parameters(action='install_now'){
 return {gameId:'cyberpunk2077',profileId:'profile-a',requestId:'wizard-request-a',gamePath:path.resolve('model-game'),stagingPath:path.resolve('model-stage'),downloadPath:path.resolve('model-downloads'),
  filesystemIds:{gamePath:'1:1',stagingPath:'1:2',downloadPath:'2:1'},modId:'collection-owner-a',archiveId:'archive-a',collectionId:123,revisionId:456,revisionNumber:7,action};
}
function attempt(action='install_now'){
 return {protocol:'vortex-agent/1',receiptVersion:2,requestId:'wizard-request-a',operation:'advance_collection_wizard',gameId:'cyberpunk2077',profileId:'profile-a',at:'2030-01-01T00:00:00.000Z',parameters:parameters(action)};
}
function completion(a){
 const p=a.parameters;return {protocol:a.protocol,receiptVersion:2,requestId:a.requestId,operation:a.operation,gameId:a.gameId,profileId:a.profileId,at:'2030-01-01T00:00:01.000Z',
  operationCompleted:true,diskDeploymentVerified:false,verificationRequired:R.VERIFICATION,modId:p.modId,archiveId:p.archiveId,collectionId:p.collectionId,revisionId:p.revisionId,revisionNumber:p.revisionNumber,action:p.action,
  transition:p.action==='install_now'?'started':'finished',nativeTransitionVerified:true};
}
for(const action of ['install_now','done','finish_without_optionals'])test('v2 '+action+' attempt/completion remains exact and accepted',()=>{const a=attempt(action);assert.equal(R.validAttempt(a),true);assert.equal(R.validCompletion(completion(a),a),true);assert.equal(R.VERSION,2);});
test('a tracked completion must retain the exact digest from the durable attempt',()=>{
 const a=attempt('done'), digest='a'.repeat(64);
 a.parameters.trackedReviewSHA256=digest;
 assert.equal(R.validAttempt(a),true);
 assert.equal(R.validCompletion(completion(a),a),false);
 assert.equal(R.validCompletion({...completion(a),trackedReviewSHA256:digest},a),true);
 assert.equal(R.validCompletion({...completion(a),trackedReviewSHA256:'b'.repeat(64)},a),false);
 assert.equal(R.validParameters({...a.parameters,action:'finish_without_optionals'},a.operation),false);
});
test('private collection stage receipts verify the disabled owner and exact reviewed digest',()=>{
 const a=attempt(), trackedReviewSHA256='b'.repeat(64);
 a.operation='stage_reviewed_collection';
 for(const key of ['archiveId','collectionId','revisionId','revisionNumber','action'])delete a.parameters[key];
 a.parameters.trackedReviewSHA256=trackedReviewSHA256;
 const c={...a,at:'2030-01-01T00:00:01.000Z',operationCompleted:true,diskDeploymentVerified:false,verificationRequired:R.VERIFICATION,
  modId:a.parameters.modId,downloadId:'tracked-new',enabled:false,installedRecordVerified:true,payloadFilesVerified:2,trackedReviewSHA256};
 delete c.parameters;
 assert.equal(R.validCompletion(c,a),true);
 assert.equal(R.validCompletion({...c,enabled:true},a),false);
 assert.equal(R.validCompletion({...c,trackedReviewSHA256:'c'.repeat(64)},a),false);
 assert.equal(R.validCompletion({...c,diskDeploymentVerified:true},a),false);
});
test('private collection start receipts bind the session and cannot claim installation completion', () => {
 const a=attempt(), trackedReviewSHA256='b'.repeat(64),downloadId='tracked-root';
 a.operation='start_reviewed_private_collection';
 for(const k of ['archiveId','collectionId','revisionId','revisionNumber','action'])delete a.parameters[k];
 Object.assign(a.parameters,{trackedReviewSHA256,downloadId});
 const c={...a,at:'2030-01-01T00:00:01.000Z',operationCompleted:true,diskDeploymentVerified:false,verificationRequired:R.VERIFICATION,
  modId:a.parameters.modId,downloadId,trackedReviewSHA256,sessionId:'native-session',started:true,
  rejectedUnaddressableVote:true,requiredCount:243,installationCompleted:false};
 delete c.parameters;
 assert.equal(R.validAttempt(a),true);
 assert.equal(R.validCompletion(c,a),true);
 for (const changes of [{downloadId:'another-root'},{installationCompleted:true},{diskDeploymentVerified:true},
  {rejectedUnaddressableVote:false},{requiredCount:0},{requiredCount:513},{revisionId:42}]) {
  assert.equal(R.validCompletion({...c,...changes},a),false);
 }
});
for(const key of ['modId','archiveId','collectionId','revisionId','revisionNumber','action'])test('completion mismatched '+key+' refuses',()=>{const a=attempt(),c=completion(a);c[key]=typeof c[key]==='number'?c[key]+1:'other';assert.equal(R.validCompletion(c,a),false);});
for(const [name,mutate]of [
 ['transition',c=>c.transition='finished'],['native verification false',c=>c.nativeTransitionVerified=false],['missing native verification',c=>delete c.nativeTransitionVerified],
 ['disk verification invented',c=>c.diskDeploymentVerified=true],['operation incomplete',c=>c.operationCompleted=false],['verification wording',c=>c.verificationRequired='complete'],
 ['request',c=>c.requestId='wizard-request-b'],['profile',c=>c.profileId='profile-b'],['operation',c=>c.operation='deploy_mods'],['extra field',c=>c.callback=()=>{}],['backdated',c=>c.at='2029-01-01T00:00:00.000Z']
])test('completion refuses '+name,()=>{const a=attempt(),c=completion(a);mutate(c);assert.equal(R.validCompletion(c,a),false);});
for(const [name,mutate]of [
 ['other game',a=>a.gameId='skyrimse'],['missing owner',a=>delete a.modId],['empty archive',a=>a.archiveId=''],['zero collection',a=>a.collectionId=0],
 ['string revision',a=>a.revisionId='456'],['fractional revision number',a=>a.revisionNumber=1.5],['unsafe integer',a=>a.collectionId=Number.MAX_SAFE_INTEGER+1],['unknown action',a=>a.action='skip'],
 ['old modIds',a=>a.modIds=['m']],['old enabled',a=>a.enabled=true],['old archivePath',a=>a.archivePath=path.resolve('x.zip')],['callback',a=>a.callback=()=>{}]
])test('new parameters refuse '+name,()=>{const a=parameters();mutate(a);assert.equal(R.validParameters(a,'advance_collection_wizard'),false);});
for(const op of ['set_mods_enabled','deploy_mods','download_nexus','install_download','install_local_archive'])test(op+' refuses every new wizard field',()=>{
 const legacy={...parameters()};for(const k of ['modId','archiveId','collectionId','revisionId','revisionNumber','action'])delete legacy[k];
 if(op==='set_mods_enabled')Object.assign(legacy,{modIds:['m'],enabled:true});
 if(op==='install_download')Object.assign(legacy,{downloadId:'d',size:1,sha256:'a'.repeat(64)});
 if(op==='download_nexus')Object.assign(legacy,{nexusModId:1,nexusFileId:2,size:1,sha256:'a'.repeat(64)});
 if(op==='install_local_archive')Object.assign(legacy,{archivePath:path.resolve('own.zip'),size:1,sha256:'a'.repeat(64)});
 assert.equal(R.validParameters(legacy,op),true);
 for(const key of ['modId','archiveId','collectionId','revisionId','revisionNumber','action'])assert.equal(R.validParameters({...legacy,[key]:parameters()[key]},op),false,key);
});
test('unknown operation is not admitted by parameter or attempt validation',()=>{assert.equal(R.validParameters(parameters(),'arbitrary_dispatch'),false);const a=attempt();a.operation='arbitrary_dispatch';assert.equal(R.validAttempt(a),false);});
test('normal v2 wizard failure remains reconcilable',()=>{const a=attempt();const f={protocol:a.protocol,receiptVersion:2,requestId:a.requestId,operation:a.operation,gameId:a.gameId,profileId:a.profileId,at:'2030-01-01T00:00:01.000Z',operationCompleted:false,effectsMayHaveOccurred:true,inspectBeforeRetry:true,errorCode:'COLLECTION_WIZARD_TRANSITION_UNKNOWN'};assert.equal(R.validFailure(f,a),true);});
test('resident receipt timestamps reject normalized calendar dates and retain real leap days', () => {
 const a = {...attempt(), at:'2024-01-01T00:00:00.000Z'};
 const failure = {...a, operationCompleted:false, effectsMayHaveOccurred:true, inspectBeforeRetry:true,
  errorCode:'COLLECTION_WIZARD_TRANSITION_UNKNOWN'};
 delete failure.parameters;
 for (const at of ['2026-02-31T00:00:00.000Z', '2100-02-29T00:00:00.000Z', '2026-04-31T12:00:00.000Z',
  '2026-11-25T24:00:00.000Z']) {
  assert.equal(R.validAttempt({...a, at}), false, at);
  assert.equal(R.validCompletion({...completion(a), at}, a), false, at);
  assert.equal(R.validFailure({...failure, at}, a), false, at);
 }
 for (const at of ['2024-02-29T23:59:59.999Z', '2400-02-29T00:00:00.000Z']) {
  assert.equal(R.validAttempt({...a, at}), true, at);
  assert.equal(R.validCompletion({...completion(a), at}, a), true, at);
  assert.equal(R.validFailure({...failure, at}, a), true, at);
 }
});
test('unavailable or incomplete internal controller refuses before native queries/effects',()=>{
 const {createOperations}=require('./guard.cjs');let reads=0;
 for(const wizard of [undefined,{}, {prepare(){}}]){
  const ops=createOperations({getState(){reads++;throw Error('MUST_NOT_READ_NATIVE');}}, {}, {}, {wizard});
  assert.throws(()=>ops.advance_collection_wizard(parameters()),/COLLECTION_WIZARD_CONTROLLER_UNAVAILABLE/);
 }
 assert.equal(reads,0);
});

function dialogAttempt(){const a=attempt();a.operation='respond_collection_dialog';Object.assign(a.parameters,{action:'update_current_profile',dialogId:'dialog-a'});return a;}
function dialogCompletion(a){const c=completion(a);delete c.transition;delete c.nativeTransitionVerified;return {...c,dialogId:a.parameters.dialogId,sessionId:'session-a',memberKey:'member-a',downloadId:'incoming-a',oldModIds:['old-a'],nativeDialogDismissalVerified:true,installationCompleted:false};}
test('dialog v2 receipt accepts only exact fixed response and verified dismissal, not installation',()=>{const a=dialogAttempt();assert.equal(R.validAttempt(a),true);assert.equal(R.validCompletion(dialogCompletion(a),a),true);});
for(const key of ['modId','archiveId','collectionId','revisionId','revisionNumber','dialogId','action'])test('dialog completion mismatched '+key+' refuses',()=>{const a=dialogAttempt(),c=dialogCompletion(a);c[key]=typeof c[key]==='number'?c[key]+1:'other';assert.equal(R.validCompletion(c,a),false);});
for(const [name,change]of [['false dismissal',c=>c.nativeDialogDismissalVerified=false],['missing dismissal',c=>delete c.nativeDialogDismissalVerified],['installation claim',c=>c.installationCompleted=true],['missing session',c=>delete c.sessionId],['extra callback',c=>c.callback=()=>{}],['wizard transition',c=>c.transition='started']])test('dialog completion refuses '+name,()=>{const a=dialogAttempt(),c=dialogCompletion(a);change(c);assert.equal(R.validCompletion(c,a),false);});
test('dialog fields/actions cannot contaminate prior operations and generic answers cannot enter dialog route',()=>{const a=dialogAttempt();for(const key of ['dialogId','action'])assert.equal(R.validParameters({...parameters(),[key]:a.parameters[key]},'advance_collection_wizard'),false);for(const action of ['install_now','done','finish_without_optionals','cancel','update_all_profiles'])assert.equal(R.validParameters({...a.parameters,action},a.operation),false);for(const field of ['closeDialog','remember','sourceAdmitted','getBinding'])assert.equal(R.validParameters({...a.parameters,[field]:true},a.operation),false);});
test('missing named dialog controller refuses without native reads',()=>{const {createOperations}=require('./guard.cjs');let reads=0;const ops=createOperations({getState(){reads++;}}, {}, {});assert.throws(()=>ops.respond_collection_dialog(dialogAttempt().parameters),/COLLECTION_DIALOG_CONTROLLER_UNAVAILABLE/);assert.equal(reads,0);});

for(const oldModIds of [[],['same','same'],['ok',null],'old-a',Array(10001).fill('old')])test('dialog receipt rejects malformed oldModIds '+JSON.stringify(oldModIds).slice(0,60),()=>{const a=dialogAttempt(),c=dialogCompletion(a);c.oldModIds=oldModIds;assert.equal(R.validCompletion(c,a),false);});
test('dialog receipt rejects obsolete singular oldModId claim',()=>{const a=dialogAttempt(),c=dialogCompletion(a);c.oldModId='old-a';assert.equal(R.validCompletion(c,a),false);});

test('dialog output-only native metadata permits reviewed512length without changing caller input IDs',()=>{const a=dialogAttempt(),c=dialogCompletion(a);c.oldModIds=['x'.repeat(512)];c.sessionId='s'.repeat(512);assert.equal(R.validCompletion(c,a),true);c.oldModIds=['x'.repeat(513)];assert.equal(R.validCompletion(c,a),false);});

function promptAttempt(){const a=attempt();a.operation='advance_collection_update_prompt';for(const key of ['modId','archiveId','revisionId'])delete a.parameters[key];Object.assign(a.parameters,{oldModId:'old-collection',collectionSlug:'collection-slug',action:'download_update'});return a;}
function promptCompletion(a){return {protocol:a.protocol,receiptVersion:2,requestId:a.requestId,operation:a.operation,gameId:a.gameId,profileId:a.profileId,at:'2030-01-01T00:00:01.000Z',operationCompleted:true,diskDeploymentVerified:false,verificationRequired:R.VERIFICATION,...Object.fromEntries(['oldModId','collectionId','collectionSlug','revisionNumber','action'].map(k=>[k,a.parameters[k]])),nativePromptDismissalVerified:true,installationCompleted:false};}
test('update prompt strict additive receipt proves dismissal only',()=>{const a=promptAttempt();assert.equal(R.validAttempt(a),true);assert.equal(R.validCompletion(promptCompletion(a),a),true);});
for(const key of ['oldModId','collectionId','collectionSlug','revisionNumber','action'])test('update prompt receipt refuses mismatched '+key,()=>{const a=promptAttempt(),c=promptCompletion(a);c[key]=typeof c[key]==='number'?c[key]+1:'other';assert.equal(R.validCompletion(c,a),false);});
test('update prompt refuses inferred revision/archive and unrelated response fields',()=>{const a=promptAttempt();for(const key of ['revisionId','archiveId','modId','dialogId','oldModIds'])assert.equal(R.validParameters({...a.parameters,[key]:'inferred'},a.operation),false);for(const key of ['revisionId','archiveId','downloadId','nativeDialogDismissalVerified'])assert.equal(R.validCompletion({...promptCompletion(a),[key]:true},a),false);for(const key of ['nativePromptDismissalVerified','installationCompleted'])assert.equal(R.validCompletion({...promptCompletion(a),[key]:key==='installationCompleted'},a),false);});

test('update prompt rejects malformed slug at receipt boundary',()=>{const a=promptAttempt();for(const collectionSlug of ['','../slug','private url','a'.repeat(201)])assert.equal(R.validParameters({...a.parameters,collectionSlug},a.operation),false);});

test('private conflict refresh binds the exact manifest and a consistent native result', () => {
 const a=attempt(), trackedReviewSHA256='b'.repeat(64), manifestSHA256='c'.repeat(64), downloadId='tracked-root';
 a.operation='refresh_private_collection_conflicts';
 for(const key of ['archiveId','collectionId','revisionId','revisionNumber','action'])delete a.parameters[key];
 Object.assign(a.parameters,{trackedReviewSHA256,manifestSHA256,downloadId});
 const c={...a,at:'2030-01-01T00:00:01.000Z',operationCompleted:true,diskDeploymentVerified:false,
  verificationRequired:R.VERIFICATION,modId:a.parameters.modId,downloadId,trackedReviewSHA256,manifestSHA256,
  count:0,hasUnsolvedConflicts:false,recalculationVerified:true};
 delete c.parameters;
 assert.equal(R.validAttempt(a),true);
 assert.equal(R.validParameters({...a.parameters,manifestSHA256:'invalid'},a.operation),false);
 assert.equal(R.validCompletion(c,a),true);
 assert.equal(R.validCompletion({...c,count:1,hasUnsolvedConflicts:true},a),true);
 for(const change of [{manifestSHA256:'a'.repeat(64)},{count:1},{count:-1},{hasUnsolvedConflicts:true},
  {recalculationVerified:false},{diskDeploymentVerified:true},{downloadId:'other-root'}]){
  assert.equal(R.validCompletion({...c,...change},a),false);
 }
});

test('private Done carries the exact reuse review digest from attempt to terminal receipt', () => {
  const a = attempt();
  a.operation = 'finish_reviewed_private_collection';
  for (const key of ['archiveId','collectionId','revisionId','revisionNumber','action']) delete a.parameters[key];
  const root = {modId:a.parameters.modId, downloadId:'tracked-root', sessionId:'session-a',
    trackedReviewSHA256:'a'.repeat(64), reuseReviewSHA256:'b'.repeat(64)};
  Object.assign(a.parameters, root, {startRequestId:'start-request-a'});
  const c = {protocol:a.protocol, receiptVersion:a.receiptVersion, requestId:a.requestId, operation:a.operation,
    gameId:a.gameId, profileId:a.profileId, at:'2030-01-01T00:00:01.000Z', operationCompleted:true,
    diskDeploymentVerified:false, verificationRequired:R.VERIFICATION, ...root,
    transition:'finished', nativeTransitionVerified:true};
  assert.equal(R.validAttempt(a),true);
  assert.equal(R.validCompletion(c,a),true);
  assert.equal(R.validCompletion({...c,reuseReviewSHA256:'c'.repeat(64)},a),false);
  const {reuseReviewSHA256: omitted, ...legacyCompletion} = c;
  assert.equal(R.validCompletion(legacyCompletion,a),false);
  assert.equal(R.validParameters({...a.parameters,reuseReviewSHA256:a.parameters.trackedReviewSHA256},a.operation),false);
  assert.equal(R.validParameters(a.parameters,'pause_collection_install'),false);
  delete a.parameters.reuseReviewSHA256;
  assert.equal(R.validCompletion(legacyCompletion,a),true);
});

test('only consistent reconciliation records qualify as unused, complete or refused before effects',async()=>{
  const {unusedReceipt,completedReceipt,refusedBeforeEffect}=await import('./receipt-observation.mjs');
  const a=attempt(), {parameters,...identity}=a;
  const unused={protocol:a.protocol,attempt:null,completion:null,failure:null,interlock:null,
    receiptIssues:[],adapterTerminalReceiptObserved:false,incompleteCompletionObserved:false,terminalOperationVerified:false};
  const terminal={...unused,attempt:a,adapterTerminalReceiptObserved:true};
  const done={...terminal,terminalOperationVerified:true,completion:completion(a)};
  const failure={...identity,operationCompleted:false,errorCode:'TEST_REFUSAL',effectsMayHaveOccurred:false,inspectBeforeRetry:false};
  const refused={...terminal,failure};
  const classify=row=>[unusedReceipt(row),completedReceipt(row,a.operation),refusedBeforeEffect(row,a.operation)];
  const held=[false,false,false];
  assert.deepEqual(classify(unused),[true,false,false]);
  assert.deepEqual(classify(done),[false,true,false]);
  assert.deepEqual(classify(refused),[false,false,true]);
  assert.equal(completedReceipt(done,'deploy_mods'),false);
  assert.equal(refusedBeforeEffect(refused,'deploy_mods'),false);
  for(const record of [unused,done,refused]) {
    for(const key of Object.keys(record)) {
      const altered={...record};
      delete altered[key];
      assert.deepEqual(classify(altered),held,key);
    }
    for(const change of [{interlock:a},{receiptIssues:['INVALID_RECEIPT']},{incompleteCompletionObserved:true}])
      assert.deepEqual(classify({...record,...change}),held);
  }
  for(const row of [null,undefined,terminal,{...done,failure},{...refused,completion:done.completion},
    {...refused,failure:{...failure,effectsMayHaveOccurred:true,inspectBeforeRetry:true}},
    {...done,attempt:{...a,parameters:{...parameters,requestId:'another_id'}}}])
    assert.deepEqual(classify(row),held);
});
