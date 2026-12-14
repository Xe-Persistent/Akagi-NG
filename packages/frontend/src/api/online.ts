import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { OnlineReplies } from '@akagi-ng/shared/online';

import { errorMessage } from '@/lib/error';

/** IPC transport failures and service failures follow the same UI path. */
async function invoke<C extends keyof OnlineReplies>(
  channel: C,
  ...args: unknown[]
): Promise<IpcResult<OnlineReplies[C]>> {
  try {
    return await window.electron.invoke<IpcResult<OnlineReplies[C]>>(channel, ...args);
  } catch (error) {
    return { success: false, error: errorMessage(error) };
  }
}

export const fetchKeyInfoApi = () => invoke('online:key-info');
export const saveKeyApi = (key: string) => invoke('online:set-key', key);
export const clearKeyApi = () => invoke('online:clear-key');
export const fetchKeyStatusApi = () => invoke('online:key-status');
export const fetchOnlineModelsApi = () => invoke('online:models');
export const fetchHealthApi = () => invoke('online:health');
export const redeemApi = (code: string, email?: string, renew = false) =>
  invoke('online:redeem', code, email, renew);
export const startPurchaseApi = (product: string) => invoke('online:start-purchase', product);
export const pollPurchaseApi = () => invoke('online:poll-purchase');
export const fetchPendingPurchaseApi = () => invoke('online:pending-purchase');
