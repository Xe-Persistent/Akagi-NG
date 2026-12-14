import { createLogger } from '../../logging/index.js';
import { MELD_TILE_COUNTS } from '../../shared/schema/mahjong.js';
import type {
  CandidateAction,
  EngineAction,
  RankedDecision,
  RiichiLookaheadCandidate,
} from '../engine/recommendation-mapper.js';
import { InferenceClient, InferenceError } from './inference-client.js';
import type { OnlineConfig, ReactCandidate, ReactResponse } from './types.js';

const logger = createLogger('Online');

/** First backoff once the breaker opens: roughly one turn. */
const BREAKER_BASE_MS = 5_000;
/** A server that has been down for two minutes is retried every two minutes. */
const BREAKER_MAX_MS = 120_000;
/**
 * Consecutive failures that turn a hiccup into a sustained outage.
 *
 * One failure is a blip -- a timeout on a bad network, a server restart -- and
 * the HUD reports it as the local model covering a single decision (amber). Only
 * a second consecutive failure means trying again is pointless, and that is when
 * the breaker starts skipping calls (pulsing red) until one succeeds again.
 */
const BREAKER_THRESHOLD = 2;
/** A reach's second call is milliseconds after the first; a 429 here is a burst. */
const REACH_RETRY_FALLBACK_MS = 400;
const REACH_RETRY_MAX_MS = 1_000;

type CloudFallbackReason =
  | 'disabled'
  | 'incomplete'
  | 'breaker-open'
  | 'request-failed'
  | 'null-reaction'
  | 'reach-failed'
  | 'unmappable';

/** The discard a reach will declare with, plus the model's own tile ranking. */
interface ReachResolution {
  discard: string;
  lookahead: RiichiLookaheadCandidate[];
}

/** What the decision path did: a cloud answer, a local fallback, or nothing. */
type CloudDecisionResult =
  | { kind: 'cloud'; decision: RankedDecision; model: string | null }
  | { kind: 'local'; reason: CloudFallbackReason; fallbackUsed: boolean; circuitOpen: boolean }
  | { kind: 'cancelled' };

interface CloudDecisionInput {
  signal: AbortSignal;
  /** Shape the kyoku only when an online request can actually run. */
  buildEvents: () => unknown[] | null;
  seat: number;
  is3p: boolean;
  /** Names the tiles behind a coarse top-k call label (`pon`, `chi_low`, `kan`). */
  resolveCall: (label: string) => EngineAction[];
  /**
   * The losing seat when a win is allowed at this decision point: our own seat
   * for a tsumo, the discarder for a ron. Null means nobody can win here.
   */
  winTarget: number | null;
}

interface CloudDecisionDeps {
  /** Re-read at every decision, so mid-game edits apply to the next move. */
  getConfig: () => OnlineConfig;
  createClient?: (config: OnlineConfig) => InferenceClient;
  now?: () => number;
}

/**
 * Decisions come from the online service when it is configured and healthy, and
 * from the local engine otherwise. The local model is never replaced: it gates
 * every call (no call without a real choice to make) and supplies the fallback.
 *
 * Failure policy, taken from the upstream implementation's production behaviour:
 * - a transport/HTTP error opens an exponential breaker (5s → 120s);
 * - a null reaction means the server and our stream disagree: play locally and
 *   keep the breaker healthy, because the server *was* reachable;
 * - a reach needs a second call for the discard; if that call fails the whole
 *   cloud answer is dropped rather than mixing a cloud declaration with a local
 *   discard, and a burst 429 there does not open the breaker.
 */
export class CloudDecisionService {
  private readonly getConfig: () => OnlineConfig;
  private readonly createClient: (config: OnlineConfig) => InferenceClient;
  private readonly now: () => number;

  private client: InferenceClient | null = null;
  private appliedSignature = '';
  private failures = 0;
  private retryAt = 0;

  public constructor(deps: CloudDecisionDeps) {
    this.getConfig = deps.getConfig;
    this.createClient =
      deps.createClient ??
      ((config) =>
        new InferenceClient({
          apiKey: config.apiKey,
          baseUrl: config.baseUrl,
          reactTimeoutMs: config.reactTimeoutMs,
        }));
    this.now = deps.now ?? Date.now;
  }

