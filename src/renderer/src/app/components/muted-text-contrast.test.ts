/**
 * Muted-text contrast guard (WCAG 1.4.3).
 *
 * `text-muted-foreground` at a reduced opacity composites toward the canvas and
 * drops below the 4.5:1 AA floor for normal text. Measured on the default dark
 * canvas (#0b0b0b) against #999999:
 *   /20 = 1.32:1   /30 = 1.63:1   /40 = 2.02:1   /45 = 2.26:1
 *   /50 = 2.52:1   /55 = 2.81:1   /60 = 3.13:1   /65 = 3.48:1
 *   /70 = 3.86:1   /75 = 4.33:1
 * /80 = 4.78:1 clears AA on the dark canvas but measures 3.69:1 on the light
 * theme, so no opacity step is safe for real text in every theme: the full
 * token is 6.91:1 on dark and 5.74:1 on light.
 *
 * Real text therefore uses the full token and carries hierarchy through size
 * and weight instead. Exempt (WCAG 1.4.3): decorative content marked
 * aria-hidden, and inactive (disabled) controls. Exemption markers are looked
 * for across the surrounding JSX tag rather than only the matching line.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(process.cwd(), 'src/renderer/src')

/** Every reduced-opacity step: none clears 4.5:1 on both themes. */
const SUB_AA = /text-muted-foreground\/(20|30|40|45|50|55|60|65|70|75|80|85|90)(?!\d)/

/** Decoration or inactive-control markers may sit on another line of the tag. */
const EXEMPT = /aria-hidden|(?<![a-z-])disabled(?![a-zA-Z])/
const WINDOW = 5

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [path] : []
  })
}

describe('muted text contrast (WCAG 1.4.3)', () => {
  it('never dims real text below AA with text-muted-foreground opacity steps', () => {
    const violations: string[] = []
    for (const file of walk(ROOT)) {
      const rel = file.slice(ROOT.length + 1).split('\\').join('/')
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (!SUB_AA.test(line)) return
        const tag = lines
          .slice(Math.max(0, index - WINDOW), Math.min(lines.length, index + WINDOW + 1))
          .join('\n')
        if (EXEMPT.test(tag)) return
        violations.push(`${rel}:${index + 1}: ${line.trim()}`)
      })
    }
    expect(violations).toEqual([])
  })
})
