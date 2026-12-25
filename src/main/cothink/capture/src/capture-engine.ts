/**
 * Multimodal, local-first life capture bundled by day.
 *
 * Three channels feed one fabric: the eyes channel structures what is on
 * screen, the ears channel reduces locally transcribed speech, and the quick
 * channel takes zero-friction dumps of any modality. Everything lands in a
 * day bundle; deleting a day removes its bundle, facts, and raw segments in
 * one tap.
 */

import { errCode, type Result } from "@co-think/contracts";
import { CaptureChannel } from "./types.js";
import {
  DEFAULT_CAPTURE_OPTIONS,
  MAX_FACTS_FLOOR,
  QUICK_IMPORTANCE,
} from "./defaults.js";
import {
  clamp,
  dayKey,
  makeId,
  round,
  type CaptureBundle,
  type CaptureChannelValue,
  type CaptureId,
  type CaptureSummary,
  type CaptureOptions,
  type DerivedFact,
  type EpochMs,
} from "./types.js";

/** A raw screen observation offered to the eyes channel. */
export interface ScreenObservation {
  readonly at: EpochMs;
  readonly appName: string;
  readonly windowTitle: string;
  readonly visibleText: readonly string[];
  readonly elements?: readonly { readonly label: string; readonly role: string }[];
  /** Source of the observation, defined by the host. */
  readonly source: string;
}

/** A raw audio chunk offered to the ears channel. */
export interface AudioChunk {
  readonly at: EpochMs;
  /** Transcript text for this chunk, transcribed locally by the host. */
  readonly transcript: string;
  readonly speaker?: string;
  readonly contextTitle?: string;
  readonly durationSeconds: number;
}

/** A quick capture of any modality. */
export interface QuickCapture {
  readonly at: EpochMs;
  readonly modality: "text" | "voice" | "photo";
  readonly text: string;
  /** For photos, text extracted by the local vision pipeline. */
  readonly extractedText?: string;
  readonly origin: string;
}

/** Kinds of fact the extractor looks for. */
export const FactKind = {
  Date: "date",
  Deadline: "deadline",
  Decision: "decision",
  ActionItem: "action_item",
  Commitment: "commitment",
  Number: "number",
  Definition: "definition",
  Question: "question",
  Sentiment: "sentiment",
  Entity: "entity",
} as const;
export type FactKindValue = (typeof FactKind)[keyof typeof FactKind];

/** What one one-tap day delete removed. */
export interface DayDeleteResult {
  readonly existed: boolean;
  readonly summariesRemoved: number;
  readonly factsRemoved: number;
  readonly rawSegmentsRemoved: number;
}

/** Bundle statistics. */
export interface BundleStats {
  readonly day: string;
  readonly channels: readonly CaptureChannelValue[];
  readonly summaries: number;
  readonly facts: number;
  readonly rawSegments: number;
}

interface RawSegment {
  readonly at: EpochMs;
  readonly channel: CaptureChannelValue;
  readonly kind: string;
  readonly text: string;
}

/** Validate a screen observation before it is ingested. */
export function validateScreenObservation(
  observation: ScreenObservation,
): Result<ScreenObservation> {
  if (!Number.isFinite(observation.at)) {
    return errCode("common/invalid-input", "A screen observation needs a valid time.");
  }
  if (observation.appName.trim().length === 0 || observation.windowTitle.trim().length === 0) {
    return errCode("common/invalid-input", "A screen observation needs an app and window title.");
  }
  if (!Array.isArray(observation.visibleText)) {
    return errCode("common/invalid-input", "A screen observation needs visible text lines.");
  }
  if (observation.source.trim().length === 0) {
    return errCode("common/invalid-input", "A screen observation needs a source.");
  }
  return { ok: true, value: observation };
}

/** Validate an audio chunk before it is ingested. */
export function validateAudioChunk(chunk: AudioChunk): Result<AudioChunk> {
  if (!Number.isFinite(chunk.at)) {
    return errCode("common/invalid-input", "An audio chunk needs a valid time.");
  }
  if (typeof chunk.transcript !== "string" || chunk.transcript.trim().length === 0) {
    return errCode("common/invalid-input", "An audio chunk needs transcript text.");
  }
  if (!Number.isFinite(chunk.durationSeconds) || chunk.durationSeconds < 0) {
    return errCode("common/invalid-input", "An audio chunk needs a non-negative duration.");
  }
  return { ok: true, value: chunk };
}

