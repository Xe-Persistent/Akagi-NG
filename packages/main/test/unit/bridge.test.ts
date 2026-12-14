import { describe, expect, it } from 'vitest';

import type { BridgeOutput } from '../../src/protocol/base-bridge.js';
import { MajsoulBridge } from '../../src/protocol/majsoul/bridge.js';
import { toMjaiTile } from '../../src/protocol/majsoul/tile-mapping.js';
import type { MJAIEvent } from '../../src/shared/schema/mjai.js';
import { actionFrame, encodeMessage, requestFrame, responseFrame } from '../liqi-frames.js';

const ACCOUNT_ID = 11111;

/** A dealer's opening deal: thirteen tiles plus the drawn fourteenth. */
const ROUND_TILES = [
  '1m',
  '2m',
  '3m',
  '5m',
  '6m',
  '7m',
  '1p',
  '1p',
  '5p',
  '9p',
  '1z',
  '1z',
  '2z',
  '9m',
];

/** A bridge that has answered `authGame` for the seats and names given. */
function authenticated(seatList: number[], nicknames: string[]): BridgeOutput {
  const bridge = new MajsoulBridge();

  bridge.parse(
    requestFrame(
      '.lq.FastTest.authGame',
      1,
      encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
    ),
  );
  return bridge.parse(
    responseFrame(
      1,
      encodeMessage('ResAuthGame', {
        seat_list: seatList,
        players: nicknames.map((nickname, index) => ({
          account_id: seatList[index],
          nickname,
        })),
      }),
    ),
  );
}

/** A bridge that has authenticated and opened one round. */
function openRound(): { bridge: MajsoulBridge; events: MJAIEvent[]; round: MJAIEvent[] } {
  const bridge = new MajsoulBridge();

  bridge.parse(
    requestFrame(
      '.lq.FastTest.authGame',
      1,
      encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
    ),
  );
  bridge.parse(
    responseFrame(
      1,
      encodeMessage('ResAuthGame', { seat_list: [ACCOUNT_ID, 22222, 33333, 44444] }),
    ),
  );

  const { events } = bridge.parse(
    actionFrame('ActionNewRound', {
      chang: 0,
      ju: 0,
      ben: 0,
      liqibang: 0,
      tiles: ROUND_TILES,
      scores: [25000, 25000, 25000, 25000],
      doras: ['1s'],
      left_tile_count: 69,
    }),
  );

  return { bridge, events, round: events };
}

