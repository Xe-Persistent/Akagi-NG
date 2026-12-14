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

export interface CheckoutLink {
  checkoutUrl: string;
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
  status: CheckoutState;
  plan: string;
  expiresAt: string;
  days: number;
}

export interface PurchaseStatus extends CheckoutSummary {
  stored: boolean;
  message?: string;
}

export interface OnlineReplies {
  'online:key-info': KeyInfo;
  'online:set-key': KeyStatus;
  'online:clear-key': KeyInfo;
  'online:key-status': KeyStatus;
  'online:models': RemoteModel[];
  'online:health': ServerHealth;
  'online:redeem': RedeemOutcome;
  'online:start-purchase': CheckoutLink;
  'online:pending-purchase': { product: string } | null;
  'online:poll-purchase': PurchaseStatus;
}