/** Validate a quick capture before it is ingested. */
export function validateQuickCapture(capture: QuickCapture): Result<QuickCapture> {
  if (!Number.isFinite(capture.at)) {
    return errCode("common/invalid-input", "A quick capture needs a valid time.");
  }
  if (capture.modality !== "text" && capture.modality !== "voice" && capture.modality !== "photo") {
    return errCode("common/invalid-input", "A quick capture needs a known modality.");
  }
  if (typeof capture.text !== "string") {
    return errCode("common/invalid-input", "A quick capture needs text content.");
  }
  if (capture.origin.trim().length === 0) {
    return errCode("common/invalid-input", "A quick capture needs an origin.");
  }
  return { ok: true, value: capture };
}

/** The multimodal, day-bundled capture fabric. */
export class CaptureEngine {
  private readonly bundles = new Map<string, CaptureBundle>();
  private readonly rawSegments = new Map<string, RawSegment[]>();
  private readonly options: CaptureOptions;
  private counts = { screen: 0, audio: 0, quick: 0, facts: 0, purgedDays: 0 };

  constructor(options?: Partial<CaptureOptions>) {
    this.options = {
      ...DEFAULT_CAPTURE_OPTIONS,
      ...options,
      maxFactsPerDay: Math.max(
        MAX_FACTS_FLOOR,
        options?.maxFactsPerDay ?? DEFAULT_CAPTURE_OPTIONS.maxFactsPerDay,
      ),
    };
  }

  /** Ingest a screen observation into the eyes channel. */
  ingestScreen(observation: ScreenObservation): Result<CaptureSummary | null> {
    const checked = validateScreenObservation(observation);
    if (!checked.ok) return checked;
    if (!this.options.eyesEnabled) return { ok: true, value: null };
    if (
      this.options.eyesExcludedApps.some(
        (p) => p.test(observation.windowTitle) || p.test(observation.appName),
      )
    ) {
      return { ok: true, value: null };
    }
    this.counts.screen++;

    const bundle = this.bundleFor(observation.at);
    const summary: CaptureSummary = {
      channel: CaptureChannel.Eyes,
      title: `${observation.appName}: ${observation.windowTitle}`,
      detail: observation.visibleText.slice(0, 6).join(" · "),
      at: observation.at,
      importance: screenImportance(observation),
    };
    this.attach(bundle, summary);

    const facts = extractFacts(
      observation.visibleText.join("\n"),
      CaptureChannel.Eyes,
      observation.at,
    );
    for (const fact of facts) this.addFact(bundle, fact);
    this.raw(bundle, observation.at, CaptureChannel.Eyes, "screen", summary.title);
    return { ok: true, value: summary };
  }

  /** Ingest a transcribed audio chunk into the ears channel. */
  ingestAudio(chunk: AudioChunk): Result<CaptureSummary | null> {
    const checked = validateAudioChunk(chunk);
    if (!checked.ok) return checked;
    if (!this.options.earsEnabled) return { ok: true, value: null };
    this.counts.audio++;

    const bundle = this.bundleFor(chunk.at);
    const speaker = chunk.speaker ? `${chunk.speaker}: ` : "";
    const summary: CaptureSummary = {
      channel: CaptureChannel.Ears,
      title: chunk.contextTitle ? `Call — ${chunk.contextTitle}` : "Call transcript",
      detail: `${speaker}${chunk.transcript.slice(0, 200)}`,
      at: chunk.at,
      importance: transcriptImportance(chunk),
    };
    this.attach(bundle, summary);

    const facts = extractFacts(chunk.transcript, CaptureChannel.Ears, chunk.at);
    for (const fact of facts) this.addFact(bundle, fact);
    this.raw(
      bundle,
      chunk.at,
      CaptureChannel.Ears,
      "transcript",
      `${speaker}${chunk.transcript}`,
    );
    return { ok: true, value: summary };
  }

  /** Ingest a zero-friction dump into the quick channel. */
  ingestQuick(capture: QuickCapture): Result<CaptureSummary> {
    const checked = validateQuickCapture(capture);
    if (!checked.ok) return checked;
    this.counts.quick++;
    const bundle = this.bundleFor(capture.at);
    const summary: CaptureSummary = {
      channel: CaptureChannel.Quick,
      title: quickTitle(capture),
      detail: capture.text.slice(0, 200),
      at: capture.at,
      importance: QUICK_IMPORTANCE,
    };
    this.attach(bundle, summary);

    const factText = [capture.text, capture.extractedText ?? ""].join("\n");
    const facts = extractFacts(factText, CaptureChannel.Quick, capture.at);
    for (const fact of facts) this.addFact(bundle, fact);
    this.raw(bundle, capture.at, CaptureChannel.Quick, capture.modality, capture.text);
    return { ok: true, value: summary };
  }

