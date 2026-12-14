/**
 * Four locales, 138 keys, and nothing that checks them against each other.
 *
 * That is the one class of defect translation makes easy and review hard: a key
 * added to one file and forgotten in three, a `{{count}}` that survives in
 * English and is dropped in Japanese, a `t()` call that outlives the key it
 * names. None of these break the build — i18next falls back to another language,
 * or prints the raw key, and only a speaker of that language finds out.
 *
 * So this compares the files to each other and to the source. Both are read as
 * raw text through Vite, so the test needs no Node types: `packages/frontend`
 * deliberately compiles against `vite/client` alone, and it should stay that way.
 */
import { describe, expect, it } from 'vitest';

const localeSources = import.meta.glob<string>('../../src/i18n/locales/*.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const sourceSources = import.meta.glob<string>('../../src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `../../src/i18n/locales/en-US.json` -> `en-US.json`. */
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const pathOf = (file: string) =>
  Object.keys(localeSources).find((candidate) => baseName(candidate) === file) ?? '';

type Messages = Map<string, string>;

/** Every leaf as `a.b.c -> text`, so two trees compare as flat key sets. */
function flatten(tree: unknown, prefix = '', out: Messages = new Map()): Messages {
  if (tree === null || typeof tree !== 'object') return out;

  for (const [key, value] of Object.entries(tree as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object') flatten(value, path, out);
    else out.set(path, String(value));
  }
  return out;
}

function parseLocale(file: string): Record<string, unknown> {
  return JSON.parse(localeSources[pathOf(file)] ?? '{}') as Record<string, unknown>;
}

/**
 * The language every other one is checked against: the one the app ships as its
 * complete text, and the one new keys are written in first.
 */
const REFERENCE = 'en-US.json';

const localeFiles = Object.keys(localeSources).map(baseName).sort();

const locales = new Map<string, Messages>(
  localeFiles.map((file) => [file, flatten(parseLocale(file))]),
);

const reference = locales.get(REFERENCE);
if (!reference) throw new Error(`${REFERENCE} is missing from the locales directory`);

/**
 * A key is one of the reference file's top-level namespaces plus at least one
 * more segment. Anchoring on that list is what keeps `settings.json` and
 * `index.html` from reading as translation keys.
 */
const namespaces = Object.keys(parseLocale(REFERENCE));
const looksLikeKey = new RegExp(`^(${namespaces.join('|')})(\\.[\\w-]+)+$`);

/** The source text of every module that can name a key, minus the i18n setup. */
const sourceTexts = Object.entries(sourceSources)
  .filter(([path]) => !path.endsWith('/i18n/i18n.ts'))
  .map(([, text]) => text);

/**
 * The keys the source names, and the prefixes it builds keys under.
 *
 * A config table spells its keys out (`label: 'actions.reach'`), so a literal
 * scan finds them without knowing about `t()`. A key assembled at runtime can
 * only be matched by its prefix: `notify.${kind}` reaches whatever
 * `NOTICE_MESSAGES` names, so the prefix `notify` stands for all of them.
 */
function scanSource() {
  const literal = new Set<string>();
  const dynamicPrefixes = new Set<string>();

  for (const source of sourceTexts) {
    for (const match of source.matchAll(/'([^'\\\n]+)'|"([^"\\\n]+)"/g)) {
      const key = match[1] ?? match[2];
      if (key && looksLikeKey.test(key)) literal.add(key);
    }

    for (const match of source.matchAll(/`([\w-]+(?:\.[\w-]+)*)\.\$\{/g)) {
      const prefix = match[1];
      if (prefix && namespaces.includes(prefix)) dynamicPrefixes.add(prefix);
    }
  }

  return { literal, dynamicPrefixes };
}

const { literal: referencedKeys, dynamicPrefixes } = scanSource();

/** A key counts as reached when it is named, or sits under a built prefix. */
function isReferenced(key: string): boolean {
  if (referencedKeys.has(key)) return true;
  return [...dynamicPrefixes].some((prefix) => key.startsWith(`${prefix}.`));
}

/** The `{{name}}` slots a message interpolates, in a stable order. */
function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((match) => match[1] ?? '').sort();
}

describe('the shipped locales', () => {
  it('are all present', () => {
    expect(localeFiles).toEqual(['en-US.json', 'ja-JP.json', 'zh-CN.json', 'zh-TW.json']);
  });

  it('define every key the reference file defines', () => {
    const missing = new Map<string, string[]>();

    for (const [file, messages] of locales) {
      const absent = [...reference.keys()].filter((key) => !messages.has(key));
      if (absent.length > 0) missing.set(file, absent);
    }

    expect(Object.fromEntries(missing)).toEqual({});
  });

  it('define no key the reference file does not', () => {
    const extra = new Map<string, string[]>();

    for (const [file, messages] of locales) {
      const unexpected = [...messages.keys()].filter((key) => !reference.has(key));
      if (unexpected.length > 0) extra.set(file, unexpected);
    }

    expect(Object.fromEntries(extra)).toEqual({});
  });

  it('interpolate the same values as the reference file', () => {
    const mismatched: string[] = [];

    for (const key of reference.keys()) {
      const expected = placeholders(reference.get(key) ?? '');

      for (const [file, messages] of locales) {
        const text = messages.get(key);
        if (text === undefined) continue;
        const actual = placeholders(text);
        if (actual.join(',') !== expected.join(',')) {
          mismatched.push(`${file} ${key}: [${actual.join(', ')}] vs [${expected.join(', ')}]`);
        }
      }
    }

    expect(mismatched).toEqual([]);
  });

  it('never ship an empty message', () => {
    const blank: string[] = [];

    for (const [file, messages] of locales) {
      for (const [key, text] of messages) {
        if (!text.trim()) blank.push(`${file} ${key}`);
      }
    }

    expect(blank).toEqual([]);
  });
});

describe('the keys the source asks for', () => {
  it('are all defined by the reference file', () => {
    const undefinedKeys = [...referencedKeys].filter((key) => !reference.has(key)).sort();

    expect(undefinedKeys).toEqual([]);
  });

  it('leave no message unreachable', () => {
    const orphans = [...reference.keys()].filter((key) => !isReferenced(key)).sort();

    expect(orphans).toEqual([]);
  });

  /**
   * A new `${...}` key builder would quietly widen `isReferenced` and weaken the
   * orphan check above, so it has to be a deliberate edit here. `notify` is the
   * one: `NOTICE_MESSAGES` names the suffix and `notify.${kind}` prefixes it.
   */
  it('build every key through a prefix this test knows about', () => {
    expect([...dynamicPrefixes].sort()).toEqual(['notify']);
  });
});
