import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { startGame } from '@/api/desktop';
import { fetchSettingsApi } from '@/api/settings';
import { useSettings } from '@/hooks/useSettings';
import { notify } from '@/lib/notify';

export function useLaunchGame() {
  const { t } = useTranslation();
  const { isRestoring, flushSettings } = useSettings();
  const [isLaunching, setIsLaunching] = useState(false);

  const launch = useCallback(async () => {
    setIsLaunching(true);
    try {
      const current = await (flushSettings() ?? fetchSettingsApi());
      if (!current) return;
      const result = await startGame({
        url: current.game_url,
        useMitm: current.mitm.enabled,
      });
      if (!result.ok) {
        notify.error(
          t(result.reason === 'proxy' ? 'notify.launch_proxy_error' : 'notify.launch_error'),
        );
      }
    } catch (error) {
      console.error('Failed to start game window:', error);
      notify.error(t('notify.launch_error'));
    } finally {
      setIsLaunching(false);
    }
  }, [flushSettings, t]);

  return { isLaunching: isLaunching || isRestoring, launch };
}
