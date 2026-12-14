import { comparePai } from '@akagi-ng/shared/mahjong';

/** One tile of a call, as the HUD draws it. */
export interface MeldSlot {
  tile: string;
  /** Turned face-down: a closed kan exposes only its middle pair. */
  isBack: boolean;
}

export function meldSlots(action: string, consumed: string[]): MeldSlot[] {
  const sorted = consumed.toSorted(comparePai);
  const closed = action === 'kan' && sorted.length === 4;
  if (closed && sorted[0]?.endsWith('r')) {
    [sorted[0], sorted[2]] = [sorted[2]!, sorted[0]];
  }
  return sorted.map((tile, index) => ({ tile, isBack: closed && (index === 0 || index === 3) }));
}
