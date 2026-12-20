import { Command } from "commander";
import type { DoctorOptions } from "./commands/doctor.js";
import type { NightOptions } from "./commands/night.js";
import type { OnceOptions } from "./commands/once.js";
import type { PlugTestOptions } from "./commands/plug-test.js";
import type { ReportOptions } from "./commands/report.js";

export interface CliActions {
  doctor(options: DoctorOptions): Promise<number>;
  night(options: NightOptions): Promise<number>;
  once(options: OnceOptions): Promise<number>;
  report(options: ReportOptions): Promise<number>;
  plugTest(options: PlugTestOptions): Promise<number>;
  status(): number;
  notBuilt(name: string): number;
  setExitCode(code: number): void;
}

/** Builds the command line. Importing this file has no side effects. */
export function buildProgram(actions: CliActions): Command {
  const program = new Command("debtshift").description("Autonomous overnight engineering crew");
  const unbuilt = (name: string) => () => actions.setExitCode(actions.notBuilt(name));

  program
    .command("doctor")
    .description("check the real setup")
    .option("--target <id>", "check only this target")
    .option("--notify", "also send a Discord test message")
    .action(async (options: DoctorOptions) => actions.setExitCode(await actions.doctor(options)));

  program
    .command("night")
    .description("run the crew for one night with the real agents; run it again after a kill to resume")
    .option("--target <id>", "target to work on")
    .option("--stub", "run the stub Scout and worker instead of the real crew; for tests")
    .option("--stub-limit <n>", "the stub Scout takes at most this many real issues", (v) => Number.parseInt(v, 10))
    .option("--stub-step-seconds <n>", "seconds each stub step takes", Number)
    .option("--exit-when-idle", "end the night when the queue is empty")
    .action(async (options: NightOptions) => actions.setExitCode(await actions.night(options)));
  program
    .command("once")
    .description("run the loop for one issue (only --scout-only is built so far)")
    .option("--target <id>", "target to work on")
    .option("--issue <key>", "SonarQube issue key")
    .option("--scout-only", "only print the real queue")
    .action(async (options: OnceOptions) => actions.setExitCode(await actions.once(options)));
  program
    .command("status")
    .description("show the current jobs")
    .action(() => actions.setExitCode(actions.status()));
  program
    .command("report")
    .description("build the morning report")
    .option("--target <id>", "target to work on")
    .option("--date <date>", "run date, YYYY-MM-DD")
    .option("--refresh-merged", "re-check which reported pull requests GitHub now says are merged")
    .action(async (options: ReportOptions) => actions.setExitCode(await actions.report(options)));
  program
    .command("plug-test")
    .description("kill the crew and prove that it resumes")
    .option("--target <id>", "target to run against")
    .option("--at-step <step>", "step to kill it at")
    .option("--issue <key>", "SonarQube issue key; otherwise the first safe real issue")
    .action(async (options: PlugTestOptions) => actions.setExitCode(await actions.plugTest(options)));
  program.command("live").description("serve live run data").action(unbuilt("live"));
  program
    .command("not-built <name>", { hidden: true })
    .action((name: string) => actions.setExitCode(actions.notBuilt(name)));
  return program;
}
