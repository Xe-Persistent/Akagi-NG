import { describe, expect, it } from 'vitest';

import type { RealPacket } from '../real-packets.js';
import { actions, replay, round, withoutSwap } from '../real-packets.js';

/** What each real packet turns into, replayed on its own. */
const EXPECTED: Record<string, string[]> = {
  ActionMJStart: [],
  ActionDealTile: ['tsumo'],
  ActionDiscardTile: ['dahai'],
  ActionChiPengGang: ['chi'],
  ActionChangeTile: [],
  ActionHule: ['hora', 'end_kyoku'],
  // A standalone ron has no payer. The full round fixture includes its discard.
  ActionHuleXueZhanMid: [],
  ActionHuleXueZhanEnd: ['hora', 'end_kyoku'],
  ActionNoTile: ['ryukyoku', 'end_kyoku'],
};

/** A tile the bridge could not convert comes out as the unknown code. */
const UNKNOWN = '?';

/** `OptionalOperation.type` 12: the three-tile swap a blood battle deals into. */
const SWAP = 12;

/** Whether the deal lets its owner exchange three tiles, i.e. is not final. */
function offersSwap(packet: RealPacket): boolean {
  const operation = packet.fields.operation as { operation_list?: { type?: number }[] } | undefined;
  return (operation?.operation_list ?? []).some((entry) => entry.type === SWAP);
}

/**
 * The dealer is dealt 14 tiles -- the hand plus the tile they already drew, which
 * comes out as a `tsumo`; everyone else gets 13 and no draw. A deal that offers a
 * swap opens nothing until the swap arrives, whichever seat it was dealt to.
 */
function expectedFor(packet: RealPacket): string[] {
  if (packet.name !== 'ActionNewRound') return EXPECTED[packet.name] ?? [];
  if (offersSwap(packet)) return [];

  return (packet.fields.tiles as string[]).length === 14
    ? ['start_kyoku', 'tsumo']
    : ['start_kyoku'];
}

describe('a real action packet', () => {
  it.each(
    actions.map(
      (packet) => [`${packet.name} (${expectedFor(packet).length} event)`, packet] as const,
    ),
  )('%s converts', (_label, packet) => {
    const { events, failures } = replay([packet]);

    expect(failures).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(expectedFor(packet));
  });

  it('carries the draw the dealer already made as its fourteenth tile', () => {
    // `ActionNewRound` deals 14 tiles to the dealer and 13 to everyone else; the
    // last tile is the one they drew, not one to sort into the hand. Both real
    // deals here offer a swap, so the swap is stripped to reach that shape: a
    // deal that offers one opens nothing until it arrives.
    const deals = actions.filter((packet) => packet.name === 'ActionNewRound');
    const dealer = deals.find((packet) => (packet.fields.tiles as string[]).length === 14);
    const others = deals.find((packet) => (packet.fields.tiles as string[]).length === 13);

    expect(dealer).toBeDefined();
    expect(others).toBeDefined();

    expect(replay([withoutSwap(dealer!)]).events.map((event) => event.type)).toEqual([
      'start_kyoku',
      'tsumo',
    ]);
    expect(replay([withoutSwap(others!)]).events.map((event) => event.type)).toEqual([
      'start_kyoku',
    ]);
  });

  it('holds a deal that offers the three-tile swap until the swap arrives', () => {
    const deal = round[0]!;
    const swap = round[1]!;

    expect(deal.name).toBe('ActionNewRound');
    expect(offersSwap(deal)).toBe(true);
    expect(replay([deal]).events).toEqual([]);

    expect(swap.name).toBe('ActionChangeTile');
    // The swap's dora is the round's first indicator, so it rides on
    // `start_kyoku`; a separate `dora` event would report the same tile twice.
    const [startKyoku] = replay([deal, swap]).events;
    expect(startKyoku).toMatchObject({ type: 'start_kyoku', dora_marker: '8s' });
  });

  it('keeps a mid-game win from ending the round', () => {
    const mid = actions.find((packet) => packet.name === 'ActionHuleXueZhanMid')!;
    const end = actions.find((packet) => packet.name === 'ActionHuleXueZhanEnd')!;

    expect(replay([mid]).events.some((event) => event.type === 'end_kyoku')).toBe(false);
    expect(replay([end]).events.at(-1)?.type).toBe('end_kyoku');
  });

  it('carries the payments a win settled', () => {
    for (const packet of actions.filter((each) => each.name.includes('Hule'))) {
      const discard = { name: 'ActionDiscardTile', fields: { seat: 1, tile: '6m' } };
      const [hora] = replay([discard, packet]).events.filter((event) => event.type === 'hora');
      expect(hora).toMatchObject({
        deltas: packet.fields.delta_scores,
        scores: packet.fields.scores,
      });
    }
  });

  it('carries the table after a plain four-player win', () => {
    // a rinshan tsumo, kept here because it is the only plain win in the fixtures
    // and it settles which score array the event must carry.
    const packet = actions.find((each) => each.name === 'ActionHule')!;
    const [hora] = replay([packet]).events;

    expect(hora).toMatchObject({ type: 'hora', deltas: packet.fields.delta_scores });
    expect((hora as { scores: number[] }).scores).toEqual(
      (packet.fields.delta_scores as number[]).map(
        (delta, seat) => (packet.fields.old_scores as number[])[seat]! + delta,
      ),
    );
  });

  it('never loses a tile the table can see', () => {
    const seen = replay(actions).events.filter(
      (event) => event.type === 'dahai' || event.type === 'tsumo',
    );

    for (const event of seen) {
      const pai = (event as { pai: string }).pai;
      expect(pai).not.toBe(UNKNOWN);
      expect(pai).toMatch(/^([1-9][mps]|[ESWNPCF]|5[mps]r)$/);
    }
  });
});
