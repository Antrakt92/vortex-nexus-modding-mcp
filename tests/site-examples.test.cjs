'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {attachMenu, attachExamples, attachCopy, showSignal, attachIllustration} = require('../site/site.js');
const {animateValley, createValley, valleyCourier, routeProgress, crossing, signalPosition, storyOpacity} = require('../site/valley.js');
const {createFlightRenderer, flightPosition} = require('../site/flight.js');

function target() {
  return {
    addEventListener(name, fn) { this[name] = fn; },
    setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name]; }
  };
}

test('menu opens on demand and Escape returns focus only when expanded', () => {
  const bar = target();
  const menu = {...target(), hidden: true, parentElement: bar, 'aria-expanded': 'false',
    focused: 0, focus() { this.focused++; }};
  attachMenu({querySelector: () => menu});
  assert.equal(menu.hidden, false);
  bar.keydown({key: 'Escape'});
  assert.equal(menu.focused, 0);
  menu.click();
  bar.keydown({key: 'Tab'});
  assert.equal(menu['aria-expanded'], 'true');
  bar.keydown({key: 'Escape'});
  assert.equal(menu['aria-expanded'], 'false');
  assert.equal(menu.focused, 1);
  menu.click();
  menu.click();
  assert.equal(menu['aria-expanded'], 'false');
});

function demo(missing = false) {
  const view = {...target(), location: {hash: '#recovery'}};
  const scenes = ['downloads', 'conflicts', 'recovery'].map(id => ({id, hidden: false}));
  const buttons = scenes.map(scene => ({...target(), 'aria-controls': scene.id}));
  const panel = {
    hidden: true, querySelectorAll: () => buttons,
    scrollIntoView() { this.visible = true; }
  };
  if (missing) scenes.pop();
  const drawings = ['collection-downloads', 'mod-conflicts', 'operation-timeout', 'review'].map(scene => ({
    dataset: {scene}, toggleAttribute(key, value) { this[key] = value; }
  }));
  const reel = {dataset: {}, dispatchEvent(event) { this.updated = event.type; },
    closest: key => key === '.demo', querySelectorAll: () => drawings};
  attachExamples({querySelector: key => key === '.switch' ? panel : reel,
    getElementById: id => scenes.find(s => s.id === id)}, view);
  return {view, buttons, scenes, panel, reel, drawings};
}

test('direct example links, clicks and back navigation expose one matching answer', () => {
  const {view, buttons, scenes, panel, reel, drawings} = demo();
  function shown(index) {
    assert.equal(panel.hidden, false);
    assert.deepEqual(buttons.map(b => b['aria-pressed']), buttons.map((_, i) => String(i === index)));
    assert.deepEqual(scenes.map(s => s.hidden), scenes.map((_, i) => i !== index));
    assert.equal(reel.dataset.example, scenes[index].id);
    assert.equal(reel.updated, 'examplechange');
    assert.deepEqual(drawings.filter(d => !d.hidden).map(d => d.dataset.scene),
      [['collection-downloads'], ['mod-conflicts'], ['operation-timeout']][index]);
  }
  shown(2);
  assert.equal(panel.visible, true);
  const historyState = {retained: true};
  view.history = {state: historyState, replaceState(state, title, hash) {
    assert.equal(state, historyState);
    view.location.hash = hash;
  }};
  buttons[0].click();
  shown(0);
  assert.equal(view.location.hash, '#downloads');
  view.location.hash = '#conflicts';
  view.hashchange();
  shown(1);
  view.location.hash = '#main';
  view.hashchange();
  shown(1);
});

test('example selection survives limited browser history access', () => {
  const {view, buttons, scenes} = demo();
  view.history = {replaceState() { throw new DOMException('Rate limit', 'SecurityError'); }};
  buttons[0].click();
  assert.equal(scenes[0].hidden, false);
  assert.equal(buttons[0]['aria-pressed'], 'true');
  view.history.replaceState = () => { throw Error('unrelated error'); };
  assert.throws(() => buttons[1].click(), /unrelated error/);
});

test('missing panel or answer leaves the plain HTML readable', () => {
  attachExamples({querySelector: () => null}, {});
  const {scenes, panel} = demo(true);
  assert.ok(panel.hidden && scenes.every(s => !s.hidden));
});

