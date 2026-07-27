/* plays.js — the responsibility engine.
 *
 * Input:  a situation + where the ball went + how it was hit
 * Output: a job for all nine defenders — who fields it, who is the cutoff,
 *         who relays, who covers which bag, who backs up, and where each of
 *         them physically moves to.
 *
 * Cutoff / relay rule set encoded here (the standard "1B cuts home, SS cuts
 * third" system), from:
 *   - "Cuts and Relays" situational chart (sportngin)
 *   - Coach Baseball Right, cuts & relays
 *   - Pro Baseball Insider, relay & cutoff fundamentals
 *
 *   throw to HOME  from LF ............ 3B is the cutoff, SS covers third
 *   throw to HOME  from CF or RF ...... 1B is the cutoff, SS covers 2nd, 2B covers 1st
 *   throw to THIRD (runner from 1st) .. SS is the cutoff, 2B covers 2nd, P backs up 3rd
 *   extra-base ball LEFT of center .... SS leads the relay, 2B trails ~30 ft
 *   extra-base ball RIGHT of center ... 2B leads the relay, SS trails ~30 ft
 *   on any relay, 1B trails the batter-runner into second base
 *   target base = three bases in front of where the lead runner started
 */

const PLAYS = (() => {

  const B = F.BASES;

  /* A point `feet` beyond `base`, on the far side from `from`. Where a backup
     fielder stands so a missed throw still dies in front of him. */
  function behind(from, base, feet) {
    const v = F.sub(base, from), L = F.len(v) || 1;
    return F.clampToField({ x: base.x + v.x / L * feet, y: base.y + v.y / L * feet });
  }
  const BASE_PT = { home: B.home, first: B.first, second: B.second, third: B.third };
  const BASE_LABEL = { home: 'HOME', first: '1ST', second: '2ND', third: '3RD' };

  /* ------------------------------------------------------------------ */
  /* 1. Classify the batted ball                                        */
  /* ------------------------------------------------------------------ */

  // A pitcher cannot chase a ball 90 ft up the middle and a catcher cannot
  // chase one into short right, so weight their effective range down. Without
  // this, raw nearest-neighbour hands them balls they could never reach.
  const RANGE_WEIGHT = { P: 2.0, C: 2.2, '1B': 1, '2B': 1, SS: 1, '3B': 1 };

  function nearestInfielder(align, ball) {
    return ['P', 'C', '1B', '2B', 'SS', '3B']
      .map(p => ({ p, r: F.gap(align.spots[p], ball) * RANGE_WEIGHT[p],
                      raw: F.gap(align.spots[p], ball) }))
      .sort((x, y) => x.r - y.r)[0];
  }

  function classify(sit, ball, align) {
    const a = F.ang(ball), d = F.dist(ball);
    const foul = Math.abs(a) > 45;
    const overFence = d > F.fenceR(a);

    // Which outfielder's territory, and how far he has to go to get there.
    const ofZone = a < -13 ? 'LF' : a > 13 ? 'RF' : 'CF';
    const nearestOF = ['LF', 'CF', 'RF']
      .map(p => ({ p, r: F.gap(align.spots[p], ball) }))
      .sort((x, y) => x.r - y.r)[0];
    const nearINF = nearestInfielder(align, ball);

    if (foul) {
      return { kind: ball.traj === 'ground' ? 'foulGround' : 'foulPop',
               side: a < 0 ? 'L' : 'R', ofZone, d, a };
    }
    if (overFence && ball.traj !== 'ground') return { kind: 'homer', ofZone, d, a };

    if (ball.traj === 'ground' && d <= 148) return { kind: 'infieldGround', ofZone, d, a };

    // Pop-ups and shallow flares an infielder can actually camp under.
    if (ball.traj !== 'ground' && (d <= 135 || (d <= 205 && nearINF.raw <= 45))) {
      return { kind: 'infieldPop', ofZone, d, a };
    }

    // Everything else reaches the outfield.
    const reach = nearestOF.r;
    // How far the ball lands beyond where the nearest outfielder started. If it
    // gets behind him it is extra bases; if it lands in front of him it is a
    // single no matter how far he had to run.
    const past = d - F.dist(align.spots[nearestOF.p]);
    const downLine = Math.abs(a) > 36 && d > 250;
    const xbh = past > 25 || downLine;

    // No errors assumed: anything an outfielder can get to, he catches.
    let kind;
    if (ball.traj === 'ground') {
      kind = xbh ? 'extraBase' : 'single';
    } else if (ball.traj === 'fly') {
      kind = reach <= 60 ? 'flyOut' : xbh ? 'extraBase' : 'single';
    } else {
      kind = reach <= 22 ? 'lineOut' : xbh ? 'extraBase' : 'single';
    }
    return { kind, ofZone, d, a, reach, past, downLine, fielder: nearestOF.p };
  }

  /* ------------------------------------------------------------------ */
  /* 2. Where is the throw going?                                       */
  /* ------------------------------------------------------------------ */

  // "Line the throw up three bases in front of where the lead runner started."
  function throwTarget(sit, kind) {
    if (kind === 'extraBase') {
      if (sit.r1 || sit.r2 || sit.r3) return 'home';
      return 'third';
    }
    if (kind === 'single') {
      if (sit.r2 || sit.r3) return 'home';
      if (sit.r1) return 'third';
      return 'second';
    }
    if (kind === 'flyOut' || kind === 'lineOut') {
      if (sit.outs >= 2) return null;          // inning is over, nobody tags
      if (sit.r3) return 'home';
      if (sit.r2) return 'third';
      if (sit.r1) return 'second';
      return null;
    }
    return null;
  }

  function cutoffFor(target, fielder) {
    if (target === 'home')  return fielder === 'LF' ? '3B' : '1B';
    if (target === 'third') return 'SS';
    return null;                                // no cutoff on a throw to second
  }

  /* ------------------------------------------------------------------ */
  /* 3. Resolve — build every fielder's job                             */
  /* ------------------------------------------------------------------ */

  function resolve(sit, ball, align) {
    const c = classify(sit, ball, align);
    const A = {};
    const set = (pos, role, detail, to) =>
      A[pos] = { role, detail, to: F.clampToField(to || align.spots[pos]) };
    const has = pos => !!A[pos];

    // Anyone not explicitly assigned holds their alignment spot.
    const fill = () => ALIGN.POSITIONS.forEach(p => {
      if (!A[p]) set(p, 'HOLD', 'No responsibility on this ball — stay alert and back up the play.');
    });

    let title = '', outcome = '';

    switch (c.kind) {

      /* ---------------- ball never leaves the infield ---------------- */
      case 'infieldGround': {
        const r = infieldGround(sit, ball, align, set, c, has);
        title = r.title; outcome = r.outcome;
        break;
      }

      case 'infieldPop': {
        const near = nearestInfielder(align, ball).p;
        set(near, 'CATCH', 'Call it loud and early — you have priority, take it.', ball);
        set('C', near === 'C' ? 'CATCH' : 'DIRECT',
            near === 'C' ? 'Rip the mask off, find it, call it.'
                         : 'You see the whole field — call the name of the guy who has it.',
            near === 'C' ? ball : B.home);
        set('P', near === 'P' ? 'CATCH' : 'CLEAR OUT',
            near === 'P' ? 'It is yours only if nobody else can get there.'
                         : 'Get out of the way and point at the ball.',
            near === 'P' ? ball : B.mound);
        ['1B', '2B', 'SS', '3B'].forEach(p => {
          if (!A[p]) set(p, 'CLEAR / COVER', 'Peel off and get to your bag in case it drops.',
                         nearestBase(align.spots[p]));
        });
        if (sit.outs < 2 && (sit.r1 || sit.r2 || sit.r3)) {
          outcome = 'Infield fly is in effect if 1st & 2nd (or bases loaded) are occupied with less than two outs — batter is out on the umpire\'s call, runners advance at their own risk.';
        }
        title = 'Infield pop-up';
        break;
      }

      /* ---------------- outfield ------------------------------------- */
      case 'single':
      case 'extraBase':
      case 'flyOut':
      case 'lineOut': {
        const r = outfieldPlay(sit, ball, align, set, c);
        title = r.title; outcome = r.outcome;
        break;
      }

      /* ---------------- foul / gone ---------------------------------- */
      case 'foulPop': {
        const side = c.side === 'L' ? ['3B', 'LF'] : ['1B', 'RF'];
        set('C', 'CATCH / DIRECT', 'Mask off, find it, then get out of the way if a fielder calls you off.', ball);
        set(side[0], 'CATCH', 'You have priority over the catcher — call it early.', ball);
        set(side[1], 'BACK UP', 'Sprint in behind the play — you have the best angle on a drifting ball.',
            F.lerp(ball, align.spots[side[1]], 0.28));
        set('P', 'BACK UP', 'Get behind it in foul ground and point.', F.lerp(ball, B.mound, 0.35));
        if (c.side === 'R') set('2B', 'BACK UP', 'Slide over behind the first baseman.',
                                F.lerp(ball, align.spots['2B'], 0.4));
        else set('SS', 'BACK UP', 'Slide over behind the third baseman.',
                 F.lerp(ball, align.spots.SS, 0.4));
        title = 'Foul pop-up';
        outcome = 'Live ball — it can be caught. Runners may tag and advance after the catch.';
        break;
      }

      case 'foulGround':
        set('C', 'CHASE', 'Get on top of it in case it stays fair.', F.lerp(B.home, ball, 0.5));
        set(c.side === 'L' ? '3B' : '1B', 'READ IT',
            'Straddle the line and let it go if it is clearly foul.', ball);
        title = 'Foul ground ball';
        outcome = 'Dead ball once it passes the bag in foul territory. Reset.';
        break;

      case 'homer':
        set('C', 'RESET', 'New ball to the pitcher, count the runs, reset the defense.', B.home);
        set('P', 'RESET', 'Get the sign, shake it off, next hitter.', B.mound);
        set(c.ofZone, 'CHECK THE WALL', 'Signal fair/foul and watch for a ball that hit the top of the fence.',
            F.pt(F.fenceR(c.a) - 6, c.a));
        title = 'Over the fence';
        outcome = `Home run — ${1 + (sit.r1 ? 1 : 0) + (sit.r2 ? 1 : 0) + (sit.r3 ? 1 : 0)} run(s) score. Nothing to defend.`;
        break;
    }

    fill();
    return { kind: c.kind, title, outcome, assign: A, target: throwTarget(sit, c.kind) };
  }

  function nearestBase(p) {
    return [B.first, B.second, B.third]
      .map(b => ({ b, r: F.gap(b, p) })).sort((x, y) => x.r - y.r)[0].b;
  }

  /* ------------------------------------------------------------------ */
  /* Infield ground ball                                                */
  /* ------------------------------------------------------------------ */

  function infieldGround(sit, ball, align, set, c, has) {
    const fielder = nearestInfielder(align, ball).p;

    const forceAt2  = sit.r1;
    const dpOn      = sit.r1 && sit.outs < 2;
    const playHome  = sit.r3 && sit.outs < 2 &&
                      (align.depth === 'in' || (align.depth === 'halfway' && c.d < 105));
    const loadedForceHome = sit.r1 && sit.r2 && sit.r3;

    set(fielder, 'FIELD IT', 'Get your feet around it and field it out front.', ball);

    // Whoever fields it, the OTHER middle infielder takes the bag at second.
    // Balls to the left side (SS, 3B) go 5-4-3 / 6-4-3, so the 2B pivots;
    // everything else (P, C, 1B, 2B) goes x-6-3, so the SS pivots.
    const pivot   = ['SS', '3B'].includes(fielder) ? '2B' : 'SS';
    const freeMI  = pivot === 'SS' ? '2B' : 'SS';

    // Third base always needs a body. If the 3B is the one fielding it, the
    // shortstop inherits the bag.
    const third = (detail) => {
      if (fielder !== '3B') set('3B', 'COVER 3RD', detail, B.third);
      else if (!has('SS')) set('SS', 'COVER 3RD',
        'The third baseman is on the ball — his bag is yours, get over there.', B.third);
    };

    let title, outcome;

    if (playHome) {
      title = 'Ground ball with the infield in — the play is at the plate';
      outcome = `Throw home. If the runner holds, look the runner back and take the out at first.`;
      if (fielder !== 'C') set('C', 'RECEIVE / TAG',
        'Straddle the plate, give a target, apply the tag — it is not a force unless the bases are loaded.', B.home);
      set('P', 'BACK UP HOME', 'Get behind the catcher, deep, in case the throw gets past him.',
          behind(ball, B.home, 34));
      if (fielder !== '1B') set('1B', 'COVER 1ST', 'Be there for the second half of the play.', B.first);
      third('Trail runner will try to move up behind the throw.');
      if (fielder !== pivot) set(pivot, 'COVER 2ND', 'Take the bag in case they go around.', B.second);
      set('RF', 'BACK UP 1ST', 'Sprint in — every throw to first, every time.', behind(ball, B.first, 60));
      set('LF', 'BACK UP 3RD', 'In behind the bag.', behind(ball, B.third, 60));
      set('CF', 'BACK UP 2ND', 'In behind the bag.', behind(ball, B.second, 55));
      return { title, outcome };
    }

    if (loadedForceHome && sit.outs < 2 && c.d < 115) {
      title = 'Ground ball, bases loaded — force at every base';
      outcome = 'Force at home is available. Home-to-first is the cleanest two outs if the ball is hit hard enough.';
      if (fielder !== 'C') set('C', 'FORCE AT HOME',
        'Foot on the plate, catch it, then turn and fire to first for two.', B.home);
      if (fielder !== '1B') set('1B', 'COVER 1ST', 'Stretch — the back half of 2-3.', B.first);
      set('P', 'BACK UP HOME', 'Behind the plate on the throw.', behind(ball, B.home, 34));
      if (fielder !== pivot) set(pivot, 'COVER 2ND', 'Force at second is still live.', B.second);
      third('Force at third is live too.');
      set('RF', 'BACK UP 1ST', 'In behind the bag.', behind(ball, B.first, 60));
      set('LF', 'BACK UP 3RD', 'In behind the bag.', behind(ball, B.third, 60));
      set('CF', 'BACK UP 2ND', 'In behind the bag.', behind(ball, B.second, 55));
      return { title, outcome };
    }

    if (dpOn) {
      const code = { '3B': '5-4-3', SS: '6-4-3', '2B': '4-6-3', '1B': '3-6-3', P: '1-6-3', C: '2-6-3' }[fielder];
      title = `Ground ball — turn two (${code})`;
      outcome = `Force at second, then first. ${sit.outs === 0 ? 'Two outs available.' : 'This ends the inning.'}`;
      set(pivot, 'COVER 2ND / PIVOT',
        'Get to the bag under control, take it on the inside corner, clear the runner and finish it.', B.second);
      if (fielder !== '1B') set('1B', 'COVER 1ST', 'Get to the bag, give a big target, stretch.', B.first);
      else set('P', 'COVER 1ST', 'Break to the line, run up the line, catch it on the move.', B.first);
      if (!has('P')) set('P', 'BACK UP', 'Break toward the line, then back up wherever the throw ends up.',
                         F.lerp(B.mound, B.first, 0.4));
      third('If they don\'t turn it, the runner keeps going.');
      if (fielder !== freeMI && !has(freeMI))
        set(freeMI, 'BACK UP 1ST', 'You have no bag on this one — get behind first base on the throw across.',
            behind(ball, B.first, 46));
      if (fielder !== 'C') set('C', 'COVER HOME', 'Trail the play — you have the plate if anything breaks down.', B.home);
      set('RF', 'BACK UP 1ST', 'Sprint in behind the bag on the throw across.', behind(ball, B.first, 60));
      set('CF', 'BACK UP 2ND', 'In behind the bag on the feed.', behind(ball, B.second, 55));
      set('LF', 'BACK UP 3RD', 'In behind the bag.', behind(ball, B.third, 60));
      return { title, outcome };
    }

    // Routine: get the out at first.
    title = 'Routine ground ball — the play is at first';
    outcome = sit.outs === 2 ? 'Third out, get off the field.' : 'Take the sure out at first.';
    if (fielder !== '1B') set('1B', 'COVER 1ST', 'Beat him to the bag, find it, stretch.', B.first);
    else set('P', 'COVER 1ST', 'Break to the line the instant it is hit — run up the line, do not cut across.', B.first);
    if (!has('P')) set('P', 'BACK UP 1ST', 'Break to the line, then get behind the bag.',
                       behind(ball, B.first, 34));
    if (fielder !== pivot) set(pivot, 'COVER 2ND', 'Bag is yours if anybody is moving.', B.second);
    third('Hold your bag.');
    if (fielder !== freeMI && !has(freeMI))
      set(freeMI, 'BACK UP 1ST', 'No bag on this one — get behind first base on the throw across.',
          behind(ball, B.first, 46));
    if (fielder !== 'C') {
      const noRunners = !sit.r1 && !sit.r2 && !sit.r3;
      set('C', noRunners ? 'BACK UP 1ST' : 'COVER HOME',
          noRunners ? 'Nobody on — you trail the runner down the line in foul ground behind first.'
                    : 'Stay home, you have the plate.',
          noRunners ? behind(B.home, B.first, 40) : B.home);
    }
    set('RF', 'BACK UP 1ST', 'Every throw to first, every time.', behind(ball, B.first, 60));
    set('CF', 'BACK UP 2ND', 'In behind the bag.', behind(ball, B.second, 55));
    set('LF', 'BACK UP 3RD', 'In behind the bag.', behind(ball, B.third, 60));
    return { title, outcome };
  }

  /* ------------------------------------------------------------------ */
  /* Outfield: single, extra-base hit, fly out                          */
  /* ------------------------------------------------------------------ */

  function outfieldPlay(sit, ball, align, set, c) {
    const fielder = c.fielder;
    const target  = throwTarget(sit, c.kind);
    const leftOfCenter = c.a < 0;
    const OF = ['LF', 'CF', 'RF'];
    let title, outcome;

    /* ---- the guy who gets the ball ---- */
    if (c.kind === 'flyOut' || c.kind === 'lineOut') {
      set(fielder, 'CATCH IT', target
        ? 'Get behind it, catch it moving toward your target, crow-hop and throw through the cutoff.'
        : 'Routine catch — call it early and loud.', ball);
    } else if (c.kind === 'extraBase') {
      set(fielder, 'RUN IT DOWN', 'Get to it, get it in cleanly, and hit the lead relay man in the chest. Do not try to be a hero.', ball);
    } else {
      set(fielder, 'FIELD IT', 'Charge it, field it on your throwing side, come up throwing to the cutoff man.', ball);
    }

    /* ---- fly out with nobody to throw ---- */
    if ((c.kind === 'flyOut' || c.kind === 'lineOut') && !target) {
      title = c.kind === 'flyOut' ? 'Fly out' : 'Line out';
      outcome = sit.outs >= 2 ? 'Third out — inning over.' : 'Out recorded. No runners to worry about.';
      OF.filter(p => p !== fielder).forEach(p =>
        set(p, 'BACK UP', 'Get behind him — you are the safety net.',
            F.lerp(ball, align.spots[p], 0.35)));
      set('C', 'COVER HOME', 'Hold the plate.', F.BASES.home);
      set('P', 'BACK UP', 'Drift toward the infield and read the play.', F.BASES.mound);
      return { title, outcome };
    }

    /* ---- extra-base hit: double cut ---- */
    if (c.kind === 'extraBase') {
      const lead  = leftOfCenter ? 'SS' : '2B';
      const trail = leftOfCenter ? '2B' : 'SS';
      const tgt   = F.BASES[target === 'home' ? 'home' : target === 'third' ? 'third' : 'second'];

      const leadSpot  = F.lerp(ball, tgt, 0.42);
      const trailSpot = F.lerp(ball, tgt, 0.42 + 30 / Math.max(F.gap(ball, tgt), 1));

      set(lead, 'LEAD RELAY', `Sprint out and get in a straight line between him and ${BASE_LABEL[target]}. ` +
          'Turn glove-side, keep the throw down.', leadSpot);
      set(trail, 'TRAIL RELAY', 'Line up 25-30 ft behind him. You are the eyes and the brain — ' +
          'look back at the runner, then tell him where the ball goes.', trailSpot);

      set('1B', 'TRAIL THE RUNNER', 'Follow the batter-runner into second base — you have him if he trips or ' +
          'the relay comes back behind him.', F.lerp(F.BASES.first, F.BASES.second, 0.75));
      set('3B', 'COVER 3RD', 'Hold your bag. Everything is coming to you or past you.', F.BASES.third);
      set('C', 'COVER HOME', 'Set up, give a target up the line, take the throw clean.', F.BASES.home);
      set('P', `BACK UP ${BASE_LABEL[target]}`,
          `Sprint to back up ${BASE_LABEL[target]} — get as deep as you can behind the bag.`,
          behind(ball, tgt, 36));

      OF.filter(p => p !== fielder).forEach(p => {
        if (p === 'CF' || Math.abs(F.ang(align.spots[p]) - c.a) < 40) {
          set(p, 'BACK UP', 'Get over there with him — you are the second man to the ball.',
              F.lerp(ball, align.spots[p], 0.3));
        } else {
          set(p, 'IN TO 2ND', 'You are out of the play — hustle in and cover second so he cannot take third.',
              F.lerp(align.spots[p], F.BASES.second, 0.65));
        }
      });

      title = `Extra-base hit ${describeZone(c)} — double cut to ${BASE_LABEL[target]}`;
      outcome = `Lead relay lines up to ${BASE_LABEL[target]} — three bases in front of the lead runner. ` +
                (sit.r1 || sit.r2 || sit.r3 ? 'Priority is keeping the run off the board.'
                                            : 'Priority is holding the batter-runner to a double.');
      return { title, outcome };
    }

    /* ---- single, or a fly ball with runners tagging ---- */
    const tgtKey = target;
    const tgt = F.BASES[tgtKey === 'home' ? 'home' : tgtKey];
    const cut = cutoffFor(tgtKey, fielder);
    const tagging = c.kind === 'flyOut' || c.kind === 'lineOut';

    if (cut) {
      set(cut, `CUTOFF TO ${BASE_LABEL[tgtKey]}`,
          `Get in a straight line between ${fielder} and ${BASE_LABEL[tgtKey]}, about 45 ft in front of the bag. ` +
          'Listen for the catcher — "cut two", "cut home", or let it go.',
          F.inLine(ball, tgt, 48));
    }

    // Base coverage follows directly from who is acting as the cutoff man.
    if (tgtKey === 'third') {
      // SS is cutting, so someone else has to take third.
      set('3B', 'COVER 3RD', 'Straddle the bag, give a target, tag on the runner\'s back side.', F.BASES.third);
      set('2B', 'COVER 2ND', 'The batter-runner is your responsibility — take the bag.', F.BASES.second);
      set('1B', 'COVER 1ST', 'Trail the batter-runner, then get back to the bag.', F.BASES.first);
      set('C', 'COVER HOME', 'Stay home and make the call on the cutoff.', F.BASES.home);
      set('P', 'BACK UP 3RD', 'Sprint behind third — get deep, the throw is coming from the outfield.',
          behind(ball, F.BASES.third, 34));
    } else if (tgtKey === 'home' && fielder === 'LF') {
      set('SS', 'COVER 3RD', 'The third baseman is your cutoff man — you have his bag.', F.BASES.third);
      set('2B', 'COVER 2ND', 'Take the bag behind the batter-runner.', F.BASES.second);
      set('1B', 'COVER 1ST', 'Trail him, then get back to the bag.', F.BASES.first);
      set('C', 'RECEIVE AT HOME', 'Give the plate, take the throw, make the call — "cut" or "let it go".', F.BASES.home);
      set('P', 'BACK UP HOME', 'Get deep behind the catcher, between him and the backstop.',
          behind(ball, F.BASES.home, 34));
    } else if (tgtKey === 'home') {
      set('SS', 'COVER 2ND', 'The first baseman is cutting — you have second.', F.BASES.second);
      set('2B', 'COVER 1ST', 'The first baseman is out on the cut — first base is yours.', F.BASES.first);
      set('3B', 'COVER 3RD', 'Hold your bag — trail runner is coming.', F.BASES.third);
      set('C', 'RECEIVE AT HOME', 'Give the plate, take the throw, make the call — "cut" or "let it go".', F.BASES.home);
      set('P', 'BACK UP HOME', 'Get deep behind the catcher, between him and the backstop.',
          behind(ball, F.BASES.home, 34));
    } else {
      // Bases empty single — nobody to throw out but the batter-runner.
      const outMan = leftOfCenter ? 'SS' : '2B';
      const bagMan = leftOfCenter ? '2B' : 'SS';
      set(outMan, 'SHORT RELAY', 'Go out and get in line — be there in case he tries to stretch it.',
          F.lerp(ball, F.BASES.second, 0.45));
      set(bagMan, 'COVER 2ND', 'Take the bag — the batter-runner is the only play.', F.BASES.second);
      set('1B', 'TRAIL THE RUNNER', 'Follow him toward second in case the throw comes back behind him.',
          F.lerp(F.BASES.first, F.BASES.second, 0.5));
      set('3B', 'COVER 3RD', 'Hold your bag.', F.BASES.third);
      set('C', 'COVER HOME', 'Stay home and direct the play.', F.BASES.home);
      set('P', 'BACK UP 3RD', 'Nobody on — you back up third in case he tries to stretch it into a triple.',
          behind(ball, F.BASES.third, 34));
    }

    // Outfield backups.
    OF.filter(p => p !== fielder).forEach(p => {
      if (p === 'CF' || fielder === 'CF') {
        set(p, 'BACK UP', 'Get behind him at an angle — you are the safety net if it kicks off his glove.',
            F.lerp(ball, align.spots[p], 0.32));
      } else {
        set(p, 'BACK UP / IN', 'Come in behind the infield on the throw side.',
            F.lerp(align.spots[p], F.BASES.second, 0.4));
      }
    });

    title = tagging
      ? `Fly ball to ${fielder} — runner tags for ${BASE_LABEL[tgtKey]}`
      : `Base hit to ${fielder} — play at ${BASE_LABEL[tgtKey]}`;
    outcome = cut
      ? `${cut} is the cutoff man on every throw to ${BASE_LABEL[tgtKey]} from ${fielder}. ` +
        'The catcher owns the call — he can cut it and go somewhere else.'
      : 'No cutoff needed — the only runner is the batter-runner.';
    return { title, outcome };
  }

  function describeZone(c) {
    if (Math.abs(c.a) > 36) return c.a < 0 ? 'down the left-field line' : 'down the right-field line';
    if (c.a < -13) return 'in the left-center gap';
    if (c.a > 13)  return 'in the right-center gap';
    return 'over the center fielder';
  }

  return { resolve, classify, throwTarget, cutoffFor };
})();
