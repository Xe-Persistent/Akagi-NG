export interface StartGameOptions {
  url: string;
  useMitm: boolean;
}

export type GameLaunchFailure = 'proxy' | 'url';

export type GameLaunchResult = { ok: true } | { ok: false; reason: GameLaunchFailure };

export interface ExitAnimationTiming {
  fadeMs: number;
  holdMs: number;
}
