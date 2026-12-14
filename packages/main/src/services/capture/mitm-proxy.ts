import type { Mockttp } from 'mockttp';
import * as mockttp from 'mockttp';

import { createLogger } from '../../logging/index.js';
import { bridgeManager } from '../../protocol/bridge-manager.js';
import { getCertificatesDir } from '../../shared/paths.js';
import { MAJSOUL_CLIENT_HOSTS, MAJSOUL_DOMAINS } from '../../shared/schema/platforms.js';
import type { EngineService } from '../engine/engine-service.js';
import { getSettingsManager } from '../settings-manager.js';
import { ensureCertificates } from './certificates.js';
import { ConnectionTracker } from './connection-tracker.js';
import { ingestCapturedFrame } from './frame-ingest.js';
import { isTelemetryBeacon, SLS_TLS_HOST } from './telemetry.js';

const logger = createLogger('MITMProxy');
const GAME_SOCKET_TAG = 'akagi-majsoul';

/**
 * Only Majsoul hosts and the Aliyun SLS analytics host are decrypted. Everything
 * else the client sends through this proxy is tunnelled untouched, so a
 * misconfigured system proxy cannot make Akagi-NG a general-purpose TLS
 * interception point.
 *
 * SLS is decrypted only so its beacons can be dropped. The built-in window
 * already cancels them in its own session; this leg covers an external browser
 * or game client routed through the proxy, which has no Electron session.
 *
 * The English client's origin is matched by exact host, never by the whole
 * `yo-star.com` publisher domain: that domain also serves unrelated Yostar
 * games, which must stay tunnelled.
 */
export const INTERCEPTED_TLS_HOSTS: { hostname: string }[] = [
  ...MAJSOUL_DOMAINS.map((domain) => ({ hostname: `*.${domain}` })),
  ...MAJSOUL_CLIENT_HOSTS.map((hostname) => ({ hostname })),
  { hostname: SLS_TLS_HOST },
];

/**
 * Options shared by both passthrough legs (websocket and request).
 *
 * `mirrorTlsFingerprint` is deliberately absent. It asks mockttp to replay the
 * client's ClientHello upstream through the optional native `tls-impersonate`
 * module, and that module aborts the whole Electron process on the first
 * upstream TLS connection — the game client's login — with no JS error and
 * nothing in the log. Node's default fingerprint is the safer trade.
 */
export function buildPassthroughOptions(upstream: string | undefined) {
  const proxyUrl = upstream?.trim();
  return proxyUrl ? { proxyConfig: { proxyUrl, noProxy: ['127.0.0.1', 'localhost'] } } : {};
}

/**
 * Request-leg options: the shared connection setup plus the telemetry drop.
 *
 * A beacon is answered locally with the same empty `200` the real endpoint
 * returns, so it never reaches Aliyun (or the user's upstream proxy). Keeping
 * this in the catch-all rule's `beforeRequest` matters: mockttp treats a rule
 * without a completion check as single-use unless it is the last matching one,
 * so a second rule could not be relied on to fire.
 */
export function buildRequestOptions(connection: ReturnType<typeof buildPassthroughOptions>) {
  return {
    ...connection,
    beforeRequest: (req: mockttp.CompletedRequest) => {
      if (!isTelemetryBeacon(req.url)) return;
      // The query string is the payload; only the endpoint belongs in a log.
      const { hostname, pathname } = new URL(req.url);
      logger.debug(`Blocked game telemetry beacon to ${hostname}${pathname}`);
      return { response: { statusCode: 200 } };
    },
  };
}

/**
 * Wires the proxy's socket lifecycle to a connection tracker.
 *
 * `websocket-close` fires **only for a clean shutdown**; mockttp reports an
 * unclean one (close code 1006 — the game window killed, the page reloaded, the
 * network dropped) as `abort` instead. A player closing the game window is
 * exactly that case, so listening to `websocket-close` alone left the connection
 * state stuck at `connected` and no `disconnected`/`left_game` notice ever
 * reached the UI.
 */
