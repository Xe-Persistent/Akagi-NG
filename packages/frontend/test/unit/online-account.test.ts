import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { KeyStatus, PurchaseStatus } from '@akagi-ng/shared/online';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchPendingPurchaseApi, redeemApi } from '@/api/online';
import { watchPurchase } from '@/components/settings/OnlinePurchaseDialog';
import { accountActions } from '@/hooks/useOnlineAccount';

const PLAN: KeyStatus = {
  plan: 'pro',
  expiresAt: '2027-01-01',
  usageToday: 42,
  rpd: 2000,
  rpm: 60,
  topk: 5,
};
const ORDER: PurchaseStatus = {
  status: 'ready',
  stored: true,
  plan: 'pro',
  expiresAt: PLAN.expiresAt,
  days: 30,
};

function success<T>(data: T): IpcResult<T> {
  return { success: true, data };
}

function setup() {
  const invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>();
  vi.stubGlobal('window', { electron: { invoke } });
  const publish = vi.fn<Parameters<typeof accountActions>[0]>();
  const actions = accountActions(publish);
  return { invoke, publish, ...actions };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the online account', () => {
  it('uses the validation response and ignores an older status even for matching key suffixes', async () => {
    const { invoke, publish, reload, saveKey } = setup();
    const old = Promise.withResolvers<IpcResult<KeyStatus>>();
    const started = Promise.withResolvers<void>();
    invoke
      .mockResolvedValueOnce(success({ configured: true, last4: '1234' }))
      .mockImplementationOnce(() => {
        started.resolve();
        return old.promise;
      })
      .mockResolvedValueOnce(success([{ id: 'old' }]))
      .mockResolvedValueOnce(success(PLAN))
      .mockRejectedValueOnce(new Error('models unavailable'));

    const loading = reload();
    await started.promise;
    expect(await saveKey('other-1234 ')).toBe(true);
    old.resolve(success({ ...PLAN, usageToday: 1 }));
    await loading;

    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      'online:key-info',
      'online:key-status',
      'online:models',
      'online:set-key',
      'online:models',
    ]);
    expect(publish).toHaveBeenLastCalledWith({
      keyInfo: { configured: true, last4: '1234' },
      keyStatus: PLAN,
      models: [],
      keyError: 'models unavailable',
      changingKey: false,
    });
  });

  it('clears the old quota and model names when a replacement account cannot load', async () => {
    const { invoke, publish, reload } = setup();
    invoke
      .mockResolvedValueOnce(success({ configured: true, last4: '1234' }))
      .mockResolvedValueOnce(success(PLAN))
      .mockResolvedValueOnce(success([{ id: 'old' }]))
      .mockResolvedValueOnce(success({ configured: true, last4: '5678' }))
      .mockResolvedValueOnce({ success: false, error: 'expired' })
      .mockResolvedValueOnce({ success: false, error: 'denied' });
    await reload();
    await reload();
    expect(publish).toHaveBeenLastCalledWith({
      keyInfo: { configured: true, last4: '5678' },
      keyStatus: null,
      models: [],
      keyError: 'expired',
      changingKey: false,
    });
  });

  it('closes the editor after validation and ignores late model names after a clear', async () => {
    const { invoke, publish, saveKey, clearKey } = setup();
    const models = Promise.withResolvers<unknown>();
    invoke
      .mockResolvedValueOnce(success(PLAN))
      .mockReturnValueOnce(models.promise)
      .mockResolvedValueOnce(success({ configured: false, last4: '' }));

    await saveKey('new-key');
    await clearKey();
    models.resolve(success([{ id: 'old' }]));
    await models.promise;
    expect(publish).toHaveBeenLastCalledWith({
      keyInfo: { configured: false, last4: '' },
      keyStatus: null,
      models: [],
      keyError: null,
      changingKey: false,
    });
  });

  it('does not read the old key when the panel reopens during a save', async () => {
    const { invoke, publish, saveKey, reload } = setup();
    const validation = Promise.withResolvers<unknown>();
    invoke.mockReturnValueOnce(validation.promise).mockResolvedValueOnce(success([]));
    const saved = saveKey('new-key');
    await reload();
    expect(invoke).toHaveBeenCalledTimes(1);
    validation.resolve(success(PLAN));
    expect(await saved).toBe(true);
    expect(publish).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyStatus: PLAN, changingKey: false }),
    );
  });

  it('distinguishes a missing order from a rejected IPC call', async () => {
    const { invoke } = setup();
    invoke.mockResolvedValueOnce(success(null)).mockRejectedValueOnce(new Error('IPC unavailable'));
    await expect(fetchPendingPurchaseApi()).resolves.toEqual(success(null));
    await expect(redeemApi('CODE')).resolves.toEqual({ success: false, error: 'IPC unavailable' });
  });
});

