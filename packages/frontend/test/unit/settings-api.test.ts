import type { Settings } from '@akagi-ng/shared/settings';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  fetchModelsApi,
  fetchSettingsApi,
  resetSettingsApi,
  saveSettingsApi,
} from '@/api/settings';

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

    await expect(saveSettingsApi(settings)).resolves.toEqual(stored);
    expect(sent).toEqual([settings]);
    expect(calls).toEqual(['settings:update']);
  });

  it('surfaces the message the main process rejected with', async () => {
    stubElectron(async (channel) =>
      channel === 'settings:update' ? { success: false, error: 'schema rejected' } : settings,
    );

    await expect(saveSettingsApi(settings)).rejects.toThrow('schema rejected');
  });

  it('sends a nested patch unchanged and returns the complete confirmed snapshot', async () => {
    const patch = { ot: { model_3p: 'sanma' } };
    const confirmed = { ...settings, ot: { ...settings.ot, ...patch.ot } };
    const invoke = vi.fn(async () => ({ success: true, data: confirmed }));
    stubElectron(invoke);

    await expect(saveSettingsApi(patch)).resolves.toEqual(confirmed);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('settings:update', patch);
  });
});
