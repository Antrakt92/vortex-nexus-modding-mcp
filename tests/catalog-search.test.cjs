'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const attachSearch = require('../site/tools/search.js');
const {tools} = require('../tools/modding/references/mcp-capabilities.json');

test('search catalog matches the registered MCP tools', async () => {
  const {checkSource, loadCatalog} = await import('../tools/modding/mcp-capabilities.mjs');
  assert.deepEqual(checkSource(loadCatalog()), []);
});

function fixture(hash = '', pointCount = tools.length) {
  function element(extra = {}) {
    return {value: '', className: '', hidden: false, ...extra,
      addEventListener(name, fn) { this[name] = fn; },
      focus() { this.focused = true; }};
  }
  const cards = tools.map(t => element({
    id: t.name,
    querySelectorAll: () => [t.name, t.annotations.readOnlyHint ? 'Read only' : 'Possible changes',
      t.purpose, ...Object.keys(t.inputSchema.properties)].map(textContent => ({textContent})),
    get textContent() { return this.querySelectorAll().map(part => part.textContent).join(''); },
    dataset: {mode: t.annotations.readOnlyHint ? 'read' : 'effect', topic: t.topic},
    matches: selector => selector === 'details.tool',
    scrollIntoView() { this.scrolled = true; }
  }));
  const items = Object.fromEntries(['query','mode','topic','reset','results'].map(k => [k, element()]));
  const link = element({hash: '#reconcile_operation'});
  const total = element();
  const points = Array.from({length: pointCount}, () => ({
    classList: {toggle(name, state) { this[name] = state; }}
  }));
  const chart = {querySelectorAll: () => points, querySelector: () => total};
  const doc = {getElementById: name => items[name] || cards.find(t => t.id === name),
    querySelectorAll: selector => selector === 'details.tool' ? cards : [link],
    querySelector: selector => selector === '.filters' ? element() : chart, defaultView: element()};
  attachSearch(doc, {hash});
  return {...items, link, cards, total, points, visible: () => cards.filter(t => !t.hidden)};
}

test('one visible dot per matching tool, even after clearing the result set', () => {
  const ui = fixture();
  for (const term of ['nothing-can-match-this', 'inspect_session diagnostics', 'download', '']) {
    ui.query.value = term;
    ui.query.input();
    assert.deepEqual(ui.points.map(p => p.classList.muted), ui.cards.map(c => c.hidden));
    const n = ui.visible().length;
    assert.equal(ui.total.textContent, n === 1 ? '1 tool' : n + ' tools');
  }
  const incomplete = fixture('', 1);
  incomplete.query.value = 'inspect_session diagnostics';
  incomplete.query.input();
  assert.equal(incomplete.visible().length, 1);
  assert.equal(incomplete.total.textContent, undefined);
});

test('search combines name, input and both filters, including a no-result reset', () => {
  const ui = fixture();
  assert.equal(ui.visible().length, tools.length);
  ui.query.value = '  INSPECT-session   DIAGNOSTICS ';
  ui.query.input();
  assert.deepEqual(ui.visible().map(t => t.id), ['inspect_session']);
  ui.mode.value = 'effect';
  ui.mode.change();
  assert.match(ui.results.textContent, /No matches/);
  ui.reset.click();
  assert.ok(ui.query.focused);
  ui.mode.value = 'read';
  ui.topic.value = 'Plans and deployment';
  ui.topic.change();
  assert.ok(ui.visible().length);
  assert.ok(ui.visible().every(t => t.dataset.mode === 'read' && t.dataset.topic === ui.topic.value));
});

test('direct links open the right tool even after a filter hides the card', () => {
  const ui = fixture('#health');
  assert.ok(ui.cards.find(t => t.id === 'health').open);
  ui.mode.value = 'effect';
  ui.mode.change();
  ui.link.click();
  assert.ok(ui.visible().some(t => t.id === 'reconcile_operation' && t.open && t.scrolled));
  assert.doesNotThrow(() => fixture('#unrecognized'));
});

test('search never manufactures matches across adjacent label and tool fields', () => {
  const ui = fixture();
  for (const [term, expected] of [['healthRead', false], ['HEALTH read-only', true]]) {
    ui.query.value = term;
    ui.query.input();
    assert.equal(ui.visible().some(t => t.id === 'health'), expected);
  }
});
