export const CONNECTION_STATES = ['idle', 'connected'] as const;
export const MODEL_STATES = ['idle', 'loading', 'ready', 'failed'] as const;
export const INFERENCE_SOURCES = ['local', 'mjot'] as const;
export const NOTICE_KINDS = [
  'parse_failed',
  'runtime_error',
  'syncing',
  'left_game',
  'game_disconnected',
] as const;

type ConnectionState = (typeof CONNECTION_STATES)[number];
export type ModelState = (typeof MODEL_STATES)[number];
export type InferenceSource = (typeof INFERENCE_SOURCES)[number];

/**
 * Things that happened once and leave no state behind. The sequence number lets
 * the renderer tell a repeat from the still-visible previous occurrence.
 */
export interface EngineNotice {
  kind: (typeof NOTICE_KINDS)[number];
  seq: number;
}

export interface EngineStatus {
  connection: ConnectionState;
  model: ModelState;
  modelName: string | null;
  /** Which model will answer: MJOT needs both the switch and a stored key. */
  inference: InferenceSource;
  /** The most recent one-shot event, part of the snapshot so a reload can check it. */
  notice: EngineNotice | null;
}

/** One entry of the riichi lookahead row the HUD renders under `reach`. */
export interface SimCandidate {
  tile: string;
  confidence: number;
}

/**
 * A recommendation in the vocabulary the HUD understands: a tile code for
 * discards, otherwise `reach` / `chi` / `pon` / `kan` / `ron` / `tsumo` /
 * `ryukyoku` / `nukidora` / `none`.
 */
export interface Recommendation {
  action: string;
  /** Null when the online service named the move without a probability. */
  confidence: number | null;
  /**
   * The tile this row names, when it names one. For `reach` it is the discard
   * the move will declare with, so it is only set on the row that would be
   * played: a runner-up reach is a bare label. The HUD shows this tile only when
   * there is no `sim_candidates` to draw instead.
   */
  tile?: string;
  consumed?: string[];
  /**
   * Riichi lookahead: the discards the answering model would pick after
   * declaring, best first. Present whenever that model estimated them — the
   * local engine does so for any reach in its top few, the online service only
   * for the reach it actually recommended, since that estimate costs it a
   * second request. Absent therefore means "not asked", never "no tiles".
   */
  sim_candidates?: SimCandidate[];
}

/** The payload of an `engine:recommendations` broadcast. */
export interface RecommendationData {
  recommendations: Recommendation[];
  /** Which engine produced the rows the HUD is about to show. */
  engine_type: InferenceSource;
  /** A configured online service failed and the local model answered instead. */
  fallback_used: boolean;
  /** The circuit breaker is holding online calls back. */
  circuit_open: boolean;
  /** Model id the server reported for a cloud decision. */
  model?: string;
}
