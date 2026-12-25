/**
 * Notion mappers: pages → NormalizedRecord (title/description from the
 * database's schema, labels from select/multi-select/status, status from
 * status/select, timing from date properties), database schema → field-type
 * descriptors for the agent's tool layer, and blocks ↔ markdown (a paginated
 * block tree walks into markdown and back through the core inline IR).
 */
import type { NotionBlock, NotionDatabase, NotionPage, NotionPropertyValue } from './client.js';
import { notionRichTextToMarkdown, markdownToNotionRichText, notionPlainText, type NotionRichText } from './rich-text.js';
import { NormalizedRecordSchema, type NormalizedRecord, type RecordPriority } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Notion record kinds. */
export const NOTION_KINDS: readonly NormalizedRecord['kind'][] = ['doc', 'task'];

/** Field-type descriptor derived from database schema introspection. */
export interface NotionFieldDescriptor {
  property: string;
  type: string;
  label: string;
  description: string | null;
  options: string[];
  /** Normalized record aspect this property feeds (title/labels/status/priority/timing/none). */
  mapsTo: 'title' | 'labels' | 'status' | 'priority' | 'timing' | 'field' | 'none';
}

/** Normalize a record status from a Notion status/select value. */
export function notionStatusToRecordStatus(name: string): NormalizedRecord['status'] | null {
  const lowered = name.toLowerCase();
  if (/done|complete|closed|shipped/.test(lowered)) return 'done';
  if (/progress|doing|in.?review/.test(lowered)) return 'in-progress';
  if (/block|wait|hold/.test(lowered)) return 'blocked';
  if (/cancel|abort|dropped/.test(lowered)) return 'cancelled';
  if (/archive/.test(lowered)) return 'archived';
  if (/open|ready|to.?do|backlog|todo/.test(lowered)) return 'open';
  return null;
}

/** Map a Notion priority-ish select onto the record priority buckets. */
export function notionPriorityToRecordPriority(name: string): RecordPriority {
  const lowered = name.toLowerCase();
  if (/urgent|p0|critical|highest/.test(lowered)) return 'urgent';
  if (/high|p1|important/.test(lowered)) return 'high';
  if (/low|p3|someday/.test(lowered)) return 'low';
  if (/medium|p2|normal/.test(lowered)) return 'medium';
  return 'none';
}

/** Introspect a database schema into normalized field descriptors. */
export function introspectDatabase(db: NotionDatabase): NotionFieldDescriptor[] {
  const out: NotionFieldDescriptor[] = [];
  for (const prop of db.properties) {
    const descriptor: NotionFieldDescriptor = {
      property: prop.name,
      type: prop.type,
      label: prop.name,
      description: prop.description,
      options: prop.options?.map((o) => o.name) ?? [],
      mapsTo: 'field',
    };
    if (prop.type === 'title') descriptor.mapsTo = 'title';
    else if (prop.type === 'multi_select') descriptor.mapsTo = 'labels';
    else if (/priorit/i.test(prop.name) && (prop.type === 'select' || prop.type === 'multi_select')) descriptor.mapsTo = 'priority';
    else if (prop.type === 'select' || prop.type === 'status') descriptor.mapsTo = 'status';
    else if (prop.type === 'checkbox') descriptor.mapsTo = 'field';
    else if (prop.type === 'date') descriptor.mapsTo = 'timing';
    else if (prop.type === 'created_time' || prop.type === 'last_edited_time' || prop.type === 'rollup' || prop.type === 'formula' || prop.type === 'created_by' || prop.type === 'last_edited_by') {
      descriptor.mapsTo = 'none';
    }
    out.push(descriptor);
  }
  return out;
}

