import { EventEmitter } from 'node:events';

import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameHandler } from '../../src/services/capture/game-handler.js';
import type { EngineService } from '../../src/services/engine/engine-service.js';

/** Stands in for `webContents.debugger`, including the `detach` event. */
class FakeDebugger extends EventEmitter {
  public attachCalls = 0;
  public attached = false;
  public sendCommand = vi.fn(async () => ({}));

  attach() {
    this.attachCalls += 1;
    this.attached = true;
  }

  detach() {
    this.attached = false;
    this.emit('detach', {}, 'target closed');
  }

  isAttached() {
    return this.attached;
  }
}

/**
 * Only the surface `GameHandler` touches: event subscription, a liveness check
 * and the debugger API.
 */
function makeContents() {
  const events = new EventEmitter();
  const debuggerApi = new FakeDebugger();
  const contents = {
    debugger: debuggerApi,
    isDestroyed: () => false,
    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),
  } as unknown as WebContents;

  return { contents, events, debuggerApi };
}

const engine = {} as unknown as EngineService;

describe('the CDP capture handler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('enables network inspection so frames are reported at all', async () => {
    const { contents, debuggerApi } = makeContents();

    new GameHandler(contents, engine).attach();

    expect(debuggerApi.sendCommand).toHaveBeenCalledWith('Network.enable');
  });

  it('re-attaches after a reload drops the debugger session', async () => {
    const { contents, events, debuggerApi } = makeContents();
    const handler = new GameHandler(contents, engine);

    handler.attach();
    expect(debuggerApi.attachCalls).toBe(1);

    debuggerApi.detach();
    events.emit('did-finish-load');
    await vi.advanceTimersByTimeAsync(600);

    expect(debuggerApi.attachCalls).toBe(2);
  });

  // Switching to MITM detaches the handler; a later reload must not silently
  // resume CDP capture next to the proxy, which would ingest every frame twice.
  it('never re-attaches once detached, even when the page reloads', async () => {
    const { contents, events, debuggerApi } = makeContents();
    const handler = new GameHandler(contents, engine);

    handler.attach();
    handler.detach();

    events.emit('did-finish-load');
    await vi.advanceTimersByTimeAsync(600);

    expect(debuggerApi.attachCalls).toBe(1);
  });

  it('releases every listener and pending retry while preserving other owners', async () => {
    const { contents, debuggerApi, events } = makeContents();
    const observer = vi.fn();
    debuggerApi.on('message', observer);
    debuggerApi.on('detach', observer);

    const handler = new GameHandler(contents, engine);
    handler.attach();
    handler.attach();
    expect(events.listenerCount('render-process-gone')).toBe(1);
    expect(debuggerApi.listenerCount('message')).toBe(2);
    debuggerApi.detach();
    events.emit('did-finish-load');
    handler.detach();
    await vi.runAllTimersAsync();

    expect(debuggerApi.attachCalls).toBe(1);
    expect(events.eventNames()).toEqual([]);
    expect(debuggerApi.listeners('message')).toEqual([observer]);
    expect(debuggerApi.listeners('detach')).toEqual([observer]);
  });

  it('does not detach a debugger that was attached by another owner', () => {
    const { contents, debuggerApi } = makeContents();
    debuggerApi.attach();
    const handler = new GameHandler(contents, engine);
    handler.attach();
    expect(debuggerApi.listenerCount('message')).toBe(1);
    handler.detach();
    expect(debuggerApi.isAttached()).toBe(true);
    expect(debuggerApi.listenerCount('message')).toBe(0);
  });

  it('leaves no listeners after a debugger attach error', () => {
    const { contents, debuggerApi, events } = makeContents();
    vi.spyOn(debuggerApi, 'attach').mockImplementation(() => {
      throw new Error('target closed');
    });
    expect(() => new GameHandler(contents, engine).attach()).toThrow('target closed');
    expect(events.eventNames()).toEqual([]);
    expect(debuggerApi.eventNames()).toEqual([]);
  });

  it('stays detached after disposal is followed by another attach call', async () => {
    const { contents, debuggerApi } = makeContents();
    const handler = new GameHandler(contents, engine);

    handler.attach();
    handler.detach();
    handler.attach();

    expect(debuggerApi.attachCalls).toBe(1);
  });
});
