/**
 * The online model's IPC surface. The renderer never sees a key: it goes in
 * through `online:set-key`, is validated before it is stored, and comes back as
 * "configured" plus four characters. Because that is the whole security story
 * of this channel group, the key's absence from every reply is asserted rather
 * than assumed.
 *
 * `fetch` is replaced at the boundary, so the client, the request shapes and the
 * error text are all the production ones.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import type { OnlineRequests } from '@akagi-ng/shared/ipc';
import type { KeyStatus } from '@akagi-ng/shared/online';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerOnlineHandlers } from '../../src/app/ipc/online.js';
import { readApiKey, secretsPath, writeApiKey } from '../../src/services/online/secret-store.js';
import {
  clipboard,
  invokeIpc,
  openedExternal,
  resetIpcListeners,
  resetOpenedExternal,
  safeStorage,
  shell,
} from '../electron-stub.js';
import { useTempProjectRoot } from '../project-root.js';

const KEY = 'sk-live-0123456789abcdef';
const BASE = 'https://mjapi.shinkuan.me';

/** `/v3/key` on the wire; snake_case, which the client maps. */
const KEY_STATUS_WIRE = {
  plan: 'pro',
  expires_at: '2027-01-01T00:00:00Z',
  usage_today: 12,
  rpd: 1000,
  rpm: 60,
  topk: 5,
};

const KEY_STATUS: KeyStatus = {
  plan: 'pro',
  expiresAt: '2027-01-01T00:00:00Z',
  usageToday: 12,
  rpd: 1000,
  rpm: 60,
  topk: 5,
};

function invoke<C extends keyof OnlineRequests>(channel: C, ...args: unknown[]) {
  return invokeIpc(channel, { id: 1 }, ...args);
}

interface Route {
  status?: number;
  body?: unknown;
}

interface RecordedCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * Answers by path and records every request. A function entry is re-evaluated
 * per call, which is what a poll turning `pending` into `ready` needs.
 */
function stubFetch(routes: Record<string, Route | (() => Route)>) {
  const calls: RecordedCall[] = [];

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });

    const path = new URL(url).pathname;
    const entry = routes[path];
    const route = typeof entry === 'function' ? entry() : entry;
    if (!route) return new Response('{"error":"not found"}', { status: 404 });

    return new Response(JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  return calls;
}

function stubEngine() {
  return { refreshInferenceSource: vi.fn() };
}

