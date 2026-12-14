import { MAHJONG } from '../../shared/schema/mahjong.js';
import type { RoomRules } from '../room-rules.js';

export interface MajsoulGameConfig {
  mode: {
    detailRule: {
      disableAngangGuoshi: number;
      xuezhandaodi: number;
    } | null;
  } | null;
}

export function roomRulesFrom(config: MajsoulGameConfig | null, seatCount: number): RoomRules {
  const rule = config?.mode?.detailRule;
  return {
    canRobClosedKan: rule?.disableAngangGuoshi !== 1,
    is3p: seatCount === MAHJONG.SEATS_3P,
    riichiSurvivesRon: rule?.xuezhandaodi === 1,
  };
}
