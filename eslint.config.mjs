/* eslint-disable @typescript-eslint/no-unsafe-argument */
import fs from 'fs'
import path from 'path'
import { fixupPluginRules } from '@eslint/compat'
import eslint from '@eslint/js'
import { defineConfig } from 'eslint/config'
import globals from 'globals'
import { configs as tseslintConfigs } from 'typescript-eslint'
import reactPlugin from 'eslint-plugin-react'
import jsxA11yPlugin from 'eslint-plugin-jsx-a11y'
import eslintPluginImport from 'eslint-plugin-import'
import testingLibraryPlugin from 'eslint-plugin-testing-library'
import jsdocPlugin from 'eslint-plugin-jsdoc'
import vitestPlugin from '@vitest/eslint-plugin'
import stylisticPlugin from '@stylistic/eslint-plugin'
import unicornPlugin from 'eslint-plugin-unicorn'
import FastGlob from 'fast-glob'

// eslint-plugin-react cannot auto-detect the React version on ESLint 10, because its
// detection relies on the removed `context.getFilename()`. Resolve it ourselves instead.
const reactPackageUrl = new URL(import.meta.resolve('react/package.json'))
const { version: reactVersion } = JSON.parse(fs.readFileSync(reactPackageUrl, 'utf8'))

const { workspaces } = JSON.parse(fs.readFileSync(new URL('package.json', import.meta.url), 'utf8'))
const projectDirectories = workspaces
  .flatMap(pattern => FastGlob.sync(pattern, { onlyDirectories: true }))
  .filter(projectPath => fs.existsSync(path.join(import.meta.url, projectPath, 'package.json')))

