import type { IpcResult, OnlineRequests } from '@akagi-ng/shared/ipc';
import type { KeyStatus } from '@akagi-ng/shared/online';
import { ipcMain } from 'electron';

import { createLogger } from '../../logging/index.js';
import type { EngineService } from '../../services/engine/engine-service.js';
import { InferenceClient } from '../../services/online/inference-client.js';
import { PurchaseManager } from '../../services/online/purchase-manager.js';
import {
  assertCanStoreSecrets,
  readApiKey,
  readKeyForReplacement,
  readKeyInfo,
  readStoredApiKey,
  writeApiKey,
} from '../../services/online/secret-store.js';
import { errorMessage } from '../../shared/errors.js';

const logger = createLogger('IPC');

function handleOnline<C extends keyof OnlineRequests>(
  channel: C,
  run: (
    ...args: OnlineRequests[C]['args']
  ) => OnlineRequests[C]['result'] | Promise<OnlineRequests[C]['result']>,
) {
  ipcMain.handle(
    channel,
    async (
      _event,
      ...args: OnlineRequests[C]['args']
    ): Promise<IpcResult<OnlineRequests[C]['result']>> => {
      try {
        return { success: true, data: await run(...args) };
      } catch (error) {
        const message = errorMessage(error);
        logger.warn(`${channel} failed: ${message}`);
        return { success: false, error: message };
      }
    },
  );
}

function requireText(value: unknown, missing: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(missing);
  return text;
}

function requireKey(missing = 'There is no stored API key') {
  const key = readStoredApiKey();
  if (!key) throw new Error(missing);
  return key;
}

type Plan = Pick<KeyStatus, 'plan' | 'expiresAt'>;

export function registerOnlineHandlers(
  engine: Pick<EngineService, 'refreshInferenceSource'> | undefined,
  resetModels: () => Promise<void>,
) {
  const purchases = new PurchaseManager();
  let changingKey = false;
  let account: { key: string; plan: string } | undefined;
  let revision = 0;

  async function refreshSource(key: string, next: Plan, keyChanged: boolean) {
    const oldPlan = account?.key === key ? account.plan : '';
    account = { key, plan: next.plan };
    revision++;
    if (keyChanged || (oldPlan && next.plan && next.plan !== oldPlan)) {
      // A failed settings write must not prompt a second payment or redemption.
      await resetModels().catch((error: unknown) => {
        logger.error('Could not reset the online models', error);
      });
    }
    engine?.refreshInferenceSource();
  }

  // A redeemed code or paid claim can yield a key only once. Reject a
  // competing writer before either request can spend the other credential.
  function requireIdleKey() {
    if (changingKey) throw new Error('An API key change is already in progress');
  }

  async function changeKey<T>(run: () => Promise<T>): Promise<T> {
    requireIdleKey();
    if (purchases.isPolling) throw new Error('A purchase is being collected');
    changingKey = true;
    try {
      return await run();
    } finally {
      changingKey = false;
    }
  }

  handleOnline('online:key-info', readKeyInfo);
  handleOnline('online:key-status', async () => {
    const key = requireKey();
    const request = ++revision;
    const status = await new InferenceClient({ apiKey: key }).keyStatus();
    if (request === revision && !changingKey) account = { key, plan: status.plan };
    return status;
  });
  handleOnline('online:models', () => new InferenceClient({ apiKey: requireKey() }).models());
  handleOnline('online:health', () => InferenceClient.health());

  handleOnline('online:set-key', (input) =>
    changeKey(async () => {
      const apiKey = requireText(input, 'The API key is empty');
      assertCanStoreSecrets();
      const previous = readKeyForReplacement();
      const status = await new InferenceClient({ apiKey }).keyStatus();
      writeApiKey(apiKey);
      await refreshSource(apiKey, status, previous !== apiKey);
      return status;
    }),
  );

  handleOnline('online:clear-key', () => {
    requireIdleKey();
    purchases.clearKey();
    revision++;
    account = undefined;
    engine?.refreshInferenceSource();
    return { configured: false, last4: '' };
  });

  handleOnline('online:redeem', (code, email, renew = false) =>
    changeKey(async () => {
      const redeemCode = requireText(code, 'The code is empty');
      if (typeof renew !== 'boolean') throw new Error('Invalid renewal option');
      const renewKey = renew ? requireKey('There is no stored key to renew') : undefined;
      const previous = renewKey ?? readKeyForReplacement();
      assertCanStoreSecrets();
      const result = await new InferenceClient({ apiKey: '' }).redeem(redeemCode, {
        email: typeof email === 'string' ? email : undefined,
        renewKey,
      });
      const stored = result.key ?? (result.extended ? renewKey : '');
      if (!stored) throw new Error('The code was accepted but no key was returned');
      if (result.key) writeApiKey(result.key);

      // The code is spent. A failed status check cannot undo the redemption.
      const status = await new InferenceClient({ apiKey: stored }).keyStatus().catch(() => null);
      const plan = status?.plan || result.plan;
      const expiresAt = status?.expiresAt || result.expiresAt;
      await refreshSource(stored, { plan, expiresAt }, previous !== stored);
      return {
        keyLast4: stored.slice(-4),
        plan,
        expiresAt,
        extended: result.extended,
      };
    }),
  );

  handleOnline('online:start-purchase', (product) =>
    purchases.start(requireText(product, 'Unknown product')),
  );

  handleOnline('online:pending-purchase', () => {
    const product = purchases.pendingProduct;
    return product ? { product } : null;
  });

  handleOnline('online:poll-purchase', async () => {
    requireIdleKey();
    const previous = readApiKey();
    const joined = purchases.isPolling;
    const status = await purchases.poll();
    if (status.stored && !joined) {
      const key = readApiKey();
      await refreshSource(key, status, key !== previous);
    }
    return status;
  });
}
