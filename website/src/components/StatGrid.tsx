import { formatInt } from "../lib/format";
import type { HeadlineStat } from "../lib/stats";
import { CountUp } from "./Motion";

/** The headline numbers of one summary.json, set like the figures box of a newspaper. */
export function StatGrid({ stats }: { stats: readonly HeadlineStat[] }) {
  return (
    <dl className="grid grid-cols-2 border-t border-l border-rule md:grid-cols-4">
      {stats.map((stat) => (
        <div key={stat.id} className="border-b border-r border-rule px-4 py-5 md:px-5">
          <dt className="text-xs font-medium uppercase tracking-wider text-muted">{stat.label}</dt>
          <dd className="mt-2 font-mono text-3xl tabular-nums text-ink md:text-4xl">
            {stat.value === null || stat.display !== formatInt(stat.value) ? (
              <StatText stat={stat} />
            ) : (
              <CountUp value={stat.value} format={formatInt} />
            )}
          </dd>
          {stat.note !== null && <dd className="mt-1 text-xs text-muted">{stat.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function StatText({ stat }: { stat: HeadlineStat }) {
  if (stat.value === null) return <>{stat.display}</>;
  // A number with a unit ("2 min"): count the number, keep the unit.
  const unit = stat.display.slice(formatInt(stat.value).length);
  return (
    <>
      <CountUp value={stat.value} format={formatInt} />
      <span className="text-lg text-muted">{unit}</span>
    </>
  );
}
