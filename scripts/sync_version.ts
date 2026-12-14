import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The parts of a workspace `package.json` this script reads or rewrites. */
interface Manifest {
  version?: string;
}

interface Lockfile extends Manifest {
  packages: Record<string, Manifest>;
}

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf-8')) as Manifest;
}

function writeManifest(path: string, manifest: Manifest): void {
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
}

function syncVersion() {
  try {
    const projectRoot = resolve(import.meta.dirname, '..');
    const rootPackageJsonPath = join(projectRoot, 'package.json');

    console.log(`Reading master version from: ${rootPackageJsonPath}`);

    const rootPackageJson = readManifest(rootPackageJsonPath);
    const version = rootPackageJson.version;

    if (!version) {
      throw new Error('Version missing in root package.json');
    }

    console.log(`Master version declared as: ${version}`);

    const workspaces = [
      'packages/main',
      'packages/frontend',
      'packages/rust_engine',
      'packages/shared',
    ];
    const lockPath = join(projectRoot, 'package-lock.json');
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as Lockfile;
    lock.version = version;
    for (const name of ['', ...workspaces]) {
      const entry = lock.packages[name];
      if (!entry) throw new Error(`Missing package-lock.json entry for ${name || 'root'}`);
      entry.version = version;
    }
    writeManifest(lockPath, lock);

    for (const workspace of workspaces) {
      const path = join(projectRoot, workspace, 'package.json');
      const manifest = readManifest(path);
      manifest.version = version;
      writeManifest(path, manifest);
      console.log(`✅ Synced to ${workspace}/package.json`);
    }

    const rustEngineCargoTomlPath = join(projectRoot, 'packages', 'rust_engine', 'Cargo.toml');
    console.log(`Updating ${rustEngineCargoTomlPath}...`);
    const cargoToml = readFileSync(rustEngineCargoTomlPath, 'utf-8');
    const cargoVersion = /(\[package\][\s\S]*?^version\s*=\s*")[^"]*(")/m;
    if (!cargoVersion.test(cargoToml)) {
      throw new Error(`Could not find the [package] version in ${rustEngineCargoTomlPath}`);
    }
    writeFileSync(rustEngineCargoTomlPath, cargoToml.replace(cargoVersion, `$1${version}$2`));
    console.log(`✅ Synced to packages/rust_engine/Cargo.toml`);

    const rustEngineCargoLockPath = join(projectRoot, 'packages', 'rust_engine', 'Cargo.lock');
    console.log(`Updating ${rustEngineCargoLockPath}...`);
    const cargoLock = readFileSync(rustEngineCargoLockPath, 'utf-8');
    const cargoLockVersion = /(\[\[package\]\]\nname = "rust_engine"\nversion = ")[^"]*(")/;
    if (!cargoLockVersion.test(cargoLock)) {
      throw new Error(`Could not find the rust_engine entry in ${rustEngineCargoLockPath}`);
    }
    writeFileSync(rustEngineCargoLockPath, cargoLock.replace(cargoLockVersion, `$1${version}$2`));
    console.log(`✅ Synced to packages/rust_engine/Cargo.lock`);

    console.log(`🎉 Monorepo version successfully synced!`);
  } catch (error) {
    console.error('❌ Failed to sync versions:', error);
    process.exit(1);
  }
}

syncVersion();
