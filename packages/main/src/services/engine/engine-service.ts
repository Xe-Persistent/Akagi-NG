import { createLogger } from '../../logging/index.js';
import type { BridgeOutput } from '../../protocol/base-bridge.js';
import { type RoomRules, STANDARD_RULES } from '../../protocol/room-rules.js';
import { broadcastToWindows } from '../../shared/broadcast.js';
import type { MJAIEvent, StartGameEvent } from '../../shared/schema/mjai.js';
import { engineStatus, type InferenceSource } from '../engine-status.js';
import { CloudDecisionService } from '../online/cloud-decision.js';
import { DEFAULT_BASE_URL } from '../online/inference-client.js';
import { KyokuStream } from '../online/kyoku-stream.js';
import { readApiKey } from '../online/secret-store.js';
import type { OnlineConfig } from '../online/types.js';
import { getSettingsManager } from '../settings-manager.js';
import { ModelRunner } from './model-runner.js';
import type { EngineDecision, RecommendationData } from './recommendation-mapper.js';
import {
  describeCandidate,
  describeRecommendation,
  mapDecisionToRecommendations,
} from './recommendation-mapper.js';
import { RoundState } from './round-state.js';

const logger = createLogger('EngineService');

/**
 * Turns the mjai event stream of a captured game into HUD recommendations: it
 * owns the model runner, knows when the local player has to act, and publishes
 * everything the renderer needs. Under `--mock` it stays out of the way, because
 * `services/mock/stream` owns the HUD for as long as it runs.
 *
 * The local engine is always in the loop. When online inference is configured it
 * acts as the gate (no call without a real choice) and as the fallback; the
 * online service only replaces the answer, never the pipeline.
 */
export class EngineService {
  private readonly runner = new ModelRunner();
  private readonly stream = new KyokuStream();
  private readonly round = new RoundState();
  private readonly cloud = new CloudDecisionService({ getConfig: () => this.onlineConfig() });

  /**
   * Batches are serialized: the capture layer does not await `ingest`, and an
   * online decision can occupy the full react timeout. Without this, a later
   * frame would feed the engine while the previous decision is still in flight.
   */
  private queue: Promise<void> = Promise.resolve();
  private connection = new AbortController();

  private isMockMode = false;
  private playerId = -1;
  /** The room being watched; a plain game until the handshake says otherwise. */
  private rules: RoomRules = STANDARD_RULES;

  /** Lets the mock stream own the HUD, used by `npm run dev:mock`. */
  public setMockMode(enabled: boolean) {
    this.isMockMode = enabled;
  }

  /** Feed complete frames in order, including the events of a reconnect. */
  public ingest(frame: BridgeOutput): Promise<void> {
    if (frame.session) this.cancelPending();
    // Bind the signal at enqueue time. A queued frame belongs to this connection
    // even if the previous request is still in flight when we disconnect.
    const { signal } = this.connection;
    const run = this.queue.then(() => this.ingestFrame(frame, signal));
    // Keep the chain alive after a failure; the caller still sees it.
    this.queue = run.catch(() => {});
    return run;
  }

  private cancelPending(): void {
    this.connection.abort();
    this.connection = new AbortController();
  }

  private async ingestFrame(
    { events, session, historyLength = 0 }: BridgeOutput,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.isMockMode || signal.aborted) return;
    if (session) {
      this.playerId = session.seat;
      this.rules = session.rules;
    }

