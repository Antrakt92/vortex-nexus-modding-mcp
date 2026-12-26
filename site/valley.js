'use strict';

// The seven strips share the 820 × 340 poster grid, with its empty left edge trimmed.
const WIDTH = 820, HEIGHT = 340, LEFT = 250, SEA = 232;
const TAU = Math.PI * 2;
const {sin, cos, round} = Math;
const clamp = x => Math.max(0, Math.min(1, x));
const smooth = x => x * x * (3 - 2 * x);

// Recolour the lit parts once. The silhouette layers use the same ink at night.
function twilight(doc, atlas, windows) {
  const night = doc.createElement('canvas');
  night.width = WIDTH - LEFT;
  night.height = HEIGHT * 3;
  const g = night.getContext('2d');
  if (!g) return null;
  g.drawImage(atlas, 0, 0);
  const pixels = g.getImageData(0, 0, night.width, night.height);
  const palette = [[6, 11, 24], [16, 23, 50], [35, 38, 84], [53, 56, 120],
    [95, 75, 156], [164, 97, 177], [243, 145, 161], [255, 215, 171], [255, 248, 210]];
  const ink = Array.from({length: 256}, (_, n) => {
    const k = n >> 5, f = (n % 32) / 32;
    return palette[k].map((c, i) => c * (1 - f) + palette[k + 1][i] * f);
  });
  const a = pixels.data;
  for (let i = 0; i < a.length; i += 4) {
    if (!a[i + 3]) continue;
    // Select actual lit windows from the city strip so they cannot float in the sky.
    if (i >= night.width * 2 * HEIGHT * 4 && a[i + 1] >= 175 && a[i + 2] >= 115) {
      const y = Math.floor(i / (night.width * 4)) - 2 * HEIGHT;
      if (y < SEA - 1) windows.push([LEFT + (i / 4) % night.width, y]);
    }
    const value = (a[i] + 2 * a[i + 1] + a[i + 2]) >> 2;
    const color = ink[value];
    a[i] = color[0];
    a[i + 1] = color[1];
    a[i + 2] = color[2];
  }
  g.putImageData(pixels, 0, 0);
  return night;
}

function pixelBrush(ctx) {
  function rect(x, y, w, h, color, alpha = 1) {
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    ctx.fillRect(round(x), round(y), w, h);
    ctx.globalAlpha = 1;
  }
  function glow(x, y, r, rgb, intensity) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgb + 'ff');
    g.addColorStop(.33, rgb + '60');
    g.addColorStop(1, rgb + '00');
    rect(x - r, y - r, r * 2, r * 2, g, intensity);
  }
  function disc(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  // The same hull crosses the seam between the skyline and the gorge.
  function courier(t, e, x, y, scale, bank = 0, boost = 0, beam = 1) {
    ctx.save();
    ctx.translate(round(x), round(y));
    ctx.rotate(bank);
    ctx.scale(scale, Math.abs(scale));
    const aim = -42 + 37 * sin(t * .82);
    const light = ctx.createLinearGradient(-9, 6, aim, 102);
    light.addColorStop(0, '#fffac087');
    light.addColorStop(.38, '#ebffcd24');
    light.addColorStop(1, '#e2ffdf00');
    ctx.globalAlpha = beam;
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.moveTo(-11, 6);
    ctx.lineTo(-8, 6);
    ctx.lineTo(aim + 17, 103);
    ctx.lineTo(aim - 12, 103);
    ctx.fill();
    ctx.globalAlpha = 1;
    const ink = '#0a2432';
    const hull = [[-21, 14], [-18, 30], [-15, 34], [-10, 26], [-6, 14]];
    hull.forEach(([left, w], i) => rect(left, 1 - i * 2, w, 2, ink));
    rect(-18, 3, 25, 2, ink);
    rect(-13, 5, 11, 2, ink);
    rect(4, -6, 16, 3, ink);
    for (let k = 0; k < 5; k++) rect(13 + k, -6 - k, 5, 1, ink);
    rect(-6, -7, 11, 1, '#558284');
    if (e) {
      rect(-6, -7, 11, 1, '#ffcdac', e);
      rect(-10, -5, 5, 1, '#de8ec5', e);
      rect(-15, -3, 5, 1, '#f4a8cc', e);
      rect(-18, -1, 3, 1, '#ffb8cb', e);
      rect(6, -6, 8, 1, '#81a8f3', e);
      rect(17, -10, 4, 1, '#ffd8a9', e);
      rect(-16, 4, 20, 1, '#7b8fd1', e * .72);
    }
    rect(-16, -2, 5, 1, '#c6ffe2');
    for (let i = 0; i < 4; i++) rect(i * 3 - 7, -2, 1, 1, '#93dacc');
    rect(1, 0, 15, 4, '#183945');
    rect(3, 1, 14, 2, ink);
    if (boost) {
      glow(26, 1, 20, '#67eeff', boost * .65);
      rect(18, 0, round(7 + boost * 22), 3, '#4bd8fa', boost * .6);
      rect(20, 1, round(10 + boost * 36), 1, '#aaffff', boost);
    }
    rect(17, 1, 3, 2, '#fff9ae', beam);
    rect(20, 1, 5 + round(2 * sin(t * 17)), 1, '#fafe87', beam);
    glow(21, 1, 9, '#ffb550', .72 * beam);
    for (let i = 0; i < 12; i++) {
      const travel = (t * 28 + i * 5) % 59;
      rect(21 + travel, 2 + sin(i) * travel / 13, 2, 1, '#ffdd83', beam * .9 * (1 - travel / 59));
    }
    rect(-11, 6, 3, 1, '#ffffce');
    glow(-10, 7, 6, '#ffee99', .6);
    ctx.restore();
  }
  return {rect, glow, disc, courier};
}

