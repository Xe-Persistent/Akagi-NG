import type { Settings, SettingsPatch } from '@akagi-ng/shared/settings';
import { BrowserWindow, type WebContents } from 'electron';

import { createLogger, setLogLevel } from '../../logging/index.js';
import type { MitmProxyManager } from '../../services/capture/mitm-proxy.js';
import type { EngineService } from '../../services/engine/engine-service.js';
import { getSettingsManager } from '../../services/settings-manager.js';
import { broadcastToWindows } from '../../shared/broadcast.js';
import { errorMessage } from '../../shared/errors.js';
import { safeSend } from '../../shared/utils.js';
import type { WindowManager } from '../window-manager.js';
import { handle } from './handle.js';

const logger = createLogger('IPC');

export interface CaptureControls {
  mitm: Pick<MitmProxyManager, 'start' | 'stop' | 'running'>;
  engine: Pick<EngineService, 'refreshInferenceSource'>;
}

/** Settings reads/writes, plus applying what a change implies. */
export function registerSettingsHandlers(
  windowManager: Pick<WindowManager, 'syncGameWindowProxy'>,
  capture?: CaptureControls,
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

  async function applyCaptureSettings(before: Settings, after: Settings, patch?: SettingsPatch) {
    if (!capture) return;
    const { mitm, engine } = capture;

    async function route(enabled: boolean) {
      if (enabled) await mitm.start();
      await windowManager.syncGameWindowProxy(enabled);
    }

    // A bind failure at startup leaves the preference intact. Saving the
    // same port after freeing it must be able to start the proxy again.
    const wasRunning = mitm.running;
    const routeChanged =
      before.mitm.port !== after.mitm.port || before.mitm.upstream !== after.mitm.upstream;
    const changeProxy =
      (!patch || patch.mitm) && (after.mitm.enabled !== wasRunning || (wasRunning && routeChanged));
    let stopped = false;
    try {
      if (changeProxy) {
        await mitm.stop();
        stopped = true;
        await route(after.mitm.enabled);
      }
      if (before.ot.online !== after.ot.online) engine.refreshInferenceSource();
    } catch (error) {
      settings.restoreSettings(before);
      if (stopped) {
        try {
          await mitm.stop();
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
  }

  async function save(sender: WebContents, patch?: SettingsPatch) {
    const before = settings.getSettings();
    const after = patch ? settings.updateSettings(patch) : settings.resetSettings();
    await applyCaptureSettings(before, after, patch);

    if (before.log_level !== after.log_level) setLogLevel(after.log_level);
    if (before.locale !== after.locale) {
      for (const win of BrowserWindow.getAllWindows()) {
        // The sender gets this snapshot in its reply and may already have a newer edit.
        if (win.webContents !== sender) safeSend(win, 'locale-changed', after.locale);
      }
    }
    return after;
  }

  handle('settings:get', () => enqueue(() => settings.getSettings()));

  handle('settings:update', async (event, updates) => {
    try {
      const patch = settings.parsePatch(updates);
      const data = await enqueue(() => save(event.sender, patch));
      return { success: true, data };
    } catch (error) {
      logger.error('Failed to update settings:', error);
      return { success: false, error: errorMessage(error) };
    }
  });

  handle('settings:reset', (event) => enqueue(() => save(event.sender)));

  handle('settings:get-models', () => settings.getAvailableModels());

  return function resetOnlineModels() {
    return enqueue(() => {
      const { model_3p, model_4p } = settings.getSettings().ot;
      if (model_3p || model_4p) {
        settings.updateSettings({ ot: { model_3p: '', model_4p: '' } });
      }
      // A window can still have an unsaved selection when both stored slots are empty.
      broadcastToWindows('online:models-reset');
    });
  };
}
