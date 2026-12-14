import { MAHJONG } from './schema/mahjong.js';

/** A red five and the other fives of its suit form the same meld. */
export function baseTile(tile: string): string {
  return tile.replace(MAHJONG.RED_FIVE_SUFFIX, '');
}

/** All tiles still in hand, including the latest draw. */
export class HandLedger {
  private concealed: string[] = [];

  public get tiles(): readonly string[] {
    return this.concealed;
  }

  public reset(tiles: readonly string[] = []): void {
    this.concealed = [...tiles];
  }

  public draw(tile: string): void {
    this.concealed.push(tile);
  }

  public consume(tiles: readonly string[]): void {
    for (const tile of tiles) this.discard(tile);
  }

  /** Prefer an exact match, then a five of the same suit in the other colour. */
  public discard(tile: string): boolean {
    let index = this.concealed.indexOf(tile);
    if (index < 0) {
      const base = baseTile(tile);
      index = this.concealed.findIndex((held) => baseTile(held) === base);
    }
    if (index < 0) return false;
    this.concealed.splice(index, 1);
    return true;
  }

  /** Picks held copies for a candidate call, red fives first, without spending them. */
  public take(tile: string, count: number): string[] | null {
    const base = baseTile(tile);
    const red = base + MAHJONG.RED_FIVE_SUFFIX;
    const copies: string[] = [];
    for (const held of this.concealed) {
      if (held === red) copies.unshift(held);
      else if (held === base) copies.push(held);
    }
    return copies.length < count ? null : copies.slice(0, count);
  }
}
