import { Link } from "react-router";
import { DataState, EmptyBox, Skeleton } from "../components/DataState";
import { HeroArt } from "../components/HeroArt";
import { Reveal } from "../components/Motion";
import { Pipeline } from "../components/Pipeline";
import { Section } from "../components/Section";
import { StatGrid } from "../components/StatGrid";
import { formatDateTime, formatInt, NOT_RECORDED } from "../lib/format";
import { CREW_REPO_URL } from "../lib/site";
import { headlineStats, measureRows } from "../lib/stats";
import type { ResumeEvidence, RunDetail, RunsResponse } from "../lib/types";
import { useRunDetail, useRuns } from "../lib/useRuns";

const PROBLEMS = [
  {
    title: "It is never urgent",
    body: "A code smell or a small bug never beats a feature for a slot in the sprint, so it waits. Then it waits again.",
  },
  {
    title: "Each fix is small, the pile is not",
    body: "Two minutes here, ten there. Nobody books an afternoon for forty two-minute fixes, so the total only grows.",
  },
  {
    title: "Review time is the real cost",
    body: "A fix is cheap; checking it is not. Changes that arrive untested and ungated make reviewers say no to all of them.",
  },
];

const SAFETY_RULES = [
  { rule: "Never merges.", detail: "There is no code path that merges. Every pull request waits for a person." },
  { rule: "Never pushes to the base branch.", detail: "It pushes only to its own debtshift/ branches." },
  {
    rule: "Tirion never sees a token.",
    detail: "GitHub, SonarQube and Discord secrets are left out of Tirion's environment.",
  },
  {
    rule: "The guard rejects out-of-scope edits.",
    detail:
      "A diff that touches files outside the issue, protected paths, too many files or lines, or that deletes or skips a test is thrown away, not pushed.",
  },
  { rule: "Pull requests stay in the fork.", detail: "Each client is fixed to one repo, so nothing reaches the upstream project." },
];

function latestResume(runs: RunsResponse): ResumeEvidence | null {
  const all = runs.runs.flatMap((run) => run.resumes);
  all.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return all[0] ?? null;
}

function ResumeParagraph({ runs }: { runs: RunsResponse }) {
  const resume = latestResume(runs);
  if (resume === null) {
    return <EmptyBox>No restart has been recorded in the run logs yet.</EmptyBox>;
  }
  const count = runs.runs.reduce((sum, run) => sum + run.resumes.length, 0);
  return (
    <p className="max-w-3xl text-lg leading-relaxed">
      The plug-test kills the crew in the middle of a step and starts it again. The logs show what happened. On{" "}
      <time dateTime={resume.at} className="font-mono text-base">
        {formatDateTime(resume.at)}
      </time>{" "}
      run <span className="font-mono text-base">{resume.runId}</span>{" "}
      {resume.afterCrash ? "started again after a crash: its lock had been left behind by a dead process" : "restarted"}
      {resume.step === null ? "" : ` and picked job ${resume.jobKey ?? NOT_RECORDED} up again at the ${resume.step} step`}
      {resume.skippedDone === null ? "" : `, skipping ${formatInt(resume.skippedDone)} step(s) it had already finished`}.
      Because every step checks whether its side effect already happened, a restart does not open a second pull request
      or push a second commit. {formatInt(count)} restart(s) are recorded across all runs.
    </p>
  );
}

