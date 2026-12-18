import { describe, expect, it } from "vitest";
import { formatLine, localTimestamp } from "../src/logging/format.js";

const base = { ts: "2026-12-20T23:02:10+05:30", level: "INFO", agent: "fixer", event: "STEP", runId: "r-1" } as const;

describe("formatLine", () => {
  it("matches the documented line exactly", () => {
    const line = formatLine({
      ...base,
      jobKey: "AZ12",
      step: "tirion_fix",
      stepIndex: 3,
      stepTotal: 10,
      data: { rule: "typescript:S1128" },
    });
    expect(line).toBe(
      "2026-12-20T23:02:10+05:30 INFO  fixer STEP job=AZ12 step=tirion_fix (3/10) rule=typescript:S1128",
    );
  });

  it("keeps one event on one line", () => {
    const line = formatLine({ ...base, targetId: "t", data: { a: "x\ny", n: 2, e: "" }, reason: "two words" });
    expect(line).not.toContain("\n");
    expect(line).toContain(String.raw`target=t a="x\ny" n=2 e="" reason="two words"`);
  });
});

describe("localTimestamp", () => {
  const date = new Date("2026-12-20T17:32:10.999Z");
  it("writes the offset for both sides of UTC", () => {
    expect(localTimestamp(date, 330)).toBe("2026-12-20T23:02:10+05:30");
    expect(localTimestamp(date, -210)).toBe("2026-12-20T14:02:10-03:30");
    expect(localTimestamp(date, 0)).toBe("2026-12-20T17:32:10+00:00");
  });

  it("uses the machine's offset by default", () => {
    expect(Date.parse(localTimestamp(date))).toBe(Date.parse("2026-12-20T17:32:10Z"));
  });
});
