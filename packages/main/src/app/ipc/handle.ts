import type { IpcMessages, IpcRequests } from '@akagi-ng/shared/ipc';
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

export function handle<C extends keyof IpcRequests>(
  channel: C,
  handler: (
    event: IpcMainInvokeEvent,
    ...args: IpcRequests[C]['args']
  ) => IpcRequests[C]['result'] | Promise<IpcRequests[C]['result']>,
) {
  ipcMain.handle(channel, handler);
}

export function onMessage<C extends keyof IpcMessages>(
  channel: C,
  listener: (event: IpcMainEvent, ...args: IpcMessages[C]) => void,
) {
  ipcMain.on(channel, listener);
  return () => {
    ipcMain.removeListener(channel, listener);
  };
}
