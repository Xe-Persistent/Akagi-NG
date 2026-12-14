/**
 * Runtime verification for the only path that cannot be covered by a test: the
 * protocol updater downloads a live client build and rewrites `assets/liqi.json`.
 * Run it by hand after touching the bootstrap; it needs network.
 *
 *   node --import tsx --import ./scripts/electron-register.mjs scripts/verify-protocol-updater.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import type * as Bridge from '../packages/main/src/protocol/bridge-manager.js';
import type * as Updater from '../packages/main/src/services/protocol-updater.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const descriptorPath = join(ROOT, 'assets', 'liqi.json');
const metaPath = join(ROOT, 'assets', 'liqi.meta.json');

const { updateMajsoulProtocol } = (await import(
  import.meta.resolve('../dist/main/services/protocol-updater.js')
)) as typeof Updater;
const { bridgeManager } = (await import(
  import.meta.resolve('../dist/main/protocol/bridge-manager.js')
)) as typeof Bridge;

let reloaded = 0;
const originalReload = bridgeManager.hotReloadLiqi.bind(bridgeManager);
bridgeManager.hotReloadLiqi = () => {
  reloaded++;
  return originalReload();
};

const started = Date.now();
const result = await updateMajsoulProtocol();
const elapsed = Date.now() - started;

const descriptor: unknown = JSON.parse(readFileSync(descriptorPath, 'utf8'));
const meta: unknown = JSON.parse(readFileSync(metaPath, 'utf8'));

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
}

check('reloads the bridge exactly once', reloaded === 1, `reloaded=${reloaded}`);
check(
  'descriptor matches the extracted protocol',
  isDeepStrictEqual(descriptor, result.descriptor),
);
check('meta matches the returned result', isDeepStrictEqual(meta, result.meta));
check(
  'meta records the client version',
  Boolean(result.meta.productVersion),
  result.meta.productVersion,
);
check(
  'meta matches the extracted message and RPC counts',
  result.stats.messages > 0 &&
    result.stats.methods > 0 &&
    result.meta.messages === result.stats.messages &&
    result.meta.methods === result.stats.methods,
  `messages=${result.stats.messages} methods=${result.stats.methods} skipped=${result.stats.skippedMethods.length}`,
);
check('no protocol regression detected', result.warnings.length === 0, result.warnings.join(', '));
check('completes in a sane time', elapsed < 120000, `${elapsed}ms`);

console.log(failed === 0 ? '\nALL CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
