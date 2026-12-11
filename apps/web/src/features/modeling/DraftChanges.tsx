import { processChangesSchema } from "@scalengi/contracts";
import type { ProcessChanges } from "@scalengi/contracts";
import { useCallback, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";

const PAGE = 20;

/**
 * What the draft changes compared with the version in force, in plain words (backlog
 * item 31). The server matches elements by ID and says whether only the layout moved.
 */
export function DraftChanges({
  api,
  id,
  revision,
  metadataVersion,
  onCompare,
}: {
  api: ApiClient;
  id: string;
  revision: number;
  metadataVersion: number;
  /** Opens the side-by-side comparison. */
  onCompare?: () => void;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const load = useCallback(
    (signal: AbortSignal) => {
      // A new revision of the draft refreshes the list.
      void revision;
      void metadataVersion;
      return api.request(
        `/api/v1/processes/${id}/changes?page=${page}&limit=${PAGE}`,
        processChangesSchema,
        { signal },
      );
    },
    [api, id, page, revision, metadataVersion],
  );
  const { state, reload } = useResource(load);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const changes = state.data;
  const pages = Math.max(1, Math.ceil(changes.total / PAGE));
  return (
    <div
      className="draft-changes"
      role="region"
      aria-label={t("modeling.changes.title")}
    >
      <p className="muted" role="status">
        {summary(changes, t)}
      </p>
      {onCompare && changes.total > 0 && (
        <Button onClick={onCompare}>{t("modeling.compare.open")}</Button>
      )}
      {changes.record.length > 0 && (
        <p>
          {t("modeling.changes.record", {
            fields: changes.record
              .map((field) => t(`modeling.changes.field.${field}`))
              .join(", "),
          })}
        </p>
      )}
      {changes.changes.length > 0 && (
        <ul className="version-events">
          {changes.changes.map((change) => (
            <li key={change.elementId} data-change={change.change}>
              {describeChange(change, t)}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="form-actions" aria-label={t("modeling.changes.pages")}>
          <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t("modeling.versions.previous")}
          </Button>
          <span className="muted">
            {t("modeling.changes.page", { page, pages })}
          </span>
          <Button disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {t("modeling.versions.next")}
          </Button>
        </nav>
      )}
    </div>
  );
}

type Translate = ReturnType<typeof useI18n>["t"];
type Change = ProcessChanges["changes"][number];

function summary(changes: ProcessChanges, t: Translate) {
  const { added, removed, changed, layout } = changes.summary;
  if (added + removed + changed + layout === 0 && changes.record.length === 0)
    return t("modeling.changes.none");
  return [
    t("modeling.changes.count.added", { count: added }),
    t("modeling.changes.count.removed", { count: removed }),
    t("modeling.changes.count.changed", { count: changed }),
    t("modeling.changes.count.layout", { count: layout }),
  ].join(" · ");
}

export function describeChange(change: Change, t: Translate) {
  const name =
    change.label?.trim() ||
    t(
      change.kind === "edge"
        ? "modeling.changes.unnamedLink"
        : "modeling.changes.unnamedShape",
    );
  if (change.change !== "changed")
    return t(`modeling.changes.${change.change}.${change.kind}`, { name });
  if (change.layoutOnly) return t("modeling.changes.layoutOnly", { name });
  const parts = change.aspects
    .filter((aspect) => aspect !== "layout")
    .map((aspect) =>
      aspect === "label"
        ? t("modeling.changes.aspect.label", {
            before:
              change.labelBefore?.trim() || t("modeling.changes.emptyLabel"),
          })
        : t(`modeling.changes.aspect.${aspect}`),
    );
  return t("modeling.changes.changed", { name, what: parts.join(", ") });
}
