import { afterEach, describe, expect, it } from "vitest";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { PRIMARY_AGENT_ID } from "./local-agent";
import { agentForTurn } from "./thread";

const before = useOsBoot.getState().data;
afterEach(() => useOsBoot.setState({ data: before }));

describe("whose name a reply carries", () => {
  it("is the header's agent unless the turn names someone else", () => {
    const agents = [{ id: "a1", name: "Ana" }, { id: "a2", name: "Bo" }] as unknown as OsAgent[];
    useOsBoot.setState({ data: { ...before, agents } });
    expect(agentForTurn({}, "a1").name).toBe("Ana");
    expect(agentForTurn({ agentId: PRIMARY_AGENT_ID }, "a1").name).toBe("Ana");
    expect(agentForTurn({ agentId: "a2" }, "a1").name).toBe("Bo");
  });
});
