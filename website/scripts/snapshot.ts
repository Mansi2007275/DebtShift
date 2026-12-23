/**
 * `npm --prefix website run snapshot`: the data of snapshot mode. Copies runs/<date>/summary.json and
 * morning-report.md into website/public/data/runs/<date>/, and writes exactly what the live API would answer
 * (runs.json, runs/<date>.json, prs.json) with the same server functions, so both modes show the same numbers.
 * Everything passes through the crew's redactor first. GitHub is not called: prs.json comes from run files.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadServerContext } from "../../src/server/context.js";
import { buildPrRows } from "../../src/server/lib/prs.js";
import { collectLocalJobs, listRuns, readRunDetail, repoUrlFromRuns } from "../../src/server/lib/run-files.js";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..", "..");
const outDir = resolve(here, "..", "public", "data");

const context = loadServerContext(rootDir);
const write = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(context.redactor.deep(value), null, 2)}\n`);
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, "runs"), { recursive: true });

const runs = listRuns(rootDir);
write(join(outDir, "runs.json"), runs);

for (const run of runs.runs) {
  const detail = readRunDetail(rootDir, run.id);
  if (detail !== undefined) write(join(outDir, "runs", `${run.id}.json`), detail);
  for (const name of ["summary.json", "morning-report.md"]) {
    const from = join(rootDir, "runs", run.id, name);
    if (!existsSync(from)) continue;
    mkdirSync(join(outDir, "runs", run.id), { recursive: true });
    const to = join(outDir, "runs", run.id, name);
    // A copy, but through the redactor like everything else that leaves the machine.
    const text = context.redactor.text(readFileSync(from, "utf8"));
    writeFileSync(to, text);
  }
}

const repoUrl =
  context.target === null ? repoUrlFromRuns(rootDir) : `https://github.com/${context.target.owner}/${context.target.repo}`;
write(
  join(outDir, "prs.json"),
  buildPrRows({
    pulls: null,
    jobs: collectLocalJobs(rootDir),
    branchPrefix: context.branchPrefix,
    repoUrl,
    reason: "snapshot built from run files",
    now: new Date(),
  }),
);

process.stdout.write(`snapshot: ${runs.runs.length} run(s) written to website/public/data\n`);
