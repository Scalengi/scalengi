import { stale } from "./ValidationMenu.js";
import type { ProcessDraft } from "@scalengi/contracts";
import { okSchema } from "@scalengi/contracts";
import { useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Field } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { ApprovalChain } from "./ApprovalChain.js";

/**
 * The decision of a validator on the proposal waiting for them, opened from the bottom
 * bar: the chain on one line, the comparison, then send back (with its reason) or approve.
 */
export function ProposalReview({
  api,
  id,
  draft,
  onCompare,
  onDecided,
}: {
  api: ApiClient;
  id: string;
  draft: ProcessDraft;
  /** Absent under the comparison itself: only the decision is shown there. */
  onCompare?: () => void;
  onDecided: () => void;
}) {
  const { t, formatDate } = useI18n();
  const [reason, setReason] = useState("");
  const mutation = useMutation(() => {
    setReason("");
    onDecided();
  });
  const progress = draft.progress;
  const proposal = draft.proposal;
  if (!progress || !proposal) return null;
  const step = progress.steps[progress.stage];
  const last = progress.stage + 1 >= progress.steps.length;
  const decide = (action: "approve" | "reject") =>
    void mutation.run(() =>
      api
        .request(`/api/v1/processes/${id}/draft/decisions`, okSchema, {
          method: "POST",
          body: {
            action,
            stateVersion: proposal.stateVersion,
            versionId: proposal.id,
            reason: reason.trim(),
          },
        })
        .catch((cause: unknown) => {
          // Another decision or a revision came first: show the draft as it is now.
          if (stale(cause)) onDecided();
          throw cause;
        }),
    );
  return (
    <div className="proposal-review">
      {onCompare && <ApprovalChain progress={progress} />}
      <p className="muted">
        {t("modeling.review.proposal", {
          number: proposal.number,
          date: formatDate(proposal.createdAt, {
            dateStyle: "short",
            timeStyle: "short",
          }),
        })}
      </p>
      {onCompare && (
        <Button onClick={onCompare}>{t("modeling.compare.open")}</Button>
      )}
      <Field label={t("modeling.versions.reason")}>
        <textarea
          value={reason}
          maxLength={2000}
          rows={3}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <div className="form-actions">
        <Button
          disabled={mutation.busy || !reason.trim()}
          onClick={() => decide("reject")}
        >
          {t("modeling.versions.actions.reject")}
        </Button>
        <Button
          className="primary"
          disabled={mutation.busy}
          onClick={() => decide("approve")}
        >
          {last || !step
            ? t("modeling.versions.actions.approve")
            : t("modeling.versions.actions.approveStep", { step: step.name })}
        </Button>
      </div>
      {mutation.error != null && <ErrorNotice error={mutation.error} />}
    </div>
  );
}