function createValley(canvas, atlas) {
  const ctx = canvas.getContext('2d', {alpha: false});
  if (!ctx || atlas.naturalWidth !== WIDTH - LEFT || atlas.naturalHeight !== 7 * HEIGHT) return;
  ctx.imageSmoothingEnabled = false;
  const windows = [];
  let night;
  try {
    night = twilight(canvas.ownerDocument, atlas, windows);
  } catch (error) {
    // When the browser denies canvas reads the static image remains usable.
    if (error.name === 'SecurityError') return;
    throw error;
  }
  if (!night || !windows.length) return;
  const fade = (x, y, endX, endY) => {
    const grad = ctx.createLinearGradient(x, y, endX, endY);
    grad.addColorStop(0, '#080f15');
    grad.addColorStop(.24, '#080f15da');
    grad.addColorStop(.76, '#080f1525');
    grad.addColorStop(1, '#080f1500');
    return grad;
  };
  const shadeLeft = fade(LEFT, 0, 497, 0);
  const shadeBottom = fade(0, HEIGHT - 5, 0, HEIGHT - 59);
  // Fixed initial positions give each moving element a continuous path across frames.
  const scatter = (n, extent) => (Math.sin(n * 42.351) * 11234 % 1 + 1) % 1 * extent;
  const clouds = Array.from({length: 10}, (_, i) => Array.from({length: 36}, (_, j) => {
    const offset = scatter(200 * i + j, 106) - 53;
    return [round(offset), -round(scatter(i * 83 + j, 11) * (1 - Math.abs(offset) / 54)),
      3 + round(scatter(i + j, 19)), .035 + scatter(35 * i + j, .17)];
  }));
  const {rect, glow, disc, courier} = pixelBrush(ctx);
  function plane(i, x, y, eclipse, from = 0, height = HEIGHT) {
    const draw = image => ctx.drawImage(image, 0, i * HEIGHT + from, WIDTH - LEFT, height,
      LEFT + round(x), round(y) + from, WIDTH - LEFT, height);
    if (eclipse < 1 || i >= 3) draw(atlas);
    if (eclipse && i < 3) {
      ctx.globalAlpha = eclipse;
      draw(night);
      ctx.globalAlpha = 1;
    }
  }

  function heavens(t, e) {
    plane(0, 0, 0, e);
    for (let i = 1; i < 92; i++) {
      const x = 340 + scatter(i, 480), y = scatter(i * 7.3, 135);
      if ((x - 598) ** 2 + (y - 121) ** 2 < 75 ** 2) continue;
      const light = (.5 + .5 * sin(i * 8 + t * (1 + i % 4 * .25))) ** 5;
      rect(x, y, 1, 1, '#eafff3', light);
      if (i % 5 === 0 && light > .25) {
        rect(x - 1, y, 3, 1, '#d4fff8', light * .84);
        rect(x, y - 2, 1, 5, '#d4fff8', light * .7);
      }
    }
    // A slowly folding curtain of light. Its lower edge stays clear of the sun.
    const veil = ctx.createLinearGradient(0, 0, 0, 113);
    veil.addColorStop(0, '#8ef6f100');
    veil.addColorStop(.7, `rgb(${80 + 17 * e}, ${255 - 39 * e}, ${219 + 36 * e})`);
    veil.addColorStop(1, '#baffca00');
    for (let x = 328; x < WIDTH; x += 2) {
      const p = x * .027 + t * .45;
      const crest = 62 + 20 * sin(p) + 10 * cos(t * .62 + .06 * x + 1.4 * sin(p));
      const alpha = (.055 + e * .09) * (1 + .3 * sin(p * 18)) * clamp(Math.abs(x - 598) / 98);
      ctx.setTransform(1, 0, 0, 1, x, round(crest) - 87);
      rect(0, 0, 2, 113, veil, alpha * 1.18);
    }
    ctx.resetTransform();
    if (e > 0) {
      // The limb moves across the disc while the whole valley cools.
      const x = 598 + 157 * (1 - e) - 2, y = 121 - 23 * (1 - e) - 1;
      const moon = ctx.createRadialGradient(x + 16, y + 23, 8, x, y, 63);
      moon.addColorStop(0, '#111732');
      moon.addColorStop(.92, '#171b39');
      moon.addColorStop(1, '#392c55');
      ctx.globalAlpha = clamp(e * 6);
      disc(x, y, 62, moon);
      ctx.globalAlpha = 1;
      // A bead of sunlight peeks over the upper limb near totality.
      const flash = e ** 22 * (.8 + .17 * sin(t * 1.85));
      glow(648, 80, 31, '#ffae83', flash);
      glow(648, 80, 10, '#fff3b7', flash);
      rect(627, 80, 43, 1, '#fff2ce', flash * .52);
      rect(648, 72, 1, 17, '#fff2ce', flash * .65);
      rect(647, 79, 3, 3, '#fffef3', flash);
    }

    for (const [k, offset] of [0, 4.8, 10.1].entries()) {
      const phase = ((t + offset + .5) % 15) / 1.65;
      if (phase > 1) continue;
      const x = [555, 820, 705][k] - 178 * phase;
      const y = 4 + phase * [94, 72, 53][k];
      const intensity = sin(phase * Math.PI);
      for (let j = 0; j < 52; j++) {
        rect(x + j, y - j * [94, 72, 53][k] / 178, 1, 1, '#dcfff6', (1 - j / 52) * intensity);
      }
      glow(x, y, 6, '#bdffef', intensity * .7);
    }

    clouds.forEach((lines, i) => {
      const x = 230 + (t * (2 + i % 4) + 131 * i) % 700;
      const y = 58 + i * 31 % 102;
      for (const [dx, dy, wide, alpha] of lines) {
        rect(x + dx, y + dy, wide, 1, i % 2 ? '#aef3da' : '#285768', alpha);
      }
    });
  }
  function flyover(t, e, dive) {
    // Outbound at the near ridge, then a smaller eastbound pass in the distance.
    const phase = (t + 16) % 66;
    const inbound = phase > 43;
    const x = inbound ? 257 + (phase - 43) * 28 : 871 - phase * 13;
    const y = (inbound ? 53 : 93) + 6 * sin(t * .49) + 2 * cos(t * 1.24);
    const arc = sin(dive * Math.PI);
    const scale = inbound && dive < .2 ? -.54 : 1 + .6 * arc;
    courier(t, e, x + (592 - x) * dive + 34 * arc, y + (267 - y) * dive,
      scale, -.46 * arc, arc);
  }

  function birds(t) {
    for (let i = 0; i < 7; i++) {
      const x = (265 + (t * 8 + 279) % 670) - 7 * i;
      const y = 124 - i * 2 + 5 * sin(i * 2 + .75 * t) + 10 * cos(t * .39);
      const wing = round(1.45 * sin(t * 5 + i * 2));
      rect(x, y, 2, 1, '#0f2c38');
      for (const sign of [-1, 1]) {
        rect(x + sign, y + round(wing / 2), 1, 1, '#0f2c38');
        rect(x + 2 * sign, y + wing, 1, 1, '#0f2c38');
      }
    }
  }

  function city(t, e, dx, dy) {
    plane(2, dx, dy, e, 0, SEA);
    // Ripple each strip independently and synchronize windows with their reflections.
    for (let j = 0; j < 72; j += 2) {
      const ripple = 1.6 * sin(j * .66 + 2 * t) + .71 * cos(j * .28 + t);
      plane(2, dx + ripple, dy, e, SEA + j, 2);
    }
    for (let i = 1; i < 95; i++) {
      const [x, y] = windows[Math.floor(scatter(i, windows.length))];
      const lit = (.5 + .5 * sin(i * 2.8 + t * (i % 3 + .8))) ** 3;
      const tint = i % 3 ? '#ffda84' : '#9afaff';
      rect(x + dx, y + dy, 1, 1, '#102349', .74 * (1 - lit));
      rect(x + dx, y + dy, 1, 1, tint, lit);
      const depth = 234 - y;
      rect(x + dx + 2 * sin(t * 3 + i), SEA + depth + dy, i % 5 + 2, 1, tint, lit * .6);
    }
    for (let i = 0; i < 42; i++) {
      const depth = (i * 13 + 2.9 * t) % 44;
      const x = 592 + 25 * sin(i * 26) + 4 * cos(i + t * 1.3);
      rect(x + dx, SEA + dy + depth, i % 10 + 3, 1, '#ebffaa',
        (.55 + .26 * sin(t * 3 + i)) * sin(Math.PI * depth / 44));
    }
  }

  function relay(t, x, y) {
    plane(6, x, y, 0);
    const phase = t % 5;
    const pulse = Math.exp(-((phase - .68) ** 2) * 4);
    x += 714;
    y += 67;
    for (const offset of [0, .45, .9]) {
      const p = (phase - offset) / 3.9;
      if (p < 0 || p >= 1) continue;
      ctx.strokeStyle = '#d6ff99';
      ctx.globalAlpha = .38 * (1 - p) ** 2;
      ctx.beginPath();
      ctx.arc(x, y, 5 + p * 62, 0, TAU);
      ctx.stroke();
    }
    glow(x, y, 13 + 11 * pulse, '#e8ffa0', .52 + .42 * pulse);
    rect(x - 1, y - 1, 3, 3, '#fbffe0');
    rect(x - 6, y, 13, 1, '#f9ffd5', pulse);
  }

  return function paint({time: t, mix, lookX, lookY, scroll, entry = 0}) {
    const e = smooth(mix);
    const dx = depth => round((1 - lookX) * depth);
    const dy = depth => round(depth * (.6 * lookY - 1.7 * scroll));
    rect(0, 0, WIDTH, HEIGHT, '#080f15');
    heavens(t, e);
    const dive = smooth(clamp(entry / .34));
    if (dive < .12) flyover(t, e, dive);
    birds(t);
    plane(1, dx(1), dy(1), e);
    city(t, e, dx(2), dy(2));
    plane(3, dx(3), dy(3), 0);
    relay(t, dx(4), dy(4));
    plane(4, dx(5), dy(5), 0);
    plane(5, dx(8), dy(8), 0);
    for (let i = 1; i <= 33; i++) {
      const y = 295 - (t * (2 + i % 4) + i * 39) % 86;
      const x = 428 + scatter(i * .6, 390) + 10 * sin(t * .4 + i) + dx(10);
      const alpha = clamp((y - 209) / 25) * (.44 + .4 * cos(t * 1.3 + i));
      glow(x, y, 3, '#bcff7a', .36 * alpha);
      rect(x, y, 1, 1, '#e6ff9e', alpha);
    }
    rect(0, 0, 498, HEIGHT, shadeLeft);
    rect(0, HEIGHT - 60, WIDTH, 60, shadeBottom);
    if (dive >= .12 && dive < 1) flyover(t, e, dive);
  };
}

