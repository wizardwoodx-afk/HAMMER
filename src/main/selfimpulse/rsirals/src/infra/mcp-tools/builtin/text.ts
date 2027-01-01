/**
 * Built-in text-utility tools: transform, extract structured data from
 * text (code fences, key: value lines), diff summaries, token estimates.
 */
import { z } from 'zod';
import { defineTool, type Tool } from '../tool.js';
import { estimateTokens, diffLines, renderDiff } from '../../../core/utils/index.js';

/** Text utility tools: text.transform, text.extract_code, text.diff, text.tokens. */
export function textTools(): Tool[] {
  const transform = defineTool({
    name: 'text.transform',
    description: 'Apply a text transform: upper, lower, trim, slug, sort-lines, dedupe-lines.',
    input: z.object({
      text: z.string().max(1_000_000),
      op: z.enum(['upper', 'lower', 'trim', 'slug', 'sort-lines', 'dedupe-lines']),
    }),
    risk: 'low',
    mutating: false,
    run: async (args) => {
      const a = args as { text: string; op: 'upper' | 'lower' | 'trim' | 'slug' | 'sort-lines' | 'dedupe-lines' };
      let out: string;
      switch (a.op) {
        case 'upper':
          out = a.text.toUpperCase();
          break;
        case 'lower':
          out = a.text.toLowerCase();
          break;
        case 'trim':
          out = a.text.trim();
          break;
        case 'slug':
          out = a.text
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
          break;
        case 'sort-lines':
          out = a.text.split('\n').sort().join('\n');
          break;
        case 'dedupe-lines': {
          const seen = new Set<string>();
          out = a.text
            .split('\n')
            .filter((l) => {
              if (seen.has(l)) return false;
              seen.add(l);
              return true;
            })
            .join('\n');
          break;
        }
      }
      return { text: out, data: { chars: out.length } };
    },
  });

  const extractCode = defineTool({
    name: 'text.extract_code',
    description: 'Extract fenced code blocks from a markdown document.',
    input: z.object({
      text: z.string().max(1_000_000),
      language: z.string().optional(),
    }),
    risk: 'low',
    mutating: false,
    run: async (args) => {
      const a = args as { text: string; language?: string };
      const blocks: Array<{ language: string; code: string }> = [];
      const re = /```(\w*)\n([\s\S]*?)```/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(a.text)) !== null) {
        const lang = m[1] || 'text';
        if (a.language && lang !== a.language) continue;
        blocks.push({ language: lang, code: m[2] ?? '' });
      }
      return {
        text: blocks.map((b, i) => `--- block ${i} (${b.language}) ---\n${b.code}`).join('\n'),
        data: { count: blocks.length, languages: [...new Set(blocks.map((b) => b.language))] },
      };
    },
  });

  const diff = defineTool({
    name: 'text.diff',
    description: 'Unified diff between two texts.',
    input: z.object({ oldText: z.string().max(500_000), newText: z.string().max(500_000) }),
    risk: 'low',
    mutating: false,
    run: async (args) => {
      const a = args as { oldText: string; newText: string };
      const hunks = diffLines(a.oldText, a.newText, 3);
      const changedLines = hunks.reduce(
        (n, h) => n + h.lines.filter((l) => l.startsWith('+') || l.startsWith('-')).length,
        0,
      );
      return {
        text: renderDiff({ hunks }),
        data: { hunks: hunks.length, changedLines },
      };
    },
  });

  const tokens = defineTool({
    name: 'text.tokens',
    description: 'Estimate token counts and parse JSON if the text is JSON.',
    input: z.object({ text: z.string().max(1_000_000) }),
    risk: 'low',
    mutating: false,
    run: async (args) => {
      const a = args as { text: string };
      const tokensEst = estimateTokens(a.text);
      let validJson = false;
      try {
        JSON.parse(a.text);
        validJson = true;
      } catch {
        validJson = false;
      }
      return {
        text: `tokens≈${tokensEst}${validJson ? ' (valid JSON)' : ''}`,
        data: { tokens: tokensEst, validJson, chars: a.text.length },
      };
    },
  });

  return [transform, extractCode, diff, tokens];
}
