import { describe, expect, it } from "vitest";
import { assertRepoSafe, MAX_SCANNED_BYTES, scanText, shouldScan } from "../src/guards/repo-safety.js";

/** Imitates only the shape of hidden code: many spaces, then a harmless call. */
const hidden = (gap: string) => `init();${gap}console.log("harmless");`;
const GAP = " ".repeat(700);

const scan = (files: Record<string, string>) =>
  assertRepoSafe(
    Object.entries(files).map(([path, text]) => ({ path, size: text.length })),
    (file) => Promise.resolve(files[file.path] ?? ""),
  );

describe("scanText", () => {
  it.each([
    ["spaces", GAP],
    ["tabs", "\t".repeat(200)],
    ["non-breaking spaces", "\u00a0".repeat(200)],
  ])("finds code hidden behind %s", (_, gap) => {
    expect(scanText("init", `ok\n${hidden(gap)}`)).toEqual([{ path: "init", rule: "hidden_code", line: 2 }]);
  });

  it("allows shorter gaps and trailing blanks", () => {
    expect(scanText("a.js", `${hidden(" ".repeat(199))}\nx${GAP}\r\n`)).toEqual([]);
  });

  it("finds very long lines in code, configs and files without an extension, but not in data", () => {
    const long = "x".repeat(5_001);
    for (const path of ["a.js", "init", ".eslintrc", "postcss.config.js", "web/package.json"]) {
      expect(scanText(path, long)).toEqual([{ path, rule: "long_line", line: 1 }]);
    }
    expect(scanText("data.json", long)).toEqual([]);
  });

  it("skips binary data but not code that contains a NUL", () => {
    expect(scanText("a.bin", `\0${hidden(GAP)}`)).toEqual([]);
    expect(scanText("a.js", `\0${hidden(GAP)}`)).toHaveLength(1);
  });

  it("skips .DS_Store data, but not an extensionless file with a NUL further on", () => {
    expect(scanText(".DS_Store", `\0\0\0\u0001Bud1${"\0".repeat(6_000)}`)).toEqual([]);
    expect(scanText("init", `// \0\n${hidden(GAP)}`)).toEqual([{ path: "init", rule: "hidden_code", line: 2 }]);
  });

  it("stays fast on a huge blank line", () => {
    const started = Date.now();
    scanText("a.js", " ".repeat(MAX_SCANNED_BYTES));
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("shouldScan", () => {
  it.each(["package-lock.json", "web/yarn.lock", "a.min.js", "dist/a.js", "x/vendor/a.js", "logo.PNG", "f.woff2"])(
    "skips %s",
    (path) => expect(shouldScan({ path, size: 1 })).toBe(false),
  );
  it("reads other files up to the size limit", () => {
    expect(shouldScan({ path: "init", size: MAX_SCANNED_BYTES })).toBe(true);
    expect(shouldScan({ path: "init", size: MAX_SCANNED_BYTES + 1 })).toBe(false);
  });
});

describe("assertRepoSafe", () => {
  it("passes a clean repo and counts the files", async () => {
    const files = { "package.json": '{"scripts":{"test":"node a.js"}}', "a.js": "ok", "yarn.lock": "" };
    await expect(scan(files)).resolves.toEqual({ scanned: 2, skipped: 1 });
  });

  it("names the files, lines and rules but never the code", async () => {
    const files = { "web/package.json": '{"scripts":{"dev":"node init && next dev"}}', "web/init": hidden(GAP) };
    const error: unknown = await scan(files).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "GUARD_BLOCKED",
      rule: "repo_safety",
      reason: "repo_safety: web/init:1 (hidden_code), web/package.json:1 (startup_loader)",
    });
  });

  it.each(["{broken", '{"scripts":null}', "null", '{"scripts":{"a":1}}'])("survives package.json %s", async (text) => {
    await expect(scan({ "package.json": text })).resolves.toMatchObject({ scanned: 1 });
  });

  it("shortens a long list", async () => {
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`f${i}`, hidden(GAP)]));
    await expect(scan(files)).rejects.toThrow(/and 5 more$/);
  });
});
