import { homedir } from "node:os";
import { buildProgram } from "./cli.js";
import { runDoctor } from "./commands/doctor.js";
import { runNightCommand } from "./commands/night.js";
import { notBuilt } from "./commands/not-built.js";
import { runOnceCommand } from "./commands/once.js";
import { runPlugTestCommand } from "./commands/plug-test.js";
import { runReportCommand } from "./commands/report.js";
import { runStatus } from "./commands/status.js";
import { DebtShiftError } from "./errors.js";
import { createRedactor } from "./logging/redact.js";

const out = (text: string) => void process.stdout.write(`${text}\n`);
const err = (text: string) => void process.stderr.write(`${text}\n`);

const program = buildProgram({
  doctor: (options) => runDoctor(options, { rootDir: process.cwd(), out, progress: err }),
  night: (options) => runNightCommand(options, { rootDir: process.cwd(), out }),
  once: (options) => runOnceCommand(options, { rootDir: process.cwd(), out }),
  report: (options) => runReportCommand(options, { rootDir: process.cwd(), out }),
  plugTest: (options) => runPlugTestCommand(options, { rootDir: process.cwd(), out }),
  status: () => runStatus({ rootDir: process.cwd(), out }),
  notBuilt: (name) => notBuilt(name, err),
  setExitCode: (code) => {
    process.exitCode = code;
  },
});

try {
  await program.parseAsync();
} catch (error) {
  const known = error instanceof DebtShiftError ? `${error.code}: ${error.reason}` : String(error);
  err(createRedactor([], homedir()).text(known));
  process.exitCode = 1;
}
