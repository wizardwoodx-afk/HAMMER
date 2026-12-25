"use client";

import { useId, useState } from "react";
import {
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  ListChecks,
  XCircle,
} from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { formatSpan } from "../format";

/* ============================================================================
   AGENT UI · test results
   ----------------------------------------------------------------------------
   One run, read at a glance: the status word, the counted summary (passed /
   failed / skipped / running) and the span, then one section per suite with
   a row per test. A failing row opens to its own message and detail - the
   assertion text is never rewritten. Status is derived from the rows unless
   the caller already knows better; an empty run says it ran nothing.
   ========================================================================= */

export type TestOutcome = "passed" | "failed" | "skipped" | "running" | "error";

export interface TestCaseResult {
  id: string;
  name: string;
  outcome: TestOutcome;
  durationMs?: number;
  /** the failure's headline, shown when the row opens */
  message?: string;
  /** stack or assertion detail, shown verbatim under the message */
  detail?: string;
}

export interface TestSuiteResult {
  id: string;
  name: string;
  tests: TestCaseResult[];
}

export type TestRunStatus = "running" | "passed" | "failed" | "error";

export interface TestResultsSummary {
  total: number;
  passed: number;
  failed: number;
  errored: number;
  skipped: number;
  running: number;
}

export interface TestResultsProps {
  suites: TestSuiteResult[];
  /** overall run state; derived from the suites when omitted */
  status?: TestRunStatus;
  durationMs?: number;
  /** the runner's own complaint (not a test failure) */
  error?: string | null;
  emptyLabel?: string;
  className?: string;
}

export function summarizeTests(suites: TestSuiteResult[]): TestResultsSummary {
  const summary: TestResultsSummary = {
    total: 0,
    passed: 0,
    failed: 0,
    errored: 0,
    skipped: 0,
    running: 0,
  };
  for (const suite of suites) {
    for (const test of suite.tests) {
      summary.total += 1;
      if (test.outcome === "passed") summary.passed += 1;
      else if (test.outcome === "failed") summary.failed += 1;
      else if (test.outcome === "error") summary.errored += 1;
      else if (test.outcome === "skipped") summary.skipped += 1;
      else summary.running += 1;
    }
  }
  return summary;
}

/** The run's own status: a runner error wins, then live rows, then failures. */
export function deriveTestStatus(
  suites: TestSuiteResult[],
  error?: string | null,
): TestRunStatus {
  if (error) return "error";
  const summary = summarizeTests(suites);
  if (summary.running > 0) return "running";
  if (summary.failed > 0 || summary.errored > 0) return "failed";
  return "passed";
}

const STATUS_WORD: Record<TestRunStatus, string> = {
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  error: "Error",
};

const STATUS_CHIP: Record<TestRunStatus, string> = {
  running: "border-ring/25 bg-ring/10 text-foreground/85",
  passed: "border-success/25 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
};

/* The icon bridge marks every SVG aria-hidden, so the outcome's spoken name
   rides a wrapper with role="img" - never the glyph itself. */
function OutcomeGlyph({ outcome }: { outcome: TestOutcome }) {
  if (outcome === "running") {
    return (
      <span
        role="img"
        aria-label="Running"
        className="mt-1 size-1.5 shrink-0 rounded-full bg-ring motion-safe:animate-pulse"
      />
    );
  }
  const label =
    outcome === "passed" ? "Passed" : outcome === "failed" ? "Failed" : outcome === "error" ? "Error" : "Skipped";
  return (
    <span role="img" aria-label={label} className="mt-0.5 flex shrink-0 items-center">
      {outcome === "passed" ? (
        <CircleCheck className="size-3.5 text-success/85" strokeWidth={1.8} />
      ) : outcome === "failed" ? (
        <XCircle className="size-3.5 text-destructive" strokeWidth={1.8} />
      ) : outcome === "error" ? (
        <CircleAlert className="size-3.5 text-destructive" strokeWidth={1.8} />
      ) : (
        <Circle className="size-3 text-muted-foreground" strokeWidth={1.8} />
      )}
    </span>
  );
}

