'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('./collection-wizard-dom.cjs');

// Small DOM fixture: fixed selector matching and parent/owner/visibility semantics,
// without a browser, installed application, or additional dependency.
class Element {
  constructor(tag = 'div', attrs = {}, value = '') {
    this.tag = tag; this.attrs = attrs; this.value = value; this.children = [];
    this.parentElement = null; this.ownerDocument = null; this.isConnected = true;
    this.disabled = false; this.style = { display: 'block', visibility: 'visible', opacity: '1' };
  }
  add(element) {
    element.parentElement = this; element.ownerDocument = this.ownerDocument;
    this.children.push(element); return element;
  }
  get textContent() { return this.value + this.children.map(child => child.textContent).join(''); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  getClientRects() { return [{}]; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector) {
    if (selector.startsWith('[')) {
      const [, key, val] = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/) ?? [];
      return key !== undefined && this.getAttribute(key) !== null && (val === undefined || this.attrs[key] === val);
    }
    if (selector.startsWith('#')) return this.attrs.id === selector.slice(1);
    if (selector.startsWith('.')) return selector.slice(1).split('.').every(c => (this.attrs.class ?? '').split(' ').includes(c));
    return this.tag === selector;
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (selector.split(',').some(part => node.matches(part))) return node;
    }
    return null;
  }
  querySelectorAll(selector) {
    const found = [], groups = selector.split(',');
    function matches(node, group) {
      const parts = group.trim().split(/\s+/);
      if (!node.matches(parts.pop())) return false;
      for (let parent = node.parentElement; parts.length; parent = parent?.parentElement) {
        if (!parent) return false;
        if (parent.matches(parts[parts.length - 1])) parts.pop();
      }
      return true;
    }
    function walk(node) {
      for (const child of node.children) {
        if (groups.some(group => matches(child, group))) found.push(child);
        walk(child);
      }
    }
    walk(this); return found;
  }
}
function fixture(phase = 'start', labels = phase === 'start' ? ['Later', 'Install Now'] : ['Done']) {
  const doc = new Element('document'); doc.ownerDocument = doc;
  doc.defaultView = { getComputedStyle: element => element.style };
  const modal = doc.add(new Element('div', { class: 'modal', role: 'dialog', ...(phase === 'finish' ? { id: 'install-finished-dialog' } : {}) }));
  if (phase === 'start') modal.add(new Element('p', { class: 'collections-instructions-canbereviewed' }, 'untrusted instructions'));
  const card = modal.add(new Element('div', { class: 'collection-thumbnail' }));
  const name = card.add(new Element('div', { class: 'name no-hover' }, 'Past the Night'));
  const revision = card.add(new Element('div', { class: 'revision-number' }, 'Revision 13'));
  let selected;
  if (phase === 'start') selected = modal.add(new Element('div', { id: 'collections-profile-select' }))
    .add(new Element('span', { class: 'Select-value-label' }, 'DEV (Current)'));
  const footer = modal.add(new Element('div', { class: 'modal-footer' }));
  const buttons = labels.map(label => footer.add(new Element('button', {}, label)));
  return { doc, modal, card, name, revision, selected, footer, buttons };
}
const options = { t: value => value, profileLabel: 'DEV (Current)' };
const read = f => inspect(f.doc, options);
test('idle document has no target', () => {
  const f = fixture(); f.doc.children = []; assert.equal(read(f).status, 'idle');
});
test('exact start reads only card fields and binds current selected label', () => {
  const f = fixture(); f.modal.add(new Element('p', {}, 'Wrong name Revision 99 Done'));
  const result = read(f); assert.equal(result.status, 'observed'); assert.equal(result.phase, 'start');
  assert.equal(result.name, 'Past the Night'); assert.equal(result.revisionLabel, 'Revision 13');
  assert.equal(result.selectedProfileLabel, 'DEV (Current)');
  assert.deepEqual(result.buttons, [{ action: 'later', enabled: true }, { action: 'install_now', enabled: true }]);
  assert.equal(result.candidate.element, f.buttons[1]); assert.equal(result.candidate.modal, f.modal);
});
test('finish Done returns exact target with no claimed profile identity', () => {
  const f = fixture('finish'); const result = read(f);
  assert.equal(result.phase, 'finish'); assert.equal(result.selectedProfileLabel, null);
  assert.equal(result.candidate.element, f.buttons[0]);
});
test('private Done uses the same whitespace as the card and refuses a different or ambiguous target', () => {
  const {privateFinishControl} = require('./private-collection-activation.cjs');
  const f = fixture('finish');
  const args = {gameId:'cyberpunk2077',modId:'root'};
  const root = {state:'installed',type:'collection',attributes:{name:' Past  the\u00a0Night ',version:'13'}};
  const mods = {root};
  const api = {getState:()=>({persistent:{mods:{[args.gameId]:mods}}}),
    translate:(value,options)=>options ? 'Revision ' + options.replace.number : value};
  const observe = () => privateFinishControl(api,{renderModName:mod=>mod.attributes.name},args,{getDocument:()=>f.doc});
  f.name.value = root.attributes.name;
  assert.equal(observe().button,f.buttons[0]);
  for (const name of ['past the Night','Pastthe Night','Past the Night!']) {
    f.name.value = name;
    assert.deepEqual(observe(),{button:undefined,pending:false});
  }
  f.name.value = root.attributes.name = 'Past the Night';
  mods.other = {...root,attributes:{name:'Past\tthe Night',version:'13'}};
  assert.deepEqual(observe(),{button:undefined,pending:false});
  f.buttons[0].disabled = true;
  assert.deepEqual(observe(),{button:undefined,pending:false});
  delete mods.other;
  assert.deepEqual(observe(),{button:undefined,pending:true});
});
test('disabled target remains observed without candidate', () => {
  const f = fixture(); f.buttons[1].disabled = true;
  assert.equal(read(f).status, 'observed'); assert.equal(read(f).candidate, null);
});
for (const [label, mutate] of [
  ['duplicate wizard', f => f.doc.add(new Element('div', { id: 'install-finished-dialog' }))],
  ['wrong modal over wizard', f => f.doc.add(new Element('div', { class: 'modal' }))],
  ['duplicate card', f => f.modal.add(new Element('div', { class: 'collection-thumbnail' }))],
  ['wrong selected profile', f => { f.selected.value = 'OTHER'; }],
  ['duplicate selected profile', f => f.selected.parentElement.add(new Element('span', { class: 'Select-value-label' }, 'DEV (Current)'))],
  ['unknown footer button', f => f.footer.add(new Element('button', {}, 'Delete'))],
  ['profile confirmation', f => { f.buttons[0].value = 'No'; f.buttons[1].value = 'Yes'; }],
  ['disconnected target', f => { f.buttons[1].isConnected = false; }],
  ['foreign owner document', f => { f.buttons[1].ownerDocument = {}; }],
  ['hidden ancestor', f => { f.modal.style.display = 'none'; }],
  ['hidden target', f => { f.buttons[1].style.visibility = 'hidden'; }],
  ['absent card revision', f => { f.revision.attrs.class = 'instructions'; }],
]) test(`refuses ${label}`, () => { const f = fixture(); mutate(f); assert.equal(read(f).status, 'ambiguous'); });
test('known failure footers cannot produce any finish target', () => {
  for (const labels of [['View failed mods', 'Close'], ['View failed mods', 'Done']]) {
    const result = read(fixture('finish', labels)); assert.equal(result.status, 'observed'); assert.equal(result.candidate, null);
  }
});
test('the exact optional footer selects only No Thanks', () => {
  const f = fixture('finish', ['No Thanks', 'View optional mods', 'Install optional mods']);
  const result = read(f);
  assert.equal(result.status, 'observed');
  assert.equal(result.candidate.element, f.buttons[0]);
  f.buttons[0].disabled = true;
  assert.equal(read(f).candidate, null);
});
test('translation resolves exact footer labels without English fallback', () => {
  const f = fixture(); f.buttons[0].value = 'Later translated'; f.buttons[1].value = 'Install translated';
  const result = inspect(f.doc, { ...options, t: value => ({ Later: 'Later translated', 'Install Now': 'Install translated' }[value] ?? value) });
  assert.equal(result.status, 'observed'); assert.equal(result.candidate.element, f.buttons[1]);
});
test('translation collisions fail closed', () => {
  assert.equal(inspect(fixture().doc, { ...options, t: () => 'same' }).status, 'ambiguous');
});
test('aria disabled and inert targets cannot be candidates', () => {
  const f = fixture(); f.buttons[1].attrs['aria-disabled'] = 'true';
  assert.equal(read(f).candidate, null);
  delete f.buttons[1].attrs['aria-disabled']; f.modal.attrs.inert = '';
  assert.equal(read(f).candidate, null);
});

