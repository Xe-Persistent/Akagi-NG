import type { CheckoutLink, PurchaseStatus } from '@akagi-ng/shared/online';
import { shell } from 'electron';

import { createLogger } from '../../logging/index.js';
import { isRecord } from '../../shared/utils.js';
import { InferenceClient, isCreemUrl } from './inference-client.js';
import {
  assertCanStoreSecrets,
  clearSecret,
  PENDING_SECRET,
  readSecret,
  replaceKeyAndClearCheckout,
  writeSecret,
} from './secret-store.js';

const logger = createLogger('Online');

/** A checkout older than this is abandoned; Creem sessions do not last longer. */
const PENDING_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * The products the service sells. `days` is null for the auto-renewing plans,
 * which is also what decides the `redeem` flag: a one-time purchase is redeemed
 * server-side into a key, a subscription only ever carries one.
 */
const CREEM_PRODUCTS = [
  { id: 'pro-30', days: 30 },
  { id: 'pro-90', days: 90 },
  { id: 'pro-monthly', days: null },
  { id: 'pro-yearly', days: null },
] as const;

interface PendingCheckout {
  checkoutId: string;
  claimSecret: string;
  product: string;
  startedAt: number;
}

interface ClaimedPurchase {
  key: string;
  status: PurchaseStatus;
}

/** One in-memory session per checkout, including a key waiting for a local write. */
interface CheckoutSession {
  order: PendingCheckout;
  polling?: Promise<PurchaseStatus>;
  claimed?: ClaimedPurchase;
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
 * for. `redeem: true` on one-time products means the poll returns the key
 * itself, so no code stays unspent.
 */
export class PurchaseManager {
  private readonly createClient: () => CheckoutClient;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly now: () => number;

  private pending: CheckoutSession | null = null;
  private startRevision = 0;

  public constructor(deps: PurchaseManagerDeps = {}) {
    this.createClient = deps.createClient ?? (() => new InferenceClient({ apiKey: '' }));
    this.openExternal = deps.openExternal ?? ((url) => shell.openExternal(url));
    this.now = deps.now ?? Date.now;
  }

  public get isPolling(): boolean {
    return this.pending?.polling !== undefined;
  }

  /** The product a checkout is in progress for, for labelling the dialog. */
  public get pendingProduct(): string | null {
    return this.loadPending()?.order.product ?? null;
  }

  /**
   * Create a checkout and hand the buyer to Creem. Not idempotent: every call
   * opens a new checkout, so a double submit charges twice and the second
   * checkout replaces the first.
   */
  public async start(product: string): Promise<CheckoutLink> {
    const definition = CREEM_PRODUCTS.find((entry) => entry.id === product);
    if (!definition) throw new Error(`Unknown product: ${product}`);

    assertCanStoreSecrets();
    const revision = ++this.startRevision;
    const created = await this.createClient().createCheckout(
      definition.id,
      definition.days !== null,
    );
    if (revision !== this.startRevision) throw new Error('Checkout creation was cancelled');
    if (!isCreemUrl(created.checkoutUrl)) {
      throw new Error('The checkout link is not a Creem address; it was not opened');
    }

    const order = {
      checkoutId: created.checkoutId,
      claimSecret: created.claimSecret,
      product: definition.id,
      startedAt: this.now(),
    };
    writeSecret(PENDING_SECRET, JSON.stringify(order));
    this.pending = { order };
    logger.info(`Creem checkout started for ${definition.id}`);

    await this.openExternal(created.checkoutUrl);
    return { checkoutUrl: created.checkoutUrl };
  }

  /** All callers share one request, including any follow-up redemption. */
  public async poll(): Promise<PurchaseStatus> {
    const session = this.loadPending();
    if (!session) return noPurchase();
    session.polling ??= this.collect(session).finally(() => {
      session.polling = undefined;
    });
    return session.polling;
  }

  private async collect(session: CheckoutSession): Promise<PurchaseStatus> {
    if (session.claimed) return this.saveClaim(session.claimed);

    assertCanStoreSecrets();
    const client = this.createClient();
    const { checkoutId, claimSecret } = session.order;
    const result = await client.checkoutResult(checkoutId, claimSecret);
    if (this.loadPending() !== session) return noPurchase();

    const { status, plan, expiresAt, days } = result;
    const summary = { status, plan, expiresAt, days, stored: false };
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
      default:
        // A new or malformed status is not proof that the claim has expired.
        return { ...summary, status: 'pending' };
    }

    // Older servers may return a redeemable code instead of the key itself.
    let key = result.key;
    if (!key && result.code) {
      key = (await client.redeem(result.code)).key;
      if (this.loadPending() !== session) return noPurchase();
    }

    if (!key) {
      this.clearPending();
      return {
        ...summary,
        message: 'The purchase is complete but no key was returned; check your email',
      };
    }

    // The server may issue this key only once. Retry a failed write locally.
    session.claimed = { key, status: summary };
    return this.saveClaim(session.claimed);
  }

  private saveClaim({ key, status }: ClaimedPurchase): PurchaseStatus {
    replaceKeyAndClearCheckout(key);
    this.pending = null;
    logger.info('Purchase complete. The API key is stored.');
    return { ...status, stored: true };
  }

  public cancel(): void {
    this.startRevision++;
    this.clearPending();
  }

  public clearKey(): void {
    this.startRevision++;
    replaceKeyAndClearCheckout('');
    this.pending = null;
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
    if (this.now() - this.pending.order.startedAt >= PENDING_MAX_AGE_MS) {
      this.clearPending();
    }
    return this.pending;
  }

  private clearPending(): void {
    clearSecret(PENDING_SECRET);
    this.pending = null;
  }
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
  return (
    isRecord(value) &&
    hasText(value.checkoutId) &&
    hasText(value.claimSecret) &&
    hasText(value.product) &&
    typeof value.startedAt === 'number' &&
    Number.isSafeInteger(value.startedAt)
  );
}
