import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MAJSOUL_SERVERS } from '@akagi-ng/shared/platforms';
import { describe, expect, it } from 'vitest';

import {
  readApiKey,
  resetSecretCache,
  writeApiKey,
} from '../../src/services/online/secret-store.js';
import { SettingsManager } from '../../src/services/settings-manager.js';
import { useTempProjectRoot } from '../project-root.js';

describe('the settings store', () => {
  const workDir = useTempProjectRoot('akagi-settings');

  it('starts from the defaults the schema defines', () => {
    const settings = new SettingsManager().getSettings();

    expect(settings).toMatchObject({
      log_level: 'info',
      majsoul_server: 'cn',
      mitm: { enabled: false, port: 6789, upstream: '' },
      model_config: { model_4p: 'akagi4p.safetensors', model_3p: 'akagi3p.safetensors' },
      ot: {
        online: false,
        server: 'https://mjapi.shinkuan.me',
        model_4p: '',
        model_3p: '',
        react_timeout_ms: 3000,
      },
    });
    expect(settings.game_url).toContain('maj-soul');
  });

  it('merges a partial patch instead of wiping the section', () => {
    const manager = new SettingsManager();

    manager.updateSettings({ mitm: { port: 1080 } });

    expect(manager.getSettings().mitm).toMatchObject({
      port: 1080,
      enabled: false,
      upstream: '',
    });
  });

  it('skips disk writes for unchanged settings', () => {
    const manager = new SettingsManager();
    const path = join(workDir(), 'config', 'settings.json');
    utimesSync(path, 1_600_000_000, 1_600_000_000);
    const modified = statSync(path).mtimeMs;
    const { locale, mitm } = manager.getSettings();
    manager.updateSettings({ locale, mitm: { port: mitm.port } });
    expect(statSync(path).mtimeMs).toBe(modified);
  });

  it('keeps the online fields when one of them changes', () => {
    const manager = new SettingsManager();
    manager.updateSettings({ ot: { online: true, model_4p: 'mjot-4p' } });

    manager.updateSettings({ ot: { model_3p: 'mjot-3p' } });

    expect(manager.getSettings().ot).toMatchObject({
      online: true,
      model_4p: 'mjot-4p',
      model_3p: 'mjot-3p',
      react_timeout_ms: 3000,
    });
  });

  it('clamps the decision timeout', () => {
    const manager = new SettingsManager();

    manager.updateSettings({ ot: { react_timeout_ms: 20 } });
    expect(manager.getSettings().ot.react_timeout_ms).toBe(500);

    manager.updateSettings({ ot: { react_timeout_ms: 30_000 } });
    expect(manager.getSettings().ot.react_timeout_ms).toBe(3000);
  });

  it('derives both endpoints from trusted settings without resetting a legacy file', () => {
    const path = join(workDir(), 'config', 'settings.json');
    writeFileSync(
      path,
      JSON.stringify({
        majsoul_server: 'jp',
        game_url: 'https://old.example/',
        ot: { server: 'https://old.example/', online: true },
        legacy: 'keep',
      }),
    );
    const manager = new SettingsManager();
    const expected = {
      game_url: 'https://game.mahjongsoul.com/',
      ot: { server: 'https://mjapi.shinkuan.me', online: true },
    };
    expect(manager.getSettings()).toMatchObject(expected);
    manager.updateSettings({ log_level: 'debug' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      ...expected,
      legacy: 'keep',
      log_level: 'debug',
    });
    expect(existsSync(`${path}.bak`)).toBe(false);
  });

  it.each([
    [MAJSOUL_SERVERS.CN, 'https://game.maj-soul.com/1/'],
    [MAJSOUL_SERVERS.JP, 'https://game.mahjongsoul.com/'],
    [MAJSOUL_SERVERS.EN, 'https://mahjongsoul.game.yo-star.com/'],
  ] as const)('accepts server %s and saves its client URL', (server, url) => {
    const manager = new SettingsManager();
    manager.updateSettings({ majsoul_server: server });
    expect(manager.getSettings()).toMatchObject({ majsoul_server: server, game_url: url });
  });

  it('hands out a snapshot, so a caller cannot write through it', () => {
    const manager = new SettingsManager();
    const settings = manager.getSettings();

    settings.mitm.port = 1;

    expect(manager.getSettings().mitm.port).toBe(6789);
  });

  it('survives to the next instance', () => {
    new SettingsManager().updateSettings({ log_level: 'debug' });

    expect(new SettingsManager().getSettings().log_level).toBe('debug');
  });

  it('restores the defaults on reset', () => {
    const manager = new SettingsManager();
    manager.updateSettings({ log_level: 'debug', mitm: { port: 1080 } });

    const restored = manager.resetSettings();

    expect(restored.log_level).toBe('info');
    expect(manager.getSettings().mitm.port).toBe(6789);
  });

  it('keeps the stored API key when the settings are reset', () => {
    const manager = new SettingsManager();
    writeApiKey('ot_live_keepme');
    manager.updateSettings({ ot: { online: true } });

    manager.resetSettings();
    // The key is not a setting any more, and it cannot be read back to retype:
    // a reset must not throw away a credential that was paid for.
    resetSecretCache();

    expect(manager.getSettings().ot.online).toBe(false);
    expect(readApiKey()).toBe('ot_live_keepme');
  });

  it('backs up a file the schema rejects and rebuilds the defaults', () => {
    writeFileSync(join(workDir(), 'config', 'settings.json'), '{"log_level":"nonsense"}');

    const settings = new SettingsManager().getSettings();

    expect(settings.log_level).toBe('info');
    expect(readFileSync(join(workDir(), 'config', 'settings.json.bak'), 'utf8')).toContain(
      'nonsense',
    );
  });

  it.each(['{bad json', 'null', '[]'])(
    'preserves malformed settings and prior backups (%s)',
    (bad) => {
      const path = join(workDir(), 'config', 'settings.json');
      writeFileSync(path, bad);
      writeFileSync(`${path}.bak`, 'previous backup');

      expect(new SettingsManager().getSettings().mitm.port).toBe(6789);
      expect(readFileSync(`${path}.bak`, 'utf8')).toBe('previous backup');
      expect(readFileSync(`${path}.bak.1`, 'utf8')).toBe(bad);
    },
  );

  it('applies nested defaults to a legacy file with a byte-order mark', () => {
    const path = join(workDir(), 'config', 'settings.json');
    writeFileSync(path, '\uFEFF{"mitm":{"port":7890}}');
    expect(new SettingsManager().getSettings().mitm).toEqual({
      enabled: false,
      port: 7890,
      upstream: '',
    });
    expect(existsSync(`${path}.bak`)).toBe(false);
  });

  it.each(['{', '{}', '{"properties":{}}'])(
    'stops on a broken schema (%s) before opening settings',
    (source) => {
      const path = join(workDir(), 'config', 'settings.json');
      writeFileSync(path, '{"log_level":"debug"}');
      writeFileSync(join(workDir(), 'assets', 'settings.schema.json'), source);
      expect(() => new SettingsManager()).toThrow();
      expect(readFileSync(path, 'utf8')).toBe('{"log_level":"debug"}');
      expect(existsSync(`${path}.bak`)).toBe(false);
    },
  );

  it('does not replace a path that failed to read', () => {
    const path = join(workDir(), 'config', 'settings.json');
    mkdirSync(path);
    expect(() => new SettingsManager()).toThrow();
    expect(statSync(path).isDirectory()).toBe(true);
    expect(existsSync(`${path}.bak`)).toBe(false);
  });

  it('does not lose a valid file when the shipped schema rejects the defaults too', () => {
    const path = join(workDir(), 'config', 'settings.json');
    const schema = join(workDir(), 'assets', 'settings.schema.json');
    writeFileSync(path, '{"log_level":"debug"}');
    writeFileSync(
      schema,
      readFileSync(schema, 'utf8').replace('["error", "warn", "info", "debug"]', '["error"]'),
    );
    expect(() => new SettingsManager()).toThrow();
    expect(readFileSync(path, 'utf8')).toBe('{"log_level":"debug"}');
  });

  it('detects newly installed models and ignores directories and unrelated files', async () => {
    const manager = new SettingsManager();
    const models = join(workDir(), 'models');

    expect(await manager.getAvailableModels()).toEqual([]);
    mkdirSync(join(models, 'empty.safetensors'), { recursive: true });
    writeFileSync(join(models, 'notes.txt'), '');
    expect(await manager.getAvailableModels()).toEqual([]);
    writeFileSync(join(models, 'akagi4p.safetensors'), '');
    expect(await manager.getAvailableModels()).toEqual(['akagi4p.safetensors']);
  });
});
