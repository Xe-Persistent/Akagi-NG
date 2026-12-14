import { accessSync, constants, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { KeyInfo } from '@akagi-ng/shared/online';
import { safeStorage } from 'electron';

import { createLogger } from '../../logging/index.js';
import { getProjectRoot } from '../../shared/paths.js';
import { isRecord } from '../../shared/utils.js';

const logger = createLogger('SecretStore');

const FILE_NAME = 'secrets.json';
const KEY_NAME = 'online_api_key';
export const PENDING_SECRET = 'creem_pending_checkout';

let cachedKey: string | null = null;

/** `config/secrets.json`, next to `settings.json`; only ciphertext lives here. */
export function secretsPath(): string {
  return join(getProjectRoot(), 'config', FILE_NAME);
}

function requireEncryption(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure credential storage is unavailable on this system');
  }
}

/** Catch known storage failures before spending a one-time code or claim. */
export function assertCanStoreSecrets(): void {
  requireEncryption();
  const path = secretsPath();
  const existing = readStore();
  mkdirSync(dirname(path), { recursive: true });
  accessSync(dirname(path), constants.W_OK);
  if (existing) accessSync(path, constants.W_OK);
}

/** Missing entries are empty. Only an unreadable ciphertext produces null. */
function decryptSecret(name: string): string | null {
  const encoded = readStore()?.[name];
  if (encoded === undefined) return '';

  try {
    return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
  } catch {
    return null;
  }
}

export function readSecret(name: string): string {
  const value = decryptSecret(name);
  if (value === null) throw new Error('The stored credential could not be decrypted');
  return value;
}

/** Apply all changes with a single file replacement. An empty value clears a secret. */
function updateSecrets(changes: Record<string, string>): void {
  const store = readStore() ?? {};
  let changed = false;
  for (const [name, value] of Object.entries(changes)) {
    if (value) {
      requireEncryption();
      store[name] = safeStorage.encryptString(value).toString('base64');
    } else if (Object.hasOwn(store, name)) {
      delete store[name];
    } else {
      continue;
    }
    changed = true;
  }
  if (changed) writeStore(store);
  cachedKey = changes[KEY_NAME] ?? cachedKey;
}

export function writeSecret(name: string, value: string): void {
  updateSecrets({ [name]: value.trim() });
}

export function clearSecret(name: string): void {
  writeSecret(name, '');
}

export function readStoredApiKey(): string {
  // An explicit refresh invalidates the old key even when reading fails.
  cachedKey = null;
  cachedKey = readSecret(KEY_NAME);
  return cachedKey;
}

/** An explicit replacement may proceed even if the previous key cannot be decrypted. */
export function readKeyForReplacement(): string | null {
  cachedKey = null;
  cachedKey = decryptSecret(KEY_NAME);
  return cachedKey;
}

/** Live decisions can still run locally while the credential store is unavailable. */
export function readApiKey(): string {
  try {
    return cachedKey ?? readStoredApiKey();
  } catch (error) {
    logger.error('Cannot read the API key. Using the local model.', error);
    return '';
  }
}

export function writeApiKey(key: string): void {
  writeSecret(KEY_NAME, key);
}

export function clearApiKey(): void {
  clearSecret(KEY_NAME);
}

/** The key and the claim that paid for it must change together. */
export function replaceKeyAndClearCheckout(key: string): void {
  updateSecrets({ [KEY_NAME]: key.trim(), [PENDING_SECRET]: '' });
}

/** What the renderer may see: whether a key exists and its last four characters. */
export function readKeyInfo(): KeyInfo {
  const key = readStoredApiKey();
  return { configured: key.length > 0, last4: key.slice(-4) };
}

/** Tests only: forget the in-memory copy so the file is re-read. */
export function resetSecretCache(): void {
  cachedKey = null;
}

function isSecretStore(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    Object.values(value).every((item) => typeof item === 'string' && item.length > 0)
  );
}

function readStore(): Record<string, string> | undefined {
  let raw: string;
  try {
    raw = readFileSync(secretsPath(), 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // JSON.parse errors can include a fragment of the file.
    throw new Error('The credential store contains invalid JSON');
  }
  if (!isSecretStore(parsed)) throw new Error('The credential store contains invalid entries');
  return parsed;
}

function writeStore(store: Record<string, string>): void {
  const path = secretsPath();
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(temporary, path);
}
