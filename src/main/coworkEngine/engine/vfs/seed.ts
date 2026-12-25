// Idempotent bootstrap for a fresh virtual filesystem.
//
// When the workspace table is empty, a small starter workspace is created with
// a few text files. When workspaces already exist, their ids are returned
// unchanged so repeated calls never overwrite user content.

import { getVfsPorts, ok, type Result } from './types';
import { guardVfs } from './nodes';
import { createWorkspace } from './workspace';
import { writeFile } from './read-write';

interface SeedFile {
  path: string;
  text: string;
}

const STARTER_FILES: readonly SeedFile[] = [
  {
    path: '/notes/welcome.md',
    text: [
      '# Welcome',
      '',
      'This workspace is a virtual filesystem mounted at `/`.',
      'Files created here are content-addressed and can be snapshotted.',
      '',
    ].join('\n'),
  },
  {
    path: '/data/items.csv',
    text: ['name,value', 'alpha,1', 'beta,2', 'gamma,3', ''].join('\n'),
  },
  {
    path: '/config/settings.json',
    text: `${JSON.stringify({ version: 1, enabled: true }, null, 2)}\n`,
  },
];

/** Ensure a starter workspace exists and return all workspace ids. */
export async function ensureVfsSeeded(): Promise<Result<{ seeded: boolean; workspaceIds: string[] }>> {
  return guardVfs<{ seeded: boolean; workspaceIds: string[] }>(async () => {
    const repo = getVfsPorts().repo;
    const existing = await repo.workspace.findMany();
    if (existing.length > 0) {
      return ok({ seeded: false, workspaceIds: existing.map((workspace) => workspace.id) });
    }

    const created = await createWorkspace({
      name: 'Starter Workspace',
      description: 'A small workspace with sample files.',
      accessMode: 'read_write_snapshot',
    });
    if (!created.ok) return created;

    for (const file of STARTER_FILES) {
      const written = await writeFile({
        workspaceId: created.value.id,
        path: file.path,
        text: file.text,
        origin: 'seed',
        actor: 'bootstrap',
      });
      if (!written.ok) return written;
    }

    return ok({ seeded: true, workspaceIds: [created.value.id] });
  });
}
