/** Built-in tools: scoped fs ops, sandbox exec, guarded http fetch, text utils. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileTools, resolveScoped } from '../../src/infra/mcp-tools/builtin/file.js';
import { execTool } from '../../src/infra/mcp-tools/builtin/exec.js';
import { httpFetchTool } from '../../src/infra/mcp-tools/builtin/http.js';
import { textTools } from '../../src/infra/mcp-tools/builtin/text.js';
import { ToolRegistry } from '../../src/infra/mcp-tools/registry.js';
import type { Sandbox } from '../../src/core/agent/ports.js';

const stubSandbox: Sandbox = {
  pathAllowed: () => true,
  run: async (command, opts) => {
    void opts;
    return {
      exitCode: command === 'fail' ? 1 : 0,
      stdout: `ran:${command}`,
      stderr: command === 'fail' ? 'boom' : '',
      timedOut: false,
      killedByPolicy: false,
      durationMs: 1,
    };
  },
};

function runOne(tools: ReturnType<typeof fileTools>, name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean; errorKind?: string; data?: Record<string, unknown> }> {
  const reg = new ToolRegistry().registerAll(tools);
  return reg
    .execute({ id: 'c1', name, arguments: args, traceId: 't' })
    .then((r) => ({ text: r.content[0]!.type === 'text' ? r.content[0]!.text : '', isError: r.isError, errorKind: r.error?.kind, data: r.error ? undefined : undefined }));
}

describe('fs tools', () => {
  it('read/write/list/mkdir/delete inside allowed roots', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-fs-'));
    const tools = fileTools({ allowedRoots: [dir] });
    await runOne(tools, 'fs.mkdir', { path: path.join(dir, 'sub') });
    const write = await runOne(tools, 'fs.write_file', { path: path.join(dir, 'sub', 'a.txt'), content: 'hello' });
    expect(write.isError).toBeFalsy();
    const read = await runOne(tools, 'fs.read_file', { path: path.join(dir, 'sub', 'a.txt') });
    expect(read.text).toBe('hello');
    const list = await runOne(tools, 'fs.list_dir', { path: dir });
    expect(list.text).toContain('d sub');
    await runOne(tools, 'fs.delete', { path: path.join(dir, 'sub', 'a.txt') });
    const readAfter = await runOne(tools, 'fs.read_file', { path: path.join(dir, 'sub', 'a.txt') });
    expect(readAfter.isError).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('blocks path traversal outside roots', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-fs-'));
    expect(() => resolveScoped([dir], '/etc/passwd')).toThrow(/outside allowed roots/);
    expect(() => resolveScoped([dir], path.join(dir, '..', 'escape.txt'))).toThrow(/outside allowed roots/);
    const res = await runOne(fileTools({ allowedRoots: [dir] }), 'fs.read_file', { path: '/etc/passwd' });
    expect(res.isError).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves links before the root check (symlink escape denied)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-fs-'));
    const outside = mkdtempSync(path.join(tmpdir(), 'rsirals-fs-out-'));
    const link = path.join(dir, 'escape');
    try {
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      // Hosts without unprivileged link creation: nothing to prove here.
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
      return;
    }
    // Existing file through the link, and a not-yet-created one (judged by
    // its deepest existing ancestor) are both refused.
    expect(() => resolveScoped([dir], path.join(link, 'secret.txt'))).toThrow(/outside allowed roots/);
    expect(() => resolveScoped([dir], path.join(link, 'new', 'deep.txt'))).toThrow(/outside allowed roots/);
    // A plain not-yet-created path inside the root stays allowed.
    expect(resolveScoped([dir], path.join(dir, 'new', 'deep.txt'))).toBe(path.join(dir, 'new', 'deep.txt'));
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('enforces size caps', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-fs-'));
    const tools = fileTools({ allowedRoots: [dir], maxWriteBytes: 10 });
    const res = await runOne(tools, 'fs.write_file', { path: path.join(dir, 'big.txt'), content: 'x'.repeat(100) });
    expect(res.isError).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('exec tool', () => {
  it('runs via sandbox port and reports failures + denials', async () => {
    const tool = execTool({ sandbox: stubSandbox, denySubstrings: ['rm -rf'] });
    const ok = await runOne([tool], 'exec.run', { command: 'ls' });
    expect(ok.text).toContain('ran:ls');
    const fail = await runOne([tool], 'exec.run', { command: 'fail' });
    expect(fail.isError).toBe(true);
    const denied = await runOne([tool], 'exec.run', { command: 'rm -rf /' });
    expect(denied.errorKind).toBe('denied');
  });
});

describe('http fetch tool', () => {
  it('enforces https, allowlist, content-type and size caps', async () => {
    const tool = httpFetchTool({
      allowedHosts: ['api.example.com', '*.trusted.io'],
      maxBytes: 20,
      fetchFn: (async (url: string) => {
        void url;
        return new Response('x'.repeat(100), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    const ok = await runOne([tool], 'http.fetch', { url: 'https://api.example.com/data' });
    expect(ok.isError).toBeFalsy();
    expect(ok.text).toContain('truncated');
    const plain = await runOne([tool], 'http.fetch', { url: 'http://api.example.com/data' });
    expect(plain.errorKind).toBe('denied');
    const disallowed = await runOne([tool], 'http.fetch', { url: 'https://evil.example.net/x' });
    expect(disallowed.errorKind).toBe('denied');
    const wildcard = await runOne([tool], 'http.fetch', { url: 'https://sub.trusted.io/x' });
    expect(wildcard.isError).toBeFalsy();
    const err = await runOne([tool], 'http.fetch', { url: 'not a url' });
    expect(err.errorKind).toBe('validation');
  });

  it('re-validates every redirect hop against the allowlist', async () => {
    const fetched: string[] = [];
    const tool = httpFetchTool({
      allowedHosts: ['api.example.com'],
      fetchFn: (async (url: string) => {
        fetched.push(url);
        if (url === 'https://api.example.com/go') {
          return new Response(null, { status: 302, headers: { location: 'https://evil.example.net/secret' } });
        }
        if (url === 'https://api.example.com/ok') {
          return new Response(null, { status: 302, headers: { location: 'https://api.example.com/final' } });
        }
        if (url === 'https://api.example.com/downgrade') {
          return new Response(null, { status: 301, headers: { location: 'http://api.example.com/plain' } });
        }
        return new Response('final-body', { status: 200, headers: { 'content-type': 'text/plain' } });
      }) as typeof fetch,
    });
    // Cross-host redirect is denied and the evil URL is never requested.
    const denied = await runOne([tool], 'http.fetch', { url: 'https://api.example.com/go' });
    expect(denied.errorKind).toBe('denied');
    expect(fetched).not.toContain('https://evil.example.net/secret');
    // Protocol downgrade on redirect is denied too.
    const downgraded = await runOne([tool], 'http.fetch', { url: 'https://api.example.com/downgrade' });
    expect(downgraded.errorKind).toBe('denied');
    // Allowlisted redirect still works and the final body is returned.
    fetched.length = 0;
    const ok = await runOne([tool], 'http.fetch', { url: 'https://api.example.com/ok' });
    expect(ok.isError).toBeFalsy();
    expect(ok.text).toBe('final-body');
    expect(fetched).toEqual(['https://api.example.com/ok', 'https://api.example.com/final']);
  });
});

describe('text tools', () => {
  it('transform ops, code extraction, diffs, token estimation', async () => {
    const tools = textTools();
    const upper = await runOne(tools, 'text.transform', { text: 'hello', op: 'upper' });
    expect(upper.text).toBe('HELLO');
    const dedupe = await runOne(tools, 'text.transform', { text: 'a\nb\na\nc', op: 'dedupe-lines' });
    expect(dedupe.text).toBe('a\nb\nc');
    const slug = await runOne(tools, 'text.transform', { text: 'Hello World! 42', op: 'slug' });
    expect(slug.text).toBe('hello-world-42');
    const code = await runOne(tools, 'text.extract_code', { text: 'before\n```ts\nconst x = 1;\n```\nafter' });
    expect(code.text).toContain('const x = 1;');
    const diff = await runOne(tools, 'text.diff', { oldText: 'a\nb\n', newText: 'a\nc\n' });
    expect(diff.text).toContain('-b');
    expect(diff.text).toContain('+c');
    const tokens = await runOne(tools, 'text.tokens', { text: '{"a":1}' });
    expect((tokens.text as string) ?? '').toContain('valid JSON');
  });
});