test('illustrations follow reading, pointer and focus without triggering links or overriding pause', () => {
  const reduced = {...target(), matches: true};
  const wide = {matches: true};
  const view = {...target(), innerHeight: 600,
    matchMedia: query => query.includes('min-width') ? wide : reduced, requestAnimationFrame(fn) { fn(); }};
  let offset = 0;
  const links = ['conflicts', 'updates'].map((guide, i) => ({
    ...target(), dataset: {guide}, classList: new Set(),
    getBoundingClientRect: () => ({top: 200 + 220 * i - offset, bottom: 400 + 220 * i - offset})
  }));
  for (const link of links) link.classList.remove = link.classList.delete;
  const signals = links.map(link => ({
    dataset: {scene: link.dataset.guide},
    toggleAttribute(key, value) { this[key] = value; }
  }));
  const classes = () => ({toggle(name, active) { this[name] = active; }});
  const pause = {...target(), hidden: true, classList: classes()};
  const art = {classList: classes(), querySelector: () => pause, querySelectorAll: () => signals};
  const doc = {...target(), querySelector: () => art, querySelectorAll: () => links};
  const visible = () => signals.filter(d => !d.hidden).map(d => d.dataset.scene);
  attachIllustration(doc, view);
  assert.deepEqual(visible(), ['conflicts']);
  assert.equal(art.classList.playing, false);
  offset = 200;
  view.scroll();
  assert.deepEqual(visible(), ['updates']);
  assert.deepEqual(links.map(l => l.classList.has('previewing')), [false, true]);
  links[0].focus();
  view.scroll();
  assert.deepEqual(visible(), ['conflicts']);
  links[0].blur();
  links[0].pointerenter({pointerType: 'touch'});
  assert.deepEqual(visible(), ['updates']);
  links[0].pointerenter({pointerType: 'mouse'});
  showSignal(art, 'unknown');
  assert.deepEqual(visible(), ['conflicts']);
  assert.equal(pause.hidden, false);
  pause.click();
  assert.equal(art.classList.playing, true);
  doc.hidden = true;
  doc.visibilitychange();
  assert.equal(art.classList.playing, false);
  doc.hidden = false;
  doc.visibilitychange();
  assert.equal(art.classList.playing, true);
  reduced.change();
  assert.equal(art.classList.playing, false);
  assert.equal(pause['aria-label'], 'Play illustration');
  wide.matches = false;
  view.resize();
  links[1].focus();
  view.scroll({type: 'scroll'});
  assert.deepEqual(visible(), ['conflicts']);
  assert.ok(links.every(link => !link.classList.has('previewing')));
  wide.matches = true;
  links[0].pointerleave();
  view.resize();
  assert.deepEqual(visible(), ['updates']);
});