function Results({ detail }: { detail: RunDetail }) {
  if (detail.summary === null) {
    return <EmptyBox>The newest run has no summary.json yet.</EmptyBox>;
  }
  const rows = measureRows(detail.summary);
  return (
    <>
      <StatGrid stats={headlineStats(detail.summary)} />
      <div className="mt-8 grid gap-6 md:grid-cols-[2fr_1fr]">
        <table className="w-full border-collapse text-left text-sm">
          <caption className="kicker mb-3 text-left">SonarQube on the base branch, before and after the night</caption>
          <thead>
            <tr className="border-b border-ink text-xs uppercase tracking-wider text-muted">
              <th scope="col" className="py-2 pr-4 font-medium">Measure</th>
              <th scope="col" className="py-2 pr-4 font-medium">Before</th>
              <th scope="col" className="py-2 font-medium">After</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {rows.map((row) => (
              <tr key={row.label} className="border-b border-rule">
                <th scope="row" className="py-2 pr-4 font-sans font-normal">{row.label}</th>
                <td className="py-2 pr-4">{row.before}</td>
                <td className="py-2">{row.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="self-end text-sm leading-relaxed text-muted">
          Run <span className="font-mono text-ink">{detail.summary.run.id}</span> on{" "}
          <span className="font-mono text-ink">{detail.summary.run.target}</span>, started{" "}
          {formatDateTime(detail.summary.run.startedAt)}. The after numbers only move once a person merges a pull request.{" "}
          <Link to={`/report?run=${detail.id}`} className="text-teal underline">
            Read the full morning report
          </Link>
          .
        </p>
      </div>
    </>
  );
}

export function Home() {
  const runs = useRuns();
  const latestId = runs.state.status === "ready" ? runs.state.data.latestWithSummary : null;
  const detail = useRunDetail(latestId);
  const guardBlocked =
    detail.state.status === "ready" ? (detail.state.data?.summary?.kpis.guardBlocked ?? null) : null;

  return (
    <>
      <section className="grid items-center gap-10 pt-12 md:grid-cols-[1.25fr_1fr] md:pt-20">
        <Reveal>
          <p className="kicker">The overnight engineering crew</p>
          <h1 className="mt-4 font-serif text-5xl leading-[1.02] tracking-tight md:text-7xl">
            Tech debt, paid down while you sleep.
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
            DebtShift takes the small, safe SonarQube issues, has Tirion fix them one at a time, waits for the quality
            gate, and leaves you draft pull requests and an honest report by morning. It never merges anything.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/live" className="btn btn-primary">
              See the live run
            </Link>
            <a href={CREW_REPO_URL} className="btn btn-quiet" rel="noreferrer" target="_blank">
              View on GitHub<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        </Reveal>
        <div className="flex justify-center md:justify-end">
          <HeroArt />
        </div>
      </section>

      <Section id="problem" kicker="The problem" title="Why tech debt piles up">
        <ol className="grid gap-8 md:grid-cols-3">
          {PROBLEMS.map((item, i) => (
            <li key={item.title} className="border-t border-rule pt-4">
              <p className="font-mono text-sm text-teal">{String(i + 1).padStart(2, "0")}</p>
              <h3 className="mt-2 font-serif text-2xl">{item.title}</h3>
              <p className="mt-2 leading-relaxed text-muted">{item.body}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section
        id="how"
        kicker="How it works"
        title="Four agents, one supervisor"
        intro="An Orchestrator supervises four Omega agents and hands work down a fixed line. Each step checks whether it already happened before it does anything, so a crash costs time, never a duplicate."
      >
        <Pipeline demo />
      </Section>

      <Section
        id="results"
        kicker="Real results"
        title="Last night, in numbers"
        intro="Read from the newest summary.json the Reporter wrote. Nothing on this page is typed in by hand."
      >
        <DataState resource={runs} label="runs" skeleton={<Skeleton lines={4} />} empty="No runs have been recorded yet.">
          {() => (
            <DataState
              resource={detail}
              label="latest run"
              skeleton={<Skeleton lines={4} />}
              empty="No run has a summary.json yet."
            >
              {(data) => (data === null ? <EmptyBox /> : <Results detail={data} />)}
            </DataState>
          )}
        </DataState>
      </Section>

      <Section id="safety" kicker="Safety rules" title="What it will never do">
        <ul className="divide-y divide-rule border-y border-rule">
          {SAFETY_RULES.map((item) => (
            <li key={item.rule} className="grid gap-1 py-4 md:grid-cols-[18rem_1fr] md:gap-6">
              <p className="font-serif text-xl">{item.rule}</p>
              <p className="text-muted">
                {item.detail}
                {item.rule.startsWith("The guard") && (
                  <span className="ml-1 font-mono text-sm text-ink">
                    Last night it refused {guardBlocked === null ? NOT_RECORDED : formatInt(guardBlocked)}.
                  </span>
                )}
              </p>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm">
          <Link to="/safety" className="text-teal underline">
            See every skip reason and guard rejection
          </Link>
        </p>
      </Section>

      <Section id="resume" kicker="Crash and resume" title="Pull the plug, nothing breaks">
        <DataState resource={runs} label="restart records" empty="No runs have been recorded yet.">
          {(data) => <ResumeParagraph runs={data} />}
        </DataState>
      </Section>

      <Section id="built" kicker="Built with" title="Three pieces, each doing one job">
        <ul className="flex flex-wrap gap-3">
          {[
            ["Tirion", "writes the fixes"],
            ["Omega", "runs the agents"],
            ["SonarQube", "decides what is good enough"],
          ].map(([name, role]) => (
            <li key={name} className="border border-ink px-4 py-2">
              <span className="font-serif text-xl">{name}</span>
              <span className="ml-2 text-sm text-muted">{role}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
