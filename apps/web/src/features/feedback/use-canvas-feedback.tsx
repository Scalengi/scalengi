import { useMemo, useEffect, useRef, useState } from "react";
import { MessageCircle } from "lucide-react";
import { feedbackSummarySchema } from "@scalengi/contracts/extensions";
import type {
  ElementDecoration,
  ElementDecorationSource,
} from "@scalengi/modeling/react";
import type { ApiClient } from "../../shared/api.js";
import { KeyedStore } from "../../shared/keyed-store.js";
import { HostSlot } from "../../shared/package-ui.js";
import { activeCatalog, translate } from "../../shared/i18n/catalog.js";
const empty: readonly ElementDecoration[] = Object.freeze([]);
export function useCanvasFeedback({
  api,
  processId,
  enabled,
  changed,
  onOpen,
}: {
  api: ApiClient;
  processId: string;
  enabled: boolean;
  changed: number;
  onOpen: (id: string) => void;
}) {
  const store = useMemo(() => new KeyedStore(empty), [api, processId]);
  const callback = useRef(onOpen);
  callback.current = onOpen;
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    store.clear();
    if (!enabled) return;
    const controller = new AbortController();
    let busy = false;
    async function load() {
      if (busy || controller.signal.aborted || document.hidden) return;
      busy = true;
      try {
        const v = await api.request(
          `/api/v1/processes/${processId}/feedback-summary`,
          feedbackSummarySchema,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        store.replace(
          new Map(
            v.counts
              .filter((x) => x.elementId)
              .map((x) => [x.elementId!, x.count]),
          ),
          String,
          (count, element) => [
            {
              id: "feedback",
              placement: "top-right",
              content: (
                <HostSlot>
                  <button
                    type="button"
                    className="canvas-business-badge badge-feedback"
                    aria-label={translate(activeCatalog(), "feedback.count", {
                      count,
                    })}
                    title={translate(activeCatalog(), "feedback.count", {
                      count,
                    })}
                    onClick={() => callback.current(element)}
                  >
                    <MessageCircle size={14} />
                    <span className="canvas-business-count">{count}</span>
                  </button>
                </HostSlot>
              ),
            },
          ],
        );
        setError(null);
      } catch (e) {
        if (!controller.signal.aborted) {
          store.clear();
          setError(e);
        }
      } finally {
        busy = false;
      }
    }
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
      store.clear();
    };
  }, [api, processId, enabled, changed, store]);
  const source = useMemo<ElementDecorationSource>(
    () => ({
      getSnapshot: (ref) =>
        ref.documentId === processId ? store.get(ref.elementId) : empty,
      subscribe: (ref, fn) =>
        ref.documentId === processId
          ? store.subscribe(ref.elementId, fn)
          : () => {},
    }),
    [store, processId],
  );
  return { source, error };
}
