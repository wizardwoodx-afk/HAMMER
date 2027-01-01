import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { Attachment } from './attachment'

describe('Attachment', (): void => {
  test('renders name and formatted size', (): void => {
    render(<Attachment name="trace-analysis.ts" size={18234} />)
    expect(screen.getByText('trace-analysis.ts')).toBeDefined()
    expect(screen.getByText(/18\.2/)).toBeDefined()
  })

  test('infers the glyph from the extension', (): void => {
    const { rerender } = render(<Attachment name="poster.png" />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-kind', 'image')
    rerender(<Attachment name="main.tsx" />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-kind', 'code')
    rerender(<Attachment name="budget.csv" />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-kind', 'data')
    rerender(<Attachment name="notes.txt" />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-kind', 'document')
  })

  test('forced kind overrides inference', (): void => {
    render(<Attachment name="payload.bin" kind="data" />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-kind', 'data')
  })

  test('uploading state exposes the percentage', (): void => {
    render(<Attachment name="model-weights.bin" size={8_400_000} progress={0.42} />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-state', 'uploading')
    expect(screen.getByText('42%')).toBeDefined()
    const rail = screen.getByTestId('attachment-progress')
    expect(rail.style.width).toBe('42%')
  })

  test('completed progress reads as done', (): void => {
    render(<Attachment name="weights.bin" progress={1} />)
    expect(screen.getByTestId('attachment')).toHaveAttribute('data-state', 'complete')
  })

  test('remove button reports intent', async (): Promise<void> => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(<Attachment name="scratch.md" onRemove={onRemove} />)
    await user.click(screen.getByTestId('attachment-remove'))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})
