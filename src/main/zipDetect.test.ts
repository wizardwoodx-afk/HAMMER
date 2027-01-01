import { describe, expect, it } from 'vitest'
import { detectTextShape } from './zipDetect'

describe('activated merged text-shape detector', () => {
  it('detects a comma-separated table with a header row', () => {
    const shape = detectTextShape('name,age,city\nAda,37,London\nBob,41,Paris')
    expect(shape.delimiter).toBe(',')
    expect(shape.isHeader).toBe(true)
    expect(shape.columns.slice(0, 3)).toEqual(['name', 'age', 'city'])
  })

  it('detects a semicolon table despite commas inside values', () => {
    const shape = detectTextShape('name;note;city\nAda;"likes, tea";London\nBob;"hates, coffee";Paris')
    expect(shape.delimiter).toBe(';')
    expect(shape.columns.length).toBeGreaterThanOrEqual(3)
  })

  it('does not eat a numeric first row as a header', () => {
    const shape = detectTextShape('1,2,3\n4,5,6\n7,8,9')
    expect(shape.delimiter).toBe(',')
    expect(shape.isHeader).toBe(false)
  })

  it('keeps quoted delimiters inside one field', () => {
    const shape = detectTextShape('name,note\nAda,"likes, tea"\nBob,"hates, coffee"')
    expect(shape.isHeader).toBe(true)
    expect(shape.columns).toEqual(['name', 'note'])
  })

  it('reads records separated by lone carriage returns', () => {
    const shape = detectTextShape('name,age\rAda,37\rBob,41')
    expect(shape.isHeader).toBe(true)
    expect(shape.columns).toEqual(['name', 'age'])
  })

  it('handles empty input without throwing', () => {
    expect(() => detectTextShape('')).not.toThrow()
    expect(() => detectTextShape(undefined as unknown as string)).not.toThrow()
  })
})
