import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

export default tseslint.config(
  // `src/main/selfimpulse/roi/**` is a vendored runtime pinned to LF (see
  // .gitattributes); it carries hundreds of pre-existing style/correctness
  // findings, so it stays excluded from the first-party linter.
  { ignores: ['out/**', 'release/**', 'node_modules/**', 'resources/**', 'web/**', 'src/main/selfimpulse/roi/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-undef': 'off',
      'no-control-regex': 'off',
      'no-useless-escape': 'warn',
      'no-useless-assignment': 'warn',
    },
  },
  {
    // Vendored component catalog (selfimpulse-ui, see src/renderer/src/selfimpulse-ui).
    // Its public prop interfaces are deliberate `interface X extends Y {}`
    // aliases that keep a stable exported name while the base part type
    // evolves; the catalog also carries two generic declaration-merge
    // interfaces for vitest matcher augmentation that must be empty.
    // Only this style rule is relaxed for the subtree - every other rule,
    // including hooks linting, stays on.
    files: ['src/renderer/src/selfimpulse-ui/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-empty-object-type': 'off',
    },
  },
  {
    // CO-THINK is first-party and must be linted. The imported runtime predates
    // the current ruleset; keep every rule on and report its pre-existing hits
    // as warnings so the subtree is covered without breaking `npm run lint`.
    files: ['src/main/cothink/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-case-declarations': 'warn',
      'no-dupe-else-if': 'warn',
      '@typescript-eslint/prefer-as-const': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
      'prefer-const': 'warn',
      '@typescript-eslint/no-this-alias': 'warn',
      'preserve-caught-error': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
    },
  },
  {
    files: ['**/*.cjs'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    // Real React hooks linting for the renderer. This used to register
    // no-op stub rules (green lint regardless of hooks violations) plus a
    // ban-ts-comment exemption for UI suites that no longer exist —
    // the renderer currently carries ZERO @ts-* suppressions, so the
    // exemption protected nothing. rules-of-hooks is an error;
    // exhaustive-deps warns (missing deps are usually latent stale-closure
    // bugs, occasionally intentional one-shot effects).
    files: ['src/renderer/src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
)