const SUITS = 'mps';
const HONOURS = 'ESWNPFC'; // east, south, west, north, white, green, red

/** A code the protocol does not define sorts last. */
const LAST = 999;

/**
 * Sort weight of a tile, in the same order the main process uses
 * (`getPaiSortKey`): each suit by rank with the red five just before the plain
 * one, then the honours.
 */
const getTileSortKey = (tile: string): number => {
  const isRed = tile.endsWith('r');
  const base = isRed ? tile.slice(0, -1) : tile;
  const suit = base.at(-1) ?? '';
  const suitIndex = SUITS.indexOf(suit);

  if (suitIndex >= 0) {
    const rank = Number.parseInt(base.charAt(0), 10);
    if (Number.isNaN(rank)) return LAST;
    return suitIndex * 100 + rank * 2 + (isRed ? 0 : 1);
  }

  const honour = HONOURS.indexOf(suit);
  return honour >= 0 ? 300 + honour : LAST;
};

export const sortTiles = (tiles: string[]): string[] => {
  return [...tiles].sort((a, b) => getTileSortKey(a) - getTileSortKey(b));
};

/** One tile of a call, as the HUD draws it. */
export interface MeldSlot {
  tile: string;
  /** Turned face-down: a closed kan exposes only its middle pair. */
  isBack: boolean;
}

export function meldSlots(action: string, consumed: string[]): MeldSlot[] {
  const sorted = sortTiles(consumed);
  const closed = action === 'kan' && sorted.length === 4;
  if (closed && sorted[0]?.endsWith('r')) {
    [sorted[0], sorted[2]] = [sorted[2]!, sorted[0]];
  }
  return sorted.map((tile, index) => ({ tile, isBack: closed && (index === 0 || index === 3) }));
}
