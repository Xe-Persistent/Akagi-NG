/**
 * A riichi ronned on: does the declaration survive? A plain four-player game
 * voids it; a blood battle keeps it while its owner can still pay the deposit,
 * and the same discard therefore has to be reported differently.
 */
import { describe, expect, it } from 'vitest';

import { MajsoulBridge } from '../../src/protocol/majsoul/bridge.js';
import type { MJAIEvent } from '../../src/shared/schema/mjai.js';
import { actionFrame, encodeMessage, requestFrame, responseFrame } from '../liqi-frames.js';

const ACCOUNT_ID = 11111;
const OUR_SEAT = 0;

/** A hand the round can open from; no swap is offered, so it opens at once. */
const TILES = ['1m', '2m', '3m', '5m', '6m', '7m', '1p', '1p', '5p', '9p', '1z', '1z', '2z'];

/** The room options that make a ronned declaration survive. */
const BLOOD_BATTLE = { xuezhandaodi: 1 };
const PLAIN = {};

/**
 * A bridge that has authenticated into the given room and opened one round.
 * Our seat is 0, so the discards it reports are ours.
 */
function opened(detailRule: Record<string, number>): MajsoulBridge {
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
      encodeMessage('ResAuthGame', {
        seat_list: [ACCOUNT_ID, 22222, 33333, 44444],
        players: [{ nickname: 'me' }, { nickname: 'b' }, { nickname: 'c' }, { nickname: 'd' }],
        game_config: { mode: { mode: 2, detail_rule: detailRule } },
      }),
    ),
  );
  bridge.parse(
    actionFrame('ActionNewRound', {
      chang: 0,
      ju: 0,
      ben: 0,
      liqibang: 0,
      tiles: TILES,
      scores: [25000, 25000, 25000, 25000],
      doras: ['4z'],
    }),
  );
  return bridge;
}

/** We declare riichi on a discard and nobody takes it yet. */
function declareRiichi(bridge: MajsoulBridge): void {
  bridge.parse(
    actionFrame('ActionDiscardTile', {
      seat: OUR_SEAT,
      tile: '2z',
      is_liqi: true,
      moqie: false,
    }),
  );
}

/**
 * The seat to our left rons the tile we declared on. `scores` is the table after
 * the settlement, and `liqi` is the declaration the frame resolves, if any.
 */
function ronAfterRiichi(
  bridge: MajsoulBridge,
  scores: number[],
  liqi: Record<string, unknown> | null = null,
): MJAIEvent[] {
  return bridge.parse(
    actionFrame('ActionHuleXueZhanMid', {
      hules: [{ seat: 1, hu_tile: '2z', zimo: false }],
      old_scores: [25000, 25000, 25000, 25000],
      delta_scores: scores.map(() => 0),
      scores,
      doras: [],
      liqi,
    }),
  ).events;
}

const types = (events: MJAIEvent[]) => events.map((event) => event.type);

describe('a riichi declaration ronned on', () => {
  it('is voided in a plain four-player room', () => {
    const bridge = opened(PLAIN);
    declareRiichi(bridge);

    // Even a completely healthy scoreline must not keep it.
    expect(types(ronAfterRiichi(bridge, [30000, 24000, 24000, 22000]))).toEqual(['hora']);
  });

  it('stands in a blood battle when its owner survives the payment', () => {
    const bridge = opened(BLOOD_BATTLE);
    declareRiichi(bridge);

    expect(types(ronAfterRiichi(bridge, [24000, 27000, 25000, 24000]))).toEqual([
      'reach_accepted',
      'hora',
    ]);
  });

  it('keeps the declaration when the scoreline cannot tell', () => {
    const bridge = opened(BLOOD_BATTLE);
    declareRiichi(bridge);

    // Without `liqi` the only signal left is the score, and "the deposit was
    // already taken" and "the deposit was never taken" cannot be told apart in
    // 0..999. Keeping is the safe error: a riichi that is wrongly kept only
    // restricts its owner to tsumogiri, while one wrongly voided would let us
    // recommend a discard the server refuses.
    expect(types(ronAfterRiichi(bridge, [600, 27000, 25000, 22400]))).toEqual([
      'reach_accepted',
      'hora',
    ]);
  });

  it('falls when the payment leaves its owner bankrupt', () => {
    const bridge = opened(BLOOD_BATTLE);
    declareRiichi(bridge);

    expect(types(ronAfterRiichi(bridge, [-300, 27000, 25000, 22600]))).toEqual(['hora']);
  });

  it('honors the server failure flag even when the declarer matches', () => {
    const bridge = opened(BLOOD_BATTLE);
    declareRiichi(bridge);
    expect(
      types(
        ronAfterRiichi(bridge, [600, 27000, 25000, 22400], {
          seat: OUR_SEAT,
          failed: true,
        }),
      ),
    ).toEqual(['hora']);
  });

  it('prefers the declaration the settlement names', () => {
    const bridge = opened(BLOOD_BATTLE);
    declareRiichi(bridge);

    // `liqi` is the resolved declaration: here it names a different seat, so the
    // frame is not about ours and the scoreline cannot override it.
    expect(
      types(ronAfterRiichi(bridge, [24000, 27000, 25000, 24000], { seat: 2, liqibang: 1000 })),
    ).toEqual(['hora']);
  });

  it('stands when the settlement names our declaration', () => {
    const bridge = opened(BLOOD_BATTLE);
    declareRiichi(bridge);

    // A scoreline that alone would have voided it: `liqi` decides.
    expect(
      types(
        ronAfterRiichi(bridge, [0, 27000, 25000, 23000], {
          seat: OUR_SEAT,
          failed: false,
          liqibang: 1000,
        }),
      ),
    ).toEqual(['reach_accepted', 'hora']);
  });
});
