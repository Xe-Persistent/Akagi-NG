import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assertCanStoreSecrets,
  clearApiKey,
  clearSecret,
  readApiKey,
  readKeyForReplacement,
  readKeyInfo,
  readSecret,
  readStoredApiKey,
  resetSecretCache,
  secretsPath,
  writeApiKey,
  writeSecret,
} from '../../src/services/online/secret-store.js';
import { safeStorage } from '../electron-stub.js';
import { useTempProjectRoot } from '../project-root.js';

describe('the encrypted credential store', () => {
  useTempProjectRoot('akagi-secrets');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates a missing store only when a secret is written', () => {
    assertCanStoreSecrets();
    expect(readKeyInfo()).toEqual({ configured: false, last4: '' });
    expect(readKeyForReplacement()).toBe('');
    clearApiKey();
    expect(existsSync(secretsPath())).toBe(false);

    writeSecret('another', 'claim');
    writeApiKey('  sk-trimmed  ');
    resetSecretCache();
    expect(readStoredApiKey()).toBe('sk-trimmed');
    expect(readKeyForReplacement()).toBe('sk-trimmed');
    expect(readKeyInfo()).toEqual({ configured: true, last4: 'mmed' });
    clearApiKey();
    expect(readSecret('another')).toBe('claim');
  });

  it.each(['{', 'null', '[]', '{"saved":"ciphertext","malformed":false}', '{"empty":""}'])(
    'refuses to repair or overwrite an invalid store (%s)',
    (raw) => {
      const path = secretsPath();
      writeFileSync(path, raw);
      expect(assertCanStoreSecrets).toThrow(/credential store/);
      expect(readKeyInfo).toThrow(/credential store/);
      expect(readKeyForReplacement).toThrow(/credential store/);
      expect(() => writeApiKey('new-key')).toThrow(/credential store/);
      expect(() => clearSecret('saved')).toThrow(/credential store/);
      expect(readFileSync(path, 'utf8')).toBe(raw);
    },
  );

  it('distinguishes an unreadable path from a missing store', () => {
    const path = secretsPath();
    mkdirSync(path);

    expect(readStoredApiKey).toThrow();
    expect(readKeyForReplacement).toThrow();
    expect(assertCanStoreSecrets).toThrow();
    expect(() => writeApiKey('new-key')).toThrow();
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it('reports damaged JSON without including the file contents', () => {
    writeFileSync(secretsPath(), '{"key":sensitive-data}');
    expect(readStoredApiKey).toThrow(/^The credential store contains invalid JSON$/);
  });

  it('reports decryption errors to management and retries them for live inference', () => {
    writeApiKey('original');
    const decrypt = vi.spyOn(safeStorage, 'decryptString').mockImplementation(() => {
      throw new Error('backend offline');
    });

    expect(readKeyInfo).toThrow(/could not be decrypted/);
    expect(readApiKey()).toBe('');
    decrypt.mockRestore();
    expect(readApiKey()).toBe('original');
  });

  it('allows explicit replacement of an unreadable key without losing other secrets', () => {
    writeApiKey('cached');
    const path = secretsPath();
    writeFileSync(path, JSON.stringify({ online_api_key: 'invalid' }));
    writeSecret('other', 'preserved');
    const damaged = readFileSync(path, 'utf8');

    expect(readKeyForReplacement()).toBeNull();
    expect(readApiKey()).toBe('');
    expect(readStoredApiKey).toThrow(/could not be decrypted/);
    expect(readFileSync(path, 'utf8')).toBe(damaged);

    writeApiKey('replacement');
    expect(readStoredApiKey()).toBe('replacement');
    expect(readSecret('other')).toBe('preserved');
  });

  it('keeps the key and other secrets if replacing the file fails', () => {
    writeApiKey('original');
    writeSecret('another', 'claim');
    const path = secretsPath();
    const saved = readFileSync(path, 'utf8');
    mkdirSync(`${path}.tmp`);

    expect(() => writeApiKey('replacement')).toThrow();
    expect(() => clearApiKey()).toThrow();
    expect(readApiKey()).toBe('original');
    expect(readFileSync(path, 'utf8')).toBe(saved);
  });
});
