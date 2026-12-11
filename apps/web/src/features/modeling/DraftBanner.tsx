import type { ProcessDraft } from "@scalengi/contracts";
import { useI18n } from "../../shared/i18n/public.js";
import { Button } from "../../shared/ui.js";

/**
 * One line above the published version (its number is in the header), for its authors
 * and the validators of its proposal (backlog item 33, ADR 0043): who changed it last,
 * Compare and Edit. Readers never see it: the draft answers them 403.
 */
export function DraftBanner({
  draft,
  canEdit,
  onCompare,
  onEdit,
}: {
  draft: ProcessDraft;
  canEdit: boolean;
  /** Opens the comparison: of the proposal when one waits for this validator. */
  onCompare: (proposal: boolean) => void;
  onEdit: () => void;
}) {
  const { t, formatDate } = useI18n();
  const inApproval = draft.state === "in_approval";
  if (!draft.changed && !inApproval) return null;
  const edited = draft.lastEdit
    ? t("modeling.versions.draft.lastEdit", {
        name: draft.lastEdit.actorName ?? "?",
        date: formatDate(draft.lastEdit.at, { dateStyle: "short" }),
      })
    : undefined;
  return (
    <div
      className="modeling-draft-banner"
      role="group"
      aria-label={t("modeling.banner.title")}
      {...(edited ? { title: edited } : {})}
    >
      <span className="modeling-draft-dot" data-state={draft.state} />
      <span className="modeling-draft-banner-text">
        {inApproval
          ? t("modeling.versions.draft.state.in_approval")
          : t("modeling.banner.title")}
      </span>
      <Button onClick={() => onCompare(inApproval && !draft.editable)}>
        {t("modeling.versions.compare")}
      </Button>
      {canEdit && (
        <Button
          className="primary"
          aria-label={t("modeling.banner.edit")}
          onClick={onEdit}
        >
          {t("modeling.banner.editShort")}
        </Button>
      )}
    </div>
  );
}
