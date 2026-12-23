import { useSearchParams } from "react-router";
import { getRun, getRuns } from "./api";
import { pickRunId } from "./mode";
import type { RunDetail, RunsResponse } from "./types";
import { useResource, type Resource } from "./useResource";

export function useRuns(): Resource<RunsResponse> {
  return useResource(getRuns, "runs", { isEmpty: (data) => data.runs.length === 0 });
}

/** One run's detail, or an empty state while there is no run id to ask for. */
export function useRunDetail(id: string | null): Resource<RunDetail | null> {
  return useResource<RunDetail | null>(() => (id === null ? Promise.resolve(null) : getRun(id)), `run:${id ?? "none"}`, {
    isEmpty: (data) => data === null,
  });
}

/**
 * The run chosen in the ?run= address parameter, shared by the Report and Safety pages. Falls back to the newest
 * run with a summary.json, the same one the home page shows.
 */
export function useSelectedRun(runs: RunsResponse | null): [string | null, (id: string) => void] {
  const [params, setParams] = useSearchParams();
  const ids = runs?.runs.map((run) => run.id) ?? [];
  const selected = pickRunId(params.get("run"), ids, runs?.latestWithSummary ?? null);
  const select = (id: string) => setParams({ run: id }, { replace: true });
  return [selected, select];
}
