'use strict';

// Progressive enhancement only. All descriptions and links work without JavaScript.
function attachSearch(doc, location) {
  const get = id => doc.getElementById(id);
  const input = get('query'), mode = get('mode'), topic = get('topic');
  const normalize = text => text.toLowerCase().replace(/[_-]/g, ' ').trim();
  const cards = [...doc.querySelectorAll('details.tool')].map(card => ({
    // Inline elements in the generated catalog share no whitespace.
    card, text: normalize(Array.from(card.querySelectorAll('summary > *, dt, dd'), field => field.textContent).join(' '))
  }));
  const chart = doc.querySelector('[data-scene="tools"]');
  const points = chart && [...chart.querySelectorAll('.tool-dot')];
  const total = chart?.querySelector('[data-total]');
  const hasChart = total && points.length === cards.length;
  function filter() {
    const terms = normalize(input.value).split(/\s+/);
    let count = 0;
    for (const [i, {card, text}] of cards.entries()) {
      card.hidden = Boolean((mode.value && mode.value !== card.dataset.mode)
        || (topic.value && topic.value !== card.dataset.topic)
        || !terms.every(term => text.includes(term)));
      if (!card.hidden) count++;
      if (hasChart) points[i].classList.toggle('muted', card.hidden);
    }
    if (hasChart) total.textContent = count + (count === 1 ? ' tool' : ' tools');
    get('results').textContent = count
      ? count + ' of ' + cards.length + ' tools'
      : 'No matches. Try a shorter name or reset the filters.';
  }
  function reset() {
    input.value = mode.value = topic.value = '';
    filter();
  }
  function reveal(hash) {
    const card = get(hash.slice(1));
    if (!card?.matches('details.tool')) return;
    if (card.hidden) reset();
    card.open = true;
    card.scrollIntoView({block: 'start'});
  }
  input.addEventListener('input', filter);
  for (const field of [mode, topic]) field.addEventListener('change', filter);
  get('reset').addEventListener('click', () => { reset(); input.focus(); });
  for (const link of doc.querySelectorAll('a[href^="#"]')) {
    link.addEventListener('click', () => reveal(link.hash));
  }
  doc.defaultView.addEventListener('hashchange', () => reveal(location.hash));
  doc.querySelector('.filters').hidden = false;
  filter();
  if (location.hash) reveal(location.hash);
}

if (typeof document !== 'undefined') attachSearch(document, window.location);
if (typeof module !== 'undefined') module.exports = attachSearch;
