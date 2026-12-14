import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { KeyInfo, KeyStatus, RemoteModel, ServerHealth } from '@akagi-ng/shared/online';
import { useEffect, useState } from 'react';

import {
  clearKeyApi,
  fetchHealthApi,
  fetchKeyInfoApi,
  fetchKeyStatusApi,
  fetchOnlineModelsApi,
  saveKeyApi,
} from '@/api/online';

interface KeyState {
  keyInfo: KeyInfo | null;
  keyStatus: KeyStatus | null;
  models: RemoteModel[];
  keyError: string | null;
  changingKey: boolean;
}

const INITIAL: KeyState = {
  keyInfo: null,
  keyStatus: null,
  models: [],
  keyError: null,
  changingKey: false,
};

/** The suffix is for display only. Two different keys may have the same last four characters. */
export function accountActions(publish: (snapshot: KeyState) => void) {
  let state = INITIAL;
  let revision = 0;

  function update(patch: Partial<KeyState>) {
    state = { ...state, ...patch };
    publish(state);
  }

  async function reload() {
    // Toggling the panel back on during a save must not reread the old key.
    if (state.changingKey) return;
    const request = ++revision;
    const info = await fetchKeyInfoApi();
    if (request !== revision) return;
    if (!info.success) {
      update({ ...INITIAL, keyError: info.error });
      return;
    }

    update({ ...INITIAL, keyInfo: info.data });
    if (!info.data.configured) return;
    const [status, models] = await Promise.all([fetchKeyStatusApi(), fetchOnlineModelsApi()]);
    if (request !== revision) return;
    update({
      keyStatus: status.success ? status.data : null,
      models: models.success ? models.data : [],
      keyError: !status.success ? status.error : !models.success ? models.error : null,
    });
  }

  async function saveKey(draft: string): Promise<boolean> {
    if (state.changingKey) return false;
    const request = ++revision;
    update({ changingKey: true, keyError: null });
    const result = await saveKeyApi(draft);
    if (!result.success) {
      update({ changingKey: false, keyError: result.error });
      return false;
    }

    // Validation already returned the new plan and quota.
    update({
      ...INITIAL,
      keyInfo: { configured: true, last4: draft.trim().slice(-4) },
      keyStatus: result.data,
    });
    void fetchOnlineModelsApi().then((models) => {
      if (request !== revision) return;
      update(models.success ? { models: models.data } : { keyError: models.error });
    });
    return true;
  }

  async function clearKey() {
    if (state.changingKey) return;
    ++revision;
    update({ changingKey: true, keyError: null });
    const result = await clearKeyApi();
    update(
      result.success
        ? { ...INITIAL, keyInfo: result.data }
        : { changingKey: false, keyError: result.error },
    );
  }

  return { reload, saveKey, clearKey };
}

export function useOnlineAccount(enabled: boolean) {
  const [account, setAccount] = useState(INITIAL);
  const [actions] = useState(() => accountActions(setAccount));
  const [health, setHealth] = useState<IpcResult<ServerHealth> | 'pending' | null>(null);

  useEffect(() => {
    if (enabled) void actions.reload();
  }, [enabled, actions]);

  async function checkHealth() {
    setHealth('pending');
    setHealth(await fetchHealthApi());
  }

  const checked = health === 'pending' ? null : health;
  return {
    ...account,
    ...actions,
    configured: account.keyInfo?.configured ?? false,
    last4: account.keyInfo?.last4 ?? '',
    health: checked?.success ? checked.data : null,
    checkingHealth: health === 'pending',
    healthError: checked && !checked.success ? checked.error : null,
    checkHealth,
  };
}

export type OnlineAccount = ReturnType<typeof useOnlineAccount>;
