import type { PurchaseContext, PurchaseOptions } from '@akagi-ng/shared/online';
import { getProduct, type ProductId } from '@akagi-ng/shared/products';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { PurchaseConfirmation } from '@/components/settings/OnlinePurchaseDialog';
import { OnlineRedeemDialog } from '@/components/settings/OnlineRedeemDialog';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const clicks = new Map<string, () => void>();
vi.mock('@/components/ui/button', () => ({
  Button({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
    if (onClick && typeof children === 'string') clicks.set(children, onClick);
    return createElement('button', null, children);
  },
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: 'section',
  DialogContent: 'div',
  DialogHeader: 'header',
  DialogTitle: 'h2',
  DialogDescription: 'p',
}));

const active: PurchaseContext = {
  state: 'active',
  last4: '1234',
  plan: 'pro',
  expiresAt: '2027-01-01',
  revision: 4,
};

const onStart = vi.fn<(options: PurchaseOptions) => void>();

function confirmation(id: ProductId, context = active, refused = false) {
  const product = getProduct(id);
  if (!product) throw new Error(`Missing product: ${id}`);
  onStart.mockClear();
  clicks.clear();
  const html = renderToStaticMarkup(
    createElement(PurchaseConfirmation, { product, context, refused, onStart }),
  );
  expect(onStart).not.toHaveBeenCalled();
  return html;
}

describe('MJOT purchases', () => {
  it('lets a buyer renew, upgrade or choose a new key', () => {
    const renewal = confirmation('pro-30');
    expect(renewal).toContain('settings.ot.purchase_renew');
    expect(renewal).toContain('settings.ot.redeem_renew');
    expect(renewal).toContain('settings.ot.purchase_new');
    clicks.get('settings.ot.redeem_renew')?.();
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      product: 'pro-30',
      revision: 4,
      renew: true,
    });
    const upgrade = confirmation('max-90');
    expect(upgrade).toContain('settings.ot.purchase_upgrade_key');
    expect(upgrade).toContain('settings.ot.purchase_new');
    expect(upgrade).not.toContain('settings.ot.redeem_renew');
    clicks.get('settings.ot.purchase_upgrade_key')?.();
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      product: 'max-90',
      revision: 4,
      renew: true,
    });
  });

  it.each(['pro-30', 'pro-90', 'pro-monthly', 'pro-yearly'] as const)(
    'requires confirmation before replacing Max with %s and offers a copy action',
    (id) => {
      const html = confirmation(id, { ...active, plan: 'max' });
      expect(html).toContain('settings.ot.purchase_downgrade');
      expect(html).toContain('settings.ot.purchase_copy');
      expect(html).toContain('settings.ot.purchase_confirm_downgrade');
      expect(html).not.toContain('settings.ot.purchase_new');
      expect(html).not.toContain('settings.ot.redeem_renew');
      clicks.get('settings.ot.purchase_confirm_downgrade')?.();
      expect(onStart).toHaveBeenCalledExactlyOnceWith({
        product: id,
        revision: 4,
        renew: false,
        confirmDowngrade: true,
      });
    },
  );

  it.each(['expired', 'unverified'] as const)('allows either choice for an %s key', (state) => {
    const html = confirmation('max-30', { ...active, state, plan: '', expiresAt: '' });
    expect(html).toContain(`settings.ot.purchase_${state}_key`);
    expect(html).toContain('settings.ot.redeem_renew');
    expect(html).toContain('settings.ot.purchase_new');
  });

  it('requires an explicit new purchase for subscriptions and refused renewals', () => {
    const subscription = confirmation('max-monthly');
    const rejected = confirmation('pro-90', { ...active, state: 'rejected' });
    const refused = confirmation('max-30', active, true);
    expect(subscription).toContain('settings.ot.purchase_subscription');
    expect(rejected).toContain('settings.ot.purchase_rejected_key');
    expect(refused).toContain('settings.ot.purchase_refused');
    clicks.get('settings.ot.purchase_new')?.();
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      product: 'max-30',
      revision: 4,
      renew: false,
    });
    for (const html of [subscription, rejected, refused]) {
      expect(html).toContain('settings.ot.purchase_new');
      expect(html).not.toContain('settings.ot.purchase_upgrade_key');
      expect(html).not.toContain('settings.ot.redeem_renew');
    }
  });

  it('hides renewal and copy actions when no key exists', () => {
    const html = confirmation('max-90', {
      ...active,
      state: 'none',
      last4: '',
      plan: '',
      expiresAt: '',
    });
    expect(html).toContain('settings.ot.purchase_new');
    expect(html).not.toContain('settings.ot.redeem_renew');
    expect(html).not.toContain('settings.ot.purchase_copy');
  });
});

it('defaults to renewal only when the server confirmed a plan', () => {
  const render = (status: Pick<PurchaseContext, 'plan' | 'expiresAt'> | null) =>
    renderToStaticMarkup(
      createElement(OnlineRedeemDialog, {
        open: true,
        onOpenChange: vi.fn(),
        onStored: vi.fn(),
        configured: true,
        status,
        last4: active.last4,
      }),
    );
  expect(render(active)).toContain('aria-checked="true"');
  expect(render({ plan: '', expiresAt: '' })).toContain('aria-checked="false"');
  const unverified = render(null);
  expect(unverified).toContain('aria-checked="false"');
  expect(unverified).toContain('settings.ot.purchase_replace');
});
