import type { IpcEvents } from '@akagi-ng/shared/ipc';
import { BrowserWindow } from 'electron';

import { safeSend } from './utils.js';

/** Sends an IPC message to every live window; the renderer picks the channels it cares about. */
export function broadcastToWindows<C extends keyof IpcEvents>(channel: C, ...args: IpcEvents[C]) {
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(win, channel, ...args);
  }
}