test('terminal incomplete mode requires the stock heading and failure panel before selecting Close', () => {
  const f = fixture('finish', ['View failed mods','Close']);
  const mode = {...options,terminalIncomplete:true};
  const title = f.modal.add(new Element('div',{class:'modal-header'}))
    .add(new Element('h4',{class:'modal-title'},'Collection installation incomplete'));
  assert.equal(inspect(f.doc,mode).reason,'incomplete_review_unverified');
  f.modal.add(new Element('div',{class:'collection-finished-failures'}));
  assert.equal(inspect(f.doc,mode).phase,'incomplete_close');
  assert.equal(inspect(f.doc,mode).candidate.element,f.buttons[1]);
  assert.equal(read(f).candidate,null);
  title.value = 'Collection installation complete';
  assert.equal(inspect(f.doc,mode).reason,'incomplete_review_unverified');
});

test('terminal incomplete mode recognizes residual Done without a failure panel', () => {
  const f = fixture('finish');
  f.modal.add(new Element('div',{class:'modal-header'}))
    .add(new Element('h4',{class:'modal-title'},'Collection installation complete'));
  assert.equal(inspect(f.doc,{...options,terminalIncomplete:true}).phase,'incomplete_followup');
  assert.equal(read(f).phase,'finish');
});

test('terminal headings use the same whitespace rules as other labels and must have text', () => {
  for (const [heading,labels,phase] of [
    ['Collection installation incomplete',['View failed mods','Close'],'incomplete_close'],
    ['Collection installation complete',['Done'],'incomplete_followup'],
  ]) {
    const f=fixture('finish',labels);
    if (labels.length===2) f.modal.add(new Element('div',{class:'collection-finished-failures'}));
    const title=f.modal.add(new Element('div',{class:'modal-header'}))
      .add(new Element('h4',{class:'modal-title'},'  Installation   terminée  '));
    const mode=translation=>({terminalIncomplete:true,t:value=>value===heading?translation:value});
    assert.equal(inspect(f.doc,mode('Installation\u00a0 terminée')).phase,phase);
    assert.equal(inspect(f.doc,mode('Installation en attente')).reason,'incomplete_review_unverified');
    title.value=' ';
    assert.equal(inspect(f.doc,mode(' ')).reason,'incomplete_review_unverified');
  }
});

