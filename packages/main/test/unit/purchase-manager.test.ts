import { readFileSync, writeFileSync } from 'node:fs';

import { getProduct, type ProductId } from '@akagi-ng/shared/products';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { InferenceClient } from '../../src/services/online/inference-client.js';
import { PurchaseManager } from '../../src/services/online/purchase-manager.js';
import {
  readApiKey,
  readSecret,
  resetSecretCache,
  secretsPath,
  writeApiKey,
  writeSecret,
} from '../../src/services/online/secret-store.js';
import type {
  CheckoutCreated,
  CheckoutResult,
  RedeemResult,
} from '../../src/services/online/types.js';
import { safeStorage } from '../electron-stub.js';
import { useTempProjectRoot } from '../project-root.js';

function product(id: ProductId) {
  const definition = getProduct(id);
  expect.assert(definition);
  return definition;
}

const PENDING_SECRET = 'creem_pending_checkout';
const NOW = 1_700_000_000_000;
const CREEM_URL = 'https://checkout.creem.io/ch_1';

const CHECKOUT: CheckoutCreated = {
  checkoutId: 'ch_1',
  checkoutUrl: CREEM_URL,
  claimSecret: 'claim-1',
};

type Reply<T> = T | Promise<T> | Error;

interface ServiceBehaviour {
  createCheckout?: Reply<CheckoutCreated>;
  checkoutResult?: Reply<CheckoutResult>;
  redeem?: Reply<RedeemResult>;
}

/**
 * A client that records what it was called with. `PurchaseManager` only ever
 * calls three methods, so a stand-in is more honest than a real client with a
 * stubbed `fetch`.
 */
function fakeClient(behaviour: ServiceBehaviour = {}) {
  const calls = {
    createCheckout: [] as Parameters<InferenceClient['createCheckout']>[],
    checkoutResult: [] as [string, string][],
    redeem: [] as [string, { email?: string; renewKey?: string } | undefined][],
  };

  function answer<T>(value: Reply<T> | undefined, fallback: T): T | Promise<T> {
    if (value instanceof Error) throw value;
    return value ?? fallback;
  }

  const client = {
    createCheckout: async (...args: Parameters<InferenceClient['createCheckout']>) => {
      calls.createCheckout.push(args);
      return answer(behaviour.createCheckout, CHECKOUT);
    },
    checkoutResult: async (checkoutId: string, claim: string) => {
      calls.checkoutResult.push([checkoutId, claim]);
      return answer(behaviour.checkoutResult, pendingResult());
    },
    redeem: async (code: string, options?: { email?: string; renewKey?: string }) => {
      calls.redeem.push([code, options]);
      return answer(behaviour.redeem, redeemedResult());
    },
  } satisfies Pick<InferenceClient, 'createCheckout' | 'checkoutResult' | 'redeem'>;

  return { client, calls };
}

function pendingResult(): CheckoutResult {
  return { status: 'pending', key: null, code: null, plan: 'pro', expiresAt: '', days: 30 };
}

function readyResult(patch: Partial<CheckoutResult> = {}): CheckoutResult {
  return {
    status: 'ready',
    key: 'sk-new',
    code: null,
    plan: 'pro',
    expiresAt: '2027-01-01',
    days: 30,
    ...patch,
  };
}

function redeemedResult(patch: Partial<RedeemResult> = {}): RedeemResult {
  return {
    key: 'sk-redeemed',
    plan: 'pro',
    expiresAt: '2027-01-01',
    extended: false,
    ...patch,
  };
}

interface Harness {
  manager: PurchaseManager;
  calls: ReturnType<typeof fakeClient>['calls'];
  opened: string[];
}

function harness(behaviour: ServiceBehaviour = {}, now = () => NOW): Harness {
  const { client, calls } = fakeClient(behaviour);
  const opened: string[] = [];

  const manager = new PurchaseManager({
    createClient: () => client,
    openExternal: async (url) => {
      opened.push(url);
    },
    now,
  });

  return { manager, calls, opened };
}

