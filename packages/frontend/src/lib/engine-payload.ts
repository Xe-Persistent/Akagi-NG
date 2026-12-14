import {
  CONNECTION_STATES,
  type EngineNotice,
  type EngineStatus,
  INFERENCE_SOURCES,
  MODEL_STATES,
  NOTICE_KINDS,
  type Recommendation,
  type RecommendationData,
  type SimCandidate,
} from '@akagi-ng/shared/engine';

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return allowed.some((choice) => choice === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isSimCandidate(value: unknown): value is SimCandidate {
  return isRecord(value) && typeof value.tile === 'string' && typeof value.confidence === 'number';
}

function isNotice(value: unknown): value is EngineNotice {
  return isRecord(value) && isOneOf(value.kind, NOTICE_KINDS) && typeof value.seq === 'number';
}

function isRecommendation(value: unknown): value is Recommendation {
  if (!isRecord(value) || typeof value.action !== 'string') return false;
  if (value.confidence !== null && typeof value.confidence !== 'number') return false;
  if (value.consumed !== undefined && !isStringArray(value.consumed)) return false;
  if (value.tile !== undefined && typeof value.tile !== 'string') return false;
  if (
    value.sim_candidates !== undefined &&
    !(Array.isArray(value.sim_candidates) && value.sim_candidates.every(isSimCandidate))
  ) {
    return false;
  }
  return true;
}

export function parseEngineStatus(payload: unknown): EngineStatus | null {
  if (!isRecord(payload)) return null;

  const { connection, model, inference, notice } = payload;
  if (!isOneOf(connection, CONNECTION_STATES)) return null;
  if (!isOneOf(model, MODEL_STATES)) return null;
  if (!isOneOf(inference, INFERENCE_SOURCES)) return null;
  if (payload.modelName !== null && typeof payload.modelName !== 'string') return null;
  if (notice !== null && !isNotice(notice)) return null;

  return {
    connection,
    model,
    modelName: payload.modelName,
    inference,
    notice,
  };
}

export function parseRecommendations(payload: unknown): RecommendationData | null {
  if (!isRecord(payload)) return null;

  const { recommendations, engine_type, fallback_used, circuit_open, model } = payload;
  if (!Array.isArray(recommendations) || !recommendations.every(isRecommendation)) return null;
  if (!isOneOf(engine_type, INFERENCE_SOURCES)) return null;
  if (typeof fallback_used !== 'boolean' || typeof circuit_open !== 'boolean') return null;
  if (model !== undefined && typeof model !== 'string') return null;

  return {
    recommendations,
    engine_type,
    fallback_used,
    circuit_open,
    model,
  };
}
