import { comparePai } from '@akagi-ng/shared/mahjong';

import { createLogger } from '../../logging/index.js';
import { MAHJONG } from '../../shared/schema/mahjong.js';
import { toMjaiTile } from './tile-mapping.js';
import { type ChangeTile, type NewRound, SWAP_OPERATION } from './wire.js';

const logger = createLogger('MajsoulDeal');

/** The fourteenth tile is the draw. Sort only the thirteen concealed tiles. */
export function splitDeal(tiles: readonly string[], seat: number) {
  if (tiles.length !== MAHJONG.TEHAI_SIZE && tiles.length !== MAHJONG.TEHAI_SIZE_WITH_DRAW) {
    throw new Error(`Unexpected tile count in ActionNewRound: ${tiles.length}`);
  }

  const hand = tiles.slice(0, MAHJONG.TEHAI_SIZE).map(toMjaiTile).sort(comparePai);
  const draw = tiles[MAHJONG.TEHAI_SIZE];
  const tehais = Array.from({ length: MAHJONG.SEATS_4P }, (_, index) =>
    index === seat ? hand : Array<string>(MAHJONG.TEHAI_SIZE).fill(MAHJONG.UNKNOWN_TILE),
  );
  return { tehais, draw: draw === undefined ? null : toMjaiTile(draw) };
}

/** The offered operation determines whether the opening hand is final. */
export function offersSwap(deal: NewRound): boolean {
  return deal.operation?.operationList.some(({ type }) => type === SWAP_OPERATION) ?? false;
}

/** A swap replaces only the tiles and indicators of the original deal. */
export function completeSwap(deal: NewRound, change: ChangeTile): NewRound {
  const { inTiles, outTiles, doras } = change;
  const { hand, missing } = applySwap(deal.tiles, outTiles, inTiles);
  if (missing.length > 0) {
    logger.warn(`Swapped-out tiles missing from the deal: ${missing.join(', ')}`);
  }
  logger.debug(`Swap: out ${outTiles.join('+')}, in ${inTiles.join('+')}`);

  return { ...deal, tiles: withDrawLast(hand, deal.tiles, inTiles), doras };
}

/**
 * Applies the swap to a dealt hand: the tiles that left are removed, the ones that
 * arrived are added. The payload only names what moved, and a hand can hold the
 * same tile twice, so tiles are removed one occurrence at a time.
 */
export function applySwap(
  tiles: string[],
  out: string[],
  incoming: string[],
): { hand: string[]; missing: string[] } {
  const hand = [...tiles];
  const missing: string[] = [];

  for (const tile of out) {
    const index = hand.indexOf(tile);
    if (index >= 0) hand.splice(index, 1);
    else missing.push(tile);
  }

  return { hand: [...hand, ...incoming], missing };
}

/**
 * Moves the tile the player is holding into the last position of a fourteen-tile
 * hand.
 *
 * The deal's own fourteenth tile is preferred, because that is the tile the
 * server said was drawn. If the swap took it away, the first tile the swap
 * brought in stands in for it. Which copy is chosen only changes the plane the
 * observation reports as "just drawn": the hand's size and multiset are exact
 * either way, and `tsumogiri` always comes from the server's `moqie` flag.
 */
function withDrawLast(hand: string[], dealt: string[], incoming: string[]): string[] {
  if (hand.length !== MAHJONG.TEHAI_SIZE_WITH_DRAW) return hand;

  const candidates = [dealt[MAHJONG.TEHAI_SIZE], ...incoming];
  for (const tile of candidates) {
    if (tile === undefined) continue;
    const index = hand.indexOf(tile);
    if (index < 0) continue;

    hand.splice(index, 1);
    hand.push(tile);
    break;
  }

  return hand;
}
