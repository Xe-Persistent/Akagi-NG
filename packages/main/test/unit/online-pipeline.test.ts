/**
 * The online layer as `EngineService` uses it: the local engine still gates every
 * call, a cloud answer replaces the recommendation, and a failure of the service
 * leaves the local answer on screen with the right flags.
 *
 * The runner is stubbed so the decision is scripted, and `fetch` is replaced at
 * the boundary: everything between them — the kyoku window, the request, the
 * mapping and the broadcast — is the production path.
 */
import type { RecommendationData } from '@akagi-ng/shared/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STANDARD_RULES } from '../../src/protocol/room-rules.js';
import { EngineService } from '../../src/services/engine/engine-service.js';
import { ModelRunner } from '../../src/services/engine/model-runner.js';
import type { EngineDecision } from '../../src/services/engine/recommendation-mapper.js';
import { engineStatus } from '../../src/services/engine-status.js';
import { clearApiKey, writeApiKey } from '../../src/services/online/secret-store.js';
import { getSettingsManager } from '../../src/services/settings-manager.js';
import type { MJAIEvent } from '../../src/shared/schema/mjai.js';
import { messagesOn, resetSentMessages } from '../electron-stub.js';
import { useTempProjectRootForFile } from '../project-root.js';

const SEAT = 1;
const DEFAULT_HAND = ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', '4p'];

function startKyoku(hand: string[] = DEFAULT_HAND): MJAIEvent {
  return {
    type: 'start_kyoku',
    bakaze: 'E',
    dora_marker: '5s',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    scores: [25000, 25000, 25000, 25000],
    tehais: [hand, hand, hand, hand],
  };
}

/** Our own draw: the point at which the app asks for a recommendation. */
const OUR_DRAW: MJAIEvent = { type: 'tsumo', actor: SEAT, pai: '5s' };

interface StubOptions {
  forced?: boolean;
  decision?: EngineDecision;
}

function stubbedEngine(options: StubOptions = {}): EngineService {
  vi.spyOn(ModelRunner.prototype, 'load').mockResolvedValue({
    status: 'loaded',
    modelName: 'stub',
  });
  vi.spyOn(ModelRunner.prototype, 'decide').mockReturnValue(
    options.decision ?? {
      action: { type: 'dahai', pai: '1m' },
      candidates: [
        [{ type: 'dahai', pai: '1m' }, 0.9],
        [{ type: 'dahai', pai: '9p' }, 0.1],
      ],
      logits: [],
      forced: options.forced ?? false,
    },
  );
  return new EngineService();
}

function setOnline(online: boolean) {
  const settings = getSettingsManager();
  settings.updateSettings({ ot: { ...settings.getSettings().ot, online } });
}

/** A recorded request body, parsed back from the JSON text the client sent. */
function parsedBody(init: RequestInit | undefined): unknown {
  const body = init?.body;
  if (typeof body !== 'string') throw new Error('the client did not send a JSON text body');
  return JSON.parse(body);
}

/** A fetch that answers `/v3/react` with the given payload. */
function stubService(payload: unknown) {
  const calls: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, body: parsedBody(init) });
    return new Response(JSON.stringify(payload), { status: 200 });
  });
  return calls;
}

/** A fetch that answers in order; the last payload repeats for later calls. */
function stubSequence(payloads: unknown[]) {
  const calls: unknown[] = [];
  const queue = [...payloads];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, body: parsedBody(init) });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return new Response(JSON.stringify(next), { status: 200 });
  });
  return calls;
}

function published(): RecommendationData | undefined {
  return messagesOn<RecommendationData>('engine:recommendations').at(-1);
}