  /** True while the breaker is holding calls back. */
  public get circuitOpen(): boolean {
    return this.now() < this.retryAt;
  }

  public async decide(input: CloudDecisionInput): Promise<CloudDecisionResult> {
    const config = this.getConfig();
    if (!isConfigured(config)) {
      this.dropClient();
      return this.local('disabled');
    }

    const client = this.reconcile(config);
    if (this.circuitOpen) {
      // Silent until now, which made a game played entirely against the breaker
      // look the same as one that never tried at all.
      logger.debug(
        `Online inference skipped: breaker open for another ` +
          `${Math.max(0, Math.ceil((this.retryAt - this.now()) / 1000))}s.`,
      );
      return this.local('breaker-open');
    }

    const events = input.buildEvents();
    if (!events) {
      logger.debug('Online inference skipped: the kyoku window is incomplete');
      return this.local('incomplete');
    }

    const { signal } = input;
    const model = (input.is3p ? config.model3p : config.model4p).trim();
    const startedAt = this.now();

    try {
      const response = await client.react(model, input.seat, events, signal);
      if (signal.aborted) return { kind: 'cancelled' };

      this.recordSuccess();
      logger.debug(
        `Cloud decision: model=${response.model ?? (model || 'default')} ` +
          `candidates=${response.candidates.length} (${this.now() - startedAt}ms)`,
      );

      return await this.resolveResponse(response, input, events, client, model);
    } catch (error) {
      if (signal.aborted) return { kind: 'cancelled' };
      const message = error instanceof InferenceError ? error.message : 'cloud decision failed';
      const backoff = this.recordFailure();
      const retry =
        backoff > 0
          ? `Skipping the service for ${Math.round(backoff / 1000)}s.`
          : 'Retrying on the next decision.';
      logger.warn(`Online inference unavailable (${message}). Using the local model. ${retry}`);
      return this.local('request-failed');
    }
  }

  private async resolveResponse(
    response: ReactResponse,
    input: CloudDecisionInput,
    events: unknown[],
    client: InferenceClient,
    model: string,
  ): Promise<CloudDecisionResult> {
    const { signal } = input;
    const reaction = response.reaction;
    if (!reaction) {
      // The server was reachable but sees no legal action while the local gate
      // does: the streams disagree. Never silently pass a real turn.
      logger.warn(
        'Cloud returned a null reaction where the local model can act. Using the local model.',
      );
      return this.local('null-reaction');
    }

    let reachDiscard: string | undefined;
    let reachLookahead: RiichiLookaheadCandidate[] = [];
    // Only a reach the server itself recommended is followed up, because the
    // follow-up is a second billed request. A runner-up `reach` in the top-k is
    // therefore left without a lookahead, unlike the local engine which pays a
    // forward pass rather than a request. Missing is honest here: substituting
    // the local model's estimate would put one model's numbers under another
    // model's name.
    if (reaction.type === 'reach') {
      const resolved = await this.resolveReachDiscard(client, model, input.seat, events, signal);
      if (signal.aborted) return { kind: 'cancelled' };
      if (!resolved) {
        logger.warn(
          'Cloud reach had no discard. Dropping the cloud answer for the local decision.',
        );
        return this.local('reach-failed');
      }
      reachDiscard = resolved.discard;
      reachLookahead = resolved.lookahead;
    }

    const decision = mapCloudDecision(reaction, response.candidates, {
      reachDiscard,
      resolveCall: input.resolveCall,
      winTarget: input.winTarget,
    });
    if (!decision) {
      logger.warn(
        `Cannot map the cloud reaction (type=${String(reaction.type)}). Using the local model.`,
      );
      return this.local('unmappable');
    }
    // The declaration-tile candidates are the online model's own ranking, taken
    // from the follow-up call. A local lookahead would be a different model's
    // opinion and must never stand in for it.
    if (reachLookahead.length > 0) decision.riichi_lookahead = reachLookahead;
    return { kind: 'cloud', decision, model: response.model ?? (model || null) };
  }

