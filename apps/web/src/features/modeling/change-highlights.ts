import type { DiagramPresence } from "@scalengi/modeling/react";
import { processChangesSchema } from "@scalengi/contracts";
import { useEffect, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { changeColors } from "./SplitCompare.js";

/**
 * Show changes in the editor (backlog item 34): added and changed elements are outlined;
 * removed ones are not drawn, the list names them. Refreshed on each new revision.
 */
export function useChangeHighlights(
  api: ApiClient,
  id: string,
  enabled: boolean,
  revision: number,
  labels: { added: string; changed: string },
): readonly DiagramPresence[] {
  const [highlights, setHighlights] = useState<readonly DiagramPresence[]>([]);
  useEffect(() => {
    if (!enabled) {
      setHighlights([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api
        .request(
          `/api/v1/processes/${id}/changes?page=1&limit=100`,
          processChangesSchema,
          { signal: controller.signal },
        )
        .then((changes) => {
          const ids = (kind: "added" | "changed") =>
            changes.changes
              .filter((c) => c.change === kind && !c.layoutOnly)
              .map((c) => c.elementId);
          setHighlights([
            {
              sessionId: "changes-added",
              name: labels.added,
              color: changeColors.added,
              selectedElementIds: ids("added"),
            },
            {
              sessionId: "changes-changed",
              name: labels.changed,
              color: changeColors.changed,
              selectedElementIds: ids("changed"),
            },
          ]);
        })
        .catch(() => setHighlights([]));
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, id, enabled, revision, labels.added, labels.changed]);
  return highlights;
}
