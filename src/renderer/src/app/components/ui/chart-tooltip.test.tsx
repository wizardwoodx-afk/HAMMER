import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/* happy-dom has no layout: the responsive container measures 0×0 and renders
   nothing, so the tooltip under test never mounts. Stub only the wrapper. */
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  };
});

import { ChartContainer, ChartTooltipContent } from "./chart";

describe("chart tooltip", () => {
  it("states a zero value instead of hiding it", () => {
    /* a 0 is a measurement, not an absence: `{item.value && …}` dropped it */
    render(
      <ChartContainer config={{ x: { label: "X", color: "#000" } }}>
        <ChartTooltipContent
          active
          label="L"
          payload={[
            { name: "X", dataKey: "x", value: 0, color: "#000", payload: { fill: "#000" } },
          ]}
        />
      </ChartContainer>,
    );
    expect(screen.getByText("0")).toBeTruthy();
  });
});
