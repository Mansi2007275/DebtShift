import type { ReactNode } from "react";
import type { Resource } from "../lib/useResource";

export function Skeleton({ lines = 3, className = "" }: { lines?: number; className?: string }) {
  return (
    <div className={`space-y-3 ${className}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton h-4" style={{ width: `${92 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-4 border-l-2 border-amber bg-amber-soft px-4 py-3">
      <p className="text-sm text-ink">
        <span className="font-semibold text-amber">Could not load this. </span>
        {message}
      </p>
      <button type="button" className="btn btn-quiet py-1.5 text-sm" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function EmptyBox({ children = "No data yet" }: { children?: ReactNode }) {
  return <p className="border border-dashed border-rule-strong px-4 py-6 text-center text-sm text-muted">{children}</p>;
}

interface DataStateProps<T> {
  resource: Resource<T>;
  children: (data: T) => ReactNode;
  skeleton?: ReactNode;
  empty?: ReactNode;
  label: string;
}

/** Every data section goes through this, so none can be blank: skeleton, error with Retry, "No data yet", or data. */
export function DataState<T>({ resource, children, skeleton, empty, label }: DataStateProps<T>) {
  const { state, retry } = resource;
  switch (state.status) {
    case "loading":
      return (
        <div aria-busy="true" aria-label={`Loading ${label}`}>
          {skeleton ?? <Skeleton />}
        </div>
      );
    case "error":
      return <ErrorBox message={state.message} onRetry={retry} />;
    case "empty":
      return <EmptyBox>{empty ?? "No data yet"}</EmptyBox>;
    case "ready":
      return <>{children(state.data)}</>;
  }
}
