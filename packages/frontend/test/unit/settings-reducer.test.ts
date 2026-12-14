import type { Settings } from '@akagi-ng/shared/settings';
import { describe, expect, it } from 'vitest';

import { createSettingsState, settingsReducer } from '@/lib/settings-reducer';

const settings: Settings = {
  log_level: 'info',
  locale: 'en-US',
  game_url: '',
  majsoul_server: 'cn',
  mitm: { enabled: false, port: 23410, upstream: 'http://127.0.0.1:7890' },
  model_config: { model_4p: 'a.safetensors', model_3p: '' },
  ot: {
    online: false,
    server: 'https://mjapi.shinkuan.me',
    model_4p: '',
    model_3p: '',
    react_timeout_ms: 3000,
  },
};

const state = createSettingsState(settings);

describe('the settings reducer', () => {
  it('bumps the revision and clears the restore flag on a local edit', () => {
    const pending = settingsReducer(state, { type: 'RESTORE_START' });
    const restored = settingsReducer(pending, { type: 'RESTORE_SUCCESS', payload: settings });
    expect(restored.isRestored).toBe(true);

    const edited = settingsReducer(restored, {
      type: 'USER_UPDATE',
      path: ['mitm', 'port'],
      value: 1080,
    });

    expect(edited.settings.mitm.port).toBe(1080);
    expect(edited.revision).toBe(restored.revision + 1);
    expect(edited.isRestored).toBe(false);
    // A nested edit must leave the rest of the section alone.
    expect(edited.settings.mitm.upstream).toBe('http://127.0.0.1:7890');
    // And the previous state must not have been mutated in place.
    expect(state.settings.mitm.port).toBe(23410);
  });

  it('accepts a refresh matching the request revision', () => {
    const refreshed = { ...settings, log_level: 'debug' };
    const next = settingsReducer(state, { type: 'SYNC', payload: refreshed, revision: 0 });

    expect(next.settings.log_level).toBe('debug');
    expect(next.dirty).toBe(false);
  });

  it('preserves edits made while a refresh is pending', () => {
    const editing = settingsReducer(state, {
      type: 'USER_UPDATE',
      path: ['mitm', 'port'],
      value: 9999,
    });
    const next = settingsReducer(editing, {
      type: 'SYNC',
      payload: settings,
      revision: state.revision,
    });
    expect(next.settings.mitm.port).toBe(9999);
    expect(next.settings.ot).toBe(state.settings.ot);
    expect(next.dirty).toBe(true);
  });

  it('drops a sync answering an older edit', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      path: ['log_level'],
      value: 'debug',
    });

    expect(
      settingsReducer(edited, { type: 'SYNC', payload: settings, revision: edited.revision - 1 }),
    ).toBe(edited);
    expect(
      settingsReducer(edited, { type: 'SYNC', payload: settings, revision: edited.revision })
        .settings,
    ).toEqual(settings);
  });

  it.each(['ja-JP', 'en-US'])(
    'keeps a newer locale broadcast (%s) without writing it back',
    (locale) => {
      const changed = settingsReducer(state, {
        type: 'REMOTE_UPDATE',
        payload: { locale },
      });
      expect(changed.settings.locale).toBe(locale);
      expect(changed.dirty).toBe(false);
      expect(
        settingsReducer(changed, {
          type: 'SYNC',
          payload: { ...settings, locale: 'zh-CN' },
          revision: state.revision,
        }),
      ).toBe(changed);
    },
  );

  it('ignores stale saves and refreshes across a reset', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      path: ['locale'],
      value: 'ja-JP',
    });
    const pending = settingsReducer(edited, { type: 'RESTORE_START' });
    const stale = { type: 'SYNC', payload: edited.settings, revision: edited.revision } as const;
    expect(settingsReducer(pending, stale)).toBe(pending);

    const restored = settingsReducer(pending, { type: 'RESTORE_SUCCESS', payload: settings });
    expect(settingsReducer(restored, stale)).toBe(restored);
    expect(restored.settings).toEqual(settings);
    expect(restored.isRestored).toBe(true);
    expect(restored.dirty).toBe(false);
  });

  it('applies only edits made after reset began to the defaults', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      path: ['log_level'],
      value: 'debug',
    });
    const pending = settingsReducer(edited, { type: 'RESTORE_START' });
    const language = settingsReducer(pending, {
      type: 'REMOTE_UPDATE',
      payload: { locale: 'ja-JP' },
    });
    const editing = settingsReducer(language, {
      type: 'USER_UPDATE',
      path: ['mitm', 'port'],
      value: 9999,
    });
    const restored = settingsReducer(editing, { type: 'RESTORE_SUCCESS', payload: settings });
    expect(restored.settings).toEqual({
      ...settings,
      locale: 'ja-JP',
      mitm: { ...settings.mitm, port: 9999 },
    });
    expect(restored.isRestored).toBe(false);
    expect(restored.dirty).toBe(true);
    expect(restored.resetEdits).toBeNull();
  });

  it('resumes saving the current edits when a reset fails', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      path: ['log_level'],
      value: 'debug',
    });
    const pending = settingsReducer(edited, { type: 'RESTORE_START' });
    const failed = settingsReducer(pending, { type: 'RESTORE_FAILED' });
    expect(failed.settings).toBe(edited.settings);
    expect(failed.dirty).toBe(true);
    expect(failed.resetEdits).toBeNull();
    const saved = settingsReducer(failed, {
      type: 'SYNC',
      payload: edited.settings,
      revision: failed.revision,
    });
    expect(saved.dirty).toBe(false);
  });

  it('keeps the model list the main process reports', () => {
    const next = settingsReducer(state, {
      type: 'SET_AVAILABLE_MODELS',
      payload: ['akagi4p.safetensors'],
    });

    expect(next.availableModels).toEqual(['akagi4p.safetensors']);
  });
});
