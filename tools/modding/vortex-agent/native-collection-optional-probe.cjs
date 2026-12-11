'use strict';
// Fixture-only model of the stock 2.11 Collection Mods single-row Install action.
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const GAME = 'cyberpunk2077';
const PROFILE = 'native-agent-fixture';
const ARCHIVE = 'native-optional.zip';
const TAG = 'private-optional-wizard-fixture';
const PAYLOAD = 'archive/pc/mod/native_optional_probe.archive';
const SHA256 = /^[a-f0-9]{64}$/;
const attempts = new WeakSet();
const need = (value, reason) => { if (!value) throw Error('NATIVE_OWNED_OPTIONAL_' + reason); };
const basename = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_. -]{0,199}$/.test(value)
  && !value.endsWith('.') && !value.endsWith(' ');
const snapshot = value => JSON.parse(JSON.stringify(value));
const tagged = (info, tag) => info?.referenceTag === tag
  || (Array.isArray(info?.referenceTags) && info.referenceTags.includes(tag));

async function runOwnedOptionalMemberProbe({ api, actions, util, input, probe, root, modId, archiveId, session,
  finished, boundary, contained, diskProof, bounded, wait, verifyDeployment, note }) {
  need(root === input.root && root === process.env.VORTEX_AGENT_NATIVE_FIXTURE
    && process.env.VORTEX_E2E === '1' && process.env.VORTEX_E2E_HEADLESS === '1'
    && ['2.11.0', '2.12.0'].includes(input.hostVersion) && probe === input.wizardProbe && probe.manualOptional === true, 'FIXTURE_BOUNDARY');
  for (const dependency of [boundary, contained, diskProof, bounded, wait, verifyDeployment, note,
    actions?.addModRule, util?.findModByRef, api?.emitAndAwait, api?.events?.on, api?.events?.removeListener]) {
    need(typeof dependency === 'function', 'FIXTURE_DEPENDENCY');
  }
  need(!attempts.has(api), 'ATTEMPT_ALREADY_USED');
  const member = probe.optionalMember;
  need(member?.archiveName === ARCHIVE && member.tag === TAG && member.payloadPath === PAYLOAD
    && [member.archiveSha256, member.payloadSha256, probe.sha256, probe.recipeSha256]
      .every(hash => typeof hash === 'string' && SHA256.test(hash)), 'OPTIONAL_PINS');

  const state = () => api.getState();
  const currentOwner = () => state().persistent.mods[GAME]?.[modId];
  const assertIdle = () => {
    boundary();
    const live = state();
    need(live.settings?.profiles?.nextProfileId === PROFILE, 'PROFILE_SWITCH_PENDING');
    const current = live.session;
    need(current?.collections && current.collections.activeSession === undefined, 'SESSION_ACTIVE');
    need(Array.isArray(current.notifications?.dialogs) && current.notifications.dialogs.length === 0, 'NATIVE_DIALOG');
  };
  assertIdle();
  need(finished?.operationCompleted === true && finished.nativeTransitionVerified === true
    && finished.operation === 'advance_collection_wizard'
    && finished.action === 'finish_without_optionals' && finished.transition === 'finished'
    && finished.gameId === GAME && finished.profileId === PROFILE && finished.modId === modId
    && finished.archiveId === archiveId && finished.requestId === input.runId + '_wizard_finish_without_optionals', 'CLOSE_RECEIPT');
  need(session?.collectionId === modId && session.gameId === GAME && session.profileId === PROFILE
    && typeof session.sessionId === 'string' && session.sessionId && session.totalOptional === 1, 'SESSION_IDENTITY');
  const history = snapshot(session);
  const verifyHistory = () => {
    const collections = state().session.collections;
    need(collections.lastActiveSessionId === history.sessionId
      && collections.sessionHistory?.[history.sessionId]
      && isDeepStrictEqual(snapshot(collections.sessionHistory[history.sessionId]), history), 'HISTORY_CHANGED');
  };
  verifyHistory();

  const owner = currentOwner();
  need(owner?.type === 'collection' && owner.state === 'installed' && owner.archiveId === archiveId
    && basename(owner.installationPath) && Array.isArray(owner.rules), 'OWNER_IDENTITY');
  need([finished.collectionId, finished.revisionId, finished.revisionNumber]
    .every(id => Number.isSafeInteger(id) && id > 0)
    && Number(owner.attributes?.collectionId) === finished.collectionId
    && Number(owner.attributes?.revisionId) === finished.revisionId
    && Number(owner.attributes?.revisionNumber ?? owner.attributes?.version) === finished.revisionNumber, 'REVISION_IDENTITY');
  const ruleMatches = rule => rule?.type === 'recommends' && rule.reference?.tag === TAG
    && rule.reference.fileExpression === ARCHIVE
    && rule.extra?.localPath?.replaceAll('\\', '/') === 'bundled/' + ARCHIVE;
  const rulesBefore = snapshot(owner.rules);
  const optionalRules = rulesBefore.filter(rule => rule.type === 'recommends');
  const [optionalRule] = optionalRules;
  const historyOptionals = Object.values(history.mods ?? {}).filter(row => row.type === 'recommends');
  const historical = history.mods?.['recommends_' + TAG];
  // Vortex retains the pre-skip flag in the session rule snapshot, unlike the owner rule.
  const withFlag = (rule, ignored) => ({ ...rule, ignored });
  need(optionalRules.length === 1 && ruleMatches(optionalRule) && optionalRule.ignored === true
    && optionalRule.reference.id === undefined && optionalRule.reference.fileMD5 === undefined
    && optionalRule.reference.archiveId === undefined && optionalRule.reference.md5Hint === undefined
    && optionalRule.reference.repo === undefined && optionalRule.downloadHint === undefined
    && optionalRule.patches === undefined && optionalRule.extra.patches === undefined
    && optionalRule.extra.fileOverrides === undefined && optionalRule.extra.rules === undefined
    && optionalRule.extra.onlyIfFulfillable === undefined && optionalRule.extra.instructions === undefined
    && optionalRule.installerChoices === undefined && optionalRule.fileList === undefined
    && historyOptionals.length === 1 && historical === historyOptionals[0]
    && historical.status === 'ignored' && historical.modId === undefined && historical.phase === 666
    && ruleMatches(historical.rule) && isDeepStrictEqual(withFlag(historical.rule, true), optionalRule), 'IGNORED_MEMBER');

  const originalModIds = new Set(Object.keys(state().persistent.mods[GAME]));
  const originalDownloads = state().persistent.downloads.files;
  const originalDownloadIds = new Set(Object.keys(originalDownloads));
  const otherProfiles = () => Object.fromEntries(Object.entries(state().persistent.profiles).filter(([id]) => id !== PROFILE));
  const originalOtherProfiles = snapshot(otherProfiles());
  const targetFlags = () => state().persistent.profiles[PROFILE]?.modState;
  need(targetFlags() && state().persistent.profiles[PROFILE].gameId === GAME, 'PROFILE_STATE');
  const originalTargetFlags = snapshot(targetFlags());
  const rootStage = contained(path.join(input.stage, owner.installationPath));
  const source = diskProof(contained(path.join(rootStage, 'bundled', ARCHIVE)));
  const recipe = diskProof(contained(path.join(rootStage, 'collection.json')));
  const rootArchive = diskProof(contained(probe.collectionPath));
  need(source.sha256 === member.archiveSha256 && recipe.sha256 === probe.recipeSha256 && rootArchive.sha256 === probe.sha256, 'SOURCE_BYTES');
  const target = contained(path.join(input.game, PAYLOAD));
  const archiveDestination = contained(path.join(input.downloads, ARCHIVE));
  const legacyDestination = contained(path.join(input.downloads, ARCHIVE + '.7z'));
  need(!fs.existsSync(target) && !fs.existsSync(archiveDestination) && !fs.existsSync(legacyDestination)
    && !Object.values(originalDownloads).some(download => tagged(download.modInfo, TAG)
      || [ARCHIVE, ARCHIVE + '.7z'].includes(download.localPath?.toLowerCase()))
    && util.findModByRef(optionalRule.reference, state().persistent.mods[GAME]) === undefined, 'OPTIONAL_ALREADY_PRESENT');

  const selected = withFlag(optionalRule, false);
  const wantedRules = rulesBefore.map(rule => rule === optionalRule ? selected : rule);
  let recommendationEvents = 0;
  const memberEvents = [];
  const sawPass = (game, ownerId, recommendations) => {
    if (game === GAME && ownerId === modId && recommendations === true) recommendationEvents++;
  };
  const sawInstall = (game, importedId, installedId) => {
    const row = state().persistent.mods[GAME]?.[installedId];
    if (game === GAME && tagged(row?.attributes, TAG) && memberEvents.length < 2) memberEvents.push({ importedId, installedId });
  };
  api.events.on('did-install-dependencies', sawPass);
  api.events.on('did-install-mod', sawInstall);
  try {
    assertIdle();
    verifyHistory();
    need(isDeepStrictEqual(snapshot(currentOwner().rules), rulesBefore)
      && isDeepStrictEqual(diskProof(source.path), source), 'INPUT_CHANGED');
    attempts.add(api);
    note('manual-optional-attempt', { tag: TAG, profileId: PROFILE, modId, archiveId, source, recipe,
      finishedRequestId: finished.requestId, historicalSessionId: history.sessionId });

    // CollectionPageView.installManually clears exactly the selected live rule.
    // Its session resync is a no-op because the stock action requires no active session.
    api.store.dispatch(actions.addModRule(GAME, modId, selected));
    assertIdle();
    const liveRules = currentOwner().rules;
    need(isDeepStrictEqual(snapshot(liveRules), wantedRules), 'SELECTED_RULE_CHANGED');
    const liveRule = liveRules.find(ruleMatches);
    // CollectionList.installManually uses the public recommendations route for this single rule.
    await bounded(api.emitAndAwait('install-from-dependencies', modId, [liveRule], true, PROFILE), 'NATIVE_OWNED_OPTIONAL_INSTALL_TIMEOUT');

    const readInstalled = () => {
      assertIdle();
      verifyHistory();
      const rows = Object.entries(state().persistent.mods[GAME]).filter(([, item]) => tagged(item?.attributes, TAG));
      need(rows.length <= 1 && memberEvents.length <= 1 && recommendationEvents <= 1, 'INSTALL_AMBIGUOUS');
      if (rows.length !== 1 || memberEvents.length !== 1 || recommendationEvents !== 1) return null;
      const [installedId, installed] = rows[0];
      const importedId = installed.archiveId;
      need(installed.id === installedId && !originalModIds.has(installedId) && installedId !== modId
        && typeof importedId === 'string' && importedId.length > 0 && !originalDownloadIds.has(importedId)
        && memberEvents[0].installedId === installedId && memberEvents[0].importedId === importedId, 'INSTALLED_EVENT_IDENTITY');
      const download = state().persistent.downloads.files[importedId];
      if (installed.state !== 'installed' || download?.state !== 'finished' || targetFlags()?.[installedId]?.enabled !== true) return null;
      need(basename(installed.installationPath) && installed.installationPath !== owner.installationPath
        && download.localPath === ARCHIVE && Array.isArray(download.game) && download.game.includes(GAME)
        && tagged(download.modInfo, TAG), 'DOWNLOAD_IDENTITY');
      const imported = diskProof(archiveDestination);
      const staged = diskProof(contained(path.join(input.stage, installed.installationPath, PAYLOAD)));
      need(imported.sha256 === member.archiveSha256 && imported.size === source.size
        && staged.sha256 === member.payloadSha256 && isDeepStrictEqual(diskProof(source.path), source), 'INSTALLED_BYTES');
      const flags = snapshot(targetFlags());
      delete flags[installedId];
      need(isDeepStrictEqual(flags, originalTargetFlags) && isDeepStrictEqual(snapshot(otherProfiles()), originalOtherProfiles), 'PROFILE_DRIFT');
      const current = currentOwner();
      need(current?.archiveId === archiveId && current.installationPath === owner.installationPath
        && isDeepStrictEqual(snapshot(current.rules), wantedRules)
        && isDeepStrictEqual(diskProof(recipe.path), recipe), 'OWNER_CHANGED');
      return { installedId, importedId, installationPath: installed.installationPath, imported, staged };
    };

    let installed;
    await wait(() => (installed = readInstalled()) !== null, 'NATIVE_OWNED_OPTIONAL_INSTALL_UNVERIFIED');
    const evidence = { ...installed, tag: TAG, profileId: PROFILE, gameId: GAME, payloadPath: PAYLOAD,
      payloadSha256: member.payloadSha256, target, rootModId: modId, historicalSessionId: history.sessionId };
    const independent = await verifyDeployment(evidence);
    const afterDeploy = readInstalled();
    // A successful deployment can add a hardlink to the same staged generation.
    need(afterDeploy && isDeepStrictEqual(afterDeploy, { ...installed,
      staged: { ...installed.staged, links: afterDeploy.staged.links } }), 'INSTALL_CHANGED_DURING_DEPLOYMENT');
    const deployed = diskProof(target);
    const staged = diskProof(installed.staged.path);
    need(independent?.manifestSource === installed.installationPath && isDeepStrictEqual(independent.deployed, deployed)
      && deployed.sha256 === member.payloadSha256 && staged.sha256 === member.payloadSha256
      && deployed.filesystemId === staged.filesystemId && deployed.links >= 2 && staged.links >= 2, 'DEPLOYMENT_UNVERIFIED');
    const result = { ...evidence, staged, deployed, manifestSource: independent.manifestSource,
      targetProfileEnabled: true, priorWizardHistoryVerified: true };
    note('manual-optional-verified', result);
    return result;
  } finally {
    api.events.removeListener('did-install-dependencies', sawPass);
    api.events.removeListener('did-install-mod', sawInstall);
  }
}

module.exports = { runOwnedOptionalMemberProbe };
