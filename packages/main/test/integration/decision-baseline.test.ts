import { readFileSync } from 'node:fs';

import { expect, it, vi } from 'vitest';

import { STANDARD_RULES } from '../../src/protocol/room-rules.js';
import { EngineService } from '../../src/services/engine/engine-service.js';
import { ModelRunner } from '../../src/services/engine/model-runner.js';
import { describeCandidate } from '../../src/services/engine/recommendation-mapper.js';
import type { MJAIEvent } from '../../src/shared/schema/mjai.js';
import { resetSentMessages } from '../electron-stub.js';
import { hasEngineFor } from '../engine-availability.js';
import { replay, round } from '../real-packets.js';

function sanma(name: string): MJAIEvent[] {
  return readFileSync(new URL('../fixtures/' + name + '.jsonl', import.meta.url), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as MJAIEvent);
}

async function decisions(events: MJAIEvent[], seat: number, is3p: boolean) {
  const engine = new EngineService();
  const decide = vi.spyOn(ModelRunner.prototype, 'decide');
  const rankings: [number, string][] = [];
  const session = { seat, rules: { ...STANDARD_RULES, is3p } };
  resetSentMessages();
  try {
    for (const [index, event] of events.entries()) {
      await engine.ingest({ events: [event], session: index === 0 ? session : undefined });
      const result = decide.mock.results[0];
      decide.mockClear();
      if (!result) continue;
      if (result.type === 'throw') throw result.value;
      const decision = result.value;
      if (!decision) continue;

      expect(decision.forced).toBe(false);
      const actions = decision.candidates.map(([action]) => describeCandidate([action, null]));
      rankings.push([index, actions.join(' ')]);
      if (decision.candidates.some(([action]) => action.type === 'reach')) {
        expect(decision.riichi_lookahead).toEqual([
          { pai: '7p', prob: expect.closeTo(0.91794, 4) },
          { pai: 'P', prob: expect.closeTo(0.08206, 4) },
        ]);
      } else {
        expect(decision.riichi_lookahead).toBeUndefined();
      }
    }
    return rankings;
  } finally {
    decide.mockRestore();
    engine.stop();
    resetSentMessages();
  }
}

it.skipIf(!hasEngineFor(true))('ranks sanma riichi, extraction and kan decisions', async () => {
  expect(await decisions(sanma('riichi'), 2, true)).toEqual([
    [2, 'dahai:9s dahai:1m dahai:7p'],
    [8, 'reach:7p dahai:7p dahai:P'],
    [13, 'hora pass'],
  ]);
  expect(await decisions(sanma('kakan'), 1, true)).toEqual([
    [5, 'dahai:E dahai:5s dahai:F'],
    [11, 'dahai:5s dahai:F dahai:9p'],
    [22, 'kita dahai:4p dahai:3p'],
    [24, 'dahai:F dahai:2s dahai:9p'],
    [30, 'dahai:2s ankan(2s2s2s2s) dahai:9p'],
    [36, 'dahai:3p dahai:9p dahai:2s'],
  ]);
});

it.skipIf(!hasEngineFor(false))(
  'ranks yonma decisions throughout a recorded xuezhan round',
  async () => {
    const start: MJAIEvent = { type: 'start_game', num_players: 4, names: ['a', 'b', 'c', 'd'] };
    expect(await decisions([start, ...replay(round).events], 0, false)).toEqual([
      [2, 'dahai:S dahai:F dahai:E'],
      [10, 'dahai:N dahai:F dahai:E'],
      [13, 'pass pon:3s(3s3s)'],
      [18, 'dahai:F dahai:E dahai:2p'],
      [26, 'dahai:F dahai:9s dahai:2p'],
      [34, 'dahai:9s dahai:1s dahai:2p'],
      [42, 'dahai:9s dahai:3p dahai:3s'],
      [50, 'dahai:7m dahai:3p dahai:3s'],
      [58, 'dahai:3p dahai:4m dahai:5m'],
      [65, 'pass chi:8p(6p7p)'],
      [66, 'dahai:6p dahai:3p dahai:3s'],
      [73, 'pass chi:7s(5s6s)'],
      [74, 'dahai:3p dahai:3s dahai:2p'],
      [82, 'dahai:7s dahai:3s dahai:2p'],
      [85, 'hora pass'],
    ]);
  },
);
