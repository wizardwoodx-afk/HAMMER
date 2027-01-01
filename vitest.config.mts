import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      // UI suites import `bun:test`; this project runs on Vitest.
      { find: /^bun:test$/, replacement: resolve('src/test/bun-test-shim.ts') },
      // streamdown 2.8.1 declares only an `import` condition in its exports
      // map; Vitest's CJS-side resolution then reports "No exports main
      // defined". Point at the ESM entry directly.
      { find: /^streamdown$/, replacement: resolve('node_modules/streamdown/dist/index.js') },
      { find: '@selfimpulse/llm-catalog', replacement: resolve('packages/llm-catalog/src/index.ts') },
      // The ported OS core lives under src/main/os and is imported by its
      // tests through the app's @/ alias.
      { find: '@/main/os', replacement: resolve('src/main/os') + '/' },
      // The renderer's own alias (electron.vite.config.ts maps it to the
      // app root); suites that import app components need it too.
      { find: '@/', replacement: resolve('src/renderer/src/app') + '/' },
      { find: '@shared', replacement: resolve('src/shared') },
      { find: '@renderer', replacement: resolve('src/renderer/src') },
      // @co-think/agent-core is the native Engine API; its first-party source
      // lives under agent-runtime, so the name maps there.
      { find: '@co-think/agent-core', replacement: resolve('src/main/cothink/agent-runtime/src/index.ts') },
      { find: /^@co-think\/(.*)$/, replacement: resolve('src/main/cothink') + '/$1/src/index.ts' }
      // (2026-12-08: the @si/ui, @si/sdk, @si/shared and
      // @selfimpulse/manifest-schema aliases resolved into the legacy
      // src/renderer/src/selfimpulse/ tree, which moved to
      // archive/dead-code-2026-12-08/renderer-legacy/. No suite uses them.)
    ]
  },
  test: {
    // Vitest 5 removed `environmentMatchGlobs`; per-glob environments are now
    // expressed as projects. Renderer suites need DOM globals
    // (window/navigator); main-process suites stay on node.
    projects: [
      {
        extends: true,
        test: {
          name: 'main',
          environment: 'node',
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.mjs'],
          // Every test in the merged trees runs in the product suite. The formerly
          // parked files were repaired (Windows path containment, POSIX
          // outbox paths, platform-mode assertions, one broken relative import).
          exclude: ['src/renderer/**', '**/node_modules/**', '**/dist/**', '**/out/**']
        }
      },
      {
        extends: true,
        test: {
          name: 'renderer',
          environment: 'happy-dom',
          include: ['src/renderer/**/*.test.ts', 'src/renderer/**/*.test.tsx'],
          exclude: ['**/node_modules/**', '**/dist/**', '**/out/**'],
          // The vendored selfimpulse-ui catalog keeps its own setup for matchers,
          // matchMedia and animation teardown; it runs after the shared setup
          // and only adds what the shared one does not provide.
          setupFiles: ['./vitest.setup.mts', './src/renderer/src/selfimpulse-ui/test/setup.ts']
        }
      }
    ],
    testTimeout: 20000,
    pool: 'forks',
    // Measured on this 16-core / 13.8 GB machine over a 40-file renderer
    // subset: 1 worker 244s, 4 workers 79s, 8 workers 60s, 12 workers 66s.
    // Import cost dominates and is per-file, so parallel forks are the only
    // real lever; past 8 the machine is memory-bandwidth bound. One worker
    // made the full suite take over two hours.
    maxWorkers: 8,
    setupFiles: ['./vitest.setup.mts'],
    // Audit F-14: `isolate: false` was evaluated but REJECTED. It cuts ~58s
    // (import drops from ~67% to ~9% of tracked time), but the full suite then
    // fails 33 files / 150 tests with shared-singleton errors (e.g.
    // "Store not initialized") because test files leak module state into one
    // another. Isolation stays ON for deterministic results.
    // Coverage provider + thresholds (audit F-14). Kept opt-in via
    // `npm run test:coverage`; thresholds reflect the measured 2026-11-17
    // baseline (statements 34.95, branches 26.49, functions 33.08, lines
    // 37.06) rounded down to avoid flaky failures.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov', 'json-summary'],
      thresholds: {
        statements: 34,
        branches: 25,
        functions: 32,
        lines: 36
      }
    }
  }
})
