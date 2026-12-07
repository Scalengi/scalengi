import { inventoryObjectOccurrencesSchema } from "@scalengi/contracts";
import { ArrowUpRight, Workflow } from "lucide-react";
import { useCallback } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";

/**
 * Diagram elements that stand for this object. Each one opens its diagram with the
 * element in the properties panel; the editor's back button returns to this object.
 */
export function ObjectOccurrences({
  api,
  inventoryId,
  objectId,
}: {
  api: ApiClient;
  inventoryId: string;
  objectId: string;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/inventories/${inventoryId}/objects/${objectId}/occurrences`,
        inventoryObjectOccurrencesSchema,
        { signal },
      ),
    [api, inventoryId, objectId],
  );
  const { state, reload } = useResource(load);
  const back = encodeURIComponent(`#inventory/${inventoryId}/${objectId}`);
  return (
    <section
      className="object-occurrences"
      aria-label={t("inventory.occurrences.title")}
    >
      <h3>
        <Workflow size={14} aria-hidden="true" />
        {t("inventory.occurrences.title")}
      </h3>
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <>
          {state.data.occurrences.length > 0 && (
            <ul>
              {state.data.occurrences.map((occurrence) => (
                <li key={occurrence.processId + occurrence.elementId}>
                  <a
                    href={`#modeling/${occurrence.processId}?returnTo=${back}&element=${encodeURIComponent(occurrence.elementId)}`}
                    aria-label={t("inventory.occurrences.open", {
                      element: occurrence.elementLabel,
                      process: occurrence.processName,
                    })}
                    title={`${occurrence.elementLabel} · ${occurrence.processName}`}
                  >
                    <span>
                      <strong>{occurrence.elementLabel}</strong>
                      <small>{occurrence.processName}</small>
                    </span>
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          )}
          {state.data.hidden > 0 && (
            <p className="muted small">
              {t("inventory.occurrences.hidden", {
                count: state.data.hidden,
              })}
            </p>
          )}
          {!state.data.occurrences.length && !state.data.hidden && (
            <p className="muted small">{t("inventory.occurrences.none")}</p>
          )}
        </>
      )}
    </section>
  );
}
