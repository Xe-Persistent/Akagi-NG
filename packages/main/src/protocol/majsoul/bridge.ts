import { createLogger } from '../../logging/index.js';
import { errorMessage } from '../../shared/errors.js';
import { baseTile } from '../../shared/hand-ledger.js';
import { MAHJONG, MELD_TILE_COUNTS } from '../../shared/schema/mahjong.js';
import type { MJAIEvent } from '../../shared/schema/mjai.js';
import { BaseBridge, type BridgeOutput } from '../base-bridge.js';
import { STANDARD_RULES } from '../room-rules.js';
import { completeSwap, offersSwap, splitDeal } from './deal.js';
import { type LiqiMessage, LiqiProto, MsgType } from './liqi.js';
import { roomRulesFrom } from './rules.js';
import { toMjaiTile } from './tile-mapping.js';
import {
  type ActionPayloads,
  type AuthGameResponse,
  type GameRestore,
  MAJSOUL_METHODS,
  type NewRound,
  OperationAnGangAddGang,
  OperationChiPengGang,
  type TableAction,
  type WinSettlement,
} from './wire.js';

const logger = createLogger('MajsoulBridge');

const LIUJU_THREE_RONS = 5;
const LIUJU_REASONS: Record<number, string> = {
  1: 'kyushu_kyuhai',
  2: 'sufuurenta',
  3: 'suukansansen',
  4: 'suucha_riichi',
  [LIUJU_THREE_RONS]: 'sanchaho',
};

/** A ron and a pending riichi both refer to the immediately preceding reveal. */
type Reveal = { seat: number; kind: 'discard' | 'riichi' | 'kan' | 'kita' };

export class MajsoulBridge extends BaseBridge {
  public readonly liqiProto = new LiqiProto();
  private accountId = 0;
  private seat = 0;
  private rules = STANDARD_RULES;
  private ended = false;
  private heldDeal: NewRound | null = null;
  private reveal: Reveal | null = null;
  private doraCount = 0;

  public get gameEnded(): boolean {
    return this.ended;
  }

  public reset() {
    this.accountId = 0;
    this.seat = 0;
    this.rules = STANDARD_RULES;
    this.ended = false;
    this.heldDeal = null;
    this.reveal = null;
    this.doraCount = 0;
  }

  public parse(content: Buffer, source?: string): BridgeOutput {
    const parsed = this.liqiProto.parse(content);
    if (parsed.kind === 'skipped') return { events: [] };
    if (parsed.kind === 'failed') return { events: [], parseFailed: true };

    const { message } = parsed;
    if (message.method !== MAJSOUL_METHODS.heartbeat) {
      const tag = source ? `[${source}] ` : '';
      logger.debug(`${tag}${message.method} ${MsgType[message.type]}`, message.data);
    }

    try {
      return this.parseLiqi(message);
    } catch (error) {
      logger.error(`Error parsing Majsoul message: ${errorMessage(error)}`);
      return { events: [], parseFailed: true };
    }
  }

  private parseLiqi({ method, type, data }: LiqiMessage): BridgeOutput {
    switch (method) {
      case MAJSOUL_METHODS.syncGame:
      case MAJSOUL_METHODS.enterGame:
        if (type === MsgType.Res) return this.replayRestore(data.gameRestore as GameRestore | null);
        break;
      case MAJSOUL_METHODS.authGame:
        if (type === MsgType.Req) {
          this.reset();
          this.accountId = data.accountId as number;
        } else if (type === MsgType.Res) {
          return this.openGame(data as AuthGameResponse);
        }
        break;
      case MAJSOUL_METHODS.actionPrototype:
        return { events: this.handleAction(data as TableAction) };
      case MAJSOUL_METHODS.gameEndResult:
      case MAJSOUL_METHODS.gameTerminate:
        this.ended = true;
        return { events: [this.makeEndGame()] };
    }
    return { events: [] };
  }

  private openGame({ gameConfig, players, seatList }: AuthGameResponse): BridgeOutput {
    const seat = seatList.indexOf(this.accountId);
    if (
      seat < 0 ||
      (seatList.length !== MAHJONG.SEATS_3P && seatList.length !== MAHJONG.SEATS_4P)
    ) {
      throw new Error('authGame did not identify a playable seat');
    }
    const rules = roomRulesFrom(gameConfig, seatList.length);
    this.rules = rules;
    this.seat = seat;
    const names = seatList.map(
      (id, index) =>
        players.find((player) => player.accountId === id)?.nickname || `Player${index}`,
    );
    return { events: [this.makeStartGame(names, seatList.length)], session: { seat, rules } };
  }