const storedPending = () => readSecret(PENDING_SECRET);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('starting a checkout', () => {
  useTempProjectRoot('akagi-purchase');

  it('asks for a redeemable checkout on a one-time product', async () => {
    const { manager, calls, opened } = harness();

    await expect(manager.start(product('pro-30'))).resolves.toBeUndefined();

    expect(calls.createCheckout).toEqual([['pro-30', true]]);
    expect(opened).toEqual([CREEM_URL]);
  });

  it('asks for a plain checkout on a subscription', async () => {
    const { manager, calls } = harness();

    await manager.start(product('pro-monthly'));

    // `redeem: false` is the server default; sending it would be a 400.
    expect(calls.createCheckout).toEqual([['pro-monthly', false]]);
  });

  it.each([
    ['max-30', true],
    ['max-90', true],
    ['max-monthly', false],
    ['max-yearly', false],
  ] as const)('selects the checkout mode for %s', async (id, redeem) => {
    const { manager, calls } = harness();
    await manager.start(product(id));
    expect(calls.createCheckout).toEqual([[id, redeem]]);
  });

  it('rejects invalid renewals without creating an order', async () => {
    const { manager, calls } = harness();
    const renewal = { key: 'sk-original', plan: 'max' };
    await expect(manager.start(product('max-monthly'), renewal)).rejects.toThrow(/subscription/i);
    await expect(manager.start(product('pro-90'), renewal)).rejects.toThrow(/cannot renew/);
    expect(calls.createCheckout).toEqual([]);
    expect(storedPending()).toBe('');
  });

  it('remembers the checkout so a restart can collect it', async () => {
    const { manager } = harness();

    await manager.start(product('pro-90'));

    expect(manager.pendingPurchase?.product).toBe('pro-90');
    expect(JSON.parse(storedPending())).toMatchObject({
      checkoutId: 'ch_1',
      claimSecret: 'claim-1',
      product: 'pro-90',
      startedAt: NOW,
    });
  });

  it('refuses to open a link that is not Creem', async () => {
    const { manager, opened } = harness({
      createCheckout: { ...CHECKOUT, checkoutUrl: 'https://evil.test/pay' },
    });

    await expect(manager.start(product('pro-30'))).rejects.toThrow(/not a Creem address/);
    expect(opened).toEqual([]);
    expect(storedPending()).toBe('');
  });

  it('does not create a checkout without a way to save its claim', async () => {
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false);
    const { manager, calls } = harness();

    await expect(manager.start(product('pro-30'))).rejects.toThrow(/storage is unavailable/);
    expect(calls.createCheckout).toHaveLength(0);
  });

  it('does not open a checkout if persisting its claim fails', async () => {
    const { manager, opened } = harness();
    vi.spyOn(safeStorage, 'encryptString').mockImplementationOnce(() => {
      throw new Error('encryption failed');
    });
    await expect(manager.start(product('pro-30'))).rejects.toThrow('encryption failed');
    expect(opened).toEqual([]);
    expect(manager.pendingPurchase).toBeNull();
  });

  it('reopens the same encrypted checkout after restart without creating a second order', async () => {
    const { manager, calls } = harness();
    await manager.start(product('pro-30'));
    expect(readFileSync(secretsPath(), 'utf8')).not.toContain(CREEM_URL);
    await expect(manager.start(product('pro-90'))).rejects.toThrow(/already in progress/);
    expect(calls.createCheckout).toHaveLength(1);

    const resumed = harness();
    expect(resumed.manager.pendingPurchase).toEqual({
      product: 'pro-30',
      phase: 'payment',
      canReopen: true,
    });
    await resumed.manager.reopen();
    expect(resumed.opened).toEqual([CREEM_URL]);
    expect(resumed.calls.createCheckout).toEqual([]);
    expect(resumed.calls.checkoutResult).toEqual([]);
  });

  it('surfaces a failure from the service without leaving a checkout behind', async () => {
    const { manager } = harness({ createCheckout: new Error('service is down') });

    await expect(manager.start(product('pro-30'))).rejects.toThrow('service is down');
    expect(manager.pendingPurchase).toBeNull();
  });
});

