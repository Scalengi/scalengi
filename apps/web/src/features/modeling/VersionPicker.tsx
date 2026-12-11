import { ChevronDown } from "lucide-react";
import { useI18n } from "../../shared/i18n/public.js";

export type ShownVersion = "published" | "draft";

/**
 * The one badge of a diagram under an approval workflow (ADR 0043): what the canvas
 * shows, the published version or the draft. Writers switch between them here, in
 * reading mode; editing always works on the draft.
 */
export function VersionPicker({
  shown,
  published,
  inApproval,
  onShow,
}: {
  shown: ShownVersion;
  /** Number of the published version, if any. */
  published: number | null;
  /** The draft waits for approval: it is labelled as such. */
  inApproval: boolean;
  /** Omitted when there is nothing to switch to. */
  onShow?: ((next: ShownVersion) => void) | undefined;
}) {
  const { t } = useI18n();
  const labels: Record<ShownVersion, string> = {
    published:
      published === null
        ? t("labels.status.active")
        : t("modeling.reading.publishedShort", { number: published }),
    draft: inApproval
      ? t("modeling.reading.inApproval")
      : t("labels.status.draft"),
  };
  const tone =
    shown === "published"
      ? "status-active"
      : inApproval
        ? "status-review"
        : "status-draft";
  if (!onShow || published === null)
    return (
      <span className={`badge version-picker ${tone}`}>{labels[shown]}</span>
    );
  return (
    <label className={`badge version-picker ${tone}`}>
      <select
        aria-label={t("modeling.reading.shown")}
        value={shown}
        onChange={(event) => onShow(event.target.value as ShownVersion)}
      >
        <option value="published">{labels.published}</option>
        <option value="draft">{labels.draft}</option>
      </select>
      <ChevronDown size={12} aria-hidden="true" />
    </label>
  );
}
