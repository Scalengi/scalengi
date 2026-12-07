import { useCallback, useEffect, useRef, useState } from "react";
export type Resource<T> =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; data: T };
export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  keepDataOnReload = false,
  unchanged?: (previous: T, next: T) => boolean,
) {
  const [state, setState] = useState<Resource<T>>({ status: "loading" });
  const [version, setVersion] = useState(0);
  const previousLoad = useRef<typeof load | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    // Retain data only for an explicit refresh of the same source; tenant or query changes reset it.
    if (!keepDataOnReload || previousLoad.current !== load)
      setState({ status: "loading" });
    previousLoad.current = load;
    void load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setState((previous) =>
            previous.status === "ready" &&
            (previous.data === data || unchanged?.(previous.data, data))
              ? previous
              : { status: "ready", data },
          );
      })
      .catch((error) => {
        if (!controller.signal.aborted) setState({ status: "error", error });
      });
    return () => controller.abort();
  }, [load, version, keepDataOnReload, unchanged]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { state, reload };
}
export function useMutation(onSuccess: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      onSuccess();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export const sameResource = (previous: unknown, next: unknown) =>
  JSON.stringify(previous) === JSON.stringify(next);
