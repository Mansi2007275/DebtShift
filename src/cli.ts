import { Command } from "commander";
import type { DoctorOptions } from "./commands/doctor.js";

export interface CliActions {
  doctor(options: DoctorOptions): Promise<number>;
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

  program.command("night").description("run the crew for one night").action(unbuilt("night"));
  program
    .command("once")
    .description("run the loop for one issue")
    .option("--issue <key>", "SonarQube issue key")
    .option("--scout-only", "only print the queue")
    .action(unbuilt("once"));
  program.command("status").description("show the current jobs").action(unbuilt("status"));
  program
    .command("report")
    .description("build the morning report")
    .option("--date <date>", "run date, YYYY-MM-DD")
    .action(unbuilt("report"));
  program
    .command("plug-test")
    .description("kill the crew and prove that it resumes")
    .option("--at-step <step>", "step to kill it at")
    .action(unbuilt("plug-test"));
  program.command("live").description("serve live run data").action(unbuilt("live"));
  program
    .command("not-built <name>", { hidden: true })
    .action((name: string) => actions.setExitCode(actions.notBuilt(name)));
  return program;
}