test('only opt-in native disabled Install Now has a pending identity, never an action', () => {
  const f = fixture();
  const observe = () => inspect(f.doc, {...options, observeDisabledStart:true});
  f.buttons[1].disabled = true;
  assert.equal(read(f).disabledStart, undefined);
  const pending = observe();
  assert.equal(pending.candidate, null);
  assert.equal(pending.disabledStart.element, f.buttons[1]);
  assert.equal(pending.disabledStart.modal, f.modal);
  f.modal.attrs.inert = '';
  assert.equal(observe().disabledStart, undefined);
  delete f.modal.attrs.inert;
  f.buttons[1].attrs['aria-disabled'] = 'true';
  assert.equal(observe().disabledStart, undefined);
  delete f.buttons[1].attrs['aria-disabled'];
  f.buttons[1].disabled = false;
  assert.equal(observe().disabledStart, undefined);
  assert.equal(observe().candidate.element, f.buttons[1]);
});
test('inherited disabled controls are neither clickable nor transient start candidates', () => {
  for (const phase of ['start', 'finish']) {
    for (const blocked of ['aria', 'fieldset']) {
      const f = fixture(phase);
      if (blocked === 'aria') f.footer.attrs['aria-disabled'] = 'TRUE';
      else {
        const fieldset = f.footer.add(new Element('fieldset', {disabled:''}));
        f.footer.children = [fieldset];
        for (const button of f.buttons) fieldset.add(button);
      }
      const observe = () => inspect(f.doc, {...options, observeDisabledStart:true});
      assert.equal(observe().candidate === null, true);
      f.buttons.at(-1).disabled = true;
      assert.equal(observe().disabledStart === undefined, true);
    }
  }
});
