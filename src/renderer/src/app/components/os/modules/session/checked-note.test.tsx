import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TaskProof } from "@shared/types";
import { CheckedNote, checkedWords } from "./checked-note";

afterEach(cleanup);
const said = { unbacked: [], looked: 0, changed: 0, sent: 0 };
const proof = (more: Partial<TaskProof> = {}): TaskProof => ({ at: "2026-12-24T00:00:00.000Z", journal: { ok: true, records: 0 }, ...more });
const check = (overall: "pass" | "fail", results: Array<"pass" | "fail">) => ({
  id: "v", goalId: "g", goalTitle: "Ship the digest", overall, attempt: 1, verifiedAt: "",
  results: results.map((result, i) => ({ criterionId: `${i}`, description: `Point ${i}`, result, evidenceKind: "none" as const, evidenceSummary: "" })),
});

describe("the checked note", () => {
  it("says nothing about a reply that only talked", () => {
    expect(checkedWords(proof())).toBeNull();
    expect(checkedWords(proof({ said }))).toBeNull();
    expect(checkedWords(proof({ journal: { ok: false, records: 0 } }))).toBeNull();
    render(<CheckedNote proof={proof({ said })} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("puts what needs a look before what went well", () => {
    expect(checkedWords(proof({ said: { ...said, sent: 1, unanswered: 1 } }))?.line).toBe("Not clear whether it went out");
    expect(checkedWords(proof({ said: { ...said, looked: 3, unbacked: ["I sent it."] } }))?.tone).toBe("look");
    expect(checkedWords(proof({ said: { ...said, looked: 3, changed: 1, sent: 2 } }))?.line).toBe("2 sent out, 1 change");
    expect(checkedWords(proof({ journal: { ok: false, records: 3, brokenAt: 2 } }))?.tone).toBe("look");
  });
  it("opens to the points that were checked", () => {
    render(<CheckedNote proof={proof({ verification: check("fail", ["pass", "fail"]) })} />);
    fireEvent.click(screen.getByRole("button", { name: "Checked, 1 of 2 points hold" }));
    expect(screen.getByText("Ship the digest")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Does not hold" })).toBeTruthy();
  });
});
