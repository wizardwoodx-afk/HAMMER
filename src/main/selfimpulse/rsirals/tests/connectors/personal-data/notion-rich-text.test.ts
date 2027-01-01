/**
 * Notion rich-text ↔ markdown specs: the inline IR (bold/italic/strike/
 * underline/code/link, nested emphasis) round-trips through Notion
 * annotations, and the block-level converters (headings, lists, todos, code
 * fences, quotes, dividers, nested children) round-trip markdown → Notion
 * block payloads → markdown.
 */
import { describe, expect, it } from 'vitest';
import {
  parseMarkdownInline,
  markdownToNotionRichText,
  notionRichTextToMarkdown,
  notionRichTextToSpans,
  renderSpansMarkdown,
  notionPlainText,
  defaultAnnotations,
  type NotionRichText,
} from '../../../src/connectors/personal/notion/rich-text.js';
import { markdownToNotionBlocks, notionBlocksToMarkdown } from '../../../src/connectors/personal/notion/mappers.js';

describe('markdown → Notion rich text', () => {
  it('parses code spans and links first', () => {
    const spans = parseMarkdownInline('use `parse()` and see [docs](https://example.com) for more');
    expect(spans[0]).toMatchObject({ kind: 'styled', text: 'use ' });
    expect(spans[1]).toEqual({ kind: 'code', text: 'parse()' });
    expect(spans[2]).toMatchObject({ kind: 'styled', text: ' and see ' });
    expect(spans[3]).toEqual({ kind: 'link', url: 'https://example.com', label: 'docs' });
    expect(spans[4]).toMatchObject({ kind: 'styled', text: ' for more' });
  });

  it('parses emphasis pairs and nested emphasis', () => {
    const spans = parseMarkdownInline('**bold** and *italic* and __underline__ and ~~strike~~');
    expect(spans[0]).toEqual({ kind: 'styled', text: 'bold', styles: ['bold'] });
    expect(spans[1]).toMatchObject({ kind: 'styled', text: ' and ' });
    expect(spans[2]).toEqual({ kind: 'styled', text: 'italic', styles: ['italic'] });
    expect(spans[4]).toEqual({ kind: 'styled', text: 'underline', styles: ['underline'] });
    expect(spans[6]).toEqual({ kind: 'styled', text: 'strike', styles: ['strike'] });

    // nesting: bold wrapping italic
    const nested = parseMarkdownInline('**outer *inner* rest**');
    expect(nested[0]).toEqual({ kind: 'styled', text: 'outer ', styles: ['bold'] });
    expect(nested[1]).toEqual({ kind: 'styled', text: 'inner', styles: ['bold', 'italic'] });
    expect(nested[2]).toEqual({ kind: 'styled', text: ' rest', styles: ['bold'] });
  });

  it('degrades unbalanced markers to literal text', () => {
    const spans = parseMarkdownInline('a * b and');
    expect(spans.every((s) => s.kind !== 'code' && s.kind !== 'link')).toBe(true);
    expect(spans.filter((s) => s.kind === 'styled' && s.styles.length > 0)).toHaveLength(0);
    expect(spans.map((s) => (s.kind === 'styled' ? s.text : '')).join('')).toBe('a * b and');
  });

  it('converts markdown into Notion rich text with annotations', () => {
    const rich = markdownToNotionRichText('**bold** `code` [label](https://x.y)');
    expect(rich).toHaveLength(5);
    expect(rich[0]!.annotations).toMatchObject({ bold: true });
    expect(rich[0]!.text!.content).toBe('bold');
    expect(rich[2]!.annotations!.code).toBe(true);
    expect(rich[4]!.text).toEqual({ content: 'label', link: { url: 'https://x.y' } });
    expect(rich[4]!.href).toBe('https://x.y');
    expect(markdownToNotionRichText('')).toEqual([]);
  });
});

