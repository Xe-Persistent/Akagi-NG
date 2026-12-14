import { createLogger } from '../../logging/index.js';
import type { RoomRules } from '../../protocol/room-rules.js';
import { baseTile, HandLedger } from '../../shared/hand-ledger.js';
import { MAHJONG, MELD_TILE_COUNTS } from '../../shared/schema/mahjong.js';
import type { MJAIEvent } from '../../shared/schema/mjai.js';
import type { EngineAction } from './recommendation-mapper.js';

const logger = createLogger('RoundState');

type DecisionEvent = Extract<
  MJAIEvent,
  { type: 'tsumo' | 'dahai' | 'ankan' | 'kakan' | 'kita' | 'chi' | 'pon' }
>;

const CHI_OFFSETS = { chi_low: [1, 2], chi_mid: [-1, 1], chi_high: [-2, -1] } as const;

/** Reconstructs the tiles and target behind the online model's coarse action labels. */
export class RoundState {
  private readonly hand = new HandLedger();
  /** Only pons can be upgraded to an added kan. */
  private readonly pons = new Set<string>();
  private wonThisRound = false;
  private window: DecisionEvent | null = null;

  public canDecide(rules: RoomRules): boolean {
    if (this.wonThisRound || !this.window) return false;
    return this.window.type !== 'ankan' || rules.canRobClosedKan;
  }

  private get winEvent() {
    const event = this.window;
    return event?.type === 'chi' || event?.type === 'pon' ? null : event;
  }

  public get lastDrawn(): string | null {
    return this.window?.type === 'tsumo' ? this.window.pai : null;
  }

  /** The tile a ron would claim, including a robbed kan or north. */
  public get lastDiscard(): string | null {
    const event = this.winEvent;
    if (!event || event.type === 'tsumo') return null;
    return event.type === 'ankan' ? (event.consumed[0] ?? null) : event.pai;
  }

  /** A tsumo targets our seat. A ron targets the player who revealed the tile. */
  public winTarget(): number | null {
    return this.winEvent?.actor ?? null;
  }

  public reset(tiles: readonly string[] = []): void {
    this.hand.reset(tiles);
    this.pons.clear();
    this.wonThisRound = false;
    this.window = null;
  }

  public update(event: MJAIEvent, seat: number): MJAIEvent {
    // A dora reveal can trail the same action that opened the decision.
    if (event.type === 'dora') return event;
    if (event.type === 'start_game') {
      this.reset();
      return event;
    }
    this.window = null;
    if (seat < 0) return event;

    if ('actor' in event && event.actor !== seat) {
      switch (event.type) {
        case 'dahai':
        case 'ankan':
        case 'kakan':
        case 'kita':
          this.window = event;
      }
      return event;
    }

    switch (event.type) {
      case 'start_kyoku':
        this.reset(event.tehais[seat]?.filter((tile) => tile !== MAHJONG.UNKNOWN_TILE));
        break;
      case 'tsumo':
        this.hand.draw(event.pai);
        this.window = event;
        break;
      case 'dahai':
      case 'kita':
        if (!this.hand.discard(event.pai)) {
          logger.warn(
            `Tile ${event.pai} not found in hand on ${event.type}: ${this.hand.tiles.join(' ')}`,
          );
        }
        break;
      case 'ankan': {
        const [tile] = event.consumed;
        const consumed = tile?.startsWith('5')
          ? this.hand.take(tile, MELD_TILE_COUNTS.ankan)
          : null;
        const kan = consumed ? { ...event, consumed } : event;
        this.hand.consume(kan.consumed);
        return kan;
      }
      case 'chi':
      case 'pon':
      case 'daiminkan':
        this.hand.consume(event.consumed);
        if (event.type === 'pon') this.pons.add(baseTile(event.pai));
        if (event.type !== 'daiminkan') this.window = event;
        break;
      case 'kakan':
        // The three consumed tiles are already on the table.
        this.hand.consume([event.pai]);
        this.pons.delete(baseTile(event.pai));
        break;
      case 'hora':
        this.wonThisRound = true;
    }
    return event;
  }

  /** Only a discard can be called. A closed or added kan needs our own draw. */
  public resolveCall(label: string): EngineAction[] {
    if (this.window?.type === 'tsumo' && label === 'kan') return this.kanActions();
    if (this.window?.type !== 'dahai') return [];

    const { pai } = this.window;
    switch (label) {
      case 'pon':
      case 'kan': {
        const type = label === 'pon' ? 'pon' : 'daiminkan';
        const consumed = this.hand.take(pai, MELD_TILE_COUNTS[type]);
        return consumed ? [{ type, pai, consumed }] : [];
      }
      case 'chi_low':
      case 'chi_mid':
      case 'chi_high': {
        const suit = pai[1];
        if (!suit) return [];
        const rank = Number(pai[0]);
        const consumed: string[] = [];
        for (const offset of CHI_OFFSETS[label]) {
          const tile = this.hand.take(`${rank + offset}${suit}`, 1)?.[0];
          if (!tile) return [];
          consumed.push(tile);
        }
        return [{ type: 'chi', pai, consumed }];
      }
      default:
        return [];
    }
  }

  private kanActions(): EngineAction[] {
    const actions: EngineAction[] = [];
    for (const tile of new Set(this.hand.tiles.map(baseTile))) {
      const four = this.hand.take(tile, MELD_TILE_COUNTS.ankan);
      if (four) actions.push({ type: 'ankan', consumed: four });
    }

    for (const tile of this.pons) {
      const added = this.hand.take(tile, 1)?.[0];
      if (added) actions.push({ type: 'kakan', pai: added, consumed: [added] });
    }

    return actions;
  }
}
