import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appAdapterTools } from './appAdapters'
import type { ToolContext } from './types'

const runAppAdapter = appAdapterTools[0]

function contextFor(workspace: string): ToolContext {
  return {
    task: { id: 'task_test' } as ToolContext['task'],
    workspace,
    roots: [workspace],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

describe('run_app_adapter tool', () => {
  it('executes a registry operation inside the task workspace', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'si-adapter-tool-'))
    await writeFile(join(workspace, 'note.md'), 'Registry tool proof text.', 'utf8')
    const result = await runAppAdapter.execute(
      { adapter: 'documents', operation: 'extract-text', params: { path: 'note.md' } },
      contextFor(workspace)
    )
    expect(result.isError).toBeFalsy()
    expect(String(result.content)).toContain('Registry tool proof text.')
  })

  it('manage_app_resource runs the full draft lifecycle in the task workspace', async () => {
    const manage = appAdapterTools.find((t) => t.name === 'manage_app_resource')
    expect(manage).toBeDefined()
    const workspace = await mkdtemp(join(tmpdir(), 'si-adapter-tool-'))
    const ctx = contextFor(workspace)

    const opened = await manage!.execute(
      { action: 'open', adapter: 'documents', path: 'note.md' },
      ctx
    )
    expect(opened.isError, String(opened.content)).toBeFalsy()
    const draftId = /(adapter-draft_[0-9a-f-]{36})/.exec(String(opened.content))?.[1]
    expect(draftId).toBeTruthy()

    const staged = await manage!.execute(
      { action: 'stage', draftId, content: 'Managed through the tool.' },
      ctx
    )
    expect(staged.isError, String(staged.content)).toBeFalsy()

    const committed = await manage!.execute({ action: 'commit', draftId }, ctx)
    expect(committed.isError, String(committed.content)).toBeFalsy()
    expect(String(committed.content)).toContain('Committed note.md')
  })

  it('manage_context_bundles creates, checks, and deletes a bundle via the tool', async () => {
    const bundles = appAdapterTools.find((t) => t.name === 'manage_context_bundles')
    expect(bundles).toBeDefined()
    const workspace = await mkdtemp(join(tmpdir(), 'si-adapter-tool-'))
    const ctx = contextFor(workspace)
    await writeFile(join(workspace, 'one.md'), 'bundle member one', 'utf8')
    await writeFile(join(workspace, 'two.md'), 'bundle member two', 'utf8')

    const created = await bundles!.execute(
      { action: 'create', name: 'tool bundle', paths: ['one.md', 'two.md'] },
      ctx
    )
    expect(created.isError, String(created.content)).toBeFalsy()
    const bundleId = /(context-bundle_[0-9a-f-]{36})/.exec(String(created.content))?.[1]
    expect(bundleId).toBeTruthy()

    const checked = await bundles!.execute({ action: 'check', bundleId }, ctx)
    expect(checked.isError, String(checked.content)).toBeFalsy()
    expect(String(checked.content)).toContain('one.md: unchanged')

    const deleted = await bundles!.execute({ action: 'delete', bundleId }, ctx)
    expect(String(deleted.content)).toContain('Deleted bundle')
  })

  it('manage_app_instances opens a tab and commits through it', async () => {
    const instances = appAdapterTools.find((t) => t.name === 'manage_app_instances')
    expect(instances).toBeDefined()
    const workspace = await mkdtemp(join(tmpdir(), 'si-adapter-tool-'))
    const ctx = contextFor(workspace)
    await writeFile(join(workspace, 'tab.md'), 'tab via tool v1', 'utf8')

    const created = await instances!.execute(
      { action: 'create', adapter: 'documents', path: 'tab.md' },
      ctx
    )
    expect(created.isError, String(created.content)).toBeFalsy()
    const instanceId = /(app-instance_[0-9a-f-]{36})/.exec(String(created.content))?.[1]
    expect(instanceId).toBeTruthy()

    const staged = await instances!.execute(
      { action: 'stage', instanceId, content: 'tab via tool v2' },
      ctx
    )
    expect(staged.isError, String(staged.content)).toBeFalsy()

    const committed = await instances!.execute({ action: 'commit', instanceId }, ctx)
    expect(committed.isError, String(committed.content)).toBeFalsy()
    expect(String(committed.content)).toContain('tab.md')
    expect(String(committed.content)).toContain('revision 1')
  })

  it('surfaces registry rejection as a tool error, not a crash', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'si-adapter-tool-'))
    const result = await runAppAdapter.execute(
      { adapter: 'documents', operation: 'teleport', params: {} },
      contextFor(workspace)
    )
    expect(result.isError).toBe(true)
    expect(String(result.content)).toContain('has no operation')
  })
})
