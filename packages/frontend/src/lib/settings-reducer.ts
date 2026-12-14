import type { Settings } from '@akagi-ng/shared/settings';

import type { Paths, PathValue } from '@/types';

type SettingPath = Paths<Settings>;
type SettingChange =
  | {
      type: 'USER_UPDATE';
      path: readonly [...SettingPath];
      value: PathValue<Settings, SettingPath>;
    }
  | { type: 'REMOTE_UPDATE'; payload: { locale: string } };

export interface SettingsState {
  settings: Settings;
  /** Invalidates replies started before an edit, locale broadcast or reset. */
  revision: number;
  dirty: boolean;
  /** Changes received while waiting for the defaults to replace the old settings. */
  resetEdits: SettingChange[] | null;
  isRestored: boolean;
  availableModels: string[];
}

export type SettingsAction =
  | SettingChange
  | { type: 'SYNC'; payload: Settings; revision: number }
  | { type: 'RESTORE_START' }
  | { type: 'RESTORE_SUCCESS'; payload: Settings }
  | { type: 'RESTORE_FAILED' }
  | { type: 'SET_AVAILABLE_MODELS'; payload: string[] };

export function createSettingsState(settings: Settings): SettingsState {
  return {
    settings,
    revision: 0,
    dirty: false,
    resetEdits: null,
    isRestored: false,
    availableModels: [],
  };
}

function applyChange(settings: Settings, change: SettingChange): Settings {
  if (change.type === 'REMOTE_UPDATE') return { ...settings, ...change.payload };
  const { path, value } = change;
  if (path.length === 1) return { ...settings, [path[0]]: value };

  const [section, field] = path;
  return { ...settings, [section]: { ...settings[section], [field]: value } };
}

export function settingsReducer(state: SettingsState, action: SettingsAction): SettingsState {
  switch (action.type) {
    case 'SYNC':
      if (action.revision !== state.revision) return state;
      return { ...state, settings: action.payload, dirty: false };

    case 'REMOTE_UPDATE':
    case 'USER_UPDATE': {
      const local = action.type === 'USER_UPDATE';
      // Even a matching locale can supersede a snapshot from another window.
      return {
        ...state,
        settings: applyChange(state.settings, action),
        revision: state.revision + 1,
        dirty: local || state.dirty,
        resetEdits: state.resetEdits && [...state.resetEdits, action],
        isRestored: !local && state.isRestored,
      };
    }

    case 'RESTORE_START':
      if (state.resetEdits) return state;
      return { ...state, revision: state.revision + 1, resetEdits: [], isRestored: false };

    case 'RESTORE_SUCCESS': {
      const edits = state.resetEdits;
      if (!edits) return state;
      const dirty = edits.some((edit) => edit.type === 'USER_UPDATE');
      return {
        ...state,
        settings: edits.reduce(applyChange, action.payload),
        dirty,
        resetEdits: null,
        isRestored: !dirty,
      };
    }

    case 'RESTORE_FAILED':
      return { ...state, resetEdits: null };

    case 'SET_AVAILABLE_MODELS':
      return { ...state, availableModels: action.payload };
  }
}
