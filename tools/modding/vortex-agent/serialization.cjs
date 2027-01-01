'use strict';
const path = require('node:path');
const { validDownloadId, INVENTORY_STATES, TERMINAL } = require('./download-identity.cjs');
const { PHASES, STATES, REASONS, WAITS } = require('./install-diagnostics.cjs');
const { SCHEMA: ASSESSMENT_SCHEMA, STATUSES: ASSESSMENT_STATUSES, REASONS: ASSESSMENT_REASONS } = require('./installed-candidate-assessment.cjs');
const { VERIFICATION, isOperation, isLocalDevName, validCleanupReport, TRACKED_ARCHIVES } = require('./receipts.cjs');
const {validSwitchPlan} = require('./owner-switch.cjs');
const { validateBatchSteps } = require('./tracked-batch.cjs');
const URI = /\b(?:[a-z][a-z0-9+.-]*:\/\/|[a-z][a-z0-9+.-]+:|[a-z]:(?![\\/]))[^\s"'<>]+/gi;
const PATH_FIELD = /^(?:game|staging|download)Path$/;
const COLLECTION_MEMBER_STATES = ['installed', 'failed', 'ignored', 'pending', 'downloading', 'downloaded', 'installing', 'optional'];
const COLLECTION_DIAGNOSIS_REASONS = ['session_unavailable', 'update_prompt_observed', 'wizard_prompt_observed',
  'dialog_observed', 'no_active_session', 'collection_mismatch', 'member_inventory_limit_or_unknown',
  'member_metadata_unavailable', 'observe_progress', 'required_members_need_review', 'done_prompt_observed', 'native_stall_observed',
  'private_archive_bindings_need_review'];
const COLLECTION_DIAGNOSIS_READS = ['health', 'read_collection_update_prompt', 'read_collection_wizard', 'read_native_dialog',
  'wait_for_collection_activity', 'read_collection_health', 'read_collection_dialog',
  'read_private_collection_dialog', 'reconcile_operation'];
function insist(ok, code) { if (!ok) throw new Error(code); }

// Policies apply to exact positions in outputs of named curated producers. They
// are NOT a global exemption for arbitrary objects having a key named gameId/id.
function nativeDialogRecord(trail) {
  if(trail.length!==1)return null;const key=trail[0];
  if(['gameId','profileId','requestId','operation','at','protocol'].includes(key))return key;
  if(key==='dialogId')return 'dialogIdentity';
  if(['fingerprint','parametersDigest','dialogKey'].includes(key))return 'nativeDialogSHA';
  if(key==='action')return 'nativeDialogAction';
  if(key==='schema')return 'nativeDialogLedgerSchema';
  if(['noReplay','inspectBeforeRetry'].includes(key))return 'nativeDialogTrue';
  if(key==='operationCompleted')return 'nativeDialogFalse';
  if(key==='effectsMayHaveOccurred')return 'nativeDialogBoolean';
  if(key==='errorCode')return 'nativeDialogErrorCode';
  return null;
}
function operational(kind, trail) {
  if (kind === 'read_inventory_page' && trail.length === 1) {
    if (trail[0] === 'kind') return 'inventoryKind';
    if (trail[0] === 'gameId') return 'gameId';
    if (trail[0] === 'generationSHA256') return 'sha256';
  }
  if(kind==='read_mod_record_fingerprints'){
    const index=v=>typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v);
    if(trail.length===1){const k=trail[0];if(k==='schema')return 'modFPSchema';if(['gameId','profileId'].includes(k))return 'modFPId';if(k==='records')return 'modFPRecords';if(['nativeEffects','compatibilityVerified'].includes(k))return 'modFPFalse';}
    if(trail[0]==='records'&&index(trail[1])&&Number(trail[1])<20){
      if(trail.length===2)return 'modFPRecord';
      if(trail.length===3){const k=trail[2];if(k==='modId')return 'modFPId';if(k==='recordDigest')return 'modFPSHA';if(['topLevelFields','attributeFields'].includes(k))return 'modFPFields';if(k==='rules')return 'modFPRules';if(k==='baselineRuleOrder')return 'modFPBaselineOrder';}
      if(trail[2]==='baselineRuleOrder'&&trail.length===4){if(trail[3]==='matched')return 'modFPBoolean';if(trail[3]==='recordDigest')return 'modFPSHA';}
      if(['topLevelFields','attributeFields'].includes(trail[2])&&index(trail[3])&&Number(trail[3])<100001&&trail.length===5&&['keyDigest','valueDigest'].includes(trail[4]))return 'modFPSHA';
      if(trail[2]==='rules'&&trail.length===4){const k=trail[3];if(k==='present')return 'modFPBoolean';if(k==='type')return 'modFPType';if(k==='count')return 'modFPCount';if(k==='orderedElementDigests')return 'modFPHashes';if(['multisetDigest','permutationInvariantRecordDigest'].includes(k))return 'modFPSHA';}
    }
  }
  if(kind==='native_dialog_failure'&&trail.length===1){const key=trail[0];
    if(key==='operationCompleted')return 'nativeDialogFalse';
    if(['effectsMayHaveOccurred','inspectBeforeRetry'].includes(key))return 'nativeDialogBoolean';
    if(key==='errorCode')return 'nativeDialogErrorCode';
    return operational('receipt',trail);
  }
  if(kind==='read_native_dialog'){
    if(trail.length!==1)return null;const key=trail[0];
    if(['gameId','profileId'].includes(key))return key;
    if(key==='dialogId')return 'dialogIdentity';if(key==='fingerprint')return 'nativeDialogSHA';
    if(key==='schema')return 'nativeDialogReadSchema';if(key==='status')return 'nativeDialogReadStatus';
    if(key==='family')return 'nativeDialogFamily';if(key==='eligibleActions')return 'nativeDialogActions';
    if(key==='queueSize')return 'nativeDialogQueueSize';
    if(['callbackOriginVerified','targetArchiveIdentityVerified','installationCompleted'].includes(key))return 'nativeDialogFalse';
    if(key==='dialogDismissalOnly')return 'nativeDialogTrue';
  }
  if(kind==='respond_native_dialog'){
    if(trail[0]==='parameters'){
      const part=trail.slice(1);if(part.length===1&&part[0]==='fingerprint')return 'nativeDialogSHA';
      if(part.length===1&&part[0]==='action')return 'nativeDialogAction';
      if(part.length===1&&part[0]==='dialogId')return 'dialogIdentity';
      return operational('parameters',part);
    }
    if(trail.length===1){const key=trail[0];
      if(key==='schema')return 'nativeDialogResponseSchema';if(key==='action')return 'nativeDialogAction';
      if(key==='fingerprint')return 'nativeDialogSHA';if(key==='dialogId')return 'dialogIdentity';
      if(key==='status')return 'nativeDialogCompleteStatus';
      if(['remember','callbackOriginVerified','targetArchiveIdentityVerified','installationCompleted','diskDeploymentVerified'].includes(key))return 'nativeDialogFalse';
      if(['nativeDialogDismissalVerified','dialogDismissalOnly','operationCompleted'].includes(key))return 'nativeDialogTrue';
      if(key==='abortOnly')return 'nativeDialogBoolean';
    }
  }
  if(kind==='read_native_dialog_operation'){
    if(['attempt','completion','held'].includes(trail[0])){
      if(trail[0]==='completion'&&trail[1]==='response')return operational('respond_native_dialog',trail.slice(2));
      return nativeDialogRecord(trail.slice(1));
    }
    if(trail.length===1){const key=trail[0];if(['protocol','operation','requestId'].includes(key))return key;
      if(key==='status')return 'nativeDialogLedgerStatus';
      if(['replayAllowed','globalInterlockChanged','installationCompleted'].includes(key))return 'nativeDialogFalse';
    }
  }
  if (kind === 'read_collection_update_prompt' && trail.length === 1) {
    const key=trail[0];
    if (['gameId','profileId'].includes(key)) return key;
    if (['oldModId','collectionSlug'].includes(key)) return 'modId';
    if (['collectionId','revisionNumber'].includes(key)) return 'wizardPositive';
    if (key === 'schema') return 'wizardUpdateSchema';
    if (key === 'status') return 'wizardUpdateStatus';
    if (key === 'reason') return 'wizardUpdateReason';
    if (key === 'action') return 'wizardUpdateAction';
    if (key === 'sourceAdmitted') return 'wizardBoolean';
    if (['writesAvailable','nativePromptDismissalVerified','installationCompleted'].includes(key)) return 'wizardFalse';
  }
  if (kind === 'read_collection_dialog' && trail.length === 2 && trail[0] === 'oldModIds' && /^\d+$/.test(trail[1])) return 'modId';
  if (['read_collection_dialog','read_private_collection_dialog'].includes(kind) && trail.length === 1) {
    const key = trail[0];
    if (kind === 'read_private_collection_dialog') {
      if (key === 'schema') return 'wizardPrivateDialogSchema';
      if (key === 'startRequestId') return 'requestId';
      if (['trackedReviewSHA256','fingerprint'].includes(key)) return 'sha256';
      if (key === 'oldModId') return 'modId';
      if (['nexusModId','nexusFileId'].includes(key)) return 'wizardPositive';
    }
    if (['gameId','profileId','modId'].includes(key)) return key;
    if (key === 'archiveId') return 'downloadId';
    if (key === 'downloadId') return 'dialogIdentity';
    if (key === 'dialogId') return 'modId';
    if (['sessionId','memberKey'].includes(key)) return 'dialogIdentity';
    if (key === 'oldModIds') return 'dialogOldModIds';
    if (key === 'schema') return 'wizardDialogSchema';
    if (key === 'status') return 'wizardDialogStatus';
    if (key === 'reason') return 'wizardDialogReason';
    if (key === 'sourceAdmitted') return 'wizardBoolean';
    if (['callbackOriginVerified','targetArchiveIdentityVerified','nativeTransitionVerified'].includes(key)) return 'wizardFalse';
    if (['collectionId','revisionId','revisionNumber'].includes(key)) return 'wizardPositive';
    if (key === 'action') return 'wizardDialogAction';
  }
  if (kind === 'read_collection_wizard' && trail.length === 1) {
    const key = trail[0];
    if (['protocol', 'gameId', 'profileId', 'modId'].includes(key)) return key;
    if (key === 'archiveId') return 'downloadId';
    if (key === 'schema') return 'wizardReadSchema';
    if (key === 'status') return 'wizardReadStatus';
    if (key === 'observedAtUTC') return 'at';
    if (['collectionId', 'revisionId', 'revisionNumber'].includes(key)) return 'wizardOptionalPositive';
    if (key === 'action') return 'wizardOptionalAction';
    if (key === 'phase') return 'wizardPhase';
    if (key === 'reason') return 'wizardReason';
    if (['sourceAdmitted', 'bindingReady', 'writesAvailable'].includes(key)) return 'wizardBoolean';
    if (key === 'nativeTransitionVerified') return 'wizardFalse';
  }
  if (kind === 'assess_installed_candidates') {
    if (trail.length === 1 && ['protocol','gameId','profileId'].includes(trail[0])) return trail[0];
    if (trail.length === 1 && trail[0] === 'schema') return 'assessmentSchema';
    if (trail.length === 1 && trail[0] === 'status') return 'assessmentReadStatus';
    if (trail.length === 2 && trail[0] === 'collection' && trail[1] === 'modId') return 'modId';
    if (trail[0] === 'comparisons' && /^\d+$/.test(trail[1])) {
      const part = trail.slice(2);
      if (part.length === 1 && ['oldModId','candidateModId'].includes(part[0])) return 'modId';
      if (part.length === 1 && part[0] === 'status') return 'assessmentStatus';
      if (part.length === 1 && part[0] === 'fingerprint') return 'sha256';
      if (part.length === 2 && part[0] === 'reasons' && /^\d+$/.test(part[1])) return 'assessmentReason';
      if (part.length === 2 && part[0] === 'selectedRule' && ['ruleIdHash','fingerprint'].includes(part[1])) return 'sha256';
      if (part.length === 3 && part[0] === 'incomingRequires' && /^\d+$/.test(part[1])) {
        if (part[2] === 'ownerId') return 'modId';
        if (['ruleIdHash','fingerprint'].includes(part[2])) return 'sha256';
      }
      if (part.length === 4 && part[0] === 'profiles' && ['old','candidate'].includes(part[1])
        && /^\d+$/.test(part[2]) && part[3] === 'id') return 'profileId';
      if (part.length === 4 && part[0] === 'archiveReferences' && ['old','candidate'].includes(part[1]) && /^\d+$/.test(part[2])) {
        if (part[3] === 'modId') return 'modId';
        if (part[3] === 'gameId') return 'gameId';
      }
    }
  }
  if (kind === 'install_diagnostics') {
    if (trail[0] === 'diagnostics') return operational('install_diagnostics', trail.slice(1));
    if (trail.length === 1 && trail[0] === 'schema') return 'installDiagnosticSchema';
    if (trail.length === 1 && ['operation', 'requestId'].includes(trail[0])) return trail[0];
    if (trail.length === 1 && trail[0] === 'attemptAt') return 'at';
    if (trail.length === 1 && ['phase', 'state', 'reason', 'waitReason'].includes(trail[0]))
      return 'installDiagnostic_' + trail[0];
  }
  if (['operation_status', 'reconcile_operation', 'install_local_archive'].includes(kind) && trail[0] === 'installDiagnostics')
    return operational('install_diagnostics', trail.slice(1));
  if (kind === 'read_native_host_activity') {
    if (trail.length === 1 && ['gameId','profileId'].includes(trail[0])) return trail[0];
    if (trail.length === 2 && trail[0] === 'nativeTemp') {
      if (trail[1] === 'path') return 'nativeExtensionPath';
      if (trail[1] === 'nodeId') return 'filesystemId';
    }
  }
  if (kind === 'wait_for_collection_activity' && trail.length === 1) {
    if (trail[0] === 'cursor') return 'collectionActivityCursor';
    if (trail[0] === 'status') return 'collectionActivityStatus';
  }
  if (kind === 'read_private_collection_start' && trail.length === 1) {
    if (trail[0] === 'status') return 'privateStartReadiness';
    if (trail[0] === 'trackedReviewSHA256') return 'sha256';
    if (trail[0] === 'stageRequestId') return 'requestId';
    if (['gameId','profileId','modId','downloadId'].includes(trail[0])) return trail[0];
  }
  if (kind === 'read_deployment_automation' && trail.length === 1 && ['gameId','profileId'].includes(trail[0])) return trail[0];
  if (kind === 'read_profile_clone_readiness') {
    if (trail.length === 1 && ['gameId','profileId'].includes(trail[0])) return trail[0];
    if (trail.length === 2 && trail[0] === 'blockingOwners' && /^\d+$/.test(trail[1])) return 'modId';
  }
  if (kind === 'read_private_collection_patch_readiness') {
    if (trail.length === 3 && trail[0] === 'dependencyRisks' && /^\d+$/.test(trail[1])
      && trail[2] === 'ownerId') return 'collectionDiagnosisId';
    if (trail.length === 1) {
      if (trail[0] === 'status') return 'privatePatchReadiness';
      if (trail[0] === 'remediation') return 'privatePatchRemediation';
      if (trail[0] === 'trackedReviewSHA256') return 'sha256';
      if (['gameId','profileId','modId','downloadId'].includes(trail[0])) return trail[0];
    }
    if (trail.length === 3 && trail[0] === 'rows' && /^\d+$/.test(trail[1])) {
      if (['tag','ownerId','archiveId'].includes(trail[2])) return 'collectionDiagnosisId';
      if (trail[2] === 'status') return 'privatePatchStatus';
      if (trail[2] === 'destination') return 'privatePatchDestination';
      if (['targetSHA256','canonicalArchiveSHA256'].includes(trail[2])) return 'sha256';
    }
  }
  if (kind === 'read_private_collection_install_specs') {
    const [section,index,field] = trail;
    if (trail.length === 1) {
      if (['gameId','profileId','modId','downloadId'].includes(section)) return section;
      if (['candidateArchiveSHA256','trackedReviewSHA256'].includes(section)) return 'sha256';
      if (section === 'stagingPath') return 'absolutePath';
    }
    if (trail.length === 2) {
      if (section === 'installedRecipe' && index === 'path') return 'absolutePath';
      if ((section === 'installedRecipe' && index === 'sha256')
        || (section === 'nativeInstallSpecs' && ['asarSHA256','helperSHA256'].includes(index))) return 'sha256';
    }
    if (trail.length === 4 && section === 'nativeInstallSpecs' && index === 'rows' && /^\d+$/.test(field)) {
      if (['nativeId','sourceTag'].includes(trail[3])) return 'collectionDiagnosisId';
      if (trail[3] === 'recipeSpecSHA256') return 'sha256';
    }
    if (trail.length === 3 && /^\d+$/.test(index)) {
      if (section === 'stagedPatchTargets') {
        if (field === 'nativeId') return 'collectionDiagnosisId';
        if (field === 'path') return 'absolutePath';
        if (field === 'sha256') return 'sha256';
        if (field === 'assetPath') return 'privatePatchDestination';
      }
      if (section === 'ordering' && ['sourceId','targetId'].includes(field)) return 'collectionDiagnosisId';
    }
  }
  if (kind === 'diagnose_collection_install') {
    if (trail.length === 1) {
      if (['gameId', 'profileId'].includes(trail[0])) return trail[0];
      if (trail[0] === 'status') return 'collectionDiagnosisStatus';
      if (['collectionModId', 'sessionId'].includes(trail[0])) return 'collectionDiagnosisId';
    }
    if (trail[0] === 'privateReview') {
      if (trail.length === 2 && trail[1] === 'startRequestId') return 'collectionDiagnosisId';
      if (trail.length === 4 && trail[1] === 'archiveMismatches' && /^\d+$/.test(trail[2])
        && ['tag', 'installedModId', 'expectedArchiveId', 'actualArchiveId'].includes(trail[3])) return 'collectionDiagnosisId';
    }
    if (trail[0] === 'next') {
      if (trail.length === 2 && trail[1] === 'reason') return 'collectionDiagnosisReason';
      if (trail.length === 3 && trail[1] === 'readTools' && /^\d+$/.test(trail[2])) return 'collectionDiagnosisRead';
    }
    if (trail.length === 3 && trail[0] === 'issues' && /^\d+$/.test(trail[1])) {
      if (['memberKey', 'installedModId'].includes(trail[2])) return 'collectionDiagnosisId';
      if (trail[2] === 'type') return 'collectionDiagnosisRule';
      if (trail[2] === 'nativeStatus') return 'collectionDiagnosisNativeState';
      if (trail[2] === 'issue') return 'collectionDiagnosisIssue';
    }
  }
  if (kind === 'read_native_preflight') {
    if (trail.length === 1 && trail[0] === 'protocol') return 'protocol';
    if (trail.length === 1 && trail[0] === 'schema') return 'nativePreflightSchema';
    if (trail.length === 1 && trail[0] === 'status') return 'nativePreflightStatus';
    if (trail.length === 1 && trail[0] === 'observedAtUTC') return 'at';
    if (trail[0] === 'context') {
      if (trail.length === 2 && ['gameId', 'profileId'].includes(trail[1])) return trail[1];
      if (trail.length === 2 && PATH_FIELD.test(trail[1])) return 'absolutePath';
      if (trail.length === 3 && trail[1] === 'filesystemIds' && PATH_FIELD.test(trail[2])) return 'filesystemId';
    }
    if (trail.length === 2 && trail[0] === 'appVersion' && trail[1] === 'value') return 'nativeAppVersion';
    if (trail.length === 2 && ['appVersion', 'updater'].includes(trail[0]) && trail[1] === 'code') return 'nativePreflightCode';
    if (trail.length === 2 && trail[0] === 'staging' && trail[1] === 'code') return 'nativeStagingCode';
    if (trail.length === 2 && trail[0] === 'staging' && trail[1] === 'tagStatus') return 'nativeStagingStatus';
    if (trail.length === 2 && trail[0] === 'updater' && trail[1] === 'state') return 'nativeUpdaterState';
    if (trail[0] === 'extensions') {
      if (trail.length === 2 && trail[1] === 'code') return 'nativeExtensionsCode';
      if (trail.length === 3 && trail[1] === 'pendingRemovalKeys' && /^\d+$/.test(trail[2])) return 'nativeExtensionId';
      if (trail.length === 4 && ['stateRows','loadedRows'].includes(trail[1]) && /^\d+$/.test(trail[2])
        && ['stateKey','effectiveId'].includes(trail[3])) return 'nativeExtensionId';
      if (trail.length === 5 && ['stateRows','loadedRows'].includes(trail[1]) && /^\d+$/.test(trail[2])) {
        if (trail[4] === 'type') return 'nativeExtensionUndefined';
        if (trail[4] === 'value') {
          if (trail[3] === 'path') return 'nativeExtensionPath';
          if (trail[3] === 'version') return 'nativeExtensionVersion';
          if (trail[3] === 'enabled') return 'nativeExtensionEnabled';
        }
      }
    }
    if (trail.length === 3 && trail[0] === 'deploymentTargets' && /^\d+$/.test(trail[1])) {
      if (trail[2] === 'typeId') return 'nativeTypeId';
      if (trail[2] === 'path') return 'absolutePath';
    }
  }
  if (kind === 'read_mod_lifecycle') {
    if (trail.length === 1 && trail[0] === 'stateSHA256') return 'sha256';
    if (trail.length === 1 && ['protocol', 'gameId', 'profileId'].includes(trail[0])) return trail[0];
    if (trail[0] === 'mods' && /^\d+$/.test(trail[1])) {
      if (trail.length === 3 && trail[2] === 'id') return 'modId';
      if (trail.length === 3 && trail[2] === 'archiveId') return 'downloadId';
      if (trail.length === 5 && /^\d+$/.test(trail[3])) {
        if (trail[2] === 'profiles' && trail[4] === 'id') return 'profileId';
        if (['profiles', 'archiveReferences'].includes(trail[2]) && trail[4] === 'gameId') return 'gameId';
        if (trail[2] === 'incomingRequires' && trail[4] === 'ownerId') return 'modId';
        if (trail[2] === 'archiveReferences' && trail[4] === 'modId') return 'modId';
      }
    }
  }
  if (kind === 'health') {
    if (trail.length === 1 && trail[0] === 'rendererAppVersion') return 'nativeAppVersion';
    if (trail.length === 1 && ['protocol', 'extensionVersion', 'targetVortexVersion', 'gameId', 'profileId', 'security'].includes(trail[0])) return trail[0];
    if (trail.length === 1 && PATH_FIELD.test(trail[0])) return 'absolutePath';
    if (trail.length === 2 && trail[0] === 'filesystemIds' && PATH_FIELD.test(trail[1])) return 'filesystemId';
  }
  if (kind === 'read_reviewed_after_rule' && trail.length === 1 && ['reviewSHA256','rulesSHA256','manifestSHA256',
    'priorSHA256','ownerSHA256','targetSHA256','generationSHA256'].includes(trail[0])) return 'sha256';
  if (kind === 'parameters') {
    if(trail.length===3 && trail[0]==='additional' && /^[0-6]$/.test(trail[1]))
      return operational('parameters',trail.slice(2));
    if(trail[0]==='switchGuard') {
      if(trail.length===2 && ['stateSHA256','lifecycleSHA256','manifestSHA256','filesSHA256'].includes(trail[1]))return 'sha256';
      if(trail.length===2 && trail[1]==='requestPrefix')return 'requestId';
      if(trail.length===4 && trail[1]==='pairs' && /^\d+$/.test(trail[2])
        && ['priorId','nextId'].includes(trail[3]))return 'modId';
    }
    if (trail.length===1 && ['priorId','targetId'].includes(trail[0])) return 'collectionDiagnosisId';
    if (trail.length===1 && trail[0]==='conflictPath') return 'relativePath';
    if (trail.length===1 && trail[0]==='installRequestId') return 'requestId';
    if (trail.length===1 && trail[0]==='reviewSHA256') return 'sha256';
    if (trail.length===1 && trail[0]==='ruleOwnerId') return 'collectionDiagnosisId';
    if (trail.length===1 && trail[0]==='expectedRulesSHA256') return 'sha256';
    if (trail.length === 2 && trail[0] === 'failedMemberKeys' && /^\d+$/.test(trail[1])) return 'dialogIdentity';
    if (trail.length===2 && trail[0]==='oldTargetIds' && /^\d+$/.test(trail[1])) return 'collectionDiagnosisId';
    if (trail.length === 1 && trail[0] === 'cloneName') return 'cloneName';
    if (trail.length === 2 && trail[0] === 'releaseBaseline'
        && ['candidateSHA256','manifestSHA256','stateSHA256'].includes(trail[1])) return 'sha256';
    if (trail.length === 1 && ['trackedReviewSHA256','reuseReviewSHA256','manifestSHA256','expectedRootSHA256','keeperSHA256','fingerprint','archiveGenerationSHA256'].includes(trail[0])) return 'sha256';
    if (trail.length === 1 && ['startRequestId','stageRequestId'].includes(trail[0])) return 'requestId';
    if (trail.length === 1 && ['sessionId','memberKey'].includes(trail[0])) return 'dialogIdentity';
    if (trail.length === 1 && trail[0] === 'archivePath') return 'absolutePath';
    if (trail.length === 1 && ['gameId', 'profileId', 'requestId', 'downloadId', 'sha256'].includes(trail[0])) return trail[0];
    if (trail.length === 1 && trail[0] === 'modId') return 'modId';
    if (trail.length === 1 && trail[0] === 'archiveId') return 'downloadId';
    if (trail.length === 1 && ['collectionId','revisionId','revisionNumber','nexusModId','nexusFileId'].includes(trail[0])) return 'wizardPositive';
    if (trail.length === 1 && trail[0] === 'action') return 'wizardWriteAction';
    if (trail.length === 1 && ['dialogId','oldModId','collectionSlug'].includes(trail[0])) return 'modId';
    if (trail.length === 1 && PATH_FIELD.test(trail[0])) return 'absolutePath';
    if (trail.length === 2 && ['modIds','oldModIds'].includes(trail[0]) && /^\d+$/.test(trail[1])) return 'modId';
    if (trail.length === 2 && trail[0] === 'filesystemIds' && PATH_FIELD.test(trail[1])) return 'filesystemId';
  }
  if (kind === 'receipt' || kind === 'operation_status' || isOperation(kind)) {
    if (trail.length===1 && trail[0]==='ruleOwnerId') return 'collectionDiagnosisId';
    if (trail.length===1 && ['previousRulesSHA256','rulesSHA256','recycleProofSHA256','reviewSHA256'].includes(trail[0])) return 'sha256';
    if (trail.length === 1 && trail[0] === 'cloneName') return 'cloneName';
    if (trail.length === 1 && trail[0] === 'clonedProfileId') return 'profileId';
    if (trail.length === 1 && ['profileFilesSHA256','modStateSHA256'].includes(trail[0])) return 'sha256';
    if (trail.length === 1 && trail[0] === 'verificationRequired') return 'verificationRequired';
    if (trail.length === 1 && ['startRequestId','stageRequestId'].includes(trail[0])) return 'requestId';
    if (trail.length === 1 && ['trackedReviewSHA256','reuseReviewSHA256','manifestSHA256','expectedRootSHA256','keeperSHA256','fingerprint'].includes(trail[0])) return 'sha256';
    if (trail.length === 1 && trail[0] === 'oldModIds') return 'dialogOldModIds';
    if (trail.length === 2 && trail[0] === 'oldModIds' && /^\d+$/.test(trail[1])) return 'modId';
    if (trail[0] === 'parameters') return operational('parameters', trail.slice(1));
    if (trail.length === 1 && ['protocol', 'operation', 'requestId', 'gameId', 'profileId', 'modId', 'downloadId', 'at'].includes(trail[0])) return trail[0];
    if (trail.length === 1 && trail[0] === 'archiveId') return 'downloadId';
    if (trail.length === 1 && ['collectionId','revisionId','revisionNumber','nexusModId','nexusFileId'].includes(trail[0])) return 'wizardPositive';
    if (trail.length === 1 && trail[0] === 'action') return 'wizardWriteAction';
    if (trail.length === 1 && ['dialogId','oldModId','collectionSlug'].includes(trail[0])) return 'modId';
    if (trail.length === 1 && ['sessionId','memberKey'].includes(trail[0])) return 'dialogIdentity';
    if (trail.length === 1 && ['nativeDialogDismissalVerified','nativePromptDismissalVerified','started','rejectedUnaddressableVote'].includes(trail[0])) return 'wizardTrue';
    if (trail.length === 1 && trail[0] === 'requiredCount') return 'wizardPositive';
    if (trail.length === 1 && trail[0] === 'installationCompleted') return 'wizardFalse';
    if (trail.length === 1 && trail[0] === 'transition') return 'wizardTransition';
    if (trail.length === 1 && trail[0] === 'nativeTransitionVerified') return 'wizardTrue';
    if (trail.length === 2 && trail[0] === 'modIds' && /^\d+$/.test(trail[1])) return 'modId';
  }
  if (kind === 'reconcile_operation') {
    if (trail.length===2 && trail[0]==='downloadRetirement' && ['archivePath','heldArchivePath'].includes(trail[1])) return 'absolutePath';
    if (trail.length === 2 && trail[0] === 'localInstall' && ['modId', 'downloadId'].includes(trail[1])) return trail[1];
    if (trail.length === 1 && trail[0] === 'protocol') return 'protocol';
    if (['attempt', 'completion', 'failure', 'interlock'].includes(trail[0])) return operational('receipt', trail.slice(1));
    if (trail.length === 3 && /^\d+$/.test(trail[1])) {
      if (trail[0] === 'enabledFlags' && trail[2] === 'modId') return 'modId';
      if (trail[0] === 'download' && trail[2] === 'id') return 'downloadId';
    }
  }
  if(kind==='read_installed_switch_plan') {
    if(trail.length===1 && trail[0]==='status')return 'switchReviewStatus';
    if(trail.length===1 && ['stateSHA256','lifecycleSHA256','deploymentManifestSHA256','switchFilesSHA256'].includes(trail[0]))return 'sha256';
    if(trail[0]==='plan' && trail[1]==='context')return operational('parameters',trail.slice(2));
    if(trail[0]==='plan' && trail[1]==='steps' && /^\d+$/.test(trail[2])) {
      if(trail.length===4 && trail[3]==='operation')return 'operation';
      return operational('parameters',trail.slice(3));
    }
  }
  if (kind === 'read_tracked_nexus_batch_plan') {
    if (trail.length===1 && trail[0]==='initialStateSHA256') return 'sha256';
    if (trail[0]==='context') return operational('parameters',trail.slice(1));
    if (trail.length===3 && trail[0]==='steps' && /^\d+$/.test(trail[1])) {
      if (['sourceSHA256','archiveGenerationSHA256'].includes(trail[2])) return 'sha256';
      if (trail[2]==='operation') return 'operation';
      if (trail[2]==='size') return 'wizardPositive';
      return operational('parameters',[trail[2]]);
    }
  }
  if ((kind === 'read_tracked_nexus_zip_plan' || kind === 'read_tracked_nexus_rar5_plan') && trail.length === 1) {
    if (['modId','downloadId'].includes(trail[0])) return trail[0];
    if (['reviewSHA256','sourceSHA256','archiveGenerationSHA256','stateSHA256'].includes(trail[0])) return 'sha256';
    if (['nexusModId','nexusFileId'].includes(trail[0])) return 'wizardPositive';
  }
  if (kind === 'read_tracked_nexus_install_readiness' && trail.length === 1) {
    if (trail[0] === 'downloadId') return 'downloadId';
    if (trail[0] === 'sha256' || trail[0] === 'archiveGenerationSHA256') return 'sha256';
  }
  if (kind === 'read_tracked_nexus_original' && trail.length === 1) {
    if (['gameId','profileId','downloadId','sha256'].includes(trail[0])) return trail[0];
    if (trail[0] === 'format') return 'trackedOriginalFormat';
    if (trail[0] === 'md5') return 'trackedOriginalMD5';
    if (trail[0] === 'archiveFilesystemId') return 'filesystemId';
    if (['archiveGenerationSHA256','archiveFilenameSHA256'].includes(trail[0])) return 'sha256';
  }
  if (kind === 'read_download_retirement_readiness' && trail.length === 1) {
    if (['gameId','profileId','downloadId'].includes(trail[0])) return trail[0];
    if (['sha256','archiveGenerationSHA256'].includes(trail[0])) return 'sha256';
    if (trail[0] === 'file') return 'absolutePath';
  }
  if (['list_profiles', 'list_mods', 'list_downloads'].includes(kind) && trail.length === 2 && /^\d+$/.test(trail[0])) {
    if (trail[1] === 'id') return kind === 'list_profiles' ? 'profileId' : kind === 'list_mods' ? 'modId' : 'downloadId';
    if (['gameId', 'nexusDomain'].includes(trail[1])) return 'gameId';
    if (trail[1] === 'installedModId') return 'modId';
    if (trail[1] === 'version') return 'version';
  }
  if (['list_mod_rules', 'find_mod_dependents', 'list_known_mod_conflicts', 'list_unsolved_conflicts'].includes(kind)
      && trail.length === 2 && /^\d+$/.test(trail[0]) && ['id', 'modId', 'targetId', 'otherModId'].includes(trail[1])) return 'modId';
  if (kind === 'list_file_conflicts') {
    if (trail.length === 3 && trail[0] === 'conflicts' && /^\d+$/.test(trail[1]) && trail[2] === 'path') return 'relativePath';
    if (trail.length === 4 && trail[0] === 'conflicts' && /^\d+$/.test(trail[1]) && trail[2] === 'modIds' && /^\d+$/.test(trail[3])) return 'modId';
  }
  if (kind === 'list_external_changes' && trail.length === 2 && /^\d+$/.test(trail[0]) && trail[1] === 'filePath') return 'absolutePath';
  return null;
}
function validOperational(type, value) {
  if (type === 'inventoryKind') return ['list_mods','list_downloads'].includes(value);
  if (type === 'inventoryState') return INVENTORY_STATES.includes(value);
  if (type === 'switchReviewStatus') return value === 'review_required';
  if (type === 'collectionActivityCursor') return typeof value === 'string' && validOperational('sha256', value);
  if (type === 'collectionActivityStatus') return ['snapshot', 'changed', 'timeout'].includes(value);
  if (type === 'privateStartReadiness') return ['ready', 'pending', 'dialog_pending', 'restart_required',
    'source_unavailable', 'unavailable'].includes(value);
  if (type === 'privatePatchReadiness') return ['ready','held'].includes(value);
  if (type === 'privatePatchStatus') return ['verified','no_reuse','stale','ambiguous','unavailable'].includes(value);
  if (type === 'privatePatchRemediation') return ['isolated_clean_install_required','verify_candidate_owner'].includes(value);
  if (type === 'privatePatchDestination') return typeof value === 'string' && value.length <= 512
    && value.split('/').every(part => part && !['.','..'].includes(part) && !/[\\:\x00-\x1f\x7f]/.test(part));
  if (type === 'collectionDiagnosisStatus') return ['observed', 'idle', 'unavailable'].includes(value);
  if (type === 'collectionDiagnosisId') return value === null || (typeof value === 'string' && value.length <= 512
    && /^[^\x00-\x1f\x7f\\/<>:]+$/.test(value));
  if (type === 'collectionDiagnosisReason') return COLLECTION_DIAGNOSIS_REASONS.includes(value);
  if (type === 'collectionDiagnosisRead') return COLLECTION_DIAGNOSIS_READS.includes(value);
  if (type === 'collectionDiagnosisRule') return ['requires', 'recommends'].includes(value);
  if (type === 'collectionDiagnosisNativeState') return COLLECTION_MEMBER_STATES.includes(value);
  if (type === 'collectionDiagnosisIssue') return COLLECTION_MEMBER_STATES.includes(value)
    || ['required_owner_unverified', 'required_disabled', 'required_flag_unknown'].includes(value);
  if(type.startsWith('modFP')){
    const object=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.slice().sort().join(',');
    const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(type==='modFPSchema')return value==='mod-record-fingerprints/1';
    if(type==='modFPId')return typeof value==='string'&&value.length>0&&value.length<=512&&!/[\x00-\x1f\x7f]/.test(value)&&!new RegExp(URI.source,'i').test(value);
    if(type==='modFPSHA')return sha(value);
    if(type==='modFPFalse')return value===false;if(type==='modFPBoolean')return typeof value==='boolean';
    if(type==='modFPType')return ['absent','undefined','null','array','object','string','number','boolean'].includes(value);
    if(type==='modFPCount')return Number.isInteger(value)&&value>=0&&value<=4096;
    if(type==='modFPHashes')return Array.isArray(value)&&value.length<=4096&&value.every(sha);
    if(type==='modFPRecords')return Array.isArray(value)&&value.length>0&&value.length<=20;
    if(type==='modFPRecord')return object(value,['modId','recordDigest','topLevelFields','attributeFields','rules',...(Object.hasOwn(value,'baselineRuleOrder')?['baselineRuleOrder']:[])]);
    if(type==='modFPBaselineOrder')return object(value,value?.matched===true?['matched','recordDigest']:['matched'])&&typeof value.matched==='boolean'&&(value.matched===false||sha(value.recordDigest));
    if(type==='modFPFields')return Array.isArray(value)&&value.length<=100001&&value.every(v=>object(v,['keyDigest','valueDigest']));
    if(type==='modFPRules')return object(value,value?.type==='array'?['present','type','count','orderedElementDigests','multisetDigest','permutationInvariantRecordDigest']:['present','type'])&&validOperational('modFPType',value.type)&&value.present===(value.type!=='absent')&&(value.type!=='array'||validOperational('modFPCount',value.count)&&validOperational('modFPHashes',value.orderedElementDigests)&&value.orderedElementDigests.length===value.count);
    return false;
  }
  if(type==='nativeDialogSHA')return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  if(type==='nativeDialogAction')return ['cancel','ignore_dependencies','update_current_profile'].includes(value);
  if(type==='nativeDialogActions')return Array.isArray(value)&&value.length<=2&&new Set(value).size===value.length&&value.every(a=>validOperational('nativeDialogAction',a));
  if(type==='nativeDialogReadSchema')return value==='native-dialog-readiness/1';
  if(type==='nativeDialogResponseSchema')return value==='native-dialog-response/1';
  if(type==='nativeDialogLedgerSchema')return value==='native-dialog-control-ledger/1';
  if(type==='nativeDialogReadStatus')return ['ready','empty'].includes(value);
  if(type==='nativeDialogCompleteStatus')return value==='complete';
  if(type==='nativeDialogLedgerStatus')return ['complete','held','pending','absent'].includes(value);
  if(type==='nativeDialogFamily')return ['dependency_warning','previous_version'].includes(value);
  if(type==='nativeDialogQueueSize')return Number.isInteger(value)&&value>=0&&value<=128;
  if(type==='nativeDialogTrue')return value===true;if(type==='nativeDialogFalse')return value===false;
  if(type==='nativeDialogBoolean')return typeof value==='boolean';
  if(type==='nativeDialogErrorCode')return typeof value==='string'&&/^[A-Z][A-Z0-9_]{0,199}$/.test(value);

  if (type === 'wizardUpdateSchema') return value === 'collection-update-prompt-readiness/1';
  if (type === 'wizardUpdateStatus') return ['idle','held','ready'].includes(value);
  if (type === 'wizardUpdateAction') return value === 'download_update';
  if (type === 'wizardUpdateReason') return typeof value === 'string' && /^COLLECTION_(?:UPDATE_PROMPT|WIZARD)_[A-Z0-9_]{1,100}$/.test(value);
  if (type === 'wizardDialogSchema') return value === 'collection-dialog-readiness/1';
  if (type === 'wizardPrivateDialogSchema') return value === 'private-collection-dialog-readiness/1';
  if (type === 'wizardDialogStatus') return ['held','ready'].includes(value);
  if (type === 'wizardDialogReason') return typeof value === 'string' && /^COLLECTION_(?:DIALOG|WIZARD)_[A-Z0-9_]{1,100}$/.test(value);
  if (type === 'wizardDialogAction') return value === 'update_current_profile';
  if (type === 'wizardWriteAction') return ['install_now','done','finish_without_optionals','update_current_profile','download_update'].includes(value);
  if (type === 'wizardPositive') return Number.isSafeInteger(value) && value > 0;
  if (type === 'wizardOptionalPositive') return value === null || (Number.isSafeInteger(value) && value > 0);
  if (type === 'wizardBoolean') return typeof value === 'boolean';
  if (type === 'wizardTrue') return value === true;
  if (type === 'wizardFalse') return value === false;
  if (type === 'wizardReadSchema') return value === 'collection-wizard-readiness/1';
  if (type === 'wizardReadStatus') return ['ready', 'held', 'idle', 'ambiguous'].includes(value);
  if (type === 'wizardAction') return ['install_now', 'done', 'finish_without_optionals'].includes(value);
  if (type === 'wizardOptionalAction') return value === null || ['install_now', 'done', 'finish_without_optionals'].includes(value);
  if (type === 'wizardTransition') return ['started', 'finished'].includes(value);
  if (type === 'wizardPhase') return value === null || ['start', 'finish'].includes(value);
  if (type === 'wizardReason') return value === null || (typeof value === 'string' && /^COLLECTION_WIZARD_[A-Z0-9_]{1,100}$/.test(value));
  if (type === 'assessmentSchema') return value === ASSESSMENT_SCHEMA;
  if (type === 'assessmentReadStatus') return ['ok','partial'].includes(value);
  if (type === 'assessmentStatus') return ASSESSMENT_STATUSES.includes(value);
  if (type === 'assessmentReason') return ASSESSMENT_REASONS.includes(value);
  if (type === 'installDiagnosticSchema') return ['install-diagnostics/1','install-diagnostic-record/1'].includes(value);
  if (type === 'installDiagnostic_phase') return PHASES.includes(value);
  if (type === 'installDiagnostic_state') return STATES.includes(value);
  if (type === 'installDiagnostic_reason') return REASONS.includes(value);
  if (type === 'installDiagnostic_waitReason') return WAITS.includes(value);
  if (type === 'nativePreflightSchema') return value === 'native-preflight/1';
  if (type === 'nativePreflightStatus') return ['ok', 'partial'].includes(value);
  if (type === 'nativeAppVersion') return value.length <= 128 && /^\d{1,4}(?:\.\d{1,6}){2,3}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,63})?(?:\+[0-9A-Za-z][0-9A-Za-z.-]{0,31})?$/.test(value);
  if (type === 'nativeTypeId') return /^[A-Za-z0-9_-]{0,128}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
  if (type === 'nativePreflightCode') return /^NATIVE_PREFLIGHT_(?:APP_VERSION|UPDATER)_(?:TIMEOUT|INVALID|UNAVAILABLE)$/.test(value);
  if (type === 'nativeStagingCode') return /^NATIVE_PREFLIGHT_STAGING_TAG_(?:MISSING|UNAVAILABLE|UNSAFE|CHANGED)$/.test(value);
  if (type === 'nativeStagingStatus') return ['missing','present','unknown'].includes(value);
  if (type === 'nativeUpdaterState') return ['disabled', 'idle', 'checking', 'available', 'downgrade-offered', 'downloading', 'staged', 'error'].includes(value);
  if (type === 'nativeExtensionsCode') return /^NATIVE_PREFLIGHT_EXTENSIONS_(?:UNAVAILABLE|INVALID|LIMIT|CHANGED)$/.test(value);
  if (type === 'nativeExtensionId') return value.length > 0 && value.length <= 192 && !/[\x00-\x1f\x7f\\/:?*"<>]/.test(value);
  if (type === 'nativeExtensionPath') return value.length > 0 && value.length <= 1024 && path.isAbsolute(value) && !/[\x00-\x1f\x7f?*]/.test(value);
  if (type === 'nativeExtensionVersion') return value.length > 0 && value.length <= 80 && /^[A-Za-z0-9.+_-]+$/.test(value);
  if (type === 'nativeExtensionUndefined') return value === 'undefined';
  if (type === 'nativeExtensionEnabled') return value === 'failed';
  if (type === 'downloadId') return validDownloadId(value);
  if (type === 'trackedOriginalMD5') return /^[a-f0-9]{32}$/.test(value);
  if (type === 'trackedOriginalFormat') return ['zip','7z','rar4','rar5'].includes(value);
  if (type === 'dialogIdentity') return value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
  if (type === 'protocol') return value === 'vortex-agent/1';
  if (type === 'verificationRequired') return value === VERIFICATION;
  if (type === 'cloneName') return typeof value === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,62}[A-Za-z0-9])?$/.test(value);
  if (type === 'operation') return isOperation(value);
  if (type === 'extensionVersion') return value === '1.1.0';
  if (type === 'targetVortexVersion') return value === '2.7.2.0';
  // Vortex preserves an empty version when native metadata is unknown. Do not
  // fail an entire inventory or invent a version for that legitimate record.
  if (type === 'version') return value.length <= 200 && !/[\r\n\0]/.test(value);
  if (type === 'security') return value === 'per-user-DPAPI-bearer';
  if (type === 'requestId') return /^[a-zA-Z0-9_-]{8,80}$/.test(value);
  if (type === 'filesystemId') return /^\d+:\d+$/.test(value);
  if (type === 'sha256') return /^[a-f0-9]{64}$/.test(value);
  if (type === 'at') return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value);
  if (type === 'absolutePath') return path.isAbsolute(value);
  if (type === 'relativePath') return value.length > 0 && !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..');
  return value.length > 0 && value.length <= 200 && !/[\r\n\0]/.test(value);
}
function exactPlanKeys(row,keys) {
  return row && typeof row==='object' && !Array.isArray(row)
    && Object.keys(row).length===keys.length && keys.every(key=>Object.hasOwn(row,key));
}
function curatedPlanContext(context) {
  const roots=['gamePath','stagingPath','downloadPath'];
  const validId=id=>typeof id==='string' && id.length>0 && id.length<=200 && !/[\x00-\x1f]/.test(id);
  return exactPlanKeys(context,['gameId','profileId',...roots,'filesystemIds']) && context.gameId==='cyberpunk2077'
    && validId(context.profileId) && exactPlanKeys(context.filesystemIds,roots)
    && roots.every(key=>validId(context[key]) && /^[a-z]:[\\/]/i.test(context[key])
      && typeof context.filesystemIds[key]==='string');
}
function assertSwitchReview(value) {
  const pins=['stateSHA256','lifecycleSHA256','deploymentManifestSHA256','switchFilesSHA256'];
  insist(exactPlanKeys(value,['status','nativeEffects','plan',...pins]) && value.status==='review_required'
    && value.nativeEffects===false && curatedPlanContext(value.plan?.context) && validSwitchPlan(value.plan)
    && pins.every(key=>typeof value[key]==='string' && validOperational('sha256',value[key])),
    'OWNER_SWITCH_PLAN_NOT_CURATED');
}
function assertTrackedBatchPlan(value) {
  insist(exactPlanKeys(value,['version','context','initialStateSHA256','steps','deploy'])
    && value.version===2 && value.deploy===null && typeof value.initialStateSHA256==='string'
    && curatedPlanContext(value.context), 'TRACKED_BATCH_PLAN_NOT_CURATED');
  validateBatchSteps(value.steps);
}
const cleanupDownloadId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
function cleanupInventoryField(value,trail,item) {
  if (typeof item!=='string') return false;
  const [list,index,key,pin]=trail;
  // A DEV preflight returns the reviewed group instead of the full inventory.
  if (value?.nativeEffects===false && value.verified===true) {
    return exactPlanKeys(value,['nativeEffects','verified','requestId','modIds','payloadFilesVerified'])
      && Number.isSafeInteger(value.payloadFilesVerified) && value.payloadFilesVerified>0
      && typeof value.requestId==='string' && validOperational('requestId',value.requestId)
      && Array.isArray(value.modIds) && value.modIds.length>=1 && value.modIds.length<=8
      && Array.from(value.modIds).every(isLocalDevName)
      && (trail.length===1 && list==='requestId' || trail.length===2 && list==='modIds');
  }
  if (value?.metadataOnly!==true || value.removalSupported!==false || value.gameId!=='cyberpunk2077'
    || !Array.isArray(value.rows) || !Array.isArray(value.archives)) return false;
  if (trail.length===1) return list==='gameId' || list==='profileId' && /^[A-Za-z0-9_-]{1,200}$/.test(item);
  if (!['rows','archives'].includes(list)) return false;
  const row=value[list][index], candidate=list==='rows'?'needs_dev_review':'needs_review';
  if (!Array.isArray(row?.reasons) || !['held',candidate].includes(row.status)) return false;
  if (trail.length===4 && list==='rows' && key==='initialCacheProof')
    return ['recordSHA256','initialSHA256','unknownSHA256'].includes(pin) && validOperational('sha256',item);
  if (trail.length!==3) return false;
  if (key==='status') return true;
  if (list==='rows' ? !isLocalDevName(row.modId) : row.status!==candidate) return false;
  if (key==='modId') return list==='rows';
  return key==='downloadId' && cleanupDownloadId(item);
}
// Native state observations can also contain unfamiliar strings. Only the
// known labels in their original arrays are compared verbatim by plan checks.
function observedState(value,kind,trail,item) {
  if (typeof item!=='string') return false;
  const [list,,field]=trail;
  if (kind==='reconcile_operation') return trail.length===3 && list==='download'
    && Array.isArray(value?.download) && field==='state' && (INVENTORY_STATES.includes(item) || TERMINAL.has(item));
  if (kind==='read_mod_lifecycle') return trail.length===3 && list==='mods'
    && Array.isArray(value?.mods) && field==='installationState' && item==='installed';
  if (kind==='list_downloads') return Array.isArray(value) && trail.length===2
    && trail[1]==='state' && INVENTORY_STATES.includes(item);
  return (kind==='list_mods' && Array.isArray(value) && trail.length===2 && trail[1]==='installationState'
    || kind==='read_inventory_page' && value?.kind==='list_mods' && Array.isArray(value.rows)
      && trail.length===3 && list==='rows' && field==='installationState')
    && ['installed','installing','downloaded','unknown'].includes(item);
}
function safe(value, api, kind = 'display', additionalCredentials = []) {
  if (kind==='read_tracked_nexus_batch_plan') assertTrackedBatchPlan(value);
  if (kind==='read_installed_switch_plan') assertSwitchReview(value);
  const cleanup=kind==='apply_cleanup_batch' || kind==='read_cleanup_batch';
  if (cleanup) insist(validCleanupReport(value,kind)
    && (value.status!=='held' || /^[A-Z][A-Z_0-9]{1,149}$/.test(value.code)), 'OPERATIONAL_VALUE_NOT_CURATED');
  const credentials = new Set(), accountStrings = new Set(), privateNodes = new WeakSet();
  for (const value of additionalCredentials) if (typeof value === 'string' && value.length) credentials.add(value);
  const collect = (item, strings, credentialsOnly = false) => {
    if (typeof item === 'string' && item.length) strings.add(item);
    else if (item && typeof item === 'object') {
      privateNodes.add(item);
      for (const [key, child] of Object.entries(item)) {
        if (!credentialsOnly || /token|credential|cookie|(?:api)?key|password|authorization/i.test(key)) collect(child, strings);
        else if (child && typeof child === 'object') collect(child, strings, true);
      }
    }
  };
  if (api) {
    const state = api.getState();
    collect(state.confidential, credentials);
    collect(state.persistent?.nexus?.userInfo, accountStrings);
    collect(state.persistent?.nexus?.userInfo, credentials, true);
  }
  const active = new WeakSet();
  const walk = (item, trail = []) => {
    if (item && typeof item === 'object') insist(!privateNodes.has(item), 'ACCOUNT_DATA_NOT_CURATED');
    const key = trail.at(-1) || '';
    if (/token|credential|cookie|apikey|password|authorization|url|^(?:userInfo|account|username|email|userId)$/i.test(key)) return '[redacted]';
    // Account names can overlap fixed states and reviewed identifiers.
    // Keep error codes and arbitrary text under normal redaction.
    if (observedState(value,kind,trail,item)
      || kind==='read_cleanup_inventory' && cleanupInventoryField(value,trail,item)
      || cleanup && (trail.length===1 && ['status','reviewSHA256'].includes(key)
        || trail.length===3 && trail[0]==='results' && ['requestId','downloadId','status'].includes(key))) {
      insist(![...credentials].some(secret=>item.includes(secret)), 'OPERATIONAL_SECRET_OVERLAP');
      return item;
    }
    // Only these named receipt producers may inherit the native-dialog field
    // contract. A random object/key or another operation keeps its old policy.
    let policyKind=kind,policyTrail=trail;
    if (kind === 'read_inventory_page' && ['list_mods','list_downloads'].includes(value?.kind)
        && trail[0] === 'rows') {
      policyKind = value.kind;
      policyTrail = trail.slice(1);
    }
    if(['receipt','operation_status'].includes(kind)&&value?.operation==='respond_native_dialog')policyKind=value.operationCompleted===false&&Object.hasOwn(value,'errorCode')&&!Object.hasOwn(value,'schema')?'native_dialog_failure':'respond_native_dialog';
    if(kind==='reconcile_operation'&&['attempt','completion','failure','interlock'].includes(trail[0])&&value?.[trail[0]]?.operation==='respond_native_dialog'){const record=value[trail[0]];policyKind=record.operationCompleted===false&&Object.hasOwn(record,'errorCode')&&!Object.hasOwn(record,'schema')?'native_dialog_failure':'respond_native_dialog';policyTrail=trail.slice(1);}
    const type = kind === 'read_inventory_page' && policyKind === 'list_downloads'
      && policyTrail.length === 2 && policyTrail[1] === 'state' ? 'inventoryState' : operational(policyKind, policyTrail);
    if (type==='sha256' && TRACKED_ARCHIVES.some(route=>route.plan===kind))
      insist(typeof item==='string','OPERATIONAL_VALUE_NOT_CURATED');
    if (['previousStateSHA256','stateSHA256','archiveGenerationSHA256'].includes(key) && (kind==='reconcile_operation' ? trail.length===2 && trail[0]==='completion' : trail.length===1)) {
      const operation=kind==='reconcile_operation' ? value.completion?.operation
        : ['receipt','operation_status'].includes(kind) ? value.operation : kind;
      if (operation==='set_mods_enabled' && key!=='archiveGenerationSHA256'
        || key!=='previousStateSHA256' && TRACKED_ARCHIVES.some(route=>route.install===operation)) {
        insist(typeof item==='string' && validOperational('sha256',item),'OPERATIONAL_VALUE_NOT_CURATED');
        insist(![...credentials].some(secret=>item.includes(secret)), 'OPERATIONAL_SECRET_OVERLAP');
        return item;
      }
    }
    if (type === 'dialogIdentity') {
      insist(typeof item === 'string' && validOperational(type,item) && !new RegExp(URI.source,'i').test(item), 'OPERATIONAL_VALUE_NOT_CURATED');
      insist(![...credentials].some(secret=>item.includes(secret)), 'OPERATIONAL_SECRET_OVERLAP'); return item;
    }
    if (type === 'dialogOldModIds') {
      insist(Array.isArray(item) && item.length > 0 && item.length <= 100
        && item.every(id => typeof id === 'string' && validOperational('dialogIdentity', id) && !new RegExp(URI.source, 'i').test(id))
        && new Set(item).size === item.length, 'OPERATIONAL_VALUE_NOT_CURATED');
      insist(!item.some(id => [...credentials].some(secret => id.includes(secret))), 'OPERATIONAL_SECRET_OVERLAP');
      return [...item];
    }
    if(type&&['modFPRecords','modFPRecord','modFPFields','modFPRules','modFPBaselineOrder'].includes(type))insist(validOperational(type,item),'OPERATIONAL_VALUE_NOT_CURATED');
    else if (type && (type === 'verificationRequired' || type === 'privateStartReadiness' || type.startsWith('privatePatch') || type.startsWith('wizard') || type.startsWith('nativeDialog')
      || type.startsWith('modFP') || type.startsWith('collectionActivity') || type.startsWith('collectionDiagnosis'))) {
      insist(validOperational(type, item), 'OPERATIONAL_VALUE_NOT_CURATED');
      insist(![...credentials].some(secret => String(item).includes(secret)), 'OPERATIONAL_SECRET_OVERLAP');
      return item;
    }
    if (item && typeof item === 'object') {
      insist(!active.has(item), 'SERIALIZATION_CYCLE_NOT_CURATED');
      active.add(item);
      const out = Array.isArray(item) ? item.map((child, index) => walk(child, [...trail, String(index)]))
        : Object.fromEntries(Object.entries(item).map(([key, child]) => {
          insist(![...credentials].some(secret => key.includes(secret)) && !new RegExp(URI.source, 'i').test(key), 'PROPERTY_KEY_NOT_CURATED');
          return [key, walk(child, [...trail, key])];
        }));
      active.delete(item); return out;
    }
    if (typeof item !== 'string') return item;
    if (type) {
      // Credential overlap is NOT account-name overlap: do not return or persist
      // a broken identifier, and do not exempt even a one-character real secret.
      insist(![...credentials].some(secret => item.includes(secret)), 'OPERATIONAL_SECRET_OVERLAP');
      insist(validOperational(type, item) && !new RegExp(URI.source, 'i').test(item), 'OPERATIONAL_VALUE_NOT_CURATED');
      return item;
    }
    let text = item;
    for (const secret of [...credentials, ...accountStrings]) text = text.split(secret).join('[redacted]');
    return text.replace(URI, '[redacted-uri]');
  };
  return JSON.parse(JSON.stringify(walk(value ?? null)));
}
function publicErrorCode(error, api, credentials = []) {
  const code = /^[A-Z][A-Z0-9_]+$/.test(error?.message || '') ? error.message : 'VORTEX_OPERATION_FAILED';
  if (['OPERATIONAL_SECRET_OVERLAP', 'OPERATIONAL_VALUE_NOT_CURATED', 'ACCOUNT_DATA_NOT_CURATED', 'PROPERTY_KEY_NOT_CURATED'].includes(code)) return code;
  try { return safe({ message: code }, api, 'display', credentials).message === code ? code : 'VORTEX_OPERATION_FAILED'; }
  catch { return 'VORTEX_OPERATION_FAILED'; }
}
module.exports = { safe, publicErrorCode };