export async function trackGameSockets(
  server: Mockttp,
  tracker: ConnectionTracker,
  connection: ReturnType<typeof buildPassthroughOptions>,
): Promise<void> {
  await server
    .forAnyWebSocket()
    .matching(({ url, tags }) => {
      if (bridgeManager.getBridgeForUrl(url)) tags.push(GAME_SOCKET_TAG);
      return true;
    })
    .thenPassThrough(connection);

  await server.on('websocket-accepted', ({ id, tags }) => {
    if (!tags.includes(GAME_SOCKET_TAG)) return;
    logger.debug(`[MITM] WebSocket connection accepted (${id})`);
    tracker.onConnectionOpened(id);
  });

  const close = (id: string, how: 'closed' | 'aborted') => {
    if (!tracker.has(id)) return;
    logger.debug(`[MITM] WebSocket connection ${how} (${id})`);
    tracker.onConnectionClosed(id);
  };

  await server.on('websocket-close', (event) => close(event.streamId, 'closed'));
  await server.on('abort', (req) => close(req.id, 'aborted'));
}

export class MitmProxyManager {
  private server: Mockttp | null = null;
  /** Set while a start attempt is in flight, so concurrent callers share it. */
  private startTask: Promise<void> | null = null;
  private readonly connectionTracker: ConnectionTracker;

  constructor(private engine: EngineService) {
    this.connectionTracker = new ConnectionTracker(engine);
  }

  public get running(): boolean {
    return this.server !== null;
  }
  public start(): Promise<void> {
    this.startTask ??= this.startOnce().finally(() => {
      this.startTask = null;
    });
    return this.startTask;
  }

  private async startOnce() {
    if (this.server) return;

    const settings = getSettingsManager().getSettings();
    if (!settings.mitm.enabled) {
      logger.info('MITM Proxy is disabled in settings. Skipping startup.');
      return;
    }

    const { keyPath, pemPath } = await ensureCertificates(getCertificatesDir());

    const server = mockttp.getLocal({
      recordTraffic: false,
      https: {
        keyPath,
        certPath: pemPath,
        tlsInterceptOnly: INTERCEPTED_TLS_HOSTS,
      },
    });

    try {
      // Game traffic can be chained through a proxy the user already runs.
      const connectionOptions = buildPassthroughOptions(settings.mitm.upstream);
      const requestOptions = buildRequestOptions(connectionOptions);
      if (connectionOptions.proxyConfig)
        logger.info('Forwarding traffic through an upstream proxy.');

      // Rules must be installed before the proxy accepts traffic.
      await trackGameSockets(server, this.connectionTracker, connectionOptions);

      // Both directions of a Majsoul socket are parsed; nothing else is touched.
      await server.on('websocket-message-received', (msg) => void this.handleMessage(msg));
      await server.on('websocket-message-sent', (msg) => void this.handleMessage(msg));

      await server.forAnyRequest().thenPassThrough(requestOptions);

      await server.start(settings.mitm.port);
      this.server = server;
      logger.info(`MITM Proxy started on port ${settings.mitm.port}`);
    } catch (error) {
      // The bind may have failed before the server acquired a listener.
      await server.stop().catch(() => undefined);
      this.connectionTracker.forceDisconnect();
      throw error;
    }
  }

  private async handleMessage(msg: mockttp.WebSocketMessage) {
    if (!this.connectionTracker.has(msg.streamId)) return;

    const bridge = bridgeManager.getCurrentBridge();
    if (!bridge) return;

    await ingestCapturedFrame(this.engine, bridge, Buffer.from(msg.content), 'MITM');
  }

  public async stop() {
    // A start still in flight must settle before there is a server to stop.
    await this.startTask?.catch(() => undefined);
    if (!this.server) return;
    logger.info('Stopping MITM Proxy...');
    await this.server.stop();
    this.server = null;
    this.connectionTracker.forceDisconnect();
    logger.info('MITM Proxy stopped.');
  }
}
