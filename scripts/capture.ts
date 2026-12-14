import type {
  ActionPayloads,
  ChangeTile,
  NewRound,
  WinSettlement,
} from '../packages/main/src/protocol/majsoul/wire.js';
import { isRecord } from '../packages/main/src/shared/utils.ts';

const DECODED = /^(\S+ \S+) \| DEBUG \| \S+ \| \[(CDP|MITM)\] (\.\S+) (?:Notify|Req|Res) (\{.*)$/;
const UNHANDLED = /Unhandled ActionPrototype: (\S+)/;

type Win = WinSettlement['hules'][number] & { count: number; fu: number };
type Draw = ActionPayloads['ActionNoTile'] & { gameend: boolean };
type Settlement = Omit<WinSettlement, 'hules'> & { hules: Win[] };

export type CapturedAction =
  | { name: 'ActionNewRound'; data: NewRound & { dora?: string } }
  | { name: 'ActionChangeTile'; data: ChangeTile }
  | { name: 'ActionDiscardTile'; data: ActionPayloads['ActionDiscardTile'] }
  | { name: 'ActionHuleXueZhanMid' | 'ActionHuleXueZhanEnd'; data: Settlement }
  | { name: 'ActionHule'; data: WinSettlement & { gameend: boolean } }
  | { name: 'ActionNoTile'; data: Draw }
  | { name: 'ActionMJStart' | 'ActionLiuJu'; data: unknown };

export interface CapturedRound {
  clock: string;
  round: string;
  deal: NewRound;
  riichi: number;
  swap?: ChangeTile;
  wins: { clock: string; end: boolean; hule: Win; deltas: number[] }[];
  draw?: { clock: string; data: Draw };
}

function isCapturedAction(value: unknown): value is CapturedAction {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name) return false;
  const { name, data } = value;
  if (!isRecord(data)) return false;
  switch (name) {
    case 'ActionNewRound':
      return Array.isArray(data.tiles);
    case 'ActionChangeTile':
      return [data.inTiles, data.outTiles, data.doras].every(
        (tiles) => Array.isArray(tiles) && tiles.every((tile) => typeof tile === 'string'),
      );
    case 'ActionHule':
    case 'ActionHuleXueZhanMid':
    case 'ActionHuleXueZhanEnd':
      return Array.isArray(data.hules) && data.hules.every(isRecord);
    case 'ActionNoTile':
      return Array.isArray(data.players) && data.players.every(isRecord);
    default:
      return true;
  }
}

export function readCapture(text: string) {
  const entries = [];
  const unhandled = new Map<string, number>();
  let broken = 0;

  for (const line of text.split(/\r?\n/)) {
    const match = line.match(DECODED);
    if (!match) {
      const name = line.match(UNHANDLED)?.[1];
      if (name) unhandled.set(name, (unhandled.get(name) ?? 0) + 1);
      continue;
    }

    const method = match[3]!;
    try {
      const payload: unknown = JSON.parse(match[4]!);
      let action: CapturedAction | undefined;
      if (method === '.lq.ActionPrototype') {
        if (!isCapturedAction(payload)) {
          broken++;
          continue;
        }
        action = payload;
      }
      entries.push({ timestamp: match[1]!, source: match[2]!, method, action });
    } catch {
      broken++;
    }
  }
  return { entries, unhandled, broken };
}
