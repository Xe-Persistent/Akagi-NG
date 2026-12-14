import type { CheckoutSummary, PendingPurchase, PurchaseStatus } from '@akagi-ng/shared/online';
import { canStackOnto, isUpgrade, type Product } from '@akagi-ng/shared/products';
import { clipboard, shell } from 'electron';

import { createLogger } from '../../logging/index.js';
import { isRecord } from '../../shared/utils.js';
import { InferenceClient, InferenceError, isCreemUrl } from './inference-client.js';
import {
  assertCanStoreSecrets,
  clearApiKey,
  clearSecret,
  PENDING_SECRET,
  readApiKey,
  readSecret,
  readStoredApiKey,
  replaceKeyAndClearCheckout,
  writeApiKey,
  writeSecret,
} from './secret-store.js';
import type { RedeemResult } from './types.js';

const logger = createLogger('Online');

const PAYMENT_LINK_MAX_AGE_MS = 60 * 60 * 1000;

interface Renewal {
  key: string;
  plan: string;
}

interface Voucher extends CheckoutSummary {
  code: string;
}

interface PendingCheckout {
  checkoutId: string;
  checkoutUrl?: string;
  claimSecret: string;
  product: string;
  startedAt: number;
  renewal?: Renewal;
  voucher?: Voucher;
}

type PollAction = 'poll' | 'retry' | 'abandon';
type PollResult = PurchaseStatus & { keyChanged?: boolean };

interface ClaimedPurchase {
  key: string;
  status: PurchaseStatus;
}

/** One in-memory session per checkout, including a key waiting for a local write. */
interface CheckoutSession {
  order: PendingCheckout;
  polling?: Promise<PollResult>;
  claimed?: ClaimedPurchase | Voucher;
}

type CheckoutClient = Pick<InferenceClient, 'createCheckout' | 'checkoutResult' | 'redeem'>;

interface PurchaseManagerDeps {
  createClient?: () => CheckoutClient;
  openExternal?: (url: string) => Promise<void>;
  now?: () => number;
}

/**
 * The Creem flow: **create → pay in the browser → poll**.
 *
 * The checkout id and its one-time claim secret are kept encrypted so a poll can
 * resume after a restart: the credential is only ever handed to whoever holds
 * that secret, and a closed app would otherwise lose a purchase the buyer paid
 * for. A one-time purchase can return a key directly or a code to redeem.
 */
export class PurchaseManager {
  private readonly createClient: () => CheckoutClient;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly now: () => number;

  private pending: CheckoutSession | null = null;
  private unsavedRedemption?: { code: string; result: RedeemResult & { key: string } };

  public constructor(deps: PurchaseManagerDeps = {}) {
    this.createClient = deps.createClient ?? (() => new InferenceClient({ apiKey: '' }));
    this.openExternal = deps.openExternal ?? ((url) => shell.openExternal(url));
    this.now = deps.now ?? Date.now;
  }

  public get isPolling(): boolean {
    return this.pending?.polling !== undefined;
  }

  public get pendingPurchase(): PendingPurchase | null {
    const session = this.loadPending();
    if (!session) return null;
    const { product, voucher } = session.order;
    if (session.claimed && 'key' in session.claimed) {
      return { product, phase: 'unsaved', canReopen: false };
    }
    if (session.claimed || (voucher && session.polling)) {
      return { product, phase: 'collecting', canReopen: false };
    }
    if (voucher) return { product, phase: 'redemption', canReopen: false };
    return { product, phase: 'payment', canReopen: Boolean(this.paymentUrl(session)) };
  }

  public async redeemCode(code: string, email: string | undefined, renew: boolean) {
    if (!this.unsavedRedemption) {
      this.assertKeyChangeAllowed();
      const renewKey = renew ? readStoredApiKey() : undefined;
      if (renew && !renewKey) throw new Error('There is no stored key to renew');
      assertCanStoreSecrets();
      const result = await this.createClient().redeem(code, { email, renewKey });
      if (!result.key) {
        if (!result.extended || !renewKey) {
          throw new Error('The code was accepted but no key was returned');
        }
        return { ...result, key: renewKey, keyChanged: false };
      }
      this.unsavedRedemption = { code, result: { ...result, key: result.key } };
    }

    if (this.unsavedRedemption.code !== code) {
      throw new Error('Retry saving the previous redemption first.');
    }
    const { result } = this.unsavedRedemption;
    try {
      const keyChanged = this.saveIssuedKey(result.key);
      return { ...result, keyChanged };
    } catch (error) {
      logger.error('Could not save the redeemed API key', error);
      throw new Error(
        'Code redeemed. Retry with the same code to save the key before closing Akagi NG.',
        { cause: error },
      );
    }
  }