describe('the online decision inside the engine', () => {
  // The settings store resolves its directory once, so this root has to last
  // for the whole file rather than for a single test.
  useTempProjectRootForFile('akagi-online');

  beforeEach(() => {
    resetSentMessages();
    setOnline(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearApiKey();
  });

  async function play(engine: EngineService) {
    await engine.ingest({
      events: [
        { type: 'start_game', names: ['p0', 'p1', 'p2', 'p3'], num_players: 4 },
        startKyoku(),
        OUR_DRAW,
      ],
      session: { seat: SEAT, rules: STANDARD_RULES },
    });
  }

  it('publishes the cloud answer and says online produced it', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    const calls = stubService({
      reaction: { type: 'dahai', pai: '9p' },
      candidates: [
        { action: 'dahai:9p', prob: 0.7 },
        { action: 'dahai:1m', prob: 0.3 },
      ],
      model: 'mjot-4p',
    });

    await play(stubbedEngine());

    const payload = published();
    expect(payload?.engine_type).toBe('mjot');
    expect(payload?.fallback_used).toBe(false);
    expect(payload?.model).toBe('mjot-4p');
    expect(payload?.recommendations[0]).toMatchObject({ action: '9p', confidence: 0.7 });

    // The window is shaped from the round so far, censored to our seat.
    const request = calls[0] as { url: string; body: { events: { type: string }[] } };
    expect(request.url).toContain('/v3/react');
    expect(request.body.events.map((event) => event.type)).toEqual([
      'start_game',
      'start_kyoku',
      'tsumo',
    ]);
  });

  it.each([
    { reds: 0, copies: ['5p', '5p', '5p', '5p'] },
    { reds: 1, copies: ['5pr', '5p', '5p', '5p'] },
    { reds: 2, copies: ['5pr', '5pr', '5p', '5p'] },
  ])('replays our closed kan with $reds red fives for both engines', async ({ copies }) => {
    writeApiKey('ot_live_test');
    setOnline(true);
    const calls = stubService({ reaction: { type: 'dahai', pai: '9p' }, candidates: [] });
    const feed = vi.spyOn(ModelRunner.prototype, 'feed');
    const engine = stubbedEngine();
    await engine.ingest({
      events: [{ type: 'start_game', names: ['p0', 'p1', 'p2', 'p3'], num_players: 4 }],
      session: { seat: SEAT, rules: STANDARD_RULES },
    });

    const kan = {
      type: 'ankan',
      actor: SEAT,
      consumed: ['5pr', '5p', '5p', '5p'],
    } satisfies MJAIEvent;
    const draw = { type: 'tsumo', actor: SEAT, pai: copies[0]! } satisfies MJAIEvent;
    const rinshan = { type: 'tsumo', actor: SEAT, pai: '9p' } satisfies MJAIEvent;
    await engine.ingest({
      events: [startKyoku([...DEFAULT_HAND.slice(0, 10), ...copies.slice(1)]), draw, kan, rinshan],
      historyLength: 3,
    });

    const expected = { ...kan, consumed: copies };
    expect(feed).toHaveBeenCalledWith(expected);
    expect(feed).toHaveBeenLastCalledWith(rinshan);
    expect(calls).toMatchObject([
      {
        body: {
          events: [{ type: 'start_game' }, { type: 'start_kyoku' }, draw, expected, rinshan],
        },
      },
    ]);
    expect(kan.consumed).toEqual(['5pr', '5p', '5p', '5p']);
  });

  it('flags a single failed call as a fallback, not as a breaker', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('network down');
    });

    await play(stubbedEngine());

    const payload = published();
    expect(payload?.engine_type).toBe('local');
    expect(payload?.fallback_used).toBe(true);
    // One failed call is the hiccup: nothing is being skipped, so the breaker
    // stays closed and the HUD draws amber instead of the alarm.
    expect(payload?.circuit_open).toBe(false);
    expect(payload?.recommendations[0]).toMatchObject({ action: '1m' });
  });

  it('opens the breaker on the second consecutive failure', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('network down');
    });

    const engine = stubbedEngine();
    await play(engine);
    // Another turn, and the service is still unreachable.
    await engine.ingest({ events: [OUR_DRAW] });

    const payload = published();
    expect(payload?.engine_type).toBe('local');
    expect(payload?.fallback_used).toBe(true);
    // Now the calls genuinely are being held back: pulsing red.
    expect(payload?.circuit_open).toBe(true);
  });

  it('does not call the service at all when the decision is forced', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    const calls = stubService({ reaction: { type: 'dahai', pai: '9p' }, candidates: [] });

    await play(stubbedEngine({ forced: true }));

    expect(calls).toEqual([]);
    // A forced move is not a recommendation: the HUD keeps the previous frame.
    expect(published()).toBeUndefined();
  });

  it('stays local without a key, even with the online mode on', async () => {
    setOnline(true);
    const calls = stubService({ reaction: { type: 'dahai', pai: '9p' }, candidates: [] });

    await play(stubbedEngine());

    expect(calls).toEqual([]);
    expect(published()?.engine_type).toBe('local');
    expect(published()?.fallback_used).toBe(false);
  });

  it('does not call the service while the mode is local', async () => {
    writeApiKey('ot_live_test');
    const calls = stubService({ reaction: { type: 'dahai', pai: '9p' }, candidates: [] });

    await play(stubbedEngine());

    expect(calls).toEqual([]);
    expect(published()?.engine_type).toBe('local');
  });

  it('draws the tiles behind a coarse online call row', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    stubService({
      reaction: { type: 'dahai', pai: '9p' },
      candidates: [
        { action: 'dahai:9p', prob: 0.7 },
        { action: 'pon', prob: 0.3 },
      ],
      model: 'mjot-4p',
    });

    const engine = stubbedEngine();
    try {
      await engine.ingest({
        events: [
          { type: 'start_game', names: ['p0', 'p1', 'p2', 'p3'], num_players: 4 },
          startKyoku([
            '1m',
            '1m',
            '3m',
            '4m',
            '5m',
            '6m',
            '7m',
            '8m',
            '9m',
            '1p',
            '2p',
            '3p',
            '4p',
          ]),
          { type: 'dahai', actor: 0, pai: '1m', tsumogiri: false },
          { type: 'dora', dora_marker: 'E' },
        ],
        session: { seat: SEAT, rules: STANDARD_RULES },
      });
    } finally {
      engine.stop();
    }

    const pon = published()?.recommendations.find((row) => row.action === 'pon');
    expect(pon).toMatchObject({ tile: '1m', consumed: ['1m', '1m'], confidence: 0.3 });
  });

  it('labels a coarse online hora row as a ron on the discard', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    const calls = stubService({
      reaction: { type: 'none' },
      candidates: [
        { action: 'none', prob: 0.7 },
        { action: 'hora', prob: 0.3 },
      ],
      model: 'mjot-4p',
    });

    const engine = stubbedEngine();
    try {
      await engine.ingest({
        events: [
          { type: 'start_game', names: ['p0', 'p1', 'p2', 'p3'], num_players: 4 },
          startKyoku(),
          { type: 'dahai', actor: 0, pai: '3p', tsumogiri: false },
          { type: 'dora', dora_marker: 'E' },
        ],
        session: { seat: SEAT, rules: STANDARD_RULES },
      });
    } finally {
      engine.stop();
    }

    expect(calls[0]).toMatchObject({
      body: {
        events: [
          { type: 'start_game' },
          { type: 'start_kyoku' },
          { type: 'dora', dora_marker: 'E' },
          { type: 'dahai', actor: 0, pai: '3p' },
        ],
      },
    });
    const ron = published()?.recommendations.find((row) => row.action === 'ron');
    expect(ron).toMatchObject({ tile: '3p', confidence: 0.3 });
  });

  it('does not replace the declaration tile with a runner-up when its probability is missing', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);
    stubSequence([
      { reaction: { type: 'reach' }, candidates: [{ action: 'reach', prob: 0.9 }] },
      {
        reaction: { type: 'dahai', pai: '4p' },
        candidates: [
          { action: 'dahai:4p', prob: null },
          { action: 'dahai:9p', prob: 0.2 },
        ],
      },
    ]);
    await play(stubbedEngine());
    const row = published()?.recommendations[0];
    expect(row).toMatchObject({ action: 'reach', tile: '4p' });
    expect(row?.sim_candidates).toBeUndefined();
  });

  it('clears loading and drops the opening frame if disconnected during model initialization', async () => {
    const engine = stubbedEngine();
    const started = Promise.withResolvers<void>();
    const loaded = Promise.withResolvers<void>();
    vi.mocked(ModelRunner.prototype.load).mockImplementationOnce(async () => {
      started.resolve();
      await loaded.promise;
      return { status: 'loaded', modelName: 'late' };
    });
    const first = play(engine);
    await started.promise;
    expect(engineStatus.get().model).toBe('loading');
    engine.gameDisconnected(false);
    loaded.resolve();
    await first;
    expect(engineStatus.get()).toMatchObject({ model: 'idle', modelName: null });
    expect(ModelRunner.prototype.decide).not.toHaveBeenCalled();
    expect(published()).toBeUndefined();
  });

  it('cancels both in-flight and queued decisions on disconnect', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => {
      started.resolve();
      return response.promise;
    });
    vi.stubGlobal('fetch', fetch);
    const engine = stubbedEngine();
    const first = play(engine);
    await started.promise;
    const queued = engine.ingest({ events: [OUR_DRAW] });
    engine.gameDisconnected(false);
    response.resolve(Response.json({ reaction: { type: 'dahai', pai: '9s' }, candidates: [] }));
    await Promise.all([first, queued]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(published()).toBeUndefined();

    fetch.mockResolvedValueOnce(
      Response.json({ reaction: { type: 'dahai', pai: '4p' }, candidates: [] }),
    );
    await play(engine);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(published()?.recommendations[0]).toMatchObject({ action: '4p', confidence: null });
  });

  it('shows the online model own declaration tiles under an online reach', async () => {
    writeApiKey('ot_live_test');
    setOnline(true);

    stubSequence([
      {
        reaction: { type: 'reach' },
        candidates: [{ action: 'reach', prob: 0.9 }],
        model: 'mjot-4p',
      },
      {
        reaction: { type: 'dahai', pai: '9p' },
        candidates: [
          { action: 'dahai:9p', prob: 0.6 },
          { action: 'dahai:1m', prob: 0.4 },
        ],
        model: 'mjot-4p',
      },
    ]);

    const engine = stubbedEngine({
      decision: {
        action: { type: 'reach', pai: '1m' },
        candidates: [
          [{ type: 'reach', pai: '1m' }, 0.9],
          [{ type: 'dahai', pai: '9p' }, 0.1],
        ],
        logits: [],
        forced: false,
        // A local ranking that must not leak into the online card.
        riichi_lookahead: [
          { pai: '1m', prob: 0.99 },
          { pai: '9p', prob: 0.01 },
        ],
      },
    });
    try {
      await play(engine);
    } finally {
      engine.stop();
    }

    const reach = published()?.recommendations.find((row) => row.action === 'reach');
    expect(reach?.tile).toBe('9p');
    expect(reach?.sim_candidates).toEqual([
      { tile: '9p', confidence: 0.6 },
      { tile: '1m', confidence: 0.4 },
    ]);
  });

  /**
   * Which model answers, and how quickly the status says so. The online switch
   * and the stored key are two separate edits, both of which change the answer
   * without a new game: the badge has to follow them immediately, not at the
   * next deal.
   */
  describe('naming the model that answers', () => {
    it('needs both the switch and a stored key, and follows either edit', () => {
      engineStatus.reset();
      const engine = new EngineService();

      try {
        engine.clientConnected();
        expect(engineStatus.get().inference).toBe('local');

        setOnline(true);
        engine.refreshInferenceSource();
        // The switch alone is not enough.
        expect(engineStatus.get().inference).toBe('local');

        writeApiKey('sk-test-key');
        engine.refreshInferenceSource();
        expect(engineStatus.get().inference).toBe('mjot');

        clearApiKey();
        engine.refreshInferenceSource();
        expect(engineStatus.get().inference).toBe('local');
      } finally {
        engine.stop();
      }
    });
  });
});
