import { describe, expect, it } from 'vitest';

import { applySwap, completeSwap, offersSwap, splitDeal } from '../../src/protocol/majsoul/deal.js';
import { comparePai, toMjaiTile } from '../../src/protocol/majsoul/tile-mapping.js';
import type { NewRound } from '../../src/protocol/majsoul/wire.js';

/** `OptionalOperation.type` 12: the three-tile swap a blood battle deals into. */
const SWAP = { operationList: [{ type: 12 }] };
const DISCARD = { operationList: [{ type: 1 }] };

/** A dealer's fourteen dealt tiles, the drawn one last. */
const DEAL = ['9m', '1m', '3m', '5m', '6m', '7m', '1p', '1p', '5p', '9p', '1z', '1z', '2z', '4s'];

const round = (overrides: Partial<NewRound> = {}): NewRound => ({
  chang: 0,
  ju: 0,
  ben: 0,
  liqibang: 0,
  tiles: DEAL,
  scores: [25000, 25000, 25000, 25000],
  doras: [],
  operation: null,
  ...overrides,
});

describe('splitting the opening hand', () => {
  it('separates the draw before sorting and masks every other seat', () => {
    const { tehais, draw } = splitDeal(DEAL, 2);
    const hidden = Array<string>(13).fill('?');
    const sorted = DEAL.slice(0, 13).map(toMjaiTile).sort(comparePai);
    expect(tehais).toEqual([hidden, hidden, sorted, hidden]);
    expect(draw).toBe('4s');
  });

  it('keeps the other copy when the fourteenth tile is a duplicate', () => {
    const { tehais, draw } = splitDeal([...DEAL.slice(0, 13), '5p'], 0);
    expect(tehais[0]?.filter((tile) => tile === '5p')).toEqual(['5p']);
    expect(draw).toBe('5p');
  });

  it('does not manufacture a draw from thirteen tiles', () => {
    const { tehais, draw } = splitDeal(DEAL.slice(0, 13), 1);
    expect(tehais[1]).toHaveLength(13);
    expect(draw).toBeNull();
  });

  it.each([12, 15])('rejects %i opening tiles', (count) => {
    expect(() => splitDeal(Array<string>(count).fill('1m'), 0)).toThrow('Unexpected tile count');
  });
});

describe('planning a deal', () => {
  it('holds the deal only when the table offers a swap', () => {
    expect(offersSwap(round({ operation: SWAP }))).toBe(true);
    expect(offersSwap(round({ operation: DISCARD }))).toBe(false);
    expect(offersSwap(round({ operation: { operationList: [] } }))).toBe(false);
    expect(offersSwap(round())).toBe(false);
  });
});

describe('completing a deal with its swap', () => {
  /** A deal already reduced to thirteen tiles, as the swap reports it. */
  const HELD = round({ tiles: DEAL.slice(0, 13), operation: SWAP });

  it('removes what left and adds what arrived', () => {
    const plan = completeSwap(HELD, {
      outTiles: ['1m', '2z'],
      inTiles: ['9s', 'C'],
      doras: ['8s'],
    });

    expect(plan.tiles).toHaveLength(13);
    expect(plan.tiles).not.toContain('1m');
    expect(plan.tiles).toContain('9s');
    expect(plan.tiles).toContain('C');
    expect(plan.doras).toEqual(['8s']);
  });

  it('keeps the size when a tile is swapped out and back in', () => {
    // A capture does exactly this: a tile appears in both lists.
    const plan = completeSwap(HELD, { outTiles: ['1m', '1z'], inTiles: ['1z', '9s'], doras: [] });

    expect(plan.tiles).toHaveLength(13);
    expect(plan.tiles).toContain('1z');
    expect(plan.tiles).toContain('9s');
  });

  it('puts the drawn tile last when the swap leaves it in the hand', () => {
    const dealer = round({ operation: SWAP });
    const plan = completeSwap(dealer, { outTiles: ['1m'], inTiles: ['9s'], doras: [] });

    expect(plan.tiles).toHaveLength(14);
    expect(plan.tiles.at(-1)).toBe(DEAL[13]);
  });

  it('picks another last tile when the swap took the drawn one away', () => {
    // the dealer's fourteenth tile was swapped out, so "the last one is the draw" no longer holds.
    const dealer = round({ operation: SWAP });
    const plan = completeSwap(dealer, { outTiles: [DEAL[13]!], inTiles: ['7z'], doras: [] });

    expect(plan.tiles).toHaveLength(14);
    expect(plan.tiles.at(-1)).toBe('7z');
    expect([...plan.tiles].sort()).toEqual(
      [...DEAL.filter((tile) => tile !== DEAL[13]), '7z'].sort(),
    );
  });
});

describe('applying the opening swap', () => {
  const hand = ['1m', '2m', '3m', '5m', '5m', '7p', '8p', '9p', '1s', '2s', '3s', 'E', 'E'];

  it('removes what left and adds what arrived', () => {
    const { hand: after, missing } = applySwap(hand, ['1m', 'E'], ['9s', 'C']);

    expect(missing).toEqual([]);
    expect(after).toHaveLength(13);
    expect(after).not.toContain('1m');
    // Only one of the two east winds leaves.
    expect(after.filter((tile) => tile === 'E')).toHaveLength(1);
    expect(after).toContain('9s');
    expect(after).toContain('C');
  });

  it('takes one occurrence at a time when the hand holds a pair', () => {
    const { hand: after } = applySwap(hand, ['5m'], ['5pr']);

    expect(after.filter((tile) => tile === '5m')).toHaveLength(1);
    expect(after).toContain('5pr');
  });

  it('reports a tile that was not in the hand and leaves the rest alone', () => {
    const { hand: after, missing } = applySwap(hand, ['7z', '2m'], ['5s']);

    expect(missing).toEqual(['7z']);
    expect(after).not.toContain('2m');
    expect(after).toContain('5s');
    // One tile out, one tile in: the hand keeps its size.
    expect(after).toHaveLength(13);
  });

  it('does not mutate the dealt hand', () => {
    const before = [...hand];
    applySwap(hand, ['1m'], ['9s']);

    expect(hand).toEqual(before);
  });
});
