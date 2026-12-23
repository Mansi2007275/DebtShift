import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { DataState, EmptyBox, Skeleton } from "../components/DataState";
import { HeartbeatTimeline } from "../components/HeartbeatTimeline";
import { RunPicker } from "../components/RunPicker";
import { Section } from "../components/Section";
import { StatGrid } from "../components/StatGrid";
import { formatDateTime, formatDuration, formatInt, NOT_RECORDED } from "../lib/format";
import { headlineStats, measureRows } from "../lib/stats";
import type { RunDetail } from "../lib/types";
import { useRunDetail, useRuns, useSelectedRun } from "../lib/useRuns";

function RunFacts({ detail }: { detail: RunDetail }) {
  const run = detail.summary?.run;
  const facts: [string, string][] = [
    ["Run", detail.runId ?? NOT_RECORDED],
    ["Target", run?.target ?? NOT_RECORDED],
    ["Started", formatDateTime(run?.startedAt)],
    ["Ended", formatDateTime(run?.endedAt)],
    ["Stopped because", run?.stoppedBecause ?? NOT_RECORDED],
    ["Unattended", formatDuration(run?.unattendedMs)],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-8 md:grid-cols-3">
      {facts.map(([label, value]) => (
        <div key={label} className="border-b border-rule py-3">
          <dt className="kicker">{label}</dt>
          <dd className="mt-1 break-words font-mono text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Resumes({ detail }: { detail: RunDetail }) {
  if (detail.resumes.length === 0) return <p className="text-sm text-muted">No restart was recorded in this run.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {detail.resumes.map((resume) => (
        <li key={`${resume.at}-${resume.jobKey ?? ""}`} className="font-mono">
          {formatDateTime(resume.at)}:{" "}
          {resume.afterCrash ? "started again after a crash" : `resumed job ${resume.jobKey ?? NOT_RECORDED}`}
          {resume.step === null ? "" : ` at ${resume.step}`}
          {resume.skippedDone === null ? "" : `, ${formatInt(resume.skippedDone)} finished step(s) skipped`}
        </li>
      ))}
    </ul>
  );
}

function ReportBody({ detail }: { detail: RunDetail }) {
  const { summary } = detail;
  return (
    <>
      <Section id="stats" kicker="Headline" title="The night in numbers">
        <RunFacts detail={detail} />
        <div className="mt-8">
          {summary === null ? (
            <EmptyBox>{detail.summaryProblem ?? "This run has no summary.json yet."}</EmptyBox>
          ) : (
            <StatGrid stats={headlineStats(summary)} />
          )}
        </div>
        {summary !== null && (
          <table className="mt-8 w-full max-w-2xl border-collapse text-left text-sm">
            <caption className="kicker mb-3 text-left">SonarQube on the base branch</caption>
            <thead>
              <tr className="border-b border-ink text-xs uppercase tracking-wider text-muted">
                <th scope="col" className="py-2 pr-4 font-medium">Measure</th>
                <th scope="col" className="py-2 pr-4 font-medium">Before</th>
                <th scope="col" className="py-2 pr-4 font-medium">After</th>
                <th scope="col" className="py-2 font-medium">Change</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {measureRows(summary).map((row) => (
                <tr key={row.label} className="border-b border-rule">
                  <th scope="row" className="py-2 pr-4 font-sans font-normal">{row.label}</th>
                  <td className="py-2 pr-4">{row.before}</td>
                  <td className="py-2 pr-4">{row.after}</td>
                  <td className="py-2">{row.change === null ? NOT_RECORDED : row.change}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section
        id="heartbeat"
        kicker="Heartbeat"
        title="Was it really awake all night?"
        intro="One mark every few minutes while a night process was alive. A gap means no heartbeat for more than twice the usual interval: the process was stopped, killed or the machine slept. Gaps are shown as they happened."
      >
        <HeartbeatTimeline timeline={detail.timeline} />
        <div className="mt-8">
          <h3 className="kicker mb-2">Restarts</h3>
          <Resumes detail={detail} />
        </div>
      </Section>

      <Section id="report" kicker="Morning report" title="As the Reporter wrote it">
        {detail.reportMarkdown === null ? (
          <EmptyBox>This run has no morning-report.md. The Reporter writes it when a night ends.</EmptyBox>
        ) : (
          <article className="prose-report max-w-3xl">
            <Markdown remarkPlugins={[remarkGfm]}>{detail.reportMarkdown}</Markdown>
          </article>
        )}
      </Section>
    </>
  );
}

export function Report() {
  const runs = useRuns();
  const [selected, select] = useSelectedRun(runs.state.status === "ready" ? runs.state.data : null);
  const detail = useRunDetail(selected);

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-6 pt-12 md:pt-16">
        <div>
          <p className="kicker">Morning report</p>
          <h1 className="mt-2 font-serif text-5xl leading-tight md:text-6xl">What happened overnight</h1>
        </div>
        <DataState resource={runs} label="runs" skeleton={<Skeleton lines={1} className="w-64" />} empty="No runs yet">
          {(data) => (selected === null ? null : <RunPicker runs={data.runs} value={selected} onChange={select} />)}
        </DataState>
      </header>

      {runs.state.status === "ready" && (
        <DataState resource={detail} label="run" skeleton={<Skeleton lines={8} className="mt-16" />} empty="No run selected.">
          {(data) => (data === null ? <EmptyBox /> : <ReportBody detail={data} />)}
        </DataState>
      )}
    </>
  );
}
