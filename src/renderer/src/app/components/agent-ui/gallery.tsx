"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ContextMeter } from "./context-meter/context-meter";
import { InlineCitation } from "./inline-citation/inline-citation";
import { SourcesList, type SourceItem } from "./sources-list/sources-list";
import { StackTrace } from "./stack-trace/stack-trace";
import { TestResults, type TestSuiteResult } from "./test-results/test-results";

/* ============================================================================
   AGENT UI · gallery
   ----------------------------------------------------------------------------
   The Motion Lab shelf for the agent-interface patterns: every component
   staged with representative fixture data so its states can be interrogated
   in the running app. Fixtures are specimen data - the components themselves
   hold none.
   ========================================================================= */

const SOURCES: SourceItem[] = [
  {
    id: "kernel",
    title: "Harness kernel: the seven-wall act pipeline",
    locator: "src/main/services/harnessKernel.ts",
    kind: "file",
    snippet:
      "The Policy Gateway evaluates before dispatch and fails closed if unavailable (deny, never dispatch unchecked).",
    meta: "lines 40-118",
  },
  {
    id: "security",
    title: "Security layers that exist and what is wired",
    locator: "docs/SECURITY.md",
    kind: "doc",
    snippet: "Capability tickets attenuate: a child ticket can never widen what its parent held.",
  },
  {
    id: "journal",
    title: "Step journal entry for task_9f2",
    locator: "step-journal/task_9f2.jsonl",
    kind: "memory",
    meta: "3 entries",
  },
];

const TEST_SUITES: TestSuiteResult[] = [
  {
    id: "gateway",
    name: "src/main/services/policyGateway.test.ts",
    tests: [
      { id: "g1", name: "denies a tool below the trust floor", outcome: "passed", durationMs: 12 },
      {
        id: "g2",
        name: "fails closed when the gateway is unavailable",
        outcome: "failed",
        durationMs: 48,
        message: "expected deny but received allow",
        detail:
          "AssertionError: expected 'allow' to be 'deny'\n  at policyGateway.test.ts:212:27\n  at runTest (vitest:1:1)",
      },
      { id: "g3", name: "records the decision hash", outcome: "skipped" },
    ],
  },
  {
    id: "runtime",
    name: "src/main/agent/runtime.test.ts",
    tests: [
      { id: "r1", name: "journals the tool outcome", outcome: "passed", durationMs: 1210 },
      { id: "r2", name: "keeps the run alive while a step streams", outcome: "running" },
    ],
  },
];

/** Specimen cells this gallery stages - Motion Lab mirrors it in its tab count. */
export const AGENT_UI_SPECIMEN_COUNT = 7;

function Specimen({
  name,
  children,
  wide = false,
}: {
  name: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <section
      aria-label={name}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-[var(--shape-surface)] border border-border/60 bg-card/40 p-3",
        wide && "lg:col-span-2",
      )}
    >
      <h4 className="text-[length:var(--t-11)] font-medium text-muted-foreground">{name}</h4>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function AgentUiGallery({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-col gap-6", className)}>
      <header className="flex flex-col gap-1.5">
        <h2 className="text-[length:var(--t-18)] font-semibold tracking-tight text-foreground">
          Agent UI
        </h2>
        <p className="max-w-[70ch] text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Five agent-interface patterns staged with representative data - open, focus,
          expand and toggle each one to interrogate its states.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Specimen name="Context meter">
          <div className="flex flex-wrap items-center gap-2">
            <ContextMeter
              used={12_400}
              capacity={200_000}
              cacheHitPercent={41}
              categories={[
                { id: "messages", label: "Messages", tokens: 6_200 },
                { id: "tools", label: "Tool catalog", tokens: 3_400 },
                { id: "system", label: "System prompt", tokens: 2_800 },
              ]}
              note="Estimated by the app's token estimator; the budget is the engine's compaction budget."
            />
            <ContextMeter used={184_000} capacity={200_000} />
            <ContextMeter used={210_000} capacity={200_000} percent={105} />
            <ContextMeter unknownReason="No task is running in this session yet." />
          </div>
        </Specimen>

        <Specimen name="Sources list">
          <SourcesList sources={SOURCES} />
        </Specimen>

        <Specimen name="Sources list - empty">
          <SourcesList sources={[]} />
        </Specimen>

        <Specimen name="Inline citation in prose">
          <p className="max-w-[62ch] text-[length:var(--t-13)] leading-relaxed text-foreground/90">
            The dispatch seam fails closed before any tool runs
            <InlineCitation
              source={{
                id: "kernel",
                index: 1,
                title: "Harness kernel: the seven-wall act pipeline",
                locator: "src/main/services/harnessKernel.ts:211",
                snippet:
                  "The Policy Gateway evaluates before dispatch and fails closed if unavailable (deny, never dispatch unchecked).",
              }}
              claim="A gateway outage denies the call instead of skipping the check."
            />
            , so a broken gateway can never widen what an agent may do.
          </p>
        </Specimen>

        <Specimen name="Stack trace" wide>
          <StackTrace
            error={{
              name: "TypeError",
              message: "Cannot read properties of undefined (reading 'trustScore')",
              code: "ERR_INVALID_STATE",
            }}
            defaultOpen={1}
            frames={[
              {
                id: "f0",
                functionName: "evaluateToolPolicy",
                file: "src/main/services/policyGateway.ts",
                line: 148,
                column: 22,
                inApp: true,
                source: [
                  { line: 146, text: "  const descriptor = registry.get(toolName)" },
                  { line: 147, text: "  const binding = iam.bindingFor(actor, toolName)" },
                  { line: 148, text: "  if (descriptor.trustScore < binding.minTrust) {" },
                  { line: 149, text: "    return { verdict: 'deny', reason: 'below the trust floor' }" },
                  { line: 150, text: "  }" },
                ],
              },
              {
                id: "f1",
                functionName: "executeToolCall",
                file: "src/main/agent/runtime.ts",
                line: 812,
                column: 9,
                inApp: true,
              },
              {
                id: "f2",
                file: "node_modules/electron/cli.js",
                line: 44,
                inApp: false,
              },
            ]}
          />
        </Specimen>

        <Specimen name="Test results" wide>
          <TestResults suites={TEST_SUITES} durationMs={2_400} />
        </Specimen>

        <Specimen name="Test results - empty run">
          <TestResults suites={[]} />
        </Specimen>
      </div>
    </div>
  );
}
