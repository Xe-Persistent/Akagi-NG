import { describe, expect, it } from 'vitest';

import {
  CloudDecisionService,
  mapCloudDecision,
} from '../../src/services/online/cloud-decision.js';
import type { FetchLike } from '../../src/services/online/inference-client.js';
import { InferenceClient } from '../../src/services/online/inference-client.js';
import type { OnlineConfig, ReactResponse } from '../../src/services/online/types.js';

const BASE_CONFIG: OnlineConfig = {
  enabled: true,
  baseUrl: 'https://api.example.test',
  apiKey: 'ot_live_key',
  model4p: 'mjot-4p',
  model3p: 'mjot-3p',
  reactTimeoutMs: 3000,
};

const NO_CLAIM = { resolveCall: () => [], winTarget: null };

const INPUT = {
  ...NO_CLAIM,
  signal: new AbortController().signal,
  buildEvents: () => [{ type: 'start_game' }, { type: 'start_kyoku' }],
  seat: 0,
  is3p: false,
};

const REACH: ReactResponse = {
  reaction: { type: 'reach' },
  candidates: [{ action: 'reach', prob: 0.8 }],
  model: 'mjot-4p',
};

/** The follow-up call: the declaration discard, plus the model's tile ranking. */
const REACH_DISCARD: ReactResponse = {
  reaction: { type: 'dahai', pai: '9p' },
  candidates: [
    { action: 'dahai:9p', prob: 0.5 },
    { action: 'dahai:9s', prob: 0.3 },
    { action: 'dahai:1m', prob: 0.2 },
  ],
  model: 'mjot-4p',
};

const DAHAI: ReactResponse = {
  reaction: { type: 'dahai', pai: '5s' },
  candidates: [
    { action: 'dahai:5s', prob: 0.7 },
    { action: 'dahai:1m', prob: 0.2 },
    { action: 'reach', prob: 0.1 },
  ],
  model: 'mjot-4p',
};

/** Answers the requests in order; a `Response` is returned as given, so
 *  failures are scripted the same way as successes. */
