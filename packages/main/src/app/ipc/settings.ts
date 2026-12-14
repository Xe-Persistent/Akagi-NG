import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { Settings, SettingsPatch } from '@akagi-ng/shared/settings';
import { BrowserWindow, ipcMain, type WebContents } from 'electron';

import { createLogger, setLogLevel } from '../../logging/index.js';
import type { MitmProxyManager } from '../../services/capture/mitm-proxy.js';
import type { EngineService } from '../../services/engine/engine-service.js';
import { getSettingsManager } from '../../services/settings-manager.js';
import { errorMessage } from '../../shared/errors.js';
import { safeSend } from '../../shared/utils.js';
import type { WindowManager } from '../window-manager.js';

const logger = createLogger('IPC');

/** Settings reads/writes, plus applying what a change implies. */
export function registerSettingsHandlers(
  mitmProxyManager: Pick<MitmProxyManager, 'start' | 'stop' | 'running'>,
  windowManager: Pick<WindowManager, 'syncGameWindowProxy'>,
  engine: Pick<EngineService, 'refreshInferenceSource'>,
) {
  const settings = getSettingsManager();

  // Keep another IPC call from observing a tentative configuration or being
  // overwritten by a rollback while the proxy is binding its new port.
  let pending: Promise<unknown> = Promise.resolve();
  function enqueue<T>(run: () => T | Promise<T>): Promise<T> {
    const next = pending.then(run, run);
    pending = next;
    return next;
  }

  async function route(enabled: boolean) {
    if (enabled) await mitmProxyManager.start();
    await windowManager.syncGameWindowProxy(enabled);
  }

  async function save(sender: WebContents, write: () => Settings) {
    const before = settings.getSettings();
    const after = write();

    // A bind failure at startup leaves the preference intact. Saving the
    // same port after freeing it must be able to start the proxy again.
    const wasRunning = mitmProxyManager.running;
    const routeChanged =
      before.mitm.port !== after.mitm.port || before.mitm.upstream !== after.mitm.upstream;
    const changeProxy = after.mitm.enabled !== wasRunning || (wasRunning && routeChanged);
    let stopped = false;
    try {
      if (changeProxy) {
        await mitmProxyManager.stop();
        stopped = true;
        await route(after.mitm.enabled);
      }
      if (before.ot.online !== after.ot.online) engine.refreshInferenceSource();
    } catch (error) {
      settings.restoreSettings(before);
      if (stopped) {
        try {
          await mitmProxyManager.stop();
          await route(wasRunning);
        } catch (rollbackError) {
          throw new Error(
            `${errorMessage(error)}. Failed to restore the previous proxy: ${errorMessage(rollbackError)}`,
            { cause: rollbackError },
          );
        }
      }
      throw error;
    }

    if (before.log_level !== after.log_level) setLogLevel(after.log_level);
    if (before.locale !== after.locale) {
      for (const win of BrowserWindow.getAllWindows()) {
        // The sender gets this snapshot in its reply and may already have a newer edit.
        if (win.webContents !== sender) safeSend(win, 'locale-changed', after.locale);
      }
    }
    return after;
  }

  ipcMain.handle('settings:get', () => enqueue(() => settings.getSettings()));

  ipcMain.handle(
    'settings:update',
    async (event, updates: SettingsPatch): Promise<IpcResult<Settings>> => {
      try {
        const data = await enqueue(() =>
          save(event.sender, () => {
            settings.updateSettings(updates);
            return settings.getSettings();
          }),
        );
        return { success: true, data };
      } catch (error) {
        logger.error('Failed to update settings:', error);
        return { success: false, error: errorMessage(error) };
      }
    },
  );

  ipcMain.handle('settings:reset', (event) =>
    enqueue(() => save(event.sender, () => settings.resetSettings())),
  );

  ipcMain.handle('settings:get-models', () => settings.getAvailableModels());
}
