/**
 * A dependency that the source imports but `package.json` does not declare works
 * in this checkout, because every workspace shares one `node_modules`, and then
 * fails in a clean install or, worse, in the packaged app -- electron-builder
 * only ships what is declared. This walks the source and checks the other way
 * round too: anything imported must be a production dependency, since a
 * devDependency is not bundled either.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const WORKSPACES = ['packages/main', 'packages/frontend', 'packages/shared'];

/** Provided by the runtime the app ships with, so a devDependency is correct. */
const DEV_IS_FINE = new Set(['electron']);

const BUILTINS = new Set(builtinModules);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.(?:[cm]?ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out;
}

/**
 * Only real module syntax counts: a doc comment that happens to quote
 * `require("Protol.liqi_struct_pb")` is a Lua snippet, not an import.
 */
function importSpecifiers(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const pattern =
    /^\s*(?:import|export)\s+(?:[^'"]*?\sfrom\s*)?['"]([^'"]+)['"]|^\s*import\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;

  return [...source.matchAll(pattern)]
    .map((match) => match[1] ?? match[2])
    .filter((specifier): specifier is string => Boolean(specifier))
    .filter((specifier) => !specifier.startsWith('@/'))
    .filter(
      (specifier) => !specifier.startsWith('node:') && !BUILTINS.has(specifier.split('/')[0]!),
    )
    .filter((specifier) => !specifier.startsWith('@types/'));
}

/** `@scope/pkg/deep/path` is still the `@scope/pkg` package. */
function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

interface WorkspaceManifest {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function manifest(workspace: string) {
  const json = JSON.parse(
    readFileSync(join(repoRoot, workspace, 'package.json'), 'utf8'),
  ) as WorkspaceManifest;
  return {
    name: json.name,
    dependencies: Object.keys(json.dependencies ?? {}),
    devDependencies: Object.keys(json.devDependencies ?? {}),
  };
}

/** A sibling workspace must also be declared for the packaged app to resolve it. */
function inspectImports(workspace: string) {
  const root = join(repoRoot, workspace);
  const imported = new Set<string>();
  const outside: string[] = [];
  for (const file of walk(join(root, 'src'))) {
    for (const specifier of importSpecifiers(file)) {
      if (!specifier.startsWith('.')) {
        imported.add(packageName(specifier));
      } else if (relative(root, resolve(dirname(file), specifier)).startsWith(`..${sep}`)) {
        outside.push(`${relative(root, file)} -> ${specifier}`);
      }
    }
  }
  return { imported, outside };
}

it('loads the Liqi extractor with the default Node export conditions', () => {
  const usage = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/extract-liqi.ts', '--help'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
  expect(usage).toContain('Usage: extract-liqi');
});

describe('the dependencies each workspace declares', () => {
  for (const workspace of WORKSPACES) {
    const { name, dependencies, devDependencies } = manifest(workspace);
    const { imported, outside } = inspectImports(workspace);

    it(`keeps relative imports and re-exports inside ${name}`, () => {
      expect(outside).toEqual([]);
    });

    it(`covers every package ${name} imports`, () => {
      const undeclared = [...imported].filter(
        (pkg) => !dependencies.includes(pkg) && !devDependencies.includes(pkg),
      );

      expect(undeclared).toEqual([]);
    });

    it(`keeps the packages ${name} imports at runtime out of devDependencies`, () => {
      const devOnly = [...imported].filter(
        (pkg) => devDependencies.includes(pkg) && !DEV_IS_FINE.has(pkg),
      );

      expect(devOnly).toEqual([]);
    });
  }
});
