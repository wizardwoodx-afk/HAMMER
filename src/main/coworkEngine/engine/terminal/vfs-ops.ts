// ============================================================================

// ============================================================================
// TERMINAL COMMAND ENGINE — VFS operations binding
// ----------------------------------------------------------------------------
// The single place the terminal engine touches the VFS contract. createVfsOps
// binds a workspaceId once per command line; commands consume ctx.vfs and never
// juggle ids. Every call returns the VFS Result envelope untouched — callers
// unwrap with `if (!res.ok) ...`.
//
// `@/lib/engine/vfs`, which is not part of this stage. The same binding logic
// is preserved verbatim against the type-only `VfsBinding` seam in ./types;
// the implementation is supplied by the caller (a test double or a later vfs
// slice). No behavior is stubbed and no Prisma / db dependency is introduced.
// ============================================================================

import type { VfsBinding, VfsOps } from './types'

/**
 * Workspace-bound VFS facade. `createSnapshot` always uses the 'pre_terminal'
 * trigger — the only snapshot class the terminal engine is allowed to mint.
 */
export function createVfsOps(workspaceId: string, binding: VfsBinding): VfsOps {
  return {
    listDirectory: (path, opts) => binding.listDirectory(workspaceId, path, opts),
    statNode: (path) => binding.statNode(workspaceId, path),
    readFile: (path) => binding.readFile(workspaceId, path),
    readNodeBytes: (path) => binding.readNodeBytes(workspaceId, path),
    writeFile: (input) =>
      binding.writeFile({
        workspaceId,
        path: input.path,
        text: input.text,
        base64: input.base64,
        origin: input.origin ?? 'terminal_write',
        actor: input.actor,
      }),
    createDirectory: (path) => binding.createDirectory(workspaceId, path),
    deleteNode: (path, opts) => binding.deleteNode(workspaceId, path, opts),
    moveNode: (fromPath, toPath) => binding.moveNode(workspaceId, fromPath, toPath),
    createSnapshot: (reason, paths) =>
      binding.createSnapshot({
        workspaceId,
        trigger: 'pre_terminal',
        reason,
        paths: paths ?? undefined,
      }),
    getWorkspace: () => binding.getWorkspace(workspaceId),
  }
}
