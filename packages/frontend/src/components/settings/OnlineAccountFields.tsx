import { planLabel } from '@akagi-ng/shared/products';
import type { Settings } from '@akagi-ng/shared/settings';
import { Activity, ShoppingCart, Ticket } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiKeyItem } from '@/components/settings/ApiKeyItem';
import { OnlinePurchaseDialog } from '@/components/settings/OnlinePurchaseDialog';
import { OnlineRedeemDialog } from '@/components/settings/OnlineRedeemDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsItem } from '@/components/ui/settings-item';
import { SettingsSelect } from '@/components/ui/settings-select';
import type { UpdateSettings } from '@/contexts/SettingsContext';
import type { OnlineAccount } from '@/hooks/useOnlineAccount';

interface OnlineAccountFieldsProps {
  settings: Settings;
  updateSettings: UpdateSettings;
  account: OnlineAccount;
}

/** Radix refuses an empty item value, so "let the server decide" needs a label. */
const DEFAULT_MODEL = 'server-default';

/** Stands in for "no models were granted" so the trigger still has something. */
const NO_MODELS = 'no-online-models';

/** Shown for a value that has not arrived (or that the server did not report). */
const UNKNOWN = '—';

/** A status value as text, or the placeholder that keeps its line in place. */
function known(value: string | number | null | undefined): string {
  return String(value ?? '') || UNKNOWN;
}

/** The UI shows the budget in seconds; the setting is milliseconds. */
const TIMEOUT_MIN_S = 0.5;
const TIMEOUT_MAX_S = 3;

export function timeoutChangeMs(draft: string | null, storedMs: number): number | null {
  if (!draft?.trim()) return null;
  const seconds = Number(draft);
  if (!Number.isFinite(seconds)) return null;
  const ms = Math.round(Math.min(TIMEOUT_MAX_S, Math.max(TIMEOUT_MIN_S, seconds)) * 1000);
  return ms === storedMs ? null : ms;
}

