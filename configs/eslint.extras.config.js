// Passada extra do Farol para projetos que têm eslint.config próprio:
// só as regras do Farol (+ hooks do React), sem mexer na config do projeto.
import tseslint from 'typescript-eslint';
import farol from './eslint-plugin-farol.js';
import reactHooks from 'eslint-plugin-react-hooks';

const ignore = (process.env.FAROL_IGNORE ?? '').split(',').filter(Boolean);
const framework = process.env.FAROL_FRAMEWORK ?? '';
const isReact = ['React', 'Next.js'].includes(framework);

export default [
  { ignores: ignore },
  {
    files: ['**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'],
    languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
    // a config do projeto pode ter eslint-disable para regras que não existem aqui: não reclamar disso
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: { farol, ...(isReact ? { 'react-hooks': reactHooks } : {}) },
    rules: {
      'farol/json-parse-in-try': 'warn',
      'farol/fetch-needs-timeout': 'warn',
      'farol/no-swallowed-error': 'warn',
      ...(isReact ? {
        'react-hooks/set-state-in-render': 'error',
        'react-hooks/set-state-in-effect': 'warn',
        'react-hooks/purity': 'warn',
        'react-hooks/refs': 'warn',
        'react-hooks/immutability': 'warn',
        'react-hooks/error-boundaries': 'warn',
        'react-hooks/static-components': 'warn',
      } : {}),
    },
  },
];