describe('polling a checkout', () => {
  useTempProjectRoot('akagi-purchase');

  /** Puts the manager in the state it is in after a checkout was started. */
  async function started(behaviour: ServiceBehaviour): Promise<Harness> {
    const state = harness(behaviour);
    await state.manager.start(product('pro-30'));
    return state;
  }

  it('says so when there is nothing to poll', async () => {
    const { manager, calls } = harness();

    await expect(manager.poll()).resolves.toEqual({
      status: 'unknown',
      plan: '',
      expiresAt: '',
      days: 0,
      stored: false,
      message: 'No purchase in progress',
    });
    expect(calls.checkoutResult).toEqual([]);
  });

  it('asks about the stored checkout with its claim secret', async () => {
    const { manager, calls } = await started({});

    await manager.poll();

    expect(calls.checkoutResult).toEqual([['ch_1', 'claim-1']]);
  });

  it('keeps waiting while the buyer has not paid', async () => {
    const { manager } = await started({ checkoutResult: pendingResult() });

    const status = await manager.poll();

    expect(status).toMatchObject({ status: 'pending', stored: false });
    expect(manager.pendingPurchase?.product).toBe('pro-30');
  });

  it('keeps the claim and retries an unrecognized service status', async () => {
    const service: ServiceBehaviour = { checkoutResult: { ...pendingResult(), status: 'unknown' } };
    const { manager } = await started(service);
    const claim = storedPending();
    expect(await manager.poll()).toMatchObject({ status: 'pending', stored: false });
    expect(storedPending()).toBe(claim);

    service.checkoutResult = readyResult();
    expect(await manager.poll()).toMatchObject({ status: 'ready', stored: true });
  });

  it.each(['delivered', 'refunded', 'cancelled', 'expired', 'suspended'] as const)(
    'drops a checkout on %s',
    async (status) => {
      const { manager } = await started({ checkoutResult: { ...pendingResult(), status } });
      expect(await manager.poll()).toMatchObject({ status, stored: false });
      expect(manager.pendingPurchase).toBeNull();
      expect(storedPending()).toBe('');
    },
  );

  it('shares one poll and one redemption between overlapping calls', async () => {
    const { manager, calls } = await started({
      checkoutResult: readyResult({ key: null, code: 'code-1' }),
    });
    const first = manager.poll();
    expect(manager.isPolling).toBe(true);
    const results = await Promise.all([first, manager.poll()]);

    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({ status: 'ready', stored: true });
    expect(calls.checkoutResult).toHaveLength(1);
    expect(calls.redeem).toHaveLength(1);
    expect(manager.isPolling).toBe(false);
  });

  it('releases the shared request after a temporary failure', async () => {
    const service: ServiceBehaviour = { checkoutResult: new Error('timeout') };
    const { manager, calls } = await started(service);

    await expect(Promise.all([manager.poll(), manager.poll()])).rejects.toThrow('timeout');
    expect(manager.isPolling).toBe(false);
    expect(calls.checkoutResult).toHaveLength(1);
    service.checkoutResult = readyResult();
    expect(await manager.poll()).toMatchObject({ stored: true });
    expect(calls.checkoutResult).toHaveLength(2);
  });

  it('protects an in-flight claim from clearing, replacement and abandonment', async () => {
    const checkout = Promise.withResolvers<CheckoutResult>();
    const { manager, calls } = await started({ checkoutResult: checkout.promise });
    writeApiKey('existing');
    writeSecret('other', 'preserved');
    const poll = manager.poll();
    expect(() => manager.clearKey()).toThrow(/pending purchase/);
    await expect(manager.start(product('pro-90'))).rejects.toThrow(/already in progress/);
    const joined = manager.poll('abandon');
    checkout.resolve(readyResult({ key: null, code: 'code-1' }));
    expect(await poll).toMatchObject({ stored: true, keyChanged: true });
    expect(await joined).toEqual(await poll);
    expect(calls.checkoutResult).toHaveLength(1);
    expect(calls.redeem).toHaveLength(1);
    expect(readApiKey()).toBe('sk-redeemed');

    manager.clearKey();
    resetSecretCache();
    expect(readApiKey()).toBe('');
    expect(storedPending()).toBe('');
    expect(readSecret('other')).toBe('preserved');
  });

  it('abandons only an explicitly confirmed unpaid order and unlocks account changes', async () => {
    const { manager, calls } = await started({});
    writeApiKey('existing');
    expect(() => manager.assertKeyChangeAllowed('another')).toThrow(/pending purchase/);
    await expect(manager.poll('abandon')).resolves.toMatchObject({
      status: 'abandoned',
      stored: false,
    });
    expect(calls.checkoutResult).toEqual([['ch_1', 'claim-1']]);
    expect(manager.pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
    expect(readApiKey()).toBe('existing');
    expect(() => manager.assertKeyChangeAllowed('another')).not.toThrow();
    await manager.start(product('pro-90'));
    expect(calls.createCheckout).toHaveLength(2);
  });

  it('keeps the claim on an inconclusive abandonment check, then collects a late payment', async () => {
    const service: ServiceBehaviour = { checkoutResult: new Error('timeout') };
    const { manager } = await started(service);
    const claim = storedPending();
    await expect(manager.poll('abandon')).rejects.toThrow('timeout');
    expect(storedPending()).toBe(claim);
    service.checkoutResult = { ...pendingResult(), status: 'unknown' };
    await expect(manager.poll('abandon')).rejects.toThrow(/confirm/);
    expect(storedPending()).toBe(claim);
    service.checkoutResult = readyResult();
    await expect(manager.poll('abandon')).resolves.toMatchObject({ status: 'ready', stored: true });
    expect(readApiKey()).toBe('sk-new');
  });

  it('expires only the payment link at one hour and keeps the order until confirmed', async () => {
    let now = NOW;
    const { manager, calls, opened } = harness({}, () => now);
    await manager.start(product('pro-30'));
    const claim = storedPending();
    now += 3_599_999;
    expect(manager.pendingPurchase?.canReopen).toBe(true);
    now++;
    expect(manager.pendingPurchase?.canReopen).toBe(false);
    await expect(manager.reopen()).rejects.toThrow(/payment page/);
    expect(opened).toEqual([CREEM_URL]);
    await expect(manager.poll()).resolves.toMatchObject({ status: 'pending', canReopen: false });
    expect(storedPending()).toBe(claim);
    expect(() => manager.clearKey()).toThrow(/pending purchase/);
    await expect(manager.start(product('max-30'))).rejects.toThrow(/already in progress/);
    expect(calls.createCheckout).toHaveLength(1);
    await expect(manager.poll('abandon')).resolves.toMatchObject({ status: 'abandoned' });
    expect(calls.checkoutResult).toHaveLength(2);
    expect(storedPending()).toBe('');
  });

  it('collects a paid response even if its request crossed the checkout deadline', async () => {
    let now = NOW;
    const checkout = Promise.withResolvers<CheckoutResult>();
    const { manager } = harness({ checkoutResult: checkout.promise }, () => now);
    await manager.start(product('pro-30'));
    const poll = manager.poll();
    now += 3_600_000;
    expect(manager.pendingPurchase).not.toBeNull();
    checkout.resolve(readyResult());
    expect(await poll).toMatchObject({ stored: true });
    expect(readApiKey()).toBe('sk-new');
    expect(manager.pendingPurchase).toBeNull();
  });

  it('retries a failed local write without consuming a one-time claim twice', async () => {
    const checkout = Promise.withResolvers<CheckoutResult>();
    const { manager, calls } = await started({ checkoutResult: checkout.promise });
    writeApiKey('existing');
    const path = secretsPath();
    const saved = readFileSync(path, 'utf8');
    const poll = manager.poll();

    writeFileSync(path, '{');
    checkout.resolve(readyResult());
    await expect(poll).resolves.toMatchObject({ status: 'unsaved', stored: false });
    expect(readFileSync(path, 'utf8')).toBe('{');
    expect(manager.pendingPurchase).toEqual({
      product: 'pro-30',
      phase: 'unsaved',
      canReopen: false,
    });
    await expect(manager.reopen()).rejects.toThrow(/payment page/);
    expect(readApiKey()).toBe('existing');

    writeFileSync(path, saved);
    expect(await manager.poll()).toMatchObject({ status: 'ready', stored: true });
    expect(calls.checkoutResult).toHaveLength(1);
    resetSecretCache();
    expect(readApiKey()).toBe('sk-new');
    expect(storedPending()).toBe('');
  });

  it('stores the key a redeemable purchase carries', async () => {
    const { manager, calls } = await started({ checkoutResult: readyResult() });

    const status = await manager.poll();

    expect(status).toMatchObject({ status: 'ready', plan: 'pro', days: 30, stored: true });
    expect(readApiKey()).toBe('sk-new');
    expect(calls.redeem).toEqual([]);
    expect(manager.pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
  });

  it('spends the claim exactly once', async () => {
    const { manager } = await started({ checkoutResult: readyResult() });

    await manager.poll();
    const again = await manager.poll();

    expect(again).toMatchObject({ status: 'unknown', message: 'No purchase in progress' });
    expect(readApiKey()).toBe('sk-new');
  });

  it('redeems a code from a server that ignored the redeem flag', async () => {
    const { manager, calls } = await started({
      checkoutResult: readyResult({ key: null, code: 'code-1' }),
      redeem: redeemedResult(),
    });

    const status = await manager.poll();

    expect(calls.redeem).toEqual([['code-1', undefined]]);
    expect(readApiKey()).toBe('sk-redeemed');
    expect(status).toMatchObject({ stored: true });
  });

  it('saves a claimed voucher before redeeming it even when the first local write fails', async () => {
    const { manager, calls } = await started({
      checkoutResult: readyResult({ key: null, code: 'code-1' }),
      redeem: redeemedResult(),
    });
    vi.spyOn(safeStorage, 'encryptString').mockImplementationOnce(() => {
      throw new Error('encryption failed');
    });
    await expect(manager.poll()).rejects.toThrow('encryption failed');
    expect(manager.pendingPurchase?.phase).toBe('collecting');
    expect(calls.redeem).toEqual([]);
    await expect(manager.poll()).resolves.toMatchObject({ stored: true });
    expect(calls.checkoutResult).toHaveLength(1);
    expect(calls.redeem).toEqual([['code-1', undefined]]);
    expect(readApiKey()).toBe('sk-redeemed');
  });

  it('keeps the checkout when a redemption fails', async () => {
    const { manager } = await started({
      checkoutResult: readyResult({ key: null, code: 'code-1' }),
      redeem: new Error('code already used'),
    });

    await expect(manager.poll()).resolves.toMatchObject({ stored: false, redemptionPending: true });
    expect(manager.pendingPurchase?.product).toBe('pro-30');
    expect(readApiKey()).toBe('');
  });

  it('keeps a paid voucher if the server does not confirm its redemption', async () => {
    const service = {
      checkoutResult: readyResult({ key: null, code: 'one-time-voucher' }),
      redeem: redeemedResult({ key: null }),
    };
    const { manager, calls } = await started(service);
    await expect(manager.poll()).resolves.toMatchObject({ stored: false, redemptionPending: true });
    service.redeem = redeemedResult();
    await expect(manager.poll()).resolves.toMatchObject({ redemptionPending: true });
    expect(calls.redeem).toHaveLength(1);
    await expect(manager.poll('retry')).resolves.toMatchObject({ stored: true });
    expect(calls.checkoutResult).toHaveLength(1);
    expect(calls.redeem).toHaveLength(2);
    expect(readApiKey()).toBe('sk-redeemed');
  });

  it('resumes an upgrade and saves the confirmed expiry without replacing the key', async () => {
    const { manager, calls } = harness();
    writeApiKey('sk-original');
    await manager.start(product('max-90'), { key: 'sk-original', plan: 'pro' });
    expect(calls.createCheckout).toEqual([['max-90', false, 'sk-original']]);
    expect(readFileSync(secretsPath(), 'utf8')).not.toContain('sk-original');

    const resumed = harness({
      checkoutResult: readyResult({ key: null, code: 'upgrade', days: 90 }),
      redeem: redeemedResult({ key: null, extended: true, plan: 'max', expiresAt: '2029-01-01' }),
    });
    await expect(resumed.manager.poll()).resolves.toStrictEqual({
      status: 'ready',
      plan: 'max',
      expiresAt: '2029-01-01',
      days: 90,
      stored: true,
      keyChanged: false,
      planChanged: true,
    });
    expect(resumed.calls.redeem).toEqual([['upgrade', { renewKey: 'sk-original' }]]);
    expect(storedPending()).toBe('');
    expect(readApiKey()).toBe('sk-original');
  });

  it('uses a directly delivered key even when a renewal requested a code', async () => {
    writeApiKey('sk-original');
    const { manager, calls } = harness({
      checkoutResult: readyResult({ key: 'sk-new', code: 'unused', plan: 'max' }),
    });
    await manager.start(product('max-30'), { key: 'sk-original', plan: 'pro' });
    const status = await manager.poll();
    expect(status.stored).toBe(true);
    expect(status.keyChanged).toBe(true);
    expect(status.planChanged).toBeUndefined();
    expect(calls.redeem).toEqual([]);
    expect(readApiKey()).toBe('sk-new');
  });

  it.each(['pro', ''])('does not reset models when renewing from plan "%s"', async (plan) => {
    writeApiKey('sk-original');
    const { manager } = harness({
      checkoutResult: readyResult({ key: null, code: 'top-up' }),
      redeem: redeemedResult({ key: null, extended: true }),
    });
    await manager.start(product('pro-30'), { key: 'sk-original', plan });
    const status = await manager.poll();
    expect(status.stored).toBe(true);
    expect(status.planChanged).toBeUndefined();
  });

  it('does not spend a claim on a replacement key with the same suffix', async () => {
    writeApiKey('original-1234');
    const { manager, calls } = harness({
      checkoutResult: readyResult({ key: null, code: 'top-up' }),
      redeem: redeemedResult({ key: null, extended: true }),
    });
    await manager.start(product('pro-30'), { key: 'original-1234', plan: 'pro' });
    writeApiKey('new-1234');
    await expect(manager.poll()).rejects.toThrow(/original key/);
    expect(calls.checkoutResult).toEqual([]);
    expect(calls.redeem).toEqual([]);
    expect(readApiKey()).toBe('new-1234');
    expect(manager.pendingPurchase?.product).toBe('pro-30');

    writeApiKey('original-1234');
    await expect(manager.poll()).resolves.toMatchObject({ stored: true });
    expect(calls.redeem).toEqual([['top-up', { renewKey: 'original-1234' }]]);
  });

  it('waits for explicit retry after restart without polling or persisting the voucher again', async () => {
    writeApiKey('sk-original');
    const { manager, calls } = harness({
      checkoutResult: readyResult({ key: null, code: 'one-time-voucher', plan: 'max' }),
      redeem: new Error('timeout'),
    });
    await manager.start(product('max-30'), { key: 'sk-original', plan: 'pro' });
    await expect(manager.poll()).resolves.toMatchObject({ stored: false, redemptionPending: true });
    expect(calls.checkoutResult).toHaveLength(1);
    expect(readFileSync(secretsPath(), 'utf8')).not.toContain('one-time-voucher');

    const resumed = harness(
      { redeem: redeemedResult({ extended: true, key: null, plan: '', expiresAt: '' }) },
      () => NOW + 3_600_000,
    );
    expect(resumed.manager.pendingPurchase).toEqual({
      product: 'max-30',
      phase: 'redemption',
      canReopen: false,
    });
    const encrypt = vi.spyOn(safeStorage, 'encryptString');
    await expect(resumed.manager.reopen()).rejects.toThrow(/payment page/);
    await expect(resumed.manager.poll()).resolves.toMatchObject({ redemptionPending: true });
    await expect(resumed.manager.poll('abandon')).resolves.toMatchObject({
      redemptionPending: true,
    });
    expect(resumed.calls.redeem).toEqual([]);
    expect(encrypt).not.toHaveBeenCalled();
    await expect(resumed.manager.poll('retry')).resolves.toMatchObject({
      plan: 'max',
      days: 30,
      expiresAt: '2027-01-01',
      stored: true,
      planChanged: true,
    });
    expect(encrypt).toHaveBeenCalledExactlyOnceWith('sk-original');
    expect(resumed.calls.checkoutResult).toEqual([]);
    expect(resumed.calls.redeem).toEqual([['one-time-voucher', { renewKey: 'sk-original' }]]);
    expect(storedPending()).toBe('');
  });

  it('retries a local write after renewal without redeeming twice', async () => {
    writeApiKey('sk-original');
    const reply = Promise.withResolvers<RedeemResult>();
    const { manager, calls } = harness({
      checkoutResult: readyResult({ key: null, code: 'top-up' }),
      redeem: reply.promise,
    });
    await manager.start(product('pro-30'), { key: 'sk-original', plan: 'pro' });
    const poll = manager.poll();
    await Promise.resolve();
    expect(calls.redeem).toHaveLength(1);
    vi.spyOn(safeStorage, 'encryptString').mockImplementationOnce(() => {
      throw new Error('encryption failed');
    });
    reply.resolve(redeemedResult({ extended: true, key: null }));
    await expect(poll).resolves.toMatchObject({ status: 'unsaved', stored: false });
    await expect(manager.poll()).resolves.toMatchObject({ stored: true });
    expect(calls.checkoutResult).toHaveLength(1);
    expect(calls.redeem).toHaveLength(1);
    expect(storedPending()).toBe('');
  });

  it('tells the buyer to check their email when nothing was returned', async () => {
    const { manager } = await started({
      checkoutResult: readyResult({ key: null, code: null }),
    });

    const status = await manager.poll();

    expect(status).toMatchObject({ status: 'ready', stored: false });
    expect(status.message).toMatch(/check your email/);
    expect(manager.pendingPurchase).toBeNull();
    expect(readApiKey()).toBe('');
  });
});

describe('resuming a stored checkout', () => {
  useTempProjectRoot('akagi-purchase');

  const manager = () => new PurchaseManager({ now: () => NOW });

  function store(pending: unknown): void {
    writeSecret(PENDING_SECRET, JSON.stringify(pending));
  }

  it('rejects an untrusted stored URL while preserving the claim', async () => {
    store({
      ...CHECKOUT,
      checkoutUrl: 'https://creem.io.invalid/checkout',
      product: 'pro-30',
      startedAt: NOW,
    });
    const { manager, opened } = harness({ checkoutResult: readyResult() });
    await expect(manager.reopen()).rejects.toThrow(/not a Creem address/);
    expect(opened).toEqual([]);
    await expect(manager.poll()).resolves.toMatchObject({ stored: true });
  });

  it('collects a legacy checkout without a stored URL', async () => {
    store({ checkoutId: 'ch_1', claimSecret: 'claim', product: 'pro-30', startedAt: NOW - 1000 });

    const restored = harness({ checkoutResult: readyResult() });
    expect(restored.manager.pendingPurchase).toEqual({
      product: 'pro-30',
      phase: 'payment',
      canReopen: false,
    });
    await expect(restored.manager.reopen()).rejects.toThrow(/payment page/);
    await expect(restored.manager.poll()).resolves.toMatchObject({ stored: true });
    expect(restored.opened).toEqual([]);
  });

  it('recovers an old payment after restart even when the first lookup is inconclusive', async () => {
    store({ ...CHECKOUT, product: 'pro-30', startedAt: NOW - 7_200_000 });
    const claim = storedPending();
    const service: ServiceBehaviour = { checkoutResult: new Error('offline') };
    const restored = harness(service);
    expect(restored.manager.pendingPurchase).toEqual({
      product: 'pro-30',
      phase: 'payment',
      canReopen: false,
    });
    await expect(restored.manager.poll()).rejects.toThrow('offline');
    service.checkoutResult = { ...pendingResult(), status: 'unknown' };
    await expect(restored.manager.poll('abandon')).rejects.toThrow(/confirm/);
    expect(storedPending()).toBe(claim);

    resetSecretCache();
    const retry = harness({ checkoutResult: readyResult({ key: null, code: 'paid' }) });
    await expect(retry.manager.poll()).resolves.toMatchObject({ status: 'ready', stored: true });
    expect(retry.calls.checkoutResult).toEqual([['ch_1', 'claim-1']]);
    expect(retry.calls.redeem).toEqual([['paid', undefined]]);
    expect(readApiKey()).toBe('sk-redeemed');
    expect(storedPending()).toBe('');
  });

  it('removes an old claim when the server confirms expiry', async () => {
    store({ ...CHECKOUT, product: 'pro-30', startedAt: NOW - 7_200_000 });
    const { manager } = harness({ checkoutResult: { ...pendingResult(), status: 'expired' } });
    await expect(manager.poll()).resolves.toMatchObject({ status: 'expired' });
    expect(storedPending()).toBe('');
    expect(manager.pendingPurchase).toBeNull();
  });

  it('drops a checkout that lost a field', () => {
    store({ checkoutId: 'ch_1', claimSecret: 'claim', startedAt: NOW });
    expect(storedPending()).not.toBe('');

    expect(manager().pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
  });

  it('drops a checkout whose field survived as the wrong type', () => {
    store({ checkoutId: 'ch_1', claimSecret: 'claim', product: 'pro-30', startedAt: 'now' });

    expect(manager().pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
  });

  it('drops a blank claim without clearing other credentials', () => {
    writeApiKey('existing');
    store({ checkoutId: 'ch_1', claimSecret: ' ', product: 'pro-30', startedAt: NOW });
    expect(manager().pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
    resetSecretCache();
    expect(readApiKey()).toBe('existing');
  });

  it('drops a payload that is not an object at all', () => {
    store(['ch_1', 'claim', 'pro-30', NOW]);

    expect(manager().pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
  });

  it.each([{ renewal: { key: '' } }, { voucher: { code: 'incomplete' } }])(
    'refuses to resume partially recorded renewal data %j',
    (extra) => {
      store({
        checkoutId: 'id',
        claimSecret: 'claim',
        product: 'pro-30',
        startedAt: NOW,
        ...extra,
      });
      expect(manager().pendingPurchase).toBeNull();
      expect(storedPending()).toBe('');
    },
  );

  it('has nothing to resume when no checkout was stored', () => {
    expect(manager().pendingPurchase).toBeNull();
    expect(storedPending()).toBe('');
  });
});
