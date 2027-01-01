import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bindVfsPorts,
  createInMemoryVfsRepository,
  createDirectory,
  createSnapshot,
  createWorkspace,
  deleteNode,
  getWorkspace,
  listDirectory,
  listSnapshots,
  moveNode,
  readFile,
  readNodeBytes,
  restoreSnapshot,
  searchWorkspace,
  unbindVfsPorts,
  updateWorkspace,
  writeFile,
} from './index';
import { assertSafePath, basename, dirname, naturalCompare, normalizePath, tryNormalizePath } from './path-utils';
import { decodeBase64Strict, toBase64 } from './blobs';

async function makeWorkspace(name = 'Test Workspace'): Promise<string> {
  const created = await createWorkspace({ name });
  if (!created.ok) throw created.error;
  return created.value.id;
}

describe('virtual filesystem', () => {
  beforeEach(() => {
    bindVfsPorts({ repo: createInMemoryVfsRepository() });
  });

  afterEach(() => {
    unbindVfsPorts();
  });

  it('normalizes duplicate slashes and dot segments', () => {
    expect(normalizePath('//docs/./reports/../quarter.csv')).toBe('/docs/quarter.csv');
    expect(normalizePath('/')).toBe('/');
  });

  it('rejects relative paths and NUL bytes', () => {
    expect(tryNormalizePath('relative/path')).toBeNull();
    expect(tryNormalizePath('/bad\0path')).toBeNull();
  });

  it('reports traversal above the root distinctly from other bad paths', () => {
    const traversal = assertSafePath('/../secret.txt');
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.error.code).toBe('PATH_TRAVERSAL');

    const relative = assertSafePath('secret.txt');
    expect(relative.ok).toBe(false);
    if (!relative.ok) expect(relative.error.code).toBe('INVALID_INPUT');
  });

  it('orders names naturally and decomposes paths', () => {
    expect(naturalCompare('file2', 'file10')).toBeLessThan(0);
    expect(dirname('/a/b/c.txt')).toBe('/a/b');
    expect(dirname('/')).toBe('/');
    expect(basename('/a/b/c.txt')).toBe('c.txt');
  });

  it('creates a workspace with a root node and live stats', async () => {
    const id = await makeWorkspace('Project Alpha');
    const found = await getWorkspace(id);
    expect(found.ok).toBe(true);
    if (found.ok) {
      expect(found.value.slug).toBe('project-alpha');
      expect(found.value.nodeCount).toBe(1);
      expect(found.value.byteSize).toBe(0);
    }
  });

  it('writes and reads text files', async () => {
    const id = await makeWorkspace();
    const written = await writeFile({ workspaceId: id, path: '/hello.txt', text: 'hello world' });
    expect(written.ok).toBe(true);
    if (written.ok) {
      expect(written.value.node.path).toBe('/hello.txt');
      expect(written.value.node.byteSize).toBe(11);
      expect(written.value.previousExisted).toBe(false);
    }

    const read = await readFile(id, '//hello.txt');
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.value.text).toBe('hello world');
      expect(read.value.byteSize).toBe(11);
    }
  });

  it('refuses traversal paths on writes and reads', async () => {
    const id = await makeWorkspace();
    const written = await writeFile({ workspaceId: id, path: '/nested/../../escape.txt', text: 'x' });
    expect(written.ok).toBe(false);
    if (!written.ok) expect(written.error.code).toBe('PATH_TRAVERSAL');

    const read = await readFile(id, '/../hello.txt');
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('PATH_TRAVERSAL');
  });

  it('rejects conflicting content inputs and malformed base64', async () => {
    const id = await makeWorkspace();
    const both = await writeFile({ workspaceId: id, path: '/x.txt', text: 'a', base64: 'YQ==' });
    expect(both.ok).toBe(false);

    const badBase64 = decodeBase64Strict('not base64!');
    expect(badBase64.ok).toBe(false);
  });

  it('stores binary bytes without corrupting them', async () => {
    const id = await makeWorkspace();
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const written = await writeFile({
      workspaceId: id,
      path: '/assets/data.bin',
      base64: toBase64(bytes),
      origin: 'agent_generated',
    });
    expect(written.ok).toBe(true);

    const read = await readNodeBytes(id, '/assets/data.bin');
    expect(read.ok).toBe(true);
    if (read.ok) expect(Array.from(read.value.bytes)).toEqual(Array.from(bytes));
  });

  it('lists directories with directories first and natural file order', async () => {
    const id = await makeWorkspace();
    for (const path of ['/zdir', '/adir']) {
      const made = await createDirectory(id, path);
      expect(made.ok).toBe(true);
    }
    for (const path of ['/file2.txt', '/file10.txt']) {
      const written = await writeFile({ workspaceId: id, path, text: 'content' });
      expect(written.ok).toBe(true);
    }

    const listing = await listDirectory(id, '/');
    expect(listing.ok).toBe(true);
    if (listing.ok) {
      expect(listing.value.nodes.map((node) => node.name)).toEqual([
        'adir',
        'zdir',
        'file2.txt',
        'file10.txt',
      ]);
    }
  });

  it('ranks exact filename matches above content-only matches', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/alpha.txt', text: 'a needle in the haystack' });
    await writeFile({ workspaceId: id, path: '/needle.txt', text: 'nothing relevant here' });

    const hits = await searchWorkspace(id, 'needle', { contentSearch: true });
    expect(hits.ok).toBe(true);
    if (hits.ok) {
      expect(hits.value.length).toBeGreaterThanOrEqual(2);
      expect(hits.value[0].name).toBe('needle.txt');
    }
  });

  it('finds text inside file contents when content search is enabled', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/logs/run.log', text: 'first line\ncontains MARKER here\n' });

    const hits = await searchWorkspace(id, 'marker', { contentSearch: true });
    expect(hits.ok).toBe(true);
    if (hits.ok) expect(hits.value.some((node) => node.path === '/logs/run.log')).toBe(true);
  });

  it('captures a pre-mutation snapshot when overwriting content', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/state.txt', text: 'first' });
    await writeFile({ workspaceId: id, path: '/state.txt', text: 'second' });

    const snapshots = await listSnapshots(id);
    expect(snapshots.ok).toBe(true);
    if (snapshots.ok) {
      expect(snapshots.value.some((snapshot) => snapshot.trigger === 'pre_mutation')).toBe(true);
    }
  });

  it('restores file content from a manual snapshot', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/data.txt', text: 'version one' });

    const snapshot = await createSnapshot({
      workspaceId: id,
      trigger: 'manual',
      reason: 'before edit',
      paths: ['/data.txt'],
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;

    await writeFile({ workspaceId: id, path: '/data.txt', text: 'version two' });
    const restored = await restoreSnapshot(snapshot.value.id);
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.value.restoredPaths).toContain('/data.txt');

    const read = await readFile(id, '/data.txt');
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.text).toBe('version one');
  });

  it('removes files created after a snapshot when restoring', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/keep.txt', text: 'kept' });
    const snapshot = await createSnapshot({ workspaceId: id, trigger: 'manual', reason: 'baseline' });
    if (!snapshot.ok) throw snapshot.error;

    await writeFile({ workspaceId: id, path: '/later.txt', text: 'new' });
    const restored = await restoreSnapshot(snapshot.value.id);
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.value.deletedPaths).toContain('/later.txt');

    const read = await readFile(id, '/later.txt');
    expect(read.ok).toBe(false);
  });

  it('blocks non-recursive deletion of a non-empty directory', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/docs/guide.txt', text: 'guide' });

    const refused = await deleteNode(id, '/docs');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('CONFLICT');

    const removed = await deleteNode(id, '/docs', { recursive: true });
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.value.deletedPaths).toContain('/docs/guide.txt');
  });

  it('rejects moves into the source subtree and applies valid moves', async () => {
    const id = await makeWorkspace();
    await writeFile({ workspaceId: id, path: '/docs/a.txt', text: 'a' });
    await createDirectory(id, '/archive');

    const invalid = await moveNode(id, '/docs', '/docs/inner');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe('CONFLICT');

    const moved = await moveNode(id, '/docs/a.txt', '/archive/a.txt');
    expect(moved.ok).toBe(true);
    const read = await readFile(id, '/archive/a.txt');
    expect(read.ok).toBe(true);
  });

  it('gates writes for archived and read-only workspaces', async () => {
    const id = await makeWorkspace();
    const readOnly = await updateWorkspace(id, { accessMode: 'read_only' });
    expect(readOnly.ok).toBe(true);

    const refused = await writeFile({ workspaceId: id, path: '/blocked.txt', text: 'x' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('READ_ONLY_MOUNT');
  });
});
