import { createLogger } from '../../logging/index.js';
import { bridgeManager } from '../../protocol/bridge-manager.js';
import type { EngineService } from '../engine/engine-service.js';

const logger = createLogger('ConnectionTracker');

/**
 * Tracks the lifecycle of game websockets for a single capture path (CDP or MITM)
 * and reports the first open and the last close to the engine service, which owns
 * the connection state.
 */
export class ConnectionTracker {
  private readonly activeConnections = new Set<string>();

  constructor(
    private readonly engine: Pick<EngineService, 'clientConnected' | 'gameDisconnected'>,
  ) {}

  public has(id: string): boolean {
    return this.activeConnections.has(id);
  }

  public onConnectionOpened(id: string) {
    const isFirstConnection = this.activeConnections.size === 0;
    this.activeConnections.add(id);

    if (isFirstConnection) {
      logger.info(`Game client connected (${id})`);
      this.engine.clientConnected();
    }
  }

  public onConnectionClosed(id: string) {
    if (this.activeConnections.delete(id) && this.activeConnections.size === 0) this.disconnected();
  }

  /**
   * Called when the capture is torn down without close events (window closed,
   * debugger detached, ...), so the UI does not stay in the connected state.
   */
  public forceDisconnect() {
    if (this.activeConnections.size === 0) return;

    this.activeConnections.clear();
    this.disconnected();
  }

  private disconnected() {
    const gameEnded = bridgeManager.getCurrentBridge()?.gameEnded ?? false;
    logger.info(`All game connections closed (game ended: ${gameEnded})`);
    this.engine.gameDisconnected(gameEnded);
  }
}
