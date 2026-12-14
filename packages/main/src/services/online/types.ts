import type { CheckoutState, CheckoutSummary, RedeemOutcome } from '@akagi-ng/shared/online';

/** One row of the server's top-k distribution. `action` is a coarse label. */
export interface ReactCandidate {
  action: string;
  prob: number;
}

/** `POST /v3/react`. The ranking can be absent or incomplete after validation. */
export interface ReactResponse {
  reaction: Record<string, unknown> | null;
  candidates: ReactCandidate[];
  model: string | null;
}

/** `POST /v3/redeem` — `key` is present only when a new key was minted. */
export interface RedeemResult extends Omit<RedeemOutcome, 'keyLast4'> {
  key: string | null;
}

/** `POST /creem/create-checkout`. */
export interface CheckoutCreated {
  checkoutUrl: string;
  checkoutId: string;
  claimSecret: string;
}

/** `POST /creem/result` — reuses the order-result shape for both product kinds. */
export interface CheckoutResult extends CheckoutSummary {
  status: CheckoutState;
  key: string | null;
  code: string | null;
}

/** The settings the decision path reads at every decision. */
export interface OnlineConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model4p: string;
  model3p: string;
  reactTimeoutMs: number;
}
