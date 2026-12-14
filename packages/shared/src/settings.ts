import type { MajsoulServer } from './platforms.js';

interface MITMConfig {
  enabled: boolean;
  port: number;
  upstream: string;
}

interface ModelConfig {
  model_4p: string;
  model_3p: string;
}

/**
 * Online inference settings, named `ot` to stay compatible with v1.0.8 files.
 * The API key is deliberately absent: it lives encrypted in `secrets.json`.
 */
interface OnlineSettings extends ModelConfig {
  online: boolean;
  /** Fixed official endpoint; shown read-only so a key cannot be sent elsewhere. */
  server: string;
  /** `/v3/react` budget in milliseconds, clamped to 500–3000. */
  react_timeout_ms: number;
}

export interface Settings {
  log_level: string;
  locale: string;
  game_url: string;
  majsoul_server: MajsoulServer;
  mitm: MITMConfig;
  model_config: ModelConfig;
  ot: OnlineSettings;
}

export interface SettingsPatch {
  log_level?: string;
  locale?: string;
  majsoul_server?: MajsoulServer;
  mitm?: Partial<MITMConfig>;
  model_config?: Partial<ModelConfig>;
  ot?: Partial<Omit<OnlineSettings, 'server'>>;
}

export function mergeSettings(base: Settings, patch: SettingsPatch): Settings;
export function mergeSettings(base: SettingsPatch, patch: SettingsPatch): SettingsPatch;
export function mergeSettings(base: SettingsPatch, patch: SettingsPatch): SettingsPatch {
  const next = { ...base, ...patch };
  if (patch.mitm) next.mitm = { ...base.mitm, ...patch.mitm };
  if (patch.model_config) next.model_config = { ...base.model_config, ...patch.model_config };
  if (patch.ot) next.ot = { ...base.ot, ...patch.ot };
  return next;
}