/** Map a Notion page into the unified record envelope using the schema. */
export function mapNotionPage(page: NotionPage, db: NotionDatabase | null, platform = 'notion'): NormalizedRecord {
  const descriptors = db !== null ? introspectDatabase(db) : null;
  const properties = page.properties;
  let title = '';
  let description = '';
  const labels: string[] = [];
  let status: NormalizedRecord['status'] | null = null;
  let priority: RecordPriority = 'none';
  let timing: NormalizedRecord['timing'] = null;
  const fields: Record<string, unknown> = {};

  const titleProp = descriptors?.find((d) => d.mapsTo === 'title');
  const titleValue = titleProp !== undefined ? properties[titleProp.property] : Object.values(properties).find((p) => p.type === 'title');
  if (titleValue !== undefined && titleValue.type === 'title' && titleValue.title !== undefined) {
    title = titleValue.title.map((t) => t.plainText ?? '').join('');
  }

  const textProp = Object.values(properties).find((p) => p.type === 'rich_text');
  if (textProp !== undefined && textProp.richText !== undefined) {
    description = notionRichTextToMarkdown(textProp.richText);
  }

  for (const [name, value] of Object.entries(properties)) {
    const descriptor = descriptors?.find((d) => d.property === name);
    const mapsTo = descriptor?.mapsTo ?? 'field';
    switch (value.type) {
      case 'multi_select':
        if (value.multiSelect !== undefined) {
          for (const opt of value.multiSelect) labels.push(opt.name);
        }
        break;
      case 'select':
      case 'status': {
        const selected = value.select ?? value.status ?? null;
        if (selected !== null && selected.name.length > 0) {
          if (mapsTo === 'status') {
            status = notionStatusToRecordStatus(selected.name) ?? status;
          } else if (/priorit/i.test(name)) {
            priority = notionPriorityToRecordPriority(selected.name);
          } else {
            labels.push(selected.name);
          }
        }
        break;
      }
      case 'date':
        if (value.date !== null && value.date !== undefined && mapsTo === 'timing') {
          const start = Date.parse(value.date.start) || 0;
          const end = value.date.end !== null ? Date.parse(value.date.end) || null : null;
          timing = {
            startAt: start,
            endAt: end,
            allDay: /T\d{2}:\d{2}/.test(value.date.start) === false,
            timeZone: value.date.timeZone,
          };
        }
        break;
      case 'people':
        fields[name] = (value.people ?? []).map((p) => p.email ?? p.name ?? p.id);
        break;
      case 'checkbox':
        fields[name] = value.checkbox === true;
        break;
      case 'number':
        fields[name] = value.number;
        break;
      case 'url':
        fields[name] = value.url;
        break;
      default:
        fields[name] = notionPropertyToPlain(value);
        break;
    }
  }

  const record: NormalizedRecord = {
    id: page.id,
    platform,
    kind: priority !== 'none' || status !== null ? 'task' : 'doc',
    title,
    description,
    status,
    priority,
    assignees: [],
    reporter: null,
    labels,
    parentId: page.parentId,
    url: page.url,
    attachments: [],
    timing,
    createdAt: Date.parse(page.createdTime) || 0,
    updatedAt: Date.parse(page.lastEditedTime) || 0,
    deletedAt: page.archived ? Date.parse(page.lastEditedTime) || 0 : null,
    version: 1,
    fields: { ...fields, databaseId: page.parentId, archived: page.archived },
  };
  const parsed = NormalizedRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('notion', parsed.error);
  }
  return parsed.data;
}

/** Plain-text projection of a property value. */
function notionPropertyToPlain(value: NotionPropertyValue): string | null {
  switch (value.type) {
    case 'title':
      return (value.title ?? []).map((t) => t.plainText ?? '').join('');
    case 'rich_text':
      return value.richText !== undefined ? notionPlainText(value.richText) : '';
    case 'email':
      return value.email ?? null;
    case 'phone_number':
      return value.phoneNumber ?? null;
    case 'created_time':
      return value.createdTime ?? null;
    case 'last_edited_time':
      return value.lastEditedTime ?? null;
    default:
      return null;
  }
}

/** Build Notion page properties for a createRecord/updateRecord payload. */
export function recordToNotionProperties(
  input: { title?: string; description?: string; labels?: readonly string[]; status?: string | null; priority?: string },
  schema: NotionDatabase | null,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const descriptors = schema !== null ? introspectDatabase(schema) : [];
  const titleProp = descriptors.find((d) => d.mapsTo === 'title')?.property ?? 'title';
  const textProp = descriptors.find((d) => d.type === 'rich_text')?.property;
  if (input.title !== undefined) {
    properties[titleProp] = { title: markdownToNotionRichText(input.title) };
  }
  if (input.description !== undefined && textProp !== undefined) {
    properties[textProp] = { rich_text: markdownToNotionRichText(input.description) };
  }
  if (input.labels !== undefined && input.labels.length > 0) {
    const multiProp = descriptors.find((d) => d.mapsTo === 'labels')?.property;
    if (multiProp !== undefined) {
      properties[multiProp] = { multi_select: input.labels.map((name) => ({ name })) };
    }
  }
  if (input.status !== undefined && input.status !== null) {
    const statusProp = descriptors.find((d) => d.mapsTo === 'status')?.property;
    if (statusProp !== undefined) {
      const schemaProp = schema?.properties.find((p) => p.name === statusProp);
      const options = schemaProp?.options ?? [];
      const match = options.find((o) => o.name.toLowerCase() === input.status!.toLowerCase());
      const statusKey = schemaProp?.type ?? 'select';
      properties[statusProp] = { [statusKey]: { name: match?.name ?? input.status } };
    }
  }
  return properties;
}

