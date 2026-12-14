import { describe, expect, it } from 'vitest';

import { toMjaiTile } from '../../src/protocol/majsoul/tile-mapping.js';

describe('Majsoul tile codes', () => {
  it('keeps the suits as they are', () => {
    for (const suit of ['m', 'p', 's']) {
      for (let rank = 1; rank <= 9; rank++) {
        const tile = `${rank}${suit}`;
        expect(toMjaiTile(tile)).toBe(tile);
      }
    }
  });

  it('turns the zero code into the red five', () => {
    expect(toMjaiTile('0m')).toBe('5mr');
    expect(toMjaiTile('0p')).toBe('5pr');
    expect(toMjaiTile('0s')).toBe('5sr');
  });

  it('turns honours into mjai letters', () => {
    expect(['1z', '2z', '3z', '4z', '5z', '6z', '7z'].map(toMjaiTile)).toEqual([
      'E',
      'S',
      'W',
      'N',
      'P',
      'F',
      'C',
    ]);
  });

  it('refuses a code the protocol does not define', () => {
    expect(() => toMjaiTile('zz')).toThrow(/Unknown Majsoul tile code/);
    expect(() => toMjaiTile('8z')).toThrow();
  });
});