  private replayRestore(restore: GameRestore | null): BridgeOutput {
    // authGame has already selected the model and the seat count. A partial
    // snapshot must not change either while we replay the hand.
    if (!restore?.actions.length) return { events: [] };
    const events: MJAIEvent[] = [];
    let historyLength = 0;
    for (const record of restore.actions) {
      // Even an unreadable or silent action supersedes earlier decisions.
      historyLength = events.length;
      try {
        const action = this.liqiProto.decodeAction(record, false);
        if (action) events.push(...this.handleAction(action));
        else this.reveal = null;
      } catch (error) {
        this.reveal = null;
        // Without the opening hand, replay would append to the previous kyoku.
        if (record.name === 'ActionNewRound' || record.name === 'ActionChangeTile') throw error;
        logger.warn(
          `Failed to replay ${record.name} at step ${record.step}: ${errorMessage(error)}`,
        );
      }
    }
    return { events, historyLength };
  }

  private handleAction(action: TableAction): MJAIEvent[] {
    const previous = this.reveal;
    this.reveal = null;
    const { name, data } = action;
    const events: MJAIEvent[] = [];

    // A full restore replays the original deal. Do not settle a declaration
    // left over from the disconnected game against the new hand.
    if (name === 'ActionNewRound') {
      this.heldDeal = offersSwap(data) ? data : null;
      return this.heldDeal ? [] : this.openRound(data);
    }
    if (name === 'ActionMJStart') return [];

    if (previous?.kind === 'riichi' && this.acceptsRiichi(action, previous.seat)) {
      events.push(this.makeReachAccepted(previous.seat));
    }

    switch (name) {
      case 'ActionChangeTile': {
        const deal = this.heldDeal;
        this.heldDeal = null;
        if (deal) events.push(...this.openRound(completeSwap(deal, data)));
        return events;
      }
      case 'ActionDealTile': {
        const pai = data.tile ? toMjaiTile(data.tile) : MAHJONG.UNKNOWN_TILE;
        this.appendDoras(data.doras, events);
        events.push(this.makeTsumo(data.seat, pai));
        return events;
      }
      case 'ActionDiscardTile': {
        const pai = toMjaiTile(data.tile);
        const riichi = data.isLiqi || data.isWliqi;
        this.appendDoras(data.doras, events);
        if (riichi) events.push(this.makeReach(data.seat));
        events.push(this.makeDahai(data.seat, pai, data.moqie));
        this.reveal = { seat: data.seat, kind: riichi ? 'riichi' : 'discard' };
        return events;
      }
      case 'ActionChiPengGang':
        events.push(this.openMeld(data));
        break;
      case 'ActionAnGangAddGang':
        events.push(this.declareKan(data));
        this.reveal = { seat: data.seat, kind: 'kan' };
        break;
      case 'ActionBaBei':
        events.push(this.makeNukidora(data.seat));
        this.reveal = { seat: data.seat, kind: 'kita' };
        break;
      case 'ActionHule':
      case 'ActionHuleXueZhanMid':
      case 'ActionHuleXueZhanEnd':
        this.heldDeal = null;
        events.push(...this.wins(data, previous));
        // Only the current wins count. The end action repeats older wins in hulesHistory.
        if (name !== 'ActionHuleXueZhanMid') return [...events, this.makeEndKyoku()];
        break;
      case 'ActionNoTile':
        this.heldDeal = null;
        return [...events, this.exhaustiveDraw(data), this.makeEndKyoku()];
      case 'ActionLiuJu': {
        this.heldDeal = null;
        const reason = LIUJU_REASONS[data.type];
        if (!reason) logger.warn(`Unknown ActionLiuJu type ${data.type}`);
        return [...events, this.makeRyukyoku([], [], [], reason), this.makeEndKyoku()];
      }
      default:
        logger.debug('Unhandled ActionPrototype:', name);
        return events;
    }

    if ('doras' in data) this.appendDoras(data.doras, events);
    return events;
  }

  private acceptsRiichi(action: TableAction, declarer: number): boolean {
    if (action.name === 'ActionLiuJu') {
      if (action.data.type !== LIUJU_THREE_RONS) return true;
      const { liqi } = action.data;
      return this.rules.riichiSurvivesRon && liqi?.seat === declarer && !liqi.failed;
    }
    if (!('hules' in action.data) || !action.data.hules.some((win) => !win.zimo)) return true;
    if (!this.rules.riichiSurvivesRon) return false;

    if (action.name === 'ActionHuleXueZhanMid' && action.data.liqi) {
      const { seat, failed } = action.data.liqi;
      return seat === declarer && !failed;
    }

    // A balance of 0..999 can already include the deposit. Keeping the riichi
    // avoids recommending an illegal discard when the server omits liqi.
    const balance = action.data.scores[declarer];
    return balance !== undefined && balance >= 0;
  }

  private wins(
    { hules, scores, deltaScores }: WinSettlement,
    previous: Reveal | null,
  ): MJAIEvent[] {
    const events: MJAIEvent[] = [];
    for (const { seat, huTile, zimo } of hules) {
      // Majsoul may flag a ron on an extracted North as a self-draw.
      const robbedNorth = previous?.kind === 'kita' && previous.seat !== seat;
      const target = zimo && !robbedNorth ? seat : previous?.seat;
      if (target === undefined || (!zimo && target === seat)) {
        logger.warn(`Skipping a ron by seat ${seat} without a valid target`);
        continue;
      }
      events.push(this.makeHora(seat, target, toMjaiTile(huTile), scores, deltaScores));
    }
    return events;
  }