describe('MajsoulBridge', () => {
  describe('opening a game', () => {
    it('names one player per seat and says how many seats there are', () => {
      const output = authenticated([ACCOUNT_ID, 22222, 33333, 44444], ['me', 'b', 'c', 'd']);

      expect(output.events[0]).toEqual({
        type: 'start_game',
        names: ['me', 'b', 'c', 'd'],
        num_players: 4,
      });
    });

    it('matches names by account even if players are not listed in seat order', () => {
      const bridge = new MajsoulBridge();
      bridge.parse(
        requestFrame(
          '.lq.FastTest.authGame',
          1,
          encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
        ),
      );
      const output = bridge.parse(
        responseFrame(
          1,
          encodeMessage('ResAuthGame', {
            seat_list: [2, 3, ACCOUNT_ID],
            players: [
              { account_id: ACCOUNT_ID, nickname: 'me' },
              { account_id: 2, nickname: 'first' },
            ],
          }),
        ),
      );
      expect(output.events[0]).toMatchObject({ names: ['first', 'Player1', 'me'] });
    });

    it('does not start an engine when the handshake has no seat for the account', () => {
      expect(authenticated([2, 3, 4], [])).toEqual({ events: [], parseFailed: true });
    });

    it('reports sanma as three seats', () => {
      const output = authenticated([22222, ACCOUNT_ID, 44444], ['a', 'me', 'c']);

      expect(output.events[0]).toMatchObject({ num_players: 3, names: ['a', 'me', 'c'] });
    });

    it('falls back to a placeholder for a seat the answer did not name', () => {
      const bridge = new MajsoulBridge();
      bridge.parse(
        requestFrame(
          '.lq.FastTest.authGame',
          1,
          encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
        ),
      );

      const output = bridge.parse(
        responseFrame(
          1,
          encodeMessage('ResAuthGame', { seat_list: [ACCOUNT_ID, 22222, 33333, 44444] }),
        ),
      );

      expect(output.events[0]).toMatchObject({
        names: ['Player0', 'Player1', 'Player2', 'Player3'],
        num_players: 4,
      });
    });

    it('carries our seat beside the events, and only on this frame', () => {
      const bridge = new MajsoulBridge();
      bridge.parse(
        requestFrame(
          '.lq.FastTest.authGame',
          1,
          encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
        ),
      );

      const answer = bridge.parse(
        responseFrame(
          1,
          encodeMessage('ResAuthGame', { seat_list: [22222, ACCOUNT_ID, 33333, 44444] }),
        ),
      );
      // Nothing in a standard event names the reader, so it travels next to them.
      expect(answer.session?.seat).toBe(1);
      expect(answer.events[0]).not.toHaveProperty('id');
      expect(bridge.parse(Buffer.from([42, 0, 0, 0])).session).toBeUndefined();
    });

    it('carries the room rules beside the events, before any hand is dealt', () => {
      const bridge = new MajsoulBridge();
      bridge.parse(
        requestFrame(
          '.lq.FastTest.authGame',
          1,
          encodeMessage('ReqAuthGame', { account_id: ACCOUNT_ID }),
        ),
      );

      const answer = bridge.parse(
        responseFrame(
          1,
          encodeMessage('ResAuthGame', {
            seat_list: [ACCOUNT_ID, 22222, 33333, 44444],
            game_config: { mode: { detail_rule: { xuezhandaodi: 1 } } },
          }),
        ),
      );
      // The room, not a tile: known at the handshake, so a consumer can decide
      // up front instead of inferring it from what a later frame contains.
      expect(answer.session?.rules).toMatchObject({
        is3p: false,
        riichiSurvivesRon: true,
      });
      expect(bridge.parse(Buffer.from([42, 0, 0, 0])).session).toBeUndefined();
    });
  });

  describe('a new round', () => {
    it('opens a kyoku for our seat', () => {
      const { round } = openRound();
      const start = round.find((e) => e.type === 'start_kyoku');

      expect(start).toBeDefined();
      expect(start?.oya).toBe(0);
      expect(start?.dora_marker).toBe('1s');
      expect(start?.scores).toEqual([25000, 25000, 25000, 25000]);
    });

    it('carries our thirteen tiles and masks the other seats', () => {
      const { round } = openRound();
      const start = round.find((e) => e.type === 'start_kyoku');

      expect(start?.tehais[0]).toHaveLength(13);
      expect(start?.tehais[0]).not.toContain('?');
      for (const hand of start?.tehais.slice(1) ?? []) {
        expect(hand.every((tile) => tile === '?')).toBe(true);
      }
    });

    it('emits the fourteenth tile as our draw', () => {
      const { round } = openRound();
      const start = round.find((e) => e.type === 'start_kyoku');
      const tsumo = round.find((e) => e.type === 'tsumo');

      expect(tsumo).toMatchObject({ type: 'tsumo', actor: 0, pai: toMjaiTile(ROUND_TILES[13]!) });
      // Hand plus draw has to be exactly the fourteen dealt tiles.
      const dealt = ROUND_TILES.map(toMjaiTile).sort();
      const seen = [...(start?.tehais[0] ?? []), tsumo?.pai ?? ''].sort();
      expect(seen).toEqual(dealt);
    });
  });

  it('announces all new indicators before the draw or declaration they affect', () => {
    const { bridge } = openRound();
    const draw = bridge.parse(
      actionFrame('ActionDealTile', { seat: 0, tile: '4s', doras: ['1s', '4z', '6s'] }),
    );
    expect(draw.events).toEqual([
      { type: 'dora', dora_marker: 'N' },
      { type: 'dora', dora_marker: '6s' },
      { type: 'tsumo', actor: 0, pai: '4s' },
    ]);
    const discard = bridge.parse(
      actionFrame('ActionDiscardTile', {
        seat: 0,
        tile: '4s',
        is_liqi: true,
        doras: ['1s', '4z', '6s', '1z'],
      }),
    );
    expect(discard.events).toMatchObject([
      { type: 'dora', dora_marker: 'E' },
      { type: 'reach' },
      { type: 'dahai' },
    ]);
  });

  it('drops a stale exchange when a different deal or settlement arrives', () => {
    for (const frame of [
      actionFrame('ActionNewRound', { tiles: ROUND_TILES, scores: [25000, 25000, 25000, 25000] }),
      actionFrame('ActionLiuJu', { type: 1 }),
    ]) {
      const { bridge } = openRound();
      bridge.parse(
        actionFrame('ActionNewRound', {
          tiles: ROUND_TILES,
          scores: [25000, 25000, 25000, 25000],
          operation: { operation_list: [{ type: 12 }] },
        }),
      );
      bridge.parse(frame);
      expect(bridge.parse(actionFrame('ActionChangeTile', { doras: ['8s'] })).events).toEqual([]);
    }
  });

  it.each([
    { type: 1, tiles: ['1p', '1p', '1p'], froms: [0, 1, 2] },
    { type: 1, tiles: ['1p', '1p'], froms: [0, 1] },
    { type: 2, tiles: ['1p', '1p', '1p'], froms: [0, 0, 1] },
    { type: 9, tiles: ['1p', '1p', '1p'], froms: [0, 0, 1] },
  ])('rejects an invalid meld before spending tiles', (meld) => {
    const { bridge } = openRound();
    expect(bridge.parse(actionFrame('ActionChiPengGang', meld))).toEqual({
      events: [],
      parseFailed: true,
    });
  });

  describe('a frame it cannot read', () => {
    it('reports a parse failure instead of a partial event', () => {
      const { bridge } = openRound();

      const output = bridge.parse(
        actionFrame('ActionDiscardTile', { seat: 1, tile: 'zz', moqie: false }),
      );

      expect(output.parseFailed).toBe(true);
      expect(output.events.some((e) => e.type === 'dahai')).toBe(false);
    });

    it('stays quiet about frames that are not liqi at all', () => {
      const { bridge } = openRound();

      const output = bridge.parse(Buffer.from([42, 0, 0, 0]));

      expect(output.parseFailed).toBeFalsy();
      expect(output.historyLength).toBeUndefined();
      expect(output.events).toEqual([]);
    });
  });

  describe('an action it has no mapping for', () => {
    it('skips it without failing the frame', () => {
      const { bridge } = openRound();

      const output = bridge.parse(actionFrame('ActionGangResult', {}));

      expect(output.parseFailed).toBeFalsy();
      expect(output.events).toEqual([]);
    });
  });

  describe('a ron on a tile a kan revealed', () => {
    /** Seat 1 declares the kan; we are seat 0 and win on the tile it revealed. */
    function ronAfterKan(kan: { type: number }): MJAIEvent[] {
      const { bridge } = openRound();
      // Seat 2 discards first, so a ron charged to "the last discarder" would
      // name the wrong seat.
      bridge.parse(actionFrame('ActionDiscardTile', { seat: 2, tile: '9s', moqie: false }));
      bridge.parse(actionFrame('ActionAnGangAddGang', { seat: 1, tiles: '9s', ...kan }));

      return bridge.parse(
        actionFrame('ActionHule', {
          hules: [{ seat: 0, hu_tile: '9s', zimo: false }],
          delta_scores: [8000, -8000, 0, 0],
        }),
      ).events;
    }

    it('charges the win to the seat that added to its pon', () => {
      expect(ronAfterKan({ type: 2 })[0]).toMatchObject({ type: 'hora', actor: 0, target: 1 });
    });

    it('charges a win on a closed kan to the seat that closed it', () => {
      expect(ronAfterKan({ type: 3 })[0]).toMatchObject({ type: 'hora', actor: 0, target: 1 });
    });

    it('charges a win on a pulled north to the seat that pulled it', () => {
      const { bridge } = openRound();
      bridge.parse(actionFrame('ActionDiscardTile', { seat: 2, tile: '9s', moqie: false }));
      bridge.parse(actionFrame('ActionBaBei', { seat: 1 }));

      const events = bridge.parse(
        actionFrame('ActionHule', {
          hules: [{ seat: 0, hu_tile: '4z', zimo: false }],
          delta_scores: [8000, -8000, 0, 0],
        }),
      ).events;

      expect(events[0]).toMatchObject({ type: 'hora', actor: 0, target: 1 });
    });
  });
});
