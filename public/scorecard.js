/* Scorecard builder. UMD module: used by the server (require) AND the browser (window.Scorecard).
 * EVERYTHING here is computed from the ball-by-ball event log. There is no other source of numbers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Scorecard = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const oversText = balls => `${Math.floor(balls / 6)}.${balls % 6}`;
  const r2 = n => Math.round(n * 100) / 100;

  /**
   * events: full or partial list of event objects (type 'ball' carries the data).
   * meta: { teams: {id:{name, players:[{id,name}]}}, order: [teamId (innings 1), teamId (innings 2)], target }
   * Returns innings summaries incl. batting, bowling, extras, FoW, partnerships.
   */
  function build(events, meta) {
    const nameOf = {};
    Object.values(meta.teams).forEach(t => t.players.forEach(p => { nameOf[p.id] = p.name; }));
    const innings = [];
    const get = (n, battingTeam, bowlingTeam, superOver) => {
      let inn = innings.find(i => i.no === n);
      if (!inn) {
        inn = {
          no: n, superOver: !!superOver, battingTeam, bowlingTeam, batters: [], bowlers: [], _b: {}, _w: {},
          extras: { b: 0, lb: 0, w: 0, nb: 0, total: 0 }, fow: [], partnerships: [], runs: 0, wkts: 0, legalBalls: 0,
          _pair: null, over: 0, complete: false
        };
        innings.push(inn);
      }
      return inn;
    };

    events.forEach(ev => {
      if (ev.type === 'innings_end') {
        const inn = innings.find(i => i.no === ev.inn);
        if (inn) { inn.complete = true; closePair(inn, null); }
        return;
      }
      if (ev.type !== 'ball') return;
      const inn = get(ev.inn, ev.battingTeam, ev.bowlingTeam, ev.superOver);
      const bat = pl => {
        if (!inn._b[pl]) {
          inn._b[pl] = { id: pl, name: nameOf[pl] || pl, runs: 0, balls: 0, fours: 0, sixes: 0, dots: 0, out: false, how: 'not out', bowler: null, fielder: null, order: inn.batters.length };
          inn.batters.push(inn._b[pl]);
        }
        return inn._b[pl];
      };
      const bwl = pl => {
        if (!inn._w[pl]) {
          inn._w[pl] = { id: pl, name: nameOf[pl] || pl, balls: 0, runs: 0, wkts: 0, dots: 0, wides: 0, noballs: 0, maidens: 0, _over: {} };
          inn.bowlers.push(inn._w[pl]);
        }
        return inn._w[pl];
      };
      const s = bat(ev.striker); bat(ev.nonStriker);
      const b = bwl(ev.bowler);
      if (!inn._pair) inn._pair = { a: ev.striker, b: ev.nonStriker, runs: 0, balls: 0, startScore: inn.runs, startWkts: inn.wkts, contrib: { [ev.striker]: 0, [ev.nonStriker]: 0 } };

      // batter
      if (ev.extraType !== 'wide') { s.balls++; inn._pair.balls++; }
      s.runs += ev.runsBat;
      if (ev.runsBat === 4 && ev.boundary) s.fours++;
      if (ev.runsBat === 6) s.sixes++;
      if (ev.extraType !== 'wide' && ev.runsBat === 0 && ev.total === 0) s.dots++;
      inn._pair.contrib[ev.striker] = (inn._pair.contrib[ev.striker] || 0) + ev.runsBat;
      inn._pair.runs += ev.total;

      // extras
      if (ev.extraType === 'wide') inn.extras.w += ev.extraRuns;
      else if (ev.extraType === 'noball') inn.extras.nb += 1;
      else if (ev.extraType === 'bye') inn.extras.b += ev.extraRuns;
      else if (ev.extraType === 'legbye') inn.extras.lb += ev.extraRuns;
      inn.extras.total = inn.extras.b + inn.extras.lb + inn.extras.w + inn.extras.nb;

      // bowler: wides & no-ball runs (incl. bat runs off the no-ball) count; byes/leg-byes do not
      const conceded = ev.runsBat + (ev.extraType === 'wide' || ev.extraType === 'noball' ? ev.extraRuns : 0);
      b.runs += conceded;
      if (ev.extraType === 'wide') b.wides += 1;
      if (ev.extraType === 'noball') b.noballs += 1;
      const ok = ev.legal;
      if (ok) { b.balls++; if (conceded === 0) b.dots++; }
      b._over[ev.over] = b._over[ev.over] || { runs: 0, legal: 0 };
      b._over[ev.over].runs += conceded; if (ok) b._over[ev.over].legal++;

      inn.runs += ev.total;
      if (ok) inn.legalBalls++;
      inn.over = ev.over;

      if (ev.wicket) {
        const w = ev.wicket, out = bat(w.out);
        out.out = true; out.bowler = w.bowlerCredit ? ev.bowler : null; out.fielder = w.fielder || null; out.kind = w.kind;
        out.how = howOut(w, nameOf, ev.bowler);
        if (w.bowlerCredit) b.wkts++;
        inn.wkts++;
        inn.fow.push({ wkt: inn.wkts, runs: inn.runs, player: out.name, playerId: out.id, over: ev.label });
        closePair(inn, { out: w.out, label: ev.label });
        // next pair is created when the next ball arrives
      }
    });

    innings.forEach(inn => {
      if (!inn.complete) { /* live partnership stays open */ }
      inn.bowlers.forEach(b => {
        Object.values(b._over).forEach(o => { if (o.legal === 6 && o.runs === 0) b.maidens++; });
        delete b._over;
        b.overs = oversText(b.balls);
        b.econ = b.balls ? r2(b.runs / (b.balls / 6)) : 0;
      });
      inn.batters.forEach(b => { b.sr = b.balls ? r2(b.runs / b.balls * 100) : 0; });
      inn.overs = oversText(inn.legalBalls);
      inn.runRate = inn.legalBalls ? r2(inn.runs / (inn.legalBalls / 6)) : 0;
      inn.ballsLeft = Math.max(0, (inn.superOver ? 6 : 120) - inn.legalBalls);
      inn.wicketsLeft = 10 - inn.wkts;
      if (inn._pair) { inn.currentPartnership = pairOut(inn._pair, nameOf, null); }
      delete inn._b; delete inn._w; delete inn._pair;
    });
    // "did not bat"
    innings.forEach(inn => {
      const team = meta.teams[inn.battingTeam];
      const batted = new Set(inn.batters.map(b => b.id));
      inn.didNotBat = team ? team.players.filter(p => !batted.has(p.id)).map(p => p.name) : [];
    });
    return innings;
  }

  function closePair(inn, wk) {
    const p = inn._pair; if (!p) return;
    const nameMap = null; void nameMap;
    inn.partnerships.push({ a: p.a, b: p.b, runs: p.runs, balls: p.balls, ca: p.contrib[p.a] || 0, cb: p.contrib[p.b] || 0, wicket: inn.partnerships.length + 1, endLabel: wk ? wk.label : null, unbroken: !wk });
    inn._pair = null;
  }
  function pairOut(p) { return { a: p.a, b: p.b, runs: p.runs, balls: p.balls, ca: p.contrib[p.a] || 0, cb: p.contrib[p.b] || 0 }; }

  function howOut(w, nameOf, bowlerId) {
    const bn = nameOf[bowlerId] || '', fn = w.fielder ? nameOf[w.fielder] : '';
    switch (w.kind) {
      case 'caught': return w.fielder === bowlerId ? `c & b ${bn}` : `c ${fn} b ${bn}`;
      case 'bowled': return `b ${bn}`;
      case 'lbw': return `lbw b ${bn}`;
      case 'stumped': return `st ${fn} b ${bn}`;
      case 'run out': return `run out (${fn || 'direct hit'})`;
      default: return w.kind;
    }
  }

  /** Resolve names in partnership records (kept id-based during the build for simplicity). */
  function decorate(innings, meta) {
    const nameOf = {};
    Object.values(meta.teams).forEach(t => t.players.forEach(p => { nameOf[p.id] = p.name; }));
    innings.forEach(inn => {
      inn.partnerships.forEach(p => { p.aName = nameOf[p.a]; p.bName = nameOf[p.b]; });
      if (inn.currentPartnership) { inn.currentPartnership.aName = nameOf[inn.currentPartnership.a]; inn.currentPartnership.bName = nameOf[inn.currentPartnership.b]; }
    });
    return innings;
  }

  /** Player of the match: weighted impact from the event log (winning side preferred). */
  function playerOfMatch(innings, winnerTeamId) {
    const score = {};
    const add = (id, name, team, pts) => { const k = id; score[k] = score[k] || { id, name, team, pts: 0 }; score[k].pts += pts; };
    innings.filter(i => !i.superOver).forEach(inn => {
      inn.batters.forEach(b => {
        let pts = b.runs + b.fours * 1 + b.sixes * 2;
        if (b.runs >= 50) pts += 10; if (b.runs >= 100) pts += 20;
        if (b.balls >= 10 && b.sr > 150) pts += (b.sr - 150) / 10;
        if (b.balls >= 5 && b.runs === 0 && b.out) pts -= 2;
        add(b.id, b.name, inn.battingTeam, pts);
      });
      inn.bowlers.forEach(w => {
        let pts = w.wkts * 25 + w.dots * 1 + w.maidens * 8;
        if (w.wkts >= 3) pts += 10; if (w.wkts >= 5) pts += 20;
        if (w.balls >= 12 && w.econ < 7) pts += (7 - w.econ) * 3;
        add(w.id, w.name, inn.bowlingTeam, pts);
      });
    });
    const all = Object.values(score);
    const pool = winnerTeamId ? all.filter(x => x.team === winnerTeamId) : all;
    return (pool.length ? pool : all).sort((a, b) => b.pts - a.pts)[0] || null;
  }

  return { build, decorate, playerOfMatch, oversText };
}));
