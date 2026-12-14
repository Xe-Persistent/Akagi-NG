import { describe, expect, it } from 'vitest';

import { comparePai, getPaiSortKey } from '../src/mahjong.js';

const ORDER = [
  '1m 2m 3m 4m 5mr 5m 6m 7m 8m 9m',
  '1p 2p 3p 4p 5pr 5p 6p 7p 8p 9p',
  '1s 2s 3s 4s 5sr 5s 6s 7s 8s 9s',
  'E S W N P F C',
].flatMap((row) => row.split(' '));

describe('MJAI tile order', () => {
  it('orders every pair by suit and rank, followed by winds and dragons', () => {
    for (const [i, a] of ORDER.entries()) {
      for (const [j, b] of ORDER.entries()) {
        expect(Math.sign(comparePai(a, b)), `${a} vs ${b}`).toBe(Math.sign(i - j));
      }
    }
  });

  it.each(['m', 'p', 's'])('puts a red five before its plain copies in %s', (suit) => {
    const five = `5${suit}`;
    const red = `${five}r`;
    expect([five, red, five].sort(comparePai)).toEqual([red, five, five]);
  });

  it.each(['?', '', 'zz', '??'])('sorts an unknown tile "%s" after all known tiles', (tile) => {
    expect(getPaiSortKey(tile)).toBeGreaterThan(getPaiSortKey('C'));
    expect([tile, 'C', '1m'].sort(comparePai)).toEqual(['1m', 'C', tile]);
  });

  it('preserves the relative order of unknown tiles in a mixed hand', () => {
    const hand = ['?', 'C', '9s', '5sr', '5s', '1p', 'zz', '4m', '5mr', '5m', '1m', 'E'];
    expect(hand.sort(comparePai)).toEqual([
      '1m',
      '4m',
      '5mr',
      '5m',
      '1p',
      '5sr',
      '5s',
      '9s',
      'E',
      'C',
      '?',
      'zz',
    ]);
  });
});
