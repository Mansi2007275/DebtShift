import { useCallback, useEffect, useRef, useState } from "react";

export type ResourceState<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "empty"; data: T }
  | { status: "ready"; data: T };

export interface Resource<T> {
  state: ResourceState<T>;
  retry: () => void;
  /** Fetches again without showing the skeleton. */
  refresh: () => void;
}

interface Options<T> {
  /** Refetch every so many milliseconds, keeping the shown data until the answer arrives. */
  intervalMs?: number;
  isEmpty?: (data: T) => boolean;
}

/** Loading, error, empty and ready states for one data function of lib/api.ts. */
export function useResource<T>(load: () => Promise<T>, key: string, options: Options<T> = {}): Resource<T> {
  const [state, setState] = useState<ResourceState<T>>({ status: "loading" });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const isEmptyRef = useRef(options.isEmpty);
  isEmptyRef.current = options.isEmpty;
  const silentRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (!silentRef.current) setState({ status: "loading" });
    silentRef.current = false;
    loadRef.current().then(
      (data) => {
        if (cancelled) return;
        setState(isEmptyRef.current?.(data) === true ? { status: "empty", data } : { status: "ready", data });
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({ status: "error", message: error instanceof Error ? error.message : "Something went wrong." });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, tick]);

  const { intervalMs } = options;
  useEffect(() => {
    if (intervalMs === undefined) return undefined;
    const timer = setInterval(() => {
      silentRef.current = true;
      setTick((value) => value + 1);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, key]);

  const retry = useCallback(() => setTick((value) => value + 1), []);
  const refresh = useCallback(() => {
    silentRef.current = true;
    setTick((value) => value + 1);
  }, []);
  return { state, retry, refresh };
}
