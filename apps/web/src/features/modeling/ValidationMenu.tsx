import type { ProcessDraft } from "@scalengi/contracts";
import { okSchema, validationConfigSchema } from "@scalengi/contracts";
import {
  ClipboardCheck,
  Columns2,
  History,
  Send,
  Undo2,
  Upload,
} from "lucide-react";
import { useCallback, useRef, type ReactNode } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ErrorNotice } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ApprovalChain } from "./ApprovalChain.js";
import type { CompareTarget } from "./Comparison.js";

/** The draft moved under this person's feet: read it again. */
export const stale = (cause: unknown) =>
  cause instanceof ApiError &&
  [
    "DRAFT_STATE_CONFLICT",
    "DRAFT_NOT_IN_APPROVAL",
    "DRAFT_IN_APPROVAL",
  ].includes(cause.code);

/**
 * The validation menu (ADR 0043), above the toolbar like the shape library, in
 * reading and edit modes: the state of the shared draft, the workflow chain, and
 * what this person may do with it. The list of versions opens in the side panel.
 */
export function ValidationMenu({
  api,
  id,
  draft,
  pending,
  reviewable,
  onClose,
  onChanged,
  onCompare,
  onShowVersions,
}: {
  api: ApiClient;
  id: string;
  draft: ProcessDraft;
  /** Edits still being saved: submitting waits for them. */
  pending: boolean;
  /** A decision waits for this person. */
  reviewable: boolean;
  onClose: () => void;
  /** After an action: the draft is read again. */
  onChanged: () => void;
  onCompare: (target: CompareTarget) => void;
  onShowVersions: () => void;
}) {
  const { t } = useI18n();
  const requestId = useRef<string | null>(null);
  const loadCircuit = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes/${id}/validation`,
        validationConfigSchema,
        { signal },
      ),
    [api, id],
  );
  const circuit = useResource(loadCircuit);
  const mutation = useMutation(() => {
    requestId.current = null;
    onChanged();
  });
  const config = circuit.state.status === "ready" ? circuit.state.data : null;
  const names = new Map(
    config
      ? [...config.subjects.members, ...config.subjects.roles].map((s) => [
          s.id,
          s.name,
        ])
      : [],
  );
  // A step nobody can decide blocks submission; say which one and who.
  const blocked = config?.enabled
    ? [...new Set(config.unavailable.map((u) => u.stage))].map((stage) => ({
        step: config.steps[stage]?.name ?? String(stage + 1),
        who: config.unavailable
          .filter((u) => u.stage === stage)
          .map((u) => names.get(u.subjectId) ?? "?")
          .join(", "),
      }))
    : [];
  const act = (action: "submit" | "publish" | "withdraw") =>
    void mutation.run(() => {
      requestId.current ??= crypto.randomUUID();
      // Literal paths: the contract check matches each call to its route.
      const path = {
        submit: `/api/v1/processes/${id}/draft/submit`,
        publish: `/api/v1/processes/${id}/draft/publish`,
        withdraw: `/api/v1/processes/${id}/draft/withdraw`,
      }[action];
      return api
        .request(path, okSchema, {
          method: "POST",
          body:
            action === "withdraw"
              ? {
                  stateVersion: draft.proposal?.stateVersion,
                  versionId: draft.proposal?.id,
                }
              : { requestId: requestId.current },
        })
        .catch((cause: unknown) => {
          // Someone else moved the draft meanwhile: show its state as it is now.
          if (stale(cause)) onChanged();
          throw cause;
        });
    });
  const inApproval = draft.state === "in_approval";
  const hasDraft = draft.changed || inApproval || !draft.published;
  const icon = (
    label: string,
    glyph: ReactNode,
    onClick: () => void,
    options: { primary?: boolean; disabled?: boolean } = {},
  ) => (
    <TooltipButton
      className={options.primary ? "primary" : undefined}
      aria-label={label}
      tooltip={label}
      disabled={options.disabled}
      onClick={onClick}
    >
      {glyph}
    </TooltipButton>
  );
  const busy = mutation.busy;
  return (
    <section
      id="process-validation-menu"
      className="modeling-validation-menu"
      aria-label={t("modeling.approvalMenu.title")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="modeling-validation-head">
        <h2>{t("modeling.approvalMenu.title")}</h2>
        <span className="badge" data-state={hasDraft ? draft.state : "none"}>
          {hasDraft
            ? t(`modeling.versions.draft.state.${draft.state}`)
            : t("modeling.versions.draft.none")}
        </span>
        <span className="modeling-validation-tools">
          {/* The decision that moves the draft forward stands apart, on the left. */}
          <span className="modeling-validation-primary">
            {draft.canSubmit &&
              icon(
                t("modeling.versions.actions.submit"),
                <Send size={15} />,
                () => act("submit"),
                {
                  primary: true,
                  disabled: busy || pending || blocked.length > 0,
                },
              )}
            {draft.canPublish &&
              icon(
                t("modeling.versions.actions.publish"),
                <Upload size={15} />,
                () => act("publish"),
                { primary: true, disabled: busy || pending },
              )}
            {reviewable &&
              icon(
                t("modeling.review.open"),
                <ClipboardCheck size={15} />,
                () => onCompare({ kind: "proposal" }),
                { primary: true },
              )}
            {draft.canWithdraw &&
              icon(
                t("modeling.versions.actions.withdraw"),
                <Undo2 size={15} />,
                () => act("withdraw"),
                { disabled: busy },
              )}
          </span>
          {!reviewable &&
            (draft.changed || inApproval) &&
            icon(t("modeling.versions.compare"), <Columns2 size={15} />, () =>
              onCompare({ kind: inApproval ? "proposal" : "draft" }),
            )}
          {/* A validator who only reads sees the proposal, not the history. */}
          {(draft.editable || draft.manageable) &&
            icon(
              t("modeling.approvalMenu.allVersions"),
              <History size={15} />,
              onShowVersions,
            )}
        </span>
      </header>
      {!inApproval && draft.refusal && (
        <p className="versions-refused" role="note">
          {t("modeling.versions.draft.refusedShort", {
            name: draft.refusal.actorName ?? "?",
            reason: draft.refusal.reason,
          })}
        </p>
      )}
      <ApprovalChain progress={draft.progress} config={config} />
      {inApproval && draft.progress?.asAdministrator && (
        <p className="versions-meta" role="note">
          {t("modeling.approvalMenu.asAdministrator")}
        </p>
      )}
      {inApproval && draft.progress?.refusal && (
        <p className="notice" role="note">
          {t(`modeling.approvalMenu.refusal.${draft.progress.refusal}`)}
        </p>
      )}
      {pending && draft.canSubmit && (
        <p className="versions-meta" role="status">
          {t("modeling.versions.waitPending")}
        </p>
      )}
      {draft.canSubmit && blocked.length > 0 && (
        <p className="notice" role="note">
          {blocked.map((b) => t("modeling.versions.blocked", b)).join(" ")}
        </p>
      )}
      {mutation.error != null &&
        (mutation.error instanceof ApiError &&
        mutation.error.code === "VALIDATOR_UNAVAILABLE" ? (
          <p role="alert" className="notice error">
            {t("modeling.versions.blockedUnknown")}
          </p>
        ) : (
          <ErrorNotice error={mutation.error} />
        ))}
    </section>
  );
}
