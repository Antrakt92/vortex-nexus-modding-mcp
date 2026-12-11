'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { EventEmitter } = require('node:events');
const { createCollectionUpdatePromptController, getCollectionUpdatePromptController } = require('./collection-update-prompt.cjs');
const { safe } = require('./serialization.cjs');
class Element {
  constructor(tag = 'div', attrs = {}, value = '') {
    this.tag = tag; this.attrs = attrs; this.value = value; this.children = []; this.parentElement = null;
    this.ownerDocument = null; this.isConnected = true; this.disabled = false;
    this.style = { display: 'block', visibility: 'visible', opacity: '1' };
  }
  add(node) { node.parentElement = this; node.ownerDocument = this.ownerDocument; this.children.push(node); return node; }
  get textContent() { return this.value + this.children.map(child => child.textContent).join(''); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  getClientRects() { return [{}]; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  matches(selector) {
    if (selector.startsWith('#')) return this.attrs.id === selector.slice(1);
    if (selector.startsWith('.')) return selector.slice(1).split('.').every(key => (this.attrs.class ?? '').split(' ').includes(key));
    if (selector.startsWith('[')) {
      const [, key, val] = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/) ?? [];
      return key && this.getAttribute(key) !== null && (val === undefined || this.attrs[key] === val);
    }
    return this.tag === selector;
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (selector.split(',').some(part => node.matches(part))) return node; return null; }
  querySelectorAll(selector) {
    const result = []; const walk = node => { for (const child of node.children) {
      if (selector.split(',').some(part => child.matches(part))) result.push(child); walk(child);
    } }; walk(this); return result;
  }
}
function documentFixture() {
  const doc = new Element('document'); doc.ownerDocument = doc; doc.defaultView = { getComputedStyle: node => node.style }; return doc;
}
function prompt(doc) {
  const modal = doc.add(new Element('div', { id: 'install-changelog-dialog', class: 'modal', role: 'dialog' }));
  const title = modal.add(new Element('h4', { class: 'modal-title' }, 'Our Collection 12 update'));
  const body = modal.add(new Element('div', { class: 'modal-body' }));
  const card = body.add(new Element('div', { class: 'collection-thumbnail' }));
  const name = card.add(new Element('div', { class: 'name no-hover' }, 'Our Collection'));
  const revision = card.add(new Element('div', { class: 'revision-number' }, 'Revision 12 ➔ 13'));
  const heading = body.add(new Element('h4', {}, 'Revision 13 Changelog'));
  const changelog = body.add(new Element('div', { class: 'changelog-scroll' }, 'untrusted Later Download Update Revision 999'));
  const footer = modal.add(new Element('div', { class: 'modal-footer' }));
  const later = footer.add(new Element('button', {}, 'Later')), button = footer.add(new Element('button', {}, 'Download Update'));
  return { modal, title, body, card, name, revision, heading, changelog, footer, later, button };
}
async function fixture(hostVersion, awaitUI = async () => {}) {
  const doc = documentFixture(), gameId = 'cyberpunk2077', profileId = 'profile';
  const state = { settings: { profiles: { nextProfileId: profileId } }, persistent: {
    profiles: { profile: { gameId } }, mods: { [gameId]: { old: { id: 'old', state: 'installed', type: 'collection',
      archiveId: 'old-archive', rules: [{ type: 'requires', reference: { id: 'member' } }],
      attributes: { collectionId: 123, collectionSlug: 'ours', version: '12', customFileName: 'Our Collection' } } } } },
    session: { collections: {}, notifications: { dialogs: [] } } };
  let clicks = 0, sourceValid = true, ui = null, prepareHook = () => {};
  const api = { events: new EventEmitter(), getState: () => state, awaitUI,
    translate: (key, opts) => key.replace(/\{\{(\w+)\}\}/g, (_, k) => opts.replace[k]) };
  const signalContinuation = ({ mutate = () => {}, options = { allowInstall: false }, redownload = 'never' } = {}) => {
    const info = { game: gameId, source: 'nexus', nexus: {
      ids: { gameId, collectionId: 123, collectionSlug: 'ours', revisionId: 456, revisionNumber: 13 },
      revisionInfo: { id: 456, revisionNumber: 13, collectionChangelog: { description: 'Changes' },
        collection: { id: 123, slug: 'ours', game: { domainName: gameId } } },
    } };
    mutate(info);
    api.events.emit('start-download', undefined, info, 'fixture.7z', () => assert.fail('Observer called native callback'),
      redownload, options);
  };
  let clickHook = () => { doc.children = []; signalContinuation(); };
  const makeAdmission = () => {
    let retained;
    const admit = async () => { await prepareHook(); assert.equal(sourceValid, true); retained = { hostVersion }; return retained; };
    admit.revalidate = proof => { assert.equal(sourceValid, true); assert.equal(proof, retained); return proof; }; return admit;
  };
  const options = { selectors: { activeGameId: () => gameId, activeProfileId: () => profileId },
    util: { renderModName: (m, opts) => m.attributes.customFileName + (opts?.version === false ? '' : ' ' + m.attributes.version) },
    getDocument: () => doc, admit: makeAdmission(), admitRead: makeAdmission(), pollMs: 1, transitionTimeoutMs: 5 };
  const controller = createCollectionUpdatePromptController(api, options); await controller.initialized;
  const args = { gameId, profileId, oldModId: 'old', collectionId: 123, collectionSlug: 'ours', revisionNumber: 13,
    requestId: 'update_prompt_request', action: 'download_update' };
  const emit = (...values) => api.events.emit('collection-update', ...values);
  function bind() { emit(gameId, 'ours', 13, 'nexus', 'old', () => {}); ui = prompt(doc); ui.button.click = () => { clicks++; clickHook(); }; }
  return { doc, state, api, options, controller, args, emit, bind, signalContinuation, get ui() { return ui; }, get clicks() { return clicks; },
    set sourceValid(v) { sourceValid = v; }, set prepareHook(v) { prepareHook = v; }, set clickHook(v) { clickHook = v; } };
}

test('late UI initialization cannot bind a collection update prompt', async t => {
  let elapsed = 1000;
  t.mock.method(require('node:perf_hooks').performance, 'now', () => elapsed);
  const f = await fixture(undefined, async () => { elapsed += 180000; });
  f.bind();
  await assert.rejects(f.controller.prepare(f.args), /BINDING_UNAVAILABLE/);
  assert.equal(f.clicks, 0);
});

test('a delayed poll cannot certify an update prompt dismissal at the deadline', async t => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args);
  f.clickHook = () => {}; f.controller.click(f.args);
  let elapsed = 1000, wall = 1000; const timers = [];
  t.mock.method(require('node:perf_hooks').performance, 'now', () => elapsed);
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(globalThis, 'setTimeout', run => { timers.push(run); });
  const result = f.controller.waitForTransition(f.args);
  assert.equal(timers.length, 1);
  f.doc.children = [];
  elapsed = wall = 1005; timers.shift()();
  await assert.rejects(result, /COLLECTION_UPDATE_PROMPT_DISMISSAL_TIMEOUT/);
  await assert.rejects(f.controller.prepare(f.args), /ACTION_CONSUMED/);
  assert.equal(f.clicks, 1);
});

