import { processDraftSchema } from "@scalengi/contracts";
import { useCallback } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";

/**
 * Above the published version, for its authors and the validators of its proposal: where
 * the draft stands, with See the changes and Edit (backlog item 33, ADR 0043). Readers
 * never see it: the draft answers them 403 and nothing is shown.
 */
export function DraftBanner({
  api,
  id,
  number,
  canEdit,
  onShowChanges,
  onEdit,
}: {
  api: ApiClient;
  id: string;
  /** The number of the published version on screen. */
  number: number;
  canEdit: boolean;
  /** Opens the comparison: of the proposal when one waits for this validator. */
  onShowChanges: (proposal: boolean) => void;
  onEdit: () => void;
}) {
  const { t, formatDate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(`/api/v1/processes/${id}/draft`, processDraftSchema, {
        signal,
      }),
    [api, id],
  );
  const { state } = useResource(load);
  if (state.status !== "ready") return null;
  const draft = state.data;
  const progress = draft.progress;
  const step = progress?.steps[progress.stage];
  const edited = draft.lastEdit
    ? t("modeling.banner.lastEdit", {
        name: draft.lastEdit.actorName ?? "?",
        date: formatDate(draft.lastEdit.at, {
          dateStyle: "short",
          timeStyle: "short",
        }),
      })
    : "";
  const status =
    draft.state === "in_approval"
      ? step
        ? t("modeling.banner.inApprovalStep", { step: step.name })
        : t("modeling.banner.inApproval")
      : draft.changed
        ? t("modeling.banner.changed")
        : t("modeling.banner.unchanged");
  return (
    <div
      className="modeling-draft-banner"
      role="region"
      aria-label={t("modeling.banner.title")}
    >
      <p>
        <strong>{t("modeling.banner.reading", { number })}</strong> {status}
        {draft.changed && edited ? ` ${edited}` : ""}
      </p>
      <div className="form-actions">
        {(draft.changed || draft.state === "in_approval") && (
          <Button
            onClick={() =>
              onShowChanges(draft.state === "in_approval" && !draft.editable)
            }
          >
            {t("modeling.changes.show")}
          </Button>
        )}
        {canEdit && (
          <Button className="primary" onClick={onEdit}>
            {t("modeling.banner.edit")}
          </Button>
        )}
      </div>
    </div>
  );
}