function TestRow({
  test,
  panelId,
  open,
  onToggle,
}: {
  test: TestCaseResult;
  panelId: string;
  open: boolean;
  onToggle: () => void;
}) {
  const expandable = Boolean(test.message || test.detail);
  const body = (
    <>
      <OutcomeGlyph outcome={test.outcome} />
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[length:var(--t-11)]",
          test.outcome === "skipped" ? "text-muted-foreground" : "text-foreground/85",
        )}
      >
        {test.name}
      </span>
      {test.durationMs !== undefined && (
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {formatSpan(test.durationMs)}
        </span>
      )}
      {expandable && (
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-90",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
      )}
    </>
  );

  return (
    <li className="min-w-0">
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-h-7 w-full min-w-0 items-start gap-2 rounded-[var(--shape-chip)] px-1.5 py-1 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
        >
          {body}
        </button>
      ) : (
        <div className="flex min-h-7 min-w-0 items-start gap-2 px-1.5 py-1">{body}</div>
      )}
      {expandable && open && (
        <div
          id={panelId}
          className="ml-6 mr-1.5 mb-1 flex flex-col gap-1 rounded-[var(--shape-chip)] border border-destructive/20 bg-destructive/[0.04] px-2 py-1.5"
        >
          {test.message && (
            <p className="break-words text-[length:var(--t-11)] font-medium leading-relaxed text-destructive">
              {test.message}
            </p>
          )}
          {test.detail && (
            <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {test.detail}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

export function TestResults({
  suites,
  status,
  durationMs,
  error = null,
  emptyLabel = "No tests ran",
  className,
}: TestResultsProps) {
  const uid = useId();
  const [openId, setOpenId] = useState<string | null>(null);
  const summary = summarizeTests(suites);
  const resolved = status ?? deriveTestStatus(suites, error);
  const showStatus = summary.total > 0 || error !== null;

  return (
    <section
      aria-label="Test results"
      className={cn("flex min-w-0 flex-col gap-2.5", className)}
    >
      <header className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <ListChecks className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
          <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Test results</h3>
          {showStatus && (
            <span
              className={cn(
                "rounded-full border px-1.5 py-0.5 text-[length:var(--t-11)] font-medium leading-none",
                STATUS_CHIP[resolved],
              )}
            >
              {STATUS_WORD[resolved]}
            </span>
          )}
        </div>
        {summary.total > 0 && (
          <p className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {summary.passed} passed
            {summary.failed + summary.errored > 0 && ` · ${summary.failed + summary.errored} failed`}
            {summary.skipped > 0 && ` · ${summary.skipped} skipped`}
            {summary.running > 0 && ` · ${summary.running} running`}
            {durationMs !== undefined && ` · ${formatSpan(durationMs)}`}
          </p>
        )}
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-destructive"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      {suites.length === 0 && !error ? (
        <p className="rounded-[var(--shape-control)] border border-dashed border-border/70 px-2.5 py-3 text-[length:var(--t-11)] text-muted-foreground">
          {emptyLabel}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {suites.map((suite) => {
            const counts = summarizeTests([suite]);
            return (
              <section key={suite.id} aria-label={suite.name} className="flex min-w-0 flex-col gap-0.5">
                <header className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border/50 pb-1">
                  <h4 className="min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {suite.name}
                  </h4>
                  <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {counts.passed}/{counts.total}
                    {counts.failed + counts.errored > 0 && (
                      <span className="pl-1 text-destructive">{counts.failed + counts.errored} failed</span>
                    )}
                  </span>
                </header>
                {suite.tests.length === 0 ? (
                  <p className="px-1.5 py-1 text-[length:var(--t-11)] text-muted-foreground">
                    No tests in this suite.
                  </p>
                ) : (
                  <ul className="m-0 flex list-none flex-col p-0">
                    {suite.tests.map((test) => {
                      const panelId = `${uid}-${suite.id}-${test.id}`;
                      return (
                        <TestRow
                          key={test.id}
                          test={test}
                          panelId={panelId}
                          open={openId === panelId}
                          onToggle={() => setOpenId((current) => (current === panelId ? null : panelId))}
                        />
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      {summary.total > 0 && (
        <p className="sr-only">
          {STATUS_WORD[resolved]} run: {summary.passed} passed, {summary.failed + summary.errored} failed,{" "}
          {summary.skipped} skipped, {summary.running} running of {summary.total} tests.
        </p>
      )}
    </section>
  );
}
