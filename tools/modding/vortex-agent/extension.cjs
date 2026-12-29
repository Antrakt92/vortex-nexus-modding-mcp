'use strict';
const http = require('node:http');
const { isDeepStrictEqual } = require('node:util');
const { McpServer } = require('@modelcontextprotocol/server');
const { NodeStreamableHTTPServerTransport, localhostHostValidation, localhostOriginValidation } = require('@modelcontextprotocol/node');
const { z } = require('zod');
const { actions, selectors, util, log } = require('@nexusmods/vortex-api');
const control = require('./vortexControl');
const { archive, context, createOperations, safe } = require('./guard.cjs');
const { getCollectionWizardController } = require('./collection-wizard-controller.cjs');
const { createWizardHostAdmission } = require('./collection-wizard-host.cjs');
const { dismissIncompletePrivateCollection } = require('./private-collection-incomplete.cjs');
const { pauseCollectionInstall } = require('./private-collection-pause.cjs');
const {readDeploymentAutomation,setDeploymentAutomation} = require('./deployment-automation.cjs');
const {cloneActiveCyberpunkProfile,readProfileCloneReadiness,cloneName} = require('./profile-clone.cjs');
const { createPrivateCollectionRetirement } = require('./private-collection-retirement.cjs');
const { createPrivateCollectionStage } = require('./private-collection-stage.cjs');
const { createPrivateCollectionStart, preparePrivateCollectionActivation, privateFinishControl, matchesPrivateOrigin,
  finishPrivateCollection, readPrivateCollectionPatchTargets, provePrivateVariantMigration, readReleaseWithPrivateRoots } = require('./private-collection-activation.cjs');