export default defineConfig(
  eslint.configs.recommended,
  tseslintConfigs.recommendedTypeChecked,
  eslintPluginImport.flatConfigs.recommended,
  stylisticPlugin.configs.recommended,
  jsdocPlugin.configs['flat/recommended-typescript'],
  vitestPlugin.configs.recommended,
  unicornPlugin.configs.recommended,
  {
    plugins: {
      'react': fixupPluginRules(reactPlugin),
      'jsx-a11y': fixupPluginRules(jsxA11yPlugin),
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        project: './tsconfig.eslint.json',
        allowImportExportEverywhere: true,
      },
    },
    settings: {
      'react': {
        version: reactVersion,
      },
      'import/resolver': {
        typescript: {
          project: './tsconfig.json',
        },
        node: {
          extensions: ['.ts', '.mts', '.tsx', '.json'],
        },
      },
      'import/extensions': ['.js', '.cjs', '.mjs', '.ts', '.mts', '.tsx'],
    },
    rules: {
      'vitest/expect-expect': [
        'error',
        {
          assertFunctionNames: ['expect', 'expectTypeOf'],
          additionalTestBlockFunctions: [],
        },
      ],
      'jsdoc/require-jsdoc': 'error',
      'unicorn/consistent-function-scoping': ['error', { checkArrowFunctions: false }],
      'unicorn/no-useless-undefined': ['error', {
        checkArguments: false,
      }],
      'unicorn/name-replacements': ['error', {
        checkFilenames: false,
        allowList: {
          i: true,
          fn: true,
          args: true,
          props: true,
          refs: true,
          DevTools: true,
          isFailedDevToolsImportError: true,
          Props: true,
        },
      }],
      'unicorn/no-null': 'off',
      // JSDoc blocks keep their asterisks: eslint-plugin-jsdoc aligns on them, and those blocks are the
      // generated API reference.
      'unicorn/no-asterisk-prefix-in-documentation-comments': 'off',
      // Module-level code is what a config file, a spec or an example is for. In library code it runs
      // as a side effect of importing a package, so the rule is enabled for that below.
      'unicorn/no-top-level-side-effects': 'off',
      'unicorn/prefer-event-target': 'off',
      // The public API takes positional arguments by design (`find(selector, options)`,
      // `new Collection(name, dataAdapter, options)`), mirroring MongoDB.
      'unicorn/prefer-options-parameter': 'off',
      // The package directories follow the monorepo layout (packages/reactivity-adapters/…), which is
      // not renamed for a lint rule; file names are still checked.
      'unicorn/filename-case': ['error', {
        cases: { camelCase: true, pascalCase: true },
        checkDirectories: false,
        ignore: [
          String.raw`next-env\.d\.ts$`,
        ],
      }],
      'unicorn/prefer-module': 'off',
      'unicorn/no-array-reduce': 'off',
      'unicorn/no-array-method-this-argument': 'off',
      'unicorn/no-array-callback-reference': 'off',
      'unicorn/prefer-array-index-of': 'off',
      'unicorn/prefer-node-protocol': 'off',
      'unicorn/no-array-for-each': 'off', // disabled until this issue was resolved: https://github.com/sindresorhus/eslint-plugin-unicorn/issues/1788
      '@typescript-eslint/require-await': 'off',
      'no-console': 'error',
      '@stylistic/max-len': ['error', {
        code: 100,
        ignoreUrls: true,
        ignoreComments: true,
        ignoreStrings: true,
        ignoreTemplateLiterals: true,
        ignoreRegExpLiterals: true,
      }],
      '@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
      '@stylistic/brace-style': ['error', '1tbs'],
      'import/order': ['error', { groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'] }],
      'import/no-named-as-default-member': 'off',
      'semi': ['error', 'never'],
      'quotes': ['error', 'single', { avoidEscape: true }],
      'import/no-named-as-default': 'off',
      'no-restricted-exports': ['error', {
        restrictedNamedExports: [],
        restrictDefaultExports: {
          direct: false,
          named: false,
          defaultFrom: false,
          namedFrom: false,
          namespaceFrom: false,
        },
      }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      'no-void': ['error', { allowAsStatement: true }],
      '@stylistic/indent': ['error', 2],
      'no-shadow': 'off',
      '@typescript-eslint/no-shadow': ['error'],
      'import/extensions': 'off',
      'import/no-cycle': ['error', { maxDepth: 1, allowUnsafeDynamicCyclicDependency: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNullish: true }],
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-use-before-define': ['error', { functions: false }],
      '@stylistic/member-delimiter-style': ['error', {
        multiline: { delimiter: 'comma', requireLast: true },
        singleline: { delimiter: 'comma', requireLast: false },
      }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', {
        vars: 'all',
        args: 'after-used',
        ignoreRestSiblings: true,
      }],
      'react/jsx-key': 'error',
      'lines-between-class-members': ['error', 'always', { exceptAfterSingleLine: true }],
      'react/function-component-definition': ['error', {
        namedComponents: 'arrow-function',
        unnamedComponents: 'arrow-function',
      }],
      'arrow-parens': ['error', 'as-needed', { requireForBlockBody: true }],
      'prefer-object-spread': 'error',
      'object-shorthand': ['error', 'always'],
    },
  },
  {
    files: ['**/__tests__/**/*.(m)[jt]s?(x)', '**/?(*.)+(spec|test).(m)[jt]s?(x)'],
    plugins: {
      'testing-library': fixupPluginRules(testingLibraryPlugin),
    },
  },
  {
    files: ['packages/*/*/src/**/*.{ts,tsx,mts}'],
    ignores: ['**/*.spec.{ts,tsx}'],
    rules: {
      'unicorn/no-top-level-side-effects': 'error',
      // Iterator#toArray() is missing on Hermes and in older browsers, which library code supports.
      'unicorn/prefer-iterator-to-array': 'off',
    },
  },
  {
    // react/function-component-definition requires arrow components, which a default export of a
    // function declaration would contradict.
    files: ['**/*.tsx'],
    rules: {
      'unicorn/default-export-style': 'off',
    },
  },
  {
    // A benchmark measures instead of asserting, and vitest 5 runs it through the `bench` fixture
    // of a test, which the vitest plugin still takes for the `bench()` test block of vitest 4.
    files: ['**/*.bench.ts'],
    rules: {
      'vitest/expect-expect': 'off',
      'vitest/valid-title': 'off',
    },
  },
  {
    ignores: [
      '**/.next/**',
      '**/dist**',
      '**/node_modules/**',
      // Built output of the v1 documentation, see .scripts/build-v1-docs.js
      '.cache',
      'coverage',
      'docs/.vitepress/cache',
      'docs/.vitepress/dist',
      'docs/public',
      'examples/**/_next/**',
      'examples/**/out/**',
      // A standalone project with its own dependencies (Electron among them), not a workspace
      'examples/electron/**',
    ],
  },
  { files: ['commitlint.config.js'], languageOptions: { globals: globals.node } },
  { files: ['**/next.config.js'], languageOptions: { globals: globals.commonjs } },
  {
    files: ['.scripts/**.js'],
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      'jsdoc/require-jsdoc': 'off',
      'no-console': 'off',
      'unicorn/filename-case': 'off',
      'unicorn/prefer-top-level-await': 'off',
    },
  },
  // https://github.com/import-js/eslint-plugin-import/issues/1913#issuecomment-1034025709
  ...projectDirectories.map(projectDirectory => ({
    files: [`${projectDirectory}/**/*.{t,j}s`, `${projectDirectory}/**/*.m{t,j}s`],
    rules: {
      'import/no-extraneous-dependencies': ['error', {
        devDependencies: [
          '.eslintrc.js',
          '**/*.test.ts',
          '**/*.spec.ts',
          '__tests__/**/*.ts',
          '*.config.ts',
          '*.config.mts',
          'docs/.vitepress/config.ts',
          '**/vite.config.mts',
          '**/vitest.config.mts',
        ],
        packageDir: [import.meta.url, path.join(import.meta.url, projectDirectory)],
      }],
    },
  })),
)