// Map the cropped poster's lake to the top of the sticky canvas. The poster
// uses object-fit: cover with different object positions on phones and tablets.
function joinFlight(view, doc, stage) {
  const panel = doc.querySelector('.flight');
  if (!panel || typeof createFlightRenderer !== 'function') return;
  const route = panel.parentElement;
  const vista = stage.querySelector('.vista');
  const canvas = panel.querySelector('canvas');
  const render = createFlightRenderer(canvas, pixelBrush);
  if (!render) return;
  panel.append(stage.querySelector('.vista-controls'));
  panel.hidden = false;
  route.classList.add('flying');
  const origin = {};
  function measure() {
    const r = vista.getBoundingClientRect();
    const scale = Math.max(r.width / WIDTH, r.height / HEIGHT);
    const [ax, ay] = view.getComputedStyle(vista.querySelector('img')).objectPosition.split(' ');
    const left = r.left + (r.width - WIDTH * scale) * parseFloat(ax) / 100;
    const top = r.top + (r.height - HEIGHT * scale) * parseFloat(ay) / 100;
    const overlap = round(stage.getBoundingClientRect().bottom - top - 241 * scale);
    if (route.style.getPropertyValue('--join') !== overlap + 'px') {
      route.style.setProperty('--join', overlap + 'px');
    }
    const box = panel.getBoundingClientRect();
    const unit = canvas.width / Math.max(1, box.width);
    const height = Math.min(680, Math.max(116, round(box.height * unit)));
    if (canvas.height !== height) canvas.height = height;
    origin.x = round((left + 592 * scale - box.left) * unit);
    origin.y = round(26 * scale * height / Math.max(1, box.height));
    origin.scale = unit * scale;
    origin.wide = box.left > 1;
    origin.fadeRight = box.right < doc.documentElement.clientWidth - 1;
  }
  function read() {
    const {top, height} = route.getBoundingClientRect();
    const {entry, travel} = routeProgress(top, height, view.scrollY, view.innerHeight);
    panel.classList.toggle('away', entry > .54);
    panel.classList.toggle('stuck', top <= 0);
    return {entry, travel};
  }
  return {panel, route, measure, read, draw: state => render(state, origin)};
}

