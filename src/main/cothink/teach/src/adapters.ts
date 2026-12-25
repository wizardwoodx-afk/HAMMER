/**
 * A small representative set of import format adapters.
 *
 * Markdown and JSON cover the two common artifact shapes. Detection scores
 * each adapter's signatures; parsing turns recognized text into a
 * ParsedSkill. More adapters can be added without touching the pipeline.
 */

import { err } from "./types.js";
import {
  asBoolean,
  asRecordArray,
  asString,
  asStringArray,
  clamp01,
  isRecord,
  field,
  finishParsedSkill,
  parseFailure,
  tryParseJson,
} from "./types.js";
import type {
  EvidenceNote,
  FetchedArtifact,
  FieldShape,
  FormatAdapter,
  FormatSignature,
  NormalizationQuirk,
  ParsedSkill,
  ParsedStep,
  SampleArtifact,
  StageResult,
} from "./types.js";
import {
  coerceFieldType,
  firstHeading,
  firstParagraph,
  listItems,
  parseKeyValueLine,
  sectionUnder,
  splitCsvLine,
  splitLines,
  stepFromLine,
  stripMarkdownEmphasis,
} from "./formats.js";

// ---------------------------------------------------------------------------
// Markdown skill adapter
// ---------------------------------------------------------------------------

export const MARKDOWN_SKILL_SIGNATURES: readonly FormatSignature[] = [
  { label: "steps section heading", pattern: "^#{1,3}\\s*(steps|procedure|how\\s+to)", flags: "im", weight: 0.45, scope: "per-line" },
  { label: "triggers line", pattern: "triggers?\\s*:", flags: "i", weight: 0.3, scope: "anywhere" },
  { label: "level-1 heading", pattern: "^#[^#]", weight: 0.25, scope: "per-line" },
  { label: "bulleted or numbered list", pattern: "^\\s*([-*+]|\\d+[.)])\\s+", weight: 0.15, scope: "per-line" },
];

export const MARKDOWN_SKILL_QUIRKS: readonly NormalizationQuirk[] = [
  { formatId: "markdown-skill", quirk: "steps may be numbered or bulleted", handling: "markers are stripped; each item becomes one step" },
  { formatId: "markdown-skill", quirk: "a step may carry a detail after an em dash or colon", handling: "the part before the separator becomes the title, the rest the detail" },
  { formatId: "markdown-skill", quirk: "inputs may be a markdown table", handling: "header and divider rows are skipped; the four content columns become field name, type, required, description" },
  { formatId: "markdown-skill", quirk: "triggers may appear anywhere as Triggers: a, b", handling: "the line is split on commas and semicolons" },
];

export const MARKDOWN_SKILL_SAMPLES: readonly SampleArtifact[] = [
  {
    label: "trip planner with inputs table",
    contentType: "text/markdown",
    text: `# Trip Planner
Plan a day trip around energy and weather.

## Steps
1. Read the weather forecast for the day — note rain windows.
2. List the candidate destinations within 90 minutes.
3. Score each destination by energy cost and interest.
4. Pick the top option and draft the itinerary.

## Inputs
| name | type | required | description |
| ---- | ---- | -------- | ----------- |
| date | string | yes | the day to plan |
| maxTravelMinutes | number | no | travel budget in minutes |

Triggers: trip, plan, itinerary`,
  },
  {
    label: "bare-bones procedure without inputs",
    contentType: "text/markdown",
    text: `# Morning Watering
Keep the balcony plants alive.

## Procedure
- Check the soil of every pot with a finger.
- Water the pots whose soil is dry past the first knuckle.
- Rotate the pots a quarter turn so growth stays even.
- Note any yellowing leaves for the weekend inspection.`,
  },
];