/** Everything that only exists while the online model is on. */
export function OnlineAccountFields({
  settings,
  updateSettings,
  account,
}: OnlineAccountFieldsProps) {
  const { t } = useTranslation();
  const {
    keyStatus,
    models,
    health,
    changingKey,
    checkingHealth,
    keyError,
    healthError,
    configured,
    last4,
  } = account;
  const [redeemOpen, setRedeemOpen] = useState(false);
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  const [timeoutDraft, setTimeoutDraft] = useState<string | null>(null);
  const checkingKey = !account.keyInfo || (configured && !keyStatus && !keyError);

  const timeoutMs = settings.ot.react_timeout_ms;

  /** Empty until the first check, so the row can reserve the same space always. */
  const healthSummary = health
    ? health.workersAlive && health.status === 'ok'
      ? t('settings.ot.health_ok', { queue: health.queueDepth })
      : t('settings.ot.health_unavailable')
    : '';

  /** Commit on blur: a half-typed value must never become a stored setting. */
  const commitTimeout = () => {
    const ms = timeoutChangeMs(timeoutDraft, timeoutMs);
    setTimeoutDraft(null);
    if (ms !== null) updateSettings({ ot: { react_timeout_ms: ms } });
  };

  const renderOnlineModelSelect = (game: '4p' | '3p') => {
    const modelKey = `model_${game}` as const;
    const choices = models.filter((model) => model.game === game);
    // The chosen id outlives the key that could list it (a cleared key leaves it
    // behind), and a blank trigger would hide which model is actually selected:
    // `SettingsSelect` adds a stored id it cannot find. Without any choice the
    // default stays offered, with a hint that nothing else was granted.
    const options = [
      { value: DEFAULT_MODEL, label: t('settings.ot.model_default') },
      ...choices.map((model) => ({ value: model.id, label: model.description || model.id })),
      ...(choices.length === 0
        ? [
            {
              value: NO_MODELS,
              label: t('settings.model_config.no_online_models'),
              disabled: true,
            },
          ]
        : []),
    ];

    return (
      <SettingsSelect
        value={settings.ot[modelKey] || DEFAULT_MODEL}
        onValueChange={(model) =>
          updateSettings({ ot: { [modelKey]: model === DEFAULT_MODEL ? '' : model } })
        }
        placeholder={t('settings.model_config.select_model')}
        options={options}
      />
    );
  };

  return (
    <div className='space-y-4'>
      <SettingsItem
        label={t('settings.ot.server_url')}
        description={settings.ot.server}
        layout='row'
      >
        <div className='flex flex-col items-end gap-1'>
          <div className='flex items-center justify-end gap-3'>
            <span
              aria-live='polite'
              title={healthSummary}
              className='min-w-0 flex-1 truncate text-right text-xs text-muted-foreground'
            >
              {healthSummary}
            </span>
            <div className='flex flex-wrap items-center justify-end gap-2'>
              <Button
                variant='outline'
                size='2'
                className='gap-1.5'
                disabled={changingKey || checkingKey}
                onClick={() => setRedeemOpen(true)}
              >
                <Ticket className='h-4 w-4' />
                {t('settings.ot.redeem')}
              </Button>
              <Button
                variant='outline'
                size='2'
                className='gap-1.5'
                disabled={changingKey}
                onClick={() => setPurchaseOpen(true)}
              >
                <ShoppingCart className='h-4 w-4' />
                {t('settings.ot.buy')}
              </Button>
              <Button
                variant='outline'
                size='2'
                className='gap-1.5'
                disabled={checkingHealth}
                onClick={() => void account.checkHealth()}
              >
                <Activity className='h-4 w-4' />
                {t('settings.ot.health')}
              </Button>
            </div>
          </div>
          {healthError && <p className='text-xs wrap-break-word text-destructive'>{healthError}</p>}
        </div>
      </SettingsItem>

      <ApiKeyItem
        configured={configured}
        last4={last4}
        busy={changingKey}
        error={keyError}
        onSave={account.saveKey}
        onClear={() => void account.clearKey()}
      />

      {configured && (
        <div className='flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground'>
          {/* The line is there from the first render, carrying `—` until the
              status arrives: the panel keeps its height instead of growing when
              the answer does, and the fields are visible before they are known. */}
          <span>
            {t('settings.ot.plan')}: {keyStatus ? planLabel(keyStatus.plan) : UNKNOWN}
          </span>
          <span>
            {t('settings.ot.expires_at')}: {known(keyStatus?.expiresAt)}
          </span>
          <span>
            {t('settings.ot.usage_today')}:{' '}
            {keyStatus ? `${keyStatus.usageToday} / ${keyStatus.rpd}` : UNKNOWN}
          </span>
          <span>
            {t('settings.ot.rpm')}: {known(keyStatus?.rpm)}
          </span>
          <span>
            {t('settings.ot.topk')}:{' '}
            {known(keyStatus && keyStatus.topk > 0 ? keyStatus.topk : null)}
          </span>
        </div>
      )}

      <div className='grid grid-cols-2 gap-6'>
        <SettingsItem label={t('settings.ot.model_4p')}>
          {renderOnlineModelSelect('4p')}
        </SettingsItem>
        <SettingsItem label={t('settings.ot.model_3p')}>
          {renderOnlineModelSelect('3p')}
        </SettingsItem>
      </div>

      <SettingsItem
        label={t('settings.ot.request_timeout')}
        description={t('settings.ot.request_timeout_desc')}
        layout='row'
      >
        <div className='flex items-center gap-2'>
          <Input
            type='number'
            min={TIMEOUT_MIN_S}
            max={TIMEOUT_MAX_S}
            step={0.001}
            value={timeoutDraft ?? String(timeoutMs / 1000)}
            aria-label={t('settings.ot.request_timeout')}
            onChange={(event) => setTimeoutDraft(event.target.value)}
            onBlur={commitTimeout}
            className='w-24'
          />
          <span className='text-xs text-muted-foreground'>s</span>
        </div>
      </SettingsItem>

      <OnlineRedeemDialog
        open={redeemOpen}
        onOpenChange={setRedeemOpen}
        configured={configured}
        last4={last4}
        status={keyStatus}
        onStored={() => void account.reload()}
      />
      <OnlinePurchaseDialog
        open={purchaseOpen}
        onOpenChange={setPurchaseOpen}
        onStored={() => void account.reload()}
      />
    </div>
  );
}
