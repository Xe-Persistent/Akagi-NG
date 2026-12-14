import type { IpcRequests, OnlineRequests } from '@akagi-ng/shared/ipc';
import type { PurchaseOptions } from '@akagi-ng/shared/online';

import { errorMessage } from '@/lib/error';

/** IPC transport failures and service failures follow the same UI path. */
async function invoke<C extends keyof OnlineRequests>(
  channel: C,
  ...args: IpcRequests[C]['args']
): Promise<IpcRequests[C]['result']> {
  try {
    return await window.electron.invoke(channel, ...args);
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
export const fetchPurchaseContextApi = () => invoke('online:purchase-context');
export const copyKeyApi = (revision: number) => invoke('online:copy-key', revision);
export const startPurchaseApi = (options: PurchaseOptions) =>
  invoke('online:start-purchase', options);
export const reopenPurchaseApi = () => invoke('online:reopen-purchase');
export const abandonPurchaseApi = () => invoke('online:abandon-purchase');
export const retryRedemptionApi = () => invoke('online:retry-redemption');
export const takeVoucherApi = () => invoke('online:take-voucher');
export const pollPurchaseApi = () => invoke('online:poll-purchase');
export const fetchPendingPurchaseApi = () => invoke('online:pending-purchase');
