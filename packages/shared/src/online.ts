import type { ProductId } from './products.js';

export interface PurchaseContext {
  state: 'none' | 'active' | 'expired' | 'unverified' | 'rejected';
  last4: string;
  plan: string;
  expiresAt: string;
  revision: number;
}

export interface PurchaseOptions {
  product: ProductId;
  renew: boolean;
  revision: number;
  confirmDowngrade?: boolean;
}

export interface KeyInfo {
  configured: boolean;
  last4: string;
}

export interface KeyStatus {
  plan: string;
  expiresAt: string;
  usageToday: number;
  rpd: number;
  rpm: number;
  topk: number;
}

export interface RemoteModel {
  id: string;
  game: string;
  description: string;
}

export interface ServerHealth {
  status: string;
  queueDepth: number;
  workersAlive: boolean;
}

export interface RedeemOutcome {
  keyLast4: string;
  plan: string;
  expiresAt: string;
  extended: boolean;
}

export interface PendingPurchase {
  product: string;
  phase: 'payment' | 'redemption' | 'collecting' | 'unsaved';
  canReopen: boolean;
}

export type CheckoutState =
  | 'pending'
  | 'ready'
  | 'delivered'
  | 'refunded'
  | 'cancelled'
  | 'expired'
  | 'suspended'
  | 'unknown';

export interface CheckoutSummary {
  plan: string;
  expiresAt: string;
  days: number;
}

export interface PurchaseStatus extends CheckoutSummary {
  status: CheckoutState | 'abandoned' | 'unsaved';
  stored: boolean;
  canReopen?: boolean;
  planChanged?: boolean;
  redemptionPending?: boolean;
  message?: string;
}
