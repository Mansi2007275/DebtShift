import { NavLink, Outlet } from "react-router";
import { useMode } from "../lib/mode-context";

const NAV = [
  { to: "/", label: "Home", end: true },
  { to: "/live", label: "Live", end: false },
  { to: "/report", label: "Morning report", end: false },
  { to: "/prs", label: "Pull requests", end: false },
  { to: "/safety", label: "Safety", end: false },
] as const;

function ModeBadge() {
  const mode = useMode();
  if (mode === null) {
    return <span className="rounded-full border border-rule px-2.5 py-0.5 font-mono text-xs text-muted">Checking…</span>;
  }
  const live = mode.mode === "live";
  return (
    <span
      className={`rounded-full border px-2.5 py-0.5 font-mono text-xs ${live ? "border-teal text-teal" : "border-amber text-amber"}`}
      title={live ? "Reading the local DebtShift API" : "Reading the published snapshot files"}
    >
      {live ? "Live" : "Snapshot"}
    </span>
  );
}

const TODAY = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

export function Layout() {
  const mode = useMode();
  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:bg-paper focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="mx-auto w-full max-w-6xl px-5 pt-6 md:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>{TODAY.format(new Date())}</span>
          <ModeBadge />
        </div>
        <div className="rule-double mt-3 flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-3 pt-3">
          <NavLink to="/" className="font-serif text-4xl leading-none tracking-tight md:text-5xl">
            DebtShift
          </NavLink>
          <nav aria-label="Main">
            <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {NAV.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `pb-1 ${isActive ? "border-b-2 border-teal text-ink" : "text-muted hover:text-ink"}`
                    }
                  >
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        {mode?.mode === "snapshot" && (
          <p className="mt-3 border-l-2 border-amber bg-amber-soft px-3 py-2 text-sm text-ink">
            Snapshot of the latest run. Live status, the log stream and start/stop are only on the local server.
          </p>
        )}
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-5 pb-20 md:px-8">
        <Outlet />
      </main>

      <footer className="border-t border-rule">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-6 text-sm text-muted md:px-8">
          <p>Built with Tirion · Runs on Omega · Gated by SonarQube</p>
          <p className="font-mono text-xs">Nothing is ever merged automatically.</p>
        </div>
      </footer>
    </div>
  );
}
