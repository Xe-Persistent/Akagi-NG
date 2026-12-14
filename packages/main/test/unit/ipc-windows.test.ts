/**
 * The window channels. Every one of them reaches a window the renderer does not
 * own, so the rule is that a missing or already-gone window makes the call a
 * no-op that still answers: a closed dashboard must not turn a title-bar click
 * into an unhandled rejection.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerWindowHandlers } from '../../src/app/ipc/windows.js';
import type { WindowManager } from '../../src/app/window-manager.js';
import {
  BrowserWindow,
  type FakeBrowserWindow,
  invokeIpc,
  resetIpcListeners,
} from '../electron-stub.js';

interface ManagerStub {
  toggleHudWindow: ReturnType<typeof vi.fn>;
  createGameWindow: ReturnType<typeof vi.fn>;
  getGameWindow: ReturnType<typeof vi.fn>;
  getMainWindow: ReturnType<typeof vi.fn>;
}

function manager(dashboard: FakeBrowserWindow | null) {
  const stub: ManagerStub = {
    toggleHudWindow: vi.fn(async () => true),
    createGameWindow: vi.fn(async () => ({ ok: true })),
    getGameWindow: vi.fn(() => null),
    getMainWindow: vi.fn(() => dashboard),
  };
  return stub as unknown as WindowManager & ManagerStub;
}

describe('the window IPC surface', () => {
  beforeEach(() => {
    resetIpcListeners();
    BrowserWindow.resetInstances();
  });

  it('forwards the HUD toggle', async () => {
    const windowManager = manager(null);
    registerWindowHandlers(windowManager, { running: true });

    await expect(invokeIpc('toggle-hud', { id: 1 }, true)).resolves.toBe(true);

    expect(windowManager.toggleHudWindow).toHaveBeenCalledWith(true);
  });

  it('starts the game with the options the renderer sent', async () => {
    const windowManager = manager(null);
    registerWindowHandlers(windowManager, { running: true });

    const options = { url: 'https://game.test', useMitm: true };
    await expect(invokeIpc('start-game', { id: 1 }, options)).resolves.toEqual({ ok: true });

    expect(windowManager.createGameWindow).toHaveBeenCalledWith(options);
  });

  it('reports an unavailable HUD instead of claiming the toggle succeeded', async () => {
    const windowManager = manager(null);
    windowManager.toggleHudWindow.mockResolvedValue(false);
    registerWindowHandlers(windowManager, { running: false });
    await expect(invokeIpc('toggle-hud', { id: 1 }, true)).resolves.toBe(false);
  });

  it('does not treat a string as an enabled HUD switch', async () => {
    const windowManager = manager(null);
    registerWindowHandlers(windowManager, { running: true });

    await expect(invokeIpc('toggle-hud', { id: 1 }, 'false')).resolves.toBe(false);
    expect(windowManager.toggleHudWindow).not.toHaveBeenCalled();
  });

  it('rejects malformed game requests before opening a window', async () => {
    const windowManager = manager(null);
    registerWindowHandlers(windowManager, { running: true });

    for (const options of [
      null,
      {},
      { url: '', useMitm: false },
      { url: 'file:///game', useMitm: false },
    ]) {
      await expect(invokeIpc('start-game', { id: 1 }, options)).resolves.toEqual({
        ok: false,
        reason: 'url',
      });
    }
    const url = 'https://game.test';
    for (const options of [{ url }, { url, useMitm: 'false' }]) {
      await expect(invokeIpc('start-game', { id: 1 }, options)).resolves.toEqual({
        ok: false,
        reason: 'proxy',
      });
    }
    expect(windowManager.createGameWindow).not.toHaveBeenCalled();
  });

  it('does not route the game to another listener after a failed proxy bind', async () => {
    const windowManager = manager(null);
    registerWindowHandlers(windowManager, { running: false });
    const url = 'https://game.test';
    await expect(invokeIpc('start-game', { id: 1 }, { url, useMitm: true })).resolves.toEqual({
      ok: false,
      reason: 'proxy',
    });
    expect(windowManager.createGameWindow).not.toHaveBeenCalled();
    await expect(invokeIpc('start-game', { id: 1 }, { url, useMitm: false })).resolves.toEqual({
      ok: true,
    });
  });

  it('still focuses the open game while a switch to proxy mode is deferred', async () => {
    const windowManager = manager(null);
    windowManager.getGameWindow.mockReturnValue(new BrowserWindow());
    registerWindowHandlers(windowManager, { running: false });
    const options = { url: 'https://game.test', useMitm: true };
    await expect(invokeIpc('start-game', { id: 1 }, options)).resolves.toEqual({ ok: true });
    expect(windowManager.createGameWindow).toHaveBeenCalledWith(options);
  });

  it('passes a failed launch back instead of throwing', async () => {
    const windowManager = manager(null);
    windowManager.createGameWindow.mockResolvedValue({ ok: false, reason: 'url' });
    registerWindowHandlers(windowManager, { running: true });

    await expect(
      invokeIpc('start-game', { id: 1 }, { url: 'https://game.test', useMitm: false }),
    ).resolves.toEqual({
      ok: false,
      reason: 'url',
    });
  });

  it('minimizes the dashboard', async () => {
    const dashboard = new BrowserWindow();
    registerWindowHandlers(manager(dashboard), { running: true });

    await expect(invokeIpc('minimize-window')).resolves.toBeUndefined();

    expect(dashboard.isMinimized()).toBe(true);
  });

  it('answers the same way when there is no dashboard to minimize', async () => {
    registerWindowHandlers(manager(null), { running: true });

    await expect(invokeIpc('minimize-window')).resolves.toBeUndefined();
  });

  it('closes the window that asked', async () => {
    const dashboard = new BrowserWindow();
    registerWindowHandlers(manager(dashboard), { running: true });

    await expect(invokeIpc('close-window', dashboard.webContents)).resolves.toBeUndefined();

    expect(dashboard.isDestroyed()).toBe(true);
  });

  it('leaves a window that is already gone alone', async () => {
    const dashboard = new BrowserWindow();
    dashboard.destroyed = true;
    registerWindowHandlers(manager(dashboard), { running: true });

    await expect(invokeIpc('close-window', dashboard.webContents)).resolves.toBeUndefined();

    expect(dashboard.callsTo('close')).toEqual([]);
  });

  it('ignores a sender that belongs to no window', async () => {
    registerWindowHandlers(manager(null), { running: true });

    await expect(invokeIpc('close-window', { id: 99 })).resolves.toBeUndefined();
  });

  it('toggles the dashboard between maximized and not', async () => {
    const dashboard = new BrowserWindow();
    registerWindowHandlers(manager(dashboard), { running: true });

    await expect(invokeIpc('maximize-window')).resolves.toBeUndefined();
    expect(dashboard.isMaximized()).toBe(true);

    await invokeIpc('maximize-window');
    expect(dashboard.isMaximized()).toBe(false);
  });

  it('ignores a maximize request when the dashboard is gone', async () => {
    registerWindowHandlers(manager(null), { running: true });
    await expect(invokeIpc('maximize-window')).resolves.toBeUndefined();
  });

  it('reports the dashboard state, and "not maximized" when there is none', async () => {
    const dashboard = new BrowserWindow();
    const windowManager = manager(dashboard);
    registerWindowHandlers(windowManager, { running: true });

    await expect(invokeIpc('is-window-maximized')).resolves.toBe(false);
    dashboard.maximized = true;
    await expect(invokeIpc('is-window-maximized')).resolves.toBe(true);

    windowManager.getMainWindow.mockReturnValue(null);
    await expect(invokeIpc('is-window-maximized')).resolves.toBe(false);
  });
});