describe('the online IPC surface', () => {
  useTempProjectRoot('akagi-ipc-online');

  let engine: ReturnType<typeof stubEngine>;
  const resetModels = vi.fn(async () => {});

  function registerHandlers() {
    resetIpcListeners();
    registerOnlineHandlers(engine, resetModels);
  }

  beforeEach(() => {
    resetOpenedExternal();
    engine = stubEngine();
    resetModels.mockClear();
    registerHandlers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports a damaged store without overwriting it or spending a code', async () => {
    const calls = stubFetch({});
    const damaged = '{"online_api_key":unfinished';
    writeFileSync(secretsPath(), damaged);
    const replies = [
      await invoke('online:key-info'),
      await invoke('online:pending-purchase'),
      await invoke('online:clear-key'),
      await invoke('online:set-key', KEY),
      await invoke('online:redeem', 'CODE-1'),
    ];
    for (const reply of replies) {
      expect(reply).toEqual({
        success: false,
        error: 'The credential store contains invalid JSON',
      });
    }
    expect(readFileSync(secretsPath(), 'utf8')).toBe(damaged);
    expect(calls).toEqual([]);
    expect(engine.refreshInferenceSource).not.toHaveBeenCalled();
  });

  it('reports only whether a key exists and its last four characters', async () => {
    const before = await invoke('online:key-info');
    expect(before).toEqual({ success: true, data: { configured: false, last4: '' } });

    writeApiKey(KEY);
    const after = await invoke('online:key-info');

    expect(after).toEqual({ success: true, data: { configured: true, last4: 'cdef' } });
    expect(JSON.stringify(after)).not.toContain(KEY);
  });

  describe('storing a key', () => {
    it('can replace an unreadable old ciphertext after validating the new key', async () => {
      writeFileSync(
        secretsPath(),
        JSON.stringify({
          online_api_key: Buffer.from('foreign ciphertext').toString('base64'),
          other: 'preserved',
        }),
      );
      const calls = stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      expect(await invoke('online:key-info')).toMatchObject({ success: false });
      expect(await invoke('online:set-key', KEY)).toEqual({ success: true, data: KEY_STATUS });
      expect(calls).toHaveLength(1);
      expect(readApiKey()).toBe(KEY);
      expect(readFileSync(secretsPath(), 'utf8')).toContain('preserved');
      expect(resetModels).toHaveBeenCalledExactlyOnceWith();
    });

    it('refuses anything that is not text', async () => {
      for (const value of ['', '   ', null, 42]) {
        const result = await invoke('online:set-key', value);
        expect(result).toEqual({ success: false, error: 'The API key is empty' });
      }
      expect(readApiKey()).toBe('');
    });

    it('refuses to store a key when the platform has no secure storage', async () => {
      vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false);

      const result = await invoke('online:set-key', KEY);

      expect(result).toMatchObject({
        success: false,
        error: expect.stringMatching(/Secure credential storage is unavailable/),
      });
      expect(readApiKey()).toBe('');
    });

    it('validates the key before it is stored, then announces the new source', async () => {
      const calls = stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      writeApiKey('');

      const result = await invoke('online:set-key', KEY);

      expect(result).toEqual({ success: true, data: KEY_STATUS });
      expect(calls[0]!.url).toBe(`${BASE}/v3/key`);
      expect(String(calls[0]!.headers.Authorization)).toContain(KEY);
      expect(readApiKey()).toBe(KEY);
      expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
    });

    it('keeps the old key when the server rejects the new one', async () => {
      stubFetch({ '/v3/key': { status: 401, body: { error: 'invalid key' } } });
      writeApiKey('sk-old');

      const result = await invoke('online:set-key', KEY);

      expect(result).toMatchObject({
        success: false,
        error: expect.stringMatching(/Reading the key status failed|key status failed/),
      });
      expect(readApiKey()).toBe('sk-old');
      expect(engine.refreshInferenceSource).not.toHaveBeenCalled();
    });
  });

  it('clears the key, its checkout and the answering source together', async () => {
    writeApiKey(KEY);

    const result = await invoke('online:clear-key');

    expect(result).toEqual({ success: true, data: { configured: false, last4: '' } });
    expect(readApiKey()).toBe('');
    expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
  });

  it('reads the plan for the stored key', async () => {
    const calls = stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
    writeApiKey(KEY);

    const result = await invoke('online:key-status');

    expect(result).toEqual({ success: true, data: KEY_STATUS });
    expect(calls[0]!.method).toBe('GET');
  });

  it('lists the models the plan may use', async () => {
    stubFetch({
      '/v3/models': {
        body: { models: [{ id: 'mjot-4p', game: '4p', desc: 'default' }, { game: '4p' }] },
      },
    });
    writeApiKey(KEY);

    const result = await invoke('online:models');

    // A row without an id is not addressable, so it is dropped rather than listed.
    expect(result).toEqual({
      success: true,
      data: [{ id: 'mjot-4p', game: '4p', description: 'default' }],
    });
  });

  it('reports the service health without sending a key', async () => {
    const calls = stubFetch({
      '/healthz': {
        body: { status: 'ok', queue_depth: { '4p': 2, '3p': 1 }, workers_alive: true },
      },
    });
    writeApiKey(KEY);

    const result = await invoke('online:health');

    expect(result).toEqual({
      success: true,
      data: { status: 'ok', queueDepth: 3, workersAlive: true },
    });
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  describe('redeeming a code', () => {
    it('allows only one key writer while redeeming a one-time code', async () => {
      const calls = stubFetch({
        '/v3/redeem': { body: { key: KEY, plan: 'pro' } },
        '/v3/key': { body: KEY_STATUS_WIRE },
      });
      const [redeemed, ...conflicts] = await Promise.all([
        invoke('online:redeem', 'CODE-1'),
        invoke('online:redeem', 'CODE-2'),
        invoke('online:set-key', 'other-key'),
        invoke('online:clear-key'),
        invoke('online:poll-purchase'),
      ]);
      expect(redeemed).toMatchObject({ success: true, data: { keyLast4: 'cdef' } });
      for (const reply of conflicts) {
        expect(reply).toEqual({
          success: false,
          error: 'An API key change is already in progress',
        });
      }
      expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/v3/redeem', '/v3/key']);
      expect(readApiKey()).toBe(KEY);
      expect(await invoke('online:clear-key')).toMatchObject({ success: true });
    });

    it('refuses an empty code', async () => {
      const result = await invoke('online:redeem', '  ');

      expect(result).toEqual({ success: false, error: 'The code is empty' });
    });

    it('does not spend a code when the new key could not be encrypted', async () => {
      vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false);
      const calls = stubFetch({});
      expect(await invoke('online:redeem', 'CODE')).toMatchObject({ success: false });
      expect(calls).toEqual([]);
    });

    it('retries only the local write when a redeemed key could not be saved', async () => {
      writeApiKey('old-key');
      const calls = stubFetch({
        '/v3/redeem': { body: { key: KEY } },
        '/v3/key': { body: KEY_STATUS_WIRE },
      });
      vi.spyOn(safeStorage, 'encryptString').mockImplementationOnce(() => {
        throw new Error('storage unavailable');
      });
      const failed = await invoke('online:redeem', 'CODE');
      expect(failed).toMatchObject({ success: false, error: expect.stringContaining('same code') });
      expect(JSON.stringify(failed)).not.toContain(KEY);
      expect(readApiKey()).toBe('old-key');
      expect(resetModels).not.toHaveBeenCalled();
      expect(engine.refreshInferenceSource).not.toHaveBeenCalled();
      expect((await invoke('online:redeem', 'OTHER')).success).toBe(false);
      expect((await invoke('online:clear-key')).success).toBe(false);
      const saved = await invoke('online:redeem', ' CODE ');
      expect(saved).toMatchObject({ success: true, data: { keyLast4: 'cdef' } });
      expect(JSON.stringify(saved)).not.toContain(KEY);
      expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/v3/redeem', '/v3/key']);
      expect(readApiKey()).toBe(KEY);
      expect(resetModels).toHaveBeenCalledOnce();
      expect(engine.refreshInferenceSource).toHaveBeenCalledOnce();
      expect((await invoke('online:clear-key')).success).toBe(true);
    });

    it('rejects an ambiguous renewal flag before sending the code', async () => {
      const calls = stubFetch({});
      expect(await invoke('online:redeem', 'CODE', '', 'true')).toMatchObject({ success: false });
      expect(calls).toEqual([]);
    });

    it('keeps the current key on an empty redemption response', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/redeem': { body: { key: '    ' } } });
      expect(await invoke('online:redeem', 'CODE')).toMatchObject({ success: false });
      expect(readApiKey()).toBe(KEY);
    });

    it('does not forward echoed renewal credentials in an error', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/redeem': { status: 400, body: { error: `bad CODE for ${KEY}` } } });
      const result = await invoke('online:redeem', 'CODE', '', true);
      expect(result).toEqual({ success: false, error: 'redeem failed (HTTP 400)' });
    });

    it('stores a minted key and reports the plan the server confirms', async () => {
      stubFetch({
        '/v3/redeem': {
          body: { key: 'sk-minted-1234', key_last4: '1234', plan: 'pro', expires_at: 'soon' },
        },
        '/v3/key': { body: { ...KEY_STATUS_WIRE, plan: 'pro-yearly', expires_at: '2028-01-01' } },
      });

      const result = await invoke('online:redeem', 'CODE-1', 'buyer@example.test');

      expect(result).toStrictEqual({
        success: true,
        data: { keyLast4: '1234', plan: 'pro-yearly', expiresAt: '2028-01-01', extended: false },
      });
      expect(readApiKey()).toBe('sk-minted-1234');
      expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
    });

    it('falls back to the redeem reply when the follow-up status call fails', async () => {
      let served = 0;
      stubFetch({
        '/v3/redeem': {
          body: { key: 'sk-minted-1234', key_last4: '1234', plan: 'pro', expires_at: '2028-05-05' },
        },
        '/v3/key': () => (served++ === 0 ? { status: 500, body: {} } : { body: {} }),
      });

      const result = await invoke('online:redeem', 'CODE-1');

      // The code is already spent, so a failed status call must not undo the redeem.
      expect(result).toMatchObject({
        success: true,
        data: { plan: 'pro', expiresAt: '2028-05-05' },
      });
    });

    it('treats a renewal as an extension of the key it already holds', async () => {
      const calls = stubFetch({
        '/v3/redeem': {
          body: {
            key: null,
            key_last4: 'cdef',
            extended: true,
            plan: 'pro',
            expires_at: '2029-01-01',
          },
        },
        '/v3/key': { body: { ...KEY_STATUS_WIRE, expires_at: '2029-01-01' } },
      });
      writeApiKey(KEY);

      const result = await invoke('online:redeem', 'RENEW-1', '', true);

      expect(calls[0]!.body).toEqual({ code: 'RENEW-1', renew_key: KEY });
      expect(result).toMatchObject({
        success: true,
        data: { extended: true, expiresAt: '2029-01-01' },
      });
      // A renewal returns no key, so the stored one has to survive untouched.
      expect(readApiKey()).toBe(KEY);
    });

    it('refuses to renew when there is no key to extend', async () => {
      stubFetch({});

      const result = await invoke('online:redeem', 'RENEW-1', '', true);

      expect(result).toEqual({ success: false, error: 'There is no stored key to renew' });
    });

    it('refuses a reply that carries neither a key nor an extension', async () => {
      stubFetch({ '/v3/redeem': { body: { key: null, extended: false } } });

      const result = await invoke('online:redeem', 'CODE-1');

      expect(result).toEqual({
        success: false,
        error: 'The code was accepted but no key was returned',
      });
      expect(readApiKey()).toBe('');
    });
  });

  it('clears online model choices for a replacement or a confirmed change of plan only', async () => {
    let plan = 'pro';
    stubFetch({
      '/v3/key': () => ({ body: { ...KEY_STATUS_WIRE, plan } }),
      '/v3/redeem': { body: { extended: true } },
    });
    writeApiKey(KEY);
    await invoke('online:set-key', KEY);
    await invoke('online:redeem', 'CODE-1', '', true);
    expect(resetModels).not.toHaveBeenCalled();
    plan = 'max';
    await invoke('online:redeem', 'CODE-2', '', true);
    expect(resetModels).toHaveBeenCalledTimes(1);
    await invoke('online:set-key', 'new-key');
    expect(resetModels).toHaveBeenCalledTimes(2);
  });

  it('keeps a successful redemption when resetting the model choices fails', async () => {
    resetModels.mockRejectedValueOnce(new Error('settings unavailable'));
    stubFetch({ '/v3/redeem': { body: { key: KEY } }, '/v3/key': { body: KEY_STATUS_WIRE } });
    expect(await invoke('online:redeem', 'CODE-1')).toMatchObject({ success: true });
    expect(readApiKey()).toBe(KEY);
    expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
    await invoke('online:key-status');
    await invoke('online:key-status');
    expect(resetModels).toHaveBeenCalledTimes(2);
    expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
  });

  describe('the Creem purchase flow', () => {
    const CHECKOUT = {
      checkout_id: 'ch_1',
      checkout_url: 'https://checkout.creem.io/ch_1',
      claim_secret: 'claim-1',
    };

    async function purchaseContext() {
      const reply = await invoke('online:purchase-context');
      expect.assert(reply.success);
      expect(JSON.stringify(reply)).not.toContain(KEY);
      return reply.data;
    }

    async function startPurchase() {
      const { revision } = await purchaseContext();
      return invoke('online:start-purchase', { product: 'pro-30', renew: false, revision });
    }

    it.each([
      [401, 'expired key', 'expired'],
      [401, 'invalid key', 'rejected'],
      [403, 'disabled', 'rejected'],
      [407, 'proxy', 'unverified'],
      [408, 'timeout', 'unverified'],
      [429, 'rate limited', 'unverified'],
      [503, 'expired key cache', 'unverified'],
    ] as const)('classifies HTTP %d %s before selling a renewal', async (status, error, state) => {
      writeApiKey(KEY);
      const calls = stubFetch({
        '/v3/key': { status, body: { error } },
        '/creem/create-checkout': { body: CHECKOUT },
      });
      const info = await purchaseContext();
      expect(info).toMatchObject({ state, last4: 'cdef', plan: '' });
      const result = await invoke('online:start-purchase', {
        revision: info.revision,
        product: 'max-90',
        renew: true,
      });
      expect(result.success).toBe(state !== 'rejected');
      if (state === 'rejected') expect(calls).toHaveLength(1);
      else expect(calls[1]!.body).toEqual({ product: 'max-90', renew_key: KEY });
    });

    it('allows the user to choose a purchase when the key response is interrupted', async () => {
      writeApiKey(KEY);
      const response = Response.json(KEY_STATUS_WIRE);
      vi.spyOn(response, 'text').mockRejectedValueOnce(new TypeError('stream interrupted'));
      vi.stubGlobal('fetch', async () => response);
      expect(await purchaseContext()).toMatchObject({ state: 'unverified' });
    });

    it.each([
      [401, 'expired key', 'expired'],
      [401, 'invalid key', 'rejected'],
      [403, 'disabled', 'rejected'],
    ] as const)(
      'does not reuse a stale active plan after HTTP %s %s',
      async (status, error, state) => {
        writeApiKey(KEY);
        stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
        expect((await invoke('online:key-status')).success).toBe(true);
        stubFetch({ '/v3/key': { status, body: { error } } });
        expect((await invoke('online:key-status')).success).toBe(false);
        stubFetch({ '/v3/key': { status: 503 } });
        expect(await purchaseContext()).toMatchObject({ state, plan: '', expiresAt: '' });
      },
    );

    it('does not treat an empty key response as a verified plan', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: {} } });
      expect(await purchaseContext()).toMatchObject({ state: 'unverified', plan: '' });
    });

    it('ignores a late success after a newer request rejects the same key', async () => {
      writeApiKey(KEY);
      const late = Promise.withResolvers<Response>();
      vi.stubGlobal('fetch', () => late.promise);
      const first = invoke('online:key-status');
      stubFetch({ '/v3/key': { status: 401, body: { error: 'invalid key' } } });
      expect((await invoke('online:key-status')).success).toBe(false);
      late.resolve(Response.json(KEY_STATUS_WIRE));
      await first;
      stubFetch({ '/v3/key': { status: 503 } });
      expect(await purchaseContext()).toMatchObject({ state: 'rejected', plan: '' });
    });

    it('invalidates the cached plan if the stored key fails revalidation', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      await invoke('online:key-status');
      stubFetch({ '/v3/key': { status: 401, body: { error: 'expired key' } } });
      expect((await invoke('online:set-key', KEY)).success).toBe(false);
      stubFetch({ '/v3/key': { status: 503 } });
      expect(await purchaseContext()).toMatchObject({ state: 'expired', plan: '' });
    });

    it('only uses the cached plan when the same key cannot be checked', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      await invoke('online:key-status');
      stubFetch({ '/v3/key': { status: 503 } });
      expect(await purchaseContext()).toMatchObject({ plan: 'pro', state: 'active' });
      writeApiKey('different-cdef');
      expect(await purchaseContext()).toMatchObject({ plan: '', state: 'unverified' });
    });

    it('keeps a selection across a matching refresh but invalidates it when the plan changes', async () => {
      writeApiKey(KEY);
      const copy = vi.spyOn(clipboard, 'writeText');
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      const { revision } = await purchaseContext();
      await invoke('online:key-status');
      expect(resetModels).not.toHaveBeenCalled();
      expect((await invoke('online:copy-key', revision)).success).toBe(true);
      stubFetch({ '/v3/key': { body: { ...KEY_STATUS_WIRE, plan: 'max' } } });
      await invoke('online:key-status');
      expect(resetModels).toHaveBeenCalledTimes(1);
      expect((await invoke('online:copy-key', revision)).success).toBe(false);
      expect(
        (await invoke('online:start-purchase', { revision, product: 'pro-30', renew: false }))
          .success,
      ).toBe(false);
      expect(copy).toHaveBeenCalledExactlyOnceWith(KEY);
      await invoke('online:set-key', KEY);
      expect(resetModels).toHaveBeenCalledTimes(1);
    });

    it('resets models once when opening a purchase reveals a new plan', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      const first = await purchaseContext();
      stubFetch({ '/v3/key': { body: { ...KEY_STATUS_WIRE, plan: 'max' } } });
      const second = await purchaseContext();
      expect(second.plan).toBe('max');
      expect(resetModels).toHaveBeenCalledTimes(1);
      expect((await invoke('online:copy-key', first.revision)).success).toBe(false);
      await invoke('online:key-status');
      expect((await invoke('online:copy-key', second.revision)).success).toBe(true);
      await invoke('online:set-key', KEY);
      expect(resetModels).toHaveBeenCalledTimes(1);
    });

    it('keeps the selection and models on temporary failures and late plan changes', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      const { revision } = await purchaseContext();
      const delayed = Promise.withResolvers<Response>();
      vi.stubGlobal('fetch', () => delayed.promise);
      const pending = invoke('online:key-status');
      stubFetch({ '/v3/key': { status: 503 } });
      expect((await invoke('online:key-status')).success).toBe(false);
      delayed.resolve(Response.json({ ...KEY_STATUS_WIRE, plan: 'max' }));
      await pending;
      expect((await invoke('online:copy-key', revision)).success).toBe(true);
      expect(resetModels).not.toHaveBeenCalled();
    });

    it('does not infer a plan change from missing plan information', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: {} } });
      await purchaseContext();
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      await invoke('online:key-status');
      stubFetch({ '/v3/key': { body: {} } });
      expect(await purchaseContext()).toMatchObject({ state: 'unverified', plan: '' });
      expect(resetModels).not.toHaveBeenCalled();
      stubFetch({ '/v3/key': { body: { ...KEY_STATUS_WIRE, plan: 'max' } } });
      await invoke('online:key-status');
      expect(resetModels).toHaveBeenCalledTimes(1);
    });

    it('rejects a purchase context invalidated while the models are being reset', async () => {
      writeApiKey(KEY);
      stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      await purchaseContext();
      const pending = Promise.withResolvers<void>();
      resetModels.mockReturnValueOnce(pending.promise);
      stubFetch({ '/v3/key': { body: { ...KEY_STATUS_WIRE, plan: 'max' } } });
      const request = invoke('online:purchase-context');
      await vi.waitFor(() => expect(resetModels).toHaveBeenCalledTimes(1));
      await invoke('online:clear-key');
      pending.resolve();
      expect((await request).success).toBe(false);
    });

    it('binds copy and renewal to the checked key even if the last four characters match', async () => {
      const copy = vi.spyOn(clipboard, 'writeText');
      writeApiKey(KEY);
      const calls = stubFetch({ '/v3/key': { body: KEY_STATUS_WIRE } });
      const { revision } = await purchaseContext();
      expect(await invoke('online:copy-key', revision)).toEqual({ success: true, data: undefined });
      expect(copy).toHaveBeenCalledWith(KEY);
      writeApiKey('different-cdef');
      expect(await invoke('online:copy-key', revision)).toMatchObject({ success: false });
      expect(
        await invoke('online:start-purchase', { revision, product: 'max-90', renew: true }),
      ).toMatchObject({ success: false });
      expect(copy).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(1);
    });

    it.each(['pro-30', 'pro-monthly'])(
      'requires confirmation for a Max replacement with %s',
      async (product) => {
        writeApiKey(KEY);
        const calls = stubFetch({
          '/v3/key': { body: { ...KEY_STATUS_WIRE, plan: 'max' } },
          '/creem/create-checkout': { body: CHECKOUT },
        });
        const { revision } = await purchaseContext();
        const options = { revision, product, renew: false };
        expect(await invoke('online:start-purchase', options)).toMatchObject({ success: false });
        expect(
          await invoke('online:start-purchase', {
            ...options,
            confirmDowngrade: true,
            renew: true,
          }),
        ).toMatchObject({ success: false });
        expect(calls).toHaveLength(1);
        expect(
          await invoke('online:start-purchase', { ...options, confirmDowngrade: true }),
        ).toMatchObject({ success: true });
        expect(calls[1]!.body).toEqual(
          product === 'pro-30' ? { product, redeem: true } : { product },
        );
      },
    );

    it('requires a new action for a fresh key after renewal is refused', async () => {
      writeApiKey(KEY);
      let first = true;
      const calls = stubFetch({
        '/v3/key': { body: KEY_STATUS_WIRE },
        '/creem/create-checkout': () => {
          if (!first) return { body: CHECKOUT };
          first = false;
          return { status: 400, body: { error: 'Cannot renew ' + KEY } };
        },
      });
      const { revision } = await purchaseContext();
      const options = { revision, product: 'max-30', renew: true };
      const failure = await invoke('online:start-purchase', options);
      expect(failure).toMatchObject({ success: false, code: 'renew_refused' });
      expect(JSON.stringify(failure)).not.toContain(KEY);
      expect(openedExternal).toEqual([]);
      expect(calls).toHaveLength(2);
      expect(await invoke('online:start-purchase', { ...options, renew: false })).toMatchObject({
        success: true,
      });
      expect(calls[2]!.body).toEqual({ product: 'max-30', redeem: true });
    });

    it('uses the checked Pro key throughout an upgrade and resets models only on collection', async () => {
      writeApiKey(KEY);
      const calls = stubFetch({
        '/v3/key': { body: KEY_STATUS_WIRE },
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'ready', code: 'NEW-CODE', plan: 'max' } },
        '/v3/redeem': { body: { extended: true, plan: 'max' } },
      });
      const { revision } = await purchaseContext();
      const options = { revision, product: 'max-30', renew: true };
      expect(await invoke('online:start-purchase', options)).toMatchObject({ success: true });
      expect(await invoke('online:start-purchase', options)).toMatchObject({ success: false });
      expect(resetModels).not.toHaveBeenCalled();
      expect(await invoke('online:poll-purchase')).toMatchObject({
        success: true,
        data: { stored: true, planChanged: true },
      });
      expect(calls[1]!.body).toEqual({ product: 'max-30', renew_key: KEY });
      expect(calls[3]!.body).toEqual({ code: 'NEW-CODE', renew_key: KEY });
      expect(resetModels).toHaveBeenCalledTimes(1);
      expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
      expect(readApiKey()).toBe(KEY);
    });

    it.each([false, true])(
      'resets models once across a confirmed upgrade and collection after restart=%s',
      async (restart) => {
        writeApiKey(KEY);
        let plan = 'pro';
        stubFetch({
          '/v3/key': () => ({ body: { ...KEY_STATUS_WIRE, plan } }),
          '/creem/create-checkout': { body: CHECKOUT },
          '/creem/result': { body: { status: 'ready', key: KEY, plan: 'max' } },
        });
        const { revision } = await purchaseContext();
        await invoke('online:start-purchase', { revision, product: 'max-30', renew: true });
        if (restart) registerHandlers();
        plan = 'max';
        await invoke('online:key-status');
        expect(resetModels).toHaveBeenCalledTimes(restart ? 0 : 1);
        expect(await invoke('online:poll-purchase')).toMatchObject({
          success: true,
          data: { stored: true, planChanged: true },
        });
        expect(resetModels).toHaveBeenCalledTimes(1);
      },
    );

    it('retries a failed model reset on collection without repeating it on subsequent refreshes', async () => {
      writeApiKey(KEY);
      let plan = 'pro';
      stubFetch({
        '/v3/key': () => ({ body: { ...KEY_STATUS_WIRE, plan } }),
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'ready', key: KEY, plan: 'max' } },
      });
      const { revision } = await purchaseContext();
      await invoke('online:start-purchase', { revision, product: 'max-30', renew: true });
      resetModels.mockRejectedValueOnce(new Error('settings unavailable'));
      plan = 'max';
      await invoke('online:key-status');
      expect(resetModels).toHaveBeenCalledTimes(1);
      expect(await invoke('online:poll-purchase')).toMatchObject({ data: { stored: true } });
      expect(resetModels).toHaveBeenCalledTimes(2);
      await invoke('online:key-status');
      expect(resetModels).toHaveBeenCalledTimes(2);
    });

    it('refuses an empty product', async () => {
      const result = await invoke('online:start-purchase', '');

      expect(result).toEqual({ success: false, error: 'Unknown product' });
    });

    it('opens the checkout link and remembers it', async () => {
      const calls = stubFetch({ '/creem/create-checkout': { body: CHECKOUT } });

      const started = await startPurchase();

      expect(started).toEqual({ success: true, data: undefined });
      expect(calls[0]!.body).toEqual({ product: 'pro-30', redeem: true });
      expect(openedExternal).toEqual([CHECKOUT.checkout_url]);

      expect(await invoke('online:pending-purchase')).toEqual({
        success: true,
        data: { product: 'pro-30', phase: 'payment', canReopen: true },
      });
    });

    it('reopens the same payment and unlocks account changes only after confirming an unpaid order', async () => {
      writeApiKey(KEY);
      const calls = stubFetch({
        '/v3/key': { body: KEY_STATUS_WIRE },
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'pending' } },
      });
      expect((await startPurchase()).success).toBe(true);
      registerHandlers();
      expect(await invoke('online:reopen-purchase')).toEqual({ success: true, data: undefined });
      expect(openedExternal).toEqual([CHECKOUT.checkout_url, CHECKOUT.checkout_url]);
      expect(calls.filter((c) => c.url.endsWith('/creem/create-checkout'))).toHaveLength(1);
      expect((await invoke('online:clear-key')).success).toBe(false);
      expect((await invoke('online:set-key', 'other-key')).success).toBe(false);
      expect((await invoke('online:redeem', 'OTHER')).success).toBe(false);
      expect(await invoke('online:abandon-purchase')).toMatchObject({
        success: true,
        data: { status: 'abandoned', stored: false },
      });
      expect(await invoke('online:pending-purchase')).toEqual({ success: true, data: null });
      expect((await invoke('online:set-key', 'other-key')).success).toBe(true);
    });

    it.each([false, true])(
      'collects a payment that arrived before abandonment and resets models even after restart=%s',
      async (restart) => {
        stubFetch({
          '/creem/create-checkout': { body: CHECKOUT },
          '/creem/result': { body: { status: 'ready', key: KEY, plan: 'max' } },
        });
        await startPurchase();
        if (restart) registerHandlers();
        const reply = await invoke('online:abandon-purchase');
        expect(reply).toMatchObject({ success: true, data: { status: 'ready', stored: true } });
        expect(JSON.stringify(reply)).not.toContain(KEY);
        expect(JSON.stringify(reply)).not.toContain('keyChanged');
        expect(readApiKey()).toBe(KEY);
        expect(resetModels).toHaveBeenCalledExactlyOnceWith();
      },
    );

    it('waits for an explicit retry when a failed redemption is restored', async () => {
      let attempts = 0;
      const calls = stubFetch({
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'ready', code: 'ONE-TIME-CODE' } },
        '/v3/redeem': () => (++attempts === 1 ? { status: 503 } : { body: { key: KEY } }),
      });
      await startPurchase();
      expect(await invoke('online:poll-purchase')).toMatchObject({
        data: { redemptionPending: true },
      });
      registerHandlers();
      expect(await invoke('online:pending-purchase')).toEqual({
        success: true,
        data: {
          product: 'pro-30',
          phase: 'redemption',
          canReopen: false,
        },
      });
      expect(await invoke('online:poll-purchase')).toMatchObject({
        data: { redemptionPending: true },
      });
      expect((await invoke('online:reopen-purchase')).success).toBe(false);
      expect(attempts).toBe(1);
      expect(await invoke('online:retry-redemption')).toMatchObject({ data: { stored: true } });
      expect(attempts).toBe(2);
      expect(calls.filter((c) => c.url.endsWith('/creem/result'))).toHaveLength(1);
      expect(resetModels).toHaveBeenCalledTimes(1);
    });

    it('says there is nothing pending when no checkout was started', async () => {
      expect(await invoke('online:pending-purchase')).toEqual({ success: true, data: null });
    });

    it('reports a poll that is still waiting without touching the source', async () => {
      stubFetch({
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'pending', plan: 'pro', days: 30 } },
      });
      await startPurchase();

      const polled = await invoke('online:poll-purchase');

      expect(polled).toMatchObject({ success: true, data: { status: 'pending', stored: false } });
      expect(engine.refreshInferenceSource).not.toHaveBeenCalled();
    });

    it.each([
      ['key', 'sk-bought-9999'],
      ['code', 'CODE-1'],
    ])('stores the key without exposing the checkout %s', async (field, value) => {
      const calls = stubFetch({
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': {
          body: {
            status: 'ready',
            [field]: value,
            plan: 'pro',
            expires_at: '2028-01-01',
            days: 30,
          },
        },
        '/v3/redeem': { body: { key: 'sk-bought-9999' } },
      });
      await startPurchase();

      const polled = await invoke('online:poll-purchase');

      expect(polled).toStrictEqual({
        success: true,
        data: { status: 'ready', plan: 'pro', expiresAt: '2028-01-01', days: 30, stored: true },
      });
      const redemptions = calls.filter((call) => call.url === `${BASE}/v3/redeem`);
      expect(redemptions.map((call) => call.body)).toEqual(
        field === 'code' ? [{ code: value }] : [],
      );
      expect(readApiKey()).toBe('sk-bought-9999');
      expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
    });

    it('retries only the local write after a paid code has been spent', async () => {
      const calls = stubFetch({
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'ready', code: 'SPENT-ONCE' } },
        '/v3/redeem': () => {
          vi.spyOn(safeStorage, 'encryptString').mockImplementationOnce(() => {
            throw new Error('storage unavailable');
          });
          return { body: { key: KEY } };
        },
      });
      await startPurchase();
      const result = await invoke('online:poll-purchase');
      expect(result).toMatchObject({ success: true, data: { status: 'unsaved', stored: false } });
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(await invoke('online:pending-purchase')).toEqual({
        success: true,
        data: { product: 'pro-30', phase: 'unsaved', canReopen: false },
      });
      expect((await invoke('online:take-voucher')).success).toBe(false);
      expect((await invoke('online:reopen-purchase')).success).toBe(false);
      expect(engine.refreshInferenceSource).not.toHaveBeenCalled();
      expect(resetModels).not.toHaveBeenCalled();

      expect(await invoke('online:poll-purchase')).toMatchObject({
        success: true,
        data: { status: 'ready', stored: true },
      });
      expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
        '/creem/create-checkout',
        '/creem/result',
        '/v3/redeem',
      ]);
      expect(readApiKey()).toBe(KEY);
      expect(engine.refreshInferenceSource).toHaveBeenCalledOnce();
      expect(resetModels).toHaveBeenCalledOnce();
    });

    it('says so when there is no checkout to poll', async () => {
      const result = await invoke('online:poll-purchase');

      expect(result).toMatchObject({
        success: true,
        data: { status: 'unknown', message: 'No purchase in progress' },
      });
    });

    it('does not strand a pending order if the browser cannot open', async () => {
      stubFetch({ '/creem/create-checkout': { body: CHECKOUT } });
      vi.spyOn(shell, 'openExternal').mockRejectedValueOnce(new Error('browser failed'));
      expect(await startPurchase()).toMatchObject({ success: false });
      expect(await invoke('online:pending-purchase')).toEqual({ success: true, data: null });
      expect(await startPurchase()).toMatchObject({ success: true });
    });

    it('retains a failed redemption until the buyer retries or successfully copies its code', async () => {
      const calls = stubFetch({
        '/creem/create-checkout': { body: CHECKOUT },
        '/creem/result': { body: { status: 'ready', code: 'ONE-TIME-CODE' } },
        '/v3/redeem': { status: 400, body: { error: 'already redeemed' } },
      });
      const copy = vi.spyOn(clipboard, 'writeText');
      expect(await startPurchase()).toMatchObject({ success: true });
      expect(await invoke('online:take-voucher')).toMatchObject({ success: false });
      const result = await invoke('online:poll-purchase');
      expect(result).toMatchObject({
        success: true,
        data: { status: 'ready', redemptionPending: true, stored: false },
      });
      expect(JSON.stringify(result)).not.toContain('ONE-TIME-CODE');
      expect(copy).not.toHaveBeenCalled();
      expect(await invoke('online:clear-key')).toMatchObject({ success: false });
      expect(await invoke('online:set-key', KEY)).toMatchObject({ success: false });
      expect(await invoke('online:redeem', 'OTHER')).toMatchObject({ success: false });
      expect(calls).toHaveLength(3);
      copy.mockRejectedValueOnce(new Error('clipboard busy'));
      expect(await invoke('online:take-voucher')).toMatchObject({ success: false });
      expect(await invoke('online:pending-purchase')).toMatchObject({
        data: { product: 'pro-30' },
      });
      expect(await invoke('online:take-voucher')).toEqual({ success: true, data: undefined });
      expect(copy).toHaveBeenCalledWith('ONE-TIME-CODE');
      expect(await invoke('online:pending-purchase')).toEqual({ success: true, data: null });
    });

    it('guards a pending checkout against key changes and clear during collection', async () => {
      stubFetch({ '/creem/create-checkout': { body: CHECKOUT } });
      await startPurchase();
      const response = Promise.withResolvers<Response>();
      const fetch = vi.fn(() => response.promise);
      vi.stubGlobal('fetch', fetch);
      const pending = invoke('online:poll-purchase');
      const repeated = invoke('online:poll-purchase');
      const conflict = await invoke('online:redeem', 'CODE-1');
      expect(conflict).toMatchObject({ success: false });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await invoke('online:clear-key')).toMatchObject({ success: false });
      response.resolve(Response.json({ status: 'ready', key: KEY }));
      expect(await pending).toMatchObject({ success: true, data: { stored: true } });
      expect(await repeated).toEqual(await pending);
      expect(resetModels).toHaveBeenCalledTimes(1);
      expect(readApiKey()).toBe(KEY);
      expect(engine.refreshInferenceSource).toHaveBeenCalledTimes(1);
    });

    it('shapes a service failure into something the dialog can show', async () => {
      stubFetch({ '/creem/create-checkout': { status: 503, body: { error: 'maintenance' } } });

      const result = await startPurchase();

      expect(result).toMatchObject({
        success: false,
        error: expect.stringMatching(/checkout failed \(HTTP 503\): maintenance/),
      });
    });
  });
});
