import type { GameLaunchFailure, GameLaunchResult } from '@akagi-ng/shared/desktop';
import { BrowserWindow, nativeTheme } from 'electron';

import { createLogger } from '../../logging/index.js';
import { GameHandler } from '../../services/capture/game-handler.js';
import {
  GAME_PARTITION,
  hardenGameSession,
  routeDirect,
  routeThroughMitmProxy,
} from '../../services/capture/game-session.js';
import type { EngineService } from '../../services/engine/engine-service.js';
import { GAME_WINDOW_HEIGHT, GAME_WINDOW_WIDTH } from '../../shared/constants.js';
import { isSafeWindow } from '../../shared/utils.js';
import { classifyLoadFailure, type GameWindowOptions } from './game-launch.js';

const logger = createLogger('GameWindow');

/** Hosts the game client and wires whichever capture path is configured. */
export class GameWindow {
  private window: BrowserWindow | null = null;
  private opening: Promise<GameLaunchResult> | null = null;
  private gameHandler: GameHandler | null = null;

  constructor(private readonly engine: EngineService) {}

  public get(): BrowserWindow | null {
    return isSafeWindow(this.window) ? this.window : null;
  }

  public async open({ url, useMitm }: GameWindowOptions): Promise<GameLaunchResult> {
    const existing = this.get();
    if (existing) {
      if (this.opening) return this.opening;
      existing.focus();
      return { ok: true };
    }

    if (!url) {
      logger.warn('No URL provided for the game window.');
      return { ok: false, reason: 'url' };
    }

    const window = new BrowserWindow({
      width: GAME_WINDOW_WIDTH,
      height: GAME_WINDOW_HEIGHT,
      useContentSize: true,
      maximizable: true,
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#18181b' : '#ffffff',
      webPreferences: {
        partition: GAME_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    this.window = window;

    window.on('closed', () => {
      if (this.window !== window) return;
      this.window = null;
      this.opening = null;
      this.gameHandler?.detach();
      this.gameHandler = null;
    });

    this.opening = this.initialize(window, url, useMitm ?? false);
    try {
      return await this.opening;
    } finally {
      if (this.window === window) this.opening = null;
    }
  }

  private async initialize(
    window: BrowserWindow,
    url: string,
    useMitm: boolean,
  ): Promise<GameLaunchResult> {
    // Closing a window cancels navigation before Electron marks it destroyed.
    let closing = false;
    window.on('close', () => {
      closing = true;
    });
    let setup: GameLaunchFailure | undefined = 'url';
    try {
      this.registerWindowEvents(window);
      hardenGameSession(window);
      if (useMitm) setup = 'proxy';
      await this.syncProxy(useMitm);
      if (closing || this.get() !== window) return { ok: true };
      setup = undefined;
      await window.loadURL(url);
      return { ok: true };
    } catch (error) {
      const reason = classifyLoadFailure(error, {
        closing,
        destroyed: window.isDestroyed(),
        setup,
      });
      if (!reason) return { ok: true };
      logger.error(`Failed to open the game window (${reason}):`, error);
      window.destroy();
      return { ok: false, reason };
    }
  }

  /**
   * Applies the proxy the current mode needs: MITM points the window at our
   * loopback proxy, CDP clears one left behind by an earlier MITM run. The
   * capture path follows, so CDP and MITM never observe the same socket.
   * Called on open and again whenever the proxy settings change.
   */
  public async syncProxy(useMitm: boolean): Promise<void> {
    const window = this.get();
    if (!window) return;

    logger.info(`Applying game proxy settings (mitm: ${useMitm})`);
    await (useMitm ? routeThroughMitmProxy(window) : routeDirect(window));
    if (this.get() !== window) return;

    if (useMitm) {
      this.gameHandler?.detach();
      this.gameHandler = null;
    } else if (!this.gameHandler) {
      const handler = new GameHandler(window.webContents, this.engine);
      handler.attach();
      this.gameHandler = handler;
    }
  }

  private registerWindowEvents(window: BrowserWindow) {
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (!/^https?:/i.test(url)) return { action: 'deny' };

      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: nativeTheme.shouldUseDarkColors ? '#18181b' : '#ffffff',
        },
      };
    });

    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F11') {
        window.setFullScreen(!window.isFullScreen());
        event.preventDefault();
      }
    });
  }
}
