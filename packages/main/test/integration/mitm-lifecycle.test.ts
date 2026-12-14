import { once } from 'node:events';
import { createServer } from 'node:net';

import { expect, it } from 'vitest';

import { registerSettingsHandlers } from '../../src/app/ipc/settings.js';
import { WindowManager } from '../../src/app/window-manager.js';
import { MitmProxyManager } from '../../src/services/capture/mitm-proxy.js';
import { EngineService } from '../../src/services/engine/engine-service.js';
import { getSettingsManager } from '../../src/services/settings-manager.js';
import { dialogs, invokeIpc, resetIpcListeners } from '../electron-stub.js';
import { useTempProjectRootForFile } from '../project-root.js';

useTempProjectRootForFile('akagi-proxy-lifecycle');

it('rolls back a busy port and starts on the same port once it is free', async () => {
  const engine = new EngineService();
  const windows = new WindowManager(engine);
  const proxy = new MitmProxyManager(engine);
  const settings = getSettingsManager();
  const original = settings.getSettings();
  const busy = createServer();
  try {
    busy.listen(0);
    await once(busy, 'listening');
    const address = busy.address();
    if (!address || typeof address === 'string') throw new Error('Missing TCP listener');
    const mitm = { enabled: true, port: address.port };
    registerSettingsHandlers(windows, { mitm: proxy, engine });
    const enable = () => invokeIpc('settings:update', { id: 1 }, { mitm });

    expect(await enable()).toMatchObject({
      success: false,
      error: expect.stringContaining('EADDRINUSE'),
    });
    expect(proxy.running).toBe(false);
    expect(settings.getSettings()).toEqual(original);

    await windows.createGameWindow({ url: 'https://game.test/', useMitm: false });
    const game = windows.getGameWindow();
    expect.assert(game);
    expect(await enable()).toMatchObject({ success: true, data: { mitm } });
    expect(proxy.running).toBe(false);
    expect(dialogs.errorBoxes).toHaveLength(0);
    game.close();
    expect(await invokeIpc('settings:get')).toMatchObject({ mitm });
    expect(dialogs.errorBoxes.at(-1)?.content).toContain('EADDRINUSE');
    expect(proxy.running).toBe(false);

    await new Promise<void>((resolve) => busy.close(() => resolve()));
    expect(await enable()).toMatchObject({ success: true, data: { mitm } });
    expect(proxy.running).toBe(true);
    await invokeIpc('settings:reset');
    expect(proxy.running).toBe(false);
    expect(await enable()).toMatchObject({ success: true, data: { mitm } });
    expect(proxy.running).toBe(true);
  } finally {
    if (busy.listening) busy.close();
    dialogs.errorBoxes.length = 0;
    resetIpcListeners();
    await proxy.stop();
    engine.stop();
  }
});
