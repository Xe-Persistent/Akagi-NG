import type { Recommendation } from '@akagi-ng/shared/engine';

import { createLogger } from '../../logging/index.js';
import { MAHJONG } from '../../shared/schema/mahjong.js';

const logger = createLogger('Recommendation');

/**
 * How many riichi-lookahead tiles the HUD shows. Must match the Rust engine's
 * `LOOKAHEAD_TOP_N`, which already trims the list it sends; this is a guard
 * against a payload from an older/newer engine.
 */
const RIICHI_LOOKAHEAD_CANDIDATES = 5;

/** The action chosen by either model names the tiles it uses. */
export type EngineAction =
  | { type: 'dahai'; pai: string; tsumogiri?: boolean }
  | { type: 'reach'; pai: string }
  | { type: 'chi' | 'pon' | 'daiminkan'; pai: string; consumed: string[]; target?: number }
  | { type: 'ankan'; consumed: string[] }
  | { type: 'kakan'; pai: string; consumed: string[] }
  | { type: 'hora'; target: number }
  | { type: 'kyushu' | 'kita' | 'pass' };

export type CandidateAction = EngineAction | { type: 'reach'; pai?: never };

/** A tile the answering model would discard right after declaring riichi. */
export interface RiichiLookaheadCandidate {
  pai: string;
  prob: number;
}

/**
 * The engine's decision, in its wire shape.
 *
 * Two fields look alike and are not: `riichi_lookahead` describes the decision
 * (what the hand becomes if we declare) and covers every reach in `candidates`;
 * a `reach` entry's `pai` is the payload the chosen move is played with, so it
 * only exists on `candidates[0]`.
 */
export interface EngineDecision {
  action: EngineAction;
  /** The online service can name a move without ranking it. */
  candidates: [CandidateAction, number | null][];
  logits: number[];
  /** True when the legal set held a single action, i.e. the decision is forced. */
  forced: boolean;
  /** Filled whenever riichi is offered, regardless of where it ranks. */
  riichi_lookahead?: RiichiLookaheadCandidate[];
}

export type RankedDecision = Pick<EngineDecision, 'candidates' | 'riichi_lookahead'>;

interface DecisionContext {
  /** Our seat, used to tell a tsumo from a ron. */
  playerId: number;
  /** Last tile we drew, shown next to a tsumo recommendation. */
  lastDrawnTile: string | null;
  /** Last tile an opponent discarded, shown next to a ron recommendation. */
  lastDiscardTile: string | null;
}

export function mapDecisionToRecommendations(
  decision: RankedDecision,
  context: DecisionContext,
): Recommendation[] {
  const recommendations: Recommendation[] = [];
  for (const [action, confidence] of decision.candidates) {
    const row = toRecommendation(action, confidence, context);
    if (row) {
      recommendations.push(row);
    } else if (recommendations.length === 0) {
      // Do not promote a runner-up when the native action is unknown.
      return [];
    }
  }

  attachRiichiLookahead(recommendations, decision.riichi_lookahead);
  return recommendations;
}

/** How a recommendation reads in the HUD log line: `5s@0.62`, `pon:5s(5s5s)@0.21`. */
export function describeRecommendation(recommendation: Recommendation): string {
  const tile =
    recommendation.tile && recommendation.tile !== recommendation.action
      ? `:${recommendation.tile}`
      : '';
  const consumed = recommendation.consumed?.length ? `(${recommendation.consumed.join('')})` : '';
  return `${recommendation.action}${tile}${consumed}${describeConfidence(recommendation.confidence)}`;
}

function describeConfidence(confidence: number | null): string {
  return confidence === null ? '' : `@${confidence.toFixed(2)}`;
}

/** How an engine candidate reads in the decision log line: `dahai:5s@0.62`. */
export function describeCandidate([action, confidence]: [CandidateAction, number | null]): string {
  const tile = 'pai' in action && action.pai ? `:${action.pai}` : '';
  const consumed =
    'consumed' in action && action.consumed.length ? `(${action.consumed.join('')})` : '';
  return `${action.type}${tile}${consumed}${describeConfidence(confidence)}`;
}

/**
 * Riichi lookahead: worth showing next to the `reach` row, not inside it.
 *
 * The estimate is decision-level — the engine produced it because riichi was
 * offered, not because it is the top row — so it is attached to whichever row
 * carries `reach`, and the row's own `tile` stays untouched. The HUD prefers
 * this list over that tile, which is why a runner-up reach can show the tiles it
 * would lead to while naming none of its own.
 */
function attachRiichiLookahead(
  recommendations: Recommendation[],
  lookahead: RiichiLookaheadCandidate[] | undefined,
): void {
  if (!lookahead) return;
  const reach = recommendations.find((recommendation) => recommendation.action === 'reach');
  if (!reach) return;

  const candidates = lookahead
    .filter((candidate) => candidate.pai)
    .slice(0, RIICHI_LOOKAHEAD_CANDIDATES)
    .map((candidate) => ({ tile: candidate.pai, confidence: candidate.prob }));
  if (candidates.length === 0) return;

  reach.sim_candidates = candidates;
  logger.debug(
    `Riichi lookahead: ${candidates
      .map((candidate) => `${candidate.tile}(${candidate.confidence.toFixed(3)})`)
      .join(' ')}`,
  );
}

function toRecommendation(
  action: CandidateAction,
  confidence: number | null,
  context: DecisionContext,
): Recommendation | null {
  const { type } = action;
  switch (type) {
    case 'dahai':
      // Discards are keyed by the tile itself, which is what the HUD renders.
      return { action: action.pai, tile: action.pai, confidence };
    case 'reach':
      // Empty when the engine ranked this reach below the move it chose: there
      // is no discard to play, so no payload. The lookahead still describes it.
      return { action: 'reach', tile: action.pai || undefined, confidence };
    case 'chi':
    case 'pon':
      return {
        action: action.type,
        tile: action.pai,
        consumed: action.consumed,
        confidence,
      };
    case 'daiminkan':
      return { action: 'kan', tile: action.pai, consumed: action.consumed, confidence };
    case 'ankan':
      return { action: 'kan', tile: action.consumed[0], consumed: action.consumed, confidence };
    case 'kakan':
      // The HUD expects a kakan to carry the single added tile.
      return { action: 'kan', tile: action.pai, consumed: [action.pai], confidence };
    case 'hora': {
      const isTsumo = action.target === context.playerId;
      return {
        action: isTsumo ? 'tsumo' : 'ron',
        tile: isTsumo
          ? (context.lastDrawnTile ?? undefined)
          : (context.lastDiscardTile ?? undefined),
        confidence,
      };
    }
    case 'kyushu':
      return { action: 'ryukyoku', confidence };
    case 'kita':
      return { action: 'nukidora', tile: MAHJONG.NORTH_TILE, confidence };
    case 'pass':
      return { action: 'none', confidence };
    default:
      logger.warn('Unknown engine action type:', type);
      return null;
  }
}
