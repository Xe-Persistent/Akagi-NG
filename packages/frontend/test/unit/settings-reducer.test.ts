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
      patch: { mitm: { port: 1080 } },
    });

    expect(edited.settings.mitm.port).toBe(1080);
    expect(edited.revision).toBe(restored.revision + 1);
    expect(edited.isRestored).toBe(false);
    // A nested edit must leave the rest of the section alone.
    expect(edited.settings.mitm.upstream).toBe('http://127.0.0.1:7890');
    // And the previous state must not have been mutated in place.
    expect(state.settings.mitm.port).toBe(23410);
  });

  it('merges multi-section edits without adding unedited or read-only values to the patch', () => {
    const editing = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { mitm: { enabled: true }, ot: { online: true } },
    });
    const next = settingsReducer(editing, {
      type: 'USER_UPDATE',
      patch: {
        mitm: { port: settings.mitm.port },
        model_config: { model_3p: 'b' },
        locale: 'ja-JP',
      },
    });
    expect(next.settings.model_config).toEqual({ ...settings.model_config, model_3p: 'b' });
    expect(next.settings.mitm).toEqual({ ...settings.mitm, enabled: true });
    expect(next.settings.ot).toEqual({ ...settings.ot, online: true });
    expect(next.pending).toEqual({
      mitm: { enabled: true, port: settings.mitm.port },
      ot: { online: true },
      model_config: { model_3p: 'b' },
      locale: 'ja-JP',
    });
    expect(editing.pending.mitm).toEqual({ enabled: true });
  });

  it('accepts a refresh matching the request revision', () => {
    const refreshed = { ...settings, log_level: 'debug' };
    const next = settingsReducer(state, { type: 'SYNC', payload: refreshed, revision: 0 });

    expect(next.settings.log_level).toBe('debug');
    expect(next.pending).toEqual({});
  });

  it('preserves edits made while a refresh is pending', () => {
    const editing = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { mitm: { port: 9999 } },
    });
    const next = settingsReducer(editing, {
      type: 'SYNC',
      payload: settings,
      revision: state.revision,
    });
    expect(next.settings.mitm.port).toBe(9999);
    expect(next.settings.ot).toBe(state.settings.ot);
    expect(next.pending).toEqual({ mitm: { port: 9999 } });
  });

  it('drops a sync answering an older edit', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { log_level: 'debug' },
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
      expect(changed.pending).toEqual({});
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
      patch: { locale: 'ja-JP' },
    });
    const pending = settingsReducer(edited, { type: 'RESTORE_START' });
    const stale = { type: 'SYNC', payload: edited.settings, revision: edited.revision } as const;
    expect(settingsReducer(pending, stale)).toBe(pending);

    const restored = settingsReducer(pending, { type: 'RESTORE_SUCCESS', payload: settings });
    expect(settingsReducer(restored, stale)).toBe(restored);
    expect(restored.settings).toEqual(settings);
    expect(restored.isRestored).toBe(true);
    expect(restored.pending).toEqual({});
  });

  it('removes a superseded locale from the patch while keeping unrelated edits', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { log_level: 'debug' },
    });
    const local = settingsReducer(edited, {
      type: 'USER_UPDATE',
      patch: { locale: 'ja-JP' },
    });
    const changed = settingsReducer(local, {
      type: 'REMOTE_UPDATE',
      payload: { locale: 'zh-CN' },
    });
    expect(changed.pending).toEqual({ log_level: 'debug' });
    expect(changed.settings.locale).toBe('zh-CN');
  });

  it('applies only edits made after reset began to the defaults', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { log_level: 'debug' },
    });
    const pending = settingsReducer(edited, { type: 'RESTORE_START' });
    const language = settingsReducer(pending, {
      type: 'REMOTE_UPDATE',
      payload: { locale: 'ja-JP' },
    });
    const editing = settingsReducer(language, {
      type: 'USER_UPDATE',
      patch: { mitm: { port: 9999 } },
    });
    const restored = settingsReducer(editing, { type: 'RESTORE_SUCCESS', payload: settings });
    expect(restored.settings).toEqual({
      ...settings,
      locale: 'ja-JP',
      mitm: { ...settings.mitm, port: 9999 },
    });
    expect(restored.isRestored).toBe(false);
    expect(restored.pending).toEqual({ mitm: { port: 9999 } });
    expect(restored.resetEdits).toBeNull();
  });

  it('resumes saving the current edits when a reset fails', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { log_level: 'debug' },
    });
    const pending = settingsReducer(edited, { type: 'RESTORE_START' });
    const failed = settingsReducer(pending, { type: 'RESTORE_FAILED' });
    expect(failed.settings).toBe(edited.settings);
    expect(failed.pending).toEqual({ log_level: 'debug' });
    expect(failed.resetEdits).toBeNull();
    const saved = settingsReducer(failed, {
      type: 'SYNC',
      payload: edited.settings,
      revision: failed.revision,
    });
    expect(saved.pending).toEqual({});
  });

  it('applies a model reset without saving it back or accepting an old refresh', () => {
    const initial = createSettingsState({
      ...settings,
      ot: { ...settings.ot, model_3p: 'three', model_4p: 'four' },
    });
    const reset = settingsReducer(initial, { type: 'ONLINE_MODELS_RESET' });
    expect(reset.settings.ot).toEqual(settings.ot);
    expect(reset.settings.model_config).toBe(settings.model_config);
    expect(reset.pending).toEqual({});
    expect(
      settingsReducer(reset, {
        type: 'SYNC',
        payload: initial.settings,
        revision: initial.revision,
      }),
    ).toBe(reset);
  });

  it('discards a debounced model change from the old account but keeps unrelated edits', () => {
    const initial = createSettingsState({
      ...settings,
      ot: { ...settings.ot, model_3p: 'three', model_4p: 'four' },
    });
    const saving = settingsReducer(initial, {
      type: 'USER_UPDATE',
      patch: { ot: { react_timeout_ms: 1200 } },
    });
    expect(saving.pending).toEqual({ ot: { react_timeout_ms: 1200 } });
    const editing = settingsReducer(saving, {
      type: 'USER_UPDATE',
      patch: { ot: { model_4p: 'new' } },
    });
    const reset = settingsReducer(editing, { type: 'ONLINE_MODELS_RESET' });
    expect(reset.settings.ot).toEqual({ ...settings.ot, react_timeout_ms: 1200 });
    expect(reset.pending).toEqual({ ot: { react_timeout_ms: 1200 } });
    expect(
      settingsReducer(reset, {
        type: 'SYNC',
        payload: saving.settings,
        revision: saving.revision,
      }),
    ).toBe(reset);
    const saved = settingsReducer(reset, {
      type: 'SYNC',
      payload: reset.settings,
      revision: reset.revision,
    });
    expect(saved.pending).toEqual({});
  });

  it('drops a pending selection even when the old account had no persisted model', () => {
    const edited = settingsReducer(state, {
      type: 'USER_UPDATE',
      patch: { ot: { model_3p: 'three' } },
    });
    const reset = settingsReducer(edited, { type: 'ONLINE_MODELS_RESET' });
    expect(reset.settings.ot.model_3p).toBe('');
    expect(reset.pending).toEqual({});
    expect(edited.pending).toEqual({ ot: { model_3p: 'three' } });
    expect(
      settingsReducer(reset, {
        type: 'SYNC',
        payload: edited.settings,
        revision: edited.revision,
      }),
    ).toBe(reset);
  });

  it('replays model resets in order alongside edits made during a restore', () => {
    const restoring = settingsReducer(state, { type: 'RESTORE_START' });
    const edited = settingsReducer(restoring, {
      type: 'USER_UPDATE',
      patch: { ot: { model_3p: 'three' } },
    });
    const reset = settingsReducer(edited, { type: 'ONLINE_MODELS_RESET' });
    const later = settingsReducer(reset, {
      type: 'USER_UPDATE',
      patch: { ot: { model_4p: 'new' } },
    });
    const restored = settingsReducer(later, { type: 'RESTORE_SUCCESS', payload: settings });
    expect(restored.pending).toEqual({ ot: { model_4p: 'new' } });
    expect(restored.settings.ot).toEqual({ ...settings.ot, model_4p: 'new' });
  });
});