  /**
   * A bare `reach` asks for a second decision: append the declaration and ask
   * again for the discard. The same answer's top-k ranks every declaration tile
   * the model considered, which is exactly the candidate row the HUD shows under
   * `reach` — the online model's own, not a local stand-in.
   *
   * A burst 429 here gets one short retry and never opens the breaker — the
   * server is reachable, just rate limiting.
   */
  private async resolveReachDiscard(
    client: InferenceClient,
    model: string,
    seat: number,
    events: unknown[],
    signal: AbortSignal,
  ): Promise<ReachResolution | null> {
    const followUp = [...events, { type: 'reach', actor: seat }];
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt += 1) {
      try {
        const response = await client.react(model, seat, followUp, signal);
        const reaction = response.reaction;
        if (reaction?.type !== 'dahai' || !isTile(reaction.pai)) return null;
        // The HUD draws the ranking in place of the discard. Never let a
        // surviving runner-up hide the actual declaration tile.
        const tiles = declarationTiles(response.candidates);
        return { discard: reaction.pai, lookahead: tiles[0]?.pai === reaction.pai ? tiles : [] };
      } catch (error) {
        if (signal.aborted) return null;
        if (error instanceof InferenceError && error.status === 429) {
          if (attempt > 0) return null;
          await pause(retryDelay(error.retryAfterMs), signal);
          continue;
        }
        this.recordFailure();
        return null;
      }
    }
    return null;
  }

  /** Rebuild the client only when the transport-relevant settings changed. */
  private reconcile(config: OnlineConfig): InferenceClient {
    const signature = `${config.baseUrl}|${config.apiKey}|${config.reactTimeoutMs}`;
    if (this.client && this.appliedSignature === signature) return this.client;

    this.client = this.createClient(config);
    this.appliedSignature = signature;
    // Editing the settings is an explicit "try again now".
    this.recordSuccess();
    logger.info(
      `Online inference configured: ${this.client.host}, ` +
        `timeout ${this.client.reactTimeoutMs}ms, key ***${config.apiKey.slice(-4)}`,
    );
    return this.client;
  }

  private dropClient(): void {
    if (!this.client) return;
    this.client = null;
    this.appliedSignature = '';
    this.recordSuccess();
    logger.info('Online inference disabled, using the local model.');
  }

  private local(reason: CloudFallbackReason): CloudDecisionResult {
    return {
      kind: 'local',
      reason,
      fallbackUsed: reason !== 'disabled' && reason !== 'incomplete',
      circuitOpen: this.circuitOpen,
    };
  }

  private recordSuccess(): void {
    if (this.failures > 0) logger.info('Online inference restored.');
    this.failures = 0;
    this.retryAt = 0;
  }

  /**
   * Counts a failure and arms the breaker once they add up.
   *
   * The first one is a hiccup: nothing is armed, so the very next decision tries
   * the service again and a blip costs one slow turn instead of five seconds of
   * local answers. From the second consecutive failure the exponential backoff
   * starts, at `BREAKER_BASE_MS` and doubling from there.
   *
   * Returns the backoff it armed, or 0 while the service is still being retried.
   */
  private recordFailure(): number {
    this.failures += 1;
    if (this.failures < BREAKER_THRESHOLD) {
      this.retryAt = 0;
      return 0;
    }

    const backoff = Math.min(
      BREAKER_BASE_MS * 2 ** (this.failures - BREAKER_THRESHOLD),
      BREAKER_MAX_MS,
    );
    this.retryAt = this.now() + backoff;
    return backoff;
  }
}

function isConfigured(config: OnlineConfig): boolean {
  return config.enabled && config.baseUrl.trim().length > 0 && config.apiKey.trim().length > 0;
}

function retryDelay(retryAfterMs: number | null): number {
  return Math.min(REACH_RETRY_MAX_MS, retryAfterMs ?? REACH_RETRY_FALLBACK_MS);
}

/** Sleep, but wake immediately when the request is cancelled. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

// ===== Reaction mapping =====

/** Everything a coarse reaction needs beyond the wire data to become a HUD row. */
interface CloudMappingContext extends Pick<CloudDecisionInput, 'resolveCall' | 'winTarget'> {
  /** The discard the follow-up call named, when the reaction is a reach. */
  reachDiscard?: string;
}

/**
 * Map a cloud answer to the HUD's rows. `context` supplies what the top-k labels
 * leave out: the tiles a call takes and which win a `hora` means.
 */
