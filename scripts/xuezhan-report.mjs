// Reports a xuezhan capture round by round: the deal, the swap, every win and the
// exhaustive draw with their settlements, and whether the capture finally contains
// an `ActionHuleXueZhanEnd` (the win that ends a blood battle, i.e. the third one).
//
// Reads a `log_level: "debug"` capture; nothing else is needed.
import { readFileSync } from 'node:fs';

import { readCapture } from './capture.ts';

/** @import { CapturedRound } from './capture.ts' */

const [LOG] = process.argv.slice(2);
if (!LOG) throw new Error('usage: xuezhan-report.mjs <capture log>');

/** @type {CapturedRound[]} */
const rounds = [];
let end = null;
const sources = new Set();
const { entries, unhandled, broken } = readCapture(readFileSync(LOG, 'utf8'));

for (const { timestamp, source, action } of entries) {
  if (!action) continue;
  sources.add(source);
  const { name, data } = action;
  const clock = timestamp.slice(11);

  if (name === 'ActionNewRound') {
    rounds.push({
      clock,
      round: `${['東', '南', '西', '北'][data.chang]}${data.ju + 1}`,
      deal: data,
      riichi: 0,
      wins: [],
    });
  }

  const round = rounds.at(-1);
  if (!round) continue;

  if (name === 'ActionChangeTile') round.swap = data;
  if (name === 'ActionDiscardTile' && (data.isLiqi || data.isWliqi)) round.riichi++;
  if (name === 'ActionHuleXueZhanMid' || name === 'ActionHuleXueZhanEnd') {
    for (const hule of data.hules) {
      round.wins.push({ end: name.endsWith('End'), clock, hule, deltas: data.deltaScores });
    }
    if (name.endsWith('End')) end = { clock, round: round.round, data };
  }
  if (name === 'ActionNoTile') round.draw = { clock, data };
}

console.log(`log: ${LOG}`);
console.log(`rounds: ${rounds.length}, capture source: ${[...sources].join(', ') || 'none'}`);
if (broken) console.log(`unparsable lines: ${broken}`);
console.log(`decoded but not recorded: .lq.Route.heartbeat`);
console.log(
  `actions the bridge does not map yet: ${
    unhandled.size === 0
      ? '(none)'
      : [...unhandled].map(([name, count]) => `${name} x${count}`).join(', ')
  }`,
);

for (const round of rounds) {
  const { deal, swap } = round;
  const pot = deal.liqibang > 0 ? `, pot ${deal.liqibang}` : '';
  const honba = deal.ben > 0 ? `, honba ${deal.ben}` : '';
  console.log(
    `\n=== ${round.round} @ ${round.clock} (scores ${JSON.stringify(deal.scores)}${honba}${pot}) ===`,
  );
  console.log(
    `  deal: ${deal.tiles.length} tile(s)  swap: ${swap ? `${swap.outTiles.join('+')} -> ${swap.inTiles.join('+')} (dora ${swap.doras.join('+')})` : '(none)'}${round.riichi > 0 ? `  riichi x${round.riichi}` : ''}`,
  );

  for (const win of round.wins) {
    const { hule } = win;
    const seat = `${hule.seat}${win.end ? ' (ends the round)' : ''}`;
    console.log(
      `  win @ ${win.clock}: seat ${seat} ${hule.zimo ? 'tsumo' : 'ron'} ${hule.huTile} (${hule.count} han ${hule.fu} fu) deltas ${JSON.stringify(win.deltas)}`,
    );
  }

  if (round.draw) {
    const { clock, data } = round.draw;
    const players = data.players.map(
      (p) => `${p.tingpai ? 'tenpai' : 'noten'}${p.alreadyHule ? '+huled' : ''}`,
    );
    console.log(
      `  draw @ ${clock}: ${players.join(' ')} deltas ${JSON.stringify(data.scores?.[0]?.deltaScores)} (gameend: ${data.gameend})`,
    );
  } else {
    console.log('  draw: (the round was ended by something else)');
  }
}

console.log('');
if (end) {
  console.log(`ACTIONHULEXUEZHANEND FOUND in ${end.round} @ ${end.clock} -- here is its payload:`);
  console.log(JSON.stringify(end.data, null, 1));
} else {
  console.log('no ActionHuleXueZhanEnd in this capture yet (it needs three winners in one round).');
}