test('idle readiness verifies host sources before another collection update begins',async()=>{
 const f=await fixture();const initial=await f.controller.readiness();assert.equal(initial.status,'idle');assert.equal(initial.sourceAdmitted,true);
 f.sourceValid=false;const held=await f.controller.readiness();assert.equal(held.status,'held');assert.equal(held.sourceAdmitted,false);
 assert.equal(f.clicks,0);
});
test('readiness preserves the exact shared unsupported-host code through serialization', async () => {
  const f = await fixture();
  for (const [message, expected] of [
    ['COLLECTION_WIZARD_UNREVIEWED_HOST', 'COLLECTION_WIZARD_UNREVIEWED_HOST'],
    ['Unstructured source inspection error', 'COLLECTION_UPDATE_PROMPT_SOURCE_UNAVAILABLE'],
  ]) {
    f.prepareHook = () => { throw Error(message); };
    const held = safe(await f.controller.readiness(), f.api, 'read_collection_update_prompt');
    assert.equal(held.status, 'held');
    assert.equal(held.sourceAdmitted, false);
    assert.equal(held.reason, expected);
    assert.equal(held.writesAvailable, false);
    assert.equal(f.clicks, 0);
  }
});
test('an exact bound prompt is held while a collection session or native dialog is active', async () => {
  const f = await fixture(); f.bind();
  for (const [area, field, blocker, expected] of [
    ['collections', 'activeSession', {}, 'COLLECTION_UPDATE_PROMPT_SESSION_ACTIVE'],
    ['notifications', 'dialogs', [{id: 'pending'}], 'COLLECTION_UPDATE_PROMPT_NATIVE_DIALOG_PENDING'],
  ]) {
    const state = f.state.session[area], previous = state[field];
    state[field] = blocker;
    const held = safe(await f.controller.readiness(), f.api, 'read_collection_update_prompt');
    assert.equal(held.status, 'held');
    assert.equal(held.sourceAdmitted, true);
    assert.equal(held.reason, expected);
    assert.equal(held.writesAvailable, false);
    await assert.rejects(f.controller.prepare(f.args), {message: expected});
    state[field] = previous;
    assert.equal((await f.controller.readiness()).status, 'ready');
    assert.equal(f.clicks, 0);
  }
});
test('event-bound old-to-new prompt clicks once and reports only dismissal, repeatable verification', async () => {
  const f = await fixture(); assert.equal((await f.controller.readiness()).status, 'idle'); f.bind();
  assert.equal((await f.controller.readiness()).status, 'ready'); await f.controller.prepare(f.args);
  f.controller.validate(f.args); f.controller.click(f.args); const result = await f.controller.waitForTransition(f.args);
  assert.deepEqual(result, { oldModId: 'old', collectionId: 123, collectionSlug: 'ours', revisionNumber: 13,
    action: 'download_update', nativePromptDismissalVerified: true, installationCompleted: false });
  f.controller.verifyTransition(f.args, result); f.controller.verifyTransition(f.args, result); assert.equal(f.clicks, 1);
  assert.throws(() => f.controller.click(f.args), /PREPARATION_REQUIRED/);
  f.controller.committed(f.args); assert.equal((await f.controller.readiness()).status, 'idle');
});
test('old owner may be removed and next dialog shown after click without claiming its outcome', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args);
  f.clickHook = () => { f.doc.children = []; f.signalContinuation(); delete f.state.persistent.mods.cyberpunk2077.old;
    f.doc.add(new Element('div', { class: 'modal' }, 'Another stock continuation')); };
  f.controller.click(f.args); const result = await f.controller.waitForTransition(f.args);
  assert.equal(f.controller.verifyTransition(f.args, result), true); assert.equal(result.installationCompleted, false);
});
for (const version of ['2.11.0','2.12.0']) test('admitted stock '+version+' handles the exact open Bootstrap prompt in a background renderer', async () => {
  const f = await fixture(version); f.bind();
  f.ui.modal.attrs.class = 'modal fade in';
  f.ui.modal.style.opacity = '0';
  assert.equal((await f.controller.readiness()).status, 'ready');
  await f.controller.prepare(f.args);
  f.controller.click(f.args);
  const result = await f.controller.waitForTransition(f.args);
  assert.equal(f.controller.verifyTransition(f.args, result), true);
  assert.equal(f.clicks, 1);
});
for (const [label, host, mutate] of [
  ['unreviewed patch release', '2.12.1', () => {}],
  ['legacy host without admission', '2.10.1', () => {}],
  ['modal without the open class', '2.11.0', f => { f.ui.modal.attrs.class = 'modal fade'; }],
  ['transparent button', '2.11.0', f => { f.ui.button.style.opacity = '0'; }],
  ['hidden modal', '2.11.0', f => { f.ui.modal.attrs['aria-hidden'] = 'true'; }],
  ['transparent ancestor', '2.11.0', f => { f.doc.style.opacity = '0'; }],
  ['different opening modal', '2.11.0', f => {
    f.doc.add(new Element('div', { class: 'modal fade in' })).style.opacity = '0';
  }],
]) test('transparent changelog refuses ' + label, async () => {
  const f = await fixture(host); f.bind();
  f.ui.modal.attrs.class = 'modal fade in';
  f.ui.modal.style.opacity = '0';
  mutate(f);
  assert.equal((await f.controller.readiness()).status, 'held');
  await assert.rejects(f.controller.prepare(f.args));
  assert.equal(f.clicks, 0);
});
test('preexisting prompt at constructor epoch cannot be adopted', async () => {
  const f = await fixture(); prompt(f.doc);
  const c = createCollectionUpdatePromptController(f.api, f.options); await c.initialized;
  assert.equal((await c.readiness()).status, 'held'); await assert.rejects(c.prepare(f.args), /BINDING_UNAVAILABLE/);
});
test('DOM prompt without genuine event remains unbound', async () => {
  const f = await fixture(); prompt(f.doc); await assert.rejects(f.controller.prepare(f.args), /BINDING_UNAVAILABLE/);
});
for (const [name, mutate] of [
  ['wrong collection name', f => { f.ui.name.value = 'Different'; }],
  ['wrong target revision', f => { f.ui.revision.value = 'Revision 12 ➔ 14'; }],
  ['wrong header', f => { f.ui.heading.value = 'Revision 99 Changelog'; }],
  ['unknown footer', f => { f.ui.footer.add(new Element('button', {}, 'Remove All')); }],
  ['disabled target', f => { f.ui.button.disabled = true; }],
  ['disconnected target', f => { f.ui.button.isConnected = false; }],
  ['hidden target', f => { f.ui.button.style.display = 'none'; }],
  ['duplicate prompt', f => { prompt(f.doc); }],
  ['other modal', f => { f.doc.add(new Element('div', { class: 'modal' })); }],
  ['old rules changed', f => { f.state.persistent.mods.cyberpunk2077.old.rules = []; }],
  ['old archive changed', f => { f.state.persistent.mods.cyberpunk2077.old.archiveId = 'replacement'; }],
  ['next profile changed', f => { f.state.settings.profiles.nextProfileId = 'other'; }],
  ['native question pending', f => { f.state.session.notifications.dialogs.push({}); }],
]) test(`refuses ${name} before click`, async () => {
  const f = await fixture(); f.bind(); mutate(f); await assert.rejects(f.controller.prepare(f.args)); assert.equal(f.clicks, 0);
});
test('duplicate or unrelated update events invalidate retained binding', async () => {
  for (const values of [['cyberpunk2077','ours',13,'nexus','old'],['cyberpunk2077','other',14,'nexus','old'],['other','ours',13,'nexus','old']]) {
    const f = await fixture(); f.bind(); f.emit(...values); await assert.rejects(f.controller.prepare(f.args), /BINDING_UNAVAILABLE/);
  }
});
test('asynchronous source-preparation drift is rechecked before click', async () => {
  const f = await fixture(); f.bind(); f.prepareHook = () => { f.state.settings.profiles.nextProfileId = 'other'; };
  await assert.rejects(f.controller.prepare(f.args), /CONTEXT_CHANGED/); assert.equal(f.clicks, 0);
});
test('source generation change after preparation refuses click', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args); f.sourceValid = false;
  assert.throws(() => f.controller.click(f.args)); assert.equal(f.clicks, 0);
});
test('throwing click remains consumed and cannot be repeated or re-prepared', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args); f.clickHook = () => { throw Error('NATIVE_THROW'); };
  assert.throws(() => f.controller.click(f.args), /NATIVE_THROW/); assert.equal(f.clicks, 1);
  await assert.rejects(f.controller.prepare({ ...f.args, requestId: 'another_request' }), /ACTION_CONSUMED/);
});
test('no prompt dismissal times out and cannot verify or repeat', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args); f.clickHook = () => {};
  f.controller.click(f.args); await assert.rejects(f.controller.waitForTransition(f.args), /DISMISSAL_TIMEOUT/);
  assert.equal(f.clicks, 1); assert.throws(() => f.controller.verifyTransition(f.args, {}), /DISMISSAL_UNVERIFIED/);
});
test('read admission cannot replace write proof generation', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args);
  await Promise.all([f.controller.readiness(), f.controller.readiness()]); f.controller.click(f.args);
  const result = await f.controller.waitForTransition(f.args); assert.equal(f.controller.verifyTransition(f.args, result), true);
});
test('controller getter retains per-api event observer', async () => {
  const f = await fixture(); const a = getCollectionUpdatePromptController(f.api, f.options), b = getCollectionUpdatePromptController(f.api, f.options);
  assert.equal(a,b); await a.initialized;
});

