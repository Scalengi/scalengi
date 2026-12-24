import { stale } from "./ValidationMenu.js";
import type { ProcessDraft } from "@scalengi/contracts";
import { okSchema } from "@scalengi/contracts";
import { useRef, useState } from "react";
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
  onStale,
  stale: replaced = null,
  shown,
}: {
  api: ApiClient;
  id: string;
  draft: ProcessDraft;
  /** Absent under the comparison itself: only the decision is shown there. */
  onCompare?: () => void;
  onDecided: () => void;
  /** The proposal moved meanwhile: read it again, the reason stays on screen. */
  onStale: (cause: unknown) => void;
  /** Why the review shows another proposal than the one decided on. */
  stale?: unknown;
  /** Under the comparison: the proposal it shows, the only one that can be decided. */
  shown?: { id: string | undefined; onRefresh: () => void };
}) {
  const { t, formatDate } = useI18n();
  const [reason, setReason] = useState("");
  const mutation = useMutation(() => {
    setReason("");
    if (!moved.current) onDecided();
    moved.current = false;
  });
  const moved = useRef(false);
  const progress = draft.progress;
  const proposal = draft.proposal;
  if (!progress || !proposal) return null;
  // In parallel, the step decided is not always the first one still open.
  const step = progress.steps[progress.decidingStage ?? progress.stage];
  const last = progress.stage + 1 >= progress.steps.length;
  // The draft follows the writers live, the drawing under the validator's eyes does not.
  const outdated = shown !== undefined && shown.id !== proposal.id;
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
          if (stale(cause)) {
            moved.current = true;
            onStale(cause);
            return;
          }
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
      {shown && outdated && (
        <div className="notice proposal-stale" role="status">
          <p>{t("modeling.compare.proposalStale")}</p>
          <Button onClick={shown.onRefresh}>
            {t("modeling.compare.refresh")}
          </Button>
        </div>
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
          disabled={mutation.busy || outdated || !reason.trim()}
          onClick={() => decide("reject")}
        >
          {t("modeling.versions.actions.reject")}
        </Button>
        <Button
          className="primary"
          disabled={mutation.busy || outdated}
          onClick={() => decide("approve")}
        >
          {last || !step
            ? t("modeling.versions.actions.approve")
            : t("modeling.versions.actions.approveStep", { step: step.name })}
        </Button>
      </div>
      {mutation.error != null ? (
        <ErrorNotice error={mutation.error} />
      ) : (
        replaced != null && <ErrorNotice error={replaced} />
      )}
    </div>
  );
}
