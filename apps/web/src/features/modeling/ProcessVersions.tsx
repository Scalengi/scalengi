import { validateDocument } from "@scalengi/modeling/core";
import type { ProcessDraft, ProcessVersion } from "@scalengi/contracts";
import {
  okSchema,
  processDraftSchema,
  processHistorySchema,
  processVersionSchema,
  validationConfigSchema,
} from "@scalengi/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { ResponsibilityEditor } from "../../shared/responsibilities/public.js";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { DraftChanges } from "./DraftChanges.js";
import { ElementLinks } from "./ElementLinks.js";
import { raciCells, raciIndex, raciTypes } from "./raci.js";
import { ReadOnlyDiagram } from "./ReadOnlyDiagram.js";
import { registry } from "./registry.js";
import { RestoreVersion } from "./RestoreVersion.js";
import { ValidationCircuit } from "./ValidationCircuit.js";

type Blocked = { step: string; who: string }[];

/**
 * The draft of the diagram and the versions that were in force (ADR 0043). The draft is
 * the current document: authors submit it for approval, or a manager publishes it when the
 * catalog has no approval workflow. The last approval publishes the submitted revision.
 */
export function ProcessVersions({
  api,
  id,
  revision,
  metadataVersion,
  pending,
  readOnly = false,
  sessionId = null,
  onCompare,
  onRestored,
}: {
  api: ApiClient;
  id: string;
  revision: number;
  metadataVersion: number;
  pending: boolean;
  readOnly?: boolean;
  sessionId?: string | null;
  /** Opens the side-by-side comparison, of the draft or of the proposal. */
  onCompare?: (proposal: boolean) => void;
  onRestored: (revision: number) => void;
}) {
  const can = useCan();
  const { t, formatDate } = useI18n();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [decided, setDecided] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const requestId = useRef<string | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      // These heads refresh whether the draft differs from the version in force.
      void revision;
      void metadataVersion;
      const draft = await api.request(
        `/api/v1/processes/${id}/draft`,
        processDraftSchema,
        { signal },
      );
      // A validator without writing rights reads only the proposal.
      const history =
        draft.editable || draft.manageable
          ? await api.request(
              `/api/v1/processes/${id}/history?page=${page}&limit=10`,
              processHistorySchema,
              { signal },
            )
          : null;
      return { draft, history };
    },
    [api, id, page, revision, metadataVersion],
  );
  const { state, reload } = useResource(load);
  // The catalogue's circuit decides which actions exist.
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
    reload();
  });
  if (state.status === "loading" || circuit.state.status === "loading")
    return <Loading />;
  if (circuit.state.status === "error")
    return <ErrorNotice error={circuit.state.error} retry={circuit.reload} />;
  const config = circuit.state.data;
  // A validator whose decision closed their step no longer reads the draft.
  if (decided && state.status === "error")
    return (
      <div className="process-versions">
        <p className="notice" role="status">
          {t("modeling.versions.decided")}
        </p>
        <ValidationCircuit config={config} />
      </div>
    );
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const { draft, history } = state.data;
  // A step nobody can decide blocks submission; say which one and who.
  const names = new Map(
    [...config.subjects.members, ...config.subjects.roles].map((s) => [
      s.id,
      s.name,
    ]),
  );
  const blocked: Blocked = config.enabled
    ? [...new Set(config.unavailable.map((u) => u.stage))].map((stage) => ({
        step: config.steps[stage]?.name ?? String(stage + 1),
        who: config.unavailable
          .filter((u) => u.stage === stage)
          .map((u) => names.get(u.subjectId) ?? "?")
          .join(", "),
      }))
    : [];
  const validatorOnly = !draft.editable && !draft.manageable;
  const act = (action: "submit" | "publish" | "withdraw") =>
    void mutation.run(() => {
      requestId.current ??= crypto.randomUUID();
      const path = {
        submit: `/api/v1/processes/${id}/draft/submit`,
        publish: `/api/v1/processes/${id}/draft/publish`,
        withdraw: `/api/v1/processes/${id}/draft/withdraw`,
      }[action];
      return api.request(path, okSchema, {
        method: "POST",
        body: {
          ...(action === "withdraw"
            ? { stateVersion: draft.proposal?.stateVersion }
            : { requestId: requestId.current }),
        },
      });
    });
  if (selected)
    return (
      <VersionDetails
        api={api}
        processId={id}
        id={selected}
        sessionId={sessionId}
        onRestored={onRestored}
        onCompare={onCompare}
        draft={draft.proposal?.id === selected ? draft : null}
        editable={draft.editable && !readOnly && can("process.versions")}
        onBack={() => {
          setSelected(null);
          reload();
        }}
        onDecided={() => {
          // A validator reads the proposal only while it waits for them.
          setDecided(true);
          setSelected(null);
          // A validator only reads the draft while it waits for them.
          if (!validatorOnly) reload();
        }}
      />
    );
  if (decided && validatorOnly)
    return (
      <div className="process-versions">
        <p className="notice" role="status">
          {t("modeling.versions.decided")}
        </p>
        <ValidationCircuit config={config} />
      </div>
    );
  const progress = draft.progress;
  const waitingFor =
    progress && progress.steps[progress.stage]
      ? progress.steps[progress.stage]!.validators.map(
          (v) => progress.names[v.subjectId] ?? "?",
        )
      : [];
  const writable = !readOnly && !pending;
  return (
    <div className="process-versions">
      {decided && (
        <p className="notice" role="status">
          {t("modeling.versions.decided")}
        </p>
      )}
      <ValidationCircuit config={config} />
      {!validatorOnly && !can("process.versions") && (
        <p className="muted" role="note">
          {t("access.denied.versions")}
        </p>
      )}
      <section aria-label={t("modeling.versions.draft.title")}>
        <div className="panel-heading">
          <h3>{t("modeling.versions.draft.title")}</h3>
          <span className="badge">
            {t(`modeling.versions.draft.state.${draft.state}`)}
          </span>
        </div>
        {validatorOnly ? (
          <p>{t("modeling.versions.validatorIntro")}</p>
        ) : (
          <p className="muted">
            {draft.state === "in_approval"
              ? t("modeling.versions.draft.inApproval")
              : draft.changed
                ? draft.published
                  ? t("modeling.versions.draft.changed")
                  : t("modeling.versions.draft.neverPublished")
                : t("modeling.versions.draft.unchanged")}
          </p>
        )}
        {!validatorOnly && draft.changed && (
          <>
            <Button
              aria-expanded={showChanges}
              onClick={() => setShowChanges(!showChanges)}
            >
              {showChanges
                ? t("modeling.changes.hide")
                : t("modeling.changes.show")}
            </Button>
            {showChanges && (
              <DraftChanges
                api={api}
                id={id}
                {...(onCompare ? { onCompare: () => onCompare(false) } : {})}
                revision={revision}
                metadataVersion={metadataVersion}
              />
            )}
          </>
        )}
        {draft.refusal && (
          <p className="notice" role="note">
            {t("modeling.versions.draft.refused", {
              name: draft.refusal.actorName ?? "?",
              date: formatDate(draft.refusal.createdAt, {
                dateStyle: "short",
                timeStyle: "short",
              }),
              reason: draft.refusal.reason,
            })}
          </p>
        )}
        {progress && progress.steps.length > 0 && (
          <ol
            className="version-events"
            aria-label={t("modeling.versions.steps")}
          >
            {progress.steps.map((step, index) => (
              <li
                key={index}
                aria-current={progress.stage === index ? "step" : undefined}
              >
                {step.name} ·{" "}
                {index < progress.stage
                  ? t("modeling.versions.step.approved")
                  : index === progress.stage
                    ? t("modeling.versions.step.waiting")
                    : t("modeling.versions.step.upcoming")}
              </li>
            ))}
          </ol>
        )}
        {waitingFor.length > 0 && (
          <p className="muted" role="status">
            {t("modeling.versions.waitingFor", {
              step: progress!.steps[progress!.stage]!.name,
              names: waitingFor.join(", "),
            })}
          </p>
        )}
        {progress && progress.contributors.length > 0 && (
          <p className="muted">
            {t("modeling.versions.contributors", {
              names: progress.contributors
                .map((c) => progress.names[c] ?? "?")
                .join(", "),
            })}
          </p>
        )}
        {draft.canSubmit && blocked.length > 0 && (
          <p className="notice" role="note">
            {blocked.map((b) => t("modeling.versions.blocked", b)).join(" ")}
          </p>
        )}
        {pending && draft.state === "in_progress" && !readOnly && (
          <p role="status">{t("modeling.versions.waitPending")}</p>
        )}
        <div className="form-actions">
          {draft.proposal && (
            <Button
              className={progress?.canDecide ? "primary" : undefined}
              onClick={() => setSelected(draft.proposal!.id)}
            >
              {progress?.canDecide
                ? t("modeling.versions.draft.review")
                : t("modeling.versions.draft.openProposal")}
            </Button>
          )}
          {draft.canSubmit && !readOnly && (
            <Button
              className="primary"
              disabled={mutation.busy || !writable || blocked.length > 0}
              onClick={() => act("submit")}
            >
              {t("modeling.versions.actions.submit")}
            </Button>
          )}
          {draft.canPublish && !readOnly && (
            <Button
              className="primary"
              disabled={mutation.busy || !writable}
              onClick={() => act("publish")}
            >
              {t("modeling.versions.actions.publish")}
            </Button>
          )}
          {draft.canWithdraw && !readOnly && (
            <Button disabled={mutation.busy} onClick={() => act("withdraw")}>
              {t("modeling.versions.actions.withdraw")}
            </Button>
          )}
        </div>
        {mutation.error != null &&
          (mutation.error instanceof ApiError &&
          mutation.error.code === "VALIDATOR_UNAVAILABLE" ? (
            <p role="alert" className="notice error">
              {blocked.length
                ? blocked
                    .map((b) => t("modeling.versions.blocked", b))
                    .join(" ")
                : t("modeling.versions.blockedUnknown")}
            </p>
          ) : (
            <ErrorNotice error={mutation.error} retry={reload} />
          ))}
      </section>
      {history && (
        <section aria-label={t("modeling.versions.history")}>
          <div className="panel-heading">
            <h3>{t("modeling.versions.history")}</h3>
            <span>
              {t("modeling.versions.count", { count: history.total })}
            </span>
          </div>
          {!history.total && (
            <p className="notice">{t("modeling.versions.empty")}</p>
          )}
          <ol className="version-list">
            {history.versions.map((version) => (
              <li key={version.id}>
                <div>
                  <strong>
                    {t("modeling.versions.number", { number: version.number })}
                  </strong>{" "}
                  {version.supersededAt === null && (
                    <span className="badge">
                      {t("modeling.versions.inForce")}
                    </span>
                  )}
                  <p>{version.name}</p>
                  <small>
                    {version.supersededAt
                      ? t("modeling.versions.period", {
                          from: formatDate(version.publishedAt ?? "", {
                            dateStyle: "short",
                          }),
                          to: formatDate(version.supersededAt, {
                            dateStyle: "short",
                          }),
                        })
                      : t("modeling.versions.since", {
                          from: formatDate(version.publishedAt ?? "", {
                            dateStyle: "short",
                            timeStyle: "short",
                          }),
                        })}
                    {version.publishedByName &&
                      ` · ${t("modeling.versions.publishedBy", { name: version.publishedByName })}`}
                  </small>
                </div>
                <Button
                  aria-label={t("modeling.versions.open", {
                    number: version.number,
                  })}
                  onClick={() => setSelected(version.id)}
                >
                  {t("modeling.versions.consult")}
                </Button>
              </li>
            ))}
          </ol>
          {history.total > history.limit && (
            <nav
              className="form-actions"
              aria-label={t("modeling.versions.pages")}
            >
              <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t("modeling.versions.previous")}
              </Button>
              <span>
                {t("modeling.versions.page", {
                  page,
                  total: Math.ceil(history.total / history.limit),
                })}
              </span>
              <Button
                disabled={page * history.limit >= history.total}
                onClick={() => setPage(page + 1)}
              >
                {t("modeling.versions.next")}
              </Button>
            </nav>
          )}
        </section>
      )}
    </div>
  );
}
/**
 * One frozen copy: a version that was in force, or the proposal in approval. Its
 * validators approve or refuse it here; authors may restore a version into the draft.
 */
