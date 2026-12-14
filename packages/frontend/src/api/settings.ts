import type { Settings, SettingsPatch } from '@akagi-ng/shared/settings';

import { SETTINGS_DEBOUNCE_MS } from '@/config/constants';

/** Thin wrappers over the settings IPC channels; the provider owns the state. */
export function fetchSettingsApi() {
  return window.electron.invoke('settings:get');
}

export async function saveSettingsApi(settings: SettingsPatch) {
  const result = await window.electron.invoke('settings:update', settings);
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export function resetSettingsApi() {
  return window.electron.invoke('settings:reset');
}

export function fetchModelsApi() {
  return window.electron.invoke('settings:get-models');
}

export function scheduleSettingsSave(save: () => Promise<Settings | null>) {
  let request: Promise<Settings | null> | undefined;
  let cancelled = false;
  const timer = setTimeout(() => void flush(), SETTINGS_DEBOUNCE_MS);

  function flush() {
    clearTimeout(timer);
    request ??= save().then((saved) => {
      if (!saved) request = undefined;
      return cancelled ? null : saved;
    });
    return request;
  }

  function cancel() {
    cancelled = true;
    clearTimeout(timer);
  }

  return { flush, cancel };
}
