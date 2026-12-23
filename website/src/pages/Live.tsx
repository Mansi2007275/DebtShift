import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataState, EmptyBox, Skeleton } from "../components/DataState";
import { LogStream } from "../components/LogStream";
import { Pipeline } from "../components/Pipeline";
import { Section } from "../components/Section";
import { StatusPill } from "../components/StatusPill";
import { ApiError, getStatus, startRun, stopRun, subscribeLive, type LiveConnection } from "../lib/api";
import { formatAgo, formatDateTime, formatInt, NOT_RECORDED } from "../lib/format";
import { appendCapped, type LogFilter } from "../lib/live-log";
import { useMode } from "../lib/mode-context";
import type { LiveLine, RunState, StatusResponse } from "../lib/types";
import { useResource } from "../lib/useResource";
import { useRuns } from "../lib/useRuns";

const STATUS_REFRESH_MS = 10_000;
const CHANGE_POLL_MS = 1_500;
const CHANGE_TIMEOUT_MS = 90_000;
const MAX_LINES = 600;

type Action = "start" | "stop";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** After start or stop: ask /api/status until its state is no longer `from`, or give up after 90 seconds. */
async function waitForStateChange(from: RunState): Promise<boolean> {
  const until = Date.now() + CHANGE_TIMEOUT_MS;
  while (Date.now() < until) {
    await sleep(CHANGE_POLL_MS);
    try {
      const status = await getStatus();
      if (status !== null && status.state !== from) return true;
    } catch {
      // Keep asking until the time is up.
    }
  }
  return false;
}

const CONNECTION_TEXT: Record<LiveConnection, string> = {
  connecting: "Connecting to the log…",
  open: "Streaming",
  reconnecting: "Connection lost, reconnecting…",
  unavailable: "Not available in a snapshot",
};

