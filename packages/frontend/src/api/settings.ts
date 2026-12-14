import type { IpcResult } from '@akagi-ng/shared/ipc';
import type { Settings, SettingsPatch } from '@akagi-ng/shared/settings';

/** Thin wrappers over the settings IPC channels; the provider owns the state. */
export function fetchSettingsApi(): Promise<Settings> {
  return window.electron.invoke<Settings>('settings:get');
}

export async function saveSettingsApi(settings: SettingsPatch): Promise<Settings> {
  const result = await window.electron.invoke<IpcResult<Settings>>('settings:update', settings);
  if (!result.success) throw new Error(result.error);
  return result.data;
}

export function resetSettingsApi(): Promise<Settings> {
  return window.electron.invoke<Settings>('settings:reset');
}

export function fetchModelsApi(): Promise<string[]> {
  return window.electron.invoke<string[]>('settings:get-models');
}
