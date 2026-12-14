import { describe, expect, it } from 'vitest';

import { HandLedger } from '../../src/shared/hand-ledger.js';

describe('the hand ledger', () => {
  it('does not change the original deal when drawing or calling', () => {
    const deal = ['1m', '1m', '3s'];
    const hand = new HandLedger();
    hand.reset(deal);
    hand.draw('2s');
    hand.consume(['1m', '1m']);
    expect(hand.tiles).toEqual(['3s', '2s']);
    expect(deal).toEqual(['1m', '1m', '3s']);
  });

  it('takes an exact match, so a red five is not spent on a plain one', () => {
    const hand = new HandLedger();
    hand.reset(['5mr', '5m']);

    expect(hand.discard('5m')).toBe(true);
    expect(hand.tiles).toEqual(['5mr']);
  });

  it('falls back to the base name when only the other colour is held', () => {
    const hand = new HandLedger();
    hand.reset(['5m', '1p']);

    expect(hand.discard('5mr')).toBe(true);
    expect(hand.tiles).toEqual(['1p']);
  });

  it('falls back the other way too', () => {
    const hand = new HandLedger();
    hand.reset(['5mr', '1p']);

    expect(hand.discard('5m')).toBe(true);
    expect(hand.tiles).toEqual(['1p']);
  });

  it('leaves the hand alone when the tile is not there', () => {
    const hand = new HandLedger();
    hand.reset(['5m', '1p']);

    expect(hand.discard('7z')).toBe(false);
    expect(hand.tiles).toEqual(['5m', '1p']);
  });

  describe('playing a tile after a draw', () => {
    it('spends the drawn tile when it is the one played', () => {
      const hand = new HandLedger();
      hand.reset(['1m', '2m']);
      hand.draw('9s');

      expect(hand.discard('9s')).toBe(true);
      expect(hand.tiles).toEqual(['1m', '2m']);
    });

    it('spends from the hand after a different draw', () => {
      const hand = new HandLedger();
      hand.reset(['1m', '2m', '3p']);
      hand.draw('9s');

      expect(hand.discard('3p')).toBe(true);
      // The draw joined the hand and the named tile left it.
      expect(hand.tiles).toEqual(['1m', '2m', '9s']);
    });

    it('reports a tile the seat does not hold', () => {
      const hand = new HandLedger();
      hand.reset(['1m', '2m']);
      hand.draw('9s');

      expect(hand.discard('7z')).toBe(false);
    });
  });

  it('spends the red five first when a call asks for copies', () => {
    const hand = new HandLedger();
    hand.reset(['5m', '5mr', '5m']);

    expect(hand.take('5m', 2)).toEqual(['5mr', '5m']);
    // `take` is read-only, so the same choice can be made again before playing.
    expect(hand.take('5m', 2)).toEqual(['5mr', '5m']);
    expect(hand.tiles).toEqual(['5m', '5mr', '5m']);
  });

  it('counts the tile just drawn as held when a call asks for copies', () => {
    const hand = new HandLedger();
    hand.reset(['1m', '2m']);
    hand.draw('9p');

    // A kan is declared on the tile just drawn, so the pool cannot be the
    // concealed hand alone.
    expect(hand.take('9p', 1)).toEqual(['9p']);
    expect(hand.tiles).toEqual(['1m', '2m', '9p']);
  });

  it('still spends the red five first when it was just drawn', () => {
    const hand = new HandLedger();
    hand.reset(['5m', '5m']);
    hand.draw('5mr');

    expect(hand.take('5m', 3)).toEqual(['5mr', '5m', '5m']);
  });

  it('reports a call the hand cannot pay for', () => {
    const hand = new HandLedger();
    hand.reset(['5m', '1p']);

    expect(hand.take('5m', 3)).toBeNull();
  });

  it('includes both red fives when the room supplies two in a suit', () => {
    const hand = new HandLedger();
    hand.reset(['5p', '5pr', '5p']);
    hand.draw('5pr');

    expect(hand.take('5p', 4)).toEqual(['5pr', '5pr', '5p', '5p']);
  });

  it('spends a drawn red five in a closed kan', () => {
    const hand = new HandLedger();
    hand.reset(['5p', '5p', '5p', '1p']);
    hand.draw('5pr');

    hand.consume(['5pr', '5p', '5p', '5p']);

    expect(hand.tiles).toEqual(['1p']);
  });

  it('keeps an unrelated draw when adding a held tile to a pon', () => {
    const hand = new HandLedger();
    hand.reset(['1m', '5pr']);
    hand.draw('9p');

    hand.consume(['5pr']);

    expect(hand.tiles).toEqual(['1m', '9p']);
  });

  it('selects a drawn exact match before spending a plain five from the hand', () => {
    const hand = new HandLedger();
    hand.reset(['5p', '1m']);
    hand.draw('5pr');

    expect(hand.discard('5pr')).toBe(true);
    expect(hand.tiles).toEqual(['5p', '1m']);
  });
});
