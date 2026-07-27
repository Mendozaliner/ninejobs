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

  /* ===================================================================
   * KEELESDALE NORTH PARK — 415 Black Creek Dr, Toronto
   *
   * This outfield is not an arc. Both corners are cut off at 45 degrees
   * from the foul poles and center field is a flat wall, giving the park
   * its kite silhouette: a square stood on one corner with the far point
   * sliced flat.
   *
   * The consequence is worth knowing as a defender: the power alleys play
   * DEEPER (331 ft) than dead center (315 ft), which is the reverse of a
   * normal ballpark. Balls hit to straightaway center get to the wall in
   * a hurry; balls in the gaps keep running.
   *
   * The whole park is driven by these two numbers.
   * =================================================================== */
  const PARK = {
    foulPole: 295,   // ft down each line to where the fence turns in
    cf:       315,   // ft to the flat center-field wall
    track:     15,   // warning track width
  };

  const POLE_XY  = PARK.foulPole / Math.SQRT2;              // 208.6
  const CORNER_X = POLE_XY - (PARK.cf - POLE_XY);           // 102.2

  // Fair-territory boundary, left foul pole -> right foul pole.
  const FENCE = [
    { x: -POLE_XY,  y: POLE_XY },   // left foul pole
    { x: -CORNER_X, y: PARK.cf },   // left-center corner
    { x:  CORNER_X, y: PARK.cf },   // right-center corner
    { x:  POLE_XY,  y: POLE_XY },   // right foul pole
  ];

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

  /* --- fence distance -------------------------------------------------- */

  // Where does a ray from home plate at this angle meet the outfield wall?
  // Segment intersection rather than a formula, so re-shaping PARK above
  // automatically re-shapes home-run detection, fielder depths and clamping.
  function rayHit(dir, A, B) {
    const ex = B.x - A.x, ey = B.y - A.y;
    const den = ex * dir.y - dir.x * ey;
    if (Math.abs(den) < 1e-9) return null;
    const t = (ex * A.y - A.x * ey) / den;          // distance along the ray
    const s = (dir.x * A.y - A.x * dir.y) / den;    // position along the segment
    return (t > 0 && s >= -1e-6 && s <= 1 + 1e-6) ? t : null;
  }

  function fenceR(angDeg) {
    const a = Math.max(-45, Math.min(45, angDeg));
    const dir = { x: Math.sin(a * RAD), y: Math.cos(a * RAD) };
    for (let i = 0; i < FENCE.length - 1; i++) {
      const t = rayHit(dir, FENCE[i], FENCE[i + 1]);
      if (t !== null) return t;
    }
    return PARK.foulPole;
  }

  const CORNER_A = ang({ x: CORNER_X, y: PARK.cf });   // ~18 deg — the alleys

  // Inner edge of the warning track: each wall segment pushed straight in by
  // `w`, with the corners mitred so the strip keeps an even width.
  const MITRE = Math.SQRT2 - 1;
  function trackInner(w) {
    return [
      pt(PARK.foulPole - w, -45),
      { x: -CORNER_X + MITRE * w, y: PARK.cf - w },
      { x:  CORNER_X - MITRE * w, y: PARK.cf - w },
      pt(PARK.foulPole - w, 45),
    ];
  }

  // Grass beyond the foul lines and behind the plate.
  const APRON = 46;
  function parkOutline() {
    const o = APRON / Math.SQRT2;
    const nR = { x:  o, y: -o };     // outward from the right foul line
    const nL = { x: -o, y: -o };
    return [
      FENCE[0], FENCE[1], FENCE[2], FENCE[3],
      add(FENCE[3], nR), add(BASES.home, nR),
      { x: 26, y: -APRON }, { x: -26, y: -APRON },   // flat ground behind the plate
      add(BASES.home, nL), add(FENCE[0], nL),
    ];
  }

  /* --- infield --------------------------------------------------------- */

  // The infield grass at Keelesdale is an octagon, not a diamond: the four
  // corners nearest the bags are cut off square. RS sets the flat edges, RD
  // sets how much of each corner gets sliced.
  function infieldGrass() {
    const c = D;                     // 63.64 — midpoint of home to second
    const RS = 43, RD = 60;
    const k = RD - RS;
    return [
      [ RS,  k], [  k, RS], [ -k, RS], [-RS,  k],
      [-RS, -k], [ -k,-RS], [  k,-RS], [ RS, -k],
    ].map(([dx, dy]) => ({ x: dx, y: c + dy }));
  }

  // Dirt path from the mound to the plate — the old-style keyhole, still
  // there in the satellite view.
  function keyhole() {
    const w = 3.5;
    return [{ x: -w, y: 1 }, { x: w, y: 1 },
            { x: w, y: BASES.mound.y }, { x: -w, y: BASES.mound.y }];
  }

  // Infield dirt: the 95 ft arc around the mound, clipped to fair ground and
  // closed back through home, so the baselines come out of it for free.
  function infieldDirt() {
    const c = BASES.mound, r = 95, out = [];
    for (let t = -180; t <= 180; t += 2) {
      const p = { x: c.x + r * Math.sin(t * RAD), y: c.y + r * Math.cos(t * RAD) };
      if (p.y > 2 && Math.abs(ang(p)) <= 45) out.push(p);
    }
    out.sort((p, q) => ang(p) - ang(q));
    return [BASES.home, ...out, BASES.home];
  }

  /* --- clamping -------------------------------------------------------- */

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
  // Cropped tight to the park. 1 viewBox unit = 1 foot, so every number in
  // this file reads as a real field measurement.
  const X_HALF = 250;
  const Y_MIN  = -58;
  const Y_MAX  = 322;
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
    const poly = (points, cls) => el('path', { d: path(points, true), class: cls });
    const cxy = (p) => { const s = S(p); return { cx: s.x, cy: s.y }; };

    // everything outside the park
    el('rect', { x: 0, y: 0, width: VB_W, height: VB_H, class: 'outofplay' });

    // park grass, fair and foul
    poly(parkOutline(), 'grass');

    // fair territory reads a touch brighter than foul
    poly([BASES.home, ...FENCE, BASES.home], 'fairgrass');

    // warning track: between the wall and its inset copy
    poly([...FENCE, ...trackInner(PARK.track).reverse()], 'track');

    // infield
    poly(infieldDirt(), 'dirt');
    el('circle', { ...cxy(BASES.home), r: 26, class: 'dirt' });
    poly(infieldGrass(), 'infgrass');
    el('circle', { ...cxy(BASES.mound), r: 9, class: 'dirt' });
    poly(keyhole(), 'dirt');

    // foul lines, home plate to the poles
    el('path', { d: path([BASES.home, pt(PARK.foulPole, -45)]), class: 'foulline' });
    el('path', { d: path([BASES.home, pt(PARK.foulPole,  45)]), class: 'foulline' });

    // the wall itself
    el('path', { d: path(FENCE, false), class: 'fence' });

    // foul poles: the yellow markers standing at the end of each line
    [-45, 45].forEach(a => {
      const p = pt(PARK.foulPole, a);
      el('circle', { ...cxy(p), r: 9, class: 'polehalo' });
      el('circle', { ...cxy(p), r: 5, class: 'foulpole' });
    });

    // bags
    [BASES.first, BASES.second, BASES.third].forEach(b => {
      const s = S(b);
      el('rect', { x: s.x - 4, y: s.y - 4, width: 8, height: 8,
                   transform: `rotate(45 ${s.x} ${s.y})`, class: 'bag' });
    });
    const h = S(BASES.home);
    el('rect', { x: h.x - 3.5, y: h.y - 3.5, width: 7, height: 7,
                 transform: `rotate(45 ${h.x} ${h.y})`, class: 'bag' });
    const m = S(BASES.mound);
    el('rect', { x: m.x - 3, y: m.y - 1, width: 6, height: 2, class: 'bag' });

    // wall distances — the alleys are the interesting number here
    [-45, -CORNER_A, 0, CORNER_A, 45].forEach(a => {
      const s = S(pt(fenceR(a) - 24, a));
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', s.x); t.setAttribute('y', s.y);
      t.setAttribute('class', 'distmark');
      t.textContent = Math.round(fenceR(a));
      g.appendChild(t);
    });

    svg.appendChild(g);
  }

  return { RAD, BASE, BASES, PARK, FENCE, CORNER_A, fenceR, pt, dist, ang,
           sub, add, len, lerp, gap, inLine, clampToField, clampToView,
           S, unS, path, renderField, SCALE, VB_W, VB_H };
})();
