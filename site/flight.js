'use strict';

// Distances are in the same 400-pixel-wide world on a tall monitor and on a
// phone's short panorama. The ship is the camera's subject on both screens.
function flightPosition({entry, travel, time, boost}, height, origin) {
  const ease = x => x * x * (3 - 2 * x);
  const reach = ease(Math.max(0, Math.min(1, (entry - .34) / .66)));
  const depth = height * .42 * (1 - travel) + 1716 * travel;
  const camera = Math.round((1716 - height * .78) * travel * reach);
  const docked = ease(Math.max(0, Math.min(1, (depth - 1600) / 116)));
  const waypoints = [[0, 170], [120, 122], [274, 294], [455, 172], [610, 314],
    [737, 217], [855, 290], [954, 215], [1075, 314], [1170, 231],
    [1260, 289], [1400, 119], [1540, 280], [1650, 210], [1716, 210]];
  let x = 210;
  for (let i = 1; i < waypoints.length; i++) {
    const [y1, a] = waypoints[i - 1], [y2, b] = waypoints[i];
    if (depth > y2) continue;
    x = a + (b - a) * ease((depth - y1) / (y2 - y1));
    break;
  }
  const drift = reach * (1 - docked);
  return {
    camera, depth: origin.y + (depth - origin.y) * reach, docked, reach,
    x: origin.x + (x - origin.x) * reach + drift * 7 * Math.sin(time * .92),
    y: origin.y + (depth - origin.y) * reach + drift * 4 * Math.cos(time * 1.8),
    scale: origin.scale + (1.42 - origin.scale) * reach,
    bank: drift ? drift * (.09 * Math.sin(depth / 39 + time) - .55 * boost) : 0
  };
}

