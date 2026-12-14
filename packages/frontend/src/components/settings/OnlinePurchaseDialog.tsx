import type { IpcResult } from '@akagi-ng/shared/ipc';
import type {
  PendingPurchase,
  PurchaseContext,
  PurchaseOptions,
  PurchaseStatus,
} from '@akagi-ng/shared/online';
import {
  canStackOnto,
  getProduct,
  isDowngrade,
  isUpgrade,
  planLabel,
  type Product,
  PRODUCTS,
} from '@akagi-ng/shared/products';
import type { TFunction } from 'i18next';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  abandonPurchaseApi,
  copyKeyApi,
  fetchPendingPurchaseApi,
  fetchPurchaseContextApi,
  pollPurchaseApi,
  reopenPurchaseApi,
  retryRedemptionApi,
  startPurchaseApi,
  takeVoucherApi,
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

function productLabel(product: Product, t: TFunction) {
  const term =
    product.days !== null
      ? t('settings.ot.products.days', { days: product.days })
      : product.id.endsWith('-monthly')
        ? t('settings.ot.products.monthly')
        : t('settings.ot.products.yearly');
  return `${planLabel(product.plan)} · ${term} · US$${product.price}`;
}

function purchaseChoice(context: PurchaseContext, product: Product) {
  if (context.state === 'active' && isDowngrade(context.plan, product.plan)) return 'downgrade';
  if (product.days === null || context.state === 'none' || context.state === 'rejected')
    return 'new';
  if (context.state === 'expired' || context.state === 'unverified') return 'ask';
  if (!canStackOnto(context.plan, product.plan)) return 'new';
  return isUpgrade(context.plan, product.plan) ? 'upgrade' : 'renew';
}

interface OnlinePurchaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once a key was stored, so the caller can refresh its state. */
  onStored: () => void;
}

type Checkout =
  | { phase: 'loading' | 'starting' | 'copied' | 'confirm-abandon' }
  | { phase: 'choose'; context: PurchaseContext; product?: Product; refused?: boolean }
  | PendingPurchase
  | { phase: 'finished'; result: PurchaseStatus };

const actions = {
  reopen: reopenPurchaseApi,
  abandon: abandonPurchaseApi,
  retry: retryRedemptionApi,
  save: pollPurchaseApi,
  copy: takeVoucherApi,
};

