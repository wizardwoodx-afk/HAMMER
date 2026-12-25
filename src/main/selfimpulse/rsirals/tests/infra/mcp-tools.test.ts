/** Tool registry: schema conversion, permissions, firewall, traces. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonSchemaToZod, zodToJsonSchema, defineTool } from '../../src/infra/mcp-tools/tool.js';
import { ToolRegistry } from '../../src/infra/mcp-tools/registry.js';
import { PolicyFirewall } from '../../src/core/safety/index.js';
import { permissionProfile, mutatingToolGate } from '../../src/infra/mcp-tools/permissions.js';

const echoTool = defineTool({
  name: 'test.echo',
  description: 'echo input',
  input: z.object({ text: z.string(), count: z.number().int().default(1) }),
  risk: 'low',
  run: async (args) => ({ text: `${(args as { text: string }).text} x${(args as { count: number }).count}` }),
});

const req: (id: string, args: Record<string, unknown>) => Parameters<ToolRegistry['execute']>[0] = (id, arguments_) => ({
  id,
  name: 'test.echo',
  arguments: arguments_,
  traceId: 'tr-1',
});

describe('schema conversion', () => {
  it('json schema -> zod -> json schema round-trips core cases', () => {
    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        count: { type: 'integer', default: 3 },
        tags: { type: 'array', items: { type: 'string' } },
        mode: { type: 'string', enum: ['fast', 'slow'] },
        nested: { type: 'object', properties: { deep: { type: 'boolean' } }, required: ['deep'] },
      },
      required: ['name'],
      additionalProperties: false,
    };
    const zod = jsonSchemaToZod(schema);
    const parsed = zod.safeParse({ name: 'x', tags: ['a'], nested: { deep: true } });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect((parsed.data as { count?: number }).count).toBeUndefined(); // optional, no default in schema
    }
    // reject unknown props when additionalProperties=false
    expect(zod.safeParse({ name: 'x', nested: { deep: true }, extra: 1 }).success).toBe(false);
    // zod -> json schema descriptor
    const desc = zodToJsonSchema('t', 'd', echoTool.input);
    expect(desc.name).toBe('t');
    expect((desc.inputSchema as { required: string[] }).required).toEqual(['text']);
    expect((desc.inputSchema as { properties: Record<string, { type: string }> }).properties.text).toEqual({ type: 'string' });
  });
});

describe('ToolRegistry', () => {
  it('describes registered tools and executes validated calls', async () => {
    const reg = new ToolRegistry().register(echoTool);
    expect(reg.names()).toEqual(['test.echo']);
    expect(reg.descriptors()[0]!.inputSchema).toBeDefined();
    const res = await reg.execute(req('1', { text: 'hi' }));
    expect(res.isError).toBe(false);
    expect(res.content[0]).toEqual({ type: 'text', text: 'hi x1' });
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('validation errors return typed MCP results', async () => {
    const reg = new ToolRegistry().register(echoTool);
    const res = await reg.execute(req('2', { count: 'not-a-number' }));
    expect(res.isError).toBe(true);
    expect(res.error?.kind).toBe('validation');
    expect(reg.validate('test.echo', {} as Record<string, unknown>).ok).toBe(false);
  });

  it('unknown tools and timeouts map correctly', async () => {
    const reg = new ToolRegistry().register(echoTool);
    const unknown = await reg.execute({ id: '3', name: 'nope', arguments: {}, traceId: 't' });
    expect(unknown.error?.kind).toBe('validation');
    const slow = defineTool({
      name: 'test.slow',
      description: 'hangs',
      input: z.object({}),
      run: (_args, _ctx, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true });
        }),
    });
    reg.register(slow);
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 20);
    const timedOut = await reg.execute({ id: '4', name: 'test.slow', arguments: {}, traceId: 't' }, ctrl.signal);
    expect(timedOut.error?.kind).toBe('timeout');
  });

  it('permission checks: allowlist, denylist, max risk', async () => {
    const reg = new ToolRegistry({ permissions: { allow: new Set(['test.echo']), maxRisk: 'medium' } }).register(echoTool);
    reg.register({ ...echoTool, name: 'test.danger', risk: 'high' } as typeof echoTool);
    const denied = await reg.execute({ id: '5', name: 'test.danger', arguments: { text: 'x' }, traceId: 't' });
    expect(denied.error?.kind).toBe('denied');
    const blocked = new ToolRegistry({ permissions: { deny: new Set(['test.echo']) } }).register(echoTool);
    const res = await blocked.execute(req('6', { text: 'x' }));
    expect(res.error?.kind).toBe('denied');
  });

  it('policy firewall denies matching calls and traces everything', async () => {
    const firewall = new PolicyFirewall([
      {
        rule: 'deny-echo-evil',
        evaluate: (input) => ({
          applies: input.kind === 'tool-call' && (input.params as { text?: string }).text === 'evil',
          allowed: false,
          reason: 'bad word',
        }),
      },
    ]);
    const traces: string[] = [];
    const reg = new ToolRegistry({ firewall, onTrace: (t) => void traces.push(`${t.name}:${t.ok}`) }).register(echoTool);
    const denied = await reg.execute(req('7', { text: 'evil' }));
    expect(denied.isError).toBe(true);
    expect(denied.error?.message).toContain('deny-echo-evil');
    await reg.execute(req('8', { text: 'fine' }));
    expect(traces).toEqual(['test.echo:false', 'test.echo:true']);
    expect(reg.recentTraces(1)[0]!.ok).toBe(true);
  });

  it('mutatingToolGate policy blocks unapproved mutations', async () => {
    const firewall = new PolicyFirewall([mutatingToolGate(new Set(['fs.write_file']))]);
    expect(firewall.allows({ kind: 'tool-call', name: 'fs.write_file', params: {} })).toBe(true);
    expect(firewall.allows({ kind: 'tool-call', name: 'fs.delete', params: {} })).toBe(false);
    expect(firewall.allows({ kind: 'tool-call', name: 'fs.read_file', params: {} })).toBe(true);
  });
});

describe('permission profiles', () => {
  it('readonly profile allows reads and denies writes', async () => {
    const reg = new ToolRegistry({ permissions: permissionProfile('readonly') });
    expect(reg.validate('fs.read_file', { path: 'x' }).ok).toBe(true);
    expect(reg.validate('fs.write_file', { path: 'x', content: '' }).ok).toBe(false); // not in allowlist → validate passes but execute denies
    expect(permissionProfile('trusted').maxRisk).toBe('critical');
  });
});
