/**
 * Session rules established by the handshake. Settlements, dealer and honba
 * arrive separately with each round.
 */
export interface RoomRules {
  /** Three seats instead of four: the only split any reader makes. */
  readonly is3p: boolean;
  /** Custom rooms can disable robbing a concealed kan with kokushi. */
  readonly canRobClosedKan: boolean;
  /** A declaration ronned on survives when its owner can still pay the deposit. */
  readonly riichiSurvivesRon: boolean;
}

/** Four-player riichi: a ronned declaration is void and its deposit unpaid. */
export const STANDARD_RULES: RoomRules = {
  is3p: false,
  canRobClosedKan: true,
  riichiSurvivesRon: false,
};
