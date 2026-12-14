import type { IpcResult, OnlineRequests } from '@akagi-ng/shared/ipc';
import { ipcMain } from 'electron';

import { createLogger } from '../../logging/index.js';
import type { EngineService } from '../../services/engine/engine-service.js';
import { InferenceClient } from '../../services/online/inference-client.js';
import { PurchaseManager } from '../../services/online/purchase-manager.js';
import {
  assertCanStoreSecrets,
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

function accountClient() {
  const apiKey = readStoredApiKey();
  if (!apiKey) throw new Error('There is no stored API key');
  return new InferenceClient({ apiKey });
}

export function registerOnlineHandlers(
  engine: Pick<EngineService, 'refreshInferenceSource'> | undefined,
) {
  const purchases = new PurchaseManager();
  let changingKey = false;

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
  handleOnline('online:key-status', () => accountClient().keyStatus());
  handleOnline('online:models', () => accountClient().models());
  handleOnline('online:health', () => InferenceClient.health());

  handleOnline('online:set-key', (key) =>
    changeKey(async () => {
      const apiKey = requireText(key, 'The API key is empty');
      assertCanStoreSecrets();
      const status = await new InferenceClient({ apiKey }).keyStatus();
      writeApiKey(apiKey);
      engine?.refreshInferenceSource();
      return status;
    }),
  );

  handleOnline('online:clear-key', () => {
    requireIdleKey();
    purchases.clearKey();
    engine?.refreshInferenceSource();
    return { configured: false, last4: '' };
  });

  handleOnline('online:redeem', (code, email, renew = false) =>
    changeKey(async () => {
      const redeemCode = requireText(code, 'The code is empty');
      if (typeof renew !== 'boolean') throw new Error('Invalid renewal option');
      const renewKey = renew ? readStoredApiKey() : '';
      if (renew && !renewKey) throw new Error('There is no stored key to renew');
      if (!renew) assertCanStoreSecrets();

      const result = await new InferenceClient({ apiKey: '' }).redeem(redeemCode, {
        email: typeof email === 'string' ? email : undefined,
        renewKey,
      });
      const stored = result.key ?? (result.extended ? renewKey : '');
      if (!stored) throw new Error('The code was accepted but no key was returned');
      if (result.key) {
        writeApiKey(result.key);
        engine?.refreshInferenceSource();
      }

      // The code is spent. A failed status check cannot undo the redemption.
      const status = await new InferenceClient({ apiKey: stored }).keyStatus().catch(() => null);
      return {
        keyLast4: stored.slice(-4),
        plan: status?.plan || result.plan,
        expiresAt: status?.expiresAt || result.expiresAt,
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
    const status = await purchases.poll();
    if (status.stored) engine?.refreshInferenceSource();
    return status;
  });
}
