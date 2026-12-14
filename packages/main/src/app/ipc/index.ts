import type { UpdaterManager } from '../updater.js';
import type { WindowManager } from '../window-manager.js';
import { registerOnlineHandlers } from './online.js';
import { type CaptureControls, registerSettingsHandlers } from './settings.js';
import { registerSystemHandlers } from './system.js';
import { registerWindowHandlers } from './windows.js';

/**
 * Registers the whole IPC surface, grouped by the domain each channel belongs to.
 */
export function registerIpcHandlers(
  windowManager: WindowManager,
  updaterManager: UpdaterManager,
  capture?: CaptureControls,
) {
  registerWindowHandlers(windowManager, capture?.mitm);
  const resetModels = registerSettingsHandlers(windowManager, capture);
  registerOnlineHandlers(capture?.engine, resetModels);
  registerSystemHandlers(updaterManager);
}