describe('Notion rich text → markdown', () => {
  it('round-trips styled text through annotations', () => {
    const md = '**bold**, *italic*, ~~gone~~, __under__, `code`, [link](https://example.com/a)';
    const round = notionRichTextToMarkdown(markdownToNotionRichText(md));
    expect(round).toBe(md);
  });

  it('maps mentions to their plain text and equations to code', () => {
    const rich: NotionRichText[] = [
      { type: 'mention', mention: { user: { id: 'u1' } }, plainText: '@Alex' },
      { type: 'equation', equation: { expression: 'e=mc^2' } },
    ];
    const md = notionRichTextToMarkdown(rich);
    expect(md).toContain('@Alex');
    expect(md).toContain('`e=mc^2`');
  });

  it('exposes plain text and the IR projection', () => {
    const rich = markdownToNotionRichText('plain **and bold**');
    expect(notionPlainText(rich)).toBe('plain and bold');
    const spans = notionRichTextToSpans(rich);
    expect(spans).toHaveLength(2);
    expect(renderSpansMarkdown(spans)).toBe('plain **and bold**');
    expect(defaultAnnotations()).toEqual({ bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' });
  });
});

describe('blocks ↔ markdown', () => {
  it('converts markdown documents into Notion block payloads', () => {
    const blocks = markdownToNotionBlocks([
      '# Title',
      '## Subtitle',
      'A **paragraph**.',
      '- bullet one',
      '- bullet two',
      '1. numbered item',
      '- [x] done todo',
      '- [ ] open todo',
      '> quoted line',
      '---',
      '```typescript',
      'const x: number = 1;',
      '```',
    ].join('\n'));
    const types = blocks.map((b) => (b as { type: string }).type);
    expect(types).toEqual([
      'heading_1', 'heading_2', 'paragraph',
      'bulleted_list_item', 'bulleted_list_item',
      'numbered_list_item',
      'to_do', 'to_do',
      'quote', 'divider', 'code',
    ]);
    const code = blocks[10] as { code: { rich_text: NotionRichText[]; language: string } };
    expect(code.code.language).toBe('typescript');
    expect(code.code.rich_text[0]!.text!.content).toBe('const x: number = 1;');
    const todo = blocks[6] as { to_do: { rich_text: NotionRichText[]; checked: boolean } };
    expect(todo.to_do.checked).toBe(true);
    const openTodo = blocks[7] as { to_do: { checked: boolean } };
    expect(openTodo.to_do.checked).toBe(false);
  });

  it('renders block trees back into markdown (nested children indented)', () => {
    const blocks = markdownToNotionBlocks([
      '# Title',
      'Paragraph with **bold**.',
      '- bullet one',
      '- [ ] a todo',
    ].join('\n'));
    // attach a nested child to the bullet (simulating a block-tree walk)
    const bullet = blocks[2] as { bulleted_list_item: { rich_text: NotionRichText[] } };
    void bullet;
    const md = notionBlocksToMarkdown([
      { id: 'b1', type: 'heading_1', hasChildren: false, archived: false, richText: markdownToNotionRichText('Title') },
      {
        id: 'b2',
        type: 'bulleted_list_item',
        hasChildren: true,
        archived: false,
        richText: markdownToNotionRichText('parent item'),
        children: [
          { id: 'b2-1', type: 'to_do', hasChildren: false, archived: false, richText: markdownToNotionRichText('nested todo'), checked: true },
          { id: 'b2-2', type: 'bulleted_list_item', hasChildren: false, archived: false, richText: markdownToNotionRichText('nested bullet') },
        ],
      },
      { id: 'b3', type: 'quote', hasChildren: false, archived: false, richText: markdownToNotionRichText('a quote') },
      { id: 'b4', type: 'divider', hasChildren: false, archived: false },
    ]);
    expect(md).toContain('# Title');
    expect(md).toContain('- parent item');
    expect(md).toContain('  - [x] nested todo');
    expect(md).toContain('  - nested bullet');
    expect(md).toContain('> a quote');
    expect(md).toContain('---');
  });

  it('round-trips the supported block set through markdown', () => {
    const source = [
      '# Heading',
      'A paragraph with `code`.',
      '- bullet a',
      '- bullet b',
      '- [ ] open todo',
      '> quote me',
    ].join('\n');
    const blocks = markdownToNotionBlocks(source);
    // lift the normalized payloads into NotionBlock trees
    const rendered = notionBlocksToMarkdown(
      blocks.map((raw, i) => {
        const rec = raw as { type: string; [key: string]: unknown };
        const payload = rec[rec.type] as { rich_text?: NotionRichText[] } | undefined;
        return {
          id: `b-${i}`,
          type: rec.type,
          hasChildren: false,
          archived: false,
          ...(payload?.rich_text !== undefined ? { richText: payload.rich_text } : {}),
        };
      }),
    );
    expect(rendered).toBe(source);
  });
});