/** A slow request must finish before the next three-second wait begins. */
export function watchPurchase(
  phase: Checkout['phase'],
  onResult: (result: IpcResult<PurchaseStatus>) => void,
  onStored: () => void,
  onPolling: (polling: boolean) => void,
) {
  if (phase !== 'payment' && phase !== 'collecting') return;

  let closed = false;
  const poll = async () => {
    onPolling(true);
    const result = await pollPurchaseApi();
    // A completed write still changes the account if the dialog just closed.
    if (result.success && result.data.stored) onStored();
    if (closed) return;
    onPolling(false);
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

/** Closing discards the view. The main process keeps the order for the next visit. */
export function OnlinePurchaseDialog({ open, onOpenChange, onStored }: OnlinePurchaseDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-lg'>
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
  const [polling, setPolling] = useState(false);
  const stored = useEffectEvent(onStored);

  useEffect(() => {
    if (order.phase !== 'loading') return;
    let closed = false;
    void fetchPendingPurchaseApi().then(async (pending) => {
      if (closed) return;
      if (!pending.success) {
        setError(pending.error);
        return;
      }
      if (pending.data) {
        setOrder(pending.data);
        return;
      }
      const context = await fetchPurchaseContextApi();
      if (closed) return;
      if (context.success) setOrder({ phase: 'choose', context: context.data });
      else setError(context.error);
    });
    return () => {
      closed = true;
    };
  }, [order.phase]);

  useEffect(() => {
    return watchPurchase(
      order.phase,
      (result) => {
        if (!result.success) {
          setError(result.error);
          return;
        }
        setError(null);
        if (result.data.status !== 'pending') {
          setOrder({ phase: 'finished', result: result.data });
        } else if (result.data.canReopen === false) {
          setOrder((current) =>
            current.phase === 'payment' && current.canReopen
              ? { ...current, canReopen: false }
              : current,
          );
        }
      },
      stored,
      setPolling,
    );
  }, [order.phase]);

  async function start(options: PurchaseOptions) {
    if (order.phase !== 'choose') return;
    setOrder({ phase: 'starting' });
    setError(null);
    const result = await startPurchaseApi(options);
    if (result.success) {
      setOrder({ phase: 'payment', product: options.product, canReopen: true });
    } else if (result.code === 'renew_refused') {
      setOrder({ ...order, refused: true });
    } else {
      setOrder(order);
      setError(result.error);
    }
  }

  async function act(action: keyof typeof actions) {
    setOrder({ phase: 'starting' });
    setError(null);
    const result = await actions[action]();
    if (!result.success) {
      setError(result.error);
      setOrder(order);
      return;
    }
    if (result.data?.stored) onStored();
    if (action === 'copy') setOrder({ phase: 'copied' });
    else if (
      result.data &&
      result.data.status !== 'pending' &&
      result.data.status !== 'abandoned'
    ) {
      setOrder({ phase: 'finished', result: result.data });
    } else {
      setOrder({ phase: 'loading' });
    }
  }

  const redemption =
    order.phase === 'redemption' || (order.phase === 'finished' && order.result.redemptionPending);
  const unsaved =
    order.phase === 'unsaved' || (order.phase === 'finished' && order.result.status === 'unsaved');
  const message = (() => {
    if (unsaved) return t('settings.ot.purchase_unsaved');
    if (redemption) return t('settings.ot.purchase_unconfirmed');
    if (order.phase === 'copied') return t('settings.ot.purchase_code_copied');
    if (order.phase === 'loading' || order.phase === 'starting')
      return error ? null : t('settings.ot.purchase_loading');
    if (order.phase === 'collecting') return t('settings.ot.purchase_collecting');
    if (order.phase === 'payment') {
      const id = order.product;
      const product = getProduct(id);
      return t(order.canReopen ? 'settings.ot.purchase_pending' : 'settings.ot.purchase_checking', {
        product: product ? productLabel(product, t) : id,
      });
    }
    if (order.phase !== 'finished') return null;
    const status = order.result;
    switch (status.status) {
      case 'ready':
        if (!status.stored) return status.message;
        return status.planChanged
          ? t('settings.ot.purchase_changed', { plan: planLabel(status.plan) })
          : t('settings.ot.purchase_ready');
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
      {message && (
        <p role={unsaved ? 'alert' : 'status'} className='text-sm'>
          {message}
        </p>
      )}
      {unsaved && (
        <Button onClick={() => void act('save')}>{t('settings.ot.purchase_retry_save')}</Button>
      )}
      {order.phase === 'payment' && (
        <div className='flex flex-wrap gap-2'>
          {order.canReopen && (
            <Button disabled={polling} onClick={() => void act('reopen')}>
              {t('settings.ot.purchase_reopen')}
            </Button>
          )}
          <Button
            variant='outline'
            disabled={polling}
            onClick={() => {
              setError(null);
              setOrder({ phase: 'confirm-abandon' });
            }}
          >
            {t('settings.ot.purchase_abandon')}
          </Button>
        </div>
      )}
      {order.phase === 'confirm-abandon' && (
        <>
          <p role='alert' className='text-sm text-destructive'>
            {t('settings.ot.purchase_abandon_warning')}
          </p>
          <div className='flex flex-wrap gap-2'>
            <Button
              variant='outline'
              onClick={() => {
                setError(null);
                setOrder({ phase: 'loading' });
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button variant='destructive' onClick={() => void act('abandon')}>
              {t('settings.ot.purchase_confirm_abandon')}
            </Button>
          </div>
        </>
      )}
      {redemption && (
        <div className='flex flex-wrap gap-2'>
          <Button onClick={() => void act('retry')}>{t('settings.ot.purchase_retry')}</Button>
          <Button variant='outline' onClick={() => void act('copy')}>
            {t('settings.ot.purchase_take_code')}
          </Button>
        </div>
      )}
      {order.phase === 'finished' && order.result.expiresAt && (
        <p className='text-xs text-muted-foreground'>
          {t('settings.ot.expires_at')}: {order.result.expiresAt}
        </p>
      )}
      {order.phase === 'choose' && (
        <>
          <p className='text-sm font-medium'>{t('settings.ot.purchase_choose')}</p>
          <p className='text-xs text-muted-foreground'>{t('settings.ot.purchase_max')}</p>
          <div className='grid grid-flow-col grid-cols-2 grid-rows-4 gap-2'>
            {PRODUCTS.map((product) => (
              <Button
                key={product.id}
                size='2'
                className='h-auto min-h-8 whitespace-normal'
                variant={order.product === product ? 'default' : 'outline'}
                aria-pressed={order.product === product}
                onClick={() => {
                  setError(null);
                  setOrder({ phase: 'choose', context: order.context, product });
                }}
              >
                {productLabel(product, t)}
              </Button>
            ))}
          </div>
          {order.product && (
            <PurchaseConfirmation
              key={order.product.id}
              product={order.product}
              context={order.context}
              refused={order.refused}
              onStart={(options) => void start(options)}
            />
          )}
        </>
      )}
      {error && (
        <p role='alert' className='text-xs wrap-break-word text-destructive'>
          {error}
        </p>
      )}
    </div>
  );
}

interface ConfirmationProps {
  context: PurchaseContext;
  product: Product;
  refused?: boolean;
  onStart: (options: PurchaseOptions) => void;
}

export function PurchaseConfirmation({ context, product, refused, onStart }: ConfirmationProps) {
  const { t } = useTranslation();
  const [copy, setCopy] = useState<IpcResult<void> | null>(null);
  const choice = refused ? 'new' : purchaseChoice(context, product);
  const downgrade = choice === 'downgrade';
  const options = { product: product.id, revision: context.revision };

  return (
    <div className='space-y-2 border-t pt-3 text-sm' aria-live='polite'>
      {context.last4 && (
        <p className='text-xs text-muted-foreground'>
          {context.plan && `${planLabel(context.plan)} · `}
          {t('settings.ot.key_last4', { last4: context.last4 })}
          {context.expiresAt && ` · ${t('settings.ot.expires_at')}: ${context.expiresAt}`}
        </p>
      )}
      {product.days === null && <p>{t('settings.ot.purchase_subscription')}</p>}
      {refused && <p>{t('settings.ot.purchase_refused')}</p>}
      {context.state === 'rejected' && <p>{t('settings.ot.purchase_rejected_key')}</p>}
      {choice === 'ask' && (
        <p>
          {context.state === 'expired'
            ? t('settings.ot.purchase_expired_key')
            : t('settings.ot.purchase_unverified_key')}
        </p>
      )}
      {choice === 'renew' && <p>{t('settings.ot.purchase_renew', { days: product.days })}</p>}
      {choice === 'upgrade' && <p>{t('settings.ot.purchase_upgrade', { days: product.days })}</p>}
      {downgrade && <p className='text-destructive'>{t('settings.ot.purchase_downgrade')}</p>}
      {context.last4 && (
        <>
          {!downgrade && (
            <p className='text-xs text-muted-foreground'>{t('settings.ot.purchase_replace')}</p>
          )}
          <Button
            size='2'
            variant='soft'
            onClick={() => void copyKeyApi(context.revision).then(setCopy)}
          >
            {copy?.success ? t('settings.ot.purchase_copied') : t('settings.ot.purchase_copy')}
          </Button>
          {copy && !copy.success && (
            <p role='alert' className='text-xs text-destructive'>
              {copy.error}
            </p>
          )}
        </>
      )}
      <div className='flex flex-wrap gap-2'>
        {choice !== 'new' && !downgrade && (
          <Button
            variant={choice === 'ask' ? 'outline' : 'default'}
            onClick={() => onStart({ ...options, renew: true })}
          >
            {choice === 'upgrade'
              ? t('settings.ot.purchase_upgrade_key')
              : t('settings.ot.redeem_renew')}
          </Button>
        )}
        {downgrade ? (
          <Button
            variant='destructive'
            onClick={() => onStart({ ...options, renew: false, confirmDowngrade: true })}
          >
            {t('settings.ot.purchase_confirm_downgrade')}
          </Button>
        ) : (
          <Button
            variant={choice === 'new' ? 'default' : 'outline'}
            onClick={() => onStart({ ...options, renew: false })}
          >
            {t('settings.ot.purchase_new')}
          </Button>
        )}
      </div>
    </div>
  );
}
