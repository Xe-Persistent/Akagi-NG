import { type EngineStatus, NOTICE_KINDS, type RecommendationData } from '@akagi-ng/shared/engine';
import { describe, expect, it } from 'vitest';

import { parseEngineStatus, parseRecommendations } from '@/lib/engine-payload';

function validStatus(): EngineStatus {
  return {
    connection: 'connected',
    model: 'ready',
    modelName: 'majsoul-4p',
    inference: 'local',
    notice: null,
  };
}

function validRecommendations(): RecommendationData {
  return {
    recommendations: [{ action: '5mr', confidence: 0.82, tile: '5mr' }],
    engine_type: 'local',
    fallback_used: false,
    circuit_open: false,
  };
}

describe('reading an engine status payload', () => {
  it('accepts the shape the main process sends', () => {
    expect(parseEngineStatus(validStatus())).toEqual(validStatus());
  });

  it('rejects a value that is not an object', () => {
    expect(parseEngineStatus(null)).toBeNull();
    expect(parseEngineStatus('connected')).toBeNull();
    expect(parseEngineStatus([])).toBeNull();
  });

  it('rejects a state the renderer cannot render', () => {
    expect(parseEngineStatus({ ...validStatus(), connection: 'online' })).toBeNull();
    expect(parseEngineStatus({ ...validStatus(), model: 'training' })).toBeNull();
    expect(parseEngineStatus({ ...validStatus(), inference: 'remote' })).toBeNull();
    expect(parseEngineStatus({ ...validStatus(), modelName: 4 })).toBeNull();
  });

  it('rejects a notice of an unknown kind', () => {
    expect(
      parseEngineStatus({ ...validStatus(), notice: { kind: 'exploded', seq: 1 } }),
    ).toBeNull();
    expect(parseEngineStatus({ ...validStatus(), notice: { kind: 'runtime_error' } })).toBeNull();
  });

  it.each(NOTICE_KINDS)('preserves the sequence of a %s notice', (kind) => {
    const status = { ...validStatus(), notice: { kind, seq: 3 } } satisfies EngineStatus;
    expect(parseEngineStatus(status)).toEqual(status);
  });

  it('accepts the local fallback while the configured source is MJOT', () => {
    const status = { ...validStatus(), inference: 'mjot' } satisfies EngineStatus;
    const data = {
      ...validRecommendations(),
      engine_type: 'local',
      fallback_used: true,
      circuit_open: true,
    } satisfies RecommendationData;
    expect(parseEngineStatus(status)).toEqual(status);
    expect(parseRecommendations(data)).toEqual(data);
  });
});

describe('reading a recommendations payload', () => {
  it('accepts the shape the main process sends', () => {
    expect(parseRecommendations(validRecommendations())).toEqual(validRecommendations());
  });

  it('distinguishes an unranked reaction from a zero-probability row', () => {
    const payload = {
      ...validRecommendations(),
      engine_type: 'mjot',
      recommendations: [
        { action: '9p', confidence: null },
        { action: '1p', confidence: 0 },
      ],
    } satisfies RecommendationData;
    expect(parseRecommendations(payload)).toEqual(payload);
    expect(parseRecommendations({ ...payload, recommendations: [{ action: '9p' }] })).toBeNull();
  });

  it('keeps the optional model and candidates', () => {
    const payload = {
      ...validRecommendations(),
      model: 'mjot-v3',
      recommendations: [
        {
          action: 'reach',
          confidence: 0.6,
          consumed: ['1m'],
          tile: '5pr',
          sim_candidates: [{ tile: '5pr', confidence: 0.6 }],
        },
      ],
    } satisfies RecommendationData;

    expect(parseRecommendations(payload)).toEqual(payload);
  });

  it('rejects a row the board could not draw', () => {
    const row = { action: 'discard', confidence: 0.5 };
    expect(
      parseRecommendations({
        ...validRecommendations(),
        recommendations: [{ ...row, confidence: '9' }],
      }),
    ).toBeNull();
    expect(
      parseRecommendations({
        ...validRecommendations(),
        recommendations: [{ ...row, consumed: '1m' }],
      }),
    ).toBeNull();
    expect(
      parseRecommendations({
        ...validRecommendations(),
        recommendations: [{ ...row, sim_candidates: [{ tile: '1m' }] }],
      }),
    ).toBeNull();
  });

  it('rejects an unknown engine or a missing flag', () => {
    expect(parseRecommendations({ ...validRecommendations(), engine_type: 'cloud' })).toBeNull();
    expect(parseRecommendations({ ...validRecommendations(), fallback_used: 'no' })).toBeNull();
    expect(parseRecommendations({ ...validRecommendations(), circuit_open: undefined })).toBeNull();
    expect(parseRecommendations({ ...validRecommendations(), recommendations: {} })).toBeNull();
  });
});
