import eslintJs from '@eslint/js';
import eslintReact from '@eslint-react/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const NODE_FILES = [
  'packages/main/**/*.{ts,cts,mts,js,cjs,mjs}',
  'scripts/**/*.{ts,mts,mjs}',
  'vitest.config.ts',
  'eslint.config.mjs',
];

export default defineConfig([
  globalIgnores([
    '**/dist/**',
    '**/node_modules/**',
    '**/build/**',
    '**/target/**',
    '**/*.tsbuildinfo',
    'coverage/**',
    'tmp/**',
    'packages/rust_engine/native/index.js',
    'packages/rust_engine/native/index.d.ts',
  ]),

  // ─── Base rules, every TS/JS file ───
  eslintJs.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
      reportUnusedInlineConfigs: 'error',
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',

      // `_`-prefixed names may stay unused.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          vars: 'all',
          varsIgnorePattern: '^_',
          args: 'after-used',
          argsIgnorePattern: '^_',
        },
      ],

      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      // `verbatimModuleSyntax` keeps every import it is handed, so a type that
      // is not spelled `import type` stays a real runtime import.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'separate-type-imports' },
      ],
      // `preload.cts` is CommonJS and must load Electron with `require`; the
      // typed spelling is `import x = require(...)`. Everywhere else
      // `verbatimModuleSyntax` already rejects that syntax.
      '@typescript-eslint/no-require-imports': ['error', { allowAsImport: true }],
    },
  },

  {
    files: NODE_FILES,
    languageOptions: { globals: globals.node },
  },
  {
    files: ['packages/frontend/**/*.{ts,tsx}'],
    extends: [eslintReact.configs['recommended-typescript']],
    languageOptions: { globals: globals.browser },
  },

  {
    files: ['**/test/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
    },
  },

  // ─── Turns off what Prettier owns; must stay last ───
  prettier,
]);