  private exhaustiveDraw({ players, scores, liujumanguan }: ActionPayloads['ActionNoTile']) {
    const { oldScores, deltaScores } = scores[0] ?? { oldScores: [], deltaScores: [] };
    const after = oldScores.map((value, seat) => value + (deltaScores[seat] ?? 0));
    const tenpais = players.map(({ tingpai, alreadyHule }) => tingpai && !alreadyHule);
    const reason = liujumanguan ? 'nagashimangan' : 'exhaustive_draw';
    return this.makeRyukyoku(after, deltaScores, tenpais, reason);
  }

  private openRound({ tiles, chang, ju, ben, liqibang, scores, doras }: NewRound): MJAIEvent[] {
    const bakaze = MAHJONG.ROUND_WIND_TILES[chang];
    if (!bakaze) throw new Error(`Unknown round wind: ${chang}`);
    const seats = this.rules.is3p ? MAHJONG.SEATS_3P : MAHJONG.SEATS_4P;
    if (ju >= seats || scores.length < seats || scores.length > MAHJONG.SEATS_4P) {
      throw new Error(`Invalid dealer or scores for a ${seats}-player table`);
    }
    const marker = doras[0] === undefined ? MAHJONG.UNKNOWN_TILE : toMjaiTile(doras[0]);
    const { tehais, draw } = splitDeal(tiles, this.seat);

    const events: MJAIEvent[] = [
      this.makeStartKyoku(
        bakaze,
        ju + 1,
        ben,
        liqibang,
        ju,
        marker,
        scores.length === MAHJONG.SEATS_3P ? [...scores, 0] : scores,
        tehais,
      ),
    ];
    this.doraCount = marker === MAHJONG.UNKNOWN_TILE ? 0 : 1;
    this.appendDoras(doras, events);
    if (draw) events.push(this.makeTsumo(this.seat, draw));
    return events;
  }

  private appendDoras(doras: string[], events: MJAIEvent[]) {
    if (doras.length <= this.doraCount) return;
    for (const tile of doras.slice(this.doraCount)) events.push(this.makeDora(toMjaiTile(tile)));
    this.doraCount = doras.length;
  }

  private openMeld({ seat, type, tiles, froms }: ActionPayloads['ActionChiPengGang']) {
    const kind = OPEN_MELDS[type];
    if (!kind) throw new Error(`Unknown ActionChiPengGang type ${type}`);

    // Each tile has a source and exactly one comes from the discarder.
    const index = froms.findIndex((source) => source !== seat);
    const target = froms[index];
    const pai = tiles[index];
    if (
      target === undefined ||
      pai === undefined ||
      tiles.length !== froms.length ||
      froms.length !== MELD_TILE_COUNTS[kind] + 1 ||
      froms.some((source, i) => i !== index && source !== seat)
    ) {
      throw new Error(`Invalid ${kind} sources or tiles`);
    }

    const consumed = tiles.filter((_, i) => i !== index).map(toMjaiTile);
    const claimed = toMjaiTile(pai);
    switch (kind) {
      case 'chi':
        return this.makeChi(seat, target, claimed, consumed);
      case 'pon':
        return this.makePon(seat, target, claimed, consumed);
      case 'daiminkan':
        return this.makeDaiminkan(seat, target, claimed, consumed);
    }
  }

  private declareKan({ seat, tiles, type }: ActionPayloads['ActionAnGangAddGang']) {
    const pai = toMjaiTile(tiles);
    switch (type) {
      case OperationAnGangAddGang.AnGang:
        return this.makeAnkan(seat, this.buildKanTiles(pai, 'closed'));
      case OperationAnGangAddGang.AddGang:
        return this.makeKakan(seat, pai, this.buildKanTiles(pai, 'added'));
      default:
        throw new Error(`Unknown ActionAnGangAddGang type ${type}`);
    }
  }

  // An added kan reports the original pon as consumed. The red five belongs
  // there unless it is the tile being added now.
  private buildKanTiles(pai: string, kind: 'closed' | 'added'): string[] {
    const count = kind === 'closed' ? MELD_TILE_COUNTS.ankan : MELD_TILE_COUNTS.kakan;
    const consumed = Array<string>(count).fill(baseTile(pai));
    if (pai.startsWith('5') && (kind === 'closed' || !pai.endsWith(MAHJONG.RED_FIVE_SUFFIX))) {
      consumed[0] += MAHJONG.RED_FIVE_SUFFIX;
    }
    return consumed;
  }
}

const OPEN_MELDS: Record<number, 'chi' | 'pon' | 'daiminkan'> = {
  [OperationChiPengGang.Chi]: 'chi',
  [OperationChiPengGang.Peng]: 'pon',
  [OperationChiPengGang.Gang]: 'daiminkan',
};
