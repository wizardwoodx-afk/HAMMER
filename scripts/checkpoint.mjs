#!/usr/bin/env node
/**
 * Create a verified recovery point for the current working tree.
 *
 * A recovery point is only a recovery point if it can be restored and if its
 * contents are provably the ones that were captured. This script therefore:
 *
 *   1. records HEAD, branch and the full working-tree status;
 *   2. bundles every ref (`git bundle --all`);
 *   3. writes a patch of tracked changes, including staged ones;
 *   4. copies every untracked, non-ignored source file;
 *   5. hashes every file it wrote;
 *   6. re-hashes and compares, and fails if anything differs.
 *
 * It never deletes or overwrites an existing snapshot: a new directory is always
 * created. That rule exists because the previous recovery copy was destroyed by
 * a cleanup that treated it as scratch (audit B004).
 *
 * Usage:
 *   node scripts/checkpoint.mjs [label]
 *   node scripts/checkpoint.mjs --out "D:/selfimpulse/audit/rollback-manual" "before C003"
 */
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
const outIndex = args.indexOf('--out')
const outArg = outIndex >= 0 ? args[outIndex + 1] : undefined
const label = (outArg ? args.filter((_, i) => i !== outIndex && i !== outIndex + 1) : args)
  .join(' ')
  .trim() || 'manual'

function git(...argv) {
  return execFileSync('git', argv, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function sha256(file) {
  return new Promise((res, rej) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => res(hash.digest('hex')))
      .on('error', rej)
  })
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outRoot = outArg
  ? resolve(outArg)
  : resolve(repo, '..', 'audit', `rollback-${stamp}`)
const safeLabel = label.replace(/[^a-z0-9._-]+/gi, '-').slice(0, 60) || 'manual'
const out = outArg ? outRoot : join(outRoot, safeLabel)

if (existsSync(out)) {
  console.error(`Refusing to overwrite an existing recovery point: ${out}`)
  process.exit(2)
}
mkdirSync(out, { recursive: true })

const head = git('rev-parse', 'HEAD').trim()
const branch = git('branch', '--show-current').trim() || '(detached)'
const status = git('status', '--porcelain')

writeFileSync(join(out, 'HEAD.txt'), `${head}\n`)
writeFileSync(join(out, 'branch.txt'), `${branch}\n`)
writeFileSync(join(out, 'git-status.txt'), status)
writeFileSync(join(out, 'label.txt'), `${label}\n`)
writeFileSync(join(out, 'created.txt'), `${new Date().toISOString()}\n`)

console.log(`[checkpoint] repository : ${repo}`)
console.log(`[checkpoint] HEAD       : ${head}`)
console.log(`[checkpoint] branch     : ${branch}`)
console.log(`[checkpoint] dirty      : ${status.split('\n').filter(Boolean).length} path(s)`)

// 1. Every ref, so a future clone can reach the exact history.
const bundle = join(out, 'repo-all.bundle')
execFileSync('git', ['bundle', 'create', bundle, '--all'], { cwd: repo, stdio: 'inherit' })

// 2. Tracked changes, staged and unstaged, against HEAD.
const patch = git('diff', 'HEAD')
writeFileSync(join(out, 'tracked-changes.patch'), patch)

// 3. Untracked, non-ignored files.
const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
  .split('\0')
  .filter(Boolean)
const copied = []
for (const rel of untracked) {
  const source = join(repo, rel)
  try {
    if (!existsSync(source) || !statSync(source).isFile()) continue
    const target = join(out, 'untracked', rel)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target)
    copied.push(rel)
  } catch (error) {
    console.error(`[checkpoint] could not copy ${rel}: ${error.message}`)
  }
}

// 4. Hash everything this script wrote (except the manifest itself).
const manifest = []
async function hashTree(dir, prefix = '') {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await hashTree(full, `${prefix}${entry.name}/`)
    else if (entry.name !== 'SHA256SUMS.txt') {
      manifest.push(`${await sha256(full)}  ${prefix}${entry.name}`)
    }
  }
}
await hashTree(out)
writeFileSync(join(out, 'SHA256SUMS.txt'), `${manifest.sort().join('\n')}\n`)

// 5. Re-hash and compare. A snapshot that cannot prove its own contents is not
//    a recovery point.
let mismatches = 0
for (const line of manifest) {
  const [expected, rel] = line.split('  ')
  const actual = await sha256(join(out, rel))
  if (actual !== expected) {
    mismatches += 1
    console.error(`[checkpoint] HASH MISMATCH: ${rel}`)
  }
}

console.log(`[checkpoint] files      : ${manifest.length} hashed, ${copied.length} untracked copied`)
console.log(`[checkpoint] output     : ${out}`)
if (mismatches > 0) {
  console.error(`[checkpoint] FAILED: ${mismatches} file(s) did not verify`)
  process.exit(1)
}
console.log('[checkpoint] verified: every file re-hashed and matched')