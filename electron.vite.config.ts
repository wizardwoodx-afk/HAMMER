import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { execSync } from 'node:child_process'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'

/* The bundler loads this file through the folder's real path. Make the
   working directory match it, or the aliases below point at a second
   spelling of the same files whenever the folder is opened with another
   letter case (`D:\SELFIMPULSE` for `D:\selfimpulse`): every aliased module
   then gets a second identity and the renderer ships two copies of React,
   which fails on the first hook. */
const onDisk = realpathSync.native(process.cwd())
if (onDisk !== process.cwd()) process.chdir(onDisk)

const shared = resolve('src/shared')
const engine = resolve('src/main/selfimpulse/engine')
const oma = resolve('src/main/selfimpulse/engine/oma')
const coworkos = resolve('src/main/selfimpulse/engine/coworkos')
const gateway = resolve('src/main/backend/gateway')

/**
 * Provenance, injected at bundle time so a running build can say which commit
 * it came from. Absent in dev and in tests, where the identity module falls
 * back instead of throwing.
 */
function provenance(): Record<string, string> {
  let commit = ''
  try {
    commit = execSync('git rev-parse HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    /* Not a git checkout — provenance is best effort. */
  }
  return {
    __SI_COMMIT__: JSON.stringify(commit),
    __SI_BUILT__: JSON.stringify(new Date().toISOString())
  }
}

/**
 * The shipped CSP forbids inline scripts and outbound sockets. Two things
 * only the dev server needs are relaxed here, and only for `serve`:
 *
 *   - `@vitejs/plugin-react` injects an inline react-refresh preamble into
 *     the dev server's HTML, which `script-src 'self'` would block.
 *   - Vite's HMR client opens a WebSocket back to the dev server, which
 *     `connect-src 'self' selfimpulse-file:` (the production policy) would block.
 *
 * `apply: 'serve'` keeps this out of the production build entirely — the
 * packaged app keeps the strict policy that `src/renderer/index.html`
 * declares.
 */
function devCsp(): Plugin {
  return {
    name: 'selfimpulse-dev-csp',
    apply: 'serve',
    transformIndexHtml(html: string): string {
      return html
        .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        .replace(
          "connect-src 'self' selfimpulse-file:",
          "connect-src 'self' selfimpulse-file: ws://localhost:* ws://127.0.0.1:*"
        )
    }
  }
}

/**
 * `SI_BUILD_ONLY` splits the production build into two processes.
 *
 * The graph runtime and the renderer bundle are both large, and this machine's
 * commit limit is reached when rollup/rolldown holds all three targets at once.
 * Splitting is a build detail, not a product difference: the dev server still
 * runs every target in one process.
 */
const only = process.env.SI_BUILD_ONLY

export default defineConfig({
  ...(only === 'renderer'
    ? {}
    : {
        main: {
          define: provenance(),
          resolve: {
            alias: {
              '@shared': shared,
              '@engine': engine,
              '@oma': oma,
              '@coworkos': coworkos,
              '@gateway': gateway,
              // The agent-core keeps its public name in source imports; it
              // lives at the agent-runtime tree.
              '@co-think/agent-core': resolve('src/main/cothink/agent-runtime/src/index.ts'),
              '@co-think': resolve('src/main/cothink')
            }
          },
          // The graph runtime is one large circular module
          // graph. Rolldown's minifier recurses hard enough to overflow the
          // default thread stack on Windows; the unminified main bundle is a
          // few hundred KB larger and needs no minification inside Electron.
          // Native modules must stay outside the bundle so their shipped
          // prebuilt binaries are found at runtime, resolved from their own
          // package directory under node_modules (not relative to out/).
          //   - node-pty: shipped prebuilt binaries.
          //   - better-sqlite3: transitive (not a listed dependency), so the
          //     dep-externals plugin does not externalize it; bundled, its
          //     native binding resolves to out/build/Release/*.node and the
          //     personal engine fails to boot with MODULE_NOT_FOUND.
          build: { minify: true, rollupOptions: { external: ['node-pty', 'better-sqlite3'] } }
        },
        preload: {
          define: provenance(),
          resolve: {
            alias: {
              '@shared': shared,
              '@co-think': resolve('src/main/cothink')
            }
          },
          // A sandboxed preload cannot require an arbitrary node_modules package.
          // The sandboxed preload cannot resolve a bare zod require. Bundle the
          // compatibility API used by the personal-engine contracts into the bridge.
          plugins: [externalizeDepsPlugin({ exclude: ['zod'] })]
        }
      }),
  ...(only === 'main'
    ? {}
    : {
        renderer: {
          define: provenance(),
          root: 'src/renderer',
          resolve: {
            alias: [
              { find: '@/', replacement: resolve('src/renderer/src/app') + '/' },
              { find: '@shared', replacement: shared },
              { find: '@renderer', replacement: resolve('src/renderer/src') },
              // The personal mode imports runtime values from the contracts
              // package (pure TypeScript, no Node built-ins).
              { find: '@co-think', replacement: resolve('src/main/cothink') },
              { find: '@selfimpulse/llm-catalog', replacement: resolve('packages/llm-catalog/src/index.ts') }
            ]
          },
          plugins: [react(), tailwindcss(), devCsp()]
        }
      })
})
