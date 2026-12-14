import type { Settings } from '@akagi-ng/shared/settings';
import { type ReactNode, useCallback, useEffect, useMemo, useReducer, useRef } from 'react';

import { onLocaleChanged, onOnlineModelsReset } from '@/api/events';
import {
  fetchSettingsApi,
  resetSettingsApi,
  saveSettingsApi,
  scheduleSettingsSave,
} from '@/api/settings';
import { TOAST_DURATION_DEFAULT } from '@/config/constants';
import { SettingsContext, type UpdateSettings } from '@/contexts/SettingsContext';
import i18n from '@/i18n/i18n';
import { notify } from '@/lib/notify';
import { createSettingsState, settingsReducer } from '@/lib/settings-reducer';

interface SettingsProviderProps {
  children: ReactNode;
  initialSettings: Settings;
}

export function SettingsProvider({ children, initialSettings }: SettingsProviderProps) {
  const [state, dispatch] = useReducer(settingsReducer, initialSettings, createSettingsState);

  const { settings, revision, pending, isRestored } = state;
  const dirty = Object.keys(pending).length > 0;
  const restoring = state.resetEdits !== null;
  const refreshIdRef = useRef(0);
  const pendingSaveRef = useRef<ReturnType<typeof scheduleSettingsSave> | null>(null);

  const flushSettings = useCallback(() => pendingSaveRef.current?.flush(), []);

  useEffect(() => {
    if (i18n.language !== settings.locale) {
      i18n.changeLanguage(settings.locale).catch(console.error);
    }
  }, [settings.locale]);

  useEffect(() => {
    return onLocaleChanged((newLocale) => {
      dispatch({ type: 'REMOTE_UPDATE', payload: { locale: newLocale } });
    });
  }, []);

  useEffect(() => {
    return onOnlineModelsReset(() => dispatch({ type: 'ONLINE_MODELS_RESET' }));
  }, []);

  useEffect(() => {
    if (!dirty || restoring) return;

    let toastId: ReturnType<typeof notify.loading> | undefined;
    const finish = (type: 'error' | 'success') => {
      if (toastId === undefined) return;
      const success = type === 'success';
      notify.update(toastId, {
        render: i18n.t(success ? 'settings.status_saved' : 'settings.status_error'),
        type,
        isLoading: false,
        autoClose: success ? 2000 : TOAST_DURATION_DEFAULT,
      });
      toastId = undefined;
    };

    const job = scheduleSettingsSave(async () => {
      toastId = notify.loading(i18n.t('settings.status_saving'));
      try {
        const saved = await saveSettingsApi(pending);
        dispatch({ type: 'SYNC', payload: saved, revision });
        finish('success');
        return saved;
      } catch (error) {
        console.error('Save error:', error);
        finish('error');
        return null;
      }
    });
    pendingSaveRef.current = job;

    return () => {
      job.cancel();
      pendingSaveRef.current = null;
      if (toastId !== undefined) {
        notify.dismiss(toastId);
        toastId = undefined;
      }
    };
  }, [dirty, restoring, revision, pending]);

  const refreshSettings = useCallback(async () => {
    if (dirty || restoring) return;
    const id = ++refreshIdRef.current;
    try {
      const data = await fetchSettingsApi();
      if (id !== refreshIdRef.current) return;
      dispatch({ type: 'SYNC', payload: data, revision });
    } catch (error) {
      console.error('Failed to refresh settings:', error);
    }
  }, [dirty, restoring, revision]);

  const restoreDefaults = useCallback(() => {
    dispatch({ type: 'RESTORE_START' });
  }, []);

  useEffect(() => {
    if (!restoring) return;
    void resetSettingsApi().then(
      (data) => dispatch({ type: 'RESTORE_SUCCESS', payload: data }),
      (error: unknown) => {
        dispatch({ type: 'RESTORE_FAILED' });
        console.error('Failed to restore defaults:', error);
        notify.error(i18n.t('settings.status_error'));
      },
    );
  }, [restoring]);

  const updateSettings = useCallback<UpdateSettings>((patch) => {
    dispatch({ type: 'USER_UPDATE', patch });
  }, []);

  const contextValue = useMemo(
    () => ({
      settings,
      isRestored,
      isRestoring: restoring,
      flushSettings,
      updateSettings,
      restoreDefaults,
      refreshSettings,
    }),
    [
      settings,
      isRestored,
      restoring,
      flushSettings,
      updateSettings,
      restoreDefaults,
      refreshSettings,
    ],
  );

  return <SettingsContext value={contextValue}>{children}</SettingsContext>;
}
