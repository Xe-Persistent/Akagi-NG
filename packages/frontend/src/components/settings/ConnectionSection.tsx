import { MAJSOUL_SERVERS, type MajsoulServer } from '@akagi-ng/shared/platforms';
import type { Settings } from '@akagi-ng/shared/settings';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CapsuleSwitch } from '@/components/ui/capsule-switch';
import { Input } from '@/components/ui/input';
import { SettingsItem } from '@/components/ui/settings-item';
import { SettingsSelect } from '@/components/ui/settings-select';
import type { UpdateSettings } from '@/contexts/SettingsContext';

interface ConnectionSectionProps {
  settings: Settings;
  updateSettings: UpdateSettings;
}

/** Mirrors `mitm.port` in `assets/settings.schema.json`. */
const PORT_MIN = 1024;
const PORT_MAX = 65535;

export function parsePortDraft(draft: string | null): number | null {
  if (draft === null || !/^\d+$/.test(draft)) return null;
  const port = Number(draft);
  return port >= PORT_MIN && port <= PORT_MAX ? port : null;
}

function PortInput({ port, onCommit }: { port: number; onCommit: (port: number) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = parsePortDraft(draft);
  const invalid = draft !== null && parsed === null;
  const label = t('settings.connection.mitm.port');

  return (
    <SettingsItem label={label}>
      <div className='space-y-1'>
        <Input
          type='number'
          min={PORT_MIN}
          max={PORT_MAX}
          aria-label={label}
          aria-invalid={invalid || undefined}
          value={draft ?? String(port)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            setDraft(null);
            if (parsed !== null) onCommit(parsed);
          }}
        />
        {invalid && <p className='text-xs text-destructive'>{`${PORT_MIN}-${PORT_MAX}`}</p>}
      </div>
    </SettingsItem>
  );
}

export function ConnectionSection({ settings, updateSettings }: ConnectionSectionProps) {
  const { t } = useTranslation();

  return (
    <div className='space-y-4'>
      <h3 className='settings-section-title'>{t('settings.connection.title')}</h3>

      <SettingsItem
        label={t('settings.connection.mode')}
        description={t('settings.connection.mode_hint')}
      >
        <CapsuleSwitch
          className='w-fit max-w-full'
          checked={settings.mitm.enabled}
          onCheckedChange={(enabled) => updateSettings({ mitm: { enabled } })}
          ariaLabel={t('settings.connection.mode')}
          labelOn={t('settings.connection.mode_mitm')}
          labelOff={t('settings.connection.mode_browser')}
        />
      </SettingsItem>

      {!settings.mitm.enabled && (
        <SettingsItem label={t('settings.connection.majsoul_server')}>
          <SettingsSelect
            value={settings.majsoul_server}
            onValueChange={(val) => updateSettings({ majsoul_server: val as MajsoulServer })}
            options={[
              { value: MAJSOUL_SERVERS.CN, label: t('settings.connection.majsoul_servers.cn') },
              { value: MAJSOUL_SERVERS.JP, label: t('settings.connection.majsoul_servers.jp') },
              { value: MAJSOUL_SERVERS.EN, label: t('settings.connection.majsoul_servers.en') },
            ]}
          />
        </SettingsItem>
      )}

      {settings.mitm.enabled && (
        <>
          <PortInput
            port={settings.mitm.port}
            onCommit={(port) => updateSettings({ mitm: { port } })}
          />
          <SettingsItem label={t('settings.connection.mitm.upstream')}>
            <Input
              value={settings.mitm.upstream}
              placeholder='http://127.0.0.1:7890'
              onChange={(e) => updateSettings({ mitm: { upstream: e.target.value } })}
            />
          </SettingsItem>
        </>
      )}
    </div>
  );
}
