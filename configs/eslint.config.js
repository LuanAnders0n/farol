// Config ESLint padrão do Farol, usada quando o projeto não tem eslint.config.* próprio.
// Foco em BUGS e segurança, não em estilo.
import { existsSync } from 'node:fs';
import path from 'node:path';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';
import reactPlugin from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import angular from 'angular-eslint';
import farol from './eslint-plugin-farol.js';

const root = process.env.FAROL_ROOT ?? process.cwd();
const hasTsconfig = existsSync(path.join(root, 'tsconfig.json'));
const ignore = (process.env.FAROL_IGNORE ?? '').split(',').filter(Boolean);
// node (Nest, Express), browser (React, Angular, Vue) ou both
const runtime = process.env.FAROL_RUNTIME ?? 'both';
const framework = process.env.FAROL_FRAMEWORK ?? '';
const isReact = ['React', 'Next.js'].includes(framework);
const runtimeGlobals = {
  ...(runtime !== 'node' ? globals.browser : {}),
  ...(runtime !== 'browser' ? globals.node : {}),
  // no front, o bundler (webpack/CRA, Next, Vite com define) troca process.env.X pelo valor no build
  ...(runtime === 'browser' ? { process: 'readonly' } : {}),
};

// Ambientes por tipo de arquivo. Sem isso, no-undef acusa process/require/jest/workbox que existem de verdade,
// e a variável que não existe (ReferenceError em produção) fica perdida no meio do ruído.
// Com os ambientes certos, todo no-undef que sobra é bug, e por isso ele é crítico na régua (src/impact.ts).
const NODE_FILES = [
  'scripts/**', 'config/**', 'bin/**', 'server/**', '.storybook/**', '**/plop*/**',
  '**/*.config.{js,mjs,cjs,ts,mts,cts}', '**/.*rc.{js,cjs,mjs}', '**/*.cjs',
  '**/{plopfile,gulpfile,Gruntfile,config-overrides,webpack*}.{js,cjs,mjs,ts}',
];
const TEST_FILES = [
  '**/*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}', '**/__tests__/**', '**/__mocks__/**', 'test/**', 'tests/**',
  '**/{setupTests,test-utils,jest.setup,vitest.setup}.{js,jsx,ts,tsx}',
];
const SERVICE_WORKER_FILES = ['**/{sw,service-worker,serviceworker}.{js,ts}', '**/*-{sw,service-worker}.{js,ts}', '**/*.sw.{js,ts}'];

