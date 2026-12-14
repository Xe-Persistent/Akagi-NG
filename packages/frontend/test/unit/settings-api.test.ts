import type { Settings } from '@akagi-ng/shared/settings';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { requestShutdown } from '@/api/desktop';
import { onOnlineModelsReset } from '@/api/events';
import {
  fetchModelsApi,
  fetchSettingsApi,
  resetSettingsApi,
  saveSettingsApi,
  scheduleSettingsSave,
} from '@/api/settings';
import { createSettingsState, settingsReducer } from '@/lib/settings-reducer';

const settings: Settings = {
  log_level: 'info',
  locale: 'en-US',
  game_url: 'https://game.maj-soul.com/1/',
  majsoul_server: 'cn',
  mitm: { enabled: false, port: 6789, upstream: '' },
  model_config: { model_4p: 'akagi4p.safetensors', model_3p: '' },
  ot: {
    online: false,
    server: 'https://mjapi.shinkuan.me',
    model_4p: '',
    model_3p: '',
    react_timeout_ms: 3000,
  },
};

/** Stands in for the preload bridge, recording the channels it was asked for. */
function stubElectron(invoke: (channel: string, ...args: unknown[]) => Promise<unknown>) {
  const calls: string[] = [];
  vi.stubGlobal('window', {
    electron: {
      invoke: (channel: string, ...args: unknown[]) => {
        calls.push(channel);
        return invoke(channel, ...args);
      },
    },
  });
  return calls;
}

describe('the settings IPC wrappers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the settings from the main process', async () => {
    const calls = stubElectron(async () => settings);

    await expect(fetchSettingsApi()).resolves.toEqual(settings);
    expect(calls).toEqual(['settings:get']);
  });

  it('reads the model list', async () => {
    stubElectron(async () => ['akagi4p.safetensors']);

    await expect(fetchModelsApi()).resolves.toEqual(['akagi4p.safetensors']);
  });

  it('resets through the same channel the store uses', async () => {
    const calls = stubElectron(async () => settings);

    await expect(resetSettingsApi()).resolves.toEqual(settings);
    expect(calls).toEqual(['settings:reset']);
  });

  it('uses the confirmed settings from the write without a second read', async () => {
    const stored = { ...settings, log_level: 'debug' };
    const sent: unknown[] = [];
    const calls = stubElectron(async (_channel, ...args) => {
      sent.push(args[0]);
      return { success: true, data: stored };
    });

    const patch = { log_level: 'debug' };
    await expect(saveSettingsApi(patch)).resolves.toEqual(stored);
    expect(sent).toEqual([patch]);
    expect(calls).toEqual(['settings:update']);
  });

  it('surfaces the message the main process rejected with', async () => {
    stubElectron(async (channel) =>
      channel === 'settings:update' ? { success: false, error: 'schema rejected' } : settings,
    );

    await expect(saveSettingsApi({ log_level: 'debug' })).rejects.toThrow('schema rejected');
  });

  it('sends a nested patch unchanged and returns the complete confirmed snapshot', async () => {
    const patch = { ot: { model_3p: 'sanma' } };
    const confirmed = { ...settings, ot: { ...settings.ot, ...patch.ot } };
    const invoke = vi.fn(async () => ({ success: true, data: confirmed }));
    stubElectron(invoke);

    await expect(saveSettingsApi(patch)).resolves.toEqual(confirmed);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('settings:update', patch);
  });

  it('retries a rejected edit without reverting intervening broadcasts', async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ success: false, error: 'EADDRINUSE' });
    stubElectron(invoke);
    const initial = createSettingsState({
      ...settings,
      ot: { ...settings.ot, model_3p: 'old' },
    });
    const editing = settingsReducer(initial, {
      type: 'USER_UPDATE',
      patch: { ot: { react_timeout_ms: 1500 } },
    });
    const rejected = settingsReducer(editing, {
      type: 'USER_UPDATE',
      patch: { mitm: { port: 9999 } },
    });
    await expect(saveSettingsApi(rejected.pending)).rejects.toThrow('EADDRINUSE');
    const reset = settingsReducer(rejected, { type: 'ONLINE_MODELS_RESET' });
    const retry = settingsReducer(reset, {
      type: 'USER_UPDATE',
      patch: { mitm: { port: 9998 } },
    });
    invoke.mockResolvedValueOnce({ success: true, data: retry.settings });
    const saved = await saveSettingsApi(retry.pending);
    expect(invoke).toHaveBeenLastCalledWith('settings:update', {
      mitm: { port: 9998 },
      ot: { react_timeout_ms: 1500 },
    });
    expect(saved.ot.model_3p).toBe('');
  });

  it('subscribes to online model resets and returns the unsubscribe callback', () => {
    const stop = vi.fn();
    const on = vi.fn(() => stop);
    vi.stubGlobal('window', { electron: { on } });
    const listener = vi.fn();
    expect(onOnlineModelsReset(listener)).toBe(stop);
    expect(on).toHaveBeenCalledExactlyOnceWith('online:models-reset', listener);
  });
});

describe('saving edits before launching a game or quitting', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('finishes the pending save before requesting shutdown and never repeats it', async () => {
    vi.useFakeTimers();
    const deferred = Promise.withResolvers<Settings>();
    const calls = stubElectron(async () => undefined);
    const save = vi.fn(() => deferred.promise);
    const job = scheduleSettingsSave(save);
    const request = requestShutdown(job.flush());
    expect(save).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
    deferred.resolve(settings);
    await expect(request).resolves.toBe(true);
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledOnce();
    expect(calls).toEqual(['request-shutdown']);
  });

  it('stops on a failed save and allows a separate quit without saving', async () => {
    const calls = stubElectron(async () => undefined);
    const job = scheduleSettingsSave(async () => null);
    await expect(requestShutdown(job.flush())).resolves.toBe(false);
    expect(calls).toEqual([]);
    await expect(requestShutdown()).resolves.toBe(true);
    expect(calls).toEqual(['request-shutdown']);
  });

  it('flushes immediately and shares the confirmed response with concurrent callers', async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => settings);
    const job = scheduleSettingsSave(save);
    const confirmed = job.flush();
    expect(save).toHaveBeenCalledOnce();
    expect(job.flush()).toBe(confirmed);
    await vi.runAllTimersAsync();
    await expect(confirmed).resolves.toBe(settings);
    expect(save).toHaveBeenCalledOnce();
  });

  it('waits for a debounced write in flight and permits a retry after failure', async () => {
    vi.useFakeTimers();
    const deferred = Promise.withResolvers<Settings | null>();
    const save = vi
      .fn<() => Promise<Settings | null>>()
      .mockResolvedValue(settings)
      .mockReturnValueOnce(deferred.promise);
    const job = scheduleSettingsSave(save);
    vi.runAllTimers();
    expect(save).toHaveBeenCalledOnce();
    const confirmed = job.flush();
    expect(save).toHaveBeenCalledOnce();
    deferred.resolve(null);
    await expect(confirmed).resolves.toBeNull();
    await expect(job.flush()).resolves.toBe(settings);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not launch with a stale save when an edit or reset supersedes it', async () => {
    vi.useFakeTimers();
    const deferred = Promise.withResolvers<Settings>();
    const job = scheduleSettingsSave(() => deferred.promise);
    const confirmed = job.flush();
    job.cancel();
    deferred.resolve(settings);
    await expect(confirmed).resolves.toBeNull();
  });

  it('cancels superseded or reset edits before they are sent', () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => settings);
    scheduleSettingsSave(save).cancel();
    vi.runAllTimers();
    expect(save).not.toHaveBeenCalled();
  });
});