export function mapCloudDecision(
  reaction: Record<string, unknown>,
  candidates: ReactCandidate[],
  context: CloudMappingContext,
): RankedDecision | null {
  const action = reactionToAction(reaction, context);
  if (!action) return null;

  // Validation may have dropped the first candidate. Match the exact reaction
  // by label so it never inherits a runner-up's probability.
  const chosen = actionLabel(action);
  let confidence: number | null = null;
  const rows: RankedDecision['candidates'] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const label = candidate.action === 'nukidora' ? 'kita' : candidate.action;
    if (seen.has(label)) continue;
    seen.add(label);
    if (label === chosen) {
      confidence = candidate.prob;
      continue;
    }
    for (const mapped of actionsFor(label, context)) {
      rows.push([mapped, candidate.prob]);
    }
  }

  rows.unshift([action, confidence]);
  return { candidates: rows };
}

function actionsFor(label: string, context: CloudMappingContext): CandidateAction[] {
  if (label.startsWith('dahai:')) {
    const pai = label.slice('dahai:'.length);
    return isTile(pai) ? [{ type: 'dahai', pai }] : [];
  }
  switch (label) {
    case 'pon':
    case 'chi_low':
    case 'chi_mid':
    case 'chi_high':
    case 'kan':
      return context.resolveCall(label);
    case 'reach':
      return [{ type: 'reach' }];
    case 'hora':
      return context.winTarget === null ? [] : [{ type: 'hora', target: context.winTarget }];
    case 'ryukyoku':
      return [{ type: 'kyushu' }];
    case 'kita':
      return [{ type: 'kita' }];
    case 'none':
      return [{ type: 'pass' }];
    default:
      return [];
  }
}

/**
 * The declaration tiles ranked by the model that answered the reach. After the
 * declaration the only meaningful choice is which tile to discard, so the
 * follow-up's top-k is the candidate row for the reach: `dahai:<tile>` labels
 * only, best first.
 */
function declarationTiles(candidates: ReactCandidate[]): RiichiLookaheadCandidate[] {
  const seen = new Set<string>();
  const tiles: RiichiLookaheadCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate.action.startsWith('dahai:')) continue;
    const pai = candidate.action.slice('dahai:'.length);
    if (!isTile(pai) || seen.has(pai)) continue;
    seen.add(pai);
    tiles.push({ pai, prob: candidate.prob });
  }
  return tiles;
}

function reactionToAction(
  reaction: Record<string, unknown>,
  context: CloudMappingContext,
): EngineAction | null {
  const { type, pai, consumed } = reaction;
  switch (type) {
    case 'dahai':
      return isTile(pai) ? { type, pai } : null;
    case 'reach':
      // The discard is the second decision; without it a reach stalls autoplay.
      return context.reachDiscard ? { type: 'reach', pai: context.reachDiscard } : null;
    case 'pon':
    case 'chi':
    case 'daiminkan':
    case 'kakan':
    case 'ankan':
      if (
        !Array.isArray(consumed) ||
        consumed.length !== MELD_TILE_COUNTS[type] ||
        !consumed.every(isTile)
      ) {
        return null;
      }
      if (type === 'ankan') return { type, consumed };
      return isTile(pai) ? { type, pai, consumed } : null;
    case 'hora': {
      const target = context.winTarget;
      if (target === null || (reaction.target != null && reaction.target !== target)) return null;
      return { type, target };
    }
    case 'ryukyoku':
      return { type: 'kyushu' };
    case 'kita':
    case 'nukidora':
      return { type: 'kita' };
    case 'none':
      return { type: 'pass' };
    default:
      return null;
  }
}

/** The service ranks each chi by the position of the claimed tile. */
function actionLabel(action: EngineAction): string {
  switch (action.type) {
    case 'dahai':
      return `dahai:${action.pai}`;
    case 'chi': {
      const rank = Number(action.pai[0]);
      const lower = action.consumed.filter((tile) => Number(tile[0]) < rank).length;
      return lower === 0 ? 'chi_low' : lower === 1 ? 'chi_mid' : 'chi_high';
    }
    case 'daiminkan':
    case 'ankan':
    case 'kakan':
      return 'kan';
    case 'pass':
      return 'none';
    case 'kyushu':
      return 'ryukyoku';
    default:
      return action.type;
  }
}

function isTile(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[1-9][mps]|5[mps]r|[ESWNPFC])$/u.test(value);
}
