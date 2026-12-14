/**
 * A reconnect replay end to end: the bridge turns the server's `game_restore`
 * into an event stream and the engine answers it. The history is the real
 * mid-kyoku capture in `fixtures/sync-game.json`, so what the HUD does after a
 * reconnect is asserted against a hand the game actually dealt.
 */
import { readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { MajsoulBridge } from '../../src/protocol/majsoul/bridge.js';
import { ingestCapturedFrame } from '../../src/services/capture/frame-ingest.js';
import { EngineService } from '../../src/services/engine/engine-service.js';
import { engineStatus } from '../../src/services/engine-status.js';
import { messagesOn, resetSentMessages } from '../electron-stub.js';
import { hasEngine } from '../engine-availability.js';
import {
  encodeMessage,
  requestFrame,
  responseFrame,
  restoreFrames,
  type RestorePayload,
} from '../liqi-frames.js';

const ACCOUNT_ID = 13639010;
const SEAT = 3;

const restore = JSON.parse(
  readFileSync(new URL('../fixtures/sync-game.json', import.meta.url), 'utf8'),
) as RestorePayload;

describe.skipIf(!hasEngine)('a reconnect replay', () => {
  const engine = new EngineService();
  const bridge = new MajsoulBridge();

  beforeAll(async () => {
    bridge.parse(
      requestFrame(
        '.lq.FastTest.authGame',
        1,
        encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
      ),
    );
    const frame = bridge.parse(
      responseFrame(1, encodeMessage('ResAuthGame', { seat_list: [2, 1, 3, ACCOUNT_ID] })),
    );
    expect(frame.session?.seat).toBe(SEAT);
    await engine.ingest(frame);
  }, 30_000);

  async function replay(payload: RestorePayload) {
    const [request, response] = restoreFrames('syncGame', payload, 7);
    bridge.parse(request);
    await ingestCapturedFrame(engine, bridge, response, 'CDP');
  }

  it('loads the model, otherwise the rest would be vacuous', () => {
    expect(engineStatus.get().model).toBe('ready');
  });

  it('publishes one recommendation, for the state the replay ends in', async () => {
    resetSentMessages();

    await replay(restore);

    expect(messagesOn('engine:recommendations')).toHaveLength(1);

    const notices = messagesOn<{ notice: { kind: string } | null }>('engine:status')
      .map((status) => status.notice?.kind)
      .filter(Boolean);
    expect(notices).toContain('syncing');
  }, 30_000);
  it.each([
    { name: 'ActionUnknownToThisBuild' },
    { name: 'ActionDealTile', data: '////' },
    { name: 'ActionMJStart' },
    { name: 'ActionGangResult' },
  ])(
    'does not answer an earlier discard when the final action is $name',
    async (action) => {
      const copy = structuredClone(restore);
      copy.game_restore!.actions!.push(action);
      resetSentMessages();
      await replay(copy);
      expect(messagesOn('engine:recommendations')).toHaveLength(0);
    },
    30_000,
  );
});
