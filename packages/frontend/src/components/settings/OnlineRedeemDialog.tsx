import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { KeyStatus, RedeemOutcome } from '@akagi-ng/shared/online';
import { startTransition, useActionState, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { redeemApi } from '@/api/online';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

interface OnlineRedeemDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whether a key is already stored, i.e. whether there is one to renew. */
  configured: boolean;
  last4: string;
  status: Pick<KeyStatus, 'plan' | 'expiresAt'> | null;
  /** Called once a key was minted or extended, so the caller can refresh. */
  onStored: () => void;
}

/**
 * Exchanges a purchase code for a key — or for more time on the key already
 * stored. The main process stores the key as soon as it is minted (the service
 * hands it out once), so this dialog never sees it.
 */
export function OnlineRedeemDialog({ open, onOpenChange, ...form }: OnlineRedeemDialogProps) {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>{t('settings.ot.redeem_title')}</DialogTitle>
          <DialogDescription>{t('settings.ot.redeem_desc')}</DialogDescription>
        </DialogHeader>

        <RedeemForm {...form} />
      </DialogContent>
    </Dialog>
  );
}

type RedeemFormProps = Omit<OnlineRedeemDialogProps, 'open' | 'onOpenChange'>;

function RedeemForm({ configured, status, last4, onStored }: RedeemFormProps) {
  const { t } = useTranslation();
  const [renew, setRenew] = useState(Boolean(status?.plan));
  const renewing = configured && renew;

  const [state, submit, isPending] = useActionState(
    async (_previous: IpcResult<RedeemOutcome> | null, form: FormData) => {
      const field = (name: string): string => {
        const value = form.get(name);
        return typeof value === 'string' ? value : '';
      };
      const result = await redeemApi(field('code'), field('email'), form.get('renew') === 'on');
      if (result.success) onStored();
      return result;
    },
    null,
  );

  if (state?.success) {
    const { extended, keyLast4, expiresAt: until } = state.data;
    return (
      <p className='text-sm'>
        {extended
          ? t('settings.ot.redeemed_extended', { last4: keyLast4, until })
          : t('settings.ot.redeem_done')}
      </p>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => submit(data));
      }}
      className='space-y-3'
    >
      <Input
        name='code'
        disabled={isPending}
        required
        placeholder={t('settings.ot.redeem_code')}
        aria-label={t('settings.ot.redeem_code')}
      />

      <div className='flex items-center justify-between gap-4'>
        <div className='flex flex-col gap-0.5'>
          <span className='text-sm'>{t('settings.ot.redeem_renew')}</span>
          <span className='text-xs text-muted-foreground'>
            {configured ? t('settings.ot.redeem_renew_hint') : t('settings.ot.key_not_configured')}
          </span>
        </div>
        <Switch
          name='renew'
          checked={renewing}
          disabled={!configured || isPending}
          onCheckedChange={setRenew}
          aria-label={t('settings.ot.redeem_renew')}
        />
      </div>

      {renewing && (
        <p className='text-xs text-muted-foreground'>
          {t('settings.ot.key_last4', { last4 })}
          {status?.expiresAt && ` · ${t('settings.ot.expires_at')}: ${status.expiresAt}`}
        </p>
      )}

      {/* A renewal is tied to the stored key, so a minting email does nothing. */}
      {!renewing && (
        <>
          {configured && (
            <p className='text-xs text-muted-foreground'>{t('settings.ot.purchase_replace')}</p>
          )}
          <Input
            name='email'
            disabled={isPending}
            type='email'
            placeholder={t('settings.ot.redeem_email')}
            aria-label={t('settings.ot.redeem_email')}
          />
          <p className='text-xs text-muted-foreground'>{t('settings.ot.redeem_email_hint')}</p>
        </>
      )}

      {state && <p className='text-xs wrap-break-word text-destructive'>{state.error}</p>}
      <Button type='submit' className='w-full' disabled={isPending}>
        {t('settings.ot.redeem_submit')}
      </Button>
    </form>
  );
}