test('illustrations cross open space both ways and disappear between columns', () => {
  assert.deepEqual(storyOpacity(0), {overview: 1, examples: 0});
  assert.deepEqual(storyOpacity(1), {overview: 0, examples: 1});
  for (let i = 0; i <= 100; i++) {
    const {overview, examples} = storyOpacity(i / 100);
    assert.ok(overview === 0 || examples === 0);
  }
  const boundaries = [950, 1750, 2800];
  const at = center => signalPosition(crossing(360 - center, 720, boundaries));
  for (const i of [0, 1, 2, 3, 2, 1, 0]) {
    const center = [500, 1400, 2200, 3160][i];
    assert.deepEqual(at(center), {index: i, left: i % 2, opacity: 1});
  }
  for (const mid of boundaries) {
    assert.ok(Math.abs(at(mid).left - .5) < .001);
    assert.equal(at(mid).opacity, 0);
    assert.ok(Math.abs(at(mid - 60).left + at(mid + 60).left - 1) < .001);
  }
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

function landscape(prefersStill = false, descent = false, startY = 0) {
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
  const shots = [], positions = [];
  let distance = startY;
  const flight = {
    panel: {}, route: {}, measure() { this.compact = Boolean(view.compact); },
    read: () => ({...routeProgress(480 - distance, 3720, distance, 720),
      chapter: crossing(480 - distance, 720, [950, 1750, 2800])}),
    arrange: (entry, chapter) => positions.push([entry, chapter]),
    draw: state => shots.push({...state})
  };
  animateValley(view, doc, stage, (state, compact) => frames.push({...state, compact}), descent ? flight : undefined);
  assert.equal(controls.hidden || canvas.hidden, false);
  function step(now) {
    assert.equal(calls.size, 1);
    const [id, fn] = calls.entries().next().value;
    calls.delete(id);
    fn(now);
  }
  return {reduced, view, doc, button, mode, calls, step, frames, stage, shots, positions,
    move(y) { distance = y; view.scroll(); },
    visible: on => intersect([{target: canvas, isIntersecting: on}]),
    panelVisible: on => intersect([{target: flight.panel, isIntersecting: on}])};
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
  assert.equal(createFlightRenderer({getContext: () => null}), undefined);
});

test('the courier emerges over the lake without a jump when the camera starts following it', () => {
  const origin = {x: 176, y: 26, scale: 1};
  const at = entry => flightPosition({entry, travel: 0, time: 1, boost: 0}, 505, origin);
  assert.equal(at(0).scale, 0);
  const lift = at(.17);
  assert.ok(lift.scale > 0 && lift.scale < origin.scale);
  assert.ok(lift.x < origin.x && lift.y > 21 * lift.scale);
  for (const key of ['x', 'y', 'scale', 'bank', 'camera']) {
    assert.ok(Math.abs(at(.339)[key] - at(.341)[key]) < .02, key);
  }
});

test('the compact courier stays fully above the water and within the cropped valley on swipes', () => {
  for (let t = 0; t < 16; t += .1) {
    for (const scroll of [-2, 0, .3, .5, .7, 1, 3]) {
      const {x, y, bank} = valleyCourier(t, scroll);
      assert.ok(Math.abs(bank) <= .11);
      assert.ok(x - 82 >= 360 && x + 82 < 820);
      assert.ok(y - 52 > 0 && y + 46 < 232);
    }
  }
  assert.deepEqual(valleyCourier(1, -2), valleyCourier(1, 0));
  assert.deepEqual(valleyCourier(1, 2), valleyCourier(1, 1));
  assert.notDeepEqual(valleyCourier(1, 0), valleyCourier(1, 1));
});

test('rotating to one column stops the city even before its visibility callback', () => {
  const {view, visible, step, shots, frames, button, calls} = landscape(false, true);
  const before = shots.length;
  view.compact = true;
  view.resize();
  step(0);
  step(60);
  assert.equal(frames.at(-1).compact, true);
  visible(false);
  assert.equal(calls.size, 0);
  assert.equal(shots.length, before);
  view.compact = false;
  view.resize();
  assert.equal(calls.size, 1);
  assert.ok(shots.length > before);
  button.click();
  visible(true);
  view.compact = true;
  view.resize();
  assert.equal(calls.size, 0);
  assert.equal(button['aria-label'], 'Play landscape');
});

test('the full route fits before the footer on short and tall panoramas', () => {
  for (const [top, height, viewport] of [[658, 5015, 844], [459, 4160, 720], [754, 5400, 1080]]) {
    const at = distance => routeProgress(top - distance, height, distance, viewport);
    assert.deepEqual(at(0), {entry: 0, travel: 0});
    assert.deepEqual(at(top), {entry: 1, travel: 0});
    assert.deepEqual(at(top + height - viewport), {entry: 1, travel: 1});
    assert.deepEqual(at(top + height), {entry: 1, travel: 1});
    assert.ok(at(top / 2).entry > 0 && at(top / 2).entry < 1);
    assert.equal(at(top + (height - viewport) / 2).travel, .5);
  }
});

test('the courier follows the lake, stays in shot and comes to rest on the pad', () => {
  for (const height of [116, 196, 464, 680]) {
    const origin = {x: 154, y: 28, scale: .8};
    const at = (entry, travel, time = 0) => flightPosition({entry, travel, time, boost: .6}, height, origin);
    const join = at(.34, 0);
    assert.deepEqual([join.x, join.y, join.scale, join.camera], [origin.x, origin.y, origin.scale, 0]);
    let previous = join;
    for (let i = 0; i <= 500; i++) {
      const step = at(1, i / 500, i * .02);
      assert.ok(step.depth >= previous.depth && step.camera >= previous.camera);
      assert.ok(step.y - step.camera > 10 && step.y - step.camera < height - 10);
      assert.ok(step.x > 40 && step.x < 360);
      previous = step;
    }
    assert.notEqual(at(1, .6).y, at(1, .6, 1).y);
    assert.deepEqual(at(1, 1), at(1, 1, 800));
    assert.equal(previous.docked, 1);
    assert.equal(previous.bank, 0);
  }
});

test('the entire airborne ZIP stays below the diagrams and lands flush with the pad', () => {
  const origin = {x: 149, y: 29, scale: 1.1};
  for (const height of [116, 183, 256, 310, 505, 680]) {
    for (const boost of [-1, 0, 1]) {
      for (let i = 0; i <= 200; i++) {
        const {x, y, scale, camera, bank} = flightPosition({
          entry: .86, travel: i / 200, time: i / 11, boost
        }, height, origin);
        // The wingtip 37 px from the hook can dip on either side of a turn.
        const tip = (21 * Math.cos(bank) + 37 * Math.abs(Math.sin(bank))) * scale;
        const bottom = Math.round(y) + Math.round(23 * scale);
        assert.ok(Math.round(y) - tip - camera > height * .69);
        assert.ok(bottom - camera < height);
        assert.ok(x - 41 * scale > 0 && x + 41 * scale < 400);
        if (i === 200) assert.equal(bottom, 1728);
      }
    }
  }
});

test('scrolling advances and reverses the flight while only the visible clock keeps running', () => {
  const {move, visible, panelVisible, frames, shots, step, calls, doc, button} = landscape(false, true);
  step(0);
  move(210);
  step(50);
  assert.ok(shots.at(-1).entry > 0 && shots.at(-1).entry < 1);
  assert.equal(shots.at(-1).entry, frames.at(-1).entry);
  const lastHero = frames.length;
  visible(false);
  move(1980);
  for (let t = 100; t <= 1600; t += 50) step(t);
  const idle = shots.at(-1);
  assert.ok(Math.abs(idle.travel - .5) < .001 && Math.abs(idle.boost) < .001);
  assert.equal(frames.length, lastHero);
  step(1650);
  assert.ok(shots.at(-1).time > idle.time);
  move(850);
  step(1700);
  assert.ok(shots.at(-1).boost < 0 && shots.at(-1).travel < idle.travel);
  panelVisible(false);
  assert.equal(calls.size, 0);
  panelVisible(true);
  assert.equal(calls.size, 1);
  doc.hidden = true;
  doc.visibilitychange();
  assert.equal(calls.size, 0);
  doc.hidden = false;
  doc.visibilitychange();
  button.click();
  move(0);
  visible(true);
  assert.equal(calls.size, 0);
});

test('jumping to the top restores the overview even when the sticky canvas is below the fold', () => {
  const {move, step, panelVisible, positions, shots} = landscape(false, true, 2130);
  assert.equal(storyOpacity(positions.at(-1)[0]).overview, 0);
  move(0);
  panelVisible(false);
  const count = shots.length;
  for (let t = 0; t <= 900; t += 50) step(t);
  assert.equal(shots.length, count);
  assert.equal(storyOpacity(positions.at(-1)[0]).overview, 1);
});

test('reduced motion changes the diagram without moving the camera on scroll or resize', () => {
  const {move, view, mode, button, shots, calls, positions} = landscape(true, true);
  assert.deepEqual(positions.at(-1), [0, 0]);
  move(1320);
  assert.deepEqual(positions.at(-1), [1, 1]);
  move(2930);
  view.resize();
  assert.deepEqual(positions.at(-1), [1, 3]);
  mode.click();
  assert.ok(shots.every(s => s.time === 0 && !s.travel && !s.entry && !s.boost));
  assert.equal(shots.at(-1).mix, 1);
  assert.equal(calls.size, 0);
  button.click();
  assert.equal(calls.size, 1);
});

test('a paused flight joins the lake on a restored page and after scrolling back up', () => {
  const {move, button, shots, calls, step} = landscape(true, true, 1970);
  assert.equal(shots[0].travel, 0);
  assert.equal(shots[0].entry, 0);
  button.click();
  step(0);
  step(100);
  assert.ok(shots.at(-1).travel > 0);
  button.click();
  const frozen = shots.at(-1);
  move(1090);
  assert.equal(shots.at(-1), frozen);
  move(0);
  const lake = shots.at(-1);
  assert.equal(lake.time, frozen.time);
  assert.deepEqual([lake.entry, lake.travel, lake.boost], [0, 0, 0]);
  assert.equal(calls.size, 0);
});
