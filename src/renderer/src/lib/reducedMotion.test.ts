import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function collectFiles(root: string, extension: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    
    if (entry.isDirectory()) found.push(...collectFiles(path, extension))
    else if (entry.name.endsWith(extension)) found.push(path)
  }
  return found
}

describe('motion contract', () => {
  const css = readFileSync('src/renderer/src/app/globals.css', 'utf8')

  it('kills decorative CSS motion in reduced mode', () => {
    const rule = css.indexOf("html[data-motion-mode='reduced'] *,")
    expect(rule).toBeGreaterThan(-1)
    const block = css.slice(rule, css.indexOf('}', rule))
    expect(block).toContain('animation-duration: 0.01ms !important')
    expect(block).toContain('animation-iteration-count: 1 !important')
    expect(block).toContain('transition-duration: 0.01ms !important')
    expect(block).toContain('scroll-behavior: auto !important')
  })

  it('lets essential motion opt back in through a declared duration', () => {
    /* The live word is the one working-state motion that stays alive under
       reduced motion, as a plain breathe rather than a sweep. */
    const comment = css.indexOf("html[data-motion-mode='reduced'] .shine-text")
    expect(comment).toBeGreaterThan(-1)
    const block = css.slice(comment, css.indexOf('}', comment))
    expect(block).toMatch(/animation:\s*shine-breathe\s+\S+\s+\S+\s+infinite\s*!important/)
    expect(block).toContain('background: none')
  })

  it('keeps the working-state loader moving for reduced-motion readers', () => {
    /* A frozen loader says nothing: the breathing word and the house ring
       loaders are how the app says work is in flight. The decorative
       loader line and caret are still switched off. */
    const rule = css.slice(
      css.indexOf("html[data-motion-mode='reduced'] .shine-text"),
      css.indexOf('}', css.indexOf("html[data-motion-mode='reduced'] .shine-text"))
    )
    expect(rule).toContain('infinite')
    const off = css.indexOf("html[data-motion-mode='reduced'] .loader-line")
    expect(off).toBeGreaterThan(-1)
    const offBlock = css.slice(off, css.indexOf('}', off))
    expect(offBlock).toContain('animation: none')
  })

  it('keeps the machine out of the app own motion consumers', () => {
    /* motion/react's useReducedMotion reads the operating system directly and
     * would freeze the interface on a machine that says "reduce", against the
     * setting the person actually chose. Importing the app-aware wrapper
     * (selfimpulse/ui/lib/reduced-motion, app/lib/use-app-reduced-motion) is
     * the contract; importing the library hook is the violation. */
    // selfimpulse-ui families keep their own hook import;
    // product code must use the app-aware wrapper.
    const files = collectFiles('src/renderer/src', '.tsx').filter(
      (file) => !file.replace(/\\/g, '/').includes('/selfimpulse-ui/')
    )
    const offenders = files.filter((file) =>
      /import\s*\{[^}]*\buseReducedMotion\b[^}]*\}\s*from\s*['"](motion\/react|framer-motion)['"]/.test(
        readFileSync(file, 'utf8')
      )
    )
    expect(offenders).toEqual([])
  })
})
