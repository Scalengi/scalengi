import type { ProcessDraft } from "@scalengi/contracts";
import { okSchema, processHistorySchema } from "@scalengi/contracts";
import { RotateCcw } from "lucide-react";
import { useCallback, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useCan } from "../../shared/access.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Loading, Modal } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import type { CompareTarget } from "./Comparison.js";
import { RestoreVersion } from "./RestoreVersion.js";

/**
 * The versions in force (ADR 0043), one compact row each; the draft and its approval
 * live in the validation menu. Opening a row compares it; restoring asks for
 * confirmation, then, under a workflow, submits the restored draft for approval.
 */
export function ProcessVersions({
  api,
  id,
  draft,
  revision,
  circuit,
  pending,
  sessionId = null,
  onChanged,
  onCompare,
  onRestored,
}: {
  api: ApiClient;
  id: string;
  draft: ProcessDraft;
  revision: number;
  /** An approval workflow applies: a restored version goes straight to approval. */
  circuit: boolean;
  /** Edits still being saved: publishing waits for them. */
  pending: boolean;
  sessionId?: string | null;
  /** After publishing: the draft is read again. */
  onChanged: () => void;
  onCompare: (target: CompareTarget) => void;
  onRestored: (revision: number) => void;
}) {
  const can = useCan();
  const { t, formatDate } = useI18n();
  const [page, setPage] = useState(1);
  const [restoring, setRestoring] = useState<{
    id: string;
    number: number;
  } | null>(null);
  const [restoreError, setRestoreError] = useState<unknown>(null);
  const validatorOnly = !draft.editable && !draft.manageable;
  const load = useCallback(
    (signal: AbortSignal) => {
      void revision;
      return validatorOnly
        ? Promise.resolve(null)
        : api.request(
            `/api/v1/processes/${id}/history?page=${page}&limit=10`,
            processHistorySchema,
            { signal },
          );
    },
    [api, id, page, revision, validatorOnly],
  );
  const history = useResource(load);
  const restoreLabel = circuit
    ? "modeling.versions.restoreSubmit"
    : "modeling.versions.restoreDirect";
  /** Under a workflow the restored draft is submitted at once (owner review 2026-12-11). */
  const restored = async (next: number) => {
    setRestoring(null);
    if (circuit && draft.state !== "in_approval")
      try {
        await api.request(`/api/v1/processes/${id}/draft/submit`, okSchema, {
          method: "POST",
          body: { requestId: crypto.randomUUID() },
        });
      } catch (error) {
        setRestoreError(error);
      }
    onRestored(next);
  };
  const date = (at: string) => formatDate(at, { dateStyle: "short" });
  // Without a workflow there is one document; publishing only records a version.
  const publish = useMutation(() => {
    onChanged();
    history.reload();
  });
  return (
    <div className="process-versions">
      {restoreError != null && <ErrorNotice error={restoreError} />}
      {!validatorOnly && (
        <section
          className="versions-history"
          aria-label={t("modeling.versions.history")}
        >
          <div className="versions-draft-head">
            <h3>{t("modeling.versions.history")}</h3>
            {history.state.status === "ready" && history.state.data && (
              <span className="versions-meta">
                {t("modeling.versions.count", {
                  count: history.state.data.total,
                })}
              </span>
            )}
          </div>
          {!circuit &&
            draft.canPublish &&
            (draft.changed || !draft.published) && (
              <div className="versions-actions">
                <Button
                  className="primary"
                  disabled={publish.busy || pending}
                  onClick={() =>
                    void publish.run(() =>
                      api.request(
                        `/api/v1/processes/${id}/draft/publish`,
                        okSchema,
                        {
                          method: "POST",
                          body: { requestId: crypto.randomUUID() },
                        },
                      ),
                    )
                  }
                >
                  {t("modeling.versions.actions.publish")}
                </Button>
                {publish.error != null && <ErrorNotice error={publish.error} />}
              </div>
            )}
          {history.state.status === "loading" && <Loading />}
          {history.state.status === "error" && (
            <ErrorNotice error={history.state.error} retry={history.reload} />
          )}
          {history.state.status === "ready" && history.state.data && (
            <>
              {history.state.data.total === 0 && (
                <p className="versions-meta">{t("modeling.versions.empty")}</p>
              )}
              <ol className="version-rows">
                {history.state.data.versions.map((version) => {
                  const inForce = version.supersededAt === null;
                  return (
                    <li key={version.id} data-in-force={inForce || undefined}>
                      <button
                        type="button"
                        className="version-row"
                        aria-label={t("modeling.versions.open", {
                          number: version.number,
                        })}
                        onClick={() =>
                          onCompare(
                            inForce
                              ? { kind: "draft" }
                              : {
                                  kind: "version",
                                  id: version.id,
                                  number: version.number,
                                },
                          )
                        }
                      >
                        <strong>
                          {t("modeling.versions.short", {
                            number: version.number,
                          })}
                        </strong>
                        <span>
                          {inForce
                            ? t("modeling.versions.inForceSince", {
                                from: date(version.publishedAt ?? ""),
                              })
                            : t("modeling.versions.periodShort", {
                                from: date(version.publishedAt ?? ""),
                                to: date(version.supersededAt ?? ""),
                              })}
                        </span>
                        <small>{version.publishedByName ?? ""}</small>
                      </button>
                      {draft.editable && can("process.versions") && (
                        <TooltipButton
                          className="version-row-menu"
                          aria-label={`${t(restoreLabel)} (${t(
                            "modeling.versions.short",
                            { number: version.number },
                          )})`}
                          tooltip={t(restoreLabel)}
                          onClick={() =>
                            setRestoring({
                              id: version.id,
                              number: version.number,
                            })
                          }
                        >
                          <RotateCcw size={15} aria-hidden="true" />
                        </TooltipButton>
                      )}
                    </li>
                  );
                })}
              </ol>
              {history.state.data.total > history.state.data.limit && (
                <nav
                  className="versions-pages"
                  aria-label={t("modeling.versions.pages")}
                >
                  <Button
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                  >
                    {t("modeling.versions.previous")}
                  </Button>
                  <span>
                    {t("modeling.versions.page", {
                      page,
                      total: Math.ceil(
                        history.state.data.total / history.state.data.limit,
                      ),
                    })}
                  </span>
                  <Button
                    disabled={
                      page * history.state.data.limit >=
                      history.state.data.total
                    }
                    onClick={() => setPage(page + 1)}
                  >
                    {t("modeling.versions.next")}
                  </Button>
                </nav>
              )}
            </>
          )}
        </section>
      )}
      {restoring && (
        <Modal
          title={t("modeling.versions.restoreTitle", {
            number: restoring.number,
          })}
          onClose={() => setRestoring(null)}
        >
          <RestoreVersion
            api={api}
            processId={id}
            versionId={restoring.id}
            sessionId={sessionId}
            onRestored={(next) => void restored(next)}
            onCancel={() => setRestoring(null)}
          />
        </Modal>
      )}
    </div>
  );
}
