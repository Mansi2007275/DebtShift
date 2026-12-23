import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequestJson } from "../integrations/http.js";
import { isPidAlive } from "../integrations/process.js";
import { buildApp } from "./app.js";
import { loadServerContext } from "./context.js";
import { createPullSource, noPullSource } from "./github-prs.js";
import { CsrfTokens } from "./lib/csrf.js";
import { readLockPid } from "./lib/run-files.js";
import { createRunController } from "./runner.js";

export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 4173;

/** `npm run website`: the local API and the built site on http://127.0.0.1:4173. Never on another interface. */
async function main(): Promise<void> {
  const rootDir = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const port = Number.parseInt(process.env["DEBTSHIFT_WEBSITE_PORT"] ?? "", 10) || DEFAULT_PORT;
  const context = loadServerContext(rootDir);
  const log = (record: object) =>
    process.stdout.write(`${JSON.stringify(context.redactor.deep({ ts: new Date().toISOString(), ...record }))}\n`);

  const pulls =
    context.target === null
      ? noPullSource(context.configProblem ?? "no target configured")
      : createPullSource({
          owner: context.target.owner,
          repo: context.target.repo,
          token: context.githubToken,
          request: createRequestJson({ log }),
        });

  const app = await buildApp({
    rootDir,
    siteDir: join(rootDir, "website", "dist"),
    port,
    context,
    runner: createRunController(rootDir, () => readLockPid(rootDir)),
    pulls,
    csrf: new CsrfTokens(),
    isAlive: isPidAlive,
  });
  await app.listen({ host: HOST, port });
  log({ event: "WEBSITE_LISTENING", url: `http://${HOST}:${port}`, configProblem: context.configProblem });
  void pulls.list();

  const close = () => {
    void app.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}

main().catch((error: unknown) => {
  process.stderr.write(`website server failed to start: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exit(1);
});
