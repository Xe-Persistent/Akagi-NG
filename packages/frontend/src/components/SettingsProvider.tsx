import type { Settings } from '@akagi-ng/shared/settings';
import { type ReactNode, useCallback, useEffect, useMemo, useReducer, useRef } from 'react';

import { onLocaleChanged } from '@/api/events';
import {
  fetchModelsApi,
  fetchSettingsApi,
  resetSettingsApi,
  saveSettingsApi,
} from '@/api/settings';
import { SETTINGS_DEBOUNCE_MS, TOAST_DURATION_DEFAULT } from '@/config/constants';
import { SettingsContext, type UpdateSetting } from '@/contexts/SettingsContext';
import i18n from '@/i18n/i18n';
import { notify } from '@/lib/notify';
import { createSettingsState, settingsReducer } from '@/lib/settings-reducer';

interface SettingsProviderProps {
  children: ReactNode;
  initialSettings: Settings;
}

export function SettingsProvider({ children, initialSettings }: SettingsProviderProps) {
  const [state, dispatch] = useReducer(settingsReducer, initialSettings, createSettingsState);

  const { settings, revision, dirty, isRestored, availableModels } = state;
  const restoring = state.resetEdits !== null;
  const refreshIdRef = useRef(0);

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

    const timer = setTimeout(() => {
      toastId = notify.loading(i18n.t('settings.status_saving'));
      void saveSettingsApi(settings).then(
        (saved) => {
          dispatch({ type: 'SYNC', payload: saved, revision });
          finish('success');
        },
        (error: unknown) => {
          console.error('Save error:', error);
          finish('error');
        },
      );
    }, SETTINGS_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      if (toastId !== undefined) {
        notify.dismiss(toastId);
        toastId = undefined;
      }
    };
  }, [dirty, restoring, revision, settings]);

  const refreshSettings = useCallback(async () => {
    // Only the open panel needs model names. A dirty form can still refresh that list.
    const id = ++refreshIdRef.current;
    try {
      const [data, models] = await Promise.all([
        dirty || restoring ? null : fetchSettingsApi(),
        fetchModelsApi(),
      ]);
      if (id !== refreshIdRef.current) return;
      if (data) dispatch({ type: 'SYNC', payload: data, revision });
      dispatch({ type: 'SET_AVAILABLE_MODELS', payload: models });
    } catch (error) {
      console.error('Failed to refresh settings or models:', error);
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

  const updateSetting = useCallback<UpdateSetting>((path, value) => {
    dispatch({ type: 'USER_UPDATE', path, value });
  }, []);

  const contextValue = useMemo(
    () => ({
      settings,
      isRestored,
      updateSetting,
      restoreDefaults,
      refreshSettings,
      availableModels,
    }),
    [settings, isRestored, updateSetting, restoreDefaults, refreshSettings, availableModels],
  );

  return <SettingsContext value={contextValue}>{children}</SettingsContext>;
}
