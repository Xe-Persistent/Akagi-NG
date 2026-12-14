import type { ExitAnimationTiming } from '@akagi-ng/shared/desktop';
import { afterEach, expect, it, vi } from 'vitest';

import { notifyExitAnimationComplete, openExternal, toggleHud } from '@/api/desktop';
import { onExitAnimationStart } from '@/api/events';

afterEach(() => vi.unstubAllGlobals());

it('preserves HUD and external link results, including a successful hide', async () => {
  const invoke = vi
    .fn<(...args: unknown[]) => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  vi.stubGlobal('window', { electron: { invoke } });

  await expect(toggleHud(true)).resolves.toBe(false);
  await expect(toggleHud(false)).resolves.toBe(true);
  await expect(openExternal('file:///blocked')).resolves.toBe(false);
  expect(invoke.mock.calls).toEqual([
    ['toggle-hud', true],
    ['toggle-hud', false],
    ['open-external', 'file:///blocked'],
  ]);
});

it('subscribes to the exit timing and acknowledges completion without a payload', () => {
  const unsubscribe = vi.fn();
  const timing = { fadeMs: 200, holdMs: 500 } satisfies ExitAnimationTiming;
  const on = vi.fn((channel: string, handler: (value: ExitAnimationTiming) => void) => {
    if (channel === 'exit-animation-start') handler(timing);
    return unsubscribe;
  });
  const send = vi.fn();
  vi.stubGlobal('window', { electron: { on, send } });

  const play = vi.fn();
  const stop = onExitAnimationStart(play);
  expect(play).toHaveBeenCalledExactlyOnceWith(timing);
  notifyExitAnimationComplete();
  expect(send).toHaveBeenCalledExactlyOnceWith('exit-animation-complete');
  stop();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
