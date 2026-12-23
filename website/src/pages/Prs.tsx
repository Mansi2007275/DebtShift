import { DataState, Skeleton } from "../components/DataState";
import { Section } from "../components/Section";
import { getPrs } from "../lib/api";
import { formatDateTime, NOT_RECORDED } from "../lib/format";
import type { PrGate, PrRow, PrsResponse, PrStatus } from "../lib/types";
import { useResource } from "../lib/useResource";

const PR_REFRESH_MS = 60_000;

const STATUS_STYLE: Record<PrStatus, string> = {
  Draft: "border-rule-strong text-muted",
  Ready: "border-teal text-teal",
  Closed: "border-rule-strong text-muted line-through",
  Merged: "border-ink text-ink",
};

function GateCell({ gate }: { gate: PrGate | null }) {
  if (gate === null) return <span className="text-muted">{NOT_RECORDED}</span>;
  const passed = gate.status === "OK";
  return (
    <span className="inline-flex flex-col">
      <span className={passed ? "text-teal" : "text-amber"}>{passed ? "Passed" : gate.status}</span>
      {gate.matchesHead === false && <span className="text-xs text-amber">read on an older commit</span>}
      {gate.source === "report" && <span className="text-xs text-muted">from the morning report</span>}
    </span>
  );
}

function Row({ row }: { row: PrRow }) {
  return (
    <tr className="border-b border-rule align-top">
      <td className="py-3 pr-4">
        {row.url === null ? (
          <span className="font-mono">#{row.number}</span>
        ) : (
          <a href={row.url} className="font-mono text-teal underline" target="_blank" rel="noreferrer">
            #{row.number}
            <span className="sr-only"> (opens GitHub in a new tab)</span>
          </a>
        )}
        {row.title !== null && <p className="mt-1 max-w-sm text-sm text-ink">{row.title}</p>}
      </td>
      <td className="py-3 pr-4 font-mono text-sm">{row.rule ?? NOT_RECORDED}</td>
      <td className="py-3 pr-4 font-mono text-sm">
        <GateCell gate={row.gate} />
      </td>
      <td className="py-3 pr-4">
        {row.status === null ? (
          <span className="text-sm text-muted">{NOT_RECORDED}</span>
        ) : (
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[row.status]}`}>
            {row.status}
          </span>
        )}
      </td>
      <td className="py-3 font-mono text-sm">{formatDateTime(row.openedAt)}</td>
    </tr>
  );
}

function SourceNote({ data }: { data: PrsResponse }) {
  if (data.source === "github") {
    return <p className="font-mono text-xs text-muted">From GitHub, {formatDateTime(data.fetchedAt)}. Refreshes every minute.</p>;
  }
  return (
    <p className="max-w-xl text-sm text-amber">
      From the run files only{data.reason === null ? "" : ` (${data.reason})`}: draft or ready status is not recorded
      there.
    </p>
  );
}

export function Prs() {
  const prs = useResource(getPrs, "prs", { intervalMs: PR_REFRESH_MS, isEmpty: (data) => data.rows.length === 0 });

  return (
    <>
      <header className="pt-12 md:pt-16">
        <p className="kicker">Pull requests</p>
        <h1 className="mt-2 font-serif text-5xl leading-tight md:text-6xl">Waiting for a person</h1>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-muted">
          Every pull request DebtShift opened in the fork. None was merged by the crew; a human decides.
        </p>
      </header>

      <Section id="prs" kicker="Table" title="Pull requests from debtshift/ branches">
        <DataState
          resource={prs}
          label="pull requests"
          skeleton={<Skeleton lines={5} />}
          empty="No DebtShift pull requests yet."
        >
          {(data) => (
            <>
              <SourceNote data={data} />
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[40rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-ink text-xs uppercase tracking-wider text-muted">
                      <th scope="col" className="py-2 pr-4 font-medium">Pull request</th>
                      <th scope="col" className="py-2 pr-4 font-medium">Rule</th>
                      <th scope="col" className="py-2 pr-4 font-medium">SonarQube gate</th>
                      <th scope="col" className="py-2 pr-4 font-medium">Status</th>
                      <th scope="col" className="py-2 font-medium">Opened</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((row) => (
                      <Row key={row.number} row={row} />
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </DataState>
      </Section>
    </>
  );
}