  public async start(product: Product, renewal?: Renewal): Promise<void> {
    if (this.unsavedRedemption || this.loadPending()) {
      throw new Error('A purchase or redemption is already in progress');
    }
    if (renewal) {
      if (product.days === null) throw new Error('Subscriptions cannot renew an existing key');
      if (renewal.plan && !canStackOnto(renewal.plan, product.plan)) {
        throw new Error('The selected plan cannot renew this key');
      }
    }

    assertCanStoreSecrets();
    const client = this.createClient();
    const created = renewal
      ? await client.createCheckout(product.id, false, renewal.key)
      : await client.createCheckout(product.id, product.days !== null);

    const order = {
      ...created,
      product: product.id,
      startedAt: this.now(),
      renewal,
    };
    writeSecret(PENDING_SECRET, JSON.stringify(order));
    this.pending = { order };
    try {
      await this.openCheckout(created.checkoutUrl);
    } catch (error) {
      this.clearPending();
      throw error;
    }
    logger.info(`Creem checkout started for ${product.id}`);
  }

  private paymentUrl({ order, claimed }: CheckoutSession): string | undefined {
    if (claimed || order.voucher || this.now() - order.startedAt >= PAYMENT_LINK_MAX_AGE_MS) {
      return undefined;
    }
    return order.checkoutUrl;
  }

  public async reopen(): Promise<void> {
    const session = this.loadPending();
    const url = session && this.paymentUrl(session);
    if (!url) throw new Error('No payment page is available for this order');
    await this.openCheckout(url);
  }

  private async openCheckout(url: string): Promise<void> {
    if (!isCreemUrl(url)) {
      throw new Error('The checkout link is not a Creem address; it was not opened');
    }
    try {
      await this.openExternal(url);
    } catch {
      throw new Error('Could not open the checkout in your browser. Please try again.');
    }
  }

  /** All callers share one request, including any follow-up redemption. */
  public async poll(action: PollAction = 'poll'): Promise<PollResult> {
    const session = this.loadPending();
    if (!session) return noPurchase();
    session.polling ??= this.collect(session, action).finally(() => {
      session.polling = undefined;
    });
    return session.polling;
  }

  private async collect(session: CheckoutSession, action: PollAction): Promise<PollResult> {
    const { checkoutId, claimSecret, renewal, voucher } = session.order;
    // A lost redemption response does not tell us whether the code was spent.
    if (voucher && !session.claimed && action !== 'retry') return pendingRedemption(voucher);
    if (renewal && readStoredApiKey() !== renewal.key) {
      throw new Error('Restore the original key to resume this renewal');
    }
    if (session.claimed) {
      return 'code' in session.claimed
        ? this.saveVoucher(session, session.claimed, this.createClient())
        : this.saveClaim(session.claimed);
    }

    assertCanStoreSecrets();
    const client = this.createClient();
    if (voucher) return this.redeem(session, voucher, client);
    if (action === 'retry') throw new Error('No purchase code is waiting for redemption');

    const result = await client.checkoutResult(checkoutId, claimSecret);
    const { status, plan, expiresAt, days } = result;
    const summary: PurchaseStatus = { status, plan, expiresAt, days, stored: false };
    switch (status) {
      case 'delivered':
      case 'refunded':
      case 'cancelled':
      case 'expired':
      case 'suspended':
        this.clearPending();
        return summary;
      case 'ready':
        break;
      case 'pending':
      case 'unknown':
        if (action !== 'abandon') {
          return { ...summary, status: 'pending', canReopen: Boolean(this.paymentUrl(session)) };
        }
        if (status !== 'pending') throw new Error('Could not confirm that the checkout is unpaid');
        // This only forgets the local claim. It cannot cancel a payment at Creem.
        this.clearPending();
        return { ...summary, status: 'abandoned' };
    }

    if (result.key) return this.claim(session, result.key, summary);
    if (!result.code) {
      this.clearPending();
      return {
        ...summary,
        message: 'The purchase is complete but no key was returned; check your email',
      };
    }

    // Persist the one-time code before making the first redemption request.
    session.claimed = { code: result.code, plan, expiresAt, days };
    return this.saveVoucher(session, session.claimed, client);
  }

  private saveVoucher(session: CheckoutSession, voucher: Voucher, client: CheckoutClient) {
    const order = { ...session.order, voucher };
    writeSecret(PENDING_SECRET, JSON.stringify(order));
    session.order = order;
    session.claimed = undefined;
    return this.redeem(session, voucher, client);
  }