function VersionDetails({
  api,
  processId,
  id,
  draft,
  editable,
  onBack,
  onDecided,
  sessionId,
  onRestored,
  onCompare,
}: {
  api: ApiClient;
  processId: string;
  id: string;
  onCompare?: ((proposal: boolean) => void) | undefined;
  /** The draft, when this copy is its proposal in approval. */
  draft: ProcessDraft | null;
  editable: boolean;
  onBack: () => void;
  onDecided: () => void;
  sessionId: string | null;
  onRestored: (revision: number) => void;
}) {
  const { t, formatDate } = useI18n();
  const [reason, setReason] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [preview, setPreview] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes/${processId}/history/${id}`,
        processVersionSchema,
        { signal },
      ),
    [api, processId, id],
  );
  const { state, reload } = useResource(load, true);
  const mutation = useMutation(() => {
    setReason("");
    onDecided();
  });
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const { version, metadata, snapshot, events, responsibilities } = state.data;
  const progress = draft?.progress ?? null;
  const canDecide = progress?.canDecide === true;
  // An approval agrees to one step; only the last one publishes.
  const lastStep =
    !progress ||
    progress.steps.length === 0 ||
    progress.stage + 1 >= progress.steps.length;
  const decide = (action: "approve" | "reject") =>
    void mutation.run(() =>
      api.request(`/api/v1/processes/${processId}/draft/decisions`, okSchema, {
        method: "POST",
        body: {
          action,
          stateVersion: version.stateVersion,
          reason: reason.trim(),
        },
      }),
    );
  return (
    <div className="process-versions">
      <Button onClick={onBack}>{t("modeling.versions.back")}</Button>
      <div className="panel-heading">
        <h3>
          {t("modeling.versions.number", { number: version.number })} ·{" "}
          {metadata.name}
        </h3>
        <span className="badge">
          {draft
            ? t("modeling.versions.draft.state.in_approval")
            : version.supersededAt === null
              ? t("modeling.versions.inForce")
              : t("modeling.versions.former")}
        </span>
      </div>
      <p className="muted">
        {t("modeling.versions.savedOn", {
          date: formatDate(version.publishedAt ?? version.createdAt, {
            dateStyle: "short",
            timeStyle: "medium",
          }),
        })}
      </p>
      {metadata.description && <p>{metadata.description}</p>}
      <Button aria-expanded={preview} onClick={() => setPreview(!preview)}>
        {preview
          ? t("modeling.versions.hideDiagram")
          : t("modeling.versions.showDiagram")}
      </Button>
      {draft && onCompare && (
        <Button onClick={() => onCompare(true)}>
          {t("modeling.compare.open")}
        </Button>
      )}
      {preview && (
        <VersionPreview
          api={api}
          versionId={id}
          snapshot={snapshot}
          responsibilities={responsibilities}
        />
      )}
      {editable && !draft && (
        <Button
          aria-expanded={restoring}
          onClick={() => setRestoring(!restoring)}
        >
          {t("modeling.versions.restore")}
        </Button>
      )}
      {restoring && editable && !draft && (
        <RestoreVersion
          api={api}
          processId={processId}
          versionId={id}
          sessionId={sessionId}
          onRestored={onRestored}
          onCancel={() => setRestoring(false)}
        />
      )}
      {canDecide && (
        <>
          <Field
            label={t("modeling.versions.reason")}
            hint={t("modeling.versions.reasonHint")}
          >
            <textarea
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="form-actions">
            <Button
              className="primary"
              disabled={mutation.busy}
              onClick={() => decide("approve")}
            >
              {!lastStep
                ? t("modeling.versions.actions.approveStep", {
                    step: progress!.steps[progress!.stage]?.name ?? "",
                  })
                : t("modeling.versions.actions.approve")}
            </Button>
            <Button
              disabled={mutation.busy || !reason.trim()}
              onClick={() => decide("reject")}
            >
              {t("modeling.versions.actions.reject")}
            </Button>
          </div>
        </>
      )}
      {mutation.error != null && (
        <ErrorNotice error={mutation.error} retry={reload} />
      )}
      <h3>{t("modeling.versions.events.title")}</h3>
      <ol className="version-events">
        {events
          .filter((event) => event.action !== "capture")
          .map((event) => (
            <li key={event.sequence}>
              <strong>
                {event.action === "approve" && event.toStatus === "review"
                  ? t("modeling.versions.events.stageApproved", {
                      step:
                        (event.stage !== null &&
                          progress?.steps[event.stage]?.name) ||
                        String((event.stage ?? 0) + 1),
                    })
                  : t(`modeling.versions.events.${event.action}`)}
              </strong>{" "}
              ·{" "}
              {formatDate(event.createdAt, {
                dateStyle: "short",
                timeStyle: "medium",
              })}
              {event.actorName && (
                <>
                  {" · "}
                  <span>{event.actorName}</span>
                </>
              )}
              {event.reason && (
                <p>{eventReason(event.action, event.reason, t)}</p>
              )}
            </li>
          ))}
      </ol>
    </div>
  );
}

function VersionPreview({
  api,
  versionId,
  snapshot,
  responsibilities,
}: {
  api: ApiClient;
  versionId: string;
  snapshot: ProcessVersion["snapshot"];
  responsibilities: ProcessVersion["responsibilities"];
}) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0),
    [selected, setSelected] = useState<string | null>(null);
  const document = useMemo(
    () => validateDocument(snapshot.document, registry),
    [snapshot.document],
  );
  const index = useMemo(
    () => raciIndex(document, responsibilities),
    [document, responsibilities],
  );
  const element = [...document.nodes, ...document.edges].find(
    (item) => item.id === selected,
  );
  const projected =
    element && "shapeId" in element ? raciCells(element, index) : null;
  const inherited = projected
    ? raciTypes.flatMap((type) =>
        projected.cells[type].filter((item) => item.inheritedFrom !== null),
      )
    : [];
  useEffect(() => {
    const target = container.current;
    if (!target) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="version-snapshot">
      <div
        ref={container}
        className="version-preview"
        aria-label={t("modeling.versions.readOnlyDiagram")}
      >
        {width > 0 && (
          <ReadOnlyDiagram
            key={width}
            minimap={false}
            document={document}
            onSelectNode={setSelected}
            onSelectEdge={setSelected}
          />
        )}
      </div>
      {element && (
        <section
          className="version-element-details"
          aria-label={t("modeling.versions.details")}
        >
          <div className="panel-heading">
            <h3>{element.label || t("modeling.unnamedElement")}</h3>
            <Button
              aria-label={t("modeling.versions.closeDetails")}
              onClick={() => setSelected(null)}
            >
              {t("modeling.versions.close")}
            </Button>
          </div>
          <h3>{t("modeling.responsibilities.title")}</h3>
          <ResponsibilityEditor
            direct={responsibilities.filter(
              (item) => item.elementId === element.id,
            )}
            inherited={inherited}
            readOnly
            loadSubjects={async () => []}
            onAdd={async () => {}}
            onRemove={async () => {}}
          />
          <ElementLinks
            api={api}
            documentId={document.id}
            elementId={element.id}
            versionId={versionId}
            revision={snapshot.revision}
            pending={false}
            readOnly
          />
          {projected?.truncated && (
            <p className="muted">{t("modeling.versions.inheritedLimit")}</p>
          )}
        </section>
      )}
    </div>
  );
}

/** A reason written by the server ("Superseded by version 4") in the reader's language. */
function eventReason(
  action: string,
  reason: string,
  t: ReturnType<typeof useI18n>["t"],
) {
  const superseded =
    action === "supersede" && /^Superseded by version (\d+)$/.exec(reason);
  if (superseded)
    return t("modeling.versions.events.supersededBy", {
      number: superseded[1]!,
    });
  if (
    reason === "Published automatically after the last approval" ||
    reason === "Publication automatique après le dernier accord"
  )
    return t("modeling.versions.events.automatic");
  if (reason === "Closed by the upgrade to Scalengi 1.1")
    return t("modeling.versions.events.upgraded");
  return reason;
}
