import type { GameLaunchFailure, StartGameOptions } from '@akagi-ng/shared/desktop';

import { isRecord } from '../../shared/utils.js';

export type GameWindowOptions = Partial<StartGameOptions>;

/** Proxy failures: the window never reached the game because it had no route. */
const PROXY_ERROR_CODES = new Set(['ERR_PROXY_CONNECTION_FAILED', 'ERR_TUNNEL_CONNECTION_FAILED']);

/**
 * What a failed navigation means for the caller.
 *
 * `null` means it did not fail at all: the window was closed under us, or the
 * page cancelled its own navigation, which is what a redirect does. Destroying
 * a window mid-navigation surfaces as `ERR_FAILED` rather than `ERR_ABORTED`,
 * so the window's own state is what separates the two.
 */
export function classifyLoadFailure(
  error: unknown,
  state: { closing: boolean; destroyed: boolean; setup?: GameLaunchFailure },
): GameLaunchFailure | null {
  if (state.closing || state.destroyed) return null;
  if (state.setup) return state.setup;
  if (!isRecord(error)) return 'url';
  if (error.code === 'ERR_ABORTED' || error.errno === -3) return null;

  return typeof error.code === 'string' && PROXY_ERROR_CODES.has(error.code) ? 'proxy' : 'url';
}
