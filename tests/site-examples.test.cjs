'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {attachExamples, attachCopy} = require('../site/site.js');
const {animateValley, createValley} = require('../site/valley.js');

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

function landscape(prefersStill = false) {
  const reduced = {...target(), matches: prefersStill};
  const calls = new Map(), frames = [];
  let serial = 0, intersect;
  const view = {
    ...target(), matchMedia: () => reduced,
    requestAnimationFrame(fn) { calls.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { assert.ok(calls.delete(id)); },
    IntersectionObserver: class {
      constructor(fn) { intersect = fn; }
      observe() {}
    }
  };
  const doc = {...target(), hidden: false};
  const button = {...target(), classList: {toggle() {}}};
  const mode = target();
  const controls = {hidden: true, querySelector: key => key === '.playback' ? button : mode};
  const canvas = {hidden: true};
  const stage = {
    ...target(),
    querySelector: key => key === 'canvas' ? canvas : controls,
    getBoundingClientRect: () => ({width: 900, height: 525, left: 0, top: -110})
  };
  animateValley(view, doc, stage, state => frames.push({...state}));
  assert.equal(controls.hidden || canvas.hidden, false);
  function step(now) {
    assert.equal(calls.size, 1);
    const [id, fn] = calls.entries().next().value;
    calls.delete(id);
    fn(now);
  }
  return {reduced, view, doc, button, mode, calls, step, frames, stage,
    visible: on => intersect([{isIntersecting: on}])};
}

test('reduced motion is static and can still switch between both palettes', () => {
  const {frames, calls, button, mode, step, reduced} = landscape(true);
  assert.equal(calls.size, 0);
  assert.equal(button['aria-label'], 'Play landscape');
  mode.click();
  mode.click();
  assert.deepEqual(frames.map(f => f.mix), [0, 1, 0]);
  assert.ok(frames.every(f => f.time === 0));
  button.click();
  step(0);
  step(50);
  assert.ok(frames.at(-1).time > 0);
  reduced.change();
  assert.equal(calls.size, 0);
  assert.equal(button['aria-label'], 'Play landscape');
});

test('one frame loop sleeps offscreen and in background tabs, preserving manual pause', () => {
  const {visible, button, frames, calls, doc, step} = landscape();
  step(10);
  step(55);
  const elapsed = frames.at(-1).time;
  visible(false);
  assert.equal(calls.size, 0);
  doc.hidden = true;
  doc.visibilitychange();
  visible(true);
  assert.equal(calls.size, 0);
  doc.hidden = false;
  doc.visibilitychange();
  visible(true);
  step(50000);
  assert.equal(frames.at(-1).time, elapsed);
  step(50040);
  assert.ok(frames.at(-1).time - elapsed < .05);
  button.click();
  visible(false);
  visible(true);
  assert.equal(calls.size, 0);
  button.click();
  assert.equal(calls.size, 1);
});

test('animation is clock based, reversible and bounded on a fast display', () => {
  const {step, mode, frames, stage} = landscape();
  mode.click();
  stage.pointermove({pointerType: 'mouse', clientX: 1000, clientY: 700});
  for (let t = 0; t <= 1250; t += 5) step(t);
  const halfway = frames.at(-1);
  assert.ok(halfway.mix > .48 && halfway.mix < .53);
  assert.ok(halfway.lookX > .9 && halfway.lookX <= 1);
  mode.click();
  for (let t = 1255; t <= 3000; t += 5) step(t);
  assert.equal(frames.at(-1).mix, 0);
  assert.ok(frames.length <= 91);
  assert.ok(frames.every(f => f.mix >= 0 && f.mix <= 1));
  assert.equal(mode['aria-pressed'], 'false');
});

test('unavailable canvas, invalid strips or blocked pixel reads leave the poster in place', () => {
  const atlas = {naturalWidth: 570, naturalHeight: 2380};
  assert.equal(createValley({getContext: () => null}, atlas), undefined);
  const context = {
    drawImage() {},
    getImageData() { throw new DOMException('Unavailable', 'SecurityError'); }
  };
  const canvas = {getContext: () => context, ownerDocument: {createElement: () => canvas}};
  assert.equal(createValley(canvas, {}), undefined);
  assert.equal(createValley(canvas, atlas), undefined);
});
