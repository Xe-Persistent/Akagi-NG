import type { SettingsPatch } from '@akagi-ng/shared/settings';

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
