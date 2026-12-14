import type { EngineStatus, RecommendationData } from '@akagi-ng/shared/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { subscribeEngineConnection } from '@/hooks/useEngineConnection';

const idle: EngineStatus = {
  connection: 'idle',
  inference: 'local',
  model: 'idle',
  modelName: null,
  notice: null,
};
const live: EngineStatus = { ...idle, connection: 'connected', model: 'ready', modelName: '4p' };
const rows: RecommendationData = {
  recommendations: [{ action: '5s', confidence: 0.9 }],
  engine_type: 'local',
  fallback_used: false,
  circuit_open: false,
};

function connect() {
  const snapshot = Promise.withResolvers<unknown>();
  const updates = new Map<string, (value: unknown) => void>();
  vi.stubGlobal('window', {
    electron: {
      invoke: () => snapshot.promise,
      on: (channel: string, handler: (value: unknown) => void) => {
        updates.set(channel, handler);
        return () => updates.delete(channel);
      },
    },
  });
  const seen: EngineStatus[] = [];
  let data: RecommendationData | null = null;
  const close = subscribeEngineConnection(
    (status) => seen.push(status),
    (next) => {
      data = next;
    },
  );
  return {
    seen,
    close,
    get data() {
      return data;
    },
    broadcast: (status: unknown) => updates.get('engine:status')?.(status),
    recommend: () => updates.get('engine:recommendations')?.(rows),
    async read(value: unknown = idle) {
      snapshot.resolve(value);
      await snapshot.promise;
    },
  };
}

describe('the engine connection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('hydrates an already-open session before following broadcasts', async () => {
    const session = connect();
    await session.read();
    session.broadcast(live);
    expect(session.seen).toEqual([idle, live]);
  });

  it('never overwrites the first broadcast with a stale snapshot', async () => {
    const session = connect();
    session.broadcast(live);
    await session.read();
    expect(session.seen).toEqual([live]);
    session.broadcast(idle);
    expect(session.seen).toEqual([live, idle]);
  });

  it('preserves a new recommendation when the initial idle snapshot arrives late', async () => {
    const session = connect();
    session.recommend();
    await session.read(idle);
    expect(session.data).toEqual(rows);
  });

  it('clears rows across a disconnect even when the model stays ready', async () => {
    const session = connect();
    await session.read(live);
    session.recommend();
    session.broadcast({ ...live, connection: 'idle' });
    expect(session.data).toBeNull();
    session.broadcast(live);
    expect(session.data).toBeNull();
    session.recommend();
    expect(session.data).toEqual(rows);
  });

  it('clears the previous game when the same connection starts loading another game', () => {
    const session = connect();
    session.broadcast(live);
    session.recommend();
    session.broadcast({ ...live, model: 'loading' });
    expect(session.data).toBeNull();
    session.broadcast(live);
    expect(session.data).toBeNull();
  });

  it('keeps the last decision across notices and inference changes within a game', () => {
    const session = connect();
    session.broadcast(live);
    session.recommend();
    session.broadcast({ ...live, notice: { kind: 'runtime_error', seq: 1 } });
    session.broadcast({ ...live, inference: 'mjot' });
    expect(session.data).toEqual(rows);
  });

  it('ignores a malformed snapshot and still accepts live updates', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const session = connect();
    await session.read({ ...live, model: 'unknown' });
    expect(error).toHaveBeenCalledOnce();
    expect(session.seen).toEqual([]);
    session.broadcast(live);
    expect(session.seen).toEqual([live]);
  });

  it('does not let a malformed broadcast suppress the pending snapshot', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const session = connect();
    session.broadcast({ ...live, notice: { kind: 'syncing' } });
    await session.read();
    expect(error).toHaveBeenCalledOnce();
    expect(session.seen).toEqual([idle]);
  });

  it('stops both subscriptions and ignores the pending snapshot after cleanup', async () => {
    const session = connect();
    session.close();
    session.broadcast(live);
    session.recommend();
    await session.read();
    expect(session.seen).toEqual([]);
    expect(session.data).toBeNull();
  });
});
