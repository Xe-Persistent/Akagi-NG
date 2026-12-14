import { mergeSettings, type Settings, type SettingsPatch } from '@akagi-ng/shared/settings';

type SettingChange =
  | { type: 'USER_UPDATE'; patch: SettingsPatch }
  | { type: 'REMOTE_UPDATE'; payload: { locale: string } }
  | { type: 'ONLINE_MODELS_RESET' };

interface SettingsState {
  settings: Settings;
  /** Edits, broadcasts and resets invalidate responses to earlier requests. */
  revision: number;
  /** Send only edited fields so a stale snapshot cannot restore models cleared by the main process. */
  pending: SettingsPatch;
  /** Changes received while waiting for the defaults to replace the old settings. */
  resetEdits: SettingChange[] | null;
  isRestored: boolean;
}

type SettingsAction =
  | SettingChange
  | { type: 'SYNC'; payload: Settings; revision: number }
  | { type: 'RESTORE_START' }
  | { type: 'RESTORE_SUCCESS'; payload: Settings }
  | { type: 'RESTORE_FAILED' };

export function createSettingsState(settings: Settings): SettingsState {
  return {
    settings,
    revision: 0,
    pending: {},
    resetEdits: null,
    isRestored: false,
  };
}

type FormState = Pick<SettingsState, 'settings' | 'pending'>;

function applyChange({ settings, pending }: FormState, change: SettingChange): FormState {
  if (change.type === 'USER_UPDATE') {
    return {
      settings: mergeSettings(settings, change.patch),
      pending: mergeSettings(pending, change.patch),
    };
  }

  const patch = { ...pending };
  if (change.type === 'REMOTE_UPDATE') {
    delete patch.locale;
    return { settings: { ...settings, ...change.payload }, pending: patch };
  }

  const ot = { ...settings.ot, model_3p: '', model_4p: '' };
  if (patch.ot) {
    const { model_3p: _three, model_4p: _four, ...other } = patch.ot;
    if (Object.keys(other).length) patch.ot = other;
    else delete patch.ot;
  }
  return { settings: { ...settings, ot }, pending: patch };
}

export function settingsReducer(state: SettingsState, action: SettingsAction): SettingsState {
  switch (action.type) {
    case 'SYNC':
      if (action.revision !== state.revision) return state;
      return { ...state, settings: action.payload, pending: {} };

    case 'REMOTE_UPDATE':
    case 'ONLINE_MODELS_RESET':
    case 'USER_UPDATE': {
      const local = action.type === 'USER_UPDATE';
      // Even a broadcast that leaves the value unchanged invalidates older snapshots.
      return {
        ...state,
        ...applyChange(state, action),
        revision: state.revision + 1,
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
      const form = edits.reduce(applyChange, { settings: action.payload, pending: {} });
      return {
        ...state,
        ...form,
        resetEdits: null,
        isRestored: Object.keys(form.pending).length === 0,
      };
    }

    case 'RESTORE_FAILED':
      return { ...state, resetEdits: null };
  }
}