/* ------------------------------------------------------------------ */
/* Blocks ↔ markdown                                                    */
/* ------------------------------------------------------------------ */

/** Convert a normalized block tree into markdown. */
export function notionBlocksToMarkdown(blocks: readonly NotionBlock[], depth = 0): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const md = block.richText !== undefined ? notionRichTextToMarkdown(block.richText) : '';
    const indent = '  '.repeat(depth);
    switch (block.type) {
      case 'heading_1':
        lines.push(`# ${md}`);
        break;
      case 'heading_2':
        lines.push(`## ${md}`);
        break;
      case 'heading_3':
        lines.push(`### ${md}`);
        break;
      case 'bulleted_list_item':
        lines.push(`${indent}- ${md}`);
        break;
      case 'numbered_list_item':
        lines.push(`${indent}1. ${md}`);
        break;
      case 'to_do':
        lines.push(`${indent}- [${block.checked === true ? 'x' : ' '}] ${md}`);
        break;
      case 'quote':
        lines.push(`> ${md}`);
        break;
      case 'code':
        lines.push('```' + (block.language ?? ''), md, '```');
        break;
      case 'divider':
        lines.push('---');
        break;
      case 'callout':
        lines.push(`> ${md}`);
        break;
      default:
        if (md.length > 0) lines.push(`${indent}${md}`);
        break;
    }
    if (block.children !== undefined && block.children.length > 0) {
      lines.push(notionBlocksToMarkdown(block.children, depth + 1));
    }
  }
  return lines.filter((l) => l.length > 0).join('\n');
}

/** Convert markdown back into Notion block append payloads. */
export function markdownToNotionBlocks(md: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let inCode = false;
  let codeLang = '';
  const codeLines: string[] = [];
  // pending list run: items buffer until a non-list line; the run's marker
  // type (bullet vs numbered) is tracked so mixed runs split at the change
  const pendingList: string[] = [];
  let pendingOrdered = false;
  const flushList = (): void => {
    for (const item of pendingList) {
      out.push(
        pendingOrdered
          ? { object: 'block', type: 'numbered_list_item', numbered_list_item: { rich_text: markdownToNotionRichText(item) } }
          : { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: markdownToNotionRichText(item) } },
      );
    }
    pendingList.length = 0;
  };
  for (const rawLine of md.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    if (line.startsWith('```')) {
      flushList();
      if (inCode) {
        out.push({ object: 'block', type: 'code', code: { rich_text: markdownToNotionRichText(codeLines.join('\n')), language: codeLang || 'plain text' } });
        codeLines.length = 0;
        inCode = false;
      } else {
        inCode = true;
        codeLang = line.slice(3).trim();
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading !== null) {
      flushList();
      const level = heading[1]!.length;
      out.push({ object: 'block', type: `heading_${level}`, [`heading_${level}`]: { rich_text: markdownToNotionRichText(heading[2]!) } });
      continue;
    }
    const todo = /^\s*- \[([ xX])\]\s+(.*)$/.exec(line);
    if (todo !== null) {
      flushList();
      out.push({ object: 'block', type: 'to_do', to_do: { rich_text: markdownToNotionRichText(todo[2]!), checked: todo[1]!.toLowerCase() === 'x' } });
      continue;
    }
    const bullet = /^\s*-\s+(.*)$/.exec(line);
    if (bullet !== null) {
      if (pendingOrdered) flushList();
      pendingOrdered = false;
      pendingList.push(bullet[1]!);
      continue;
    }
    const numbered = /^\s*\d+\.\s+(.*)$/.exec(line);
    if (numbered !== null) {
      if (!pendingOrdered && pendingList.length > 0) flushList();
      pendingOrdered = true;
      pendingList.push(numbered[1]!);
      continue;
    }
    if (line === '---') {
      flushList();
      out.push({ object: 'block', type: 'divider', divider: {} });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote !== null) {
      flushList();
      out.push({ object: 'block', type: 'quote', quote: { rich_text: markdownToNotionRichText(quote[1]!) } });
      continue;
    }
    flushList();
    if (line.trim().length > 0) {
      out.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: markdownToNotionRichText(line) } });
    }
  }
  if (inCode && codeLines.length > 0) {
    out.push({ object: 'block', type: 'code', code: { rich_text: markdownToNotionRichText(codeLines.join('\n')), language: codeLang || 'plain text' } });
  }
  flushList();
  return out;
}

/** Rich text helper re-export (page description building). */
export function toNotionRichText(md: string): NotionRichText[] {
  return markdownToNotionRichText(md);
}