    // One action can include a draw or discard followed by dora indicators.
    // Both engines must see the whole action before either answers it.
    let decide = false;
    for (const [index, event] of events.entries()) {
      this.round.update(event, this.playerId);
      this.stream.accumulate(event);
      if (event.type === 'start_game') {
        await this.startGame(event, signal);
        if (signal.aborted) return;
      } else this.feed(event);

      if (index >= historyLength && event.type !== 'dora') {
        decide = this.isDecisionPoint(event);
      }
    }
    if (decide) await this.react(signal);
  }

  public stop() {
    this.cancelPending();
    this.stream.reset();
    this.round.reset();
    this.runner.reset();
    // Nothing is known about a table we are no longer watching, so the next
    // decision cannot be attributed to the seat, the player count or the rules
    // of the last one.
    this.playerId = -1;
    this.rules = STANDARD_RULES;
    engineStatus.reset();
  }

  // ===== Connection lifecycle, reported by the capture layer =====

  public clientConnected() {
    engineStatus.set({ connection: 'connected', inference: this.inferenceSource() });
  }

  /**
   * Re-reads which model answers, for the edits that change it without a new
   * game: the online switch and the stored key.
   */
  public refreshInferenceSource() {
    engineStatus.set({ inference: this.inferenceSource() });
  }

  public gameDisconnected(gameEnded: boolean) {
    this.cancelPending();
    engineStatus.set({ connection: 'idle' });
    engineStatus.notice(gameEnded ? 'left_game' : 'game_disconnected');
  }

  // ===== Engine =====

  private async startGame(start: StartGameEvent, signal: AbortSignal) {
    const { is3p, canRobClosedKan } = this.rules;
    engineStatus.set({ model: 'loading' });
    const outcome = await this.runner.load(this.playerId, is3p, canRobClosedKan);

    if (signal.aborted) {
      this.runner.reset();
      engineStatus.set({ model: 'idle', modelName: null });
      return;
    }
    switch (outcome.status) {
      case 'missing':
        logger.error('Local model not found at path:', outcome.modelPath);
        engineStatus.set({ model: 'failed' });
        return;
      case 'failed':
        logger.error('Failed to initialize the local engine:', outcome.error);
        engineStatus.set({ model: 'failed' });
        return;
      case 'loaded':
        logger.info(`Loaded model ${outcome.modelName} (${is3p ? '3p' : '4p'})`);
        engineStatus.set({
          model: 'ready',
          modelName: outcome.modelName,
          inference: this.inferenceSource(),
        });
        break;
    }

    // A fresh engine needs the game context only; there is nothing to replay.
    this.feed(start);
  }

  private feed(ev: MJAIEvent) {
    try {
      this.runner.feed(ev);
    } catch (err) {
      logger.error('Engine rejected event:', err);
      engineStatus.notice('runtime_error');
    }
  }

  private isDecisionPoint(event: MJAIEvent): boolean {
    // A blood battle continues after our own win, without further turns for us.
    if (this.round.won) return false;
    if (event.type === 'ankan') return false;
    // We must discard after chi/pon. A kan or north extraction waits for the draw.
    if (event.type === 'chi' || event.type === 'pon') return event.actor === this.playerId;
    return this.round.winTarget() !== null;
  }

  private onlineConfig(): OnlineConfig {
    const settings = getSettingsManager().getSettings();
    return {
      enabled: settings.ot.online,
      // The endpoint is ours to decide, not the file's: the key must never be
      // sent to a host someone edited into `settings.json`.
      baseUrl: DEFAULT_BASE_URL,
      apiKey: settings.ot.online ? readApiKey() : '',
      model4p: settings.ot.model_4p,
      model3p: settings.ot.model_3p,
      reactTimeoutMs: settings.ot.react_timeout_ms,
    };
  }

  /**
   * The source that will answer the next decision, under the same rule
   * `onlineConfig` applies: MJOT needs the switch on *and* a stored key,
   * otherwise the built-in model is what the HUD will show.
   */
  private inferenceSource(): InferenceSource {
    return this.onlineConfig().apiKey ? 'mjot' : 'local';
  }

  private async react(signal: AbortSignal) {
    const payload = await this.buildPayload(signal);
    // No decision at all means there is nothing to say, and a cancelled request
    // must not publish a stale row; the previous frame stays as it was.
    if (signal.aborted || !payload?.recommendations.length) return;

    // What the HUD is about to show, so a capture says what was recommended
    // and not only what the table did.
    logger.debug(`HUD: ${payload.recommendations.map(describeRecommendation).join(' ')}`);
    broadcastToWindows('engine:recommendations', payload);
  }

  private async buildPayload(signal: AbortSignal): Promise<RecommendationData | null> {
    let decision: EngineDecision | null;
    try {
      decision = this.runner.decide();
    } catch (err) {
      logger.error('Engine inference failed:', err);
      engineStatus.notice('runtime_error');
      return null;
    }
    if (!decision) return null;

    // The engine's own answer, including the candidates it ranked below the
    // published row, so a capture shows what it thought at every decision.
    logger.debug(
      `Decision:${decision.forced ? ' (forced)' : ''} ${decision.candidates
        .map(describeCandidate)
        .join(' ')}${decision.riichi_lookahead?.length ? ' +lookahead' : ''}`,
    );

    // A single legal action is not a choice. riichienv narrows a hand in riichi
    // to the tile just drawn, so those turns are forced: nothing to recommend,
    // no online call to spend, and the HUD keeps what it showed rather than a
    // row nobody can act on.
    if (decision.forced) return null;

    const outcome = await this.cloud.decide({
      signal,
      buildEvents: () => this.stream.buildApiEvents(this.playerId, this.rules.is3p),
      seat: this.playerId,
      is3p: this.rules.is3p,
      // A coarse `pon`/`chi_low`/`kan` only names the call; the tiles behind it
      // come from our hand, so the HUD can draw the combination it means.
      resolveCall: (label) => this.round.resolveCall(label),
      // A bare `hora` needs the seat it would win from to read as a ron.
      winTarget: this.round.winTarget(),
    });

    if (outcome.kind === 'cancelled') return null;

    const online = outcome.kind === 'cloud';
    return {
      recommendations: mapDecisionToRecommendations(online ? outcome.decision : decision, {
        playerId: this.playerId,
        lastDrawnTile: this.round.lastDrawn,
        lastDiscardTile: this.round.lastDiscard,
      }),
      engine_type: online ? 'mjot' : 'local',
      fallback_used: !online && outcome.fallbackUsed,
      circuit_open: !online && outcome.circuitOpen,
      ...(online && outcome.model ? { model: outcome.model } : {}),
    };
  }
}
