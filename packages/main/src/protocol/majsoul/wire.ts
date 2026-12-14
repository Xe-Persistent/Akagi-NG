import type { MajsoulGameConfig } from './rules.js';

/** Protobuf defaults fill scalars and arrays. An absent nested message is null. */
export type AuthGameResponse = {
  players: { nickname: string; accountId: number }[];
  seatList: number[];
  gameConfig: MajsoulGameConfig | null;
};

export type ActionPrototype = {
  name: string;
  step: number;
  data: Uint8Array;
};

export type GameRestore = {
  actions: ActionPrototype[];
};

export type NewRound = {
  chang: number;
  ju: number;
  ben: number;
  liqibang: number;
  scores: number[];
  tiles: string[];
  doras: string[];
  operation: { operationList: { type: number }[] } | null;
};

export type ChangeTile = { outTiles: string[]; inTiles: string[]; doras: string[] };

export type WinSettlement = {
  hules: { seat: number; huTile: string; zimo: boolean }[];
  deltaScores: number[];
  scores: number[];
  doras: string[];
};

type RiichiResult = { seat: number; failed: boolean } | null;

/** The subset of each decoded action consumed by the bridge. */
export type ActionPayloads = {
  ActionMJStart: Record<string, never>;
  ActionNewRound: NewRound;
  ActionChangeTile: ChangeTile;
  ActionDealTile: { seat: number; tile: string; doras: string[] };
  ActionDiscardTile: {
    seat: number;
    tile: string;
    moqie: boolean;
    isLiqi: boolean;
    isWliqi: boolean;
    doras: string[];
  };
  ActionChiPengGang: { seat: number; type: number; tiles: string[]; froms: number[] };
  ActionAnGangAddGang: { seat: number; type: number; tiles: string; doras: string[] };
  ActionBaBei: { seat: number; doras: string[] };
  ActionHule: WinSettlement;
  ActionHuleXueZhanMid: WinSettlement & { liqi: RiichiResult };
  ActionHuleXueZhanEnd: WinSettlement;
  ActionLiuJu: { type: number; liqi: RiichiResult };
  ActionNoTile: {
    players: { tingpai: boolean; alreadyHule: boolean }[];
    scores: { oldScores: number[]; deltaScores: number[] }[];
    liujumanguan: boolean;
  };
};

export type TableAction = {
  [K in keyof ActionPayloads]: { name: K; step: number; data: ActionPayloads[K] };
}[keyof ActionPayloads];

export const MAJSOUL_METHODS = {
  /** The game websocket's keep-alive: no game state, several per minute. */
  heartbeat: '.lq.Route.heartbeat',

  // FastTest carries everything that happens at a table.
  syncGame: '.lq.FastTest.syncGame',
  enterGame: '.lq.FastTest.enterGame',
  authGame: '.lq.FastTest.authGame',
  actionPrototype: '.lq.ActionPrototype',

  gameEndResult: '.lq.NotifyGameEndResult',
  gameTerminate: '.lq.NotifyGameTerminate',
} as const;

/** `ActionChiPengGang.type`: which call the action reports. */
export enum OperationChiPengGang {
  Chi = 0,
  Peng = 1,
  Gang = 2,
}

/** `ActionAnGangAddGang.type`: a kan taken from the hand, or added to a pon. */
export const OperationAnGangAddGang = { AddGang: 2, AnGang: 3 } as const;

/** OptionalOperation.type for the opening three-tile exchange. */
export const SWAP_OPERATION = 12;
