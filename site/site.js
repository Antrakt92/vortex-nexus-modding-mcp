'use strict';

function attachMenu(doc) {
  const menu = doc.querySelector('.menu');
  if (!menu) return;
  const bar = menu.parentElement;
  const expanded = () => menu.getAttribute('aria-expanded') === 'true';
  const setOpen = value => menu.setAttribute('aria-expanded', String(value));
  menu.addEventListener('click', () => setOpen(!expanded()));
  bar.addEventListener('keydown', event => {
    if (event.key === 'Escape' && expanded()) {
      setOpen(false);
      menu.focus();
    }
  });
  menu.hidden = false;
}

function exampleKind(id) {
  return {downloads: 'collection-downloads', recovery: 'operation-timeout'}[id] || 'mod-conflicts';
}

// All three answers and every prompt remain available when scripting is disabled.
function attachExamples(doc, view) {
  const panel = doc.querySelector('.switch');
  if (!panel) return;
  const buttons = [...panel.querySelectorAll('button')];
  const scenes = buttons.map(button => doc.getElementById(button.getAttribute('aria-controls')));
  if (!buttons.length || scenes.some(scene => !scene)) return;
  const reel = doc.querySelector('.reel');

  function select(index) {
    for (const [i, button] of buttons.entries()) {
      button.setAttribute('aria-pressed', String(i === index));
      scenes[i].hidden = i !== index;
    }
    if (reel) {
      reel.dataset.example = scenes[index].id;
      if (reel.closest('.demo')) showSignal(reel, exampleKind(reel.dataset.example));
      reel.dispatchEvent(new Event('examplechange'));
    }
  }
  function followHash() {
    const index = scenes.findIndex(scene => '#' + scene.id === view.location.hash);
    if (index < 0) return;
    select(index);
    panel.scrollIntoView({block: 'start'});
  }
  buttons.forEach((button, i) => button.addEventListener('click', () => {
    select(i);
    // Keep a shared or reloaded link on this answer, without jumping the
    // viewport or adding a browser history entry for every button press.
    const hash = '#' + scenes[i].id;
    if (view.location.hash === hash) return;
    try { view.history.replaceState(view.history.state, '', hash); }
    catch (error) {
      // Sandbox restrictions or rapid taps can prevent history changes.
      if (error.name !== 'SecurityError') throw error;
    }
  }));
  select(0);
  panel.hidden = false;
  followHash();
  view.addEventListener('hashchange', followHash);
}

function attachCopy(doc, clipboard) {
  if (!clipboard?.writeText) return;
  for (const quote of doc.querySelectorAll('.guide blockquote')) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'copy';
    button.textContent = 'Copy prompt';
    button.setAttribute('aria-live', 'polite');
    let timer;
    button.addEventListener('click', async () => {
      clearTimeout(timer);
      try {
        await clipboard.writeText(quote.textContent.trim());
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Select the prompt to copy it manually';
      }
      timer = setTimeout(() => { button.textContent = 'Copy prompt'; }, 3000);
    });
    quote.after(button);
  }
}

function revealSections(doc, view) {
  if (!view.IntersectionObserver || !view.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return;
  const observer = new view.IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      target.classList.add('arrived');
      observer.unobserve(target);
    }
  });
  for (const element of doc.querySelectorAll('.features, .guide-list, .finish, .section-head, .demo .reel')) {
    observer.observe(element);
  }
}

// Never turn search terms, URLs or guide copy into markup. Only select a
// built-in drawing, leaving unknown scenes and script-free pages alone.
function showSignal(container, kind) {
  const drawings = [...container.querySelectorAll('[data-scene]')];
  if (!drawings.some(drawing => drawing.dataset.scene === kind)) return;
  for (const drawing of drawings) drawing.toggleAttribute('hidden', drawing.dataset.scene !== kind);
}

function followGuides(doc, view, choose, hasPreview) {
  const links = [...doc.querySelectorAll('[data-guide]')];
  if (!links.length) return;
  let selected, hovered, focused, scheduled = false;
  function show(link) {
    if (link && link !== selected && hasPreview()) {
      selected?.classList.remove('previewing');
      selected = link;
      selected.classList.add('previewing');
      choose(link.dataset.guide);
    }
  }
  // Follow the nearest visible card unless the reader points to one.
  function read() {
    scheduled = false;
    if (!hasPreview()) {
      selected?.classList.remove('previewing');
      selected = undefined;
      return;
    }
    let nearest, distance = Infinity;
    for (const link of links) {
      const {top, bottom} = link.getBoundingClientRect();
      if (bottom < 0 || top > view.innerHeight) continue;
      if (link === (hovered || focused)) return show(link);
      const gap = Math.abs((top + bottom) / 2 - view.innerHeight * .55);
      if (gap < distance) { distance = gap; nearest = link; }
    }
    show(nearest);
  }
  function schedule(event) {
    if (scheduled || (event?.type === 'scroll' && !hasPreview())) return;
    scheduled = true;
    view.requestAnimationFrame(read);
  }
  for (const link of links) {
    link.addEventListener('focus', () => { focused = link; show(link); });
    link.addEventListener('blur', () => { focused = null; schedule(); });
    link.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') { hovered = link; show(link); }
    });
    link.addEventListener('pointerleave', () => { hovered = null; schedule(); });
  }
  view.addEventListener('scroll', schedule, {passive: true});
  view.addEventListener('resize', schedule);
  schedule();
}

function attachIllustration(doc, view) {
  const illustration = doc.querySelector('.illustration');
  if (!illustration || !view.matchMedia) return;
  const motion = illustration.querySelector('.motion');
  const reduced = view.matchMedia('(prefers-reduced-motion: reduce)');
  let paused = reduced.matches, visible = true;
  function sync() {
    const action = paused ? 'Play illustration' : 'Pause illustration';
    motion.title = action;
    motion.setAttribute('aria-label', action);
    motion.classList.toggle('paused', paused);
    illustration.classList.toggle('playing', !paused && visible && !doc.hidden);
  }
  motion.addEventListener('click', () => { paused = !paused; sync(); });
  reduced.addEventListener('change', () => {
    if (reduced.matches) paused = true;
    sync();
  });
  doc.addEventListener('visibilitychange', sync);
  if (view.IntersectionObserver) {
    const observer = new view.IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(illustration.querySelector('.instruments'));
  }
  const beside = view.matchMedia('(min-width: 961px) and (min-height: 540px)');
  followGuides(doc, view, kind => showSignal(illustration, kind), () => beside.matches);
  motion.hidden = false;
  sync();
}

if (typeof document !== 'undefined') {
  attachMenu(document);
  attachExamples(document, window);
  attachCopy(document, navigator.clipboard);
  revealSections(document, window);
  attachIllustration(document, window);
}
if (typeof module !== 'undefined') module.exports = {attachMenu, attachExamples, attachCopy, showSignal, attachIllustration};
