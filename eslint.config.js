import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'coverage', '.local'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['tests/e2e/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', Buffer: 'readonly', console: 'readonly', document: 'readonly', window: 'readonly', localStorage: 'readonly' } },
  },
  {
    files: ['src/**/*.ts', 'tests/**/*.ts', 'experiments/**/*.ts'],
    languageOptions: { globals: { window: 'readonly', document: 'readonly', localStorage: 'readonly', fetch: 'readonly' } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
      eqeqeq: 'error',
    },
  },
);
