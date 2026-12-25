/**
 * Every source file must be decodable UTF-8 with no UTF-16 mark and no NUL bytes.
 *
 * A Windows shell redirect writes UTF-16LE by default, and the damage is invisible
 * to the gates: `tsc` reads a UTF-16 BOM without complaint, so typecheck returns 0
 * while vite's parser aborts with "File appears to be binary" and each test file
 * that imports the source collects ZERO tests and still reports itself as a single
 * failure. That is how `rsiralsTools.ts` arrived in the tree (ledger F94).
 */
import { readdirSync, readFileSync, openSync, readSync, closeSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOTS = ['src', 'scripts', 'tools']
const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.mts', '.cts', '.css', '.json', '.html', '.yml', '.yaml'
])

function sourceFiles(dir, out = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'out' || entry.name === 'dist') continue
    const full = join(dir, entry.name)

    if (entry.isDirectory()) sourceFiles(full, out)
    else if (SOURCE_EXTENSIONS.has(extname(entry.name)) && !entry.name.endsWith('.bak')) out.push(full)
  }
  return out
}

const BOM_SIGNS = [
  { name: 'UTF-16LE', bytes: [0xff, 0xfe] },
  { name: 'UTF-16BE', bytes: [0xfe, 0xff] }
]
/* A UTF-8 BOM (EF BB BF) is deliberately NOT rejected: 22 files in this tree carry
 * one and every one of them imports, transforms and tests green. Only the UTF-16
 * marks make vite's parser give up, and those are the ones a Windows redirect
 * writes by accident. */

function bomOf(buf) {
  return BOM_SIGNS.find((sign) => sign.bytes.every((byte, i) => buf[i] === byte))
}

/** Read only the leading bytes needed to detect a UTF-16 mark. */
function bomOfFile(file) {
  const fd = openSync(file, 'r')
  const buf = Buffer.alloc(2)
  let read
  try { read = readSync(fd, buf, 0, 2, 0) } finally { closeSync(fd) }
  return read >= 2 ? bomOf(buf) : undefined
}

// The tree is walked once and shared across the checks below. With a large
// first-party source tree, re-walking and fully re-reading every file per
// assertion is needlessly expensive.
const FILES = ROOTS.flatMap((root) => sourceFiles(root))
function walkableFiles() { return FILES }

describe('source encoding contract', () => {
  it('finds the source tree', () => {
    // A guard that scans nothing is worse than no guard: it reports green forever.
    expect(walkableFiles().length).toBeGreaterThan(100)
  })

  it('carries no UTF-16 byte-order mark in any source file', () => {
    const offenders = []
    for (const file of walkableFiles()) {
      const bom = bomOfFile(file)
      if (bom) offenders.push(`${file} (${bom.name})`)
    }
    expect(offenders, `files with a BOM: ${offenders.join(', ')}`).toEqual([])
  }, 600_000)

  it('holds only valid UTF-8 with no NUL bytes', () => {
    const offenders = []
    for (const file of walkableFiles()) {
      const buf = readFileSync(file)
      if (buf.includes(0x00)) {
        offenders.push(`${file} (contains NUL)`)
        continue
      }
      // TextDecoder with fatal:true rejects malformed sequences and lone surrogates.
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buf)
      } catch {
        offenders.push(`${file} (not valid UTF-8)`)
      }
    }
    expect(offenders, `non-UTF-8 files: ${offenders.join(', ')}`).toEqual([])
  }, 60_000)

  it('keeps every source file under the size a text editor can open', () => {
    // Catches a minified or doubled blob committed by accident, not a style rule.
    const huge = walkableFiles()
      .map((file) => ({ file, size: statSync(file).size }))
      .filter(({ size }) => size > 512 * 1024)
      .map(({ file, size }) => `${file} (${size} bytes)`)
    expect(huge, `files over 512 KB: ${huge.join(', ')}`).toEqual([])
  })
})
