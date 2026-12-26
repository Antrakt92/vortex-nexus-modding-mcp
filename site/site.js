'use strict';

// All three answers and every prompt remain available when scripting is disabled.
function attachExamples(doc, view) {
  const panel = doc.querySelector('.switch');
  if (!panel) return;
  const buttons = [...panel.querySelectorAll('button')];
  const scenes = buttons.map(button => doc.getElementById(button.getAttribute('aria-controls')));
  if (!buttons.length || scenes.some(scene => !scene)) return;

  function select(index) {
    for (const [i, button] of buttons.entries()) {
      button.setAttribute('aria-pressed', String(i === index));
      scenes[i].hidden = i !== index;
    }
  }
  function followHash() {
    const index = scenes.findIndex(scene => '#' + scene.id === view.location.hash);
    if (index < 0) return;
    select(index);
    panel.scrollIntoView({block: 'start'});
  }
  buttons.forEach((button, i) => button.addEventListener('click', () => select(i)));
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
  for (const element of doc.querySelectorAll('.features, .guide-list, .finish, .section-head')) {
    observer.observe(element);
  }
}

if (typeof document !== 'undefined') {
  attachExamples(document, window);
  attachCopy(document, navigator.clipboard);
  revealSections(document, window);
}
if (typeof module !== 'undefined') module.exports = {attachExamples, attachCopy};