function scripted(responses: Array<ReactResponse | Response>) {
  const paths: string[] = [];
  const fetch: FetchLike = async (url) => {
    paths.push(new URL(url).pathname);
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request to ${url}`);
    if (next instanceof Response) return next;
    return new Response(JSON.stringify(next), { status: 200 });
  };
  return { fetch, paths };
}

function service(options: {
  responses: Array<ReactResponse | Response>;
  config?: Partial<OnlineConfig>;
  now?: () => number;
}) {
  const config = { ...BASE_CONFIG, ...options.config };
  const { fetch, paths } = scripted(options.responses);
  const cloud = new CloudDecisionService({
    getConfig: () => config,
    createClient: (current) =>
      new InferenceClient({
        apiKey: current.apiKey,
        baseUrl: current.baseUrl,
        reactTimeoutMs: current.reactTimeoutMs,
        fetch,
      }),
    now: options.now,
  });
  return { cloud, paths, config };
}

describe('the online decision', () => {
  it('does not upload a partial kyoku or mark it as a failed call', async () => {
    const { cloud, paths } = service({ responses: [] });
    expect(await cloud.decide({ ...INPUT, buildEvents: () => null })).toMatchObject({
      kind: 'local',
      reason: 'incomplete',
      fallbackUsed: false,
    });
    expect(paths).toEqual([]);
  });

  it('returns the cloud answer when the service has one', async () => {
    const { cloud } = service({ responses: [DAHAI] });

    const outcome = await cloud.decide(INPUT);

    expect(outcome).toEqual({
      kind: 'cloud',
      model: 'mjot-4p',
      decision: {
        candidates: [
          [{ type: 'dahai', pai: '5s' }, 0.7],
          [{ type: 'dahai', pai: '1m' }, 0.2],
          [{ type: 'reach' }, 0.1],
        ],
      },
    });
  });

  it('keeps a runner-up with its own probability when the first row is malformed', async () => {
    const { cloud } = service({
      responses: [
        new Response(
          JSON.stringify({
            reaction: DAHAI.reaction,
            candidates: [null, { action: 'dahai:1m', prob: 0.2 }],
          }),
        ),
      ],
    });

    expect(await cloud.decide(INPUT)).toMatchObject({
      kind: 'cloud',
      decision: {
        candidates: [
          [{ type: 'dahai', pai: '5s' }, null],
          [{ type: 'dahai', pai: '1m' }, 0.2],
        ],
      },
    });
  });

  it('falls back when a remote win contradicts the current claim window', async () => {
    const { cloud } = service({
      responses: [{ reaction: { type: 'hora', target: 0 }, candidates: [], model: null }],
    });

    expect(await cloud.decide({ ...INPUT, winTarget: 1 })).toEqual({
      kind: 'local',
      reason: 'unmappable',
      fallbackUsed: true,
      circuitOpen: false,
    });
  });

  it('asks for the discard after a bare reach and uses the cloud one', async () => {
    const { cloud, paths } = service({ responses: [REACH, REACH_DISCARD] });

    const outcome = await cloud.decide(INPUT);

    expect(paths).toEqual(['/v3/react', '/v3/react']);
    expect(outcome.kind).toBe('cloud');
    if (outcome.kind === 'cloud') {
      expect(outcome.decision.candidates).toEqual([[{ type: 'reach', pai: '9p' }, 0.8]]);
    }
  });

  it('carries the declaration tiles the online model ranked', async () => {
    const { cloud } = service({ responses: [REACH, REACH_DISCARD] });

    const outcome = await cloud.decide(INPUT);

    expect(outcome.kind).toBe('cloud');
    if (outcome.kind === 'cloud') {
      expect(outcome.decision.riichi_lookahead).toEqual([
        { pai: '9p', prob: 0.5 },
        { pai: '9s', prob: 0.3 },
        { pai: '1m', prob: 0.2 },
      ]);
    }
  });

  it('keeps only discards in the declaration ranking', async () => {
    const { cloud } = service({
      responses: [
        REACH,
        {
          ...REACH_DISCARD,
          candidates: [
            { action: 'dahai:9p', prob: 0.5 },
            { action: 'hora', prob: 0.3 },
            { action: 'kan', prob: 0.2 },
          ],
        },
      ],
    });

    const outcome = await cloud.decide(INPUT);

    expect(outcome.kind).toBe('cloud');
    if (outcome.kind === 'cloud') {
      expect(outcome.decision.riichi_lookahead).toEqual([{ pai: '9p', prob: 0.5 }]);
    }
  });

  it('shows no declaration row when the follow-up ranks none', async () => {
    const { cloud } = service({
      responses: [REACH, { ...REACH_DISCARD, candidates: [] }],
    });

    const outcome = await cloud.decide(INPUT);

    expect(outcome.kind).toBe('cloud');
    if (outcome.kind === 'cloud') {
      expect(outcome.decision.riichi_lookahead).toBeUndefined();
    }
  });

  it('drops the whole cloud answer when the reach follow-up fails', async () => {
    const { cloud } = service({
      responses: [REACH, new Response('{}', { status: 500 })],
    });

    const outcome = await cloud.decide(INPUT);

    // A single failed call is the amber state: the local model covers this
    // decision and the next one tries the service again.
    expect(outcome).toMatchObject({
      kind: 'local',
      reason: 'reach-failed',
      fallbackUsed: true,
      circuitOpen: false,
    });
  });

  it('retries a burst 429 on the reach follow-up without opening the breaker', async () => {
    const { cloud } = service({
      responses: [
        REACH,
        new Response('{}', { status: 429, headers: { 'retry-after': '0' } }),
        REACH_DISCARD,
      ],
    });

    const outcome = await cloud.decide(INPUT);

    expect(outcome.kind).toBe('cloud');
    expect(cloud.circuitOpen).toBe(false);
  });

  it('does not retry a cancelled reach follow-up', async () => {
    const { cloud, paths } = service({
      responses: [REACH, new Response('{}', { status: 429 }), REACH_DISCARD],
    });

    const controller = new AbortController();
    const pending = cloud.decide({ ...INPUT, signal: controller.signal });
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    expect(await pending).toEqual({ kind: 'cancelled' });
    expect(paths).toHaveLength(2);
    expect(cloud.circuitOpen).toBe(false);
  });

  it('falls back to the local answer when the server sees no legal action', async () => {
    const { cloud } = service({
      responses: [{ reaction: null, candidates: [], model: null }],
    });

    const outcome = await cloud.decide(INPUT);

    // The server was reachable, so this is a stream mismatch, not an outage.
    expect(outcome).toEqual({
      kind: 'local',
      reason: 'null-reaction',
      fallbackUsed: true,
      circuitOpen: false,
    });
    expect(cloud.circuitOpen).toBe(false);
  });

  it('calls one failed call a hiccup and tries again on the next decision', async () => {
    const { cloud, paths } = service({
      responses: [new Response('{}', { status: 503 }), DAHAI],
    });

    const hiccup = await cloud.decide(INPUT);
    expect(hiccup).toEqual({
      kind: 'local',
      reason: 'request-failed',
      // The local model covered this decision; the breaker stays closed, which
      // is what the HUD draws as amber rather than as the alarm.
      fallbackUsed: true,
      circuitOpen: false,
    });
    expect(cloud.circuitOpen).toBe(false);

    // Nothing is being skipped, so the next decision reaches the service again.
    expect((await cloud.decide(INPUT)).kind).toBe('cloud');
    expect(paths).toEqual(['/v3/react', '/v3/react']);
    expect(cloud.circuitOpen).toBe(false);
  });

  it('opens the breaker once failures pile up, then closes it again', async () => {
    let now = 0;
    const { cloud, paths } = service({
      responses: [new Response('{}', { status: 503 }), new Response('{}', { status: 503 }), DAHAI],
      now: () => now,
    });

    expect(await cloud.decide(INPUT)).toMatchObject({
      reason: 'request-failed',
      circuitOpen: false,
    });

    // The second consecutive failure is the sustained outage.
    expect(await cloud.decide(INPUT)).toEqual({
      kind: 'local',
      reason: 'request-failed',
      fallbackUsed: true,
      circuitOpen: true,
    });
    expect(cloud.circuitOpen).toBe(true);

    // Still inside the first backoff: no request is made.
    expect(await cloud.decide(INPUT)).toEqual({
      kind: 'local',
      reason: 'breaker-open',
      fallbackUsed: true,
      circuitOpen: true,
    });
    expect(paths).toHaveLength(2);

    now += 5_000;
    expect((await cloud.decide(INPUT)).kind).toBe('cloud');
    expect(cloud.circuitOpen).toBe(false);
  });

  it('cancels an answer that arrived after a stop', async () => {
    const { cloud } = service({ responses: [DAHAI] });

    const controller = new AbortController();
    const pending = cloud.decide({ ...INPUT, signal: controller.signal });
    controller.abort();

    expect(await pending).toEqual({ kind: 'cancelled' });
  });

  it('does nothing when the service is not configured', async () => {
    const { cloud, paths } = service({
      responses: [],
      config: { enabled: false },
    });

    const outcome = await cloud.decide(INPUT);

    expect(outcome).toEqual({
      kind: 'local',
      reason: 'disabled',
      fallbackUsed: false,
      circuitOpen: false,
    });
    expect(paths).toEqual([]);
  });

  it('treats a missing key as "not configured" instead of calling', async () => {
    const { cloud, paths } = service({ responses: [], config: { apiKey: '  ' } });

    expect((await cloud.decide(INPUT)).kind).toBe('local');
    expect(paths).toEqual([]);
  });

  it('rebuilds the client when the timeout changes mid-game', async () => {
    const { cloud, config } = service({ responses: [DAHAI, DAHAI] });

    await cloud.decide(INPUT);
    config.reactTimeoutMs = 1000;

    expect((await cloud.decide(INPUT)).kind).toBe('cloud');
  });

  it('uses the model that matches the table', async () => {
    const threePlayer = service({ responses: [DAHAI] });
    await threePlayer.cloud.decide({ ...INPUT, is3p: true });
    expect(threePlayer.config.model3p).toBe('mjot-3p');
  });
});

describe('mapping a cloud reaction', () => {
  const CANDIDATES = [
    { action: 'dahai:5s', prob: 0.6 },
    { action: 'dahai:3p', prob: 0.2 },
    { action: 'dahai:5s', prob: 0.1 },
    { action: 'dahai:3p', prob: 0.05 },
    { action: 'hora', prob: 0.05 },
  ];

  it('keeps the reaction first and drops duplicate and unmappable rows', () => {
    const decision = mapCloudDecision({ type: 'dahai', pai: '5s' }, CANDIDATES, NO_CLAIM);

    // No win is possible here, so the bare `hora` row is dropped.
    expect(decision?.candidates).toEqual([
      [{ type: 'dahai', pai: '5s' }, 0.6],
      [{ type: 'dahai', pai: '3p' }, 0.2],
    ]);
  });

  it('preserves an unranked action and matches probabilities by the exact tile', () => {
    const action = { type: 'dahai', pai: '5sr' };
    expect(mapCloudDecision(action, [], NO_CLAIM)?.candidates).toEqual([[action, null]]);
    expect(
      mapCloudDecision(
        action,
        [
          { action: 'dahai:5s', prob: 0.2 },
          { action: 'dahai:5sr', prob: 0 },
        ],
        NO_CLAIM,
      )?.candidates,
    ).toEqual([
      [action, 0],
      [{ type: 'dahai', pai: '5s' }, 0.2],
    ]);
  });

  it('matches a chi by the rank of its claimed tile and keeps other sequences', () => {
    const chi = { type: 'chi', pai: '4s', consumed: ['5sr', '3s'] };
    const decision = mapCloudDecision(
      chi,
      [
        { action: 'chi_mid', prob: 0.7 },
        { action: 'chi_low', prob: 0.3 },
      ],
      {
        winTarget: 1,
        resolveCall: (label) =>
          label === 'chi_low' ? [{ type: 'chi', pai: '4s', consumed: ['5sr', '6s'] }] : [],
      },
    );
    expect(decision?.candidates).toEqual([
      [chi, 0.7],
      [{ type: 'chi', pai: '4s', consumed: ['5sr', '6s'] }, 0.3],
    ]);
  });

  it('maps exact reactions to their corresponding coarse labels', () => {
    const ankan = { type: 'ankan', consumed: ['2s', '2s', '2s', '2s'] };
    const kakan = { type: 'kakan', pai: '5sr', consumed: ['5s', '5s', '5s'] };
    for (const [reaction, action, expected] of [
      [{ type: 'kita' }, 'nukidora', { type: 'kita' }],
      [{ type: 'nukidora' }, 'kita', { type: 'kita' }],
      [{ type: 'ryukyoku' }, 'ryukyoku', { type: 'kyushu' }],
      [ankan, 'kan', ankan],
      [kakan, 'kan', kakan],
    ] as const) {
      const decision = mapCloudDecision(reaction, [{ action, prob: 0.8 }], NO_CLAIM);
      expect(decision?.candidates).toEqual([[expected, 0.8]]);
    }
  });

  it('does not repeat a call as a tile-less second row', () => {
    // The live service answers a pon with `reaction: pon 5s` and a top-k that
    // also lists `pon`; that is the same row, not a second one.
    const decision = mapCloudDecision(
      { type: 'pon', pai: '5s', consumed: ['5s', '5s'] },
      [
        { action: 'pon', prob: 0.53 },
        { action: 'none', prob: 0.47 },
      ],
      NO_CLAIM,
    );

    expect(decision?.candidates).toEqual([
      [{ type: 'pon', pai: '5s', consumed: ['5s', '5s'] }, 0.53],
      [{ type: 'pass' }, 0.47],
    ]);
  });

  it('does not repeat a reach as a tile-less second row', () => {
    const decision = mapCloudDecision(
      { type: 'reach' },
      [
        { action: 'reach', prob: 0.21 },
        { action: 'dahai:E', prob: 0.1 },
      ],
      { ...NO_CLAIM, reachDiscard: 'E' },
    );

    expect(decision?.candidates).toEqual([
      [{ type: 'reach', pai: 'E' }, 0.21],
      [{ type: 'dahai', pai: 'E' }, 0.1],
    ]);
  });

  it('keeps discards distinct, because their tile is the point', () => {
    const decision = mapCloudDecision(
      { type: 'dahai', pai: '1s' },
      [
        { action: 'dahai:1s', prob: 0.3 },
        { action: 'dahai:S', prob: 0.2 },
        { action: 'dahai:4p', prob: 0.1 },
      ],
      NO_CLAIM,
    );

    expect(decision?.candidates.map(([action]) => action)).toEqual([
      { type: 'dahai', pai: '1s' },
      { type: 'dahai', pai: 'S' },
      { type: 'dahai', pai: '4p' },
    ]);
  });

  it('needs the second call before a reach can carry a discard', () => {
    expect(mapCloudDecision({ type: 'reach' }, [], NO_CLAIM)).toBeNull();

    const decision = mapCloudDecision({ type: 'reach' }, [], { ...NO_CLAIM, reachDiscard: '9p' });
    expect(decision?.candidates).toEqual([[{ type: 'reach', pai: '9p' }, null]]);
  });

  it('maps the north extraction in both spellings the service may use', () => {
    for (const type of ['kita', 'nukidora']) {
      expect(mapCloudDecision({ type }, [], NO_CLAIM)?.candidates).toEqual([
        [{ type: 'kita' }, null],
      ]);
    }
  });

  it.each([0, 2])('resolves a win against seat %i with or without a remote target', (target) => {
    const context = { ...NO_CLAIM, winTarget: target };
    const hora = { type: 'hora', target };
    expect(mapCloudDecision(hora, [], context)?.candidates).toEqual([[hora, null]]);
    expect(mapCloudDecision({ type: 'hora' }, [], context)?.candidates).toEqual([[hora, null]]);
  });

  it('labels a bare hora with the seat the decision point names', () => {
    const decision = mapCloudDecision(
      { type: 'dahai', pai: '9p' },
      [
        { action: 'dahai:9p', prob: 0.6 },
        { action: 'hora', prob: 0.4 },
      ],
      { ...NO_CLAIM, winTarget: 2 },
    );

    expect(decision?.candidates).toEqual([
      [{ type: 'dahai', pai: '9p' }, 0.6],
      [{ type: 'hora', target: 2 }, 0.4],
    ]);
  });

  it('drops a bare hora when the decision point allows no win', () => {
    const decision = mapCloudDecision(
      { type: 'dahai', pai: '9p' },
      [
        { action: 'dahai:9p', prob: 0.6 },
        { action: 'hora', prob: 0.4 },
      ],
      NO_CLAIM,
    );

    expect(decision?.candidates.map(([action]) => action)).toEqual([{ type: 'dahai', pai: '9p' }]);
  });

  it('refuses a hora reaction it cannot label', () => {
    expect(mapCloudDecision({ type: 'hora' }, [{ action: 'hora', prob: 1 }], NO_CLAIM)).toBeNull();
    expect(mapCloudDecision({ type: 'hora', target: 0 }, [], NO_CLAIM)).toBeNull();
    for (const target of ['0', -1, 0.5, 4]) {
      expect(
        mapCloudDecision({ type: 'hora', target }, [], { ...NO_CLAIM, winTarget: 0 }),
      ).toBeNull();
    }
  });

  it('refuses a reaction it cannot represent', () => {
    expect(mapCloudDecision({ type: 'weather' }, [], NO_CLAIM)).toBeNull();
    expect(mapCloudDecision({ type: 'dahai' }, [], NO_CLAIM)).toBeNull();
    expect(mapCloudDecision({ type: 'dahai', pai: '?' }, [], NO_CLAIM)).toBeNull();
    expect(
      mapCloudDecision({ type: 'pon', pai: '1m', consumed: ['1m', null] }, [], NO_CLAIM),
    ).toBeNull();
    expect(mapCloudDecision({ type: 'ankan', consumed: ['2s'] }, [], NO_CLAIM)).toBeNull();
  });

  it('fills the tiles behind a coarse call label', () => {
    const decision = mapCloudDecision(
      { type: 'dahai', pai: '9p' },
      [
        { action: 'dahai:9p', prob: 0.6 },
        { action: 'pon', prob: 0.25 },
        { action: 'chi_mid', prob: 0.15 },
      ],
      {
        winTarget: 1,
        resolveCall: (label) => {
          if (label === 'pon') return [{ type: 'pon', pai: '4m', consumed: ['4mr', '4m'] }];
          if (label === 'chi_mid') return [{ type: 'chi', pai: '4m', consumed: ['3m', '5m'] }];
          return [];
        },
      },
    );

    expect(decision?.candidates).toEqual([
      [{ type: 'dahai', pai: '9p' }, 0.6],
      [{ type: 'pon', pai: '4m', consumed: ['4mr', '4m'] }, 0.25],
      [{ type: 'chi', pai: '4m', consumed: ['3m', '5m'] }, 0.15],
    ]);
  });

  it('expands one `kan` label into every kan it can mean', () => {
    const decision = mapCloudDecision(
      { type: 'dahai', pai: '9p' },
      [
        { action: 'dahai:9p', prob: 0.6 },
        { action: 'kan', prob: 0.4 },
        { action: 'kan', prob: 0.1 },
      ],
      {
        winTarget: 0,
        resolveCall: (label) =>
          label === 'kan'
            ? [
                { type: 'daiminkan', pai: '3p', consumed: ['3p', '3p', '3p'] },
                { type: 'ankan', consumed: ['2m', '2m', '2m', '2m'] },
              ]
            : [],
      },
    );

    expect(decision?.candidates).toEqual([
      [{ type: 'dahai', pai: '9p' }, 0.6],
      [{ type: 'daiminkan', pai: '3p', consumed: ['3p', '3p', '3p'] }, 0.4],
      [{ type: 'ankan', consumed: ['2m', '2m', '2m', '2m'] }, 0.4],
    ]);
  });

  it('does not repeat the reaction when the resolver names the same call', () => {
    const decision = mapCloudDecision(
      { type: 'pon', pai: '5s', consumed: ['5s', '5s'] },
      [
        { action: 'pon', prob: 0.53 },
        { action: 'none', prob: 0.47 },
      ],
      {
        winTarget: 1,
        resolveCall: (label) =>
          label === 'pon' ? [{ type: 'pon', pai: '5s', consumed: ['5sr', '5s'] }] : [],
      },
    );

    expect(decision?.candidates).toEqual([
      [{ type: 'pon', pai: '5s', consumed: ['5s', '5s'] }, 0.53],
      [{ type: 'pass' }, 0.47],
    ]);
  });

  it.each(['pon', 'chi_low', 'chi_mid', 'chi_high', 'kan'])(
    'drops %s when the hand cannot make the call',
    (action) => {
      const decision = mapCloudDecision(
        { type: 'none' },
        [
          { action: 'none', prob: 0.6 },
          { action, prob: 0.4 },
        ],
        NO_CLAIM,
      );

      expect(decision?.candidates).toEqual([[{ type: 'pass' }, 0.6]]);
    },
  );

  it('does not call the client while the breaker is open', async () => {
    const { cloud, paths } = service({
      // Two failures are what open the breaker; the third decision must not ask.
      responses: [new Response('{}', { status: 500 }), new Response('{}', { status: 500 })],
    });

    await cloud.decide(INPUT);
    await cloud.decide(INPUT);
    await cloud.decide(INPUT);

    expect(paths).toEqual(['/v3/react', '/v3/react']);
    expect(cloud.circuitOpen).toBe(true);
  });
});

describe('carrying coarse rows into the cloud decision', () => {
  it('resolves the tiles behind a call label', async () => {
    const { cloud } = service({
      responses: [
        {
          reaction: { type: 'dahai', pai: '9p' },
          candidates: [
            { action: 'dahai:9p', prob: 0.7 },
            { action: 'pon', prob: 0.3 },
          ],
          model: 'mjot-4p',
        },
      ],
    });

    const outcome = await cloud.decide({
      ...INPUT,
      resolveCall: (label) =>
        label === 'pon' ? [{ type: 'pon', pai: '4m', consumed: ['4m', '4m'] }] : [],
    });

    expect(outcome.kind).toBe('cloud');
    if (outcome.kind === 'cloud') {
      expect(outcome.decision.candidates).toEqual([
        [{ type: 'dahai', pai: '9p' }, 0.7],
        [{ type: 'pon', pai: '4m', consumed: ['4m', '4m'] }, 0.3],
      ]);
    }
  });
});