  /** Find exam-like dates in a day bundle. */
  findExamLike(day: string): readonly DerivedFact[] {
    const bundle = this.bundles.get(day);
    if (!bundle) return [];
    return bundle.derivedFacts.filter(
      (f) =>
        f.kind === FactKind.Date &&
        /\b(exam|test|midterm|final|deadline|due)\b/i.test(f.statement),
    );
  }

  /** Search derived facts across all days, newest first. */
  searchFacts(
    query: string,
  ): readonly { readonly day: string; readonly fact: DerivedFact }[] {
    const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
    if (terms.length === 0) return [];
    const hits: { day: string; fact: DerivedFact }[] = [];
    for (const bundle of this.bundles.values()) {
      for (const fact of bundle.derivedFacts) {
        const haystack = fact.statement.toLowerCase();
        if (terms.some((t) => haystack.includes(t))) {
          hits.push({ day: bundle.day, fact });
        }
      }
    }
    return hits
      .sort((a, b) => b.fact.extractedAt - a.fact.extractedAt)
      .slice(0, 50);
  }

  /** Get (or create) the bundle for a moment in time. */
  bundleFor(at: EpochMs): CaptureBundle {
    const day = dayKey(at);
    let bundle = this.bundles.get(day);
    if (!bundle) {
      bundle = {
        id: makeId("cap") as CaptureId,
        day,
        channels: [],
        createdAt: at,
        summaries: [],
        derivedFacts: [],
      };
      this.bundles.set(day, bundle);
    }
    return bundle;
  }

  /** Read a day bundle. */
  bundle(day: string): CaptureBundle | undefined {
    return this.bundles.get(day);
  }

  /** Delete a whole day in one call and report what was removed. */
  deleteDay(day: string): DayDeleteResult {
    const bundle = this.bundles.get(day);
    const raw = this.rawSegments.get(day) ?? [];
    const existed = this.bundles.delete(day);
    this.rawSegments.delete(day);
    this.counts.purgedDays++;
    return {
      existed,
      summariesRemoved: bundle?.summaries.length ?? 0,
      factsRemoved: bundle?.derivedFacts.length ?? 0,
      rawSegmentsRemoved: raw.length,
    };
  }

  /** Days with bundles, ascending. */
  days(): readonly string[] {
    return [...this.bundles.keys()].sort();
  }

  /** Stats for one day. */
  bundleStats(day: string): BundleStats | null {
    const bundle = this.bundles.get(day);
    if (!bundle) return null;
    const raw = this.rawSegments.get(day) ?? [];
    return {
      day,
      channels: bundle.channels,
      summaries: bundle.summaries.length,
      facts: bundle.derivedFacts.length,
      rawSegments: raw.length,
    };
  }

  /** Retention pass: drop old raw segments while keeping derived facts. */
  enforceRetention(now: EpochMs): number {
    const cutoff = now - this.options.rawRetentionDays * 86_400_000;
    let dropped = 0;
    for (const [day, segments] of this.rawSegments) {
      const kept = segments.filter((s) => s.at >= cutoff);
      dropped += segments.length - kept.length;
      if (kept.length === 0) {
        this.rawSegments.delete(day);
      } else {
        this.rawSegments.set(day, kept);
      }
    }
    return dropped;
  }

  /** Engine-wide capture counters. */
  diagnostics(): {
    screen: number;
    audio: number;
    quick: number;
    facts: number;
    purgedDays: number;
    days: number;
  } {
    return { ...this.counts, days: this.bundles.size };
  }

  /** Channel enablement state. */
  channelState(): { eyes: boolean; ears: boolean; quick: boolean } {
    return {
      eyes: this.options.eyesEnabled,
      ears: this.options.earsEnabled,
      quick: true,
    };
  }

  private attach(bundle: CaptureBundle, summary: CaptureSummary): void {
    const updated: CaptureBundle = {
      ...bundle,
      channels: [...new Set([...bundle.channels, summary.channel])],
      summaries: [...bundle.summaries, summary]
        .sort((a, b) => a.at - b.at)
        .slice(-500),
    };
    this.bundles.set(bundle.day, updated);
  }

  private addFact(bundle: CaptureBundle, fact: DerivedFact): void {
    const current = this.bundles.get(bundle.day) ?? bundle;
    if (current.derivedFacts.length >= this.options.maxFactsPerDay) return;
    const updated: CaptureBundle = {
      ...current,
      derivedFacts: [...current.derivedFacts, fact],
    };
    this.bundles.set(bundle.day, updated);
    this.counts.facts++;
  }

