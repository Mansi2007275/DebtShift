import { describe, expect, it } from "vitest";
import { createRedactor } from "../src/logging/redact.js";

const HOME = String.raw`C:\Users\someone`;
const redactor = createRedactor(["plain-env-secret", "plain-env-secret-longer", "abc"], HOME);
const tail = "a1B2".repeat(9);

describe("createRedactor", () => {
  it.each([
    `ghp_${tail}`,
    `ghs_${tail}`,
    `github_pat_${tail}_${tail}`,
    `sqp_${tail}`,
    `squ_${tail}`,
    `sk-ant-${tail}`,
    `https://discord.com/api/webhooks/123/${tail}`,
    `https://discordapp.com/api/webhooks/123/${tail}`,
    "plain-env-secret",
    "plain-env-secret-longer",
  ])("removes %s", (secret) => {
    expect(redactor.text(`before ${secret} after`)).toBe("before [redacted] after");
  });

  it("leaves ordinary text and very short values alone", () => {
    expect(redactor.text("abc task-sk-1 rule typescript:S1128")).toBe("abc task-sk-1 rule typescript:S1128");
  });

  it("shortens home paths in every slash style", () => {
    expect(redactor.text(String.raw`C:\Users\someone\x`)).toBe(String.raw`~\x`);
    expect(redactor.text("c:/Users/someone/x")).toBe("~/x");
    expect(redactor.text(String.raw`"C:\\Users\\someone\\x"`)).toBe(String.raw`"~\\x"`);
    expect(redactor.text(String.raw`C:\Users\someone-else`)).toBe(String.raw`C:\Users\someone-else`);
    expect(createRedactor([], "/home/me").text("at /home/me/x")).toBe("at ~/x");
    expect(createRedactor([], "").text("/x")).toBe("/x");
  });

  it("goes through nested objects, arrays and keys without changing the input", () => {
    const input = { a: [{ token: `ghp_${tail}` }], [`ghp_${tail}`]: 1, n: null, b: true };
    expect(redactor.deep(input)).toEqual({ a: [{ token: "[redacted]" }], "[redacted]": 1, n: null, b: true });
    expect(input.a[0]?.token).toBe(`ghp_${tail}`);
  });
});
