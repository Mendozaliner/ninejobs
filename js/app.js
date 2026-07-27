/* app.js — state, rendering, drag interaction, animation. */

(() => {
  const NS  = 'http://www.w3.org/2000/svg';
  const svg = document.getElementById('field');

  /* ---------------- state ---------------- */
  const sit = {
    r1: false, r2: false, r3: false,
    outs: 0,
    hand: 'R',
    flags: { noDoubles: false, infieldIn: false, bunt: false, guardLines: false, pullHeavy: false },
  };
  const ball = { x: -120, y: 250, traj: 'ground' };

  let align = null;         // current pre-pitch alignment
  let play  = null;         // current resolved play (null = showing alignment only)
  let anim  = null;         // running animation handle

  /* ---------------- build the scene ---------------- */
  F.renderField(svg);

  const overlay = document.createElementNS(NS, 'g'); overlay.setAttribute('id', 'overlay');
  const layer   = document.createElementNS(NS, 'g'); layer.setAttribute('id', 'players');
  svg.appendChild(overlay);
  svg.appendChild(layer);

  const nodes = {};
  ALIGN.POSITIONS.forEach(p => {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'player');
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('r', 13);
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('class', 'plabel'); t.setAttribute('dy', 4.3); t.textContent = p;
    const r = document.createElementNS(NS, 'text');
    r.setAttribute('class', 'rolelabel'); r.setAttribute('dy', 26);
    g.append(c, t, r);
    layer.appendChild(g);
    nodes[p] = { g, role: r, circle: c, cur: { x: 0, y: 0 } };
  });

  // ball marker
  const marker = document.createElementNS(NS, 'g');
  marker.setAttribute('class', 'marker');
  const mHalo = document.createElementNS(NS, 'circle'); mHalo.setAttribute('r', 17); mHalo.setAttribute('class', 'halo');
  const mDot  = document.createElementNS(NS, 'circle'); mDot.setAttribute('r', 7);
  marker.append(mHalo, mDot);
  svg.appendChild(marker);

  /* ---------------- rendering ---------------- */

  function moveNode(p, pt) {
    const s = F.S(pt);
    nodes[p].g.setAttribute('transform', `translate(${s.x.toFixed(2)} ${s.y.toFixed(2)})`);
    nodes[p].cur = pt;
  }

  function place(spots, instant) {
    if (anim) { cancelAnimationFrame(anim); anim = null; }
    if (instant) { ALIGN.POSITIONS.forEach(p => moveNode(p, spots[p])); return; }
    const from = {}; ALIGN.POSITIONS.forEach(p => from[p] = nodes[p].cur);
    const t0 = performance.now(), DUR = 1000;
    const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    (function step(now) {
      const t = Math.min(1, (now - t0) / DUR), e = ease(t);
      ALIGN.POSITIONS.forEach(p => moveNode(p, F.lerp(from[p], spots[p], e)));
      if (t < 1) anim = requestAnimationFrame(step); else anim = null;
    })(t0);
  }

  function drawMarker() {
    const s = F.S(ball);
    marker.setAttribute('transform', `translate(${s.x.toFixed(2)} ${s.y.toFixed(2)})`);
  }

  function clearOverlay() { while (overlay.firstChild) overlay.removeChild(overlay.firstChild); }

  function line(a, b, cls) {
    const e = document.createElementNS(NS, 'path');
    e.setAttribute('d', F.path([a, b]));
    e.setAttribute('class', cls);
    overlay.appendChild(e);
  }

  function drawThrowLanes() {
    clearOverlay();
    if (!play) { line(F.BASES.home, ball, 'hitpath'); return; }
    line(F.BASES.home, ball, 'hitpath');
    const A = play.assign;
    const cutPos = Object.keys(A).find(p => /CUTOFF|LEAD RELAY/.test(A[p].role));
    const tgtKey = play.target;
    const fielder = Object.keys(A).find(p => /FIELD IT|CATCH IT|RUN IT DOWN/.test(A[p].role));
    if (!tgtKey || !fielder) return;
    const tgt = F.BASES[tgtKey];
    if (cutPos) { line(A[fielder].to, A[cutPos].to, 'throw'); line(A[cutPos].to, tgt, 'throw'); }
    else line(A[fielder].to, tgt, 'throw');
  }

  /* ---------------- panel ---------------- */

  const ROLE_CLASS = r =>
    /FIELD IT|CATCH|RUN IT DOWN|CHASE/.test(r) ? 'r-field'
    : /CUTOFF|RELAY/.test(r)                ? 'r-cut'
    : /COVER|RECEIVE|FORCE|PIVOT|TAG/.test(r) ? 'r-cover'
    : /BACK UP/.test(r)                     ? 'r-backup'
    : /TRAIL/.test(r)                       ? 'r-trail'
    : 'r-hold';

  function renderPanel() {
    document.getElementById('baseState').textContent = ALIGN.stateName(sit);

    const callout = document.getElementById('callout');
    const box = document.getElementById('assignments');
    box.innerHTML = '';

    if (!play) {
      callout.innerHTML = `<b>${align.depthName}</b><ul>` +
        align.calls.map(c => `<li>${c}</li>`).join('') + '</ul>';
      ALIGN.POSITIONS.forEach(p => {
        const n = (align.notes[p] || []);
        box.appendChild(row(p, 'SET UP', n.length ? n.join(' · ') : 'Standard alignment for this situation.', 'r-hold'));
        nodes[p].role.textContent = '';
        nodes[p].g.setAttribute('class', 'player');
      });
      return;
    }

    callout.innerHTML = `<b>${play.title}</b>` + (play.outcome ? `<p>${play.outcome}</p>` : '');
    const order = ALIGN.POSITIONS.slice().sort((a, b) => {
      const rank = r => ['r-field', 'r-cut', 'r-cover', 'r-trail', 'r-backup', 'r-hold']
        .indexOf(ROLE_CLASS(play.assign[r].role));
      return rank(a) - rank(b);
    });
    order.forEach(p => {
      const A = play.assign[p], cls = ROLE_CLASS(A.role);
      box.appendChild(row(p, A.role, A.detail, cls));
      nodes[p].role.textContent = A.role;
      nodes[p].g.setAttribute('class', 'player ' + cls);
    });
  }

  function row(pos, role, detail, cls) {
    const d = document.createElement('div');
    d.className = 'arow ' + cls;
    d.innerHTML = `<span class="chip">${pos}</span><div><div class="role">${role}</div>` +
                  `<div class="detail">${detail}</div></div>`;
    return d;
  }

  /* ---------------- update pipeline ---------------- */

  function recompute(instant) {
    align = ALIGN.compute(sit);
    play = null;
    place(align.spots, instant);
    drawMarker(); drawThrowLanes(); renderPanel();
    document.getElementById('hint').innerHTML =
      'Drag the <b>ball marker</b> anywhere to set where the ball goes, then hit <b>Run the play</b>.';
  }

  function runPlay() {
    align = ALIGN.compute(sit);
    play = PLAYS.resolve(sit, ball, align);
    const spots = {}; ALIGN.POSITIONS.forEach(p => spots[p] = play.assign[p].to);
    place(spots, false);
    drawThrowLanes(); renderPanel();
    document.getElementById('hint').innerHTML =
      `<b>${play.title}</b> — reset to see the pre-pitch alignment again.`;
  }

  /* ---------------- controls ---------------- */

  document.getElementById('runners').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const k = 'r' + b.dataset.base;
    sit[k] = !sit[k];
    b.classList.toggle('on', sit[k]);
    recompute(false);
  });

  document.getElementById('outs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    [...b.parentNode.children].forEach(x => x.classList.remove('on'));
    b.classList.add('on'); sit.outs = +b.dataset.outs; recompute(false);
  });

  document.getElementById('batter').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    [...b.parentNode.children].forEach(x => x.classList.remove('on'));
    b.classList.add('on'); sit.hand = b.dataset.hand; recompute(false);
  });

  document.getElementById('flags').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const f = b.dataset.flag;
    sit.flags[f] = !sit.flags[f];
    b.classList.toggle('on', sit.flags[f]);
    recompute(false);
  });

  document.getElementById('traj').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    [...b.parentNode.children].forEach(x => x.classList.remove('on'));
    b.classList.add('on'); ball.traj = b.dataset.traj;
    if (play) runPlay();
  });

  document.getElementById('btnPlay').addEventListener('click', runPlay);
  document.getElementById('btnReset').addEventListener('click', () => recompute(false));

  /* ---------------- drag the ball marker ---------------- */

  function toField(evt) {
    const m = svg.getScreenCTM().inverse();
    const p = svg.createSVGPoint();
    p.x = evt.clientX; p.y = evt.clientY;
    const q = p.matrixTransform(m);
    return F.unS({ x: q.x, y: q.y });
  }

  let dragging = false;
  const onMove = e => {
    if (!dragging) return;
    e.preventDefault();
    const f = toField(e);
    const a = Math.max(-54, Math.min(54, F.ang(f)));
    const d = Math.max(6, Math.min(F.fenceR(Math.max(-45, Math.min(45, a))) + 25, F.dist(f)));
    Object.assign(ball, F.clampToView(F.pt(d, a), 16));
    drawMarker();
    if (play) { play = null; renderPanel(); }
    drawThrowLanes();
  };

  svg.addEventListener('pointerdown', e => {
    dragging = true; svg.setPointerCapture(e.pointerId); onMove(e);
  });
  svg.addEventListener('pointermove', onMove);
  svg.addEventListener('pointerup', e => {
    if (!dragging) return;
    dragging = false;
    try { svg.releasePointerCapture(e.pointerId); } catch (_) {}
    runPlay();
  });

  /* ---------------- coverage counter ---------------- */
  // Sweep the whole rule space and count how many genuinely DISTINCT
  // nine-man responsibility patterns the engine produces. Run one base-out
  // state per tick so it never blocks the page.
  function countCoverage(done) {
    const sigs = new Set();
    const probe = { traj: 'ground', x: 0, y: 0 };
    const flags = { noDoubles: false, infieldIn: false, bunt: false, guardLines: false, pullHeavy: false };
    const states = [];
    for (let mask = 0; mask < 8; mask++)
      for (let o = 0; o < 3; o++)
        states.push({ r1: !!(mask & 1), r2: !!(mask & 2), r3: !!(mask & 4), outs: o, hand: 'R', flags });

    let i = 0;
    (function tick() {
      const s = states[i];
      for (const h of ['R', 'L']) {
        s.hand = h;
        const al = ALIGN.compute(s);
        for (const tr of ['ground', 'line', 'fly']) {
          probe.traj = tr;
          for (let a = -46; a <= 46; a += 6.5) {
            for (let d = 20; d <= 420; d += 26) {
              const p = F.pt(d, a); probe.x = p.x; probe.y = p.y;
              const r = PLAYS.resolve(s, probe, al);
              sigs.add(ALIGN.POSITIONS.map(q => r.assign[q].role).join('|') + '#' + r.kind);
            }
          }
        }
      }
      if (++i < states.length) setTimeout(tick, 0); else done(sigs.size);
    })();
  }

  recompute(true);
  ALIGN.POSITIONS.forEach(p => moveNode(p, align.spots[p]));

  setTimeout(() => countCoverage(n => {
    // The header may or may not carry a badge, depending on the theme.
    const badge = document.getElementById('coverageBadge');
    if (!badge) return;
    badge.innerHTML =
      `<b>24</b> base&ndash;out states &middot; <b>48</b> alignments &middot; ` +
      `<b>${n}</b> distinct responsibility patterns`;
  }), 200);

})();