  private raw(
    bundle: CaptureBundle,
    at: EpochMs,
    channel: CaptureChannelValue,
    kind: string,
    text: string,
  ): void {
    const segments = this.rawSegments.get(bundle.day) ?? [];
    segments.push({ at, channel, kind, text });
    this.rawSegments.set(bundle.day, segments);
  }
}

/** Salience score for a screen observation. */
export function screenImportance(observation: ScreenObservation): number {
  const text = observation.visibleText.join(" ").toLowerCase();
  let score = 0.2;
  if (/\b(due|deadline|exam|submit|assignment)\b/.test(text)) score += 0.4;
  if (/\b(schedule|calendar|meeting)\b/.test(text)) score += 0.2;
  if (/\b(error|failed|urgent)\b/.test(text)) score += 0.2;
  if (observation.elements && observation.elements.length > 8) score += 0.1;
  return clamp(score, 0, 1);
}

/** Salience score for a transcript chunk. */
export function transcriptImportance(chunk: AudioChunk): number {
  const text = chunk.transcript.toLowerCase();
  let score = 0.3;
  if (/\b(we decided|let's go with|action item|i'll|we should)\b/.test(text)) score += 0.3;
  if (/\b(by (monday|tuesday|wednesday|thursday|friday|next week|\d))\b/.test(text)) score += 0.2;
  if (chunk.durationSeconds > 120) score += 0.1;
  return clamp(score, 0, 1);
}

/** Title for a quick capture. */
export function quickTitle(capture: QuickCapture): string {
  const prefix =
    capture.modality === "voice"
      ? "Voice note"
      : capture.modality === "photo"
        ? "Photo note"
        : "Quick note";
  return `${prefix} via ${capture.origin}`;
}

/**
 * Deterministic fact extraction over raw text. Dates, deadlines, decisions,
 * commitments, action items, numbers, definitions, and questions each become
 * a DerivedFact that survives raw reduction.
 */
export function extractFacts(
  text: string,
  channel: CaptureChannelValue,
  at: EpochMs,
): readonly DerivedFact[] {
  const facts: DerivedFact[] = [];
  const sentences = text
    .split(/[.!?;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);

  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();

    const dateMatch =
      lower.match(
        /\b(?:on |by |before )?(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b/,
      ) ?? lower.match(/\b(?:on |by |before )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    if (dateMatch) {
      facts.push(fact(sentence, FactKind.Date, 0.85, channel, at));
    }
    if (/\b(deadline|due|submit|hand in|exam|midterm|final)\b/.test(lower)) {
      facts.push(fact(sentence, FactKind.Deadline, 0.9, channel, at));
    }
    if (/\b(we decided|decided to|let's go with|agreed to|final answer is)\b/.test(lower)) {
      facts.push(fact(sentence, FactKind.Decision, 0.85, channel, at));
    }
    if (/\b(i'll|i will|i promise|i commit|count me in)\b/.test(lower)) {
      facts.push(fact(sentence, FactKind.Commitment, 0.8, channel, at));
    }
    if (/\b(action item|todo|to-do|next step|follow up)\b/.test(lower)) {
      facts.push(fact(sentence, FactKind.ActionItem, 0.8, channel, at));
    }
    if (/\b\d+(?:\.\d+)?\s?(kg|km|miles|pages|dollars|rupees|percent|%|hours|minutes)\b/.test(lower)) {
      facts.push(fact(sentence, FactKind.Number, 0.5, channel, at));
    }
    if (/\b([a-z]{3,}) is (a|an|the) ([a-z ]{3,})\b/.test(lower) && sentence.length < 120) {
      facts.push(fact(sentence, FactKind.Definition, 0.4, channel, at));
    }
    if (sentence.trim().endsWith("?")) {
      facts.push(fact(sentence, FactKind.Question, 0.35, channel, at));
    }
  }

  const seen = new Set<string>();
  return facts.filter((f) => {
    const key = f.statement.toLowerCase().trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Build a DerivedFact. */
function fact(
  statement: string,
  kind: FactKindValue,
  confidenceValue: number,
  channel: CaptureChannelValue,
  at: EpochMs,
): DerivedFact {
  return {
    id: makeId("fact"),
    statement: statement.trim().slice(0, 240),
    kind,
    confidence: round(confidenceValue, 2),
    sourceChannel: channel,
    extractedAt: at,
  };
}
