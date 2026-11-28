'use strict';

const { isDeepStrictEqual } = require('node:util');

const MAX_BUNDLED_REQUIRED = 2;
const REQUIRED_STATES = new Set(['pending', 'downloading', 'downloaded', 'installing', 'installed', 'failed']);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function bundleIdentity(rule) {
  if (!record(rule) || !['requires', 'recommends'].includes(rule.type)
    || !record(rule.reference) || !record(rule.extra)
    || !(rule.ignored === undefined || typeof rule.ignored === 'boolean')
    || (rule.type === 'requires' && rule.ignored === true)
    || (rule.phase !== undefined && rule.phase !== 0)
    || rule.downloadHint !== undefined || rule.installerChoices !== undefined
    || rule.fileList !== undefined || rule.patches !== undefined
    || rule.extra.patches !== undefined || rule.extra.fileOverrides !== undefined
    || (rule.extra.phase !== undefined && rule.extra.phase !== 0)
    || rule.extra.rules !== undefined || rule.extra.onlyIfFulfillable !== undefined) return null;

  const { tag, fileExpression, repo, id, archiveId, fileMD5, md5Hint } = rule.reference;
  if (repo !== undefined || id !== undefined || archiveId !== undefined || fileMD5 !== undefined
    || md5Hint !== undefined || typeof tag !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(tag)
    || typeof fileExpression !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\.zip$/i.test(fileExpression)
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(fileExpression)
    || typeof rule.extra.localPath !== 'string') return null;

  const parts = rule.extra.localPath.split(/[\\/]/);
  if (parts.length !== 2 || parts[0] !== 'bundled' || parts[1] !== fileExpression) return null;
  return { tag, archive: fileExpression.toLowerCase(), id: rule.type + '_' + tag };
}

// On fresh stock 2.11 starts a missing optional is durably ignored after the
// initial session snapshot. The controller separately guards absence using the
// native matcher, a fresh install epoch and the exact active profile.
function prepareBundleRules(rules) {
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > MAX_BUNDLED_REQUIRED + 1) return null;
  const tags = new Set(), archives = new Set(), requiredIds = [];
  const projected = [];
  let optionalId;
  for (const rule of rules) {
    const member = bundleIdentity(rule);
    if (!member || tags.has(member.tag) || archives.has(member.archive)) return null;
    tags.add(member.tag);
    archives.add(member.archive);
    if (rule.type === 'recommends') {
      if (optionalId !== undefined) return null;
      optionalId = member.id;
      projected.push(rule.ignored === true ? rule : { ...rule, ignored: true });
    } else {
      requiredIds.push(member.id);
      projected.push(rule);
    }
  }
  if (requiredIds.length === 0 || requiredIds.length > MAX_BUNDLED_REQUIRED) return null;
  return { rules: projected, requiredIds, optionalId };
}

function verifyBundleSession(session, plan, { complete = false } = {}) {
  const optionalCount = plan.optionalId === undefined ? 0 : 1;
  if (!record(session) || !record(session.mods)
    || session.totalRequired !== plan.requiredIds.length || session.totalOptional !== optionalCount
    || (complete && session.stalled !== undefined && session.stalled !== false)
    || Object.keys(session.mods).length !== plan.requiredIds.length + optionalCount) return false;

  // The native session may keep the pre-skip rule and omit undefined keys.
  const ruleSnapshot = ({ ignored, ...rule }) => JSON.parse(JSON.stringify(rule));
  const expected = new Map(plan.rules.map(rule => [
    rule.type + '_' + rule.reference.tag, ruleSnapshot(rule),
  ]));
  const matches = (member, id) => bundleIdentity(member.rule)?.id === id
    && isDeepStrictEqual(ruleSnapshot(member.rule), expected.get(id));
  if (optionalCount) {
    if (!Object.hasOwn(session.mods, plan.optionalId)) return false;
    const optional = session.mods[plan.optionalId];
    if (optional?.type !== 'recommends' || optional.status !== 'ignored'
      || optional.modId !== undefined || !matches(optional, plan.optionalId)) return false;
  }

  const installedIds = new Set();
  for (const id of plan.requiredIds) {
    if (!Object.hasOwn(session.mods, id)) return false;
    const member = session.mods[id];
    if (member?.type !== 'requires' || !matches(member, id)
      || !REQUIRED_STATES.has(member.status) || (complete && member.status !== 'installed')) return false;
    if (member.status === 'installed') {
      if (typeof member.modId !== 'string' || !member.modId || installedIds.has(member.modId)) return false;
      installedIds.add(member.modId);
    }
  }
  return true;
}

module.exports = { prepareBundleRules, verifyBundleSession };
