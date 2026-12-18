import type { DiagramSession } from "@scalengi/modeling/core";
import type { ProcessContext } from "@scalengi/contracts";
import { processContextSchema } from "@scalengi/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { ApiError } from "../../shared/api.js";

/**
 * Context of the open diagram (rights, status, versions, workflow), read again
 * every 5 seconds and after each change. A lost access calls `onDenied`.
 */
export function useProcessContext({
  api,
  session,
  initialContext,
  onDenied,
  onError,
}: {
  api: ApiClient;
  session: DiagramSession;
  initialContext: ProcessContext;
  onDenied: () => void;
  onError: (error: unknown) => void;
}) {
  const [context, setContext] = useState(initialContext);
  // The callbacks change on each render of the editor: read the latest ones.
  const handlers = useRef({ onDenied, onError });
  handlers.current = { onDenied, onError };
  const refreshContext = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const value = await api.request(
          `/api/v1/processes/${session.getSnapshot().document.id}/context`,
          processContextSchema,
          signal ? { signal } : {},
        );
        if (!signal?.aborted) setContext(value);
      } catch (error) {
        if (signal?.aborted) return;
        if (error instanceof ApiError && [401, 403, 404].includes(error.status))
          handlers.current.onDenied();
        handlers.current.onError(error);
      }
    },
    [api, session],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setInterval(
      () => void refreshContext(controller.signal),
      5000,
    );
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [refreshContext]);
  return { context, refreshContext };
}
