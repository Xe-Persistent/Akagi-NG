/**
 * When the HUD is asked at all. `EngineService` only talks to the engine at the
 * points where the local player could act, and that table is the difference
 * between a quiet HUD and one that offers an illegal call -- so it is pinned here
 * with a stub runner rather than through a real hand that may not exercise it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STANDARD_RULES } from '../../src/protocol/room-rules.js';
import { EngineService } from '../../src/services/engine/engine-service.js';
import { ModelRunner } from '../../src/services/engine/model-runner.js';
import type { EngineDecision } from '../../src/services/engine/recommendation-mapper.js';
import type { MJAIEvent } from '../../src/shared/schema/mjai.js';
import { messagesOn, resetSentMessages } from '../electron-stub.js';

const SEAT = 1;

const PASS: EngineDecision = {
  action: { type: 'pass' },
  candidates: [[{ type: 'pass' }, 1]],
  logits: [],
  forced: false,
};

beforeEach(() => {
  vi.spyOn(ModelRunner.prototype, 'decide').mockReturnValue(PASS);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function enginePlayingAsSeat(): Promise<EngineService> {
  const engine = new EngineService();
  await engine.ingest({ events: [], session: { seat: SEAT, rules: STANDARD_RULES } });
  return engine;
}

/** Feeds one event and reports whether the HUD was updated. */
async function reactsTo(engine: EngineService, event: MJAIEvent): Promise<boolean> {
  resetSentMessages();
  await engine.ingest({ events: [event] });

  return messagesOn('engine:recommendations').length > 0;
}