export function parseMarkdownSkill(artifact: FetchedArtifact): StageResult<ParsedSkill> {
  const lines = splitLines(artifact.text);
  const name = firstHeading(lines, 1) ?? "";
  if (name.length === 0) {
    return err(parseFailure("no top-level heading to use as the skill name", 'start the document with "# Skill Name"'));
  }
  const description = firstParagraph(lines);
  const stepLines = listItems(sectionUnder(lines, /^(steps|procedure|how\s+to)\s*$/i));
  if (stepLines.length === 0) {
    return err(
      parseFailure(
        "no steps found under a Steps/Procedure/How-To heading",
        'add a "## Steps" section with numbered or bulleted items',
      ),
    );
  }
  const steps: ParsedStep[] = [];
  stepLines.forEach((line) => {
    const parts = line.split(/\s+\u2014\s+|\s+-\s+|:\s+/);
    const title = parts[0].trim();
    const detail = parts.length > 1 ? parts.slice(1).join(": ").trim() : "";
    steps.push(stepFromLine(steps.length, title, detail));
  });
  const triggers: string[] = [];
  for (const line of lines) {
    const kv = parseKeyValueLine(line);
    if (kv !== null && /^triggers?$/i.test(kv.key)) {
      for (const item of kv.value.split(/[,;]/)) {
        const trimmed = item.trim();
        if (trimmed.length > 0) triggers.push(trimmed);
      }
    }
  }
  const inputs: FieldShape[] = [];
  const tableRows = sectionUnder(lines, /^(inputs?|parameters?)\s*$/i).filter((line) => line.trim().startsWith("|"));
  for (const row of tableRows) {
    const cells = splitCsvLine(row).map((cell) => stripMarkdownEmphasis(cell));
    if (cells.length < 4 || cells[0] === "name" || cells[0].match(/^-+$/)) continue;
    inputs.push(field(cells[0], coerceFieldType(cells[1]), /^(y(es)?|true|required)$/i.test(cells[2]), cells[3]));
  }
  const warnings: string[] = [];
  if (inputs.length === 0) warnings.push("no inputs table found; a generic target input was added");
  if (triggers.length === 0) warnings.push("no triggers line found; triggers were derived from the name");
  const evidence: EvidenceNote[] = [
    { fact: "name", at: `heading "${name}"` },
    { fact: "steps", at: `${stepLines.length} list items under the steps heading` },
  ];
  if (triggers.length > 0) evidence.push({ fact: "triggers", at: `triggers line: ${triggers.join(", ")}` });
  return finishParsedSkill({
    formatId: "markdown-skill",
    name,
    description,
    triggers: triggers.length > 0 ? triggers : [name.toLowerCase()],
    steps,
    inputs: inputs.length > 0 ? inputs : undefined,
    warnings,
    evidence,
    parseConfidence: clamp01(
      0.6 + (inputs.length > 0 ? 0.15 : 0) + (triggers.length > 0 ? 0.1 : 0) + (description.length > 0 ? 0.05 : 0),
    ),
  });
}

export const markdownSkillAdapter: FormatAdapter = {
  id: "markdown-skill",
  displayName: "Markdown Skill",
  description: "Markdown documents with a top heading, a steps section, an optional inputs table, and a triggers line.",
  signatures: MARKDOWN_SKILL_SIGNATURES,
  quirks: MARKDOWN_SKILL_QUIRKS,
  samples: MARKDOWN_SKILL_SAMPLES,
  parse: parseMarkdownSkill,
};

// ---------------------------------------------------------------------------
// JSON skill adapter
// ---------------------------------------------------------------------------

export const JSON_SKILL_SIGNATURES: readonly FormatSignature[] = [
  { label: "json object root", pattern: "^\\s*\\{", weight: 0.35, scope: "start" },
  { label: "skill keys present", pattern: '"(name|title)"\\s*:.*"(steps|triggers)"\\s*:', flags: "s", weight: 0.45, scope: "anywhere" },
  { label: "parses as json", pattern: "", weight: 0.2, scope: "json-shape" },
];

export const JSON_SKILL_QUIRKS: readonly NormalizationQuirk[] = [
  { formatId: "json-skill", quirk: "steps may be strings or objects", handling: "string entries become title-only steps; objects use title plus detail" },
  { formatId: "json-skill", quirk: "inputs may be missing", handling: "a generic target input is added when the inputs array is absent" },
  { formatId: "json-skill", quirk: "field types use loose words like int or bool", handling: "types are coerced onto the canonical field-type vocabulary" },
  { formatId: "json-skill", quirk: "unknown top-level keys are ignored", handling: "only the known skill keys are read; extras are reported as warnings" },
];

export const JSON_SKILL_SAMPLES: readonly SampleArtifact[] = [
  {
    label: "full manifest with typed inputs",
    contentType: "application/json",
    text: `{
  "name": "Invoice Chaser",
  "version": "3.1.0",
  "description": "Draft polite reminder emails for overdue invoices.",
  "triggers": ["invoice", "overdue", "reminder"],
  "steps": [
    { "title": "List overdue invoices", "detail": "filter the ledger for invoices past due" },
    { "title": "Draft the reminder", "detail": "one short paragraph, firm and polite" },
    { "title": "Queue for review", "detail": "attach the draft to the invoice record" }
  ],
  "inputs": [
    { "name": "graceDays", "type": "number", "required": false, "description": "days past due before chasing" },
    { "name": "tone", "type": "enum", "required": false, "description": "reminder tone", "options": ["gentle", "firm"] }
  ]
}`,
  },
  {
    label: "string steps minimal manifest",
    contentType: "application/json",
    text: `{
  "name": "Battery Check",
  "version": "1.0.0",
  "description": "Check every battery-powered device and order replacements.",
  "triggers": ["battery", "devices"],
  "steps": [
    "Walk the house with the tester",
    "Tag every device below 30 percent",
    "Add matching batteries to the shopping list"
  ]
}`,
  },
];