export default tseslint.config(
  { ignores: ignore },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  sonarjs.configs.recommended,
  {
    files: ['**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: runtimeGlobals,
    },
    plugins: { farol },
    rules: {
      eqeqeq: ['error', 'smart'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-debugger': 'error',
      'no-unsafe-finally': 'error',
      'no-self-compare': 'error',
      'no-template-curly-in-string': 'warn',
      'no-unreachable-loop': 'error',
      'no-constant-binary-expression': 'error',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      // estilo/opinião: desligado para não gerar ruído
      // regras próprias do Farol (estabilidade em produção)
      'farol/json-parse-in-try': 'warn',
      'farol/fetch-needs-timeout': 'warn',
      'farol/no-swallowed-error': 'warn',
      'sonarjs/todo-tag': 'off',
      'sonarjs/prefer-read-only-props': 'off',
      'sonarjs/no-unused-vars': 'off', // duplicado de @typescript-eslint/no-unused-vars
      'sonarjs/fixme-tag': 'off',
    },
  },
  // React: regras dos hooks e bugs clássicos de JSX
  isReact
    ? {
        files: ['**/*.{jsx,tsx,js,ts}'],
        plugins: { react: reactPlugin, 'react-hooks': reactHooks, 'jsx-a11y': jsxA11y },
        settings: { react: { version: 'detect' } },
        rules: {
          'react-hooks/rules-of-hooks': 'error',
          'react-hooks/exhaustive-deps': 'warn',
          // regras do React Compiler (eslint-plugin-react-hooks 7): render impuro, setState no lugar errado
          'react-hooks/set-state-in-render': 'error',
          'react-hooks/set-state-in-effect': 'warn',
          'react-hooks/purity': 'warn',
          'react-hooks/refs': 'warn',
          'react-hooks/immutability': 'warn',
          'react-hooks/error-boundaries': 'warn',
          'react-hooks/static-components': 'warn',
          'react/jsx-key': 'error',
          'react/no-direct-mutation-state': 'error',
          'react/no-danger': 'warn',
          'react/jsx-no-target-blank': 'error',
          'react/jsx-no-script-url': 'error',
          'react/no-unstable-nested-components': 'warn',
          'react/jsx-no-constructed-context-values': 'warn',
          'react/no-array-index-key': 'warn',
          'react/void-dom-elements-no-children': 'error',
          'react/no-children-prop': 'error',
          // acessibilidade (jsx-a11y): o essencial, sem regras de opinião
          'jsx-a11y/alt-text': 'error',
          'jsx-a11y/anchor-has-content': 'error',
          'jsx-a11y/anchor-is-valid': 'warn',
          'jsx-a11y/aria-props': 'error',
          'jsx-a11y/aria-role': 'error',
          'jsx-a11y/aria-unsupported-elements': 'error',
          'jsx-a11y/role-has-required-aria-props': 'error',
          'jsx-a11y/role-supports-aria-props': 'error',
          'jsx-a11y/click-events-have-key-events': 'warn',
          'jsx-a11y/no-static-element-interactions': 'warn',
          'jsx-a11y/label-has-associated-control': 'warn',
          'jsx-a11y/heading-has-content': 'error',
          'jsx-a11y/html-has-lang': 'error',
          'jsx-a11y/iframe-has-title': 'error',
          'jsx-a11y/img-redundant-alt': 'warn',
          'jsx-a11y/no-autofocus': 'warn',
          'jsx-a11y/tabindex-no-positive': 'warn',
        },
      }
    : {},
  // Angular: regras de TypeScript do angular-eslint
  ...(framework === 'Angular' ? angular.configs.tsRecommended.map((c) => ({ ...c, files: ['**/*.ts'] })) : []),
  // Backend Node (Nest/Express): console é o log do servidor; classes de módulo vazias com decorator são normais
  runtime === 'node'
    ? {
        rules: {
          'no-console': 'off',
          '@typescript-eslint/no-extraneous-class': 'off',
        },
      }
    : {},
  // Regras que precisam de tipos: só quando há tsconfig.json
  hasTsconfig
    ? {
        files: ['**/*.{ts,tsx,mts,cts}'],
        // allowDefaultProject: arquivos de config na raiz (vite.config.ts, eslint.config.js...) ficam fora do
        // tsconfig do app; sem isso o ESLint dá "parsing error" neles
        languageOptions: { parserOptions: { projectService: { allowDefaultProject: ['*.js', '*.mjs', '*.cjs', '*.ts', '*.mts', '*.cts'] }, tsconfigRootDir: root } },
        rules: {
          '@typescript-eslint/no-floating-promises': 'error',
          '@typescript-eslint/no-misused-promises': 'error',
          '@typescript-eslint/await-thenable': 'error',
          '@typescript-eslint/no-unnecessary-condition': 'warn',
          '@typescript-eslint/switch-exhaustiveness-check': 'warn',
          // estritas (strict-type-checked), escolhidas pelo impacto em estabilidade
          '@typescript-eslint/return-await': ['error', 'error-handling-correctness-only'],
          '@typescript-eslint/only-throw-error': 'error',
          '@typescript-eslint/prefer-promise-reject-errors': 'error',
          '@typescript-eslint/no-base-to-string': 'warn',
          '@typescript-eslint/restrict-template-expressions': ['warn', { allowNumber: true, allowBoolean: true }],
          '@typescript-eslint/no-unnecessary-type-assertion': 'warn',
          '@typescript-eslint/use-unknown-in-catch-callback-variable': 'warn',
          // "any" vazando: onde o TypeScript deixa de proteger
          '@typescript-eslint/no-unsafe-assignment': 'warn',
          '@typescript-eslint/no-unsafe-member-access': 'warn',
          '@typescript-eslint/no-unsafe-call': 'warn',
          '@typescript-eslint/no-unsafe-return': 'warn',
          '@typescript-eslint/no-unsafe-argument': 'warn',
        },
      }
    : {},
  { files: NODE_FILES, languageOptions: { globals: { ...globals.node, ...globals.commonjs } } },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  { files: TEST_FILES, languageOptions: { globals: { ...globals.jest, ...globals.vitest, ...globals.mocha } } },
  { files: SERVICE_WORKER_FILES, languageOptions: { globals: { ...globals.serviceworker, workbox: 'readonly' } } },
  // arquivos de configuração (vite.config.ts, *.config.js): regras de "any vazando" só geram ruído
  {
    files: ['**/*.config.{js,mjs,cjs,ts,mts,cts}'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
);