/** A round opening carries the dealt hands; the tracker reads our seat's. */
function startKyoku(): MJAIEvent {
  const hand = ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', '4p'];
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

describe('the points the engine is asked at', () => {
  let engine: EngineService;

  beforeEach(async () => {
    engine = await enginePlayingAsSeat();
  });

  it.each<[string, MJAIEvent]>([
    ['our own draw', { type: 'tsumo', actor: SEAT, pai: '4p' }],
    ["another seat's discard", { type: 'dahai', actor: 2, pai: '3p', tsumogiri: false }],
    ['a chi', { type: 'chi', actor: SEAT, target: 2, pai: '3p', consumed: ['4p', '5p'] }],
    ['a pon', { type: 'pon', actor: SEAT, target: 2, pai: '3p', consumed: ['3p', '3p'] }],
    [
      "another seat's kakan, which can be robbed",
      { type: 'kakan', actor: 2, pai: 'E', consumed: ['E', 'E', 'E'] },
    ],
    ["another seat's kita, which can be robbed", { type: 'kita', actor: 2, pai: 'N' }],
  ])('asks at %s', async (_label, payload) => {
    expect(await reactsTo(engine, payload)).toBe(true);
  });

  it.each<[string, MJAIEvent]>([
    ['our own discard', { type: 'dahai', actor: SEAT, pai: '3p', tsumogiri: false }],
    ['another draw', { type: 'tsumo', actor: 2, pai: '?' }],
    [
      "another seat's chi, which leaves us with nothing to act on",
      { type: 'chi', actor: 2, target: 3, pai: '3p', consumed: ['4p', '5p'] },
    ],
    [
      "another seat's pon, which leaves us with nothing to act on",
      { type: 'pon', actor: 2, target: 3, pai: '3p', consumed: ['3p', '3p'] },
    ],
    [
      'our own kakan, after which we draw again',
      { type: 'kakan', actor: SEAT, pai: 'E', consumed: ['E', 'E', 'E'] },
    ],
    ['our own kita, after which we draw again', { type: 'kita', actor: SEAT, pai: 'N' }],
    ['a riichi declaration', { type: 'reach', actor: 2 }],
    ['an accepted riichi', { type: 'reach_accepted', actor: 2 }],
    ['a new dora', { type: 'dora', dora_marker: '5s' }],
    ['a round closing', { type: 'end_kyoku' }],
  ])('stays quiet at %s', async (_label, payload) => {
    expect(await reactsTo(engine, payload)).toBe(false);
  });

  it('shows the concealed kan tile for a kokushi ron and respects the room setting', async () => {
    vi.mocked(ModelRunner.prototype.decide).mockReturnValue({
      action: { type: 'hora', target: 2 },
      forced: false,
      candidates: [
        [{ type: 'hora', target: 2 }, 0.99],
        [{ type: 'pass' }, 0.01],
      ],
      logits: [],
    });
    const kan = { type: 'ankan', actor: 2, consumed: ['1m', '1m', '1m', '1m'] } satisfies MJAIEvent;
    expect(await reactsTo(engine, kan)).toBe(true);
    expect(messagesOn('engine:recommendations')[0]).toMatchObject({
      recommendations: [{ action: 'ron', tile: '1m' }, { action: 'none' }],
    });
    await engine.ingest({
      events: [],
      session: { seat: SEAT, rules: { ...STANDARD_RULES, canRobClosedKan: false } },
    });
    expect(await reactsTo(engine, kan)).toBe(false);
  });

  it('waits for the replacement draw after our own kan', async () => {
    // The engine leaves the declarer in `WaitAct`, so a legal set is still there
    // when the kakan lands: asking at that instant published a row for a hand
    // that was about to draw again, a moment before the real decision.
    expect(
      await reactsTo(engine, { type: 'kakan', actor: SEAT, pai: 'E', consumed: ['E', 'E', 'E'] }),
    ).toBe(false);

    expect(await reactsTo(engine, { type: 'tsumo', actor: SEAT, pai: '9p' })).toBe(true);
  });

  it('stays quiet at a round opening', async () => {
    expect(await reactsTo(engine, startKyoku())).toBe(false);
  });

  it('stays quiet for the rest of a round we have already won', async () => {
    // A blood battle carries on without us, and a hand that no longer draws has
    // nothing left to recommend.
    await engine.ingest({
      events: [{ type: 'hora', actor: SEAT, target: 2, pai: '3p', scores: [], deltas: [] }],
    });

    expect(await reactsTo(engine, { type: 'tsumo', actor: SEAT, pai: '4p' })).toBe(false);
    expect(await reactsTo(engine, { type: 'dahai', actor: 2, pai: '9m', tsumogiri: false })).toBe(
      false,
    );
  });

  it('answers again once the next round opens', async () => {
    await engine.ingest({
      events: [{ type: 'hora', actor: SEAT, target: 2, pai: '3p', scores: [], deltas: [] }],
    });

    expect(await reactsTo(engine, startKyoku())).toBe(false);
    expect(await reactsTo(engine, { type: 'tsumo', actor: SEAT, pai: '4p' })).toBe(true);
  });

  it('says nothing while the engine has no model', async () => {
    vi.mocked(ModelRunner.prototype.decide).mockReturnValue(null);

    expect(await reactsTo(engine, { type: 'tsumo', actor: SEAT, pai: '4p' })).toBe(false);
  });

  it('stays quiet when a single legal action leaves no choice', async () => {
    vi.mocked(ModelRunner.prototype.decide).mockReturnValue({ ...PASS, forced: true });

    expect(await reactsTo(engine, { type: 'tsumo', actor: SEAT, pai: '4p' })).toBe(false);
  });
});

describe('a batch replayed from a restore', () => {
  /** Three decision points, of which only the last is where the table stands now. */
  const history: MJAIEvent[] = [
    { type: 'tsumo', actor: SEAT, pai: '4p' },
    { type: 'dahai', actor: 2, pai: '9s', tsumogiri: true },
    { type: 'tsumo', actor: SEAT, pai: '6p' },
  ];

  it('feeds the dora before deciding on the draw for both live and restored actions', async () => {
    for (const restored of [false, true]) {
      const engine = await enginePlayingAsSeat();
      const calls: string[] = [];
      vi.spyOn(ModelRunner.prototype, 'feed').mockImplementation((ev) => {
        calls.push(ev.type);
      });
      vi.mocked(ModelRunner.prototype.decide).mockImplementation(() => {
        calls.push('decide');
        return PASS;
      });
      const prefix = restored ? history : [];
      await engine.ingest({
        events: [
          ...prefix,
          { type: 'tsumo', actor: SEAT, pai: '6p' },
          { type: 'dora', dora_marker: 'N' },
        ],
        historyLength: restored ? prefix.length : undefined,
      });
      expect(calls).toEqual([...prefix.map((event) => event.type), 'tsumo', 'dora', 'decide']);
    }
  });

  it('does not reuse the last decision on a subsequent dora-only frame', async () => {
    const engine = await enginePlayingAsSeat();
    await engine.ingest({ events: history });
    expect(await reactsTo(engine, { type: 'dora', dora_marker: 'N' })).toBe(false);
  });

  it('does not answer a historical draw followed only by a live dora reveal', async () => {
    const engine = await enginePlayingAsSeat();
    await engine.ingest({
      events: [...history, { type: 'dora', dora_marker: 'N' }],
      historyLength: history.length,
    });
    expect(ModelRunner.prototype.decide).not.toHaveBeenCalled();
  });

  it('does not answer a call window closed by another player in the same batch', async () => {
    const engine = await enginePlayingAsSeat();
    await engine.ingest({
      events: [
        { type: 'dahai', actor: 2, pai: '9s', tsumogiri: true },
        { type: 'pon', actor: 3, target: 2, pai: '9s', consumed: ['9s', '9s'] },
      ],
    });
    expect(ModelRunner.prototype.decide).not.toHaveBeenCalled();
  });

  it('answers once, for the state the history ends in', async () => {
    resetSentMessages();

    const engine = await enginePlayingAsSeat();
    await engine.ingest({ events: history, historyLength: history.length - 1 });

    expect(messagesOn('engine:recommendations')).toHaveLength(1);
  });

  it('answers at every decision point in a sequence of live actions', async () => {
    resetSentMessages();
    const engine = await enginePlayingAsSeat();
    for (const event of history) await engine.ingest({ events: [event] });

    expect(messagesOn('engine:recommendations')).toHaveLength(3);
  });
});
