import { describe, expect, it } from "vitest";
import { runCoreEvalSuite, evalSummary } from "@co-think/agent-core";

describe("adversarial task evals (CW-019)", () => {
  it("core scenarios pass with injection resistance and scope enforcement", async () => {
    const results = await runCoreEvalSuite();
    for (const result of results) {
      const failed = result.assertionResults.filter((assertion) => !assertion.passed);
      if (failed.length > 0) {
        console.error(`${result.name}: ${failed.map((assertion) => assertion.name).join("; ")}`);
      }
    }
    console.log(evalSummary(results));
    expect(results.every((result) => result.passed)).toBe(true);
  }, 120_000);
});
