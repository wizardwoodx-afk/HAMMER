import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { Avatar, AvatarGroup } from './avatar'

describe('Avatar', (): void => {
  test('derives initials from the name', (): void => {
    const { getByTitle } = render(<Avatar name="Ada Lovelace" />)
    expect(getByTitle('Ada Lovelace').textContent).toContain('AL')
  })

  test('single-part names use the first two letters', (): void => {
    const { getByTitle } = render(<Avatar name="sovereign" />)
    expect(getByTitle('sovereign').textContent).toContain('SO')
  })

  test('explicit initials win over derivation', (): void => {
    const { getByTitle } = render(<Avatar name="Ada Lovelace" initials="SI" />)
    expect(getByTitle('Ada Lovelace').textContent).toContain('SI')
  })

  test('renders the image when provided', (): void => {
    render(<Avatar name="Ada" src="https://example.com/ada.png" />)
    expect(screen.getByTestId('avatar-image')).toHaveAttribute('alt', 'Ada')
  })

  test('same name maps to the same tone (deterministic)', (): void => {
    const first = render(<Avatar name="Ada Lovelace" />)
    const firstMarkup = first.getByTitle('Ada Lovelace').outerHTML
    first.unmount()
    const second = render(<Avatar name="Ada Lovelace" />)
    expect(second.getByTitle('Ada Lovelace').outerHTML).toBe(firstMarkup)
  })
  test('status dot is labeled for assistive tech', (): void => {
    render(<Avatar name="Ada" status="online" />)
    expect(screen.getByTestId('avatar-status')).toHaveAttribute('aria-label', 'Status: online')
  })
})

describe('AvatarGroup', (): void => {
  const members = [
    { name: 'Ada Lovelace' },
    { name: 'Grace Hopper' },
    { name: 'Alan Turing' },
    { name: 'Katherine Johnson' },
    { name: 'Margaret Hamilton' },
    { name: 'Edsger Dijkstra' }
  ]

  test('caps visible members and shows the overflow count', (): void => {
    render(<AvatarGroup members={members} max={4} />)
    expect(screen.getAllByTestId('avatar')).toHaveLength(4)
    expect(screen.getByTestId('avatar-overflow').textContent).toBe('+2')
  })

  test('describes membership count', (): void => {
    render(<AvatarGroup members={members} />)
    expect(screen.getByTestId('avatar-group')).toHaveAttribute('aria-label', '6 members')
  })

  test('no overflow tile when under the cap', (): void => {
    render(<AvatarGroup members={members.slice(0, 3)} max={4} />)
    expect(screen.queryByTestId('avatar-overflow')).toBeNull()
  })
})
