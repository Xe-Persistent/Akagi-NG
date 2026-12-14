import { BrowserWindow, ipcMain } from 'electron';

import type { MitmProxyManager } from '../../services/capture/mitm-proxy.js';
import { isSafeWindow } from '../../shared/utils.js';
import type { WindowManager } from '../window-manager.js';
import type { GameLaunchResult, GameWindowOptions } from '../windows/game-launch.js';

/** Window controls and launching the game window. */
export function registerWindowHandlers(
  windowManager: WindowManager,
  proxy: Pick<MitmProxyManager, 'running'>,
) {
  ipcMain.handle('toggle-hud', (_event, show: boolean) => windowManager.toggleHudWindow(show));

  ipcMain.handle(
    'start-game',
    async (_event, options: GameWindowOptions): Promise<GameLaunchResult> => {
      // If the port was already occupied, the listener belongs to another app.
      if (options.useMitm && !proxy.running) return { ok: false, reason: 'proxy' };
      return windowManager.createGameWindow(options);
    },
  );

  ipcMain.handle('minimize-window', () => {
    windowManager.getMainWindow()?.minimize();
    return true;
  });

  // Closing a window means hiding it: the app lives on in the tray.
  ipcMain.handle('close-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (isSafeWindow(win)) {
      win.close();
    }
    return true;
  });

  ipcMain.handle('maximize-window', (_event, type?: 'dashboard' | 'game') => {
    const win = type === 'game' ? windowManager.getGameWindow() : windowManager.getMainWindow();
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
    return true;
  });

  ipcMain.handle('is-window-maximized', () => {
    return windowManager.getMainWindow()?.isMaximized() ?? false;
  });
}