function StatusFacts({ status }: { status: StatusResponse }) {
  const now = Date.now();
  const job = status.currentJob;
  const facts: [string, string][] = [
    ["Run", status.runId ?? NOT_RECORDED],
    ["Current job", job === null ? "none" : `${job.key}${job.rule === null ? "" : ` (${job.rule})`}`],
    [
      "Current step",
      job === null
        ? "none"
        : `${job.step}${job.stepIndex !== null && job.stepTotal !== null ? `, ${job.stepIndex} of ${job.stepTotal}` : ""}`,
    ],
    ["Queue", status.queueSize === null ? NOT_RECORDED : `${formatInt(status.queueSize)} job(s)`],
    ["Last heartbeat", status.lastHeartbeatAt === null ? NOT_RECORDED : formatAgo(status.lastHeartbeatAt, now)],
    ["Last event", formatDateTime(status.lastEventAt)],
  ];
  return (
    <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2 lg:grid-cols-3">
      {facts.map(([label, value]) => (
        <div key={label} className="border-b border-rule py-3">
          <dt className="kicker">{label}</dt>
          <dd className="mt-1 break-words font-mono text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SnapshotNote() {
  const runs = useRuns();
  return (
    <DataState resource={runs} label="latest run" empty="No runs have been recorded yet.">
      {(data) => {
        const latest = data.runs[0];
        if (latest === undefined) return <EmptyBox />;
        return (
          <p className="max-w-2xl leading-relaxed">
            Snapshot of the latest run: <span className="font-mono">{latest.runId ?? latest.id}</span>, started{" "}
            {formatDateTime(latest.startedAt)}, ended {formatDateTime(latest.endedAt)}
            {latest.stoppedBecause === null ? "" : ` (${latest.stoppedBecause})`}. Live status and the log stream need
            the local server: run <code className="font-mono">npm run website</code> on the machine that runs the crew.
          </p>
        );
      }}
    </DataState>
  );
}

export function Live() {
  const mode = useMode();
  const isLive = mode?.mode === "live";
  const status = useResource(getStatus, "status", { intervalMs: STATUS_REFRESH_MS });
  const [lines, setLines] = useState<LiveLine[]>([]);
  const [freshFrom, setFreshFrom] = useState(Number.POSITIVE_INFINITY);
  const [logFile, setLogFile] = useState<string | null>(null);
  const [connection, setConnection] = useState<LiveConnection>("connecting");
  const [filter, setFilter] = useState<LogFilter>("all");
  const [autoScroll, setAutoScroll] = useState(true);
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);

  useEffect(
    () =>
      subscribeLive({
        onConnection: setConnection,
        onReset: (file) => {
          setLogFile(file);
          setLines([]);
          setFreshFrom(Number.POSITIVE_INFINITY);
        },
        onLines: (added) => {
          setLines((old) => appendCapped(old, added, MAX_LINES));
          // The first batch after a (re)connect is the backlog. Only lines after it slide in.
          setFreshFrom((current) => (Number.isFinite(current) ? current : (added.at(-1)?.id ?? 0) + 1));
        },
      }),
    [],
  );

  const current = status.state.status === "ready" ? status.state.data : null;

  const runAction = useCallback(
    async (action: Action) => {
      const before = current?.state ?? "stopped";
      setBusy(true);
      setNotice(null);
      try {
        const result = action === "start" ? await startRun() : await stopRun();
        setConfirm(null);
        if (!result.ok) {
          setNotice({ tone: "warn", text: result.reason ?? "The server refused." });
          return;
        }
        setNotice({ tone: "ok", text: action === "start" ? "Night started. Waiting for it to report…" : "Stopping…" });
        const changed = await waitForStateChange(before);
        status.refresh();
        setNotice(
          changed
            ? { tone: "ok", text: action === "start" ? "The night is running." : "The night has stopped." }
            : { tone: "warn", text: "The status did not change within 90 seconds. Check night.log." },
        );
      } catch (error) {
        setConfirm(null);
        setNotice({ tone: "warn", text: error instanceof ApiError ? error.message : "The request failed." });
      } finally {
        setBusy(false);
      }
    },
    [current?.state, status],
  );

  const running = current !== null && current.state !== "stopped";
  const job = current === null ? null : current.currentJob;
  let activeNote: string | null = null;
  if (job !== null) {
    activeNote = job.stepIndex === null ? job.step : `${job.step} · ${job.stepIndex}/${job.stepTotal ?? "?"}`;
  }

  return (
    <>
      <header className="pt-12 md:pt-16">
        <p className="kicker">Live</p>
        <h1 className="mt-2 font-serif text-5xl leading-tight md:text-6xl">The crew, right now</h1>
      </header>

      {mode === null && <Skeleton lines={3} className="mt-10" />}

      {mode !== null && !isLive && (
        <div className="mt-10">
          <SnapshotNote />
          <Section id="pipeline" kicker="Pipeline" title="The crew's line">
            <Pipeline />
          </Section>
        </div>
      )}

      {isLive && (
        <>
          <Section
            id="status"
            kicker="Status"
            title="Night process"
            aside={current !== null ? <StatusPill state={current.state} /> : undefined}
          >
            <DataState resource={status} label="status" skeleton={<Skeleton lines={3} />}>
              {(data) =>
                data === null ? (
                  <EmptyBox>Status is only available on the local server.</EmptyBox>
                ) : (
                  <>
                    <StatusFacts status={data} />
                    <div className="mt-6 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || running}
                        onClick={() => setConfirm("start")}
                      >
                        Start run
                      </button>
                      <button
                        type="button"
                        className="btn btn-quiet"
                        disabled={busy || !data.startedByServer}
                        onClick={() => setConfirm("stop")}
                      >
                        Stop run
                      </button>
                      {running && !data.startedByServer && (
                        <p className="text-sm text-muted">
                          This night was started elsewhere, so this page will not stop it.
                        </p>
                      )}
                    </div>
                  </>
                )
              }
            </DataState>
            {notice !== null &&
              (notice.tone === "warn" ? (
                <p role="alert" className="mt-4 border-l-2 border-amber bg-amber-soft px-4 py-3 text-sm text-ink">
                  {notice.text}
                </p>
              ) : (
                <p role="status" className="mt-4 text-sm text-teal">
                  {notice.text}
                </p>
              ))}
          </Section>

          <Section id="pipeline" kicker="Pipeline" title="Where the crew is">
            <Pipeline active={current?.stage ?? null} activeNote={activeNote} />
            {current !== null && current.stage === null && (
              <p className="mt-6 text-sm text-muted">No agent is working on a step right now.</p>
            )}
          </Section>

          <Section
            id="log"
            kicker="Log"
            title="Streaming log"
            aside={
              <p className="font-mono text-xs text-muted">
                {CONNECTION_TEXT[connection]}
                {logFile === null ? "" : ` · ${logFile}`}
              </p>
            }
          >
            {connection === "connecting" && lines.length === 0 ? (
              <Skeleton lines={6} />
            ) : (
              <LogStream
                lines={lines}
                freshFrom={freshFrom}
                filter={filter}
                onFilter={setFilter}
                autoScroll={autoScroll}
                onAutoScroll={setAutoScroll}
              />
            )}
          </Section>

          <ConfirmDialog
            open={confirm !== null}
            title={confirm === "start" ? "Start a night run?" : "Stop the night run?"}
            body={
              confirm === "start"
                ? "This runs npm run night on this machine. It works through the queue, opens draft pull requests in the fork, and never merges."
                : "This stops the night process that this page started, with its whole process tree. A restart later resumes where it stopped."
            }
            confirmLabel={confirm === "start" ? "Start run" : "Stop run"}
            busy={busy}
            onCancel={() => setConfirm(null)}
            onConfirm={() => {
              if (confirm !== null) void runAction(confirm);
            }}
          />
        </>
      )}
    </>
  );
}
