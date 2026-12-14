import type {
  RenderProcessGoneDetails,
  WebContents,
  WebContentsDidStartNavigationEventParams,
} from 'electron';

import { createLogger } from '../../logging/index.js';
import { bridgeManager } from '../../protocol/bridge-manager.js';
import type { EngineService } from '../engine/engine-service.js';
import { ConnectionTracker } from './connection-tracker.js';
import { ingestCapturedFrame } from './frame-ingest.js';

const logger = createLogger('GameHandler');

interface WebSocketFrame {
  requestId: string;
  response?: {
    payloadData?: string;
    opcode?: number;
  };
}

export class GameHandler {
  private state: 'new' | 'listening' | 'disposed' = 'new';
  private ownsDebugger = false;
  private retry?: ReturnType<typeof setTimeout>;
  private readonly connectionTracker: ConnectionTracker;

  constructor(
    private readonly webContents: WebContents,
    private readonly engine: EngineService,
  ) {
    this.connectionTracker = new ConnectionTracker(engine);
  }

  public attach(): void {
    if (this.state !== 'new' || this.webContents.isDestroyed()) return;
    this.state = 'listening';
    this.webContents.on('render-process-gone', this.onRendererGone);
    this.webContents.on('did-start-navigation', this.onNavigation);
    this.webContents.on('did-finish-load', this.onDidFinishLoad);
    this.webContents.debugger.on('detach', this.onDebuggerDetached);
    this.webContents.debugger.on('message', this.onDebuggerMessage);
    try {
      this.enableCapture();
    } catch (error) {
      this.detach();
      throw error;
    }
  }

  private enableCapture() {
    const cdp = this.webContents.debugger;
    if (!cdp.isAttached()) {
      cdp.attach('1.3');
      this.ownsDebugger = true;
    }

    // Network.enable may only resolve after the first navigation.
    void cdp.sendCommand('Network.enable').catch((error) => {
      logger.warn('Failed to enable network inspection for game window:', error);
    });
  }

  private readonly onRendererGone = (_event: unknown, details: RenderProcessGoneDetails) => {
    logger.error(`Renderer process gone: ${details.reason} (${details.exitCode})`);
    this.connectionTracker.forceDisconnect();
  };

  private readonly onNavigation = ({
    isMainFrame,
    isSameDocument,
    url,
  }: WebContentsDidStartNavigationEventParams) => {
    if (isMainFrame && !isSameDocument) logger.info(`Main frame navigating to: ${url}`);
  };

  private readonly onDebuggerDetached = (_event: unknown, reason: string) => {
    logger.warn('Web debugger detached:', reason);
    this.ownsDebugger = false;
    this.connectionTracker.forceDisconnect();
  };

  private readonly onDidFinishLoad = () => {
    if (this.webContents.debugger.isAttached()) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      if (this.webContents.isDestroyed()) return;
      try {
        this.enableCapture();
      } catch (error) {
        logger.error('Failed to reattach web debugger:', error);
      }
    }, 500);
  };

  public detach() {
    this.state = 'disposed';
    clearTimeout(this.retry);
    this.connectionTracker.forceDisconnect();
    if (this.webContents.isDestroyed()) return;

    this.webContents.removeListener('render-process-gone', this.onRendererGone);
    this.webContents.removeListener('did-start-navigation', this.onNavigation);
    this.webContents.removeListener('did-finish-load', this.onDidFinishLoad);
    const cdp = this.webContents.debugger;
    cdp.removeListener('detach', this.onDebuggerDetached);
    cdp.removeListener('message', this.onDebuggerMessage);
    if (this.ownsDebugger && cdp.isAttached()) cdp.detach();
  }

  private readonly onDebuggerMessage = (_event: unknown, method: string, params: unknown) => {
    switch (method) {
      case 'Network.webSocketCreated': {
        const { requestId, url } = params as { requestId: string; url: string };
        if (bridgeManager.getBridgeForUrl(url))
          this.connectionTracker.onConnectionOpened(requestId);
        break;
      }
      case 'Network.webSocketClosed':
        this.connectionTracker.onConnectionClosed((params as { requestId: string }).requestId);
        break;
      case 'Network.webSocketFrameReceived':
      case 'Network.webSocketFrameSent':
        this.handleWebSocketFrame(params as WebSocketFrame);
    }
  };

  private handleWebSocketFrame({ requestId, response }: WebSocketFrame) {
    if (!this.connectionTracker.has(requestId) || !response?.payloadData) return;
    const bridge = bridgeManager.getCurrentBridge();
    if (!bridge) return;

    const buffer = Buffer.from(response.payloadData, response.opcode === 1 ? 'utf8' : 'base64');
    void ingestCapturedFrame(this.engine, bridge, buffer, 'CDP');
  }
}
