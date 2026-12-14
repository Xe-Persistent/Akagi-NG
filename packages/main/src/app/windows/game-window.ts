import type {
  GameLaunchFailure,
  GameLaunchResult,
  StartGameOptions,
} from '@akagi-ng/shared/desktop';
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
import { classifyLoadFailure } from './game-launch.js';

const logger = createLogger('GameWindow');

/** Hosts the game client and wires whichever capture path is configured. */
export class GameWindow {
  private window: BrowserWindow | null = null;
  private opening: Promise<GameLaunchResult> | null = null;

  constructor(private readonly engine?: EngineService) {}

  public get(): BrowserWindow | null {
    return isSafeWindow(this.window) ? this.window : null;
  }

  public async open({ url, useMitm }: StartGameOptions): Promise<GameLaunchResult> {
    const existing = this.get();
    if (existing) {
      if (this.opening) return this.opening;
      existing.focus();
      return { ok: true };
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
    });

    this.opening = this.initialize(window, url, useMitm);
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
      await (useMitm ? routeThroughMitmProxy(window) : routeDirect(window));
      if (closing || this.get() !== window) return { ok: true };
      if (!useMitm && this.engine) {
        const handler = new GameHandler(window.webContents, this.engine);
        handler.attach();
        window.once('closed', () => handler.detach());
      }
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
