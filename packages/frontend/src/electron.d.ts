import type { IpcBridge } from '@akagi-ng/shared/ipc';

declare global {
  interface Window {
    electron: IpcBridge;
  }
}