test('dismissal alone after an owned click cannot certify a stock continuation', async () => {
  const f = await fixture(); f.bind();
  // A resolver event that predates the owned click cannot prove this action.
  f.signalContinuation();
  await f.controller.prepare(f.args);
  f.clickHook = () => { f.doc.children = []; };
  f.controller.click(f.args);
  await assert.rejects(f.controller.waitForTransition(f.args), /DISMISSAL_TIMEOUT/);
  assert.equal(f.clicks, 1);
});

test('events ignored by the stock update handler do not consume an idle or bound epoch', async () => {
  const ignored = [
    ['cyberpunk2077', 'ours', 13, 'local', 'old'],
    ['cyberpunk2077', undefined, 13, 'nexus', 'old'],
    ['cyberpunk2077', 'ours', undefined, 'nexus', 'old'],
  ];
  const f = await fixture();
  for (const args of ignored) f.emit(...args);
  assert.equal((await f.controller.readiness()).status, 'idle');
  f.bind();
  for (const args of ignored) f.emit(...args);
  assert.equal((await f.controller.readiness()).status, 'ready');
  await f.controller.prepare(f.args);
  f.controller.click(f.args);
  assert.equal((await f.controller.waitForTransition(f.args)).nativePromptDismissalVerified, true);
});

test('download from another tool or revision does not certify the update prompt', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args);
  f.clickHook = () => {
    f.doc.children = [];
    for (const signal of [
      { mutate: info => { info.nexus.ids.revisionNumber = 14; info.nexus.revisionInfo.revisionNumber = 14; } },
      { mutate: info => { info.nexus.revisionInfo.id = 999; } },
      { mutate: info => { info.nexus.revisionInfo.collection.game.domainName = 'other'; } },
      { mutate: info => { delete info.nexus.revisionInfo.collectionChangelog; } },
      { options: { allowInstall: 'force' } },
      { redownload: 'always' },
    ]) f.signalContinuation(signal);
  };
  f.controller.click(f.args);
  await assert.rejects(f.controller.waitForTransition(f.args), /DISMISSAL_TIMEOUT/);
});
test('two matching acquisition requests leave the clicked update uncertain', async () => {
  const f = await fixture(); f.bind(); await f.controller.prepare(f.args);
  f.clickHook = () => { f.doc.children = []; f.signalContinuation(); f.signalContinuation(); };
  f.controller.click(f.args);
  await assert.rejects(f.controller.waitForTransition(f.args), /BINDING_UNAVAILABLE/);
  assert.equal(f.clicks, 1);
});

test('transparent stock prompt gives a distinct hold and becomes ready only after it is visible', async () => {
  const f = await fixture(); f.bind();
  f.ui.modal.style.opacity = '0';
  const held = await f.controller.readiness();
  assert.equal(held.status, 'held');
  assert.equal(held.reason, 'COLLECTION_UPDATE_PROMPT_MODAL_NOT_VISIBLE');
  await assert.rejects(f.controller.prepare(f.args), /COLLECTION_UPDATE_PROMPT_MODAL_NOT_VISIBLE/);
  assert.equal(f.clicks, 0);
  f.ui.modal.style.opacity = '1';
  assert.equal((await f.controller.readiness()).status, 'ready');
  await f.controller.prepare(f.args);
  assert.equal(f.clicks, 0);
});
