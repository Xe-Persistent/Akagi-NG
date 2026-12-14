const SUITS = 'mps';
const HONOURS = 'ESWNPFC';
const LAST = 999;

/** MJAI hand order: suits by rank, red fives before plain fives, then honours. */
export function getPaiSortKey(pai: string): number {
  const isRed = pai.endsWith('r');
  const base = isRed ? pai.slice(0, -1) : pai;
  const suit = base.at(-1) ?? '';
  const suitIndex = SUITS.indexOf(suit);

  if (suitIndex >= 0) {
    const rank = Number.parseInt(base.charAt(0), 10);
    if (Number.isNaN(rank)) return LAST;
    return suitIndex * 100 + rank * 2 + (isRed ? 0 : 1);
  }

  const honour = HONOURS.indexOf(suit);
  return honour >= 0 ? 300 + honour : LAST;
}

export function comparePai(a: string, b: string): number {
  return getPaiSortKey(a) - getPaiSortKey(b);
}
