import { expect, it } from 'vitest';

import { MajsoulBridge } from '../../src/protocol/majsoul/bridge.js';
import { ingestCapturedFrame } from '../../src/services/capture/frame-ingest.js';
import { EngineService } from '../../src/services/engine/engine-service.js';
import type { RecommendationData } from '../../src/services/engine/recommendation-mapper.js';
import { type EngineStatus, engineStatus } from '../../src/services/engine-status.js';
import { messagesOn, resetSentMessages } from '../electron-stub.js';
import { hasEngineFor } from '../engine-availability.js';
import {
  actionFrame,
  encodeMessage,
  requestFrame,
  responseFrame,
  restoreFrames,
} from '../liqi-frames.js';

const KOKUSHI = ['9m', '9m', '1p', '9p', '1s', '9s', '1z', '2z', '3z', '4z', '5z', '6z', '7z'];
const NORTH_WAIT = ['1p', '1p', '1p', '2p', '2p', '2p', '3p', '3p', '3p', '4s', '4s', '4s', '4z'];

/** Exercise the binary handshake, the native model and the HUD broadcast together. */
async function recommendations(
  count: 3 | 4,
  { canRobClosedKan = true, kita = false, restore = false } = {},
) {
  const engine = new EngineService();
  const bridge = new MajsoulBridge();
  const feed = (frame: Buffer) => ingestCapturedFrame(engine, bridge, frame, 'CDP');
  const seats = [101, 102, 103, 104].slice(0, count);
  const actions: [string, Record<string, unknown>][] = [
    [
      'ActionNewRound',
      {
        ju: 1,
        scores: seats.map(() => (count === 3 ? 35000 : 25000)),
        doras: ['3s'],
        tiles: kita ? NORTH_WAIT : KOKUSHI,
      },
    ],
    ['ActionDealTile', { seat: 1 }],
    kita
      ? ['ActionBaBei', { seat: 1 }]
      : ['ActionAnGangAddGang', { seat: 1, type: 3, tiles: '1m', doras: ['3s', '9s'] }],
  ];
  resetSentMessages();
  try {
    await feed(
      requestFrame(
        '.lq.FastTest.authGame',
        1,
        encodeMessage('ReqAuthGame', { account_id: seats[0] }),
      ),
    );
    await feed(
      responseFrame(
        1,
        encodeMessage('ResAuthGame', {
          seat_list: seats,
          game_config: {
            mode: { detail_rule: { disable_angang_guoshi: canRobClosedKan ? 0 : 1 } },
          },
        }),
      ),
    );
    expect(engineStatus.get().model).toBe('ready');
    if (restore) {
      const frames = restoreFrames('syncGame', {
        game_restore: {
          snapshot: {},
          actions: actions.map(([name, fields], step) => ({
            name,
            step,
            data: encodeMessage(name, fields).toString('base64'),
          })),
        },
      });
      for (const frame of frames) await feed(frame);
    } else {
      for (const [name, fields] of actions) await feed(actionFrame(name, fields));
    }
    const notices = messagesOn<EngineStatus>('engine:status').map((status) => status.notice?.kind);
    expect(notices).not.toContain('runtime_error');
    expect(notices).not.toContain('parse_failed');
    return messagesOn<RecommendationData>('engine:recommendations');
  } finally {
    engine.stop();
  }
}

for (const count of [3, 4] as const) {
  it.skipIf(!hasEngineFor(count === 3))(
    `${count} players: kokushi ron survives a trailing dora, live and on reconnect`,
    async () => {
      for (const restore of [false, true]) {
        const updates = await recommendations(count, { restore });
        expect(updates).toHaveLength(1);
        expect(updates[0]?.recommendations).toContainEqual(
          expect.objectContaining({ action: 'ron', tile: '1m' }),
        );
      }
    },
    60_000,
  );

  it.skipIf(!hasEngineFor(count === 3))(
    `${count} players: a disabled closed-kan ron stays silent`,
    async () => {
      expect(await recommendations(count, { canRobClosedKan: false })).toEqual([]);
    },
    60_000,
  );
}

it.skipIf(!hasEngineFor(true))(
  'offers a ron on an opponent extracting a hidden North',
  async () => {
    const updates = await recommendations(3, { canRobClosedKan: false, kita: true });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.recommendations).toContainEqual(
      expect.objectContaining({ action: 'ron', tile: 'N' }),
    );
  },
  60_000,
);
