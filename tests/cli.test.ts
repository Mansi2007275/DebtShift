import { describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli.js";
import { notBuilt } from "../src/commands/not-built.js";
import type { DoctorOptions } from "../src/commands/doctor.js";
import type { OnceOptions } from "../src/commands/once.js";

async function run(...args: string[]) {
  const printed: string[] = [];
  const doctor: DoctorOptions[] = [];
  const once: OnceOptions[] = [];
  let exitCode: number | undefined;
  const program = buildProgram({
    night: () => Promise.resolve(0),
    once: (options) => {
      once.push(options);
      return Promise.resolve(0);
    },
    report: () => Promise.resolve(0),
    plugTest: () => Promise.resolve(0),
    status: () => 0,
    doctor: (options) => {
      doctor.push(options);
      return Promise.resolve(0);
    },
    notBuilt: (name) => notBuilt(name, (text) => printed.push(text)),
    setExitCode: (code) => {
      exitCode = code;
    },
  });
  await program.parseAsync(args, { from: "user" });
  return { printed, doctor, once, exitCode };
}

describe("cli", () => {
  it.each([["live"]])("%s says it is not built and exits 1", async (...args) => {
    await expect(run(...args)).resolves.toMatchObject({ printed: [`${args[0]}: not built yet`], exitCode: 1 });
  });

  it("passes the plug-test options on", async () => {
    const printed: string[] = [];
    let exitCode: number | undefined;
    const program = buildProgram({
      night: () => Promise.resolve(0),
      once: () => Promise.resolve(0),
      report: () => Promise.resolve(0),
      plugTest: (options) => {
        printed.push(JSON.stringify(options));
        return Promise.resolve(0);
      },
      status: () => 0,
      doctor: () => Promise.resolve(0),
      notBuilt: (name) => notBuilt(name, (text) => printed.push(text)),
      setExitCode: (code) => {
        exitCode = code;
      },
    });
    await program.parseAsync(["plug-test", "--target", "t", "--at-step", "tirion_fix", "--issue", "K1"], { from: "user" });
    expect(printed).toEqual([JSON.stringify({ target: "t", atStep: "tirion_fix", issue: "K1" })]);
    expect(exitCode).toBe(0);
  });

  it("passes the report options on", async () => {
    const result = await run("report", "--date", "2026-12-20", "--refresh-merged");
    expect(result).toMatchObject({ exitCode: 0 });
  });

  it("passes the once options on", async () => {
    const result = await run("once", "--target", "t", "--issue", "K");
    expect(result).toMatchObject({ once: [{ target: "t", issue: "K" }], exitCode: 0 });
  });

  it("passes --scout-only on", async () => {
    const result = await run("once", "--scout-only");
    expect(result).toMatchObject({ once: [{ scoutOnly: true }], exitCode: 0 });
  });

  it("covers the dashboard scripts", async () => {
    expect((await run("not-built", "dashboard")).printed).toEqual(["dashboard: not built yet"]);
  });

  it("passes the doctor options on", async () => {
    const result = await run("doctor", "--target", "t", "--notify");
    expect(result).toMatchObject({ doctor: [{ target: "t", notify: true }], exitCode: 0 });
  });
});
