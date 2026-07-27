/* geometry.js — field coordinate system, math helpers, static field rendering.
 *
 * Coordinate system is in FEET, from the batter's point of view:
 *   origin (0,0)  = back tip of home plate
 *   +y            = straight out toward center field
 *   +x            = toward the right-field (first base) side
 *   -x            = toward the left-field (third base) side
 * "Angle" everywhere in this app means degrees off the center-field line:
 *   -45 = left field foul line, 0 = dead center, +45 = right field foul line.
 */

const F = (() => {

  const RAD = Math.PI / 180;
  const BASE = 90;                 // feet between bases
  const D = BASE / Math.SQRT2;     // 63.64 — x/y offset of 1B and 3B from home

  const BASES = {
    home:   { x: 0,  y: 0 },
    first:  { x: D,  y: D },
    second: { x: 0,  y: BASE * Math.SQRT2 },   // 127.28
    third:  { x: -D, y: D },
    mound:  { x: 0,  y: 60.5 },
  };

  /* Outfield fence: 330 down the lines, 400 to dead center, ~375 in the alleys. */
  function fenceR(angDeg) {
    return 330 + 70 * Math.cos(2 * angDeg * RAD);
  }

  /* --- vector helpers ------------------------------------------------- */

  // polar -> cartesian.  d = distance from home plate, a = angle off center.
  function pt(d, a) {
    return { x: d * Math.sin(a * RAD), y: d * Math.cos(a * RAD) };
  }
  function dist(p)          { return Math.hypot(p.x, p.y); }
  function ang(p)           { return Math.atan2(p.x, p.y) / RAD; }
  function sub(a, b)        { return { x: a.x - b.x, y: a.y - b.y }; }
  function add(a, b)        { return { x: a.x + b.x, y: a.y + b.y }; }
  function len(v)           { return Math.hypot(v.x, v.y); }
  function lerp(a, b, t)    { return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; }
  function gap(a, b)        { return Math.hypot(a.x - b.x, a.y - b.y); }

  // A point on the straight line from `from` to `to`, `feet` away from `to`.
  // This is how a cutoff man lines himself up: in the throwing lane, at a
  // sensible distance in front of the base he is protecting.
  function inLine(from, to, feet) {
    const v = sub(from, to), L = len(v) || 1;
    return { x: to.x + v.x / L * feet, y: to.y + v.y / L * feet };
  }

  // Clamp a point so a fielder never ends up in the stands or behind the plate.
  function clampToField(p) {
    const a = Math.max(-52, Math.min(52, ang(p)));
    const d = Math.max(-46, Math.min(fenceR(a) + 12, dist(p)));
    return clampToView(pt(d, a), 14);
  }

  // Hard-clamp anything to the drawable canvas, so nothing renders off-screen.
  function clampToView(p, m) {
    m = m === undefined ? 12 : m;
    return { x: Math.max(-X_HALF + m, Math.min(X_HALF - m, p.x)),
             y: Math.max(Y_MIN + m, Math.min(Y_MAX - m, p.y)) };
  }

  /* --- screen transform ------------------------------------------------ */
  // The viewBox is cropped tight to what we actually draw: the fair field plus
  // just enough foul ground for down-the-line balls and the backups behind
  // home. 1 viewBox unit = 1 foot, so the numbers below are literally the
  // field extents in feet.
  const X_HALF = 275;   // out to the foul-ball region past the poles
  const Y_MIN  = -55;   // behind the plate, where backups end up
  const Y_MAX  = 420;   // just past the center-field fence
  const VB_W = X_HALF * 2, VB_H = Y_MAX - Y_MIN;
  const ORIGIN_X = X_HALF, ORIGIN_Y = Y_MAX, SCALE = 1;

  function S(p)  { return { x: ORIGIN_X + p.x * SCALE, y: ORIGIN_Y - p.y * SCALE }; }
  function unS(s){ return { x: (s.x - ORIGIN_X) / SCALE, y: (ORIGIN_Y - s.y) / SCALE }; }

  function path(points, close) {
    const d = points.map((p, i) => {
      const s = S(p);
      return (i ? 'L' : 'M') + s.x.toFixed(1) + ' ' + s.y.toFixed(1);
    }).join(' ');
    return d + (close ? ' Z' : '');
  }

  /* --- static field artwork ------------------------------------------- */

  function fencePoints() {
    const out = [];
    for (let a = -45; a <= 45; a += 1.5) out.push(pt(fenceR(a), a));
    return out;
  }

  // The infield dirt is an arc of radius 95ft centered on the mound, cut off
  // by the two foul lines. Sample it and keep only the fair-territory part.
  function infieldDirt() {
    const c = BASES.mound, r = 95, out = [];
    for (let t = -180; t <= 180; t += 2) {
      const p = { x: c.x + r * Math.sin(t * RAD), y: c.y + r * Math.cos(t * RAD) };
      if (p.y > 2 && Math.abs(ang(p)) <= 45) out.push(p);
    }
    out.sort((p, q) => ang(p) - ang(q));
    return [BASES.home, ...out, BASES.home];
  }

  function renderField(svg) {
    const NS = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('id', 'staticField');

    const el = (tag, attrs) => {
      const e = document.createElementNS(NS, tag);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      g.appendChild(e);
      return e;
    };

    // foul territory / backdrop
    el('rect', { x: 0, y: 0, width: VB_W, height: VB_H, class: 'foulground' });

    // fair outfield grass
    el('path', { d: path([BASES.home, ...fencePoints(), BASES.home], true), class: 'grass' });

    // warning track
    const track = [];
    for (let a = -45; a <= 45; a += 1.5) track.push(pt(fenceR(a) - 16, a));
    el('path', {
      d: path([...fencePoints(), ...track.reverse()], true),
      class: 'track',
    });

    // infield dirt + infield grass
    el('path', { d: path(infieldDirt(), true), class: 'dirt' });
    const inset = 0.80;
    el('path', {
      d: path([BASES.home, BASES.first, BASES.second, BASES.third].map(
        p => ({ x: p.x * inset, y: 12 + (p.y - 12) * inset })), true),
      class: 'infgrass',
    });

    // base paths
    [[BASES.home, BASES.first], [BASES.first, BASES.second],
     [BASES.second, BASES.third], [BASES.third, BASES.home]].forEach(seg =>
      el('path', { d: path(seg, false), class: 'basepath' }));

    // foul lines, home plate out to the poles
    el('path', { d: path([BASES.home, pt(fenceR(-45), -45)]), class: 'foulline' });
    el('path', { d: path([BASES.home, pt(fenceR( 45),  45)]), class: 'foulline' });

    // fence
    el('path', { d: path(fencePoints(), false), class: 'fence' });

    // foul poles: yellow markers standing where each line meets the fence
    [-45, 45].forEach(a => {
      const s = S(pt(fenceR(a), a));
      el('circle', { cx: s.x, cy: s.y, r: 9, class: 'polehalo' });
      el('circle', { cx: s.x, cy: s.y, r: 5, class: 'foulpole' });
    });

    // mound + rubber
    const m = S(BASES.mound);
    el('circle', { cx: m.x, cy: m.y, r: 9 * SCALE, class: 'mound' });

    // bases
    [BASES.first, BASES.second, BASES.third].forEach(b => {
      const s = S(b);
      el('rect', { x: s.x - 4, y: s.y - 4, width: 8, height: 8,
                   transform: `rotate(45 ${s.x} ${s.y})`, class: 'bag' });
    });
    const h = S(BASES.home);
    el('rect', { x: h.x - 3.5, y: h.y - 3.5, width: 7, height: 7,
                 transform: `rotate(45 ${h.x} ${h.y})`, class: 'bag' });

    // distance markers
    [[-45, '330'], [0, '400'], [45, '330']].forEach(([a, txt]) => {
      const s = S(pt(fenceR(a) - 26, a));
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', s.x); t.setAttribute('y', s.y);
      t.setAttribute('class', 'distmark');
      t.textContent = txt;
      g.appendChild(t);
    });

    svg.appendChild(g);
  }

  return { RAD, BASE, BASES, fenceR, pt, dist, ang, sub, add, len, lerp, gap,
           inLine, clampToField, clampToView, S, unS, path, renderField,
           SCALE, VB_W, VB_H };
})();
