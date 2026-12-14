import { BrowserWindow } from 'electron';

import type { MitmProxyManager } from '../../services/capture/mitm-proxy.js';
import { isHttpUrl, isSafeWindow } from '../../shared/utils.js';
import type { WindowManager } from '../window-manager.js';
import { handle } from './handle.js';

/** Window controls and launching the game window. */
export function registerWindowHandlers(
  windowManager: WindowManager,
  proxy?: Pick<MitmProxyManager, 'running'>,
) {
  handle(
    'toggle-hud',
    (_event, show) => typeof show === 'boolean' && windowManager.toggleHudWindow(show),
  );

  handle('start-game', (_event, options) => {
    if (!isHttpUrl(options?.url)) return { ok: false, reason: 'url' };
    // If the port was already occupied, the listener belongs to another app.
    if (
      typeof options.useMitm !== 'boolean' ||
      (options.useMitm && !proxy?.running && !windowManager.getGameWindow())
    ) {
      return { ok: false, reason: 'proxy' };
    }
    return windowManager.createGameWindow(options);
  });

  handle('minimize-window', () => {
    windowManager.getMainWindow()?.minimize();
  });

  // Closing a window means hiding it: the app lives on in the tray.
  handle('close-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (isSafeWindow(win)) win.close();
  });

  handle('maximize-window', () => {
    const win = windowManager.getMainWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  handle('is-window-maximized', () => windowManager.getMainWindow()?.isMaximized() ?? false);
}
