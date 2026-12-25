/**
 * File classifier: every source file must be reachable from an entry point, be a
 * test, or carry a written reason for existing outside the graph.
 *
 * This is the check that keeps a codebase from quietly becoming an archive. A
 * module that nothing imports is either a mistake (delete it) or a deliberate
 * exception (record it below). There is no third state.
 *
 *   node scripts/file-classifier.mjs            # report + fail on unexplained
 *   node scripts/file-classifier.mjs --json     # machine-readable report
 *
 * Exit codes: 0 when every file is classified, 1 when an unexplained file is
 * found. Wired into `npm run verify:files`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import * as nodePath from 'node:path'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_DIRS = ['src/main', 'src/preload', 'src/renderer/src', 'src/shared']
const ENTRIES = [
  'src/main/index.ts',
  'src/preload/index.ts',
  // The renderer ships the app shell; the legacy selfimpulse entry moved to
  // archive/dead-code-2026-12-08/renderer-legacy/ on 2026-12-08. A stale entry
  // that silently matches nothing is worse than none, so only the live
  // renderer entry is listed.
  'src/renderer/src/app/main.tsx'
]

/**
 * Files that are genuinely outside the user-facing import graph and are kept on
 * purpose. Each entry names the reason; "it might be useful" is not one.
 */
const EXEMPT = new Map([
  ['src/main/backend/api/testClient.ts', 'test-only HTTP client used by backend/api/server.test.ts'],
  ['src/main/services/activeself/index.ts', 'activeself public surface; imported by its own suite, engine used by proactiveService'],
  ['src/main/services/chat/chatService.ts', 'persistent chat service; standalone seam consumed through its barrel and its own suite'],
  ['src/main/services/chat/sse.ts', 'chat frame protocol; standalone seam consumed through its barrel and its own suite'],
  ['src/main/services/chat/index.ts', 'chat public surface; consumed by the chat transport seam and its own suite'],
  ['src/main/company/index.ts', 'company control-plane production barrel: its singleton is wired into the CO-WORK runtime by the next integration slice; behaviour is covered through company.test.ts'],
  ['src/main/evals/index.ts', 'evals public barrel: the harness is consumed through it once its IPC/tool door is wired; behaviour is covered through its sibling *.test.ts suites'],
  ['src/main/embodied/index.ts', 'embodied voice/screen loop public surface: standalone tested library awaiting the actuator wiring slice; behaviour covered through its 8 sibling suites'],
  ['src/main/security/injectionShield/index.ts', 'prompt-injection firewall public surface: standalone tested library awaiting dispatch-seam wiring; behaviour covered through its 4 sibling suites'],
  ['src/main/security/webSafety/index.ts', 'web safety public surface (URL gate, fill tickets, redaction planner): standalone tested library awaiting navigation/vault wiring; behaviour covered through its 4 sibling suites'],
  ['src/main/services/commerceGate/index.ts', 'commerce gate public surface: ordered checkout gate + receipt ledger, standalone with injected ports; behaviour covered through its 9 sibling suites'],
  ['src/main/services/pingPolicy/index.ts', 'attention policy public surface: advisory learning layer for the proactive loop, consumed once the loop integration slice lands; covered by its sibling suites'],
  ['src/main/services/syncJournal/index.ts', 'sync journal public surface: cross-device state journal with injected transport, standalone; covered by its sibling suites'],
  ['src/main/selfimpulse/engine/coworkDomain.ts', 'cowork domain types + pure call/task transition helpers landed ahead of their consumers (zero importers today); kept as the canonical vocabulary for the engine seam, typechecked with the main program'],
  // (removed: dead engine modules that were whitelisted with a non-reason; deleted 2026-11-18)
])

/**
 * First-party trees whose internal module graph is not fully reachable from the
 * app's entry points by design (optional subsystems and public barrels). These
 * are ordinary source, not archived external code.
 */
