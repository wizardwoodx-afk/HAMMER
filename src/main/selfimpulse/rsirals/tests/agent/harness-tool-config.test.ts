/**
 * Tool-config derivation spec: registry descriptors → policy-filtered
 * allowlist, apply-time validation, harness application and config diffs.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistry, textTools } from '../../src/infra/mcp-tools/index.js';
import {
  deriveToolConfig,
  validateToolConfig,
  applyToolConfig,
  diffToolConfigs,
} from '../../src/agent/harness/tool-config.js';
import { defaultHarness } from '../../src/agent/harness/harness.js';

function registry(): ToolRegistry {
  return new ToolRegistry().registerAll(textTools());
}

describe('tool config', () => {
  it('derives a risk-capped allowlist with auditable exclusions', () => {
    const reg = registry();
    const config = deriveToolConfig(reg, { maxRisk: 'low', allowMutating: false });
    // All builtin text tools are low-risk and non-mutating → all allowed.
    expect(config.allowlist).toEqual(expect.arrayContaining(['text.transform', 'text.diff', 'text.tokens', 'text.extract_code']));
    expect(config.excluded).toHaveLength(0);
  });

  it('explicit denies win over allows', () => {
    const config = deriveToolConfig(registry(), { deny: ['text.transform'] });
    expect(config.allowlist).not.toContain('text.transform');
    expect(config.excluded.some((e) => e.name === 'text.transform' && e.reason.includes('denied'))).toBe(true);
  });

  it('risk cap cannot be lifted by explicit allow', () => {
    const reg = registry();
    // Register a fake critical tool to exercise the cap.
    reg.register({
      name: 'admin.nuke',
      description: 'critical',
      risk: 'critical',
      mutating: true,
      input: z.object({}).loose(),
      run: async () => ({ text: '' }),
    });
    const config = deriveToolConfig(reg, { maxRisk: 'low', allow: ['admin.nuke'] });
    expect(config.allowlist).not.toContain('admin.nuke');
    expect(config.excluded.some((e) => e.name === 'admin.nuke' && e.reason.includes('cap'))).toBe(true);
  });

  it('validates configs at apply-time and rejects unknown/duplicate entries', () => {
    const reg = registry();
    const good = deriveToolConfig(reg, {});
    expect(validateToolConfig(good, reg).ok).toBe(true);
    const bad = { ...good, allowlist: [...good.allowlist, 'ghost.tool', 'text.transform'] };
    const check = validateToolConfig(bad, reg);
    expect(check.ok).toBe(false);
    expect(check.issues.some((i) => i.includes('ghost.tool'))).toBe(true);
    expect(check.issues.some((i) => i.includes('duplicates'))).toBe(true);
  });

  it('applies the config to a harness allowlist and diffs configs', () => {
    const reg = registry();
    const before = deriveToolConfig(reg, {});
    const after = deriveToolConfig(reg, { deny: ['text.diff'] });
    const harness = applyToolConfig(defaultHarness(), after);
    expect(harness.toolAllowlist).toEqual(after.allowlist);
    expect(harness.toolAllowlist).not.toContain('text.diff');
    const diff = diffToolConfigs(before, after);
    expect(diff).toContain('- allow: text.diff');
    expect(diffToolConfigs(before, before)).toBe('');
  });
});
