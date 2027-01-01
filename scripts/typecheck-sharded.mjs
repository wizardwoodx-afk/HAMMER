/**
 * Sharded typecheck for the main process.
 *
 * The first-party cothink tree alone is >10,000 files. A single `tsc -p` over
 * the whole main program needs more heap than this host can back, so the check
 * is split by top-level area, each in its own Node process with a bounded heap.
 * The web side is small enough to check with its own tsconfig in one pass.
 *
 * The compiler is the TypeScript 7 native preview (tsgo). Classic tsc needs
 * more than the ~2 GB of commit headroom this host has for the wide shards;
 * tsgo checks the same program inside a hard GOMEMLIMIT. Its configs
 * (`tsconfig.tsgo.json`, `tsconfig.tsgo-web.json`) are the tsconfig.node/web
 * option sets with `baseUrl` dropped and `paths` made relative, which TS 7
 * requires.
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readdirSync, writeFileSync, rmSync } from 'node:fs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const tsgo = join(root, 'node_modules', '@typescript', 'native-preview', 'bin', 'tsgo')
// Each shard runs in its own process under a hard Go memory limit. Commit
// headroom on this host is tight (~2 GB); override via SI_TSGO_MEMLIMIT.
const memLimit = process.env.SI_TSGO_MEMLIMIT ?? '1800MiB'

let failed = false
function run(project, label) {
  const r = spawnSync(process.execPath, [tsgo, '-p', project], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, GOMEMLIMIT: memLimit, GOGC: process.env.SI_TSGO_GOGC ?? '50' }
  })
  if (r.status !== 0) { console.error('FAILED: ' + label); failed = true }
}
function runConfig(cfg, label) {
  const p = join(root, '.typecheck-' + label + '.json')
  writeFileSync(p, JSON.stringify(cfg, null, 2))
  run(p, label)
  rmSync(p, { force: true })
}

// Split directories into bands of roughly equal .ts file count so no shard
// exceeds what fits in the heap. Fewer files per shard = lower peak commit.
function bandByCount(dirs, base, maxFilesPerBand) {
  const counted = dirs.map((d) => ({
    d,
    n: countTs(join(root, base, d))
  }))
  const bands = []
  let current = []
  let currentCount = 0
  for (const entry of counted) {
    if (current.length > 0 && currentCount + entry.n > maxFilesPerBand) {
      bands.push(current)
      current = []
      currentCount = 0
    }
    current.push(entry.d)
    currentCount += entry.n
  }
  if (current.length > 0) bands.push(current)
  return bands
}

function countTs(dir) {
  let n = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) n += countTs(p)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.spec.ts')) n += 1
  }
  return n
}

const cothinkDirs = readdirSync(join(root, 'src/main/cothink'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
const bands = bandByCount(cothinkDirs, 'src/main/cothink', 400)
bands.forEach((band, i) => {
  runConfig({
    extends: './tsconfig.tsgo.json',
    compilerOptions: { noEmit: true },
    include: band.map((d) => `src/main/cothink/${d}/**/*.ts`).concat(['src/shared/**/*.ts', 'src/main/types/**/*.d.ts']),
    exclude: ['src/main/**/test/**', 'src/main/**/*.test.ts', 'src/main/**/*.spec.ts', 'src/shared/**/*.test.ts', 'src/shared/**/*.spec.ts']
  }, 'cothink-' + i)
})

const mainAreaDirs = readdirSync(join(root, 'src/main'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !['cothink', 'selfimpulse', 'types'].includes(entry.name))
  .map((entry) => entry.name)
  .sort()
for (const area of mainAreaDirs) {
  const areaCount = countTs(join(root, 'src/main', area))
  if (areaCount > 300) {
    // Large areas (agent, coworkEngine, ...) band by subdirectory the same way;
    // a single shard over the whole area exceeds the commit headroom.
    const subDirs = readdirSync(join(root, 'src/main', area), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
    const topFiles = readdirSync(join(root, 'src/main', area), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
      .map((entry) => entry.name)
    bandByCount(subDirs, 'src/main/' + area, 300).forEach((band, i) => {
      runConfig({
        extends: './tsconfig.tsgo.json',
        compilerOptions: { noEmit: true },
        include: band.map((d) => `src/main/${area}/${d}/**/*.ts`)
          .concat(i === 0 ? topFiles.map((f) => `src/main/${area}/${f}`) : [])
          .concat(['src/shared/**/*.ts', 'src/main/types/**/*.d.ts']),
        exclude: ['src/main/**/test/**', 'src/main/**/*.test.ts', 'src/main/**/*.spec.ts', 'src/shared/**/*.test.ts', 'src/shared/**/*.spec.ts']
      }, area + '-' + i)
    })
    continue
  }
  runConfig({
    extends: './tsconfig.tsgo.json',
    compilerOptions: { noEmit: true },
    include: [`src/main/${area}/**/*.ts`, 'src/shared/**/*.ts', 'src/main/types/**/*.d.ts'],
    exclude: ['src/main/**/test/**', 'src/main/**/*.test.ts', 'src/main/**/*.spec.ts', 'src/shared/**/*.test.ts', 'src/shared/**/*.spec.ts']
  }, area)
}
runConfig({
  extends: './tsconfig.tsgo.json',
  compilerOptions: { noEmit: true },
  include: ['src/main/selfimpulse/engine/**/*.ts','src/shared/**/*.ts','src/main/types/**/*.d.ts'],
  exclude: ['src/main/**/test/**','src/main/**/*.test.ts','src/main/**/*.spec.ts','src/shared/**/*.test.ts','src/shared/**/*.spec.ts']
}, 'selfimpulse-engine')
runConfig({
  extends: './tsconfig.tsgo.json',
  compilerOptions: { noEmit: true },
  include: ['src/main/selfimpulse/**/*.ts','src/shared/**/*.ts','src/main/types/**/*.d.ts'],
  exclude: ['src/main/**/test/**','src/main/**/*.test.ts','src/main/**/*.spec.ts','src/shared/**/*.test.ts','src/shared/**/*.spec.ts','src/main/selfimpulse/engine/**','src/main/selfimpulse/roi/**']
}, 'selfimpulse')

// Root main files and the preload bridge. These import across areas, so they
// are checked on their own; including them in every area shard would pull the
// whole graph into each one and exhaust memory.
runConfig({
  extends: './tsconfig.tsgo.json',
  compilerOptions: { noEmit: true },
  include: ['src/main/*.ts','src/preload/**/*.ts','src/shared/**/*.ts','src/main/types/**/*.d.ts'],
  exclude: ['src/main/**/test/**','src/main/**/*.test.ts','src/main/**/*.spec.ts','src/shared/**/*.test.ts','src/shared/**/*.spec.ts']
}, 'other')

run('tsconfig.tsgo-web.json', 'web')

if (failed) { console.error('SHARDED TYPECHECK FAILED'); process.exit(1) }
console.log('SHARDED TYPECHECK OK')
