import type { MajsoulServer } from '@akagi-ng/shared/platforms';

export interface SimCandidate {
  tile: string;
  confidence: number;
}

export interface Recommendation {
  action: string;
  /** Null when the online service named the move without a probability. */
  confidence: number | null;
  consumed?: string[];
  sim_candidates?: SimCandidate[];
  tile?: string;
}

/** The payload of an `engine:recommendations` broadcast. */
export interface RecommendationData {
  recommendations: Recommendation[];
  /** Which engine produced these rows. */
  engine_type: 'mjot' | 'local';
  /** A configured online service failed and the local model answered instead. */
  fallback_used: boolean;
  /** The circuit breaker is holding online calls back. */
  circuit_open: boolean;
  /** Model id the server reported for an online decision. */
  model?: string;
}

/** Whether a game client websocket is currently open. */
export type ConnectionState = 'idle' | 'connected';

/** Whether the inference engine has usable weights. */
export type ModelState = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * Things that happened once and leave no state behind. The sequence number lets
 * the renderer tell a repeat from the still-visible previous occurrence.
 */
export interface EngineNotice {
  kind: 'parse_failed' | 'runtime_error' | 'syncing' | 'left_game' | 'game_disconnected';
  seq: number;
}

/** The engine's state as the main process reports it. */
export interface EngineStatus {
  connection: ConnectionState;
  model: ModelState;
  modelName: string | null;
  /** Which model answers a decision: the built-in one, or MJOT when it is usable. */
  inference: 'local' | 'mjot';
  notice: EngineNotice | null;
}

/** The stopped screen's timing, sent with `exit-animation-start`. */
export interface ExitAnimationTiming {
  /** How long the overlay takes to fade in. */
  fadeMs: number;
  /** How long it rests fully visible before the app quits. */
  holdMs: number;
}

export interface Settings {
  log_level: string;
  locale: string;
  game_url: string;
  majsoul_server: MajsoulServer;
  mitm: {
    enabled: boolean;
    port: number;
    upstream: string;
  };
  model_config: {
    model_4p: string;
    model_3p: string;
  };
  ot: {
    online: boolean;
    server: string;
    model_4p: string;
    model_3p: string;
    react_timeout_ms: number;
  };
}

// Type-only imports keep Electron and credential handling out of the renderer.
export type {
  ServerHealth as OnlineHealth,
  KeyInfo as OnlineKeyInfo,
  KeyStatus as OnlineKeyStatus,
  RemoteModel as OnlineModel,
  PurchaseStatus as OnlinePurchaseStatus,
  RedeemOutcome as OnlineRedeemResult,
  OnlineReplies,
  OnlineResult,
} from '../../main/src/services/online/types';

type Primitive = string | number | boolean | null | undefined | symbol | bigint;

export type Paths<T> = {
  [K in keyof T]: T[K] extends Primitive
    ? [K]
    : T[K] extends object
      ? [K] | [K, ...Paths<T[K]>]
      : [K];
}[keyof T];

export type PathValue<T, P extends readonly unknown[]> = P extends [infer K]
  ? K extends keyof T
    ? T[K]
    : never
  : P extends [infer K, ...infer R]
    ? K extends keyof T
      ? PathValue<T[K], R>
      : never
    : never;

export type Theme = 'light' | 'dark' | 'system';

export interface ResourceStatus {
  /** Whether at least one loadable model file is present. */
  models: boolean;
}
