import { existsSync, readFileSync, renameSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { MAJSOUL_SERVERS } from '@akagi-ng/shared/platforms';
import { mergeSettings, type Settings, type SettingsPatch } from '@akagi-ng/shared/settings';
import { app } from 'electron';
import type { Schema } from 'electron-store';
import Store from 'electron-store';

import { createLogger } from '../logging/index.js';
import { getProjectRoot } from '../shared/paths.js';
import { getGameUrl } from '../shared/schema/platforms.js';
import { isRecord } from '../shared/utils.js';
import {
  clampReactTimeout,
  DEFAULT_BASE_URL,
  REACT_TIMEOUT_DEFAULT_MS,
} from './online/inference-client.js';

const logger = createLogger('Settings');

function readSchema(defaults: Settings): Schema<Settings> {
  const path = join(getProjectRoot(), 'assets', 'settings.schema.json');
  const schema: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const fields = isRecord(schema) && schema.properties;
  if (!isRecord(fields) || !Object.keys(defaults).every((key) => isRecord(fields[key]))) {
    throw new Error('Missing or incomplete properties in settings.schema.json');
  }
  return fields;
}

class InvalidSettingsFile extends Error {}

function writableFields(input: unknown, schema: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(input)) throw new Error('Invalid settings patch');
  const patch: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) {
    if (!Object.hasOwn(input, key) || !isRecord(field) || field.readOnly) continue;
    const value = input[key];
    if (isRecord(field.properties)) {
      const section = writableFields(value, field.properties);
      if (Object.keys(section).length) patch[key] = section;
    } else {
      const type = field.type === 'integer' ? 'number' : field.type;
      if (typeof value !== type) throw new Error(`Invalid setting: ${key}`);
      patch[key] = value;
    }
  }
  return patch;
}

function withDerivedSettings(settings: Settings): Settings {
  return {
    ...settings,
    game_url: getGameUrl(settings.majsoul_server),
    ot: { ...settings.ot, server: DEFAULT_BASE_URL },
  };
}

// Conf would silently treat a non-object JSON document as an empty store.
function parseSettings(text: string): Settings {
  let value: Settings;
  try {
    // Electron Store fills defaults and validates the object after deserialization.
    value = JSON.parse(text.replace(/^\uFEFF/, '')) as Settings;
  } catch {
    throw new InvalidSettingsFile('Invalid JSON in settings.json');
  }
  if (!isRecord(value)) throw new InvalidSettingsFile('Expected a settings object');
  return value;
}

function detectSystemLocale(): string {
  const locale = app.getLocale();
  if (locale.startsWith('zh-CN')) return 'zh-CN';
  if (locale.startsWith('zh-TW') || locale.startsWith('zh-HK')) return 'zh-TW';
  if (locale.startsWith('ja')) return 'ja-JP';
  return 'en-US';
}

function getDefaultSettings(): Settings {
  return {
    log_level: 'info',
    locale: detectSystemLocale(),
    game_url: getGameUrl(MAJSOUL_SERVERS.CN),
    majsoul_server: MAJSOUL_SERVERS.CN,
    mitm: {
      enabled: false,
      port: 6789,
      upstream: '',
    },
    model_config: {
      model_4p: 'akagi4p.safetensors',
      model_3p: 'akagi3p.safetensors',
    },
    ot: {
      online: false,
      server: DEFAULT_BASE_URL,
      model_4p: '',
      model_3p: '',
      react_timeout_ms: REACT_TIMEOUT_DEFAULT_MS,
    },
  };
}

export class SettingsManager {
  private readonly store: Store<Settings>;
  private readonly schema: Schema<Settings>;

  constructor() {
    const cwd = join(getProjectRoot(), 'config');
    const defaults = getDefaultSettings();
    this.schema = readSchema(defaults);
    const open = () =>
      new Store<Settings>({
        cwd,
        defaults,
        schema: this.schema,
        name: 'settings',
        deserialize: parseSettings,
      });

    try {
      this.store = open();
    } catch (error) {
      // Conf does not export its schema violation class. Leave all other
      // initialization failures, including schema compilation and I/O, to startup.
      if (!(
        error instanceof InvalidSettingsFile ||
        (error instanceof Error && error.constructor.name === 'SchemaViolationError')
      )) {
        throw error;
      }
      const path = join(cwd, 'settings.json');
      if (!existsSync(path)) throw error;
      let backup = `${path}.bak`;
      for (let i = 1; existsSync(backup); i++) backup = `${path}.bak.${i}`;
      renameSync(path, backup);
      try {
        this.store = open();
      } catch (failure) {
        renameSync(backup, path);
        throw failure;
      }
      logger.warn(`Restored default settings. Original saved to ${backup}`);
    }
  }

  /** A snapshot, so a caller cannot mutate the store through the returned object. */
  public getSettings(): Settings {
    return withDerivedSettings(structuredClone(this.store.store));
  }

  public parsePatch(input: unknown): SettingsPatch {
    return writableFields(input, this.schema);
  }

  public updateSettings(updates: SettingsPatch): Settings {
    const current = this.getSettings();
    const next = withDerivedSettings(mergeSettings(current, updates));
    next.ot.react_timeout_ms = clampReactTimeout(next.ot.react_timeout_ms);
    if (isDeepStrictEqual(current, next)) return current;
    this.store.store = next;
    logger.info('Settings updated and saved to disk.');
    return next;
  }

  /** Roll back a failed runtime change without reapplying patch transformations. */
  public restoreSettings(snapshot: Settings): void {
    this.store.store = snapshot;
  }

  public resetSettings(): Settings {
    const defaults = getDefaultSettings();
    this.store.store = defaults;
    // The key is not one of the settings any more: it lives in the encrypted
    // store, the user cannot read it back to retype it, and losing a paid
    // credential to a "restore defaults" click is not recoverable. Clearing it
    // is the key card's own action.
    logger.info('Settings reset to defaults.');
    return structuredClone(defaults);
  }

  public async getAvailableModels(): Promise<string[]> {
    try {
      const modelsDir = join(getProjectRoot(), 'models');
      const entries = await readdir(modelsDir, { withFileTypes: true });
      return entries
        .filter((entry) => !entry.isDirectory() && entry.name.endsWith('.safetensors'))
        .map((entry) => entry.name);
    } catch (err) {
      logger.error('Failed to read models directory:', err);
      return [];
    }
  }
}

let instance: SettingsManager | null = null;

/**
 * The store is created on first use, which must happen once the app is ready:
 * the default locale comes from `app.getLocale()`, and on Windows that call is
 * only reliable after `ready`.
 */
export function getSettingsManager(): SettingsManager {
  instance ??= new SettingsManager();
  return instance;
}

/** Port the game window points its proxy at; the proxy is always addressed locally. */
export function getMitmPort(): number {
  return getSettingsManager().getSettings().mitm.port;
}