// On phones the sticky view only takes up part of the screen. Dock when
// the last section is visible, even when the remaining footer is short.
function routeProgress(top, height, scrollY, viewport) {
  const start = Math.min(top + scrollY, viewport * .74);
  const entry = clamp(1 - top / Math.max(1, start));
  const travel = clamp(-top / Math.max(1, height - viewport));
  return {entry, travel};
}

// The scene clock only advances while visible. A tab restore never jumps a flight
// forward. Reduced motion starts still and a deliberate pause survives visibility changes.
function animateValley(view, doc, stage, paint, flight) {
  const reduced = view.matchMedia('(prefers-reduced-motion: reduce)');
  const controls = (flight?.panel || stage).querySelector('.vista-controls');
  const toggle = controls.querySelector('.playback');
  const eclipse = controls.querySelector('.eclipse');
  const state = {time: 0, mix: 0, lookX: 0, lookY: 0, scroll: 0, entry: 0, travel: 0, boost: 0};
  let paused = reduced.matches, visible = true, inFlight = Boolean(flight), target = 0;
  let entry = 0, travel = 0;
  let aimX = 0, aimY = 0, scroll = 0, frame = null, last = null;
  const running = () => !paused && (visible || inFlight) && !doc.hidden;
  function draw() {
    if (visible) paint(state);
    if (inFlight) flight.draw(state);
  }
  function tick(now) {
    frame = null;
    if (!running()) return;
    if (last == null) last = now;
    // One paint per 30 Hz interval, with time measured from the real last frame.
    if (Math.floor(now * .03) > Math.floor(last * .03)) {
      const dt = Math.min(.09, (now - last) / 1000);
      last = now;
      const ease = 1 - Math.exp(-dt * 5);
      state.time += dt;
      state.mix += Math.sign(target - state.mix) * Math.min(dt / 2.45, Math.abs(target - state.mix));
      state.lookX += (aimX - state.lookX) * ease;
      state.lookY += (aimY - state.lookY) * ease;
      state.scroll += (scroll - state.scroll) * ease;
      // Scroll moves the camera. The independent clock keeps the water flowing
      // when the reader stops and lets a burst decay instead of freezing it.
      const chase = 1 - Math.exp(-dt * 13);
      const speed = (travel - state.travel) * 14 + (entry - state.entry) * 2;
      state.boost += (Math.max(-1, Math.min(1, speed)) - state.boost) * chase;
      state.entry += (entry - state.entry) * chase;
      state.travel += (travel - state.travel) * chase;
      draw();
    }
    frame = view.requestAnimationFrame(tick);
  }
  function sync() {
    toggle.setAttribute('aria-label', paused ? 'Play landscape' : 'Pause landscape');
    toggle.title = paused ? 'Play landscape' : 'Pause landscape';
    toggle.classList.toggle('paused', paused);
    if (running()) {
      if (frame == null) frame = view.requestAnimationFrame(tick);
    } else {
      if (frame != null) view.cancelAnimationFrame(frame);
      frame = last = null;
    }
  }
  function updateScroll() {
    if (flight) ({entry, travel} = flight.read());
    const rect = stage.getBoundingClientRect();
    scroll = clamp(-rect.top / Math.max(1, rect.height));
    // At the seam the still frame must match the poster, even if the user
    // paused in the city. Restore it once without advancing the clock.
    if (paused && entry < 1 && (state.travel || (entry === 0 && state.entry))) {
      Object.assign(state, {entry: 0, travel: 0, boost: 0, scroll: 0});
      draw();
    }
  }
  function resize() {
    flight.measure();
    updateScroll();
    draw();
  }
  stage.addEventListener('pointermove', event => {
    if (!running() || event.pointerType !== 'mouse') return;
    const r = stage.getBoundingClientRect();
    aimX = clamp((event.clientX - r.left) / r.width) * 2 - 1;
    aimY = clamp((event.clientY - r.top) / r.height) * 2 - 1;
  });
  stage.addEventListener('pointerleave', () => { aimX = aimY = 0; });
  view.addEventListener('scroll', updateScroll, {passive: true});
  if (flight) {
    flight.measure();
    view.addEventListener('resize', resize);
    if (view.ResizeObserver) {
      const sizes = new view.ResizeObserver(resize);
      for (const element of [stage, flight.panel, flight.route]) sizes.observe(element);
    }
  }
  toggle.addEventListener('click', () => {
    paused = !paused;
    updateScroll();
    sync();
  });
  eclipse.addEventListener('click', () => {
    target = 1 - target;
    eclipse.setAttribute('aria-pressed', String(Boolean(target)));
    if (!running()) {
      state.mix = target;
      draw();
    }
  });
  reduced.addEventListener('change', () => {
    if (reduced.matches) {
      paused = true;
      state.mix = target;
      draw();
      sync();
    }
  });
  doc.addEventListener('visibilitychange', () => { updateScroll(); sync(); });
  if (view.IntersectionObserver) {
    const observer = new view.IntersectionObserver(entries => {
      for (const item of entries) {
        if (flight && item.target === flight.panel) inFlight = item.isIntersecting;
        else visible = item.isIntersecting;
      }
      updateScroll();
      if (paused) draw();
      sync();
    });
    observer.observe(stage);
    if (flight) observer.observe(flight.panel);
  }
  updateScroll();
  if (!paused) Object.assign(state, {entry, travel});
  draw();
  stage.querySelector('canvas').hidden = false;
  controls.hidden = false;
  sync();
}

function mountValley(view, doc) {
  const stage = doc.querySelector('.hero');
  const canvas = stage?.querySelector('canvas');
  if (!canvas || !view.requestAnimationFrame || !view.matchMedia) return;
  const atlas = new view.Image();
  atlas.onload = () => {
    const paint = createValley(canvas, atlas);
    if (paint) animateValley(view, doc, stage, paint, joinFlight(view, doc, stage));
  };
  atlas.src = 'planes.png';
}

if (typeof document !== 'undefined') mountValley(window, document);
if (typeof module !== 'undefined') module.exports = {animateValley, createValley, routeProgress};
