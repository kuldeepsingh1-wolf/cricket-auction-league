'use strict';
/**
 * Contextual commentary generated purely from the event log (never from separate random state).
 * Templates are varied per category and the generator avoids repeating the previous template.
 */
const SC = require('../../public/scorecard');

function hash(n) { let x = (n * 2654435761) >>> 0; x ^= x >>> 15; x = Math.imul(x, 2246822519) >>> 0; return x >>> 0; }

function generate(events, meta) {
  const nameOf = {}, teamOf = {};
  Object.entries(meta.teams).forEach(([tid, t]) => t.players.forEach(p => { nameOf[p.id] = p.name; teamOf[p.id] = tid; }));
  const short = id => (meta.teams[id].short || meta.teams[id].name);
  const last = {};
  const choose = (cat, arr, seed) => {
    let i = hash(seed + cat.length * 7) % arr.length;
    if (arr.length > 1 && last[cat] === i) i = (i + 1) % arr.length;
    last[cat] = i; return arr[i];
  };

  const out = [];
  const bat = {}; // running per-batter state: runs, balls
  const bowl = {}; // per-bowler per-innings: balls, runs, wkts
  const inningState = {};
  let lastBall = null;

  events.forEach(ev => {
    const s = ev.i;
    if (ev.type === 'setup') {
      const c = ev.conditions, tw = meta.teams[ev.toss.winner].name;
      out.push({ i: s, kind: 'info', text: `Welcome! ${c.venueInfo ? c.venueInfo.name + ' - ' : ''}${c.pitchLabel} pitch, ${c.weatherLabel.toLowerCase()}. ${tw} won the toss and chose to ${ev.toss.decision === 'bat' ? 'bat' : 'bowl'} first.` });
      return;
    }
    if (ev.type === 'ball') {
      const key = ev.inn + ':';
      const striker = nameOf[ev.striker], bowler = nameOf[ev.bowler];
      bat[key + ev.striker] = bat[key + ev.striker] || { runs: 0, balls: 0 };
      bowl[key + ev.bowler] = bowl[key + ev.bowler] || { balls: 0, runs: 0, wkts: 0 };
      const b = bat[key + ev.striker], w = bowl[key + ev.bowler];
      if (ev.extraType !== 'wide') b.balls++;
      b.runs += ev.runsBat; w.runs += ev.runsBat + (ev.extraType === 'wide' || ev.extraType === 'noball' ? ev.extraRuns : 0);
      if (ev.legal) w.balls++;
      if (ev.wicket && ev.wicket.bowlerCredit) w.wkts++;
      const lead = ev.legalBalls === 0 || (ev.ballInOver === 1 && ev.legal) ? `${bowler} to ${striker}. ` : '';
      const fh = ev.freeHit ? 'FREE HIT! ' : '';
      const scoreLine = `${short(ev.battingTeam)} ${ev.score.runs}/${ev.score.wkts} after ${ev.label} overs.`;
      let text, kind = 'ball';
      const seedN = s * 31 + 7;
      if (ev.wicket) {
        const o = nameOf[ev.wicket.out], f = ev.wicket.fielder ? nameOf[ev.wicket.fielder] : null;
        const bs = bat[key + ev.wicket.out] || b;
        const style = ev.wicket.kind;
        const tpl = {
          caught: [`OUT! ${o} goes aerial and ${f === bowler ? 'the bowler holds a sharp return catch' : f + ' takes a brilliant catch'}! ${bowler} gets the breakthrough.`,
            `That's taken! ${o} finds the fielder - ${f} makes no mistake. ${bowler} strikes!`,
            `OUT! Mistimed and ${f} gobbles it up. ${o} has to go for ${bs.runs}.`],
          bowled: [`BOWLED! ${bowler} rattles the stumps and ${o} is gone for ${bs.runs}!`, `Cleaned up! Through the gate and ${o} is castled by ${bowler}.`],
          lbw: [`Plumb in front! ${o} is given out LBW off ${bowler}.`, `OUT LBW! ${bowler} traps ${o} on the crease.`],
          stumped: [`Stumped! ${o} is beaten in the flight and ${f} whips the bails off.`, `Quick work behind the stumps - ${f} stumps ${o} off ${bowler}!`],
          'run out': [`RUN OUT! Mix-up in the middle and ${o} has to walk. ${f || 'A direct hit'} does the damage.`, `Oh dear - a run out! ${o} is short of the crease after a sharp throw.`]
        }[style] || [`OUT! ${o} departs.`];
        text = choose('w' + style, tpl, seedN);
        text += ` ${o}: ${bs.runs} (${bs.balls}). ${scoreLine}`;
        kind = 'wicket';
      } else if (ev.extraType === 'wide') {
        text = choose('wide', [`Wide! ${bowler} strays down the leg side.`, `Too wide outside off, the umpire signals wide.`, `That's called wide - ${bowler} loses his line.`], seedN) + (ev.extraRuns > 1 ? ` ${ev.extraRuns} wides in all.` : '');
        kind = 'extra';
      } else if (ev.extraType === 'noball') {
        text = `${fh}NO BALL! ${bowler} oversteps${ev.runsBat ? ` and ${striker} gets ${ev.runsBat} off it` : ''}. Free hit coming up.`;
        kind = 'extra';
      } else if (ev.runsBat === 6) {
        text = fh + choose('six', [`Massive six! ${striker} ${ev.shot} - that's gone a long way!`, `SIX! ${striker} picks the length early and sends it into the stands (${ev.shot}).`, `Out of the ground! ${striker} launches ${bowler} for a huge six.`, `Maximum! ${striker} swings hard and it sails over the rope.`], seedN);
        kind = 'six';
      } else if (ev.runsBat === 4) {
        text = fh + choose('four', [`${striker} plays a ${ev.shot}. FOUR!`, `FOUR! Beautifully timed, a ${ev.shot} races away to the fence.`, `Cracking shot - ${ev.shot} - and it's four runs.`, `${bowler} errs in length and ${striker} punishes it with a ${ev.shot} for four.`], seedN);
        kind = 'four';
      } else if (ev.extraType === 'bye' || ev.extraType === 'legbye') {
        text = `${ev.extraRuns} ${ev.extraType === 'bye' ? 'bye' : 'leg bye'}${ev.extraRuns > 1 ? 's' : ''}. ${choose('bye', ['Wasn\'t picked up by the keeper.', 'Off the pads and away.', 'Missed everything.'], seedN)}`;
        kind = 'extra';
      } else if (ev.runsBat === 0) {
        text = fh + choose('dot', [`Excellent delivery, beaten outside off.`, `Dot ball. ${striker} ${ev.shot || 'defends'} it back to ${bowler}.`, `Good length, ${striker} can't get it away.`, `Tight line from ${bowler}, no run.`, `Played straight to the fielder, no run.`, `${bowler} hits a good length - ${ev.shot}.`], seedN);
        kind = 'dot';
      } else if (ev.runsBat === 1) {
        text = fh + choose('one', [`Worked into the leg side for a single.`, `${striker} nudges it into the gap and takes one.`, `Pushed to the off side, they scamper through for one.`, `Single taken. ${striker} rotates the strike.`], seedN);
      } else if (ev.runsBat === 2) {
        text = fh + choose('two', [`Placed in the gap, they come back for two.`, `Driven into the deep, two runs.`, `Good running, two more added.`], seedN);
      } else {
        text = fh + choose('three', [`Three runs! Excellent running between the wickets.`, `Pushed into the deep, they run hard for three.`], seedN);
      }
      // milestones
      if (!ev.wicket) {
        const before = b.runs - ev.runsBat;
        if (before < 50 && b.runs >= 50 && b.runs < 100) { text += ` FIFTY for ${striker}! ${b.runs} off ${b.balls}.`; kind = 'milestone'; }
        if (before < 100 && b.runs >= 100) { text += ` HUNDRED! ${striker} reaches a magnificent century off ${b.balls} balls!`; kind = 'milestone'; }
      }
      if (ev.target && !ev.wicket) {
        const need = ev.target - ev.score.runs, left = 120 - ev.legalBalls;
        if (need > 0 && ev.legal && ev.ballInOver === 6) text += ` Need ${need} from ${left}.`;
      }
      out.push({ i: s, kind, text: lead + text });
      lastBall = ev;
      return;
    }
    if (ev.type === 'over_end') {
      const bw = nameOf[ev.bowler]; const w = bowl[ev.inn + ':' + ev.bowler] || { balls: 0, runs: 0, wkts: 0 };
      const ovNo = ev.over + 1;
      let t = `End of over ${ovNo}: ${ev.runs} run${ev.runs === 1 ? '' : 's'}${ev.wkts ? `, ${ev.wkts} wicket${ev.wkts > 1 ? 's' : ''}` : ''}${ev.maiden ? ' - a MAIDEN over' : ''}. ${short(ev.battingTeam)} ${ev.score.runs}/${ev.score.wkts}. ${bw}: ${SC.oversText(w.balls)}-${w.runs}-${w.wkts}.`;
      if (!ev.superOver && ovNo === 6) t += ` That's the end of the powerplay.`;
      if (!ev.superOver && ovNo === 16) t += ` The death overs begin.`;
      out.push({ i: s, kind: 'over', text: t });
      return;
    }
    if (ev.type === 'timeout') { out.push({ i: s, kind: 'timeout', text: `Strategic timeout. ${short(ev.battingTeam)} are ${ev.score.runs}/${ev.score.wkts} after ${ev.over} overs.` }); return; }
    if (ev.type === 'innings_end') {
      const sc = SC.build(events.filter(e => e.i <= s), meta).find(i => i.no === ev.inn);
      const top = [...sc.batters].sort((a, b) => b.runs - a.runs)[0];
      const best = [...sc.bowlers].sort((a, b) => b.wkts - a.wkts || a.runs - b.runs)[0];
      let t;
      if (ev.superOver) t = `Super Over innings: ${short(ev.battingTeam)} ${ev.score.runs}/${ev.score.wkts}.`;
      else if (ev.inn === 1) t = `Innings break: ${short(ev.battingTeam)} finish on ${ev.score.runs}/${ev.score.wkts} in ${SC.oversText(ev.legalBalls)} overs. ${top ? `${top.name} top-scored with ${top.runs} (${top.balls}).` : ''} ${best ? `${best.name} was the pick of the bowlers with ${best.wkts}/${best.runs}.` : ''} Target: ${ev.score.runs + 1}.`;
      else t = `Innings over: ${short(ev.battingTeam)} ${ev.score.runs}/${ev.score.wkts} (${SC.oversText(ev.legalBalls)}). ${top ? `${top.name} scored ${top.runs} (${top.balls}).` : ''}`;
      out.push({ i: s, kind: 'innings', text: t.replace(/\s+/g, ' ').trim() });
      return;
    }
    if (ev.type === 'super_over_start') { out.push({ i: s, kind: 'info', text: `Scores are level! We are heading to a SUPER OVER${ev.round > 1 ? ` (round ${ev.round})` : ''}. ${short(ev.battingFirst)} bat first.` }); return; }
    if (ev.type === 'match_end') { out.push({ i: s, kind: 'result', text: `RESULT: ${ev.summary}!` }); return; }
    void inningState; void lastBall;
  });
  return out;
}

module.exports = { generate };
