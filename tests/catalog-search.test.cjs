'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const attachSearch = require('../site/tools/search.js');
const {tools} = require('../tools/modding/references/mcp-capabilities.json');

function fixture(hash = '') {
  function element(extra = {}) {
    return {value: '', className: '', hidden: false, ...extra,
      addEventListener(name, fn) { this[name] = fn; },
      focus() { this.focused = true; }};
  }
  const cards = tools.map(t => element({
    id: t.name, textContent: [t.name, t.purpose, ...Object.keys(t.inputSchema.properties)].join(' '),
    dataset: {mode: t.annotations.readOnlyHint ? 'read' : 'effect', topic: t.topic},
    matches: selector => selector === 'details.tool',
    scrollIntoView() { this.scrolled = true; }
  }));
  const items = Object.fromEntries(['query','mode','topic','reset','results'].map(k => [k, element()]));
  const link = element({hash: '#reconcile_operation'});
  const doc = {getElementById: name => items[name] || cards.find(t => t.id === name),
    querySelectorAll: selector => selector === 'details.tool' ? cards : [link],
    querySelector: () => element(), defaultView: element()};
  attachSearch(doc, {hash});
  return {...items, link, cards, visible: () => cards.filter(t => !t.hidden)};
}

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
