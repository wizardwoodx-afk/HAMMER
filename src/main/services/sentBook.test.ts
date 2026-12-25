import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createSentBook } from './sentBook'

const place = () => join(mkdtempSync(join(tmpdir(), 'sent-')), 'desk', 'sent.json')

describe('the sent book', () => {
  it('remembers across restarts and forgets after ninety days', async () => {
    const file = place()
    const book = createSentBook(file)
    book.add('old', 1)
    book.add('new', 100 * 24 * 3_600_000)
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ new: 100 * 24 * 3_600_000 }))
    expect(createSentBook(file).last('new')).not.toBeNull()
    expect(createSentBook(file).last('old')).toBeNull()
  })
  it('starts again when the file is damaged', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sent-')), 'sent.json')
    writeFileSync(file, '{')
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(createSentBook(file).last('x')).toBeNull()
  })
})
