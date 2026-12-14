import type { Settings } from '@akagi-ng/shared/settings';
import { useTranslation } from 'react-i18next';

import { OnlineAccountFields } from '@/components/settings/OnlineAccountFields';
import { Separator } from '@/components/ui/separator';
import { SettingsItem } from '@/components/ui/settings-item';
import { SettingsSelect } from '@/components/ui/settings-select';
import { Switch } from '@/components/ui/switch';
import type { UpdateSettings } from '@/contexts/SettingsContext';
import type { OnlineAccount } from '@/hooks/useOnlineAccount';

interface ModelConfigSectionProps {
  settings: Settings;
  updateSettings: UpdateSettings;
  account: OnlineAccount;
  availableModels: string[];
}

/**
 * The model settings: one switch for the online (MJOT) model, the fields that
 * belong to it while it is on, and the local weights underneath.
 *
 * The local model is always on screen rather than swapped out by a mode toggle:
 * it is not an alternative mode, it is what answers when the online call fails,
 * and hiding it made the switch look like it replaced it.
 */
export function ModelConfigSection({
  settings,
  updateSettings,
  account,
  availableModels,
}: ModelConfigSectionProps) {
  const { t } = useTranslation();

  const localOptions =
    availableModels.length > 0
      ? availableModels.map((name) => ({ value: name, label: name }))
      : [{ value: 'none', label: t('settings.model_config.no_models_found'), disabled: true }];

  const renderLocalModelSelect = (modelKey: 'model_4p' | 'model_3p') => (
    <SettingsSelect
      value={settings.model_config[modelKey]}
      onValueChange={(model) => updateSettings({ model_config: { [modelKey]: model } })}
      placeholder={t('settings.model_config.select_model')}
      options={localOptions}
    />
  );

  return (
    <div className='space-y-4'>
      <h3 className='settings-section-title'>{t('settings.model_config.title')}</h3>

      <SettingsItem
        label={t('settings.ot.enable')}
        description={
          // The switch can be on with nothing to use: say so, rather than
          // leaving a green-looking "online" that is quietly local.
          settings.ot.online && account.keyInfo !== null && !account.configured
            ? t('settings.ot.enable_hint_no_key')
            : t('settings.ot.enable_hint')
        }
        layout='row'
      >
        <Switch
          aria-label={t('settings.ot.enable')}
          checked={settings.ot.online}
          onCheckedChange={(online) => updateSettings({ ot: { online } })}
        />
      </SettingsItem>

      {settings.ot.online && (
        <>
          <Separator />
          <OnlineAccountFields
            settings={settings}
            updateSettings={updateSettings}
            account={account}
          />
          <Separator />
        </>
      )}

      <div className='grid grid-cols-2 gap-6'>
        <SettingsItem label={t('settings.model_config.model_4p')}>
          {renderLocalModelSelect('model_4p')}
        </SettingsItem>
        <SettingsItem label={t('settings.model_config.model_3p')}>
          {renderLocalModelSelect('model_3p')}
        </SettingsItem>
      </div>
    </div>
  );
}
