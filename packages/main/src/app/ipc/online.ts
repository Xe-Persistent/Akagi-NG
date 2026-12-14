import type { IpcResult, OnlineRequests } from '@akagi-ng/shared/ipc';
import type { KeyStatus, PurchaseContext, PurchaseStatus } from '@akagi-ng/shared/online';
import { getProduct, isDowngrade } from '@akagi-ng/shared/products';
import { clipboard, ipcMain } from 'electron';

import { createLogger } from '../../logging/index.js';
import type { EngineService } from '../../services/engine/engine-service.js';
import { InferenceClient, InferenceError } from '../../services/online/inference-client.js';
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
    ): Promise<IpcResult<OnlineRequests[C]['result'], 'renew_refused'>> => {
      try {
        return { success: true, data: await run(...args) };
      } catch (error) {
        const message = errorMessage(error);
        logger.warn(`${channel} failed: ${message}`);
        if (
          channel === 'online:start-purchase' &&
          error instanceof InferenceError &&
          error.kind === 'renew_refused'
        ) {
          return { success: false, error: message, code: error.kind };
        }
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

function requireKey() {
  const key = readStoredApiKey();
  if (!key) throw new Error('There is no stored API key');
  return key;
}

function keyFailure(error: unknown): PurchaseContext['state'] {
  if (!(error instanceof InferenceError)) throw error;
  const status = error.status;
  if (status === 401 && /expired key/i.test(error.message)) return 'expired';
  return status && status >= 400 && status < 500 && ![407, 408, 429].includes(status)
    ? 'rejected'
    : 'unverified';
}

type Plan = Pick<KeyStatus, 'plan' | 'expiresAt'>;
type Account = Plan & {
  key: string;
  state: PurchaseContext['state'];
  selection?: number;
  lastKnownPlan?: string;
  modelReset?: 'done' | 'retry';
};

function accountFor(key: string, { plan, expiresAt }: Plan): Account {
  return { key, plan, expiresAt, state: plan ? 'active' : 'unverified' };
}

export function registerOnlineHandlers(
  engine: Pick<EngineService, 'refreshInferenceSource'> | undefined,
  resetModels: () => Promise<void>,
) {
  const purchases = new PurchaseManager();
  let changingKey = false;
  let account: Account | undefined;
  let revision = 0;

  function getSelection(id: number) {
    if (!account?.selection || account.selection !== id || account.key !== readStoredApiKey()) {
      throw new Error('The key has changed. Reopen the purchase dialog.');
    }
    return account;
  }

  async function updateAccount(
    next: Account,
    change?: { keyChanged?: boolean; planChanged?: boolean },
  ) {
    const previous = account?.key === next.key ? account : undefined;
    const planChanged =
      previous?.lastKnownPlan && next.plan && previous.lastKnownPlan !== next.plan;
    next.lastKnownPlan = next.plan || previous?.lastKnownPlan;
    if (change) revision++;
    // Refreshing usage does not change the purchase the user reviewed.
    if (previous?.state === next.state && previous.plan === next.plan) {
      next.selection ??= previous.selection;
    }
    next.modelReset = previous?.modelReset;
    account = next;
    if (
      change?.keyChanged ||
      planChanged ||
      (change?.planChanged && !next.modelReset) ||
      next.modelReset === 'retry'
    ) {
      try {
        await resetModels();
        next.modelReset = 'done';
      } catch (error) {
        next.modelReset = 'retry';
        logger.error('Could not reset the online models', error);
      }
    }
    if (change) engine?.refreshInferenceSource();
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

  async function lookup(key: string) {
    try {
      const status = await new InferenceClient({ apiKey: key }).keyStatus();
      return { status, snapshot: accountFor(key, status) };
    } catch (error) {
      const state = keyFailure(error);
      // Only a transient failure may reuse what we know about this exact key.
      const snapshot =
        state === 'unverified' && account?.key === key
          ? account
          : { key, state, plan: '', expiresAt: '' };
      return { error, snapshot };
    }
  }

  handleOnline('online:key-info', readKeyInfo);
  handleOnline('online:key-status', async () => {
    const key = requireKey();
    const request = ++revision;
    const result = await lookup(key);
    if (request === revision && !changingKey) await updateAccount(result.snapshot);
    if ('error' in result) throw result.error;
    return result.status;
  });
  handleOnline('online:models', () => new InferenceClient({ apiKey: requireKey() }).models());
  handleOnline('online:health', () => InferenceClient.health());

  handleOnline('online:set-key', (input) =>
    changeKey(async () => {
      const apiKey = requireText(input, 'The API key is empty');
      purchases.assertKeyChangeAllowed(apiKey);
      assertCanStoreSecrets();
      const previous = readKeyForReplacement();
      const checked = await lookup(apiKey);
      if ('error' in checked) {
        if (apiKey === previous) {
          revision++;
          await updateAccount(checked.snapshot);
        }
        throw checked.error;
      }
      const { status } = checked;
      writeApiKey(apiKey);
      await updateAccount(checked.snapshot, { keyChanged: previous !== apiKey });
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
      const result = await purchases.redeemCode(
        redeemCode,
        typeof email === 'string' ? email : undefined,
        renew,
      );
      const stored = result.key;

      // The code is spent. A failed status check cannot undo the redemption.
      const status = await new InferenceClient({ apiKey: stored }).keyStatus().catch(() => null);
      const plan = status?.plan || result.plan;
      const expiresAt = status?.expiresAt || result.expiresAt;
      await updateAccount(accountFor(stored, { plan, expiresAt }), {
        keyChanged: result.keyChanged,
      });
      return {
        keyLast4: stored.slice(-4),
        plan,
        expiresAt,
        extended: result.extended,
      };
    }),
  );

  handleOnline('online:purchase-context', async () => {
    requireIdleKey();
    const key = readStoredApiKey();
    const id = ++revision;
    let current: Account = { key, state: 'none', plan: '', expiresAt: '' };
    if (key) {
      current = (await lookup(key)).snapshot;
      if (id !== revision || changingKey || key !== readStoredApiKey()) {
        throw new Error('The purchase context is out of date');
      }
    }
    await updateAccount({ ...current, selection: id });
    if (account?.selection !== id) throw new Error('The purchase context is out of date');
    const { state, plan, expiresAt } = account;
    return { revision: id, state, plan, expiresAt, last4: key.slice(-4) };
  });

  handleOnline('online:copy-key', (id) => {
    requireIdleKey();
    const { key } = getSelection(id);
    if (!key) throw new Error('There is no stored API key');
    return clipboard.writeText(key);
  });

  handleOnline('online:start-purchase', (options) =>
    changeKey(async () => {
      const product = getProduct(options?.product);
      if (!product) throw new Error('Unknown product');
      if (typeof options.renew !== 'boolean') throw new Error('Invalid renewal option');
      const selected = getSelection(options.revision);
      const { key, plan, state } = selected;
      if (options.renew && (!key || state === 'rejected')) {
        throw new Error('There is no eligible key to renew');
      }
      if (isDowngrade(plan, product.plan) && options.confirmDowngrade !== true) {
        throw new Error('Confirm the replacement of the higher plan before paying');
      }
      await purchases.start(product, options.renew ? { key, plan } : undefined);
      delete selected.selection;
      revision++;
    }),
  );

  handleOnline('online:pending-purchase', () => purchases.pendingPurchase);
  handleOnline('online:reopen-purchase', () => changeKey(() => purchases.reopen()));
  handleOnline('online:take-voucher', () => changeKey(() => purchases.takeVoucher()));

  async function collect(action: 'poll' | 'retry' | 'abandon'): Promise<PurchaseStatus> {
    requireIdleKey();
    const joined = purchases.isPolling;
    if (joined && action !== 'poll') throw new Error('A purchase is being collected');
    const { keyChanged, ...status } = await purchases.poll(action);
    if (status.stored && !joined) {
      await updateAccount(accountFor(readApiKey(), status), {
        keyChanged,
        planChanged: status.planChanged,
      });
    }
    return status;
  }

  handleOnline('online:poll-purchase', () => collect('poll'));
  handleOnline('online:retry-redemption', () => collect('retry'));
  handleOnline('online:abandon-purchase', () => collect('abandon'));
}