  private async redeem(
    session: CheckoutSession,
    voucher: Voucher,
    client: CheckoutClient,
  ): Promise<PollResult> {
    const { renewal } = session.order;
    let redeemed: RedeemResult;
    try {
      redeemed = await client.redeem(voucher.code, renewal ? { renewKey: renewal.key } : undefined);
    } catch (error) {
      const reason = error instanceof InferenceError ? (error.status ?? error.kind) : 'unknown';
      logger.warn(`Purchase redemption failed (${reason})`);
      return pendingRedemption(voucher);
    }
    const key = redeemed.key ?? (redeemed.extended ? renewal?.key : undefined);
    if (!key) {
      logger.warn('Purchase redemption returned no key or confirmed extension');
      return pendingRedemption(voucher);
    }
    return this.claim(session, key, {
      status: 'ready',
      plan: redeemed.plan || voucher.plan,
      expiresAt: redeemed.expiresAt || voucher.expiresAt,
      days: voucher.days,
      stored: false,
    });
  }

  private claim(session: CheckoutSession, key: string, summary: PurchaseStatus): PollResult {
    const { renewal } = session.order;
    if (renewal && key === renewal.key && isUpgrade(renewal.plan, summary.plan)) {
      summary.planChanged = true;
    }

    // The server may issue this key only once. Retry a failed write locally.
    session.claimed = { key, status: summary };
    return this.saveClaim(session.claimed);
  }

  private saveClaim({ key, status }: ClaimedPurchase): PollResult {
    try {
      const keyChanged = this.saveIssuedKey(key);
      logger.info('Purchase complete. The API key is stored.');
      return { ...status, stored: true, keyChanged };
    } catch (error) {
      logger.error('Could not save the purchased API key', error);
      return { ...status, status: 'unsaved', stored: false };
    }
  }

  private saveIssuedKey(key: string): boolean {
    const keyChanged = key !== readApiKey();
    if (this.pending) {
      replaceKeyAndClearCheckout(key);
      this.pending = null;
    } else {
      writeApiKey(key);
      this.unsavedRedemption = undefined;
    }
    return keyChanged;
  }

  public async takeVoucher(): Promise<void> {
    const session = this.loadPending();
    if (!session?.order.voucher || session.claimed || session.polling) {
      throw new Error('No unredeemed purchase code is available');
    }
    await clipboard.writeText(session.order.voucher.code);
    if (this.pending === session) this.clearPending();
  }

  public assertKeyChangeAllowed(key?: string): void {
    if (this.unsavedRedemption) throw new Error('Retry saving the previous redemption first.');
    const session = this.loadPending();
    if (session && (!key || key !== session.order.renewal?.key)) {
      throw new Error('Finish the pending purchase before changing the API key.');
    }
  }

  public clearKey(): void {
    this.assertKeyChangeAllowed();
    clearApiKey();
  }

  private loadPending(): CheckoutSession | null {
    if (!this.pending) {
      const raw = readSecret(PENDING_SECRET);
      if (!raw) return null;
      const order = parsePending(raw);
      if (!order) {
        this.clearPending();
        return null;
      }
      this.pending = { order };
    }
    return this.pending;
  }

  private clearPending(): void {
    clearSecret(PENDING_SECRET);
    this.pending = null;
  }
}

function pendingRedemption({ plan, expiresAt, days }: Voucher): PurchaseStatus {
  return { status: 'ready', plan, expiresAt, days, stored: false, redemptionPending: true };
}

function noPurchase(): PurchaseStatus {
  return {
    status: 'unknown',
    plan: '',
    expiresAt: '',
    days: 0,
    stored: false,
    message: 'No purchase in progress',
  };
}

function parsePending(raw: string): PendingCheckout | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isPendingCheckout(parsed) ? parsed : null;
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPendingCheckout(value: unknown): value is PendingCheckout {
  if (!isRecord(value)) return false;
  const { renewal, voucher } = value;
  return (
    (renewal === undefined ||
      (isRecord(renewal) && hasText(renewal.key) && typeof renewal.plan === 'string')) &&
    (voucher === undefined ||
      (isRecord(voucher) &&
        hasText(voucher.code) &&
        typeof voucher.plan === 'string' &&
        typeof voucher.expiresAt === 'string' &&
        Number.isSafeInteger(voucher.days))) &&
    hasText(value.checkoutId) &&
    (value.checkoutUrl === undefined || hasText(value.checkoutUrl)) &&
    hasText(value.claimSecret) &&
    hasText(value.product) &&
    Number.isSafeInteger(value.startedAt)
  );
}
