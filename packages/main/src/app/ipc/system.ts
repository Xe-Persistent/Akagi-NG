import { app, shell } from 'electron';

import { createLogger } from '../../logging/index.js';
import { engineStatus } from '../../services/engine-status.js';
import { updateMajsoulProtocol } from '../../services/protocol-updater.js';
import { resourceValidator } from '../../services/resource-validator.js';
import { isHttpUrl } from '../../shared/utils.js';
import type { UpdaterManager } from '../updater.js';
import { handle } from './handle.js';

const logger = createLogger('IPC');

/** System-level requests: shutdown, updates, bundled resources, protocol and links. */
export function registerSystemHandlers(updater: UpdaterManager) {
  // Shutdown is orchestrated by `ShutdownCoordinator` through `before-quit`, so
  // every quit path plays the same exit sequence.
  handle('request-shutdown', () => app.quit());

  // The update event is broadcast once, possibly before the badge exists.
  handle('app:update:get', () => updater.getAvailableVersion());

  handle('check-resource-status', () => resourceValidator.validate());

  // A window that opens mid-session asks for the current status instead of
  // waiting for the next change.
  handle('engine:status:get', () => engineStatus.get());

  handle('update-liqi', async () => {
    await updateMajsoulProtocol();
  });

  handle('open-external', async (_event, url) => {
    if (!isHttpUrl(url)) {
      logger.warn('Blocked invalid or non-HTTP URL for open-external');
      return false;
    }
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      logger.error('Failed to open external URL');
      return false;
    }
  });
}
