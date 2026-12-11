'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');

const GAME = 'cyberpunk2077';
const MEMBER = 'Private Required Patch Member';
const ARCHIVE = 'native-required-patch.zip';
const TAG = 'private-required-vortex-byte-patch';
const RELATIVE_FILES = ['alpha', 'beta'].map(name => 'archive/pc/mod/native_patch_' + name + '.archive');
const HEX = /^[a-f0-9]{64}$/;
const need = (value, code) => { if (!value) throw Error('NATIVE_OWNED_PATCH_' + code); };

function validateFiles(rows, crcMismatch) {
  need(Array.isArray(rows) && rows.length === RELATIVE_FILES.length, 'FILE_SET');
  for (const [index, row] of rows.entries()) {
    const expectPatched = !(crcMismatch && index === 1);
    need(row && row.relativePath === RELATIVE_FILES[index]
      && row.patchPath === 'patches/' + MEMBER + '/' + row.relativePath + '.diff'
      && /^[0-9A-F]{8}$/.test(row.sourceCrc32) && /^[0-9A-F]{8}$/.test(row.recipeCrc32)
      && row.expectPatched === expectPatched && (row.sourceCrc32 === row.recipeCrc32) === expectPatched
      && [row.sourceSha256, row.expectedSha256, row.patchSha256].every(value => typeof value === 'string' && HEX.test(value))
      && row.sourceSha256 !== row.expectedSha256 && row.sourceSize === row.expectedSize
      && Number.isSafeInteger(row.sourceSize) && row.sourceSize > 0 && row.sourceSize <= 65536, 'FILE_PIN');
  }
}

