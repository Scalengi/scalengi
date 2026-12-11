import type { ProcessDraft } from "@scalengi/contracts";
import { okSchema, validationConfigSchema } from "@scalengi/contracts";
import { History, Maximize2, Minimize2, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ApprovalChain } from "./ApprovalChain.js";
import type { CompareTarget } from "./Comparison.js";

const sizeKey = "scalengi:validation-menu-size";
/** Remembers whether the validation menu is wide; storage is optional. */
export function useValidationMenuSize() {
  const [wide, setWide] = useState(() => {
    try {
      return window.localStorage.getItem(sizeKey) === "wide";
    } catch {
      return false;
    }
  });
  const change = (next: boolean) => {
    setWide(next);
    try {
      window.localStorage.setItem(sizeKey, next ? "wide" : "compact");
    } catch {
      /* The size still applies to this editor. */
    }
  };
  return [wide, change] as const;
}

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
  wide,
  onWideChange,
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
  wide: boolean;
  onWideChange: (wide: boolean) => void;
  onClose: () => void;
  /** After an action: the draft is read again. */
  onChanged: () => void;
  onCompare: (target: CompareTarget) => void;
  onShowVersions: () => void;
}) {
  const { t, formatDate } = useI18n();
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
      return api.request(path, okSchema, {
        method: "POST",
        body:
          action === "withdraw"
            ? { stateVersion: draft.proposal?.stateVersion }
            : { requestId: requestId.current },
      });
    });
  const inApproval = draft.state === "in_approval";
  const hasDraft = draft.changed || inApproval || !draft.published;
  const date = (at: string) =>
    formatDate(at, { dateStyle: "short", timeStyle: "short" });
  return (
    <section
      id="process-validation-menu"
      className={`modeling-validation-menu${wide ? " is-wide" : ""}`}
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
          <Button onClick={onShowVersions}>
            <History size={14} aria-hidden="true" />
            {t("modeling.approvalMenu.allVersions")}
          </Button>
          <TooltipButton
            aria-label={t(
              wide
                ? "modeling.approvalMenu.narrow"
                : "modeling.approvalMenu.widen",
            )}
            tooltip={t(
              wide
                ? "modeling.approvalMenu.narrow"
                : "modeling.approvalMenu.widen",
            )}
            onClick={() => onWideChange(!wide)}
          >
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </TooltipButton>
          <TooltipButton
            aria-label={t("modeling.approvalMenu.close")}
            tooltip={t("modeling.approvalMenu.close")}
            onClick={onClose}
          >
            <X size={14} />
          </TooltipButton>
        </span>
      </header>
      {hasDraft && draft.lastEdit && (
        <p className="versions-meta">
          {t("modeling.versions.draft.lastEdit", {
            name: draft.lastEdit.actorName ?? "?",
            date: date(draft.lastEdit.at),
          })}
        </p>
      )}
      {!inApproval && draft.refusal && (
        <p className="versions-refused" role="note">
          {t("modeling.versions.draft.refused", {
            name: draft.refusal.actorName ?? "?",
            date: date(draft.refusal.createdAt),
            reason: draft.refusal.reason,
          })}
        </p>
      )}
      <ApprovalChain progress={draft.progress} config={config} />
      {wide && draft.progress && draft.progress.contributors.length > 0 && (
        <p className="versions-meta">
          {t("modeling.versions.contributorsShort", {
            names: draft.progress.contributors
              .map((c) => draft.progress!.names[c] ?? "?")
              .join(", "),
          })}
        </p>
      )}
      <div className="versions-actions">
        {reviewable ? (
          <Button
            className="primary"
            onClick={() => onCompare({ kind: "proposal" })}
          >
            {t("modeling.review.open")}
          </Button>
        ) : (
          (draft.changed || inApproval) && (
            <Button
              onClick={() =>
                onCompare({ kind: inApproval ? "proposal" : "draft" })
              }
            >
              {t("modeling.versions.compare")}
            </Button>
          )
        )}
        {draft.canSubmit && (
          <Button
            className="primary"
            disabled={mutation.busy || pending || blocked.length > 0}
            onClick={() => act("submit")}
          >
            {t("modeling.versions.actions.submit")}
          </Button>
        )}
        {draft.canPublish && (
          <Button
            className="primary"
            disabled={mutation.busy || pending}
            onClick={() => act("publish")}
          >
            {t("modeling.versions.actions.publish")}
          </Button>
        )}
        {draft.canWithdraw && (
          <Button disabled={mutation.busy} onClick={() => act("withdraw")}>
            {t("modeling.versions.actions.withdraw")}
          </Button>
        )}
      </div>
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