function createFlightRenderer(canvas, brush) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const {sin, cos, round, floor, PI} = Math;
  const TAU = 2 * PI, W = canvas.width, floorY = 1728;
  const limit = n => Math.max(0, Math.min(1, n));
  const ramp = (n, a, b) => limit((n - a) / (b - a));
  const scatter = (n, range) => (sin(n * 39.721) * 9737 % 1 + 1) % 1 * range;
  const {rect, glow, disc, courier} = brush(ctx);
  function stroke(g, color, x, y, u, v, alpha = 1) {
    g.beginPath();
    g.moveTo(round(x) + .5, round(y) + .5);
    g.lineTo(round(u) + .5, round(v) + .5);
    g.strokeStyle = color;
    g.globalAlpha = alpha;
    g.stroke();
    g.globalAlpha = 1;
  }
  function gradient(g, y, h, colors) {
    const fill = g.createLinearGradient(0, y, 0, y + h);
    colors.forEach((c, i) => fill.addColorStop(i / (colors.length - 1), c));
    return fill;
  }

  // Draw thousands of windows, cables, strata and trees just once. The near
  // layer moves past the lens faster than the buildings behind it.
  function layer(height = 2100) {
    const sheet = canvas.ownerDocument.createElement('canvas');
    sheet.width = W;
    sheet.height = height;
    return sheet.getContext('2d');
  }
  const far = layer(), near = layer(), rail = layer(158);
  if (!far || !near || !rail) return;
  function paintLandscape() {
    let seed = 7581;
    function random(n) {
      seed = seed * 16807 % 2147483647;
      return floor(n * seed / 2147483647);
    }
    const {rect: box, glow: bloom} = brush(far);
    const {rect: ink} = brush(near);
    const deep = '#060f19';
    const sky = (y, h, ...colors) => box(0, y, W, h, gradient(far, y, h, colors));
    sky(0, 100, '#080f1500', '#080f15', '#0b2130');
    sky(100, 363, '#0b2130', '#1d666b', '#66c399', '#0d3d50');
    sky(463, 438, '#071327', '#27274e', '#914463', '#ed7e5d');
    sky(901, 384, '#171b36', '#372a5e', '#266488', '#56b4b1');
    sky(1285, 461, '#0d1929', '#1a3b47', '#448984', '#c4e890');
    box(0, 1746, W, 354, '#080f15');
    for (let i = 0; i < 980; i++) {
      const y = random(1600) + 60;
      box(random(W), y, random(19) + 1, 1, '#e0fbff', random(8) * .009);
    }
    function pine(x, y, h, color) {
      box(x, y - h, 1, h, color);
      for (let j = 3; j < h - 1; j++) {
        const d = 1 + random(j / 4);
        box(x - d, y - h + j, d * 2 + 1, 1, color);
      }
    }
    // Terraced rock with a wet, sunlit edge and hanging growth.
    function cliffs(top, end, gap, color, rim) {
      for (const sign of [-1, 1]) {
        let contour = 0;
        // The skyline breaks into individual trees before the sheer drop.
        const ledge = top + sin(top * .049) * 17;
        for (let d = gap + ledge - top + 8; d < 202; d++) {
          contour = contour * .87 + random(5) - 2;
          const x = 200 + sign * d;
          const h = round(6 + Math.min(42, (d - gap) * .32) + 5 * sin(x * .1) + contour);
          box(x, top - h, 1, h + 1, color);
          if (!random(4)) pine(x, top - h + 3, 5 + random(17), color);
          if (!random(3)) box(x, top - h, 1, 1 + random(9), rim, .32);
        }
        for (let y = top; y < end;) {
          const h = random(15) + 3;
          contour = .79 * contour + random(24) - 12;
          const x = round(200 + sign * (gap + contour + sin(y * .049) * 17));
          box(sign < 0 ? 0 : x, y, sign < 0 ? x : W - x, h, color);
          box(x - 1, y, 2, h, rim, .44);
          for (let j = 0; j < 11; j++) {
            const d = random(53);
            box(x + sign * d, y + random(h), 1 + random(6), 1 + random(h), rim, .04 + random(11) * .01);
          }
          if (y < 460 || y > 1410) {
            if (random(3) === 0) pine(x + sign * 6, y, 7 + random(20), color);
            for (let k = 0; k < 9; k++) {
              box(x + sign * random(15), y, 1, random(17) + 1, '#95efb0', random(5) * .09);
            }
          }
          y += h;
        }
      }
    }
    cliffs(128, 465, 62, '#174653', '#73d9a6');
    cliffs(139, 481, 107, '#0d303e', '#33a08b');
    cliffs(154, 470, 158, '#081929', '#23687b');
    for (let i = 0; i < 120; i++) {
      const x = random(W), y = 418 + random(52);
      pine(x, y, 11 + random(58), '#0c2d3a');
    }
    function skyline(base, tall, hue) {
      for (let depth = 0; depth < 3; depth++) {
        const shade = ['#312c53', '#1c2442', '#0a192b'][depth];
        for (let x = -6; x < W;) {
          const w = 7 + random(11 + depth * 6);
          const height = 17 + floor((.26 + random(75) / 100) * (tall - depth * 46));
          const top = base - height;
          box(x, top, w, height, shade, depth ? 1 : .6);
          box(x, top, 2, height, hue, .25);
          box(x + 2, top - 4, w - 5, 4, shade);
          if (random(2)) {
            const antenna = 6 + random(16);
            box(x + 4, top - antenna, 1, antenna, shade);
            box(x + 4, top - antenna, 1, 1, '#ffe4aa');
          }
          for (let i = 4; i < height; i += 4) {
            const shade = random(4) ? hue : '#90faff';
            if (!random(4)) box(x + 2, top + i, w - 4, 1, shade, .47);
            else for (let j = 3; j < w - 2; j += 3) {
              if (random(2)) box(x + j, top + i, 1, 2, shade, .3 + random(6) * .11);
            }
          }
          x += w + random(4);
        }
      }
    }
    bloom(175, 773, 174, '#fc906c', .45);
    bloom(267, 1111, 159, '#7beef9', .4);
    skyline(924, 235, '#ffb484');
    skyline(1303, 202, '#70dbef');
    skyline(1771, 160, '#ddf7b3');
    cliffs(1390, 1810, 143, '#0c2a38', '#85dbae');
    cliffs(1444, 1936, 182, deep, '#649394');
    // Layered industrial walls keep a clear lane down the middle.
    for (const side of [-1, 1]) {
      for (let y = 477; y < 1380;) {
        const h = 47 + random(87);
        const w = 22 + random(51);
        const x = side < 0 ? 0 : W - w;
        const light = y < 876 ? '#fb976c' : '#50d7f0';
        box(x, y, w, h, '#0a1422');
        box(x, y, w, 2, '#395065');
        for (let i = 0; i < w; i += 5) box(x + i, y + 3, 2, h - 3, '#202d42', .66);
        const edge = x + (side < 0 ? w : 0);
        box(edge - 1, y, 2, h, '#32415d');
        box(edge, y + 7, 1, floor(h / 3), light);
        const sign = edge + side * 14;
        box(sign - 3, y + 11, 9, 29, deep);
        box(sign - 2, y + 12, 7, 27, light, .65);
        for (let i = 0; i < 5; i++) box(sign - 2, y + 14 + i * 5, 2 + random(6), 2, '#fee4b1');
        bloom(sign, y + 23, 30, light, .42);
        for (let k = 0; k < 4; k++) {
          const yy = y + h - k * 3;
          box(x - 5, yy, w + 10, 2, '#263954');
          box(edge - 3, yy, 5, 1, light);
        }
        y += h;
      }
    }
    // Suspension trusses, rails and cable runs at three depths.
    for (const y of [318, 470, 918, 1320]) {
      const g = y === 318 ? rail : far;
      if (g === rail) g.translate(0, -254);
      const {rect: girder} = brush(g);
      const color = y === 318 ? '#102638' : deep;
      for (let x = 0; x < W; x += 16) {
        stroke(g, color, x, y, x + 16, y + 13);
        stroke(g, color, x, y + 13, x + 16, y);
        girder(x, y, 2, 14, color);
        girder(x + 1, y + 3, 1, 6, '#526579');
        girder(x + 4, y + 14, 3, 1, '#ffcf83');
      }
      girder(0, y, W, 3, color);
      girder(0, y + 13, W, 3, color);
      girder(0, y, W, 1, '#708384');
      for (const x of [70, 319]) {
        girder(x, y - 51, 6, y === 318 ? 144 : 70, color);
        girder(x - 2, y - 48, 10, 6, color);
        girder(x, y - 51, 2, 1, '#ffab75');
        if (y === 318) {
          girder(x + 1, y + 16, 1, 76, '#346173');
          girder(x - 4, y + 86, 15, 7, color);
        } else {
          girder(x - 3, y + 18, 12, 3, color);
          girder(x, y + 21, 6, 1, '#ffbe78');
        }
      }
      for (let x = 74; x < 322; x++) {
        const a = 34 * (1 - ((x - 198) / 124) ** 2);
        girder(x, y - 46 + a, 1, 2, color);
        if (x % 18 === 0) girder(x, y - 46 + a, 1, round(46 - a), color);
      }
    }
    // Foreground framing passes in front of the craft.
    for (const y of [158, 453, 671, 977, 1180, 1450]) {
      const slope = random(2) ? .14 : -.14;
      for (let x = 0; x < W; x++) {
        const h = round(y + slope * (x - 200) - .00081 * (x - 200) ** 2);
        ink(x, h, 1, 1, deep);
        ink(x, h + 6, 1, 2, deep);
        if (x % 52 === 0) ink(x, h, 3, 10, deep);
      }
      for (const side of [-1, 1]) {
        const pole = 200 + side * (151 + random(20));
        const base = round(y + slope * (pole - 200) - .00081 * (pole - 200) ** 2);
        ink(pole - 2, base - 18, 5, 47, deep);
        ink(pole - 5, base - 14, 11, 4, deep);
        ink(pole, base - 8, 1, 11, '#407481');
        ink(pole - 1, base - 20, 2, 2, '#85fcda');
        ink(pole - side * 6, base + 21, side * 60, 8, deep);
        ink(pole - side * 6, base + 22, side * 58, 1, '#334058');
        for (let j = 0; j < 52; j++) ink(pole + side * j, base + 29, 1, round(j * .66), deep);
      }
    }
  }
  paintLandscape();

  const waterfall = gradient(ctx, 64, 361, ['#c5ffcf', '#61dcc7', '#21b2b5', '#257b94', '#9cdac2']);
  function falls(t, entry, speed, origin) {
    // A trickle at rest widens into a cascade as the camera leaves the lake.
    const surge = ramp(entry, .04, .85);
    const center = y => {
      const turn = ramp(y, 5, 112);
      return origin.x + (187 - origin.x) * turn * turn * (3 - 2 * turn);
    };
    const span = y => (5 + 13 * surge + 2 * sin(.055 * y + t * 1.4) +
      (7 + 7 * surge) * ramp(y, 90, 365)) * (.3 + .7 * ramp(y, 0, 61));
    const tide = (y, n = 0) => center(y) + span(y) * n;
    glow(184, 333, 138, '#77fcef', .32);
    glow(186, 128, 96, '#67eecc', .35);
    // Stagger the streaks and accelerate the foam under gravity.
    for (let y = 0; y < 420; y += 2) {
      const r = round(span(y));
      const x = center(y);
      const alpha = ramp(y, 0, 32);
      rect(x - r - 4, y, r * 2 + 8, 2, '#56dccb', alpha * .24);
      rect(x - r, y, 2 * r, 2, waterfall, alpha * .76);
      rect(x - r * .42, y, round(r * .83), 2, '#08668a', alpha * .38);
    }
    for (let i = 1; i < 145; i++) {
      const phase = (scatter(i, 1) + t * (.29 + i % 4 * .043)) % 1;
      const y = 416 * phase ** 1.69;
      const u = scatter(i * 7, 2.26) - 1.13;
      const x = tide(y, u);
      const tail = Math.min(417 - y, 1 + phase * (6 + i % 24 + speed * 14));
      stroke(ctx, i % 3 ? '#d9ffdd' : '#177f96', x, y, tide(y + tail, u), y + tail,
        ramp(y, 1, 21) * (.2 + scatter(i, .66)));
    }
    for (const [x, y, length] of [[92, 161, 161], [111, 233, 190], [282, 181, 216], [299, 249, 160]]) {
      rect(x, y, 5, length, '#61cfbd', .33);
      for (let i = 0; i < 12; i++) {
        const d = (t * (80 + i % 3 * 20) + i * 27) % length;
        rect(x + i % 6, y + d, 1, 11, '#9deed7', .48);
      }
    }
    rect(0, 410, W, 60, gradient(ctx, 410, 60, ['#236372', '#184453', '#092033']));
    for (let i = 0; i < 160; i++) {
      const z = scatter(i, 44);
      const x = scatter(i + 270, W) + 6 * sin(t + i);
      const bright = 1 - limit(Math.abs(x - 182) / 156);
      rect(x, 411 + z, 2 + i % 13, 1, '#c6ffc5', (.45 + .22 * cos(i + t * 2)) * (.16 + bright));
    }
    for (let i = 0; i < 60; i++) {
      const p = (t * .36 + i * .29) % 1;
      const x = 186 + (i % 2 ? 1 : -1) * (p * 72 + scatter(i, 28));
      const y = 411 - p * scatter(i, 47) + 5 * sin(i + t);
      disc(x, y, 2 + p * 11, 'rgba(177,255,225,' + .21 * (1 - p) + ')');
      rect(x, y, 1, 2, '#bafff7', 1 - p);
    }
    glow(185, 410, 79, '#cdfed9', .66);
    const nose = (t * 35 + 116 + 119 * entry) % 654 - 14;
    for (let i = 0; i < 6; i++) {
      const x = round(nose) - i * 41;
      rect(x - 40, 310, 39, 7, '#132838');
      rect(x - 40, 309, 37, 1, '#6dabb6');
      rect(x - 39, 315, 38, 1, '#da8b59');
      for (let j = 0; j < 5; j++) rect(x - 37 + 7 * j, 311, 5, 2, '#ffe599');
    }
    glow(nose, 314, 14, '#ffb55b', .85);
    rect(nose - 2, 313, 4, 2, '#fffacb');
    ctx.drawImage(rail.canvas, 0, 254);
  }

  function traffic(t, camera, bottom) {
    for (let i = 0; i < 32; i++) {
      const y = 503 + i * 25;
      if (y < camera - 5 || y > bottom + 5) continue;
      const dir = i % 2 ? 1 : -1;
      const x = 198 + dir * ((i * 91 + t * (21 + i % 4 * 13)) % 332 - 166);
      const lamp = i % 2 ? '#f8948f' : '#8afcf1';
      rect(x, y, 10, 2, '#122332');
      rect(x + 2, y - 1, 5, 1, '#122332');
      rect(x + 4 + dir * 4, y, 2, 1, lamp);
      rect(x + 4 - dir * 5, y, -13 * dir, 1, lamp, .4);
    }
    for (const [x, y, dir] of [[325, 891, -1], [68, 1283, 1]]) {
      if (y < camera || y - 236 > bottom) continue;
      const u = x + dir * (112 + sin(t * .6 + y) * 107);
      const cone = gradient(ctx, y - 237, 237, ['#85deff00', '#8ee9ff1a', '#b6faff9a']);
      ctx.fillStyle = cone;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(u - 42, y - 236);
      ctx.lineTo(u + 42, y - 236);
      ctx.fill();
      glow(x, y, 11, '#8ee9ff', .85);
    }
  }

  function ring(x, y, radius, color, alpha, start = 0, length = TAU, width = 1) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.arc(round(x), round(y), radius, start, start + length);
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.globalAlpha = 1;
  }
  function drone(x, y, t, alert) {
    glow(x, y, 27, '#ff403e', .58 + alert * .24);
    for (const s of [-1, 1]) {
      rect(x + s * 12 - 5, y - 4, 11, 4, '#21172c');
      rect(x + s * 12 - 4, y, 8, 1, '#ff6b5c');
      rect(x + s * 12 - 2, y + 1, 4, 3 + round(2 * sin(t * 19)), '#ffa883');
      rect(x + s * 12 - 4, y - 6, 8, 2, '#a35f80');
      rect(x + s * 8 - 3, y - 3, 6, 2, '#281e36');
    }
    rect(x - 6, y - 5, 12, 12, '#231630');
    rect(x - 8, y - 3, 16, 8, '#25152e');
    rect(x - 4, y - 7, 8, 2, '#ff9382');
    rect(x - 5, y, 11, 3, '#fc404d');
    rect(x - 1 + sin(t * 4), y, 5, 2, '#fff4af');
    rect(x - 2, y + 7, 5, 1, '#ff9b53');
    if (alert) ring(x, y, 22 + 3 * cos(t * 3), '#fe8a63', alert * .83, t * 2, 4.2);
  }

  function bolt(x, y, u, v, p, color) {
    if (p <= 0 || p >= 1) return;
    const head = Math.min(1, p * 1.33), tail = Math.max(0, p * 1.33 - .33);
    const dx = u - x, dy = v - y;
    const a = x + dx * head, b = y + dy * head;
    stroke(ctx, color, x, y, a, b, .34);
    ctx.lineWidth = 3;
    stroke(ctx, color, x + dx * tail, y + dy * tail, a, b, .82);
    ctx.lineWidth = 1;
    stroke(ctx, '#fffacb', x + dx * tail, y + dy * tail, a, b);
    glow(a, b, 11, color, .86);
  }

  function burst(x, y, age, seed) {
    const p = age / 1.42;
    if (p >= 1) return;
    const hot = (1 - p) ** 4;
    glow(x, y, 99, '#ff7141', .88 * (1 - p));
    ring(x, y, 9 + 95 * (1 - (1 - p) ** 3), '#ffc685', hot, 0, TAU, 2);
    // Expand clustered pixel lobes into smoke. The smaller hot cores burn out first.
    for (let i = 0; i < 16; i++) {
      const a = i * 2.4 + seed, d = (8 + 30 * scatter(i, 1)) * (1 - (1 - p) ** 5);
      const u = round(x + d * cos(a)), v = round(y + d * sin(a) - p * p * 39);
      const r = round((8 + i % 11) * (1 - p) * (.36 + .64 * sin(p ** .5 * PI)));
      for (let j = -r; j < r; j += 3) {
        const w = round(Math.sqrt(r * r - j * j));
        rect(u - w, v + j, w * 2, 3, '#392639', (1 - p) * .63);
        if (p < .51) rect(u - w, v + j, w * 2, 3, '#ff562c', Math.min(1, hot * 2));
        if (p < .38) rect(u - w * .6, v + j - 1, w, 2, '#ffda68', Math.min(1, hot * 3));
      }
    }
    glow(x, y, 26, '#fffaba', hot);
    for (let i = 0; i < 52; i++) {
      const a = i * 2.4 + seed;
      const r = (1 - (1 - p) ** 3) * (42 + scatter(i, 75));
      const u = x + r * cos(a), v = y + r * sin(a) + 84 * p * p;
      stroke(ctx, i % 3 ? '#ffae45' : '#fffbb6', u, v,
        u - 11 * cos(a) * (1 - p), v - 11 * sin(a) * (1 - p) - 14 * p, 1 - p);
    }
  }

  const patrol = [[630, 94], [853, 138], [1067, 86], [1255, 116]].map(([depth, x]) => ({
    depth, x, hit: null
  }));
  let previousDepth;
  function skirmish(ship, t, speed) {
    for (const foe of patrol) {
      const remaining = foe.depth - ship.depth;
      if (remaining > 130) foe.hit = null;
      if (remaining > 350 || remaining < -270) continue;
      const alert = ramp(remaining, 142, 47);
      const x = foe.x + 21 * sin(t * 1.65 + foe.depth) + 32 * (1 - alert);
      const y = foe.depth - Math.max(remaining - 18, 0) * .63 + 13 * cos(t * 2.4 + foe.x);
      if (previousDepth < foe.depth && remaining <= 0 && !foe.hit) {
        foe.hit = {at: t, x, y};
      }
      if (foe.hit) {
        const age = t - foe.hit.at;
        // The impact has its own short clock, even if the scroll wheel stops.
        if (age < .14) {
          bolt(ship.x - 20, ship.y, foe.hit.x, foe.hit.y, .1 + age * 6, '#77fff2');
          drone(foe.hit.x, foe.hit.y, t, 1);
        } else {
          burst(foe.hit.x, foe.hit.y + Math.max(0, Math.min(96, -remaining)) * .55,
            age - .14, foe.depth);
        }
        continue;
      }
      if (remaining < 0) continue;
      drone(x, y, t, alert);
      if (alert) {
        const phase = (t + foe.depth - remaining * .009) % 2.4;
        const u = ship.x + 36;
        bolt(x, y, u, ship.y - 31, phase * 2.15, '#ff644d');
        bolt(x, y, u, ship.y + 32, (phase - .26) * 2, '#ff784c');
        bolt(ship.x - 19, ship.y, x - 36, y + 22, (phase - 1.16) * 2.1, '#6df7fb');
        if (speed > .1) bolt(ship.x, ship.y, x, y, ramp(remaining, 48, 0), '#68ffd5');
      }
    }
    previousDepth = ship.depth;
  }

  // Pixel coordinates of the fork and dot in icon.svg. Each chip takes a
  // different spiral into the mark and follows the same path back on ascent.
  const chips = [];
  for (let v = 0; v <= 58; v += 2) {
    for (let u = -32; u <= 32; u += 2) {
      if (Math.abs(u) <= 32 - v * 16 / 29 && Math.abs(u) >= 16 - v * 8 / 15) {
        chips.push([u, v - 26]);
      }
    }
  }
  function signal(x, y, docked, t) {
    if (docked === 0) return;
    glow(x, y, 65, '#061b2a', docked);
    for (const [i, [u, v]] of chips.entries()) {
      const p = ramp(docked * 1.5 - scatter(i, .5), 0, 1);
      if (!p) continue;
      const r = (1 - p) ** 2 * 64;
      const a = i * 2.4 + (1 - p) * TAU + t * .45;
      const light = cos(v * .08 - t * 1.9);
      rect(x + u * p + r * cos(a), y + v * p + r * sin(a), 2, 2,
        light > .83 ? '#fcffbf' : '#c6ff7f', p);
    }
    if (docked > .75) {
      const r = (docked - .75) * 24;
      glow(x, y - 23, r * 3, '#d7ff83', .65 + .25 * cos(t * 3));
      disc(x, y - 23, r, '#f4ffaf');
    }
  }

  function spaceport(ship, t, height) {
    const x = 210, y = 1602;
    const power = ramp(ship.depth, 1350, 1640);
    const light = .44 + .36 * power + .14 * sin(t * 2);
    // Turbine ribs, concentric lights and a slow spiral around the gate.
    ctx.save();
    const size = Math.min(1, height / 306);
    ctx.translate(x, floorY);
    ctx.scale(size, size);
    ctx.translate(-x, -floorY);
    glow(x, y, 167, '#96ffcc', light);
    disc(x, y, 98, '#102836');
    disc(x, y, 91, '#25435a');
    disc(x, y, 86, '#071827');
    ring(x, y, 100, '#aeffe2', .73);
    ring(x, y, 76, '#417181', 1, 0, TAU, 7);
    for (let i = 0; i < 32; i++) {
      const a = i * PI / 16;
      ring(x, y, 93, '#071826', 1, a, .151, 14);
      ring(x, y, 94, i % 4 ? '#82c6c6' : '#faffc1', i % 4 ? .57 : 1, a, .097, 2);
      ring(x, y, 79, '#afffec', light, a + .2 * t + power * 5, .15, 3);
    }
    glow(x, y, 96, '#18ecca', light);
    for (let i = 0; i < 166; i++) {
      const r = 71 * ((scatter(i, 1) + t * .12) % 1);
      const a = TAU * (i % 3) / 3 + t * .73 - r * .066 + scatter(i, .53) + power * 7;
      rect(x + r * cos(a), y + r * sin(a), i % 4 === 1 ? 2 : 1, 1,
        i % 2 ? '#f5ffbb' : '#8affeb', light * sin(PI * r / 71));
    }
    glow(x, y, 34, '#ceffb9', light * (1 - ship.docked));
    signal(x, y, ship.docked, t);
    for (const sign of [-1, 1]) {
      const a = x + sign * 94;
      rect(a - 8, y + 13, 16, 135, '#0b2132');
      rect(a - 6, y + 18, 7, 85, '#193f4b');
      for (let i = 0; i < 6; i++) rect(a - 4, y + 26 + i * 13, 6, 3, '#90ffd7', light);
    }
    if (ship.docked > .97) {
      const p = (t % 4.2) / 4.2;
      ring(x, y, 102 + p * 87, '#99ffe1', .64 * (1 - p) ** 3, 0, TAU, 2);
    }
    ctx.restore();
    rect(0, 1746, W, 198, gradient(ctx, 1746, 198, ['#20606b', '#102639', '#080f15']));
    for (let i = 0; i < 136; i++) {
      const d = scatter(i, 92);
      rect(202 + sin(i) * (26 + d * 1.5) + cos(d + t) * 8, 1747 + d, i % 17 + 3, 1,
        i % 4 ? '#8dfbe6' : '#fff3a2', (.37 + .31 * sin(i + t * 1.7)) * (1 - d / 92));
    }
    for (let i = -3; i <= 3; i++) {
      rect(x + i * 25 - 5, floorY, 10, 26, '#0c2032');
      rect(x + i * 25 - 4, floorY, 2, 20, '#1e4a5d');
      const lamp = i % 2 ? '#ffae5d' : '#adff93';
      glow(x + i * 25, floorY, 17, lamp, .46 + .4 * cos(i + t * 3));
    }
    rect(x - 103, floorY, 206, 11, '#0a192a');
    rect(x - 101, floorY, 202, 2, '#75979e');
    for (let i = 0; i < 16; i++) {
      rect(x - 93 + 12 * i, floorY + 4, 6, 2, ship.docked > .95 ? '#b7ff99' : '#ffba6b');
    }
    for (const s of [-1, 1]) {
      rect(x + 97 * s, floorY - 47, 2, 50, '#102531');
      glow(x + 97 * s, floorY - 47, 14, '#fffda4', light);
      rect(x + 97 * s - 1, floorY - 48, 4, 2, '#ffffae');
    }
  }

  const wake = [];
  function jetTrail(ship, t, speed) {
    const last = wake.at(-1);
    if (!last || last.time !== t) {
      wake.push({x: ship.x + 26, y: ship.y + ship.bank * 26, time: t});
    }
    while (wake.length > 14 || t - wake[0].time > .42) wake.shift();
    if (speed < .05 || ship.docked > .95) return;
    for (let i = 1; i < wake.length; i++) {
      const a = wake[i - 1], b = wake[i];
      if (Math.abs(b.y - a.y) > 85) continue;
      const strength = i / wake.length * speed;
      stroke(ctx, '#aaffff', a.x, a.y, b.x, b.y, strength);
      stroke(ctx, '#47f3e5', a.x + 3, a.y + 3, b.x + 3, b.y + 3, strength * .61);
    }
  }

  return function render(state, origin) {
    const {entry, boost, time: t, mix} = state;
    const height = canvas.height;
    const ship = flightPosition(state, height, origin);
    const {camera, docked, reach, x, y, bank, scale} = ship;
    const speed = Math.abs(boost);
    const bottom = camera + height;
    ctx.clearRect(0, 0, W, height);
    ctx.save();
    ctx.translate(0, -camera);
    ctx.drawImage(far.canvas, 0, 0);
    if (camera < 479) falls(t, entry, speed, origin);
    if (bottom > 470 && camera < 1300) traffic(t, camera, bottom);
    if (bottom > 1410) spaceport(ship, t, height);
    if (mix) {
      ctx.globalCompositeOperation = 'source-atop';
      rect(0, camera, W, height, '#371253', .35 * mix);
      glow(204, camera + height * .32, 215, '#8746ef', .28 * mix);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (entry >= .34) {
      jetTrail(ship, t, speed);
      skirmish(ship, t, speed);
      if (ship.depth < 448 && ship.depth > 190) {
        const d = ramp(ship.depth, 302, 405) * ramp(ship.depth, 448, 424);
        glow(x, 412, 17 + 37 * d, '#fffdb4', .75 * d);
        rect(x - 15, 416, 29, 1, '#ffed81', .85 * d);
      }
      courier(t, .36 + .64 * mix, x, y, scale, bank, speed * (1 - docked),
        1 - docked);
      const thrust = reach * (1 - docked);
      for (const side of [-1, 1]) {
        const u = x + side * 11;
        const v = y + side * bank * 11 + 7;
        glow(u, v, 9 + speed * 7, '#63eaff', .74 * thrust);
        rect(u - 1, v, 2, round(3 + 7 * speed), '#c3ffff', thrust);
      }
    } else wake.length = 0;
    // A close fly-by of cables, pollen and streaks reinforces the sense of depth.
    const lead = round((camera - 660) * .12);
    ctx.drawImage(near.canvas, 0, -lead);
    for (let i = 0; i < 120; i++) {
      const py = 60 + (scatter(i, 2140) + t * (4 + i % 9)) % 2140 - lead;
      if (py < camera || py > bottom) continue;
      const px = scatter(i * 5, W) + 5 * sin(i + t);
      const tint = py > 520 && py < 1320 ? '#ffb770' : '#d2ffa9';
      glow(px, py, 4, tint, .34);
      rect(px, py, 1, 1 + round(speed * 12), tint, .55 + .33 * sin(i + t * 1.8));
    }
    ctx.restore();
    // Fade into the reading column, never into its text.
    if (origin.wide || origin.fadeRight) {
      ctx.globalCompositeOperation = 'destination-in';
      const edge = ctx.createLinearGradient(0, 0, W, 0);
      edge.addColorStop(0, '#0000');
      edge.addColorStop(.18, '#000');
      edge.addColorStop(.84, '#000');
      edge.addColorStop(1, origin.fadeRight ? '#0000' : '#000');
      rect(0, 0, W, height, edge);
      ctx.globalCompositeOperation = 'source-over';
    }
  };
}

if (typeof module !== 'undefined') module.exports = {flightPosition, createFlightRenderer};
