import { useState } from "react";
import { Trash2 } from "lucide-react";
import { okSchema } from "@scalengi/contracts";
import type { ProcessContext } from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button, Confirm } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { TooltipButton } from "../../shared/TooltipButton.js";

/**
 * Deletion of a diagram from its record. Shown only when the API reports
 * `deletable`: diagram owner, administrator or catalog "manage" level. The DELETE
 * handler applies the same rule, so hiding the button is never the only protection.
 */
export function ProcessDeletion({
  api,
  context,
  returnTo,
  onDeleted,
  compact = false,
}: {
  api: ApiClient;
  context: ProcessContext;
  returnTo: string;
  onDeleted: () => void;
  /** An icon in the header: an archived diagram has no record to edit. */
  compact?: boolean;
}) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const process = context.process;
  const mutation = useMutation(() => {
    onDeleted();
    location.hash = returnTo;
  });
  const confirm = confirming && (
    <Confirm
      title={t("modeling.management.deleteTitle")}
      description={t("modeling.management.deleteDescription", {
        name: process.name,
      })}
      onClose={() => setConfirming(false)}
      onConfirm={() => {
        void mutation.run(() =>
          api.request(
            `/api/v1/catalogs/${process.catalogId}/processes/${process.id}`,
            okSchema,
            { method: "DELETE" },
          ),
        );
      }}
      busy={mutation.busy}
      error={mutation.error}
    />
  );
  if (compact) {
    if (!context.deletable) return null;
    const label = t("modeling.management.delete");
    return (
      <>
        <TooltipButton
          aria-label={label}
          tooltip={label}
          onClick={() => setConfirming(true)}
        >
          <Trash2 size={16} />
        </TooltipButton>
        {confirm}
      </>
    );
  }
  // Say why an entry with saved versions stays, rather than fail on deletion.
  if (context.deleteBlocked === "versions")
    return (
      <section
        className="process-management"
        aria-labelledby="process-management-title"
      >
        <h3 id="process-management-title">{t("modeling.management.title")}</h3>
        <p className="muted">
          {t("modeling.management.blockedByVersions", {
            count: context.versionCount,
          })}
        </p>
      </section>
    );
  if (!context.deletable) return null;
  return (
    <section
      className="process-management"
      aria-labelledby="process-management-title"
    >
      <h3 id="process-management-title">{t("modeling.management.title")}</h3>
      <p className="muted">{t("modeling.management.deleteHint")}</p>
      <Button className="danger" onClick={() => setConfirming(true)}>
        <Trash2 size={14} />
        {t("modeling.management.delete")}
      </Button>
      {confirm}
    </section>
  );
}
