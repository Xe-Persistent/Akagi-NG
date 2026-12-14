/**
 * Settings are not just a file: a change has to reach whatever is already
 * running — the log level, the proxy, the answering model, the open windows.
 * The rule that matters is that an edit touches only what it names, so editing
 * an unrelated field must never interrupt a capture in progress.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SettingsPatch } from '@akagi-ng/shared/settings';
import log from 'electron-log/main';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerSettingsHandlers } from '../../src/app/ipc/settings.js';
import { WindowManager } from '../../src/app/window-manager.js';
import { getSettingsManager } from '../../src/services/settings-manager.js';
import {
  BrowserWindow,
  dialogs,
  invokeIpc,
  messagesOn,
  resetIpcListeners,
  resetSentMessages,
} from '../electron-stub.js';
import { useTempProjectRootForFile } from '../project-root.js';

function services() {
  let running = false;
  return {
    mitm: {
      get running() {
        return running;
      },
      start: vi.fn(async () => {
        running = true;
      }),
      stop: vi.fn(async () => {
        running = false;
      }),
    },
    windowManager: new WindowManager(),
    engine: { refreshInferenceSource: vi.fn() },
  };
}

describe('the settings IPC surface', () => {
  const projectRoot = useTempProjectRootForFile('akagi-ipc-settings');

  let deps: ReturnType<typeof services>;
  let resetModels: ReturnType<typeof registerSettingsHandlers>;
  function update(updates: SettingsPatch) {
    return invokeIpc('settings:update', { id: 1 }, updates);
  }

  beforeEach(() => {
    resetIpcListeners();
    resetSentMessages();
    BrowserWindow.resetInstances();
    dialogs.errorBoxes.length = 0;
    getSettingsManager().resetSettings();

    deps = services();
    resetModels = registerSettingsHandlers(deps.windowManager, deps);
  });

  it('hands the renderer a snapshot of the current settings', async () => {
    const settings = await invokeIpc('settings:get');

    expect(settings).toMatchObject({
      log_level: 'info',
      // The stub reports a zh-CN system locale, which is what the default comes from.
      locale: 'zh-CN',
      mitm: { enabled: false, port: 6789, upstream: '' },
      ot: { online: false },
    });
    // A copy, not the store's own object: a renderer cannot write through it.
    expect(settings).not.toBe(getSettingsManager().getSettings());
  });

  it('saves a change and leaves the running services alone when nothing they use moved', async () => {
    const result = await update({ model_config: { model_4p: 'other.safetensors' } });

    expect(result).toEqual({ success: true, data: getSettingsManager().getSettings() });
    expect(getSettingsManager().getSettings().model_config.model_4p).toBe('other.safetensors');
    expect(deps.mitm.stop).not.toHaveBeenCalled();
    expect(deps.mitm.start).not.toHaveBeenCalled();
    expect(deps.engine.refreshInferenceSource).not.toHaveBeenCalled();
  });

  it('applies a new log level', async () => {
    await update({ log_level: 'debug' });

    expect(log.transports.file.level).toBe('debug');
  });

  it('starts the proxy when it is enabled', async () => {
    await update({ mitm: { enabled: true, port: 7890 } });

    expect(deps.mitm.stop).not.toHaveBeenCalled();
    expect(deps.mitm.start).toHaveBeenCalledTimes(1);
    expect(deps.mitm.running).toBe(true);
  });

  it('only stops the proxy when it is being switched off', async () => {
    await update({ mitm: { enabled: true } });
    vi.clearAllMocks();

    await update({ mitm: { enabled: false } });

    expect(deps.mitm.stop).toHaveBeenCalledTimes(1);
    expect(deps.mitm.start).not.toHaveBeenCalled();
    expect(deps.mitm.running).toBe(false);
  });

  it('restarts the proxy immediately when the port changes and the game is closed', async () => {
    await update({ mitm: { enabled: true } });
    vi.clearAllMocks();

    await update({ mitm: { port: 7891 } });

    expect(deps.mitm.stop).toHaveBeenCalledTimes(1);
    expect(deps.mitm.start).toHaveBeenCalledOnce();
  });

  it('restores the exact settings and route after the new port fails to bind', async () => {
    await update({ mitm: { enabled: true, port: 6790 } });
    getSettingsManager().updateSettings({ majsoul_server: 'jp' });
    const before = getSettingsManager().getSettings();
    vi.clearAllMocks();
    deps.mitm.start.mockRejectedValueOnce(new Error('EADDRINUSE'));

    const result = await update({ mitm: { port: 6791 }, locale: 'ja-JP', ot: { online: true } });

    expect(result).toEqual({ success: false, error: 'EADDRINUSE' });
    expect(getSettingsManager().getSettings()).toEqual(before);
    expect(deps.mitm.running).toBe(true);
    expect(deps.mitm.start).toHaveBeenCalledTimes(2);
    expect(deps.engine.refreshInferenceSource).not.toHaveBeenCalled();
    expect(messagesOn('locale-changed')).toEqual([]);
  });

  it('does not acknowledge a reset that failed to stop the proxy', async () => {
    await update({ mitm: { enabled: true } });
    vi.clearAllMocks();
    deps.mitm.stop.mockRejectedValueOnce(new Error('still listening'));
    await expect(invokeIpc('settings:reset')).rejects.toThrow('still listening');
    expect(getSettingsManager().getSettings().mitm.enabled).toBe(true);
    expect(deps.mitm.running).toBe(true);
    expect(deps.mitm.start).not.toHaveBeenCalled();
  });

  it('retries the same configuration if the proxy failed at startup', async () => {
    getSettingsManager().updateSettings({ mitm: { enabled: true } });
    await update({ mitm: { enabled: true } });
    expect(deps.mitm.running).toBe(true);
  });

  it('only retries a startup failure on an explicit proxy edit', async () => {
    getSettingsManager().updateSettings({ mitm: { enabled: true, port: 7900 } });
    deps.mitm.start.mockRejectedValueOnce(new Error('EADDRINUSE'));
    expect(await update({ locale: 'ja-JP', mitm: {} })).toMatchObject({
      success: true,
      data: { locale: 'ja-JP' },
    });
    expect(deps.mitm.stop).not.toHaveBeenCalled();
    expect(deps.mitm.start).not.toHaveBeenCalled();
    expect(await update({ mitm: { port: 7900 } })).toEqual({
      success: false,
      error: 'EADDRINUSE',
    });
    expect(getSettingsManager().getSettings().locale).toBe('ja-JP');
  });

  it('persists and resets settings without a live capture', async () => {
    resetIpcListeners();
    registerSettingsHandlers(deps.windowManager);
    const patch = { mitm: { enabled: true }, ot: { online: true } };
    expect(await update(patch)).toMatchObject({ success: true, data: patch });
    expect(await invokeIpc('settings:get')).toMatchObject(patch);
    expect(await invokeIpc('settings:reset')).toMatchObject({
      mitm: { enabled: false },
      ot: { online: false },
    });
    expect(deps.mitm.start).not.toHaveBeenCalled();
    expect(deps.mitm.stop).not.toHaveBeenCalled();
  });

  async function openProxiedGame() {
    await update({ mitm: { enabled: true } });
    const opened = await deps.windowManager.createGameWindow({
      url: 'https://game.test/',
      useMitm: true,
    });
    expect(opened).toEqual({ ok: true });
    vi.clearAllMocks();
    const game = deps.windowManager.getGameWindow();
    expect.assert(game);
    return game;
  }

  it('keeps the listener alive until the game closes when switching to direct capture', async () => {
    const game = await openProxiedGame();
    const result = await update({ mitm: { enabled: false }, ot: { online: true } });
    expect(result).toMatchObject({ success: true, data: { mitm: { enabled: false } } });
    expect(deps.engine.refreshInferenceSource).toHaveBeenCalledOnce();
    expect(deps.mitm.stop).not.toHaveBeenCalled();
    game.close();
    await invokeIpc('settings:get');
    expect(deps.mitm.running).toBe(false);
    expect(deps.mitm.stop).toHaveBeenCalledOnce();
    expect(deps.mitm.start).not.toHaveBeenCalled();
  });

  it('applies only the latest route after the game closes', async () => {
    const game = await openProxiedGame();
    await update({ mitm: { port: 7990 } });
    await update({ mitm: { port: 7991 } });
    expect(deps.mitm.stop).not.toHaveBeenCalled();
    game.close();
    expect(await invokeIpc('settings:get')).toMatchObject({ mitm: { port: 7991 } });
    expect(deps.mitm.stop).toHaveBeenCalledOnce();
    expect(deps.mitm.start).toHaveBeenCalledOnce();
  });

  it('skips a restart when the user reverts the change before closing the game', async () => {
    const game = await openProxiedGame();
    await update({ mitm: { enabled: false } });
    await update({ mitm: { enabled: true } });
    game.close();
    await invokeIpc('settings:get');
    expect(deps.mitm.stop).not.toHaveBeenCalled();
    expect(deps.mitm.start).not.toHaveBeenCalled();
  });

  it('restores the previous listener without losing edits when a deferred bind fails', async () => {
    const game = await openProxiedGame();
    await update({ mitm: { port: 7991 }, locale: 'ja-JP' });
    deps.mitm.start.mockRejectedValueOnce(new Error('EADDRINUSE'));

    game.close();

    expect(await invokeIpc('settings:get')).toMatchObject({
      mitm: { enabled: true, port: 6789 },
      locale: 'ja-JP',
    });
    expect(deps.mitm.running).toBe(true);
    expect(deps.mitm.start).toHaveBeenCalledTimes(2);
    expect(dialogs.errorBoxes.at(-1)?.content).toBe('EADDRINUSE');
  });

  it('retains the listening port and unrelated edits when a deferred stop fails', async () => {
    const game = await openProxiedGame();
    await update({ mitm: { port: 7991 }, locale: 'ja-JP' });
    deps.mitm.stop.mockRejectedValueOnce(new Error('still listening'));
    game.close();
    expect(await invokeIpc('settings:get')).toMatchObject({
      mitm: { enabled: true, port: 6789 },
      locale: 'ja-JP',
    });
    expect(dialogs.errorBoxes.at(-1)?.content).toBe('still listening');
    expect(deps.mitm.start).not.toHaveBeenCalled();
  });

  it('keeps concurrent reads and changes behind a pending rollback', async () => {
    const bind = Promise.withResolvers<void>();
    deps.mitm.start.mockReturnValueOnce(bind.promise);
    const first = update({ mitm: { enabled: true } });
    const read = invokeIpc('settings:get');
    const second = update({ locale: 'ja-JP' });
    await vi.waitFor(() => expect(deps.mitm.start).toHaveBeenCalledTimes(1));
    bind.reject(new Error('EADDRINUSE'));

    expect((await first).success).toBe(false);
    expect((await read).mitm.enabled).toBe(false);
    expect(await second).toMatchObject({
      success: true,
      data: { locale: 'ja-JP', mitm: { enabled: false } },
    });
    expect(getSettingsManager().getSettings().locale).toBe('ja-JP');
  });

  it('announces the new answering model when the online switch flips', async () => {
    await update({ ot: { online: true } });

    expect(deps.engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
  });

  it('resets both online slots after queued edits and informs all windows', async () => {
    new BrowserWindow();
    new BrowserWindow();
    const local = getSettingsManager().getSettings().model_config;
    const edit = update({
      ot: { online: true, model_3p: 'three', model_4p: 'four', react_timeout_ms: 1200 },
    });
    await resetModels();
    expect((await edit).success).toBe(true);
    expect(getSettingsManager().getSettings()).toMatchObject({
      model_config: local,
      ot: { online: true, model_3p: '', model_4p: '', react_timeout_ms: 1200 },
    });
    expect(messagesOn('online:models-reset')).toHaveLength(2);
    expect(deps.engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
  });

  it('clears unsaved renderer choices even if the stored models are already empty', async () => {
    new BrowserWindow();
    const write = vi.spyOn(getSettingsManager(), 'updateSettings');
    await resetModels();
    expect(write).not.toHaveBeenCalled();
    expect(messagesOn('online:models-reset')).toHaveLength(1);
    write.mockRestore();
  });

  it('resets both models after a failed proxy change rolls back', async () => {
    await update({ ot: { model_3p: 'old-3', model_4p: 'old-4' } });
    const bind = Promise.withResolvers<void>();
    deps.mitm.start.mockReturnValueOnce(bind.promise);
    const failed = update({ mitm: { enabled: true }, ot: { model_3p: 'temp' } });
    await vi.waitFor(() => expect(deps.mitm.start).toHaveBeenCalledOnce());
    const resetting = resetModels();
    bind.reject(new Error('EADDRINUSE'));
    await resetting;
    expect((await failed).success).toBe(false);
    expect(getSettingsManager().getSettings().ot).toMatchObject({ model_3p: '', model_4p: '' });
    expect(messagesOn('online:models-reset')).toHaveLength(1);
  });

  it('tells every open window about a locale change', async () => {
    const dashboard = new BrowserWindow();
    const hud = new BrowserWindow();

    await update({ locale: 'ja-JP' });

    expect(messagesOn('locale-changed')).toEqual(['ja-JP', 'ja-JP']);
    expect(dashboard.webContents.isDestroyed()).toBe(false);
    expect(hud.webContents.isDestroyed()).toBe(false);
  });

  it('avoids echoing an older locale to the window that saved it', async () => {
    const sender = new BrowserWindow();
    new BrowserWindow();
    await invokeIpc('settings:update', sender.webContents, { locale: 'ja-JP' });
    await invokeIpc('settings:reset', sender.webContents);
    expect(messagesOn('locale-changed')).toEqual(['ja-JP', 'zh-CN']);
  });

  it('reports a rejected value instead of throwing at the renderer', async () => {
    const result = await update({ locale: 'klingon' });

    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/\S/) });
    // The stored settings are untouched by a rejected write.
    expect(getSettingsManager().getSettings().locale).toBe('zh-CN');
  });

  it('accepts only writable fields from IPC and returns canonical endpoints', async () => {
    const result = await invokeIpc(
      'settings:update',
      { id: 1 },
      {
        majsoul_server: 'en',
        game_url: 'https://other.example/',
        injected: true,
        ot: { server: 'https://other.example/', model_4p: 'four', injected: 'x' },
      },
    );
    const stored = getSettingsManager().getSettings();
    expect(result).toEqual({ success: true, data: stored });
    expect(stored).toMatchObject({
      game_url: 'https://mahjongsoul.game.yo-star.com/',
      ot: { server: 'https://mjapi.shinkuan.me', model_4p: 'four' },
    });
    expect(stored).not.toHaveProperty('injected');
    expect(stored.ot).not.toHaveProperty('injected');
    await invokeIpc('settings:update', { id: 1 }, { game_url: 'https://other.example/' });
    expect(getSettingsManager().getSettings()).toEqual(stored);
  });

  it.each([
    { mitm: null },
    { model_config: [] },
    { ot: 'invalid' },
    { ot: { react_timeout_ms: '1200' } },
    { mitm: { enabled: 1 } },
  ])('rejects malformed sections without applying a partial edit (%o)', async (patch) => {
    const before = getSettingsManager().getSettings();
    const result = await invokeIpc('settings:update', { id: 1 }, { locale: 'ja-JP', ...patch });
    expect(result.success).toBe(false);
    expect(getSettingsManager().getSettings()).toEqual(before);
    expect(messagesOn('locale-changed')).toEqual([]);
    expect(deps.mitm.start).not.toHaveBeenCalled();
  });

  it('rejects a non-object patch before applying any side effects', async () => {
    getSettingsManager().updateSettings({ mitm: { enabled: true } });
    const before = getSettingsManager().getSettings();

    await expect(invokeIpc('settings:update', { id: 1 }, false)).resolves.toMatchObject({
      success: false,
      error: expect.stringMatching(/\S/),
    });

    expect(getSettingsManager().getSettings()).toEqual(before);
    expect(deps.mitm.start).not.toHaveBeenCalled();
  });

  it('applies the defaults a reset restored', async () => {
    getSettingsManager().updateSettings({ log_level: 'debug', ot: { online: true } });

    const settings = await invokeIpc('settings:reset');

    expect(settings).toMatchObject({ log_level: 'info', ot: { online: false } });
    expect(log.transports.file.level).toBe('info');
    expect(deps.engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
  });

  it('lists only the models this build can load', async () => {
    mkdirSync(join(projectRoot(), 'models'), { recursive: true });
    writeFileSync(join(projectRoot(), 'models', 'akagi4p.safetensors'), '');
    writeFileSync(join(projectRoot(), 'models', 'notes.txt'), '');

    await expect(invokeIpc('settings:get-models')).resolves.toEqual(['akagi4p.safetensors']);
  });
});