export function parseJsonSkill(artifact: FetchedArtifact): StageResult<ParsedSkill> {
  const root = tryParseJson(artifact.text);
  if (!isRecord(root)) {
    return err(parseFailure('the text is not a JSON object', 'paste a JSON manifest with "name" and "steps" keys'));
  }
  const name = asString(root["name"]) ?? asString(root["title"]) ?? "";
  if (name.length === 0) {
    return err(parseFailure('the JSON object has no name or title key', 'add "name": "Your Skill" at the top level'));
  }
  const steps: ParsedStep[] = [];
  const stepRecords = asRecordArray(root["steps"]) ?? [];
  const stepStrings = asStringArray(root["steps"]);
  for (const record of stepRecords) {
    const title = asString(record["title"]) ?? asString(record["name"]) ?? "";
    if (title.length === 0) continue;
    steps.push(stepFromLine(steps.length, title, asString(record["detail"]) ?? asString(record["description"]) ?? ""));
  }
  if (steps.length === 0 && stepStrings !== null) {
    for (const line of stepStrings) {
      steps.push(stepFromLine(steps.length, line));
    }
  }
  if (steps.length === 0) {
    return err(parseFailure('no steps array found in the JSON', 'add "steps": ["first step", "second step"] or an array of objects'));
  }
  const triggers = asStringArray(root["triggers"]) ?? [];
  const inputs: FieldShape[] = [];
  for (const record of asRecordArray(root["inputs"]) ?? []) {
    const fieldName = asString(record["name"]);
    if (fieldName === null) continue;
    inputs.push(
      field(
        fieldName,
        coerceFieldType(asString(record["type"]) ?? "string"),
        asBoolean(record["required"]) ?? true,
        asString(record["description"]) ?? "",
        asStringArray(record["options"]) ?? undefined,
      ),
    );
  }
  const outputs: FieldShape[] = [];
  for (const record of asRecordArray(root["outputs"]) ?? []) {
    const fieldName = asString(record["name"]);
    if (fieldName === null) continue;
    outputs.push(
      field(
        fieldName,
        coerceFieldType(asString(record["type"]) ?? "object"),
        asBoolean(record["required"]) ?? true,
        asString(record["description"]) ?? "",
      ),
    );
  }
  const knownKeys = new Set(["name", "title", "version", "description", "triggers", "steps", "inputs", "outputs"]);
  const extraKeys = Object.keys(root).filter((key) => !knownKeys.has(key));
  const warnings: string[] = [];
  if (extraKeys.length > 0) warnings.push("ignored unknown top-level keys: " + extraKeys.join(", "));
  const evidence: EvidenceNote[] = [
    { fact: "name", at: 'JSON key "name"' },
    { fact: "steps", at: `${steps.length} entries in the steps array` },
  ];
  return finishParsedSkill({
    formatId: "json-skill",
    name,
    version: asString(root["version"]) ?? undefined,
    description: asString(root["description"]) ?? "",
    triggers,
    steps,
    inputs: inputs.length > 0 ? inputs : undefined,
    outputs: outputs.length > 0 ? outputs : undefined,
    warnings,
    evidence,
    parseConfidence: clamp01(0.65 + (inputs.length > 0 ? 0.1 : 0) + (triggers.length > 0 ? 0.1 : 0)),
  });
}

export const jsonSkillAdapter: FormatAdapter = {
  id: "json-skill",
  displayName: "JSON Skill",
  description: "A JSON manifest with name, version, description, triggers, steps, and typed inputs and outputs.",
  signatures: JSON_SKILL_SIGNATURES,
  quirks: JSON_SKILL_QUIRKS,
  samples: JSON_SKILL_SAMPLES,
  parse: parseJsonSkill,
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const FORMAT_ADAPTERS: readonly FormatAdapter[] = [markdownSkillAdapter, jsonSkillAdapter];
export const FORMAT_IDS: readonly string[] = FORMAT_ADAPTERS.map((adapter) => adapter.id);
export const FORMAT_COUNT: number = FORMAT_ADAPTERS.length;

export function formatAdapter(id: string): FormatAdapter | null {
  return FORMAT_ADAPTERS.find((adapter) => adapter.id === id) ?? null;
}
