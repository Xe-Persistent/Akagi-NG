import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { registerIpcHandlers } from '../../src/app/ipc/index.js';
import type { UpdaterManager } from '../../src/app/updater.js';
import type { WindowManager } from '../../src/app/window-manager.js';
import type { MitmProxyManager } from '../../src/services/capture/mitm-proxy.js';
import type { EngineService } from '../../src/services/engine/engine-service.js';
import { handledChannels, resetIpcListeners } from '../electron-stub.js';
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

  function registered(): string[] {
    resetIpcListeners();
    registerIpcHandlers(
      {
        syncGameWindowProxy: async () => {},
        toggleHudWindow: async () => true,
      } as unknown as WindowManager,
      { refreshInferenceSource: () => {} } as unknown as EngineService,
      { start: async () => {}, stop: async () => {} } as unknown as MitmProxyManager,
      { getAvailableVersion: () => null } as unknown as UpdaterManager,
    );
    return handledChannels().sort();
  }

  it('registers exactly the requests the renderer invokes', () => {
    const invoked = rendererChannels();
    expect(invoked).toContain('settings:get');
    expect(invoked).toContain('online:redeem');
    expect(registered()).toEqual(invoked);
  });
});
