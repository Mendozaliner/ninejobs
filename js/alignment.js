/* alignment.js — pre-pitch positioning.
 *
 * Given a situation (runners / outs / batter hand / game context), decide where
 * all nine defenders stand BEFORE the ball is hit.
 *
 * Sources for the depth rules:
 *   - "Infield Positioning (DEPTHS) for Baseball Situations" (positions 1-5)
 *   - Pro Baseball Insider, infield situational positioning
 * Encoded rule set:
 *   bases empty ................... standard depth
 *   1B occupied, < 2 outs ......... double-play depth
 *   R3, < 2 outs, no force at 1B .. infield in
 *   R1 + R3, < 2 outs ............. halfway (keeps the DP open, still cuts the run)
 *   2 outs ........................ back to standard depth, play is at first
 */

const ALIGN = (() => {

  const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF'];

  // Standard depth, neutral batter. { d: feet from home, a: degrees off center }
  const BASE_ALIGN = {
    P:  { d: 60.5, a:   0 },
    C:  { d:   -6, a:   0 },
    '1B': { d: 108, a:  38 },
    '2B': { d: 142, a:  21 },
    SS:   { d: 142, a: -21 },
    '3B': { d: 112, a: -38 },
    // Outfielders are stored as a CUSHION off the wall rather than a fixed
    // depth, so they re-position themselves correctly if the park is
    // re-shaped. At Keelesdale that matters: the wall is 295 down the lines,
    // 331 in the alleys and only 315 in dead center.
    LF: { cushion: 62, a: -30 },
    CF: { cushion: 68, a:   0 },
    RF: { cushion: 62, a:  30 },
  };

  const OUTFIELD = ['LF', 'CF', 'RF'];

  const DEPTH_NAMES = {
    standard: 'Standard depth',
    dp:       'Double-play depth',
    halfway:  'Halfway',
    in:       'Infield in',
    corners:  'Corners in (bunt)',
  };

  /* Which infield depth does this situation call for? */
  function chooseDepth(s) {
    if (s.flags.bunt && s.outs < 2 && (s.r1 || s.r2)) return 'corners';
    if (s.flags.infieldIn) return 'in';
    if (s.outs >= 2) return 'standard';
    if (s.r3 && s.r1) return 'halfway';        // keep the double play available
    if (s.r3) return 'in';                     // cut the run off at the plate
    if (s.r1) return 'dp';                     // force at second
    if (s.r2) return 'standard';               // no force; hold him close instead
    return 'standard';
  }

  function compute(s) {
    const a = {};
    POSITIONS.forEach(p => a[p] = { ...BASE_ALIGN[p] });

    const depth   = chooseDepth(s);
    const calls   = [];
    const notes   = {};
    const note    = (p, t) => { (notes[p] = notes[p] || []).push(t); };

    /* ---- 1. batter handedness: the whole defense rotates toward the pull side */
    const pull = s.flags.pullHeavy ? 10 : 5;
    const shift = s.hand === 'R' ? -pull : pull;
    POSITIONS.forEach(p => { if (p !== 'P' && p !== 'C') a[p].a += shift; });
    calls.push(`${s.hand === 'R' ? 'Right' : 'Left'}-handed batter — defense rotates ` +
               `${Math.abs(shift)}° toward ${s.hand === 'R' ? 'left' : 'right'} field` +
               (s.flags.pullHeavy ? ' (extreme pull alignment)' : ''));

    /* ---- 2. infield depth ------------------------------------------------- */
    if (depth === 'dp') {
      // ~4 steps in and ~4 steps toward the bag for both middle infielders.
      a['2B'].d -= 12;  a['2B'].a -= 5;
      a.SS.d   -= 12;   a.SS.a   += 5;
      a['3B'].d -= 6;
      calls.push('Double-play depth — middle infielders 4 steps in and 4 steps toward the bag');
      note('2B', 'DP depth — cheat to the bag, you are the pivot on anything hit left of you');
      note('SS', 'DP depth — cheat to the bag, you are the pivot on anything hit right of you');
    } else if (depth === 'in') {
      a['3B'].d = 92;  a['1B'].d = 92;
      a['2B'].d = 104; a.SS.d = 104;
      calls.push('INFIELD IN — everyone on the grass line, the play is at the plate');
      ['1B', '2B', 'SS', '3B'].forEach(p => note(p, 'Infield in — any ball at you goes home'));
    } else if (depth === 'halfway') {
      a['3B'].d = 104; a['1B'].d = 100;
      a['2B'].d = 122; a.SS.d = 122;
      calls.push('HALFWAY — 8-10 ft off the infield grass. Hard ball = turn two, ' +
                 'soft ball = get the out at home');
      ['1B', '2B', 'SS', '3B'].forEach(p => note(p, 'Halfway — read the hop, then decide: home or two'));
    } else if (depth === 'corners') {
      a['3B'].d = 72; a['1B'].d = 72;
      a['2B'].d = 118; a['2B'].a += 12;   // 2B breaks to cover first
      a.SS.d = 128;    a.SS.a -= 4;       // SS covers second behind the runner
      calls.push('BUNT DEFENSE — corners crash, 2B covers 1st, SS covers 2nd');
      note('1B', 'Crash on contact — 2B has first base behind you');
      note('3B', 'Crash on contact — read bunt or slash');
      note('2B', 'COVER FIRST — you take the throw, not the 1B');
      note('SS', 'COVER SECOND — lead runner is the out you want');
    } else {
      calls.push('Standard depth — the play is at first base');
    }

    /* ---- 3. holding runners ---------------------------------------------- */
    if (s.r1 && !s.r2) {
      a['1B'] = { d: 72, a: 40 };          // on the bag, holding the runner
      note('1B', 'HOLDING THE RUNNER — you are on the bag until the pitch is released');
      calls.push('1B holds the runner at first');
    } else if (s.r1 && s.r2) {
      note('1B', 'Runner at 2nd too — play behind him, no hold needed');
    }
    if (s.r2) {
      // Pinch the middle infielders in to keep the runner honest at second.
      a['2B'].a -= 3; a.SS.a += 3;
      note('SS', 'Keep the runner at 2nd close — check him, then get to your spot');
      calls.push('Runner at 2nd — middle infielders pinch toward the bag to hold him');
    }
    if (s.r3) {
      note('C', 'Runner at 3rd — block everything, nothing gets past you');
    }

    /* ---- 4. game-context overlays ---------------------------------------- */
    if (s.flags.noDoubles) {
      OUTFIELD.forEach(p => a[p].cushion -= 30);
      a['3B'].a -= 4; a['1B'].a += 4;
      calls.push('NO DOUBLES — outfield 30+ ft deeper, corners tucked toward the lines. ' +
                 'Give up the single, never the double.');
      ['LF', 'CF', 'RF'].forEach(p => note(p, 'No doubles — nothing gets over your head'));
    }
    if (s.flags.guardLines) {
      a['3B'].a -= 6; a['1B'].a += 6;
      calls.push('Guarding the lines — corners within a step of the foul line');
      note('1B', 'Guard the line — take away the double');
      note('3B', 'Guard the line — take away the double');
    }

    /* ---- 5. materialize --------------------------------------------------- */
    // Outfield depth is resolved last, against the wall distance at whatever
    // angle the shading modifiers left them on.
    const out = {};
    POSITIONS.forEach(p => {
      const d = a[p].cushion !== undefined
        ? Math.max(165, F.fenceR(a[p].a) - a[p].cushion)
        : a[p].d;
      out[p] = F.clampToField(F.pt(d, a[p].a));
    });

    return { spots: out, depth, depthName: DEPTH_NAMES[depth], calls, notes };
  }

  /* Human-readable name of the base-out state, e.g. "1st & 3rd, 1 out". */
  function stateName(s) {
    const on = [s.r1 && '1st', s.r2 && '2nd', s.r3 && '3rd'].filter(Boolean);
    let base;
    if (on.length === 0) base = 'Bases empty';
    else if (on.length === 3) base = 'Bases loaded';
    else base = on.join(' & ');
    return `${base}, ${s.outs} out${s.outs === 1 ? '' : 's'}`;
  }

  return { POSITIONS, compute, stateName, chooseDepth, DEPTH_NAMES };
})();
