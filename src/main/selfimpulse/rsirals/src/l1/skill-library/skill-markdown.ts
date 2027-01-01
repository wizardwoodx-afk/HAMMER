/**
 * skill.md front-matter serialization: round-trips SkillEntry bodies between
 * the markdown-with-YAML-ish-front-matter form (human-editable, prompt
 * friendly) and structured data used by the registry. Pure functions.
 */
import type { SkillEntry, SkillMetadata, SkillVersionRecord } from '../schemas/skill.js';
import { contentDigest } from '../utils.js';

export interface SkillFrontMatter {
  name: string;
  description: string;
  trigger: string;
  version: number;
  tags: string[];
  taskType?: string;
  isMeta?: boolean;
  metaOperation?: string;
}

export interface ParsedSkillDoc {
  frontMatter: SkillFrontMatter;
  body: string;
}

/** Serialize a skill version into a skill.md document with front matter. */
export function renderSkillDoc(entry: SkillEntry): string {
  const active = entry.versions[entry.versions.length - 1];
  const fm: SkillFrontMatter = {
    name: entry.metadata.name,
    description: entry.metadata.description,
    trigger: entry.metadata.trigger,
    version: entry.version,
    tags: entry.metadata.tags,
    ...(entry.metadata.taskType ? { taskType: entry.metadata.taskType } : {}),
    ...(entry.metadata.isMeta ? { isMeta: true, metaOperation: entry.metadata.metaOperation ?? 'filter' } : {}),
  };
  const lines = Object.entries(fm)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => {
      if (Array.isArray(v)) return `${k}: ${v.join(', ')}`;
      if (typeof v === 'string' && (v.includes(':') || v.includes('#'))) return `${k}: "${v}"`;
      return `${k}: ${v}`;
    });
  return [
    '---',
    ...lines,
    '---',
    '',
    active?.body ?? '',
  ].join('\n');
}

/** Parse a skill.md document; throws on missing/unclosed front matter. */
export function parseSkillDoc(text: string): ParsedSkillDoc {
  const trimmed = text.replace(/^\uFEFF/, '');
  if (!trimmed.startsWith('---')) {
    // No front matter: treat the whole text as body with empty metadata.
    return { frontMatter: emptyFrontMatter(), body: trimmed.trim() };
  }
  const end = trimmed.indexOf('\n---', 3);
  if (end === -1) throw new Error('unclosed front matter delimiter in skill doc');
  const fmText = trimmed.slice(3, end).trim();
  const body = trimmed.slice(end + 4).replace(/^\s*\n/, '');
  const frontMatter = parseFrontMatter(fmText);
  return { frontMatter, body: body.trim() };
}

function emptyFrontMatter(): SkillFrontMatter {
  return { name: '', description: '', trigger: '', version: 1, tags: [] };
}

/** Minimal `key: value` front-matter parser (strings, numbers, csv lists). */
function parseFrontMatter(text: string): SkillFrontMatter {
  const fm = emptyFrontMatter();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const sep = t.indexOf(':');
    if (sep === -1) continue;
    const key = t.slice(0, sep).trim();
    let value = t.slice(sep + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    switch (key) {
      case 'name': fm.name = value; break;
      case 'description': fm.description = value; break;
      case 'trigger': fm.trigger = value; break;
      case 'version': fm.version = Number.parseInt(value, 10) || 1; break;
      case 'tags': fm.tags = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      case 'taskType': fm.taskType = value; break;
      case 'isMeta': fm.isMeta = value === 'true'; break;
      case 'metaOperation': fm.metaOperation = value; break;
      default: break; // unknown keys tolerated for forward compatibility
    }
  }
  return fm;
}

/** Build a version record from a parsed doc (digest computed over the body). */
export function versionFromDoc(
  doc: ParsedSkillDoc,
  previousVersion: number,
  evidenceEpisodes: string[],
  changelog: string,
): SkillVersionRecord {
  const version = doc.frontMatter.version || previousVersion + 1;
  return {
    version: Math.max(version, previousVersion + 1),
    body: doc.body || `# Skill: ${doc.frontMatter.name}\n\n(no procedure body)`,
    createdAt: new Date().toISOString(),
    evidenceEpisodes,
    changelog,
    digest: contentDigest(doc.body),
  };
}

/** Metadata from a parsed doc (for imports that bypass the registry). */
export function metadataFromDoc(doc: ParsedSkillDoc, origin: SkillMetadata['origin'] = 'manual'): Partial<SkillMetadata> & Pick<SkillMetadata, 'name' | 'description' | 'trigger'> {
  return {
    name: doc.frontMatter.name,
    description: doc.frontMatter.description,
    trigger: doc.frontMatter.trigger,
    tags: doc.frontMatter.tags,
    ...(doc.frontMatter.taskType ? { taskType: doc.frontMatter.taskType } : {}),
    ...(doc.frontMatter.isMeta
      ? {
          isMeta: true,
          metaOperation: (doc.frontMatter.metaOperation as SkillMetadata['metaOperation']) ?? 'filter',
        }
      : {}),
    origin,
  };
}

/** Extract just the trigger section from a markdown body (no front matter). */
export function triggerFromBody(body: string): string | null {
  const match = /##\s*Trigger\s*\n([\s\S]*?)(?=\n##\s|\n*$)/i.exec(body);
  return match ? match[1].trim() || null : null;
}