function observeFile(file) {
  const stamp = stat => [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs, stat.nlink].join(':');
  let initial;
  try {
    initial = fs.lstatSync(file, {bigint: true});
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  need(initial.isFile() && !initial.isSymbolicLink() && initial.size <= 65536n, 'UNSAFE_FILE');
  const fd = fs.openSync(file, 'r');
  try {
    const lastPath = () => fs.lstatSync(file, {bigint: true});
    need(stamp(fs.fstatSync(fd, {bigint: true})) === stamp(initial), 'OPEN_GENERATION');
    const bytes = fs.readFileSync(fd);
    need(BigInt(bytes.length) === initial.size && stamp(fs.fstatSync(fd, {bigint: true})) === stamp(initial)
      && stamp(lastPath()) === stamp(initial), 'READ_GENERATION');
    return {sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length,
      id: [initial.dev, initial.ino].join(':'), links: Number(initial.nlink)};
  } finally { fs.closeSync(fd); }
}

function classify(rows, sample) {
  need(sample.length === rows.length, 'SAMPLE_SIZE');
  return rows.map((row, index) => {
    const {staged, deployed} = sample[index];
    const value = candidate => !candidate ? 'absent'
      : candidate.size !== row.expectedSize ? 'unexpected'
        : candidate.sha256 === row.expectedSha256 ? 'expected'
          : candidate.sha256 === row.sourceSha256 ? 'original' : 'unexpected';
    return {relativePath: row.relativePath, staged: value(staged), deployed: value(deployed),
      hardlinked: Boolean(staged && deployed && staged.id === deployed.id && staged.links >= 2 && deployed.links >= 2)};
  });
}

async function runOwnedPatchProbe({api, input, probe, owner, modId, archiveId, boundary, contained, inspect, note}) {
  need(process.env.VORTEX_AGENT_NATIVE_FIXTURE === input.root
    && process.env.VORTEX_E2E === '1' && process.env.VORTEX_E2E_HEADLESS === '1'
    && ['2.11.0', '2.12.0'].includes(input.hostVersion) && probe.binaryPatchOnly === true, 'FIXTURE_BOUNDARY');
  boundary();
  const rows = probe.binaryPatchFiles;
  const crcMismatch = probe.crcMismatch === true;
  need(probe.crcMismatch === undefined || typeof probe.crcMismatch === 'boolean', 'CRC_MODE');
  validateFiles(rows, crcMismatch);
  const expectedPatches = Object.fromEntries(rows.map(row => [row.relativePath, row.recipeCrc32]));
  const profileId = 'native-agent-fixture';
  const state = () => api.getState();
  const currentSession = () => state().session.collections.activeSession;
  const currentMod = () => state().persistent.mods[GAME]?.[modId];
  const ownedDirectory = directory => {
    need(typeof directory === 'string' && /^[^\\/:]+$/.test(directory) && directory !== '.' && directory !== '..', 'STAGE_DIRECTORY');
    return contained(path.join(input.stage, directory));
  };
  function resolveMember(id, downloadId) {
    const member = state().persistent.mods[GAME]?.[id];
    need(member?.id === id && member.archiveId === downloadId && member.state === 'installed' && !member.type, 'MEMBER_IDENTITY');
    return member;
  }
  const safeChild = (base, relative) => contained(path.join(base, ...relative.split('/')));
  const sameOwner = () => {
    boundary();
    const current = currentMod();
    need(current?.archiveId === archiveId && current.id === modId && current.type === 'collection'
      && current.installationPath === owner.installationPath, 'OWNER_DRIFT');
    const rules = current.rules;
    need(rules?.length === 1, 'RULE_COUNT');
    const rule = rules[0];
    need(rule.type === 'requires' && rule.phase === 0 && rule.reference?.description === MEMBER
      && rule.reference?.tag === TAG && rule.reference?.fileExpression === ARCHIVE && !rule.reference?.repo
      && rule.extra?.localPath?.split(/[\\/]/).join('/') === 'bundled/' + ARCHIVE
      && !rule.ignored && rule.fileList === undefined && rule.installerChoices === undefined
      && rule.extra?.patches === undefined && rule.extra?.fileOverrides === undefined
      && isDeepStrictEqual(rule.patches, expectedPatches), 'RULE_DRIFT');
    return current;
  };
  const ownerStage = ownedDirectory(sameOwner().installationPath);
  need(HEX.test(probe.memberArchiveSha256)
    && observeFile(safeChild(ownerStage, 'bundled/' + ARCHIVE))?.sha256 === probe.memberArchiveSha256, 'BUNDLED_ARCHIVE_SHA');
  for (const row of rows)
    need(observeFile(safeChild(ownerStage, row.patchPath))?.sha256 === row.patchSha256, 'DIFF_SHA');
  const embedded = state().persistent.downloads.files[archiveId]?.modInfo?.nexus;
  need(embedded?.collectionInfo?.name === probe.collectionName && embedded.ids?.revisionNumber === 1
    && embedded.ids.revisionId === embedded.revisionInfo?.id && embedded.revisionInfo?.modFiles?.length === 0, 'OFFLINE_METADATA');

  const sleep = () => new Promise(resolve => setTimeout(resolve, 100));
  async function waitFor(fn, code) {
    const deadline = Date.now() + 45000;
    for (;;) {
      const value = fn();
      if (value) return value;
      need(Date.now() < deadline, code);
      await sleep();
    }
  }
  const translate = (...args) => api.translate(...args);
  const profile = state().persistent.profiles[profileId];
  need(profile?.gameId === GAME && profile.name === 'PRIVATE Synthetic Agent Fixture', 'PROFILE_PIN');
  const profileLabel = translate('{{name}} (Current)', { replace: { name: profile.name } });
  const observed = () => inspect(document, { t: translate, profileLabel });
  const ready = phase => {
    sameOwner();
    const result = observed();
    return result.status === 'observed' && result.phase === phase && result.name === probe.collectionName
      && result.revisionLabel === translate('Revision {{number}}{{forceRevision}}', { replace: { number: '1', forceRevision: '' } })
      && result.candidate?.element;
  };
  const capture = member => rows.map(row => ({
    staged: observeFile(safeChild(ownedDirectory(member.installationPath), row.relativePath)),
    deployed: observeFile(safeChild(input.game, row.relativePath)),
  }));
  const observations = {member: null, deploy: null, postprocess: null, failure: null};
  const nativeEvents = [];
  let sessionId;
  function observe(fn) {
    // Evidence collection must never throw into a stock listener chain.
    return (...args) => {
      try { fn(...args); } catch (error) { observations.failure ??= error.code ?? error.message; }
    };
  }
  const original = observe((gameId, downloadId, id) => {
    const active = currentSession();
    if (gameId !== GAME || id === modId || active?.collectionId !== modId) return;
    need(active.profileId === profileId && typeof active.sessionId === 'string' && active.sessionId.length > 0, 'MEMBER_SESSION');
    need(!observations.member, 'DUPLICATE_MEMBER');
    const member = resolveMember(id, downloadId);
    observations.member = {id, downloadId, installationPath: member.installationPath, sample: capture(member)};
    nativeEvents.push({event: 'did-install-mod', gameId, profileId, sessionId: active.sessionId,
      rootModId: modId, memberId: id, downloadId, at: new Date().toISOString()});
  });
  const beforeDeploy = observe((cb, gameId, deploymentProfileId, options) => {
    if (options?.isCollectionPostprocessCall !== true || !observations.member) return;
    const active = currentSession();
    need(!observations.deploy && typeof cb === 'function' && gameId === undefined && deploymentProfileId === undefined
      && active?.collectionId === modId && active.profileId === profileId
      && active.sessionId === nativeEvents[0]?.sessionId, 'DEPLOY_ORDER');
    const {id, downloadId} = observations.member;
    observations.deploy = capture(resolveMember(id, downloadId));
    nativeEvents.push({event: 'deploy-mods', gameId: GAME, profileId, sessionId: active.sessionId,
      rootModId: modId, collectionPostprocessCall: true, at: new Date().toISOString()});
  });
  const afterDeploy = observe((gameId, id) => {
    if (gameId !== GAME || id !== modId) return;
    const active = currentSession();
    need(observations.member && observations.deploy && !observations.postprocess && active?.collectionId === modId
      && active.profileId === profileId && active.sessionId === nativeEvents[0]?.sessionId, 'POSTPROCESS_ORDER');
    const {id: memberId, downloadId} = observations.member;
    observations.postprocess = capture(resolveMember(memberId, downloadId));
    nativeEvents.push({event: 'collection-postprocess-complete', gameId, profileId, sessionId: active.sessionId,
      rootModId: id, at: new Date().toISOString()});
  });
  const listeners = [['did-install-mod', original], ['deploy-mods', beforeDeploy],
    ['collection-postprocess-complete', afterDeploy]];
  for (const [event, listener] of listeners) api.events.prependListener(event, listener);
  try {
    const start = await waitFor(() => ready('start'), 'START_TIMEOUT');
    need(currentSession() === undefined && ready('start') === start, 'START_CHANGED');
    note('owned-native-patch-install-intent', {modId, archiveId});
    need(currentSession() === undefined && ready('start') === start, 'START_CHANGED');
    start.click();
    const session = await waitFor(() => {
      const candidate = currentSession();
      return candidate?.collectionId === modId && candidate.profileId === profileId && candidate.sessionId && candidate;
    }, 'SESSION_TIMEOUT');
    sessionId = session.sessionId;
    await waitFor(() => observations.failure || observations.postprocess, 'POSTPROCESS_TIMEOUT');
    need(!observations.failure && nativeEvents.length === 3
      && nativeEvents.every(event => event.sessionId === sessionId), 'OBSERVER_' + observations.failure);
    const finish = await waitFor(() => ready('finish'), 'FINISH_TIMEOUT');
    const active = currentSession();
    const members = Object.values(active?.mods ?? {});
    need(active?.sessionId === sessionId && observations.member && members.length === 1
      && members[0].status === 'installed' && members[0].modId === observations.member.id
      && ready('finish') === finish, 'FINISH_CHANGED');
    const {id, downloadId, installationPath} = observations.member;
    const member = resolveMember(id, downloadId);
    const beforeDone = capture(member);
    note('owned-native-patch-done-intent', {modId, sessionId, memberId: id, beforeDone});
    need(currentSession()?.sessionId === sessionId && ready('finish') === finish, 'FINISH_CHANGED');
    finish.click();
    const history = await waitFor(() => {
      const collection = state().session.collections;
      const candidate = collection.sessionHistory?.[sessionId];
      return !collection.activeSession && collection.lastActiveSessionId === sessionId && candidate;
    }, 'HISTORY_TIMEOUT');
    need(history.collectionId === modId && history.profileId === profileId
      && Object.values(history.mods).length === 1 && Object.values(history.mods)[0].modId === id, 'HISTORY_CHANGED');
    const first = capture(resolveMember(id, downloadId));
    const stagedOriginal = classify(rows, observations.member.sample);
    const final = await waitFor(() => {
      const sample = capture(resolveMember(id, downloadId));
      return classify(rows, sample).every((file, index) => file.staged === (rows[index].expectPatched ? 'expected' : 'original')) && sample;
    }, 'PATCH_COMPLETION_TIMEOUT');
    await sleep();
    boundary();
    const settled = capture(resolveMember(id, downloadId));
    const summary = classify(rows, settled);
    need(stagedOriginal.every(file => file.staged === 'original' && file.deployed === 'absent')
      && isDeepStrictEqual(final, settled), 'BYTES_OR_GENERATION_UNSTABLE');
    note('owned-native-patch-observed', {modId, archiveId, memberId: id, downloadId, installationPath, sessionId, crcMismatch, nativeEvents,
      stagedOriginal: observations.member.sample, beforeNativeDeploy: observations.deploy, afterNativePostprocess: observations.postprocess,
      firstAfterDoneAndPostprocess: first, settled, summary,
      expectedHardlinksObserved: summary.every(file => file.staged === 'expected' && file.deployed === 'expected' && file.hardlinked)});
  } catch (error) {
    note('owned-native-patch-held', {modId, archiveId, sessionId, observations, nativeEvents});
    throw error;
  } finally {
    for (const [event, listener] of listeners) api.events.removeListener(event, listener);
  }
}

module.exports = {runOwnedPatchProbe, classify};
