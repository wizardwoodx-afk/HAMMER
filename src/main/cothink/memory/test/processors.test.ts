import { describe, expect, it } from "vitest";
import {
  CommitmentExtractor,
  ConfidenceScorer,
  ContradictionResolver,
  DEFAULT_EXTRACTORS,
  DEFAULT_PROCESSORS,
  DEFAULT_RECONCILERS,
  DEFAULT_SCORERS,
  DeadlineExtractor,
  DuplicateMerger,
  EpisodeExtractor,
  FactExtractor,
  InsightExtractor,
  LinkWeaver,
  MEMORY_KINDS,
  NoveltyScorer,
  PersonExtractor,
  PlaceExtractor,
  PreferenceExtractor,
  ProcedureExtractor,
  SalienceScorer,
  candidateOf,
  isExtractor,
  numericClash,
  parseSteps,
  processorCounts,
  processorsByStage,
  resolveMemoryOptions,
} from "@co-think/memory";
import type { MemoryCandidate, MemoryInput, MemoryRecord, ProcessorContext } from "@co-think/memory";
import { NOW, recordOf } from "./fixtures.js";

const OPTIONS = resolveMemoryOptions(undefined);

function inputOf(text: string, overrides: Partial<MemoryInput> = {}): MemoryInput {
  return { text, at: NOW, source: "user-said", ...overrides };
}

function contextOf(existing: readonly MemoryRecord[] = []): ProcessorContext {
  return { now: NOW, options: OPTIONS, existing };
}

function candidateFact(content: string, overrides: Partial<MemoryCandidate> = {}): MemoryCandidate {
  return {
    ...candidateOf(inputOf(content), "fact", content, "test"),
    ...overrides,
  };
}

function kindsFrom(text: string): readonly string[] {
  const out = new Set<string>();
  for (const extractor of DEFAULT_EXTRACTORS) {
    for (const candidate of extractor.extract(inputOf(text), contextOf())) out.add(candidate.kind);
  }
  return [...out].sort();
}

describe("registry", () => {
  it("registers nine extractors, three scorers, and three reconcilers", () => {
    expect(DEFAULT_EXTRACTORS).toHaveLength(9);
    expect(DEFAULT_SCORERS).toHaveLength(3);
    expect(DEFAULT_RECONCILERS).toHaveLength(3);
    expect(DEFAULT_PROCESSORS).toHaveLength(15);
    expect(processorCounts()).toEqual({ extract: 9, score: 3, reconcile: 3, total: 15 });
    expect(processorsByStage("extract")).toHaveLength(9);
    expect(processorsByStage("score")).toHaveLength(3);
    expect(processorsByStage("reconcile")).toHaveLength(3);
    expect(isExtractor(DEFAULT_EXTRACTORS[0]!)).toBe(true);
    expect(isExtractor(DEFAULT_SCORERS[0]!)).toBe(false);
  });

  it("covers every memory kind across the extractors", () => {
    const kinds = kindsFrom(
      "The lease requires 60 days notice. I like tea. I will send the form. I will send the form by Friday. " +
      "I met Alice yesterday. She lives in Berlin. I realized the cache was stale. " +
      "First back up the database, then run the migration. Yesterday I went to the gym.",
    );
    expect(kinds).toEqual([...MEMORY_KINDS].sort());
  });
});

describe("extractors", () => {
  it("extracts plain declarative facts only", () => {
    const extractor = new FactExtractor();
    const facts = extractor.extract(
      inputOf("The lease requires 60 days notice. I like tea. Remind me to call the dentist. Is the room ready?"),
      contextOf(),
    );
    expect(facts).toHaveLength(1);
    expect(facts[0]!.content).toBe("The lease requires 60 days notice.");
    expect(facts[0]!.kind).toBe("fact");
  });

  it("extracts preferences with polarity", () => {
    const extractor = new PreferenceExtractor();
    const out = extractor.extract(inputOf("I like tea. I hate waiting rooms. I prefer mornings. The weather is nice."), contextOf());
    expect(out.map((c) => c.payload.polarity)).toEqual(["like", "dislike", "like"]);
  });

  it("extracts commitments but yields dated ones to the deadline extractor", () => {
    const extractor = new CommitmentExtractor();
    const out = extractor.extract(inputOf("I will send the form. I will send the form by Friday. The sky is blue."), contextOf());
    expect(out).toHaveLength(1);
    expect(out[0]!.content).toBe("I will send the form.");
  });

  it("extracts dated commitments with the due text", () => {
    const extractor = new DeadlineExtractor();
    const out = extractor.extract(inputOf("I will send the form by Friday. The deadline is March 3."), contextOf());
    expect(out).toHaveLength(2);
    expect(out[0]!.kind).toBe("commitment");
    expect(out[0]!.payload.dueText).toBe("Friday");
    expect(out[1]!.payload.dueText).toBe("March 3");
    expect(out[1]!.payload.hasDueDate).toBe(true);
  });

  it("extracts named people and relationship roles once", () => {
    const extractor = new PersonExtractor();
    const out = extractor.extract(inputOf("My friend called. I called Alice and Alice called back."), contextOf());
    expect(out.map((c) => c.content)).toEqual(["Person: my friend", "Person: Alice"]);
    expect(out[0]!.payload.role).toBe("friend");
    expect(out[1]!.payload.name).toBe("Alice");
  });

  it("extracts places from prepositions", () => {
    const extractor = new PlaceExtractor();
    const out = extractor.extract(inputOf("I was at the office. She lives in Berlin."), contextOf());
    expect(out.map((c) => c.content)).toEqual(["Place: office", "Place: Berlin"]);
  });

  it("extracts reflections and marks open questions", () => {
    const extractor = new InsightExtractor();
    const out = extractor.extract(inputOf("I realized the cache was stale. Why did the build fail? The build failed."), contextOf());
    expect(out).toHaveLength(2);
    expect(out[0]!.payload.openQuestion).toBeUndefined();
    expect(out[1]!.payload.openQuestion).toBe(true);
    expect(out[1]!.payload.question).toBe("Why did the build fail?");
  });

  it("extracts procedures with parsed steps", () => {
    const extractor = new ProcedureExtractor();
    const out = extractor.extract(inputOf("First back up the database, then run the migration."), contextOf());
    expect(out).toHaveLength(1);
    expect(out[0]!.kind).toBe("procedure");
    expect(out[0]!.payload.steps).toEqual(["back up the database,", "run the migration."]);
    expect(parseSteps("1. open the file 2. save it")).toHaveLength(2);
    expect(parseSteps("just one step")).toEqual(["just one step"]);
  });

  it("extracts dated past-tense episodes", () => {
    const extractor = new EpisodeExtractor();
    const out = extractor.extract(inputOf("Yesterday I went to the gym. Tomorrow I will go. Last week I finished the report."), contextOf());
    expect(out).toHaveLength(2);
    expect(out[0]!.kind).toBe("episode");
    expect(out[1]!.content).toBe("Last week I finished the report.");
  });
});

