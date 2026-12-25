import { describe, expect, it } from "vitest";
import { aggregateEdits, jobsFromCalls, parseJobOutput } from "./turn-outputs";
import type { LiveToolCall } from "./use-live-session";

function call(tool: string, output: string, extra: Partial<LiveToolCall> = {}): LiveToolCall {
  return { id: `${tool}-${output.length}`, tool, input: "", output, status: "done", durationMs: 0, ...extra };
}

const RUNNING_REPORT = [
  "Job job_1 [running] · started 2026-12-17T10:00:00.000Z · 42 output chars",
  "Command: npm run dev",
  "",
  "VITE ready in 412 ms",
].join("\n");

describe("turn outputs", () => {
  it("parses a real job_output report and nothing else", () => {
    expect(parseJobOutput(RUNNING_REPORT)).toEqual({
      id: "job_1",
      command: "npm run dev",
      status: "running",
      exitCode: null,
      startedAt: "2026-12-17T10:00:00.000Z",
      output: "VITE ready in 412 ms",
    });
    expect(
      parseJobOutput(
        "Job job_2 [failed] exit 2 · started 2026-12-17T10:01:00.000Z · 3 output chars\nCommand: npm test\n\nboom",
      )?.exitCode,
    ).toBe(2);
    expect(parseJobOutput('No such background job "job_9". Background jobs live only in this app run.')).toBeUndefined();
    expect(parseJobOutput("")).toBeUndefined();
  });

  it("keeps the latest report per job and skips non-job calls", () => {
    const later = RUNNING_REPORT.replace("[running]", "[done] exit 0").replace(
      "VITE ready in 412 ms",
      "server closed",
    );
    const jobs = jobsFromCalls([
      call("job_output", RUNNING_REPORT),
      call("read_file", "not a job report"),
      call("job_output", later),
    ]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe("done");
    expect(jobs[0]!.output).toBe("server closed");
  });

  it("merges per-file edit stats across calls", () => {
    const merged = aggregateEdits([
      call("edit_file", "", { edits: [{ path: "src/a.ts", added: 1, removed: 1 }] }),
      call("edit_file", "", { edits: [{ path: "src/a.ts", added: 2, removed: 0 }, { path: "src/b.ts", added: 3, removed: 1 }] }),
      call("read_file", ""),
    ]);
    expect(merged).toEqual([
      { path: "src/a.ts", added: 3, removed: 1 },
      { path: "src/b.ts", added: 3, removed: 1 },
    ]);
  });
});
