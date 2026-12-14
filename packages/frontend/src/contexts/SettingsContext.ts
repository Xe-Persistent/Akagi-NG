import type { Settings, SettingsPatch } from '@akagi-ng/shared/settings';
import { createContext } from 'react';

export type UpdateSettings = (patch: SettingsPatch) => void;

interface SettingsContextType {
  settings: Settings;
  isRestored: boolean;
  isRestoring: boolean;
  updateSettings: UpdateSettings;
  flushSettings: () => Promise<Settings | null> | undefined;
  restoreDefaults: () => void;
  refreshSettings: () => Promise<void>;
}

export const SettingsContext = createContext<SettingsContextType | null>(null);
