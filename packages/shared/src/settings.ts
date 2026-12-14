import type { MajsoulServer } from './platforms.js';

export interface MITMConfig {
  enabled: boolean;
  port: number;
  upstream: string;
}

export interface ModelConfig {
  model_4p: string;
  model_3p: string;
}

/**
 * Online inference settings, named `ot` to stay compatible with v1.0.8 files.
 * The API key is deliberately absent: it lives encrypted in `secrets.json`.
 */
export interface OnlineSettings extends ModelConfig {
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

export type SettingsPatch = {
  [K in keyof Settings]?: Settings[K] extends object ? Partial<Settings[K]> : Settings[K];
};