const { createPrivateCollectionVoteGuard } = require('./private-collection-vote.cjs');
const { createConflictRefreshWitness } = require('./conflict-refresh-witness.cjs');
const { refreshPrivateCollectionConflicts } = require('./conflict-refresh.cjs');
const {LOCAL_DOWNLOAD,readCollectionReleaseState} = require('./collection-release-state.cjs');
const {readNativeInstallSpecs} = require('./native-install-specs.cjs');
const {reviewedAfterRule} = require('./reviewed-after.cjs');
const {rebindPrivateCollectionOrdering} = require('./private-order-rebind.cjs');
const { proveTrackedDownloads } = require('./collection-wizard-tracked.cjs');
const { createCollectionDialogController } = require('./collection-dialog-controller.cjs');
const { getCollectionUpdatePromptController } = require('./collection-update-prompt.cjs');
const dialogControllers = new WeakMap();
const privateDialogs = new WeakMap();
const privateDialogEpochs = new WeakMap();
const privateStarts = new WeakMap();
const privateBindings = new WeakMap();
const conflictWitnesses = new WeakMap();
function initializePrivateCollectionActivation(context) {
  const witness = createConflictRefreshWitness(context);
  if (witness) conflictWitnesses.set(context.api, witness);
  const voteGuard = createPrivateCollectionVoteGuard(context);
  if (voteGuard) privateStarts.set(context.api, createPrivateCollectionStart(context.api, selectors, voteGuard, { util }));
}
function collectionControllers(api) {
  const wizard = getCollectionWizardController(api, { selectors, util });
  if (!dialogControllers.has(api)) dialogControllers.set(api, createCollectionDialogController(api, { selectors, util, getBinding: () => wizard.dialogBinding() }));
  const lazyPrivateAdmission = () => {
    let admission;
    const invoke = () => (admission ??= createWizardHostAdmission(api,util,{requiredBundledWizard:true}))();
    invoke.revalidate = proof => {
      if (!admission) throw Error('COLLECTION_DIALOG_PRIVATE_ADMISSION_UNAVAILABLE');
      return admission.revalidate(proof);
    };
    return invoke;
  };
  if (!privateDialogs.has(api)) privateDialogs.set(api,createCollectionDialogController(api, {
    selectors,util,
    admit:lazyPrivateAdmission(),
    admitRead:lazyPrivateAdmission(),
    getBinding() {
      const observed = privateDialogEpochs.get(api), state = api.getState();
      const active = state.session?.collections?.activeSession;
      if (!observed || typeof active?.sessionId !== 'string'
        || !observed.matchesActiveSession(active) || !matchesPrivateOrigin(state,selectors,observed.args))
        throw Error('COLLECTION_DIALOG_PRIVATE_START_EPOCH_UNAVAILABLE');
      const {gameId,profileId,modId,downloadId,requestId,trackedReviewSHA256} = observed.args;
      return {gameId,profileId,modId,archiveId:downloadId,startRequestId:requestId,trackedReviewSHA256,
        sessionId:active.sessionId,epochReady:true,invalidated:false};
    },
    authorizePrivateTarget(binding,target,rawMember) {
      const active = privateBindings.get(api);
      if (!active?.committed || active.requestId !== binding.startRequestId || active.sessionId !== binding.sessionId)
        throw Error('COLLECTION_DIALOG_PRIVATE_START_NOT_COMMITTED');
      const tag = target.memberKey.startsWith('requires_') ? target.memberKey.slice('requires_'.length) : '';
      const planned = active.plan.bindings.find(row => row.tag === tag);
      const rule = active.plan.rules.get(tag);
      if (!planned || planned.modId !== target.nexusModId || planned.fileId !== target.nexusFileId
        || planned.downloadId !== target.downloadId || !rule
        || !isDeepStrictEqual(JSON.parse(JSON.stringify(rawMember.rule)),rule))
        throw Error('COLLECTION_DIALOG_PRIVATE_MEMBER_UNREVIEWED');
      if (!isDeepStrictEqual(api.getState().persistent?.mods?.[binding.gameId]?.[binding.modId]?.rules,active.prepared.rules))
        throw Error('COLLECTION_DIALOG_PRIVATE_RULES_CHANGED');
      active.prepared.verifyFiles();
      active.plan.revalidateMember(tag);
    },
  }));
  const updatePrompt = getCollectionUpdatePromptController(api, { selectors, util });
  return { wizard, dialog: dialogControllers.get(api), privateDialog:privateDialogs.get(api), updatePrompt };
}
const { inventoryPage, dialogs, conflicts, externalChanges, listDownloads, listMods, collectionHealth, unresolvedConflicts, waitForCollectionActivity, diagnoseCollectionInstall } = require('./inspection.cjs');
const { readModLifecycle } = require('./lifecycle-inspection.cjs');
const {readDownloadRetirementReadiness,MAX_RETIREMENT_PATH_LENGTH} = require('./download-retirement-readiness.cjs');
const {cleanupInventory,cleanupBatch}=require('./cleanup-batch.cjs');
const {retireDownload} = require('./download-retirement.cjs');
const retirementWindows = require('./download-retirement-windows.cjs');
const { readModRecordFingerprints } = require('./mod-record-fingerprints.cjs');
const { assessInstalledCandidates, LIMITS: ASSESSMENT_LIMITS } = require('./installed-candidate-assessment.cjs');
const { readNativePreflight, readNativeHostActivity } = require('./native-preflight.cjs');
const { catalogFromDisk, INVENTORY_STATES } = require('./download-identity.cjs');
const ingress = require('./http-ingress.cjs');
const { VERIFICATION, OPERATION_NAMES, TRACKED_ARCHIVES } = require('./receipts.cjs');
const credential = require('./credential.cjs');
const { publicErrorCode } = require('./serialization.cjs');
const { localInstallAdmission } = require('./local-install-binding.cjs');
const { validInstallDiagnostics, PHASES, STATES, REASONS, WAITS, METRICS } = require('./install-diagnostics.cjs');
function register(server, api, options = {}) {
  const { wizard, dialog, privateDialog, updatePrompt } = collectionControllers(api);
  const credentials = options.credentials || [];
  const catalog = catalogFromDisk(util);
  const admitLocalInstallHost = localInstallAdmission(api, util, options.localInstallHostBinding);
  const retirementAdmission=()=>createWizardHostAdmission(api,util,{requiredBundledWizard:true});
  const operations = createOperations(api, actions, selectors, { util, credentials, catalog, wizard, dialog, privateDialog, updatePrompt,
    switchAdmission:()=>createWizardHostAdmission(api,util,{requiredBundledWizard:true,switchCache:true}),
    setDeploymentAutomation:(args,effect,verify)=>setDeploymentAutomation(api,actions,selectors,util,args,
      createWizardHostAdmission(api,util,{requiredBundledWizard:true}),effect,verify),
    reviewedAfterRule:(args,original,effect,verify)=>reviewedAfterRule(api,actions,selectors,util,args,original,
      createWizardHostAdmission(api,util,{requiredBundledWizard:true}),effect,verify),
    rebindPrivateCollectionOrdering:(args,effect,verify)=>rebindPrivateCollectionOrdering(api,actions,selectors,util,args,
      createWizardHostAdmission(api,util,{requiredBundledWizard:true}),effect,verify),
    cloneActiveProfile: (args,effect,verify) => cloneActiveCyberpunkProfile(api,actions,selectors,util,args,
      createWizardHostAdmission(api,util,{requiredBundledWizard:true}),effect,verify),
    retireLocalDev:(args,effect,verify,signal)=>require('./dev-retirement.cjs').retireLocalDev(
      api,selectors,util,args,retirementAdmission(),effect,verify,signal),
    retireDownload:(args,effect,verify,receiptDir,signal)=>retireDownload(api,selectors,util,args,catalog,
      retirementAdmission(),retirementWindows,receiptDir,effect,verify,{signal}),
    privateCollectionRetire: (...args) => createPrivateCollectionRetirement(api, selectors, util,
      createWizardHostAdmission(api, util, { requiredBundledWizard: true }))(...args),
    privateCollectionStage: (...args) => createPrivateCollectionStage(api,
      createWizardHostAdmission(api, util, { requiredBundledWizard: true }), undefined,
      input => readCollectionReleaseState(api, selectors, input),
      (input, downloadId) => privateStarts.get(api)?.observeStage(input, downloadId))(...args),
    privateCollectionStart: async (args, effect, beforeCompletion, proveArchive, onRelease) => {
      const start = privateStarts.get(api);
      if (!start) throw Error('COLLECTION_WIZARD_PRIVATE_CONTROLLER_UNAVAILABLE');
      start.assertAvailable(args);
      const admit = createWizardHostAdmission(api, util, { requiredBundledWizard: true });
      const prepared = await preparePrivateCollectionActivation(api, selectors, args, admit, proveArchive, undefined, util);
      const { rules } = prepared;
      const byTag = new Map(rules.map(rule => [rule.reference.tag, JSON.parse(JSON.stringify(rule))]));
      const originals = await proveTrackedDownloads({ rules, readState: () => api.getState(), selectors, util,
        pins: prepared.targets, proveArchive });
      prepared.variantMigration = await provePrivateVariantMigration(api,args,prepared,originals.bindings,util);
      const verify = prepared.validate;
      prepared.validate = () => { verify(); originals.revalidate(); prepared.variantMigration?.verifyBefore(); };
      const epoch = {args,matchesActiveSession: active => start.matchesActiveSession(args.requestId,active.sessionId,active)};
      privateDialogEpochs.set(api,epoch);
      let result;
      try { result = await start(args, prepared, effect, beforeCompletion, onRelease); }
      catch (error) { if (privateDialogEpochs.get(api) === epoch) privateDialogEpochs.delete(api); throw error; }
      privateBindings.set(api, { ...args, ...result, prepared, committed: false,
        matchesActiveSession: active => start.matchesActiveSession(args.requestId, result.sessionId, active),
        postprocessVerified: () => start.hasPostprocessWitness(args.requestId, result.sessionId),
        doneControlReady: () => Boolean(privateFinishControl(api, util, args).button),
        plan: { ...originals, rules: byTag, augmentedRules: byTag, patches: prepared.review.patches } });
      return result;
    },
    privateCollectionStartCommitted: args => {
      const binding = privateBindings.get(api);
      if (binding?.requestId === args.requestId) binding.committed = true;
    },
    privateCollectionFinish: (args, effect, beforeCompletion, onRelease) => {
      const binding = privateBindings.get(api);
      if (!binding?.committed || binding.requestId !== args.startRequestId)
        throw Error('COLLECTION_WIZARD_PRIVATE_FINISH_START_BINDING_REQUIRED');
      return finishPrivateCollection(api, selectors, util, args, binding, effect, beforeCompletion, onRelease);
    },
    privateCollectionFinishCommitted: () => {privateBindings.delete(api);privateDialogEpochs.delete(api);},
    privateCollectionPause: (args, effect, beforeCompletion, onRelease) =>
      pauseCollectionInstall(api, selectors, util, args, privateBindings.get(api), effect, beforeCompletion, onRelease),
    privateCollectionDismissIncomplete: (args, effect, beforeCompletion, onRelease) =>
      dismissIncompletePrivateCollection(api, selectors, util, args, privateBindings.get(api), effect, beforeCompletion, onRelease),
    privateCollectionEndCommitted: args => {
      if (privateBindings.get(api)?.requestId === args.startRequestId) {
        privateBindings.delete(api);privateDialogEpochs.delete(api);
      }
    },
    refreshPrivateCollectionConflicts: (args, effect, beforeCompletion, onRelease) =>
      refreshPrivateCollectionConflicts(api, selectors, args,
        createWizardHostAdmission(api, util, { requiredBundledWizard: true }),
        conflictWitnesses.get(api), effect, beforeCompletion, onRelease),
    admitLocalInstallHost: admitLocalInstallHost });
  const id = z.string().min(1).max(200);
  const read = { gameId: id.optional(), limit: z.number().int().min(1).max(500).default(100) };
  const contextPins = { gameId: id, profileId: id, gamePath: id, stagingPath: id, downloadPath: id,
    filesystemIds: z.strictObject({ gamePath: id, stagingPath: id, downloadPath: id }) };
  const write = { ...contextPins, requestId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/) };
  const pins = { size: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) };
  const milliseconds = z.number().int().nonnegative();
  const diagnosticsSchema = z.strictObject({ schema:z.literal('install-diagnostics/1'),
    phase:z.enum(PHASES),state:z.enum(STATES),reason:z.enum(REASONS),waitReason:z.enum(WAITS),
    elapsedMs:milliseconds,budgetMs:milliseconds,remainingMs:milliseconds,
    effectsMayHaveOccurred:z.boolean(),nativeMayContinue:z.boolean(),
    phaseTimes:z.record(z.enum(PHASES),milliseconds),
    metrics:z.record(z.enum(METRICS),z.strictObject({calls:milliseconds,totalMs:milliseconds})) });
  const statusFields = { protocol: z.literal('vortex-agent/1'), requestId: id,
    operation: z.enum(OPERATION_NAMES),
    operationCompleted: z.literal(true), diskDeploymentVerified: z.literal(false), verificationRequired: z.literal(VERIFICATION),
    modId: id.optional(), installedRecordVerified: z.boolean().optional(), enabled: z.boolean().optional(),
    modIds: z.array(id).optional(), enabledFlagsVerified: z.boolean().optional(), deploymentPromiseResolved: z.boolean().optional(),
    downloadId: z.string().min(1).max(512).optional(), reused: z.boolean().optional(), archiveSha256Verified: z.boolean().optional(),
    size: z.number().int().positive().optional(), autoInstall: z.literal(false).optional(), archiveCRCVerified: z.literal(false).optional(),
    payloadFilesVerified: z.number().int().positive().optional(),documentFiles:z.number().int().min(0).max(8).optional(),
    started: z.literal(true).optional(), rejectedUnaddressableVote: z.literal(true).optional(),
    requiredCount: z.number().int().min(1).max(512).optional(),
    archiveId: id.optional(), collectionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    revisionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    revisionNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    action: z.enum(['install_now', 'done', 'finish_without_optionals', 'update_current_profile', 'download_update', 'cancel', 'ignore_dependencies']).optional(), transition: z.enum(['started', 'finished']).optional(),
    nativeTransitionVerified: z.literal(true).optional(),
    trackedReviewSHA256: pins.sha256.optional(), reuseReviewSHA256: pins.sha256.optional(),
    expectedRootSHA256: pins.sha256.optional(), keeperSHA256: pins.sha256.optional(),
    rootRemoved: z.literal(true).optional(), rootArchiveRemoved: z.boolean().optional(),
    memberModsPreserved: z.literal(true).optional(), memberDownloadsPreserved: z.literal(true).optional(),
    profilesPreserved: z.literal(true).optional(), settingsPreserved: z.literal(true).optional(),
    deploymentManifestPreserved: z.literal(true).optional(),
    archiveRecycled:z.literal(true).optional(),downloadRecordRemoved:z.literal(true).optional(),
    recycleProofSHA256:pins.sha256.optional(),
    previousEnabled:z.boolean().optional(),globalSetting:z.literal(true).optional(),
    clonedProfileId:z.string().regex(/^mcp-[a-f0-9]{24}$/).optional(),cloneName:z.string().regex(cloneName).optional(),
    profileFileCount:z.number().int().min(0).max(2048).optional(),profileFilesSHA256:pins.sha256.optional(),
    modStateSHA256:pins.sha256.optional(),profileActivated:z.literal(false).optional(),
    startRequestId: id.optional(), stageRequestId: id.optional(),
    paused: z.literal(true).optional(), nativeSessionRetained: z.literal(true).optional(),
    protectedStatePreserved: z.literal(true).optional(),
    pauseCountBefore: z.number().int().nonnegative().optional(), pauseCountAfter: z.number().int().positive().optional(),
    manifestSHA256: pins.sha256.optional(), count: z.number().int().nonnegative().optional(),
    reviewSHA256:pins.sha256.optional(),addedCount:z.literal(1).optional(),
    ruleOwnerId:z.string().min(1).max(512).optional(), replacedCount:z.number().int().min(2).max(3).optional(),
    previousRulesSHA256:pins.sha256.optional(), rulesSHA256:pins.sha256.optional(),
    hasUnsolvedConflicts: z.boolean().optional(), recalculationVerified: z.literal(true).optional(),
    gameId: id.optional(), profileId: id.optional(), dialogId: id.optional(), sessionId: z.string().min(1).max(512).optional(),
    memberKey: z.string().min(1).max(512).optional(), oldModIds: z.array(z.string().min(1).max(512)).min(1).max(100).optional(), nativeDialogDismissalVerified: z.literal(true).optional(), installationCompleted: z.literal(false).optional(),
    oldModId: id.optional(), collectionSlug: id.optional(), nativePromptDismissalVerified: z.literal(true).optional(),
    schema: z.literal('native-dialog-response/1').optional(),
    status: z.literal('complete').optional(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    nexusModId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    nexusFileId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    remember: z.literal(false).optional(), abortOnly: z.boolean().optional(),
    callbackOriginVerified: z.literal(false).optional(), targetArchiveIdentityVerified: z.literal(false).optional(),
    dialogDismissalOnly: z.literal(true).optional(),
    installDiagnostics: diagnosticsSchema.optional(),
  };
  const status = z.strictObject(statusFields);
  const flagStatus = z.strictObject({...statusFields,previousStateSHA256:pins.sha256.optional(),stateSHA256:pins.sha256.optional()});
  const trackedStatus = z.strictObject({...statusFields, stateSHA256:pins.sha256.optional(),
    archiveGenerationSHA256:pins.sha256.optional()});
  const pauseStatus = z.strictObject({ ...statusFields, deploymentManifestPreserved:z.boolean(),
    earlyPause:z.literal(true).optional(), nativePostprocessObserved:z.boolean().optional(),
    nativePostprocessDeferred:z.literal(true).optional(),
    nativeToolDiscoveryTimestampRefreshed:z.boolean().optional() });
  const incompleteStatus = z.strictObject({ ...statusFields, dismissedIncomplete:z.literal(true),
    followupDismissed:z.boolean(), failedCount:z.number().int().positive().max(32) });
  const add = (name, fields, fn, writes = false, description) => server.registerTool(name, {
    description: description ?? (writes ? 'Guarded active-context mutation; unique requestId and live path pins required. Result is NOT disk deployment proof.' : 'Curated read-only Vortex inspection.'),
    inputSchema: z.strictObject(fields), annotations: { readOnlyHint: !writes, destructiveHint: writes },
    ...(writes ? { outputSchema: name==='apply_cleanup_batch' ? z.strictObject({
        status:z.enum(['held','completed']),results:z.array(z.strictObject({requestId:id,downloadId:id,
          status:z.enum(['unstarted','reviewed','uncertain','verified','previously_verified'])})),
        stoppedAt:z.number().int().nonnegative().optional(),code:id.optional()})
      : name === 'pause_collection_install' ? pauseStatus
      : name === 'dismiss_incomplete_private_collection' ? incompleteStatus
      : name==='set_mods_enabled' ? flagStatus
      : TRACKED_ARCHIVES.some(route=>route.install===name) ? trackedStatus : status } : {}),
  }, async (args, extra) => {
    const release = ingress.acquire('tool');
    if (!release) return { isError: true, content: [{ type: 'text', text: '{"error":"TOOL_CONCURRENCY_LIMIT"}' }] };
    try {
      const response = await fn(args, options.requestSignal ?? extra?.signal);
      const result = safe(response, api, name, credentials);
      if(name==='read_installed_switch_plan' && JSON.stringify(result)!==JSON.stringify(response))
        throw Error('OWNER_SWITCH_PLAN_NOT_CURATED');
      if (name==='read_tracked_nexus_batch_plan' && JSON.stringify(result)!==JSON.stringify(response))
        throw Error('TRACKED_BATCH_PLAN_NOT_CURATED');
      if (['read_collection_release_state','read_private_collection_install_specs'].includes(name)
        && JSON.stringify(result) !== JSON.stringify(response))
        throw Error('COLLECTION_RELEASE_STATE_NOT_CURATED');
      let text=JSON.stringify(result);
      if(name==='read_inventory_page'){
        // The MCP envelope encodes text a second time. Measure curated rows,
        // never the private unredacted input. No new read or cursor reset.
        const limit=8*1024*1024-16384;
        if(Buffer.byteLength(JSON.stringify(text))>limit){
          if(result.pageSize!==2000)throw Error('INSPECTION_RESPONSE_TOO_LARGE');
          text=JSON.stringify({...result,pageSize:500,rows:result.rows.slice(0,500)});
          if(Buffer.byteLength(JSON.stringify(text))>limit)throw Error('INSPECTION_RESPONSE_TOO_LARGE');
        }
      }
      return { content: [{ type: 'text', text }], ...(writes ? { structuredContent: result } : {}) };
    }
    catch (error) { return { isError: true, content: [{ type: 'text', text: JSON.stringify({
      error: publicErrorCode(error, api, credentials), action: 'Re-read health/context, inspect external receipts and Vortex UI/log privately. Never blindly retry a mutation.',
      ...(name === 'install_local_archive' && validInstallDiagnostics(error?.installDiagnostics)
        ? {installDiagnostics:safe(error.installDiagnostics,api,'install_diagnostics',credentials)} : {}),
    }) }] }; }
    finally { release(); }
  });
  add('health', {}, () => {
    const version = api.getState()?.app?.appVersion;
    return {...operations.health(), inventoryPageVersion:1, inventoryMaxPageSize:2000, privateRootCheckVersion:1,
      rendererAppVersion:typeof version === 'string' && /^\d{1,4}(?:\.\d{1,6}){2,3}$/.test(version) ? version : null};
  }, false, 'rendererAppVersion reports the running renderer state. targetVortexVersion is a legacy compatibility pin. installSupported describes the disabled install_download route. Use read_local_install_readiness for local ZIPs, read_tracked_nexus_zip_plan or read_tracked_nexus_rar5_plan for new Nexus archives and read_native_preflight for host evidence.');
  add('read_inventory_page', {gameId:id, kind:z.enum(['list_mods','list_downloads']),
    offset:z.number().int().min(0).max(9999), generationSHA256:pins.sha256.optional(), pageSize:z.literal(2000).optional()},
    a => inventoryPage(api,selectors,util,a,catalog), false,
    'Default 500 rows. For pageSize 2000, switch to default for all remaining pages if the response reports 500. Start at 0, advance by returned rows and keep generationSHA256. Discard the whole list on drift.');
  add('read_local_install_readiness', {}, async () => {
    const proof = await admitLocalInstallHost();
    return { localArchiveInstallSupported: true, sourceAdmissionVerified: true, hostVersion: proof.hostVersion,
      reviewedDynamicExtensions: proof.dynamicExtensions, nativeEffects: false,
      scope: 'New own-local noninteractive Cyberpunk ZIP only; no replacement, Nexus updates or automatic deploy.' };
  }, false, 'Check the actual official Vortex package and loaded extension source pins for install_local_archive, without installation or account changes. Unknown source/version refuses. This does not validate a package or authorize a write.');
  add('read_native_preflight', {}, () => readNativePreflight(api, selectors, util,
    options.nativePreflightWindow === undefined ? {} : {getWindow: options.nativePreflightWindow}), false,
    'Read native deployment targets, app version, updater, staging-tag metadata and bounded extension removal queue/loaded IDs. Incomplete extension data is unknown, never an empty queue. No installation, source admission, shutdown permission or native effects.');
  add('read_native_host_activity', {gameId:id,profileId:id}, args => readNativeHostActivity(api,selectors,util,args), false,
    'Read counts of tracked running tools, mod activity and deployment/purge from one active profile snapshot, plus native temp folder identity. Unavailable activity is unknown. This is not a shutdown permit or proof against concurrent work.');
  add('reconcile_operation', { requestId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/) }, operations.reconcile_operation);
  add('list_profiles', { gameId: id.optional() }, a => control.listProfiles(api, a.gameId));
  add('list_mods', { ...read, enabledOnly: z.boolean().optional(), nameFilter: id.optional() }, a => listMods(api, selectors, util, a));
  add('list_downloads', { ...read, states: z.array(id).max(10).default([...INVENTORY_STATES]) }, a => listDownloads(api, selectors, a, catalog));
  const retirementTarget={gameId:z.literal('cyberpunk2077'),downloadId:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    nexusModId:z.number().int().positive(),nexusFileId:z.number().int().positive()};
  add('read_download_retirement_readiness',{...retirementTarget,profileId:id},
    async (args,signal)=>{
      const admitRetirementHost=retirementAdmission();
      const admission=await admitRetirementHost();
      const result=await readDownloadRetirementReadiness(api,selectors,util,args,catalog,signal);
      admitRetirementHost.revalidate(admission);
      return {...result,nativeRemovalSupported:process.platform==='win32' && process.arch==='x64'
        && ['2.11.0','2.12.0'].includes(admission.hostVersion) && admission.nativeProfileWitness!==true};
    },false,
    'Read the exact finished single-game Nexus download, check registered consumers and hash its archive. Returns the exact archive path, identity pins and the maximum requestId length that fits the Windows retained path. Results describe this observation only.');
  const retirementPath=z.string().min(1).max(MAX_RETIREMENT_PATH_LENGTH);
  add('read_tracked_nexus_original',{...contextPins,...retirementTarget,...pins,
    size:pins.size.max(16 * 1024 ** 3),requireUnclaimed:z.literal(true).optional()},operations.read_tracked_nexus_original,false,
    'Verify the exact finished Cyberpunk Nexus download against caller-supplied size and SHA-256. Checks ZIP, 7z or RAR header and tracked identity without extraction, payload proof or installation permission. Set requireUnclaimed to reject an archive ID or MD5 already used by any game.');
  const trackedPins={...retirementTarget,...pins,size:pins.size.max(64*1024**2)};
  const trackedRead={...contextPins,...trackedPins};
  const trackedWrite={...write,...trackedPins,modId:id,reviewSHA256:pins.sha256};
  const {gameId:trackedGame,...sourcePins}=trackedPins;
  add('read_tracked_nexus_batch_plan',{
    context:z.strictObject({...contextPins,gameId:trackedGame}),
    sources:z.array(z.strictObject({...sourcePins,operation:z.enum(TRACKED_ARCHIVES.map(route=>route.install)),
      requestId:write.requestId})).min(2).max(8)
  },operations.read_tracked_nexus_batch_plan,false,
    'Review 2–8 new tracked Cyberpunk ZIP or RAR5 downloads together. Returns a version 2 plan for preflight_mod_plan and run_mod_plan. This read does not install, enable or deploy.');
  for(const {format,plan,install} of TRACKED_ARCHIVES){
    add(plan,trackedRead,operations[plan],false,
      'Review a new finished Cyberpunk Nexus '+format+' on stock 2.12.0. Checks all games, previous owners, file conflicts and every member. Root documents stay in the archive. Returns modId and reviewSHA256 for a separate authorized disabled install.');
    add(install,trackedWrite,operations[install],true,
      'Install a new '+format+' original by downloadId using the exact '+plan+', disabled. No import, replacement, enable or deploy. On interruption call reconcile_operation with the same requestId. Never replay.');
  }
  add('read_tracked_nexus_install_readiness', { ...contextPins, ...retirementTarget, ...pins,
    size: pins.size.max(64 * 1024 ** 2) }, operations.read_tracked_nexus_install_readiness, false,
    'Check one pinned tracked Cyberpunk ZIP or exact Jinguji RAR5 (8318/139622), stock host and previous providers across profiles. A ZIP with a root ReadMe.txt includes that file in the verified count. Use read_tracked_nexus_zip_plan for new ZIP installs. Use read_tracked_nexus_rar5_plan for new RAR5 installs. This older RAR5 check requires the maintained bridge and two verified members. No installation or replacement permission.');
  add('retire_download',{...write,...retirementTarget,...pins,archivePath:retirementPath,downloadPath:retirementPath,
    archiveGenerationSHA256:pins.sha256,manifestSHA256:pins.sha256},operations.retire_download,true,
    'Retire exactly one reviewed Nexus download through the stock watcher and Windows Recycle Bin. Requires fresh readiness pins. On any failure reconcile the original request; no removal replay.');
  const devFields={...write,gameId:trackedGame,modId:id,downloadId:retirementTarget.downloadId,...pins,
    manifestSHA256:pins.sha256,reviewSHA256:pins.sha256,keepArchive:z.literal(true),confirmedObsolete:z.literal(true),
    additional:z.array(z.strictObject({modId:id,downloadId:retirementTarget.downloadId,...pins,reviewSHA256:pins.sha256})).min(1).max(7).optional()};
  add('retire_local_dev',devFields,
    operations.retire_local_dev,true,
    'Permanently remove 1-8 reviewed disabled local DEV installations on stock 2.12.0. Keep all ZIPs. A partial failure requires inspection of every member. Requires obsolete build confirmation, mod record hash, manifest hash and automatic deployment off. Reconcile by requestId after interruption. Never repeat removal.');
  add('read_cleanup_inventory',{gameId:trackedGame,profileId:id,devReview:z.strictObject(devFields).optional()},
    (args,signal)=>{
      if(!args.devReview)return cleanupInventory(api,selectors,util,args);
      if(args.devReview.gameId!==args.gameId || args.devReview.profileId!==args.profileId)throw Error('DEV_RETIRE_CONTEXT');
      return require('./dev-retirement.cjs').inspectLocalDev(api,selectors,util,args.devReview,retirementAdmission(),signal);
    },false,
    'Inspect Cyberpunk owners, profiles, possible rollbacks, dependencies and duplicate hints. With devReview, verify one complete DEV group including ZIPs, staging trees and manifest without removing anything.');
  const cleanupFields={
    context:z.strictObject({...contextPins,gameId:trackedGame,downloadPath:retirementPath,manifestSHA256:pins.sha256}),
    targets:z.array(z.strictObject({...sourcePins,requestId:write.requestId,archivePath:retirementPath,
      archiveGenerationSHA256:pins.sha256})).min(1).max(32)
  };
  const batch=(args,signal,apply)=>cleanupBatch({api,selectors,util,catalog,ops:operations,
    admit:retirementAdmission()},args,signal,apply);
  add('read_cleanup_batch',cleanupFields,(args,signal)=>batch(args,signal,false),false,
    'Check 1–32 exact unused Nexus downloads on stock 2.12 before recycling. Use read_download_retirement_readiness for each file. Exclude external build inputs and rollback archives before review.');
  add('apply_cleanup_batch',{...cleanupFields,reviewSHA256:pins.sha256,
    externalInputsAndRollbackExcluded:z.literal(true)},(args,signal)=>batch(args,signal,true),true,
    'Recycle only the reviewed free archives. Requires explicit external input and rollback review. Keep the list and request IDs. Resume with identical arguments only. A held report stops the batch.');
  add('list_mod_rules', { gameId: id.optional(), modId: id }, a => control.listModRules(api, a.modId, a.gameId));
  add('find_mod_dependents', { gameId: id.optional(), modId: id }, a => control.findModDependents(api, a.modId, a.gameId), false,
    'Find mod rules that explicitly refer to this mod ID or ID hint. Before changing an installed mod, use read_mod_lifecycle for native requires matches including collection file and tag references, usage in other profiles, and archive references.');
  add('read_mod_lifecycle', { gameId: id.optional(), expectedStateSHA256:pins.sha256.optional(), modIds: z.array(id).min(1).max(20) },
    a => readModLifecycle(api, selectors, util, a), false,
    'Optionally pin the SHA256 of JSON.stringify(read_collection_release_state) on Cyberpunk. Before preparing installation, update or removal helpers, inspect 1–20 exact installed mod IDs in one bounded state read: usage in every game profile including pending removal, native requires matches including collection file references, and archive references across games. No filesystem scan or mutation. Missing native matcher or exceeded limits fails closed. Metadata only; never authorizes installation/removal or proves deployed bytes.');
  add('read_mod_record_fingerprints', {gameId:id,profileId:id,modIds:z.array(id).min(1).max(20),
    ruleOrderBaselines:z.array(z.strictObject({modId:id,
      ruleElementDigests:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(4096)})).max(20).optional()},
    a=>readModRecordFingerprints(api,selectors,a),false,
    'Read exact hashes for 1–20 installed native mod metadata records, hashed field keys/values and ordered/multiset rule fingerprints. No raw metadata values, files, mutation or compatibility claim. A rules-permutation fingerprint preserves every other record field; compare it to an independently retained baseline.');
  add('assess_installed_candidates', {gameId:id,profileId:id,collectionModId:id,
    expectedRevisionId:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    comparisons:z.array(z.strictObject({oldModId:id,candidateModId:id,
      ruleId:z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/).optional()})).min(1).max(ASSESSMENT_LIMITS.comparisons)},
    a => assessInstalledCandidates(api,selectors,util,a), false,
    'Assess up to 20 exact installed old/candidate pairs against an installed collection and incoming requires rules using native identity AND recorded installation-spec matching. Reports conflicts, uncertainty, all-profile usage and opaque fingerprints. No raw rules, filesystem scan, download or mutation. A compatible recorded variant is NOT migration readiness, payload/deployment proof or permission to switch/replace/remove; effectsAllowed and migrationReady remain false.');
  add('list_file_conflicts', { ...read, nameFilter: id.optional() }, a => conflicts(api, selectors, a));
  add('list_known_mod_conflicts', { gameId: id.optional() }, a => control.listKnownModConflicts(api, a.gameId), false,
    'List conflict rules recorded on enabled mods. Target enabled status uses an explicit ID or ID hint. Use list_unsolved_conflicts for the recorded unresolved file pairs in the active profile.');
  add('list_unsolved_conflicts', {}, () => unresolvedConflicts(api, selectors, util));
  add('read_collection_health', {}, () => collectionHealth(api, selectors));
  add('read_collection_release_state', {gameId:z.literal('cyberpunk2077'), profileId:id,
    includePrivateRoots:z.literal(true).optional(),
    localDownloadIds:z.array(z.string().regex(LOCAL_DOWNLOAD.id)).min(1).max(LOCAL_DOWNLOAD.limit).optional()},
    args => args.includePrivateRoots ? readReleaseWithPrivateRoots(api, selectors, args)
      : readCollectionReleaseState(api, selectors, args), false,
    'Read the active Cyberpunk profile, flags, record digests and stored ordering metadata in one state read. Set includePrivateRoots to check the archive and path of each enabled private root in that same read. Optionally add field and remainder fingerprints for 1–32 unique installed own-local ZIP download IDs. No raw metadata, game files, conflict rescan or native effects. Pair with independent disk evidence.');
  add('read_private_collection_install_specs', {gameId:z.literal('cyberpunk2077'),profileId:id,
    modId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),downloadId:z.string().min(1).max(512),trackedReviewSHA256:pins.sha256},
  async args => {
    const active = context(api,selectors);
    if (active.gameId !== args.gameId || active.profileId !== args.profileId || !active.stagingPath
      || !active.filesystemIds.stagingPath) throw Error('COLLECTION_INSTALL_SPECS_CONTEXT_CHANGED_OR_BUSY');
    const admit = createWizardHostAdmission(api,util,{requiredBundledWizard:true});
    const result = await readNativeInstallSpecs(api,selectors,util,{...args,stagingPath:active.stagingPath},admit);
    if (!isDeepStrictEqual(active,context(api,selectors))) throw Error('COLLECTION_INSTALL_SPECS_CONTEXT_CHANGED_OR_BUSY');
    return result;
  },false,'Read complete native install-spec matches and verified staged patch outputs for one installed reviewed private Cyberpunk collection on admitted Vortex 2.11.0 or 2.12.0. Requires an enabled root and an idle collection session. No deployment, conflict refresh or native effects.');
  add('diagnose_collection_install', {gameId: id, profileId: id, collectionModId: z.string().min(1).max(512).optional(),
    limit: z.number().int().min(1).max(100).default(50)},
    args => diagnoseCollectionInstall(api, selectors, args, undefined, privateBindings.get(api)), false,
    'Explain the active collection install using one Vortex metadata snapshot. Optionally pin the local collection mod ID. Reports member states, missing or disabled required owners, tracked archive mismatches for the current reviewed private Start, front dialog and known renderer prompts. No actions, completion claim or game file verification.');
  add('wait_for_collection_activity', { gameId: id, profileId: id,
    afterCursor: pins.sha256.optional(), timeoutMs: z.number().int().min(1).max(15000).default(12000) },
    (args, signal) => waitForCollectionActivity(api, selectors, args, signal), false,
    'Read a bounded collection progress and front native-dialog queue and renderer marker snapshot, or wait for its change using afterCursor. Collection counters, stall, queue and modal markers are observational. Read the dedicated wizard or update prompt before responding. Read the exact native dialog and reconcile original request IDs before any guarded response or retry. No profile switch, dialog response or deployment proof.');
  add('read_collection_wizard', {}, () => wizard.readiness(), false,
    'Read source-admitted collection wizard readiness and exact collection identity. No action, installation or deployment proof.');
  add('read_profile_clone_readiness',{gameId:z.literal('cyberpunk2077'),profileId:id},
    args=>readProfileCloneReadiness(api,selectors,util,args),false,
    'Check whether the active profile has ordinary mod rules that could install dependencies while cloning.');
  add('read_deployment_automation',{gameId:z.literal('cyberpunk2077'),profileId:id},
    args=>readDeploymentAutomation(api,selectors,util,args),false,
    'Read Vortex global auto-apply and pending deployment for the active Cyberpunk profile.');
  add('set_deployment_automation',{...write,gameId:z.literal('cyberpunk2077'),expectedEnabled:z.boolean(),enabled:z.boolean()},
    operations.set_deployment_automation,true,
    'Change only the stock global auto-apply flag from the expected value. Enabling refuses pending deployment.');
  const afterId = z.string().min(1).max(512);
  const afterTarget = {gameId:z.literal('cyberpunk2077'), installRequestId:write.requestId,
    priorId:afterId,ruleOwnerId:afterId,targetId:afterId,conflictPath:afterId};
  add('read_reviewed_after_rule',{...contextPins,...afterTarget},operations.read_reviewed_after_rule,false,
    'Review a single inherited after rule for a disabled own ZIP on Vortex 2.12.0. Requires auto deploy off. May query native metadata.');
  add('add_reviewed_after_rule',{...write,...afterTarget,reviewSHA256:pins.sha256},operations.add_reviewed_after_rule,true,
    'Apply one reviewed after rule to a disabled own ZIP. Use a fresh review digest. Never enables, disables or deploys.');
  add('rebind_private_collection_ordering',{...write,gameId:z.literal('cyberpunk2077'),
    modId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), downloadId:z.string().min(1).max(512),
    trackedReviewSHA256:pins.sha256,ruleOwnerId:z.string().min(1).max(512),
    expectedRulesSHA256:pins.sha256,manifestSHA256:pins.sha256,
    edgeIndexes:z.array(z.number().int().min(0).max(511)).min(2).max(3),
    oldTargetIds:z.array(z.string().min(1).max(512)).min(2).max(3)},operations.rebind_private_collection_ordering,true,
    'Replace two or three stale after-rule references on one enabled private collection member. Requires exact active context, retained manifest and ordered rule hash, all missing reviewed edges, same-archive historical owners and sole enabled profile. Auto-deployment must be off. Uses one native action and verifies the entire mod rules result. No deploy or recipe change.');
  add('clone_active_cyberpunk_profile', {...write,gameId:z.literal('cyberpunk2077'),cloneName:z.string().regex(cloneName)},
    operations.clone_active_cyberpunk_profile,true,
    'Clone the current Cyberpunk profile into a unique named inactive rollback profile. Copies and verifies its profile files and flags; does not switch, deploy or change other profiles.');
  add('retire_reviewed_collection', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    expectedRootSHA256: pins.sha256, keeperSHA256: pins.sha256 }, operations.retire_reviewed_collection, true,
    'Remove one exact obsolete disabled private Cyberpunk collection root in stock Vortex 2.11.0 or 2.12.0 using the native Remove collection prompt. Preserves member mods and downloads. Can remove the root archive after matching the verified keeper. Requires explicit authorization, root fingerprints and a durable request ID.');
  add('stage_reviewed_collection', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    trackedReviewSHA256: pins.sha256,
    releaseBaseline:z.strictObject({candidateSHA256:pins.sha256,manifestSHA256:pins.sha256,
      stateSHA256:pins.sha256}).optional() }, async args => {
    const result = await operations.stage_reviewed_collection(args);
    privateStarts.get(api)?.commitStage(args, result);
    return result;
  }, true,
    'Install one reviewed private collection ZIP as a disabled root on admitted stock Vortex 2.11.0 or 2.12.0. The ZIP lives at collection-inbox/<modId>.zip in the adapter build workspace. Requires the exact tracked review digest. Releases no members and performs no deployment.');
  add('start_reviewed_private_collection', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    downloadId: z.string().min(1).max(512), trackedReviewSHA256: pins.sha256, stageRequestId: write.requestId.optional() },
    operations.start_reviewed_private_collection, true,
    'Start the stock required installer for one staged private Cyberpunk collection on admitted Vortex 2.11.0 or 2.12.0. Supply stageRequestId only when read_private_collection_start verifies the original same-renderer Install Now query. Without it, use the reviewed fresh renderer. Success proves session start only.');
  add('read_private_collection_patch_readiness', {gameId:z.literal('cyberpunk2077'),profileId:id,
    modId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),downloadId:z.string().min(1).max(512),
    trackedReviewSHA256:pins.sha256,checkDependencies:z.boolean().optional(),selectionFileIds:z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1).max(16).optional()}, async args => {
    const active = context(api,selectors);
    if (active.gameId !== args.gameId || active.profileId !== args.profileId || !active.stagingPath
      || !active.filesystemIds.stagingPath) throw Error('COLLECTION_WIZARD_PRIVATE_PATCH_PREFLIGHT_CONTEXT_CHANGED');
    const admit = createWizardHostAdmission(api,util,{requiredBundledWizard:true});
    const report = await readPrivateCollectionPatchTargets(api,selectors,{...active,...args},admit,util,undefined,
      ({downloadId,size,sha256})=>archive(api,{...active,...args,size,sha256},downloadId,selectors,catalog,downloadId===args.downloadId));
    if (!isDeepStrictEqual(context(api,selectors),active)) throw Error('COLLECTION_WIZARD_PRIVATE_PATCH_PREFLIGHT_CONTEXT_CHANGED');
    return {...args,...report};
  },false,'Read exact staged postimages for owners stock Vortex may reuse in one reviewed private collection. Reports stale or unverifiable patch targets before Start. Optional selectionFileIds checks 1-16 exact originals against native download and owner selection. On 2.12.0, checkDependencies with selectionFileIds reports possible previous-version conflicts in dependencyRisks. selectionClear only describes archive selection, never Start permission.');
  add('read_private_collection_start', {gameId:z.literal('cyberpunk2077'), profileId:id,
    modId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), downloadId:z.string().min(1).max(512),
    trackedReviewSHA256:pins.sha256, stageRequestId:write.requestId}, async args => {
    const start = privateStarts.get(api);
    let status = start?.stagedStatus(args) ?? 'unavailable';
    if (status === 'ready') {
      try {
        const admit = createWizardHostAdmission(api, util, {requiredBundledWizard:true});
        const proof = await admit();
        if (!['2.11.0','2.12.0'].includes(proof.hostVersion)) status = 'source_unavailable';
        else {
          admit.revalidate(proof);
          status = start.stagedStatus(args);
        }
      } catch (_) { status = 'source_unavailable'; }
    }
    return {...args,status,nativeEffects:false};
  }, false, 'Read same-renderer private Install Now readiness for the exact completed Stage request. Pending is observational. Restart required means the current renderer does not have a verified query. Performs no action.');
  add('pause_collection_install', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    downloadId: z.string().min(1).max(512), trackedReviewSHA256: pins.sha256,
    startRequestId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/), sessionId: z.string().min(1).max(512),
    earlyPause: z.strictObject({
      pendingMemberKeys: z.array(z.string().min(1).max(512)).min(1).max(32),
      acceptNativePostprocess: z.literal(true),
    }).optional() },
    operations.pause_collection_install, true,
    'Pause a private collection from its exact original Start. By default requires settled Done and preserves the manifest. With earlyPause, pin the exact pending members and explicitly admit native postprocessing, including a possible deployment. On 2.12.0 incomplete required installs must defer postprocessing and preserve the manifest. Independently verify deployed files after an early pause.');
  add('dismiss_incomplete_private_collection', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    downloadId: z.string().min(1).max(512), trackedReviewSHA256: pins.sha256, manifestSHA256: pins.sha256,
    startRequestId: write.requestId, sessionId: z.string().min(1).max(512),
    failedMemberKeys: z.array(z.string().min(1).max(512)).min(1).max(32) },
    operations.dismiss_incomplete_private_collection, true,
    'Dismiss the exact terminal-incomplete review from a committed private Start. Requires all failed member keys and the unchanged deployment manifest. A successful dismissal records installationCompleted:false.');
  add('finish_reviewed_private_collection', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    downloadId: z.string().min(1).max(512), trackedReviewSHA256: pins.sha256,
    startRequestId: write.requestId, sessionId: z.string().min(1).max(512), reuseReviewSHA256: pins.sha256.optional() },
    operations.finish_reviewed_private_collection, true,
    'Confirm native Done for the exact private collection started in this host generation. Optional reuseReviewSHA256 adds independently reviewed staged owner evidence for exact archive mismatches after native postprocessing. All original recipe and archive pins still apply. Verifies terminal native history. Verify deployed bytes separately.');
  add('refresh_private_collection_conflicts', { ...write, modId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    downloadId: z.string().min(1).max(512), trackedReviewSHA256: pins.sha256, manifestSHA256: pins.sha256 },
    operations.refresh_private_collection_conflicts, true,
    'Run one stock Vortex 2.11.0 or 2.12.0 conflict refresh for the exact enabled private collection and deployment manifest after installation. Requires native start, result and stop evidence. Does not change mod rules or verify deployment bytes.');
  add('advance_collection_wizard', { ...write, modId: id, archiveId: id,
    collectionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    revisionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    revisionNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    trackedReviewSHA256: pins.sha256.optional(),
    action: z.enum(['install_now', 'done', 'finish_without_optionals']) }, operations.advance_collection_wizard, true,
    'Advance a source-admitted collection wizard. The tracked required-only route takes the same trackedReviewSHA256 for Install Now and Done. The reviewed bundle route supports explicit No Thanks. Requires active context, filesystem pins and a unique requestId. Verify deployment separately. Reconcile uncertain effects before retry.');
  add('read_collection_update_prompt', {}, () => updatePrompt.readiness(), false,
    'Read one source-admitted stock collection Download update prompt observed from its genuine collection-update epoch. No download, revision archive or installation proof.');
  add('advance_collection_update_prompt', { ...write, oldModId: id, collectionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    collectionSlug: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/), revisionNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    action: z.literal('download_update') }, operations.advance_collection_update_prompt, true,
    'Click the exact stock Download Update control for the observed collection and revision. Requires live context and a unique requestId. Confirms prompt dismissal and the matching native download request. Verify archive identity, transfer and installation separately. Reconcile uncertain effects before retry.');
  add('read_collection_dialog', {}, () => dialog.readiness(), false,
    'Read one stock previous-version question joined to the retained collection session and observed install epoch. Metadata only; callback origin and target archive identity remain unverified.');
  add('respond_collection_dialog', { ...write, modId: id, archiveId: id, dialogId: id,
    collectionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    revisionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    revisionNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    action: z.literal('update_current_profile') }, operations.respond_collection_dialog, true,
    'Answer only one exact stock previous-version collection question with Update current profile and remember=false. Requires source admission, retained observed lifecycle epoch, exact identities and unique requestId. Verifies dialog dismissal only, never installation, callback origin, target archive identity or deployment. Reconcile uncertain effects before retry.');
  add('read_private_collection_dialog', {}, () => privateDialog.readiness(), false,
    'Read one stock previous-version question joined to the original committed private Start and its tracked member. Returns a fingerprint and exact member, download and old owner identities only for an unambiguous single native install. Callback origin is not exposed by stock Vortex.');
  add('respond_private_collection_dialog', {...write, modId:id, archiveId:id, dialogId:id,
    startRequestId:write.requestId, trackedReviewSHA256:pins.sha256, sessionId:z.string().min(1).max(512),
    memberKey:z.string().min(1).max(512), downloadId:z.string().min(1).max(512), oldModId:id,
    nexusModId:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    nexusFileId:z.number().int().positive().max(Number.MAX_SAFE_INTEGER), fingerprint:pins.sha256,
    action:z.literal('update_current_profile')}, operations.respond_private_collection_dialog, true,
    'Answer one exact bound private collection previous-version question using Update current profile and remember=false. Supply the verified scope, member, Nexus file, download, old owner and fingerprint. Confirms dismissal only. Reconcile uncertain effects using the same request ID.');
  add('list_dialogs', {}, () => dialogs(api));
  add('read_native_dialog', {gameId:id,profileId:id}, operations.read_native_dialog, false,
    'Observe the current first stock installation question, including when other questions are queued. Returns a fresh fingerprint and typed Cancel, Ignore dependencies or Update current profile actions. Does not establish callback origin, archive identity or installation completion.');
  add('respond_native_dialog', {...write,dialogId:id,fingerprint:z.string().regex(/^[a-f0-9]{64}$/),
    action:z.enum(['cancel','ignore_dependencies','update_current_profile'])}, operations.respond_native_dialog, true,
    'Answer one freshly observed stock installation question through the native callback, always remember=false. Cancel is an abort-only control and preserves existing unresolved operations; other actions require the ordinary mutation guard. Unique requestId and exact current context/fingerprint required. Only dialog dismissal is verified, never installation or rollback.');
  add('read_native_dialog_operation', {requestId:z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/)}, operations.read_native_dialog_operation, false,
    'Read the native-dialog control ledger with the original requestId after a lost reply. For Ignore or Update current profile, also call reconcile_operation with that requestId. Neither read permits replay or clears an interlock.');
  add('list_external_changes', {}, () => externalChanges(api));
  add('install_download', { ...write, ...pins, downloadId: id }, operations.install_download, true);
  add('install_local_archive', { ...write, ...pins, archivePath: z.string().min(1).max(4096) }, operations.install_local_archive, true,
    'Install one NEW own-local noninteractive Cyberpunk ZIP, disabled and without deploy. Requires reviewed official-host/loaded-extension source admission, exact archive size/SHA256 and active context pins. Refuses metadata matches, existing names/downloads and replacements. Supports ordinary files under archive/pc/mod, r6/scripts, r6/tweaks, direct r6/input/*.xml, red4ext/plugins and CET mods. Unknown outcome blocks later writes; reconcile original request, never retry with a new ID. Not a Nexus update or FOMOD installer.');
  const selection={requestPrefix:z.string().regex(/^[a-z0-9_-]{8,65}$/),
    pairs:z.array(z.strictObject({priorId:id,nextId:id})).min(1).max(10)};
  add('read_installed_switch_plan',{context:z.strictObject({...contextPins,gameId:trackedGame}),...selection,
    recovery:z.enum(['restore','recover']).optional()}, operations.read_installed_switch_plan,false,
    'Review a version switch for 1–10 pairs of installed Cyberpunk Nexus owners on stock 2.12.0. Requires automatic deployment off and a settled deployment. Use a unique lowercase requestPrefix (8–60 characters). Reserve -undo for a verified reversal. Checks native dependents, profiles, file generations, competing providers and hardlinks. Review the separate disk proof before using the exact plan with preflight_mod_plan and run_mod_plan. Recovery requires the original stopped journal and verified disable. Never installs, removes or deploys.');
  const switchGuard=z.strictObject({...selection,stateSHA256:pins.sha256,lifecycleSHA256:pins.sha256,
    manifestSHA256:pins.sha256,filesSHA256:pins.sha256});
  add('set_mods_enabled', { ...write, modIds: z.array(id).min(1).max(100), enabled: z.boolean(),
    switchGuard:switchGuard.optional() }, operations.set_mods_enabled, true,
    'Set exact flags in the active profile. For version changes, use the complete read_installed_switch_plan result with run_mod_plan. Never strip a switchGuard or retry an uncertain write. No automatic deployment.');
  add('deploy_mods', write, operations.deploy_mods, true);
  add('download_nexus', { ...write, ...pins, nexusModId: z.number().int().positive(), nexusFileId: z.number().int().positive(), reuseOnly: z.boolean().default(false) }, operations.download_nexus, true);
}
function start(api, port = 3701, options = {}) {
  // Observe the wizard epoch before accepting requests, not at first tool use.
  collectionControllers(api);
  const host = localhostHostValidation(), origin = localhostOriginValidation();
  const listener = http.createServer(async (req, res) => {
    if (req.url !== '/mcp') return res.writeHead(404).end();
    if (!host(req, res) || !origin(req, res)) return;
    // Shell/stdio clients never have an Origin. Reject browser-origin requests,
    // including localhost pages, rather than exposing writes to web applications.
    if (req.headers.origin) return res.writeHead(403).end();
    const release = ingress.acquire('request');
    if (!release) return res.writeHead(503, { Connection: 'close' }).end();
    const abort = new AbortController(); let server, timer;
    const closed = () => { abort.abort(); release(); };
    res.once('close', closed);
    timer = setTimeout(() => { abort.abort(); if (!res.headersSent) res.writeHead(408, { Connection: 'close' }).end(); else res.destroy(); }, options.bodyTimeoutMs ?? ingress.LIMITS.bodyTimeoutMs);
    try {
      let token;
      token = await ingress.abortable((options.tokenProvider || credential.readToken)(), abort.signal);
      if (!credential.authorized(req.headers.authorization, token)) return await ingress.rejectRequest(req, res, 401, abort.signal);
      if (abort.signal.aborted) return;
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return await ingress.rejectRequest(req, res, 405, abort.signal); }
      if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') return await ingress.rejectRequest(req, res, 415, abort.signal);
      if (Number(req.headers['content-length']) > ingress.LIMITS.bytes) return await ingress.rejectRequest(req, res, 413, abort.signal);
      const parsed = await ingress.body(req, abort.signal);
      clearTimeout(timer); // This bounds ingress, not the lifetime of Vortex work.
      if (abort.signal.aborted) return;
      server = new McpServer({ name: 'vortex-agent', version: '1.1.0' });
      register(server, api, { credentials: [token], nativePreflightWindow: options.nativePreflightWindow,
        localInstallHostBinding: options.localInstallHostBinding, requestSignal: abort.signal });
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.once('close', () => { void server.close().catch(() => {}); });
      await server.connect(transport); await transport.handleRequest(req, res, parsed);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) await ingress.rejectRequest(req, res, error.status || (server ? 500 : 401), abort.signal);
      else if (!res.destroyed) res.end();
    } finally { clearTimeout(timer); release(); res.off('close', closed); }
  });
  listener.on('error', () => log('error', '[vortex-agent] bind failed; verify port 3701 ownership, do not assume an existing server is this extension'));
  listener.listen(port, '127.0.0.1');
  return listener;
}
module.exports = { register, start, initializePrivateCollectionActivation };
