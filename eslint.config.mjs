import tseslint from 'typescript-eslint';
import scalengi from './scripts/eslint/no-literal-ui-text.mjs';
export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/dist-core/**', '**/dist-full/**', '**/target/**', '.tools/**', 'reports/**', 'docs/**'] },
  ...tseslint.configs.recommended,
  { files: ['**/*.{ts,tsx}'], rules: { '@typescript-eslint/no-explicit-any': 'error', '@typescript-eslint/consistent-type-imports': 'error' } },
  // ADR 0033: visible interface text comes from the fr/en/es catalogs. Allowed: brand, formats, units.
  {
    files: ['apps/web/src/**/*.tsx', 'services/extensions/*/web/src/**/*.tsx'],
    plugins: { scalengi },
    rules: { 'scalengi/no-literal-ui-text': ['error', { allow: ['Scalengi', 'BPMN', 'PNG', 'SVG', 'YAML', 'JSON', 'CSV', 'px'] }] },
  },
);
