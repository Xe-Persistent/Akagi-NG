import { app, BrowserWindow, screen } from 'electron';

import { createLogger } from '../../logging/index.js';
import { forwardRendererConsole } from '../../services/renderer-console.js';
import {
  DEV_HUD_URL,
  HUD_MAX_HEIGHT,
  HUD_MAX_WIDTH,
  HUD_MIN_HEIGHT,
  HUD_MIN_WIDTH,
  HUD_WINDOW_HEIGHT,
  HUD_WINDOW_WIDTH,
} from '../../shared/constants.js';
import { getPreloadPath, getRendererPath } from '../../shared/paths.js';
import { isSafeWindow } from '../../shared/utils.js';

const logger = createLogger('HudWindow');

/** The always-on-top overlay window that shows the recommendations. */
export class HudWindow {
  private window: BrowserWindow | null = null;
  private loading: Promise<void> | null = null;
  private lastPosition: { x: number; y: number } | null = null;

  constructor(
    private readonly shouldHideOnClose: () => boolean,
    /** Lets the dashboard keep its toggle button in sync. */
    private readonly onVisibilityChanged: (visible: boolean) => void,
  ) {}

  public get(): BrowserWindow | null {
    return isSafeWindow(this.window) ? this.window : null;
  }

  /** Creates the overlay if needed; the window is created hidden and preloaded. */
  public async ensure(): Promise<void> {
    if (this.loading) return this.loading;
    if (this.get()) return;

    const { width } = screen.getPrimaryDisplay().workAreaSize;
    const window = new BrowserWindow({
      x: this.lastPosition?.x ?? width - (HUD_WINDOW_WIDTH + 20),
      y: this.lastPosition?.y ?? 100,
      width: HUD_WINDOW_WIDTH,
      height: HUD_WINDOW_HEIGHT,
      minWidth: HUD_MIN_WIDTH,
      minHeight: HUD_MIN_HEIGHT,
      maxWidth: HUD_MAX_WIDTH,
      maxHeight: HUD_MAX_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      show: false,
      hasShadow: false,
      resizable: true,
      webPreferences: {
        preload: getPreloadPath(),
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    this.window = window;

    this.registerWindowEvents(window);
    const task = this.load(window);
    this.loading = task;
    await task;
    if (this.loading === task) this.loading = null;
  }

  private async load(window: BrowserWindow) {
    try {
      window.setAlwaysOnTop(true, 'screen-saver');
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      window.setAspectRatio(16 / 9);
      forwardRendererConsole(window, 'HUD');
      if (app.isPackaged) {
        await window.loadFile(getRendererPath('index.html'), { hash: '/hud' });
      } else {
        await window.loadURL(DEV_HUD_URL);
      }
    } catch (error) {
      logger.error('Failed to load HUD:', error);
      if (isSafeWindow(window)) window.destroy();
    }
  }

  public async setVisible(visible: boolean): Promise<boolean> {
    if (!visible && !this.get()) return true;
    await this.ensure();
    const window = this.get();
    if (!visible) {
      if (window?.isVisible()) {
        window.hide();
        this.onVisibilityChanged(false);
      }
      return true;
    }
    if (!window) {
      this.onVisibilityChanged(false);
      return false;
    }

    if (!window.isVisible()) {
      // Hide the initial layout shift behind a short fade.
      window.setOpacity(0);
      window.show();
      setTimeout(() => {
        if (isSafeWindow(window)) {
          window.setOpacity(1);
        }
      }, 50);
    }
    window.focus();
    this.onVisibilityChanged(true);
    return true;
  }

  private registerWindowEvents(window: BrowserWindow) {
    window.on('moved', () => {
      if (isSafeWindow(window)) {
        const [x = 0, y = 0] = window.getPosition();
        this.lastPosition = { x, y };
      }
    });

    window.on('close', (event) => {
      if (!this.shouldHideOnClose()) return;

      event.preventDefault();
      window.hide();
      this.onVisibilityChanged(false);
    });

    window.on('closed', () => {
      if (this.window === window) {
        this.window = null;
        this.loading = null;
      }
    });
  }
}
