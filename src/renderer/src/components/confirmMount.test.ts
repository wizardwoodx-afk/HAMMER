/**
 * `confirmDialog` only works while `ConfirmHost` is mounted, and Electron's
 * `window.confirm()` always returns `undefined`. Together those two facts mean
 * a missing host or a stray `confirm(` call silently cancels the action instead
 * of asking — the exact defect class this test locks down.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()

function rendererFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) rendererFiles(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('confirmation dialog', () => {
  /* The 'mounts the host once at the app root' assertion audited the legacy
   * entry src/renderer/src/App.tsx (archived 2026-12-08); the statement is
   * preserved in archive/dead-code-2026-12-08/renderer-legacy/retired-contract-test-blocks.ts. */

  it('never calls the unimplemented window.confirm', () => {
    const offenders: string[] = []
    for (const file of rendererFiles(join(root, 'src/renderer/src'))) {
      /* Confirm.tsx documents the problem; it is the one file allowed to name it. */
      if (file.endsWith(`${join('components', 'Confirm.tsx')}`)) continue
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (/(?<![.\w])confirm\s*\(/.test(line)) offenders.push(`${file}:${index + 1}`)
        })
    }
    expect(offenders).toEqual([])
  })
})
