import type { ProcessDraft } from "@scalengi/contracts";
import {
  okSchema,
  processHistorySchema,
  validationConfigSchema,
} from "@scalengi/contracts";
import { Ellipsis } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { useCan } from "../../shared/access.js";
import { AnchoredPopover } from "../../shared/AnchoredPopover.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Loading, Modal } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ApprovalChain } from "./ApprovalChain.js";
import type { CompareTarget } from "./Comparison.js";
import { RestoreVersion } from "./RestoreVersion.js";

/**
 * The Versions panel (ADR 0043): one line for the draft with its actions, then the
 * versions that were in force, one compact row each. It never changes view: comparing
 * splits the canvas, restoring asks for confirmation in a dialog.
 */
export function ProcessVersions({
  api,
  id,
  draft,
  revision,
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
  pending: boolean;
  sessionId?: string | null;
  /** After an action: the draft and its versions are read again. */
  onChanged: () => void;
  onCompare: (target: CompareTarget) => void;
  onRestored: (revision: number) => void;
}) {
  const can = useCan();
  const { t, formatDate } = useI18n();
  const [page, setPage] = useState(1);
  const [menu, setMenu] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<{
    id: string;
    number: number;
  } | null>(null);
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const requestId = useRef<string | null>(null);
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
    history.reload();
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
  const canAct = can("process.versions") && !pending;
  const date = (at: string) =>
    formatDate(at, { dateStyle: "short", timeStyle: "short" });
  return (
    <div className="process-versions">
      <section
        className="versions-draft"
        aria-label={t("modeling.versions.draft.title")}
      >
        <div className="versions-draft-head">
          <h3>{t("modeling.versions.draft.title")}</h3>
          {hasDraft && (
            <span className="badge" data-state={draft.state}>
              {t(`modeling.versions.draft.state.${draft.state}`)}
            </span>
          )}
        </div>
        {/* Identical to the version in force: there is no draft to speak of. */}
        {!hasDraft && (
          <p className="versions-meta">{t("modeling.versions.draft.none")}</p>
        )}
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
        {draft.progress && draft.progress.contributors.length > 0 && (
          <p className="versions-meta">
            {t("modeling.versions.contributorsShort", {
              names: draft.progress.contributors
                .map((c) => draft.progress!.names[c] ?? "?")
                .join(", "),
            })}
          </p>
        )}
        <div className="versions-actions">
          {(draft.changed || inApproval) && (
            <Button
              onClick={() =>
                onCompare({ kind: inApproval ? "proposal" : "draft" })
              }
            >
              {t("modeling.versions.compare")}
            </Button>
          )}
          {draft.canSubmit && (
            <Button
              className="primary"
              disabled={mutation.busy || !canAct || blocked.length > 0}
              onClick={() => act("submit")}
            >
              {t("modeling.versions.actions.submit")}
            </Button>
          )}
          {draft.canPublish && (
            <Button
              className="primary"
              disabled={mutation.busy || !canAct}
              onClick={() => act("publish")}
            >
              {t("modeling.versions.actions.publish")}
            </Button>
          )}
          {draft.canWithdraw && (
            <Button
              disabled={mutation.busy || !can("process.versions")}
              onClick={() => act("withdraw")}
            >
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
                                from: formatDate(version.publishedAt ?? "", {
                                  dateStyle: "short",
                                }),
                              })
                            : t("modeling.versions.periodShort", {
                                from: formatDate(version.publishedAt ?? "", {
                                  dateStyle: "short",
                                }),
                                to: formatDate(version.supersededAt ?? "", {
                                  dateStyle: "short",
                                }),
                              })}
                        </span>
                        <small>{version.publishedByName ?? ""}</small>
                      </button>
                      {draft.editable && can("process.versions") && (
                        <button
                          type="button"
                          className="version-row-menu"
                          aria-label={t("modeling.versions.actionsOf", {
                            number: version.number,
                          })}
                          aria-expanded={menu === version.id}
                          onClick={(event) => {
                            menuAnchor.current = event.currentTarget;
                            setMenu(menu === version.id ? null : version.id);
                          }}
                        >
                          <Ellipsis size={16} aria-hidden="true" />
                        </button>
                      )}
                      {menu === version.id && (
                        <AnchoredPopover
                          anchor={menuAnchor}
                          title={t("modeling.versions.actionsOf", {
                            number: version.number,
                          })}
                          width={260}
                          onClose={() => setMenu(null)}
                        >
                          <Button
                            onClick={() => {
                              setMenu(null);
                              setRestoring({
                                id: version.id,
                                number: version.number,
                              });
                            }}
                          >
                            {t("modeling.versions.restore")}
                          </Button>
                        </AnchoredPopover>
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
            onRestored={(next) => {
              setRestoring(null);
              onRestored(next);
            }}
            onCancel={() => setRestoring(null)}
          />
        </Modal>
      )}
    </div>
  );
}