const FIRST_PARTY_PREFIXES = [
  [
    'src/main/coworkEngine/engine/',
    'first-party Co-Work engine source tree (optional subsystems / public barrels)'
  ],
  // CO-THINK keeps its full public barrels and optional subsystems; the native
  // seam packages (router, agent-turn) are wired into main/index.ts separately.
  [
    'src/main/cothink/',
    'first-party CO-THINK source tree and seam packages (optional subsystems / public barrels)'
  ],
  // The renderer migration between the two shells ended 2026-12-08: the legacy
  // selfimpulse tree moved to the archive and its prefix exemption went with it.
  // The three files that stayed behind (RootErrorBoundary, GateIcons, HugeIcons)
  // are reachable from the live entry/icons contract and need no exemption.
  // app stays exempt while its graph is still being wired: components land
  // before their routes exist.
  [
    'src/renderer/src/app/',
    'new renderer under active construction; components land before their routes are wired'
  ],
  // Bundled component catalog (selfimpulse-ui 1.0.0, 2026-12-23): a
  // self-contained library subtree with its own tests, public barrels and
  // setup files. Screens are not migrated yet, so its graph is not reachable
  // from the renderer entry by design; its own suites are the consumers.
  [
    'src/renderer/src/selfimpulse-ui/',
    'bundled component catalog (selfimpulse-ui); self-contained, screens migrate onto it later'
  ],
  // Enterprise platform imported whole (2026-12-17): orchestrator, security
  // core, 42 connectors, protocols, proactive engine, tests and docs. Its
  // public surface is the platform barrel; subsystems are wired in later.
  [
    'src/main/enterprise/',
    'first-party enterprise agents platform (imported tree: connectors, agents, security core, public barrels)'
  ],
  // The coworkers registry tree and its fleet templates.
  ['src/main/coworkers/', 'first-party coworkers registry tree (org chart, fleet templates, ports)'],
  // Information-security core (public barrels).
  ['src/main/ciphercore/', 'first-party ciphercore information-security tree (public barrels)'],
  // The RSIRALS four-loop engine (L1-L4, safety, agent, infra, cli) is a
  // first-party subsystem integrated whole; its public barrels and optional
  // loops are wired into the app over time.
  ['src/main/selfimpulse/rsirals/', 'first-party RSIRALS engine source tree (public barrels / optional loops)'],
  // Shared EDAO/RSIRALS planes. The wired
  // slices (trigger condition DSL, injection scanning, trust gate, lifecycle)
  // are reached directly from main/tests; their namespace barrels and optional
  // rule-pack/evolution/trust subsystems are not part of the renderer graph.
  [
    'src/shared/edao/',
    'first-party EDAO orchestration planes (public namespace barrels / optional rule packs)'
  ],
  [
    'src/shared/rsirals/',
    'first-party shared RSIRALS planes (public namespace barrels / optional evolution and trust subsystems)'
  ],
  // FinOps and governance helpers consumed through their barrels.
  ['src/main/finops/', 'first-party FinOps service; consumed through its barrel'],
  ['src/main/security/index.ts', 'security public barrel re-exporting its sibling modules'],
  ['src/main/security/redaction.ts', 'first-party redaction helper consumed through the security barrel'],
  ['src/main/security/ssrf.ts', 'first-party SSRF guard consumed through the security barrel'],
  ['src/main/tools/enterprise.ts', 'enterprise tool-name set imported by coworkers fleet templates'],
  ['src/shared/company/contracts.ts', 'company shared contracts consumed by the company module and its suite']
]

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(toKey(path))
  }
}

/**
 * The renderer/main aliases from electron.vite.config.ts + tsconfig paths.
 * Longest/most specific first: a bare prefix also matches its own subpaths.
 * Without this, every file imported through an alias looked unreachable.
 * The `@si/*` and `@selfimpulse/manifest-schema` mappings are gone: their
 * targets moved to archive/dead-code-2026-12-08 on 2026-12-08 and no file in
 * the remaining source imports those specifiers.
 */
