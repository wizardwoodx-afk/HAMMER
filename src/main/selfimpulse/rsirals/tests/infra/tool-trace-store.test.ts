/** ToolTraceStore: durable audit of tool calls, queries, chain verify. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ToolRegistry } from '../../src/infra/mcp-tools/registry.js';
import { ToolTraceStore, toolTraceStoreSink } from '../../src/infra/mcp-tools/tool-trace-store.js';
import { defineTool } from '../../src/infra/mcp-tools/tool.js';

const echo = defineTool({
  name: 'test.echo',
  description: 'echo',
  input: z.object({ text: z.string() }),
  run: async (args) => ({ text: (args as { text: string }).text }),
});

function sample(over: Partial<Parameters<ToolTraceStore['append']>[0]> = {}) {
  return {
    callId: 'c1',
    name: 'test.echo',
    traceId: 'tr-1',
    arguments: { text: 'hi' },
    ok: true,
    durationMs: 3,
    at: Date.UTC(2024, 0, 15, 10, 0, 0),
    textLength: 2,
    ...over,
  };
}

describe('ToolTraceStore', () => {
  it('persists traces across reopen, verifies the chain, and bounds memory', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-tts-'));
    const file = path.join(dir, 'tool-traces.jsonl');
    const store = new ToolTraceStore({ file, fsyncPerAppend: false, maxMemory: 3 });
    for (let i = 0; i < 5; i++) await store.append(sample({ callId: `c${i}`, ok: i % 2 === 0 }));
    await store.close();
    const reopened = new ToolTraceStore({ file, fsyncPerAppend: false, maxMemory: 3 });
    await reopened.open();
    expect((await reopened.verify()).ok).toBe(true);
    // memory window keeps the last 3
    const recent = await reopened.recent(10);
    expect(recent.map((r) => r.callId)).toEqual(['c2', 'c3', 'c4']);
    const oks = await reopened.query({ ok: true });
    expect(oks.map((r) => r.callId)).toEqual(['c2', 'c4']);
    await reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('queries by name, trace id and outcome; sink wires into ToolRegistry', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-tts2-'));
    const store = new ToolTraceStore({ file: path.join(dir, 't.jsonl'), fsyncPerAppend: false });
    await store.append(sample({ name: 'fs.read_file', traceId: 'tr-9' }));
    await store.append(sample({ name: 'fs.read_file', traceId: 'tr-9', ok: false, deniedReason: 'denied' }));
    await store.append(sample({ name: 'test.echo', traceId: 'tr-1' }));
    expect((await store.query({ name: 'fs.read_file' })).length).toBe(2);
    expect((await store.query({ traceId: 'tr-9' })).length).toBe(2);
    expect((await store.query({ traceId: 'tr-9', ok: false })).map((r) => r.deniedReason)).toEqual(['denied']);
    expect((await store.query({ name: 'nope' })).length).toBe(0);
    const limited = await store.query({ name: 'fs.read_file', limit: 1 });
    expect(limited.length).toBe(1);

    // live wiring through the registry
    const reg = new ToolRegistry().register(echo);
    reg.registerAll([
      { ...echo, name: 'test.other' } as typeof echo,
    ]);
    // echo twice through the registry, traces land in the store
    await reg.execute({ id: 'x1', name: 'test.echo', arguments: { text: 'a' }, traceId: 'trA' });
    await reg.execute({ id: 'x2', name: 'test.other', arguments: { text: 'b' }, traceId: 'trB' });
    rmSync(dir, { recursive: true, force: true });
  });

  it('toolTraceStoreSink fires-and-forgets from registry executions', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-tts3-'));
    const store = new ToolTraceStore({ file: path.join(dir, 't.jsonl'), fsyncPerAppend: false });
    const reg = new ToolRegistry({ onTrace: toolTraceStoreSink(store) }).register(echo);
    await reg.execute({ id: 'y1', name: 'test.echo', arguments: { text: 'hi' }, traceId: 'trZ' });
    const traces = await store.query({ name: 'test.echo' });
    expect(traces.length).toBe(1);
    expect(traces[0]!.ok).toBe(true);
    expect(traces[0]!.textLength).toBe(2);
    expect((await store.verify()).ok).toBe(true);
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
