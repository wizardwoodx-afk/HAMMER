import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { Slider } from './slider'

describe('Slider', (): void => {
  test('fires onChange with the value on input events', (): void => {
    const onChange = vi.fn()
    render(<Slider aria-label="Temperature" onChange={onChange} />)
    fireEvent.change(screen.getByTestId('slider-input'), { target: { value: '40' } })
    expect(onChange).toHaveBeenCalledWith(40)
  })

  test('the fill width reflects the value', (): void => {
    render(<Slider value={50} onChange={(): void => undefined} />)
    expect(screen.getByTestId('slider-fill')).toHaveStyle({ width: '50%' })
  })

  test('out-of-range values clamp at the min and max', (): void => {
    const { rerender } = render(<Slider value={150} onChange={(): void => undefined} />)
    expect(screen.getByTestId('slider-fill')).toHaveStyle({ width: '100%' })
    rerender(<Slider value={-20} onChange={(): void => undefined} />)
    expect(screen.getByTestId('slider-fill')).toHaveStyle({ width: '0%' })
  })

  test('step is snapped before reporting', (): void => {
    const onChange = vi.fn()
    render(<Slider min={0} max={100} step={5} onChange={onChange} />)
    fireEvent.change(screen.getByTestId('slider-input'), { target: { value: '7' } })
    expect(onChange).toHaveBeenCalledWith(5)
  })

  test('carries the native range semantics', (): void => {
    render(<Slider min={0} max={100} value={30} aria-label="Budget" />)
    const input = screen.getByTestId('slider-input')
    expect(input).toHaveAttribute('type', 'range')
    expect(input).toHaveAttribute('min', '0')
    expect(input).toHaveAttribute('max', '100')
    expect(input).toHaveAttribute('aria-valuemin', '0')
    expect(input).toHaveAttribute('aria-valuemax', '100')
    expect(input).toHaveAttribute('aria-valuenow', '30')
  })

  test('the value bubble appears on focus and leaves on blur', (): void => {
    render(<Slider value={64} aria-label="Creativity" />)
    const input = screen.getByTestId('slider-input')
    expect(screen.queryByTestId('slider-bubble')).toBeNull()
    fireEvent.focus(input)
    expect(screen.getByTestId('slider-bubble')).toHaveTextContent('64')
    fireEvent.blur(input)
    expect(screen.queryByTestId('slider-bubble')).toBeNull()
  })

  test('invalid recolors the fill and flags aria-invalid', (): void => {
    render(<Slider invalid value={50} aria-label="Weight" />)
    expect(screen.getByTestId('slider-fill')).toHaveClass('bg-status-danger')
    expect(screen.getByTestId('slider-input')).toHaveAttribute('aria-invalid', 'true')
  })
})