const ALIASES = [
  [/^@\//, 'src/renderer/src/app/'],
  [/^@shared\//, 'src/shared/'],
  [/^@renderer\//, 'src/renderer/src/'],
  [/^@main\//, 'src/main/'],
  [/^@co-think\//, 'src/main/cothink/']
]

/** Canonical lookup key: forward-slash absolute path, identical on Windows and POSIX. */
export function toKey(path) {
  return path.replace(/\\/g, '/')
}

function stripExt(path) {
  return path.replace(/\.(ts|tsx)$/, '')
}

/**
 * Resolve an import specifier to an absolute path (without extension probing).
 * `pathApi` is injectable so POSIX and Windows resolution can be exercised on
 * either host; production calls use the native node:path implementation.
 */
export function resolveImportTarget(
  spec,
  { fromFile, rootDir, aliases = ALIASES, pathApi = nodePath }
) {
  if (spec.startsWith('.')) {
    // Relative imports resolve against the importing file's directory. Unlike
    // the old `file:///` string concatenation, pathApi.resolve normalizes `..`
    // and never turns a POSIX `/home/...` path into `file:////home/...`.
    return pathApi.resolve(pathApi.dirname(fromFile), spec)
  }
  for (const [pattern, replacement] of aliases) {
    if (!pattern.test(spec)) continue
    return pathApi.resolve(rootDir, spec.replace(pattern, replacement))
  }
  return null
}

/**
 * Extension/index candidates for an absolute target, compared as extensionless
 * lookup keys. A literal `.ts`/`.tsx` target collapses to the same key, and an
 * ESM-style `.js` specifier also probes the TypeScript source beside it.
 */
export function candidateKeysFor(target) {
  const key = toKey(target)
  const keys = [
    key,
    `${key}.ts`,
    `${key}.tsx`,
    `${key}/index.ts`,
    `${key}/index.tsx`,
    // @co-think/<pkg> is a package: its public barrel lives under src/
    `${key}/src/index.ts`
  ]
  if (key.endsWith('.js')) {
    // ESM-style specifiers (`./types.js`) name the compiled file, but the
    // repository ships the TypeScript source beside it.
    const stem = key.slice(0, -3)
    keys.push(`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`)
  }
  return keys.map(stripExt)
}

/** Find the first existing file for a specifier using a stem -> file map. */
export function resolveImportFile(spec, { byStem, ...options }) {
  const target = resolveImportTarget(spec, options)
  if (!target) return null
  for (const key of candidateKeysFor(target)) {
    const hit = byStem.get(key)
    if (hit) return hit
  }
  return null
}

function main() {
  const files = []
  for (const dir of SCAN_DIRS) walk(join(root, dir), files)

  const byStem = new Map(files.map((file) => [stripExt(file), file]))
  const IMPORT_RE =
    /(?:import\s[^'"]*?|export\s[^'"]*?from\s|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g

  const edges = new Map(files.map((file) => [file, new Set()]))
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(IMPORT_RE)) {
      const spec = match[1]
      const hit = resolveImportFile(spec, { fromFile: file, rootDir: root, byStem })
      if (hit && hit !== file) edges.get(file).add(hit)
    }
  }

  const seen = new Set()
  const queue = ENTRIES.map((entry) => toKey(resolve(root, entry))).filter((entry) =>
    files.includes(entry)
  )
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const next of edges.get(file) ?? []) if (!seen.has(next)) queue.push(next)
  }

  /**
   * Test files are roots too. A helper imported only by a suite is not an archive:
   * deleting it would break the suite, and exempting it one by one would turn the
   * report into a list of exceptions. It gets its own explained bucket instead, so
   * the ratchet still fails on anything nothing references at all.
   */
  const seenFromTests = new Set()
  const testQueue = files.filter((file) => /\.test\.(ts|tsx)$/.test(file))
  while (testQueue.length) {
    const file = testQueue.pop()
    if (seenFromTests.has(file)) continue
    seenFromTests.add(file)
    for (const next of edges.get(file) ?? []) if (!seenFromTests.has(next)) testQueue.push(next)
  }

  const isTest = (file) => /\.test\.(ts|tsx)$/.test(file)
  const report = { entry: [], reachable: [], test: [], testSupport: [], exempt: [], unexplained: [] }

  for (const file of files.map((entry) => relative(root, entry).replace(/\\/g, '/'))) {
    const absolute = toKey(resolve(root, file))
    if (seen.has(absolute)) report.entry.push(file)
    else if (isTest(file)) report.test.push(file)
    else if (seenFromTests.has(absolute)) report.testSupport.push(file)
    else if (EXEMPT.has(file)) report.exempt.push(file)
    else if (FIRST_PARTY_PREFIXES.some(([prefix]) => file.startsWith(prefix)))
      report.exempt.push(file)
    else report.unexplained.push(file)
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`files: ${files.length}`)
    console.log(`  reachable from entry points: ${report.entry.length}`)
    console.log(`  tests:                       ${report.test.length}`)
    console.log(`  test support:                ${report.testSupport.length}`)
    console.log(`  exempt with a reason:        ${report.exempt.length}`)
    console.log(`  unexplained:                 ${report.unexplained.length}`)
  }

  if (report.unexplained.length > 0) {
    console.error('\nUnexplained source files (delete them or add a reason to EXEMPT):')
    for (const file of report.unexplained) console.error(`  ${file}`)
    process.exitCode = 1
  }
}

const isMain =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isMain) main()
