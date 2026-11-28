'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareBundleRules, verifyBundleSession } = require('./collection-wizard-bundles.cjs');

function bundle(type, tag, ignored) {
  const fileExpression = tag + '.zip';
  return { type, ignored, phase: 0, downloadHint: undefined, installerChoices: undefined,
    reference: { tag, fileExpression, fileMD5: undefined },
    extra: { localPath: 'bundled\\' + fileExpression, fileOverrides: undefined } };
}

function fixture(ignored) {
  const rules = [bundle('requires', 'first'), bundle('recommends', 'extra', ignored), bundle('requires', 'last')];
  const plan = prepareBundleRules(rules);
  const session = { totalRequired: 2, totalOptional: 1, mods: {
    requires_first: { rule: rules[0], type: 'requires', status: 'installed', modId: 'first' },
    recommends_extra: { rule: rules[1], type: 'recommends', status: 'ignored' },
    requires_last: { rule: rules[2], type: 'requires', status: 'installed', modId: 'last' },
  } };
  return { rules, plan, session };
}

for (const ignored of [undefined, false, true]) {
  test('fresh start projects only the missing optional flag from ' + ignored, () => {
    const { rules, plan } = fixture(ignored);
    assert.deepEqual(plan, { rules: [rules[0], { ...rules[1], ignored: true }, rules[2]],
      requiredIds: ['requires_first', 'requires_last'], optionalId: 'recommends_extra' });
    assert.equal(rules[1].ignored, ignored);
  });
}

test('no missing optional plan for unsupported rule types, counts or installation details', () => {
  const { rules } = fixture();
  const [first, optional, last] = rules;
  const rejected = [
    [optional], [first, optional, bundle('recommends', 'other')],
    [first, optional, ...Array.from({ length: 8 }, (_, i) => bundle('requires', 'more' + i))],
    [{ ...first, ignored: true }, optional], [first, { ...optional, ignored: 'false' }],
    [first, { ...optional, phase: 1 }], [first, { ...optional, installerChoices: [] }],
    [first, { ...optional, fileList: {} }], [first, { ...optional, patches: {} }],
    [first, { ...optional, extra: { ...optional.extra, fileOverrides: [] } }],
    [first, { ...optional, extra: { ...optional.extra, patches: {} } }],
    [first, { ...optional, extra: { ...optional.extra, phase: 1 } }],
    [first, { ...optional, extra: { ...optional.extra, rules: [] } }],
    [first, { ...optional, extra: { ...optional.extra, onlyIfFulfillable: true } }],
    [first, { ...optional, reference: { ...optional.reference, md5Hint: 'old-archive' } }],
    [first, { ...optional, reference: { ...optional.reference, fileExpression: 'LPT3.zip' },
      extra: { ...optional.extra, localPath: 'bundled/LPT3.zip' } }],
    [first, { ...optional, downloadHint: { mode: 'manual' } }],
    [first, { ...optional, reference: { ...optional.reference, repo: { modId: 1 } } }],
    [first, { ...optional, extra: { localPath: 'bundled/another.zip' } }],
    [first, { ...optional, reference: { ...optional.reference, tag: first.reference.tag } }],
    [first, optional, { ...last, reference: { ...last.reference, fileExpression: 'FIRST.ZIP' },
      extra: { ...last.extra, localPath: 'bundled/FIRST.ZIP' } }],
  ];
  for (const rows of rejected) assert.equal(prepareBundleRules(rows), null);
});

test('stock snapshot may retain the old optional rule while durable rules record its skip', () => {
  const { plan, session } = fixture(false);
  assert.equal(session.mods.recommends_extra.rule.ignored, false);
  assert.equal(plan.rules[1].ignored, true);
  assert.equal(verifyBundleSession(session, plan), true);
  assert.equal(verifyBundleSession(session, plan, { complete: true }), true);
});

test('start can be observed while the exact required member is still installing', () => {
  const { plan, session } = fixture();
  session.mods.requires_last.status = 'installing';
  delete session.mods.requires_last.modId;
  assert.equal(verifyBundleSession(session, plan), true);
  assert.equal(verifyBundleSession(session, plan, { complete: true }), false);
});

test('finish requires installed required members and exactly the skipped optional', () => {
  const drifts = [
    s => { s.mods.requires_last.status = 'ignored'; },
    s => { s.mods.requires_last.status = 'failed'; },
    s => { delete s.mods.requires_last.modId; },
    s => { s.mods.requires_last.modId = 'first'; },
    s => { s.mods.recommends_extra.status = 'installed'; },
    s => { s.mods.recommends_extra.modId = 'stale'; },
    s => { s.mods.recommends_extra.rule = bundle('recommends', 'different'); },
    s => { s.mods.recommends_extra.rule = { ...bundle('recommends', 'different'),
      reference: { tag: 'extra', fileExpression: 'different.zip' } }; },
    s => { s.mods.requires_last.rule = { ...s.mods.requires_last.rule,
      reference: { ...s.mods.requires_last.rule.reference, versionMatch: '3.0.0' } }; },
    s => { s.mods.recommends_extra.type = 'requires'; },
    s => { delete s.mods.requires_last; s.mods.requires_replacement = {}; },
    s => { s.totalOptional = 0; },
    s => { s.totalRequired = 1; },
    s => { s.stalled = true; },
  ];
  for (const drift of drifts) {
    const { plan, session } = fixture();
    drift(session);
    assert.equal(verifyBundleSession(session, plan, { complete: true }), false);
  }
});
