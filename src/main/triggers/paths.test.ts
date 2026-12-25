import { beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({ root: '' }))
vi.mock('../paths', () => ({ getPaths: () => ({ root: mocks.root }) }))

import { triggerDirectory, triggerWorkspaceDirectory } from './index'

beforeEach(() => {
  mocks.root = join(process.cwd(), 'fake-profile')
})

describe('Trigger profile paths', () => {
  it('roots persistence at triggers under the profile', () => {
    expect(triggerDirectory()).toBe(join(mocks.root, 'triggers'))
  })

  it('nests one state directory per tenant and workspace', () => {
    expect(triggerWorkspaceDirectory('tenant-a', 'workspace-a')).toBe(
      join(mocks.root, 'triggers', 'tenant-a', 'workspace-a')
    )
  })

  it('trims valid ids', () => {
    expect(triggerWorkspaceDirectory(' tenant-a ', ' workspace-a ')).toBe(
      join(mocks.root, 'triggers', 'tenant-a', 'workspace-a')
    )
  })

  it('refuses traversal and separators in ids', () => {
    expect(() => triggerWorkspaceDirectory('../evil', 'workspace-a')).toThrow(/Invalid trigger tenant id/)
    expect(() => triggerWorkspaceDirectory('tenant-a', 'a/b')).toThrow(/Invalid trigger workspace id/)
    expect(() => triggerWorkspaceDirectory('', 'workspace-a')).toThrow(/Invalid trigger tenant id/)
  })
})