describe('the checkout timer', () => {
  it.each(['redemption', 'unsaved', 'confirm-abandon', 'starting'] as const)(
    'waits for explicit action in the %s phase',
    async (phase) => {
      vi.useFakeTimers();
      const { invoke } = setup();
      const busy = vi.fn();
      watchPurchase(phase, vi.fn(), vi.fn(), busy);
      await vi.advanceTimersByTimeAsync(12000);
      expect(invoke).not.toHaveBeenCalled();
      expect(busy).not.toHaveBeenCalled();
    },
  );

  it('keeps polling for payment after the checkout link expires', async () => {
    vi.useFakeTimers();
    const { invoke } = setup();
    const pending = success({ ...ORDER, status: 'pending', stored: false, canReopen: false });
    invoke.mockResolvedValueOnce(pending).mockResolvedValueOnce(success(ORDER));
    const result = vi.fn();
    const stored = vi.fn();
    const close = watchPurchase('payment', result, stored, vi.fn());
    await vi.advanceTimersByTimeAsync(3000);
    expect(result).toHaveBeenCalledExactlyOnceWith(pending);
    expect(stored).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(9000);
    expect(stored).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledTimes(2);
    close?.();
  });

  it.each([{ status: 'ready', redemptionPending: true }, { status: 'unsaved' }])(
    'stops auto-polling when a paid purchase needs manual recovery ($status)',
    async (outcome) => {
      vi.useFakeTimers();
      const { invoke } = setup();
      invoke.mockResolvedValueOnce(success({ ...ORDER, stored: false, ...outcome }));
      const stored = vi.fn();
      const close = watchPurchase('collecting', vi.fn(), stored, vi.fn());
      await vi.advanceTimersByTimeAsync(12000);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(stored).not.toHaveBeenCalled();
      close?.();
    },
  );

  it('waits for the previous poll, retries a failed request and stops after collection', async () => {
    vi.useFakeTimers();
    const { invoke } = setup();
    const response = Promise.withResolvers<unknown>();
    invoke.mockReturnValueOnce(response.promise).mockResolvedValueOnce(success(ORDER));
    const result = vi.fn();
    const stored = vi.fn();
    const busy = vi.fn();
    const close = watchPurchase('payment', result, stored, busy);
    await vi.advanceTimersByTimeAsync(12000);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(busy.mock.calls).toEqual([[true]]);
    response.reject(new Error('timeout'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(result.mock.calls).toEqual([[{ success: false, error: 'timeout' }], [success(ORDER)]]);
    await vi.advanceTimersByTimeAsync(9000);
    expect(stored).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(busy.mock.calls).toEqual([[true], [false], [true], [false]]);
    close?.();
  });

  it('refreshes the account after a late write without updating a closed dialog', async () => {
    vi.useFakeTimers();
    const { invoke } = setup();
    const response = Promise.withResolvers<unknown>();
    invoke.mockReturnValueOnce(response.promise);
    const result = vi.fn();
    const stored = vi.fn();
    const close = watchPurchase('payment', result, stored, vi.fn());
    await vi.advanceTimersByTimeAsync(3000);
    close?.();
    response.resolve(success(ORDER));
    await vi.advanceTimersByTimeAsync(9000);
    expect(result).not.toHaveBeenCalled();
    expect(stored).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
