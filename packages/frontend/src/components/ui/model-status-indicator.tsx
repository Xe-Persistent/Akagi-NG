import type { EngineStatus, RecommendationData } from '@akagi-ng/shared/engine';
import { useTranslation } from 'react-i18next';

import { useGame } from '@/hooks/useGame';
import { cn } from '@/lib/utils';

const DOT_BASE_CLASS =
  'absolute top-2 left-2 z-indicator h-2.5 w-2.5 rounded-full shadow-sm transition-colors duration-500';

const STATUS_VARIANTS = {
  hidden: 'hidden',
  // The local model itself failed: nothing can answer at all.
  failed: 'bg-rose-600 shadow-rose-600/50',
  // The service has been down long enough for the breaker to hold calls back.
  // Same alarm colour as `failed`, pulsing to say it lasts until the backoff
  // expires rather than for the single decision it started on.
  circuitOpen: 'animate-flash bg-rose-500 shadow-rose-500/50',
  // One call failed, or the server disagreed: the online model stepped aside and
  // the local one covered this decision. Amber, not red -- it is a hiccup.
  fallback: 'bg-yellow-400 shadow-yellow-400/50',
  online: 'bg-emerald-500 shadow-emerald-500/50',
  local: 'bg-blue-500 shadow-blue-500/50',
} as const;

type StatusType = keyof typeof STATUS_VARIANTS;

/** The state the colour stands for, said in words for assistive tech. */
const STATUS_LABELS: Record<Exclude<StatusType, 'hidden'>, string> = {
  failed: 'model_status.failed',
  circuitOpen: 'model_status.circuit_open',
  fallback: 'model_status.fallback',
  online: 'model_status.online',
  local: 'model_status.local',
};

interface ModelStatusIndicatorProps {
  className?: string;
}

/**
 * Which colour the dot should show, in the order that matters: a failed model
 * outranks anything a recommendation says, and without a recommendation there is
 * no model to describe yet.
 *
 * A model that is still loading is not a colour here: loading is progress, not
 * an answer, and it is already announced by the "model loaded" toast. Until a row
 * exists the dot stays hidden, so amber no longer competes with the four states
 * that say who answered the hand on screen.
 */
export function resolveIndicatorStatus(
  status: EngineStatus | null | undefined,
  data: RecommendationData | null | undefined,
): StatusType {
  if (!status || status.connection === 'idle') return 'hidden';
  if (status.model === 'failed') return 'failed';
  if (!data) return 'hidden';
  if (data.circuit_open) return 'circuitOpen';
  if (data.fallback_used) return 'fallback';
  if (data.engine_type === 'mjot') return 'online';
  return 'local';
}

/**
 * One dot for who answered the hand on screen: green when the online service did,
 * blue for the local model, amber when the online call failed once and the local
 * model covered it, pulsing red while the breaker skips calls, solid red when the
 * local model itself failed.
 *
 * Nothing is shown unless a game is connected and a recommendation exists: with
 * no rows on screen a colour would claim a model that has not answered yet.
 */
export function ModelStatusIndicator({ className }: ModelStatusIndicatorProps) {
  const { t } = useTranslation();
  const { status, data } = useGame();
  const currentStatus = resolveIndicatorStatus(status, data);

  if (currentStatus === 'hidden') return null;

  // The dot reads through colour alone, so it carries the same state in a name:
  // a screen reader hears what a sighted user sees.
  return (
    <div
      role='img'
      aria-label={t(STATUS_LABELS[currentStatus])}
      className={cn(DOT_BASE_CLASS, STATUS_VARIANTS[currentStatus], className)}
    />
  );
}
