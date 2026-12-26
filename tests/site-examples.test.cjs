'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {attachExamples, attachCopy} = require('../site/site.js');

function target() {
  return {
    addEventListener(name, fn) { this[name] = fn; },
    setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name]; }
  };
}

function demo(missing = false) {
  const view = {...target(), location: {hash: '#recovery'}};
  const scenes = ['downloads', 'conflicts', 'recovery'].map(id => ({id, hidden: false}));
  const buttons = scenes.map(scene => ({...target(), 'aria-controls': scene.id}));
  const panel = {
    hidden: true, querySelectorAll: () => buttons,
    scrollIntoView() { this.visible = true; }
  };
  if (missing) scenes.pop();
  attachExamples({querySelector: () => panel, getElementById: id => scenes.find(s => s.id === id)}, view);
  return {view, buttons, scenes, panel};
}

test('direct example links, clicks and back navigation expose one matching answer', () => {
  const {view, buttons, scenes, panel} = demo();
  function shown(index) {
    assert.equal(panel.hidden, false);
    assert.deepEqual(buttons.map(b => b['aria-pressed']), buttons.map((_, i) => String(i === index)));
    assert.deepEqual(scenes.map(s => s.hidden), scenes.map((_, i) => i !== index));
  }
  shown(2);
  assert.equal(panel.visible, true);
  buttons[0].click();
  shown(0);
  view.location.hash = '#conflicts';
  view.hashchange();
  shown(1);
  view.location.hash = '#main';
  view.hashchange();
  shown(1);
});

test('missing panel or answer leaves the plain HTML readable', () => {
  attachExamples({querySelector: () => null}, {});
  const {scenes, panel} = demo(true);
  assert.ok(panel.hidden && scenes.every(s => !s.hidden));
});

test('only an explicit click copies the public prompt and permission denial has a fallback', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let button;
  const quote = {textContent: '  Check conflicts.  ', after(b) { button = b; }};
  const doc = {querySelectorAll: () => [quote], createElement: target};
  const written = [];
  attachCopy(doc, undefined);
  assert.equal(button, undefined);
  attachCopy(doc, {async writeText(text) { written.push(text); }});
  assert.deepEqual(written, []);
  await button.click();
  assert.deepEqual(written, ['Check conflicts.']);
  assert.equal(button.textContent, 'Copied');
  t.mock.timers.tick(3000);
  assert.equal(button.textContent, 'Copy prompt');
  attachCopy(doc, {async writeText() { throw new Error('denied'); }});
  await button.click();
  assert.match(button.textContent, /manually/);
  assert.equal(quote.textContent.trim(), 'Check conflicts.');
});
