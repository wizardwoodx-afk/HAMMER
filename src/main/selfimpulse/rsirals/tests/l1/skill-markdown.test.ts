/**
 * Tests for skill.md front-matter serialization: render/parse round-trip,
 * malformed front matter, version-from-doc and metadata extraction.
 */
import { describe, it, expect } from 'vitest';
import {
  renderSkillDoc,
  parseSkillDoc,
  versionFromDoc,
  metadataFromDoc,
  triggerFromBody,
} from '../../src/l1/skill-library/skill-markdown.js';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { candidateJson } from './fakes.js';

function makeEntry() {
  const registry = new SkillRegistry(new MemorySkillStore());
  const parsed = SkillCandidateSchema.safeParse(candidateJson());
  if (!parsed.success) throw new Error(parsed.error.message);
  return registry.createFromCandidate(parsed.data!, ['ep_1']);
}

describe('renderSkillDoc / parseSkillDoc', () => {
  it('round-trips an entry through the skill.md form', async () => {
    const entry = await makeEntry();
    const doc = renderSkillDoc(entry);
    const parsed = parseSkillDoc(doc);
    expect(parsed.frontMatter.name).toBe('retry-http-with-backoff');
    expect(parsed.frontMatter.description).toContain('Retry transient');
    expect(parsed.frontMatter.trigger).toContain('429');
    expect(parsed.frontMatter.version).toBe(1);
    expect(parsed.frontMatter.tags).toEqual(['http', 'retry']);
    expect(parsed.body).toContain('## Procedure');
    expect(parsed.body).toContain('1. Detect 429/5xx.');
  });

  it('quotes values containing colons so parsing stays unambiguous', async () => {
    const entry = await makeEntry();
    const doc = renderSkillDoc(entry);
    const fmLines = doc.split('---')[1];
    expect(fmLines).toContain('trigger:');
    // Re-parsing yields the exact trigger back despite inner punctuation.
    expect(parseSkillDoc(doc).frontMatter.trigger).toBe(entry.metadata.trigger);
  });

  it('marks meta-skills in front matter', () => {
    const doc = [
      '---',
      'name: meta-filter-x',
      'description: filter helper meta skill',
      'trigger: when filtering candidates',
      'version: 1',
      'tags: meta',
      'isMeta: true',
      'metaOperation: filter',
      '---',
      '',
      '# Meta-skill procedure',
      'Drop candidates below the success floor.',
    ].join('\n');
    const parsed = parseSkillDoc(doc);
    expect(parsed.frontMatter.isMeta).toBe(true);
    expect(parsed.frontMatter.metaOperation).toBe('filter');
    const meta = metadataFromDoc(parsed);
    expect(meta.isMeta).toBe(true);
    expect(meta.metaOperation).toBe('filter');
  });

  it('parses docs without front matter as raw body', () => {
    const parsed = parseSkillDoc('# Just a body\nwith lines');
    expect(parsed.body).toContain('Just a body');
    expect(parsed.frontMatter.name).toBe('');
  });

  it('throws on unclosed front matter', () => {
    expect(() => parseSkillDoc('---\nname: x\nno closing delimiter')).toThrow(/unclosed/);
  });
});

describe('versionFromDoc', () => {
  it('builds an incremented version record with digest', () => {
    const doc = parseSkillDoc(
      ['---', 'name: v-skill', 'description: a documented skill body', 'trigger: when testing', 'version: 1', 'tags: t', '---', '', '## Procedure', 'Do the thing.'].join('\n'),
    );
    const version = versionFromDoc(doc, 3, ['ep_9'], 'imported from markdown');
    expect(version.version).toBe(4);
    expect(version.evidenceEpisodes).toEqual(['ep_9']);
    expect(version.changelog).toBe('imported from markdown');
    expect(version.digest).toHaveLength(12);
    expect(version.body).toContain('Do the thing.');
  });
});

describe('metadataFromDoc / triggerFromBody', () => {
  it('extracts importable metadata', () => {
    const doc = parseSkillDoc(
      ['---', 'name: imported-skill', 'description: long enough description here', 'trigger: when importing', 'tags: a, b', 'taskType: web', '---', '', 'body'].join('\n'),
    );
    const meta = metadataFromDoc(doc, 'extraction');
    expect(meta).toMatchObject({ name: 'imported-skill', taskType: 'web', origin: 'extraction' });
    expect(meta.tags).toEqual(['a', 'b']);
  });

  it('triggerFromBody reads the trigger section', () => {
    expect(triggerFromBody('# S\n\n## Trigger\nHTTP 429 seen\n\n## Procedure\n1. wait')).toBe('HTTP 429 seen');
    expect(triggerFromBody('no sections')).toBeNull();
  });
});
