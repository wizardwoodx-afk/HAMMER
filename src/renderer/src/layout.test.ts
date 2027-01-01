/**
 * B015 — container widths must not force horizontal overflow.
 *
 * The defect was fixed-width panels (`w-[560px]`, `w-[390px]`, `w-[258px]`)
 * that cannot shrink. At 1024 px the task panel left the main column too
 * narrow, and a fixed sidebar could not give the width back. Every container
 * wider than 240 px now uses a clamp/min/max expression; small fixed sizes
 * (icons, bars, decorative art) are deliberately out of scope.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8')

function tsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    
    if (entry.isDirectory()) out.push(...tsxFiles(path))
    else if (/\.tsx$/.test(entry.name)) out.push(path)
  }
  return out
}

describe('fixed-width containers (B015)', () => {
  it('has no unclamped fixed width of 240 px or more', () => {
    const re = /(?<![\w-])w-\[(\d+(?:\.\d+)?)px\](?!\s+max-w-)/g
    // selfimpulse-ui families keep their own layout;
    // product code must stay clampable.
    const files = tsxFiles(join(process.cwd(), 'src/renderer/src')).filter(
      (file) => !file.replace(/\\/g, '/').includes('/selfimpulse-ui/'),
    )
    for (const file of files) {
      const matches = [...read(file).matchAll(re)].filter(
        (match) => Number.parseFloat(match[1] ?? '0') >= 240,
      )
      expect(matches, `${file} has a fixed container width`).toEqual([])
    }
  })
})