import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { registerIpcHandlers } from '../../src/app/ipc/index.js';
import type { CaptureControls } from '../../src/app/ipc/settings.js';
import { UpdaterManager } from '../../src/app/updater.js';
import { WindowManager } from '../../src/app/window-manager.js';
import { handledChannels, invokeIpc, resetIpcListeners } from '../electron-stub.js';
import { useTempProjectRootForFile } from '../project-root.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const API_DIR = join(repoRoot, 'packages', 'frontend', 'src', 'api');

function rendererChannels(): string[] {
  const channels = new Set<string>();

  for (const file of readdirSync(API_DIR)) {
    if (!file.endsWith('.ts')) continue;
    const source = readFileSync(join(API_DIR, file), 'utf8');

    for (const match of source.matchAll(/\binvoke\(\s*['"]([^'"]+)['"]/g)) {
      channels.add(match[1]!);
    }
  }

  return [...channels].sort();
}

describe('the IPC channel surface', () => {
  useTempProjectRootForFile('akagi-ipc-contract');

  function registered(capture?: CaptureControls): string[] {
    resetIpcListeners();
    const windows = new WindowManager();
    registerIpcHandlers(windows, new UpdaterManager(windows), capture);
    return handledChannels().sort();
  }

  it('registers the same requests with and without live capture', async () => {
    const invoked = rendererChannels();
    expect(invoked).toContain('settings:get');
    expect(invoked).toContain('online:redeem');
    const capture = {
      engine: { refreshInferenceSource: vi.fn() },
      mitm: { running: false, start: async () => {}, stop: async () => {} },
    };
    expect(registered(capture)).toEqual(invoked);
    await invokeIpc('settings:update', { id: 1 }, { ot: { online: true } });
    expect(capture.engine.refreshInferenceSource).toHaveBeenCalledOnce();

    expect(registered()).toEqual(invoked);
    await invokeIpc('settings:reset');
    expect(capture.engine.refreshInferenceSource).toHaveBeenCalledOnce();
  });

  it('keeps account management available without routing to a missing proxy', async () => {
    registered();
    await expect(invokeIpc('online:clear-key')).resolves.toMatchObject({
      success: true,
      data: { configured: false },
    });
    await expect(
      invokeIpc('start-game', { id: 1 }, { url: 'https://game.test', useMitm: true }),
    ).resolves.toEqual({ ok: false, reason: 'proxy' });
  });
});
