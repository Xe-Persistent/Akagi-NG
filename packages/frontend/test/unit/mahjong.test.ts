import { describe, expect, it } from 'vitest';

import { meldSlots } from '@/lib/mahjong';

describe('the tiles of a call', () => {
  it('puts the red five third from the left in a closed kan', () => {
    expect(meldSlots('kan', ['5s', '5sr', '5s', '5s'])).toEqual([
      { tile: '5s', isBack: true },
      { tile: '5s', isBack: false },
      { tile: '5sr', isBack: false },
      { tile: '5s', isBack: true },
    ]);
  });

  it('keeps the red five among the two tiles left face-up', () => {
    const slots = meldSlots('kan', ['5s', '5s', '5s', '5sr']);

    expect(slots[2]).toEqual({ tile: '5sr', isBack: false });
    expect(slots.filter((slot) => !slot.isBack).map((slot) => slot.tile)).toEqual(['5s', '5sr']);
  });

  it('puts the red five third from the left whichever order it arrives in', () => {
    expect(meldSlots('kan', ['5sr', '5s', '5s', '5s'])).toEqual(
      meldSlots('kan', ['5s', '5s', '5sr', '5s']),
    );
  });

  it('keeps both red fives face-up in a closed kan', () => {
    const tiles = ['5p', '5pr', '5p', '5pr'];
    expect(meldSlots('kan', tiles)).toEqual([
      { tile: '5p', isBack: true },
      { tile: '5pr', isBack: false },
      { tile: '5pr', isBack: false },
      { tile: '5p', isBack: true },
    ]);
    expect(tiles).toEqual(['5p', '5pr', '5p', '5pr']);
  });

  it('keeps a closed kan without a red five in sorted order', () => {
    expect(meldSlots('kan', ['3p', '1p', '3p', '2p'])).toEqual([
      { tile: '1p', isBack: true },
      { tile: '2p', isBack: false },
      { tile: '3p', isBack: false },
      { tile: '3p', isBack: true },
    ]);
  });

  it('leaves an open kan face-up, the red five first', () => {
    expect(meldSlots('kan', ['5s', '5s', '5sr'])).toEqual([
      { tile: '5sr', isBack: false },
      { tile: '5s', isBack: false },
      { tile: '5s', isBack: false },
    ]);
  });

  it('leaves a pon face-up, the red five first', () => {
    expect(meldSlots('pon', ['5s', '5sr'])).toEqual([
      { tile: '5sr', isBack: false },
      { tile: '5s', isBack: false },
    ]);
  });

  it('sorts a chi face-up without changing the original meld', () => {
    const tiles = ['5s', '4s'];
    expect(meldSlots('chi', tiles).map((slot) => slot.tile)).toEqual(['4s', '5s']);
    expect(tiles).toEqual(['5s', '4s']);
  });
});
