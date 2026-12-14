import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { PurchaseStatus } from '@akagi-ng/shared/online';
import type { ProductId } from '@akagi-ng/shared/products';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  fetchPendingPurchaseApi,
  fetchPurchaseContextApi,
  pollPurchaseApi,
  startPurchaseApi,
} from '@/api/online';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/** Creem's status flips within seconds of the payment; three seconds is idle enough. */
const PURCHASE_POLL_MS = 3000;

/** Product ids the server sells, with the i18n key that labels each one. */
const PRODUCTS = [
  { id: 'pro-30', labelKey: 'settings.ot.products.pro_30' },
  { id: 'pro-90', labelKey: 'settings.ot.products.pro_90' },
  { id: 'pro-monthly', labelKey: 'settings.ot.products.pro_monthly' },
  { id: 'pro-yearly', labelKey: 'settings.ot.products.pro_yearly' },
] as const;

interface OnlinePurchaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once a key was stored, so the caller can refresh its state. */
  onStored: () => void;
}

/** A slow request must finish before the next three-second wait begins. */
export function watchPurchase(
  onResult: (result: IpcResult<PurchaseStatus>) => void,
  onStored: () => void,
) {
  let closed = false;
  const poll = async () => {
    const result = await pollPurchaseApi();
    // A completed write still changes the account if the dialog just closed.
    if (result.success && result.data.stored) onStored();
    if (closed) return;
    onResult(result);
    if (!result.success || result.data.status === 'pending') {
      timer = setTimeout(poll, PURCHASE_POLL_MS);
    }
  };
  let timer = setTimeout(poll, PURCHASE_POLL_MS);
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}

type Checkout =
  | { phase: 'loading' | 'starting' }
  | { phase: 'choose' }
  | { phase: 'pending'; resumedProduct?: string }
  | { phase: 'finished'; result: PurchaseStatus };

/** Closing discards the view. The main process keeps the order for the next visit. */
export function OnlinePurchaseDialog({ open, onOpenChange, onStored }: OnlinePurchaseDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{t('settings.ot.purchase_title')}</DialogTitle>
          <DialogDescription>{t('settings.ot.purchase_desc')}</DialogDescription>
        </DialogHeader>
        {open && <PurchaseView onStored={onStored} />}
      </DialogContent>
    </Dialog>
  );
}

function PurchaseView({ onStored }: Pick<OnlinePurchaseDialogProps, 'onStored'>) {
  const { t } = useTranslation();
  const [order, setOrder] = useState<Checkout>({ phase: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const stored = useEffectEvent(onStored);

  useEffect(() => {
    let closed = false;
    void fetchPendingPurchaseApi().then((pending) => {
      if (closed) return;
      if (!pending.success) {
        setError(pending.error);
        return;
      }
      setOrder(
        pending.data
          ? { phase: 'pending', resumedProduct: pending.data.product }
          : { phase: 'choose' },
      );
    });
    return () => {
      closed = true;
    };
  }, []);

  useEffect(() => {
    if (order.phase !== 'pending') return;
    return watchPurchase((result) => {
      if (!result.success) {
        setError(result.error);
        return;
      }
      setError(null);
      if (result.data.status !== 'pending') {
        setOrder({ phase: 'finished', result: result.data });
      }
    }, stored);
  }, [order.phase]);

  async function start(product: ProductId) {
    setOrder({ phase: 'starting' });
    setError(null);
    const context = await fetchPurchaseContextApi();
    const result = context.success
      ? await startPurchaseApi({ product, renew: false, revision: context.data.revision })
      : context;
    if (result.success) {
      setOrder({ phase: 'pending' });
    } else {
      setOrder({ phase: 'choose' });
      setError(result.error);
    }
  }

  const message = (() => {
    if (order.phase === 'pending') {
      const id = order.resumedProduct;
      if (!id) return t('settings.ot.purchase_pending');
      const product = PRODUCTS.find((entry) => entry.id === id);
      return t('settings.ot.purchase_resuming', { product: product ? t(product.labelKey) : id });
    }
    if (order.phase !== 'finished') return null;
    const status = order.result;
    switch (status.status) {
      case 'ready':
        return status.stored ? t('settings.ot.purchase_ready') : status.message;
      case 'delivered':
        return t('settings.ot.purchase_delivered');
      case 'expired':
        return t('settings.ot.purchase_expired');
      case 'refunded':
      case 'cancelled':
      case 'suspended':
        return t('settings.ot.purchase_failed');
      default:
        return status.message;
    }
  })();

  return (
    <div className='space-y-2'>
      {order.phase === 'pending' || order.phase === 'finished' ? (
        <>
          <p className='text-sm'>{message}</p>
          {order.phase === 'finished' && order.result.expiresAt && (
            <p className='text-xs text-muted-foreground'>
              {t('settings.ot.expires_at')}: {order.result.expiresAt}
            </p>
          )}
        </>
      ) : (
        <>
          <p className='text-sm font-medium'>{t('settings.ot.purchase_choose')}</p>
          {PRODUCTS.map((product) => (
            <Button
              key={product.id}
              variant='outline'
              className='w-full justify-start'
              disabled={order.phase !== 'choose'}
              onClick={() => void start(product.id)}
            >
              {t(product.labelKey)}
            </Button>
          ))}
        </>
      )}
      {error && <p className='text-xs wrap-break-word text-destructive'>{error}</p>}
    </div>
  );
}
