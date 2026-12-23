import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { DataState, EmptyBox, Skeleton } from "../components/DataState";
import { RunPicker } from "../components/RunPicker";
import { Section } from "../components/Section";
import { formatInt, humanReason, NOT_RECORDED } from "../lib/format";
import type { ReasonCount, RunDetail } from "../lib/types";
import { useRunDetail, useRuns, useSelectedRun } from "../lib/useRuns";

const INK = "#1C1B19";
const MUTED = "#57534B";
const RULE = "#E7E2D9";
const ROW_HEIGHT = 40;

const LIMITS = [
  "Only issues under the risk threshold are attempted. The score is plain arithmetic over a few signals, so it can miss a risk it has no signal for.",
  "Vulnerabilities and security hotspots always go to a human, whatever their score.",
  "A green quality gate means SonarQube is satisfied, not that the change is right. A person still reviews every PR.",
  "The 'after' SonarQube numbers only move once a person merges. The crew never does.",
  "Model spend is an estimate until the provider reports real usage.",
  "Pull requests are listed from the first page of 100 on GitHub.",
];

/** One series, so no legend: the axis names each bar, the table below gives exact counts. */
function ReasonChart({ data, color, label }: { data: ReasonCount[]; color: string; label: string }) {
  const rows = data.map((item) => ({ label: humanReason(item.reason), count: item.count }));
  return (
    <figure>
      <div style={{ height: Math.max(120, rows.length * ROW_HEIGHT + 40) }} role="img" aria-label={`${label}, also listed in the table below`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, bottom: 4, left: 8 }} barCategoryGap={10}>
            <CartesianGrid horizontal={false} stroke={RULE} />
            <XAxis
              type="number"
              allowDecimals={false}
              tick={{ fill: MUTED, fontSize: 12, fontFamily: "JetBrains Mono" }}
              axisLine={{ stroke: RULE }}
              tickLine={false}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={190}
              tick={{ fill: INK, fontSize: 13 }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              cursor={{ fill: "#F1EDE5" }}
              contentStyle={{ background: "#FFFDF9", border: `1px solid ${RULE}`, borderRadius: 2, color: INK }}
              formatter={(value) => [String(value), "jobs"]}
            />
            <Bar dataKey="count" fill={color} radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-teal underline">{label} as a table</summary>
        <table className="mt-2 w-full max-w-md border-collapse text-left">
          <thead>
            <tr className="border-b border-ink text-xs uppercase tracking-wider text-muted">
              <th scope="col" className="py-2 pr-4 font-medium">Reason</th>
              <th scope="col" className="py-2 font-medium">Jobs</th>
            </tr>
          </thead>
          <tbody>
            {data.map((item) => (
              <tr key={item.reason} className="border-b border-rule">
                <td className="py-2 pr-4 font-mono">{item.reason}</td>
                <td className="py-2 font-mono">{item.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function SafetyBody({ detail }: { detail: RunDetail }) {
  const { safety } = detail;
  const source =
    safety.source === "summary" ? "summary.json" : safety.source === "events" ? "events.jsonl (no summary yet)" : null;
  const totals: [string, number | null][] = [
    ["Skipped", safety.totals.skipped],
    ["Refused by the guard", safety.totals.guardBlocked],
    ["Left for a human", safety.totals.needsHuman],
  ];
  return (
    <>
      <dl className="grid grid-cols-3 border-l border-t border-rule">
        {totals.map(([label, value]) => (
          <div key={label} className="border-b border-r border-rule px-4 py-4">
            <dt className="text-xs font-medium uppercase tracking-wider text-muted">{label}</dt>
            <dd className="mt-2 font-mono text-3xl">{value === null ? NOT_RECORDED : formatInt(value)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 font-mono text-xs text-muted">Source: {source ?? NOT_RECORDED}</p>

      <div className="mt-10 grid gap-12 lg:grid-cols-2">
        <div>
          <h3 className="font-serif text-2xl">Why jobs were skipped</h3>
          <div className="mt-4">
            {safety.skipReasons.length === 0 ? (
              <EmptyBox>No job was skipped in this run.</EmptyBox>
            ) : (
              <ReasonChart data={safety.skipReasons} color="#0F766E" label="Skip reasons" />
            )}
          </div>
        </div>
        <div>
          <h3 className="font-serif text-2xl">Edits the guard refused</h3>
          <div className="mt-4">
            {safety.guardRejections.length === 0 ? (
              <EmptyBox>The guard refused no edit in this run.</EmptyBox>
            ) : (
              <ReasonChart data={safety.guardRejections} color="#B45309" label="Guard rejections" />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export function Safety() {
  const runs = useRuns();
  const [selected, select] = useSelectedRun(runs.state.status === "ready" ? runs.state.data : null);
  const detail = useRunDetail(selected);

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-6 pt-12 md:pt-16">
        <div>
          <p className="kicker">Safety</p>
          <h1 className="mt-2 font-serif text-5xl leading-tight md:text-6xl">What it chose not to do</h1>
        </div>
        <DataState resource={runs} label="runs" skeleton={<Skeleton lines={1} className="w-64" />} empty="No runs yet">
          {(data) => (selected === null ? null : <RunPicker runs={data.runs} value={selected} onChange={select} />)}
        </DataState>
      </header>

      <Section id="reasons" kicker="Skips and refusals" title="Every no, with its reason">
        {runs.state.status === "ready" ? (
          <DataState resource={detail} label="run" skeleton={<Skeleton lines={6} />} empty="No run selected.">
            {(data) => (data === null ? <EmptyBox /> : <SafetyBody detail={data} />)}
          </DataState>
        ) : (
          <DataState resource={runs} label="runs" empty="No runs have been recorded yet.">
            {() => null}
          </DataState>
        )}
      </Section>

      <Section id="limits" kicker="Honest limits" title="What DebtShift does not promise">
        <ol className="max-w-3xl list-decimal space-y-3 pl-5 leading-relaxed">
          {LIMITS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
      </Section>
    </>
  );
}
