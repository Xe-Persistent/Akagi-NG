/**
 * How the proxy reports the end of a game socket.
 *
 * mockttp fires `websocket-close` only for a clean shutdown and reports an
 * unclean one (close code 1006 — the game window killed, the page reloaded, the
 * network dropped) as `abort`. Both have to reach the tracker, or a player who
 * closes the window is never told the connection went away.
 *
 * The host has to look like a Majsoul gateway for the tracker to accept it, so
 * `dns.lookup` is pointed at the local upstream for the duration.
 */
import dns from 'node:dns';
import { createServer, request, type Server } from 'node:http';

import { HttpProxyAgent } from 'http-proxy-agent';
import * as mockttp from 'mockttp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { ConnectionTracker } from '../../src/services/capture/connection-tracker.js';
import { trackGameSockets } from '../../src/services/capture/mitm-proxy.js';

const GAME_HOST = 'game.maj-soul.com';

const engine = { clientConnected: vi.fn(), gameDisconnected: vi.fn() };
const tracker = new ConnectionTracker(engine);
const opened = vi.spyOn(tracker, 'onConnectionOpened');
const closed = vi.spyOn(tracker, 'onConnectionClosed');

let upstream: Server;
let wss: WebSocketServer;
let proxy: mockttp.Mockttp;
let upstreamPort = 0;
const originalLookup = dns.lookup;

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: unknown,
  family?: number,
) => void;

/** Resolves the game host locally; everything else keeps the real resolver. */
function useLocalGameHost() {
  dns.lookup = ((hostname: string, options: unknown, callback: unknown) => {
    const done = (typeof options === 'function' ? options : callback) as LookupCallback;
    if (hostname === GAME_HOST) {
      if ((options as { all?: boolean } | undefined)?.all === true) {
        done(null, [{ address: '127.0.0.1', family: 4 }]);
      } else {
        done(null, '127.0.0.1', 4);
      }
      return;
    }
    (originalLookup as (...args: unknown[]) => void)(hostname, options, callback);
  }) as typeof dns.lookup;
}

beforeAll(async () => {
  upstream = createServer();
  wss = new WebSocketServer({
    server: upstream,
    verifyClient: ({ req }, accept) => accept(req.url !== '/forbidden', 403),
  });
  wss.on('connection', (socket) => socket.on('message', (message) => socket.send(message)));
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstream.address() as { port: number }).port;

  useLocalGameHost();

  proxy = mockttp.getLocal({ recordTraffic: false });
  await trackGameSockets(proxy, tracker, {});
  await proxy.start(0);
});

afterAll(async () => {
  dns.lookup = originalLookup;
  await proxy?.stop();
  wss?.close();
  await new Promise<void>((resolve) => upstream?.close(() => resolve()));
});

function connect(host = GAME_HOST, path = '/ws'): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${host}:${upstreamPort}${path}`, {
      agent: new HttpProxyAgent(`http://127.0.0.1:${proxy.port}`),
    });
    socket.on('open', () => resolve(socket));
    socket.on('error', reject);
  });
}

/** Lets the proxy's own event callbacks (dispatched on `setImmediate`) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

beforeEach(() => {
  tracker.forceDisconnect();
  vi.clearAllMocks();
});

describe('tracking game sockets through the MITM proxy', () => {
  it('keeps rejected upgrades out of the connection count', async () => {
    await expect(connect(GAME_HOST, '/forbidden')).rejects.toThrow('403');
    const socket = await connect();
    socket.terminate();
    await vi.waitFor(() => expect(engine.gameDisconnected).toHaveBeenCalledTimes(1));

    expect(opened).toHaveBeenCalledTimes(1);
    expect(closed.mock.calls).toEqual(opened.mock.calls);
  });

  it('tracks the first frame in both directions without retaining the handshake', async () => {
    const frames: Buffer[] = [];
    const receive = ({ streamId, content }: mockttp.WebSocketMessage) => {
      if (tracker.has(streamId)) frames.push(Buffer.from(content));
    };
    await proxy.on('websocket-message-received', receive);
    await proxy.on('websocket-message-sent', receive);
    const socket = await connect();
    const payload = Buffer.from([0, 42, 255]);
    try {
      socket.send(payload);
      await vi.waitFor(() => expect(frames).toEqual([payload, payload]));
    } finally {
      socket.terminate();
    }
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    const [endpoint] = await proxy.getMockedEndpoints();
    expect(await endpoint!.getSeenRequests()).toEqual([]);
  });

  it('reports a clean close', async () => {
    const socket = await connect();
    await new Promise<void>((resolve) => {
      socket.on('close', resolve);
      socket.close(1000, 'bye');
    });
    await settle();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(closed.mock.calls).toEqual(opened.mock.calls);
    expect(engine.gameDisconnected).toHaveBeenCalledTimes(1);
  });

  it('reports an unclean close, which mockttp sends as an abort', async () => {
    const socket = await connect();
    socket.terminate();
    await settle();

    expect(opened).toHaveBeenCalledTimes(1);
    expect(closed.mock.calls).toEqual(opened.mock.calls);
    expect(engine.gameDisconnected).toHaveBeenCalledTimes(1);
  });

  it('ignores other hosts and late aborts after a capture restarts', async () => {
    const game = await connect();
    const other = await connect('127.0.0.1');
    await settle();
    expect(opened).toHaveBeenCalledTimes(1);
    const [first] = opened.mock.calls[0]!;
    expect(tracker.has(first)).toBe(true);
    tracker.forceDisconnect();
    expect(tracker.has(first)).toBe(false);
    const next = await connect();
    game.terminate();
    other.terminate();
    await settle();
    expect(opened).toHaveBeenCalledTimes(2);
    expect(closed).not.toHaveBeenCalled();
    expect(engine.clientConnected).toHaveBeenCalledTimes(2);
    expect(engine.gameDisconnected).toHaveBeenCalledTimes(1);
    next.terminate();
    await settle();
    expect(closed).toHaveBeenCalledExactlyOnceWith(opened.mock.calls[1]![0]);
    expect(engine.gameDisconnected).toHaveBeenCalledTimes(2);
  });

  it('ignores an aborted request that was never a game socket', async () => {
    // The upstream has no HTTP handler, so this request aborts with its own id —
    // which was never tracked and must not be reported as a socket close.
    const req = request({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'GET',
      path: `http://${GAME_HOST}:${upstreamPort}/`,
      headers: { host: GAME_HOST },
    });
    req.on('error', () => undefined);
    req.end();
    await settle();
    req.destroy();
    await settle();

    expect(opened).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });
});