describe("scorers", () => {
  it("grades salience from base, specificity, and source", () => {
    const scorer = new SalienceScorer();
    const plain = scorer.refine(candidateFact("Something happened"), contextOf());
    const specific = scorer.refine(candidateFact("Alice owes 42 dollars for the March invoice"), contextOf());
    expect(specific.salience).toBeGreaterThan(plain.salience);
    const inferred = scorer.refine(candidateFact("Alice owes 42 dollars for the March invoice", { source: "inference" }), contextOf());
    expect(inferred.salience).toBeLessThan(specific.salience);
    expect(specific.notes.at(-1)).toContain("salience");
  });

  it("grades confidence from source prior and certainty cues", () => {
    const scorer = new ConfidenceScorer();
    const plain = scorer.refine(candidateFact("The report is done"), contextOf());
    const hedged = scorer.refine(candidateFact("The report is maybe done"), contextOf());
    const firm = scorer.refine(candidateFact("The report is definitely done"), contextOf());
    const question = scorer.refine(candidateFact("Is the report done?"), contextOf());
    expect(hedged.confidence).toBeLessThan(plain.confidence);
    expect(firm.confidence).toBeGreaterThan(plain.confidence);
    expect(question.confidence).toBeLessThan(plain.confidence);
    const tool = scorer.refine(candidateFact("The report is done", { source: "tool" }), contextOf());
    const inferred = scorer.refine(candidateFact("The report is done", { source: "inference" }), contextOf());
    expect(tool.confidence).toBeGreaterThan(inferred.confidence);
  });

  it("discounts salience when memory holds something similar", () => {
    const scorer = new NoveltyScorer();
    const candidate = candidateFact("The blue notebook contains the reading list", { salience: 0.8 });
    const fresh = scorer.refine(candidate, contextOf());
    expect(fresh.salience).toBe(0.8);
    const seen = scorer.refine(
      candidate,
      contextOf([recordOf({ content: "The blue notebook contains the reading list" })]),
    );
    expect(seen.salience).toBeLessThan(0.8);
    expect(seen.notes.at(-1)).toContain("novelty");
  });
});

describe("reconcilers", () => {
  it("quarantines polarity and numeric contradictions", () => {
    const resolver = new ContradictionResolver();
    const like = recordOf({ id: "p1", kind: "preference", content: "I like tea" });
    const dislike = candidateFact("I don't like tea", { kind: "preference" });
    expect(resolver.refine(dislike, contextOf([like])).decision).toBe("quarantine");

    const at3 = recordOf({ id: "f1", kind: "fact", content: "The meeting is at 3" });
    const at5 = candidateFact("The meeting is at 5");
    expect(resolver.refine(at5, contextOf([at3])).decision).toBe("quarantine");
    expect(resolver.refine(at5, contextOf([recordOf({ id: "f2", content: "The meeting is soon" })])).decision).toBe("create");

    expect(numericClash("at 3", "at 5")).toBe(true);
    expect(numericClash("at 3", "no numbers")).toBe(false);
    expect(numericClash("at 3", "at 3")).toBe(false);
  });

  it("merges exact and near duplicates, but never a quarantined candidate", () => {
    const merger = new DuplicateMerger();
    const existing = recordOf({ id: "e1", content: "The blue notebook contains the reading list" });
    const duplicate = candidateFact("The blue notebook contains the reading list");
    const merged = merger.refine(duplicate, contextOf([existing]));
    expect(merged.decision).toBe("merge");
    expect(merged.mergeInto).toBe("e1");

    const parked = merger.refine({ ...duplicate, decision: "quarantine" }, contextOf([existing]));
    expect(parked.decision).toBe("quarantine");

    const unrelated = merger.refine(candidateFact("An entirely different statement about trains"), contextOf([existing]));
    expect(unrelated.decision).toBe("create");
  });

  it("links related records below the merge threshold", () => {
    const weaver = new LinkWeaver();
    const existing = recordOf({ id: "r1", content: "The weekly review happens on Sunday" });
    const candidate = candidateFact("The weekly review moves to Sunday evenings");
    const linked = weaver.refine(candidate, contextOf([existing]));
    expect(linked.links).toContain("r1");

    const duplicate = weaver.refine(candidateFact(existing.content), contextOf([existing]));
    expect(duplicate.links).toEqual([]);
    expect(weaver.refine(candidateFact("unrelated trains and printers"), contextOf([existing])).links).toEqual([]);
  });
});
