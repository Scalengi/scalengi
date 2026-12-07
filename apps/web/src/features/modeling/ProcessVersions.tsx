import { validateDocument } from "@scalengi/modeling/core";
import type {
  ProcessVersion,
  ProcessVersionAction,
  ProcessVersionSummary,
} from "@scalengi/contracts";
import {
  idResponseSchema,
  okSchema,
  processVersionSchema,
  processVersionsSchema,
  reviewProgressSchema,
  validationConfigSchema,
} from "@scalengi/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { ResponsibilityEditor } from "../../shared/responsibilities/public.js";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { ElementLinks } from "./ElementLinks.js";
import { raciCells, raciIndex, raciTypes } from "./raci.js";
import { ReadOnlyDiagram } from "./ReadOnlyDiagram.js";
import { registry } from "./registry.js";
import { RestoreVersion } from "./RestoreVersion.js";
import { ValidationCircuit } from "./ValidationCircuit.js";

export function ProcessVersions({
  api,
  id,
  revision,
  metadataVersion,
  pending,
  readOnly = false,
  sessionId = null,
  onRestored,
}: {
  api: ApiClient;
  id: string;
  revision: number;
  metadataVersion: number;
  pending: boolean;
  readOnly?: boolean;
  sessionId?: string | null;
  onRestored: (revision: number) => void;
}) {
  const can = useCan();
  const { t, formatDate } = useI18n();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [decided, setDecided] = useState(false);
  const captureId = useRef<string | null>(null);
  const load = useCallback(
    (signal: AbortSignal) => {
      // These heads make an external edit refresh the copy's "changed since capture" warning.
      void revision;
      void metadataVersion;
      return api.request(
        `/api/v1/processes/${id}/versions?page=${page}&limit=10`,
        processVersionsSchema,
        { signal },
      );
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
  const mutation = useMutation(reload);
  if (state.status === "loading" || circuit.state.status === "loading")
    return <Loading />;
  if (circuit.state.status === "error")
    return <ErrorNotice error={circuit.state.error} retry={circuit.reload} />;
  const config = circuit.state.data;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const data = state.data;
  // A step nobody can decide blocks submission; say which one and who.
  const names = new Map(
    [...config.subjects.members, ...config.subjects.roles].map((s) => [
      s.id,
      s.name,
    ]),
  );
  const blocked = config.enabled
    ? [...new Set(config.unavailable.map((u) => u.stage))].map((stage) => ({
        step: config.steps[stage]?.name ?? String(stage + 1),
        who: config.unavailable
          .filter((u) => u.stage === stage)
          .map((u) => names.get(u.subjectId) ?? "?")
          .join(", "),
      }))
    : [];
  // The last version already holds the work in progress.
  const latest = page === 1 ? data.versions[0] : undefined;
  const unchanged = latest !== undefined && !latest.outdated;
  // A designated validator reads only what waits for them.
  const validatorOnly = !data.editable && !data.manageable;
  // An archived published version leaves readers without a version.
  const republish =
    data.manageable && !data.publishedVersionId
      ? data.versions.find((v) => v.status === "archived")
      : undefined;
  if (selected)
    return (
      <VersionDetails
        api={api}
        processId={id}
        id={selected}
        sessionId={sessionId}
        onRestored={onRestored}
        editable={data.editable && !readOnly && can("process.versions")}
        manageable={data.manageable && !readOnly}
        circuit={config.enabled}
        blocked={blocked}
        onBack={() => {
          setSelected(null);
          reload();
        }}
        onDecided={() => {
          // A validator reads the version only while it waits for them.
          setDecided(true);
          setSelected(null);
        }}
      />
    );
  // A validator without history rights: the decided version is no longer theirs to read.
  if (decided && !data.editable && !data.manageable)
    return (
      <div className="process-versions">
        <p className="notice" role="status">
          {t("modeling.versions.decided")}
        </p>
        <ValidationCircuit config={config} />
      </div>
    );
  return (
    <div className="process-versions">
      {decided && (
        <p className="notice" role="status">
          {t("modeling.versions.decided")}
        </p>
      )}
      <ValidationCircuit config={config} />
      {validatorOnly ? (
        <p>{t("modeling.versions.validatorIntro")}</p>
      ) : (
        <>
          <p className="muted">{t("modeling.versions.lifecycle")}</p>
          {!can("process.versions") && (
            <p className="muted" role="note">
              {t("access.denied.versions")}
            </p>
          )}
          <p>{t("modeling.versions.explanation")}</p>
        </>
      )}
      {blocked.length > 0 && !validatorOnly && (
        <p className="notice" role="note">
          {blocked.map((b) => t("modeling.versions.blocked", b)).join(" ")}
        </p>
      )}
      {republish && (
        <p className="notice" role="note">
          {t("modeling.versions.noPublished", { number: republish.number })}{" "}
          <Button onClick={() => setSelected(republish.id)}>
            {t("modeling.versions.openArchived", {
              number: republish.number,
            })}
          </Button>
        </p>
      )}
      <div className="panel-heading">
        <span>{t("modeling.versions.count", { count: data.total })}</span>
        {data.editable && !readOnly && (
          <Button
            className="primary"
            disabled={mutation.busy || pending || unchanged}
            onClick={() =>
              void mutation.run(async () => {
                captureId.current ??= crypto.randomUUID();
                const created = await api.request(
                  `/api/v1/processes/${id}/versions`,
                  idResponseSchema,
                  {
                    method: "POST",
                    body: {
                      requestId: captureId.current,
                      processVersion: data.processVersion,
                      documentRevision: data.documentRevision,
                      responsibilityRevision: data.responsibilityRevision,
                      linkRevision: data.linkRevision,
                    },
                  },
                );
                captureId.current = null;
                setSelected(created.id);
              })
            }
          >
            {mutation.busy
              ? t("modeling.versions.capturing")
              : t("modeling.versions.capture")}
          </Button>
        )}
      </div>
      {pending && <p role="status">{t("modeling.versions.waitPending")}</p>}
      {unchanged && data.editable && !readOnly && !pending && (
        <p className="muted" role="note">
          {t("modeling.versions.unchanged", { number: latest.number })}
        </p>
      )}
      {mutation.error != null && <ErrorNotice error={mutation.error} />}
      {!data.total && (
        <p className="notice">
          {t(
            validatorOnly
              ? "modeling.versions.emptyValidator"
              : "modeling.versions.empty",
          )}
        </p>
      )}
      <ol className="version-list">
        {data.versions.map((version) => (
          <li key={version.id}>
            <div>
              <strong>
                {t("modeling.versions.number", { number: version.number })}
              </strong>{" "}
              <span className="badge">
                {t(`modeling.versions.status.${version.status}`)}
              </span>
              <p>{version.name}</p>
              <small>
                {formatDate(version.createdAt, {
                  dateStyle: "short",
                  timeStyle: "medium",
                })}
                {version.outdated && ` · ${t("modeling.versions.outdated")}`}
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
      {data.total > data.limit && (
        <nav className="form-actions" aria-label={t("modeling.versions.pages")}>
          <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t("modeling.versions.previous")}
          </Button>
          <span>
            {t("modeling.versions.page", {
              page,
              total: Math.ceil(data.total / data.limit),
            })}
          </span>
          <Button
            disabled={page * data.limit >= data.total}
            onClick={() => setPage(page + 1)}
          >
            {t("modeling.versions.next")}
          </Button>
        </nav>
      )}
    </div>
  );
}
/**
 * With a circuit, writers submit and the last approval publishes;
 * without one, a manager publishes. A review is about a frozen copy, so it stays
 * decidable when the work changed since. Gérer may republish an archived version.
 */
function allowed(
  version: ProcessVersionSummary,
  editable: boolean,
  manageable: boolean,
  canDecide: boolean,
  circuit: boolean,
): ProcessVersionAction[] {
  const result: ProcessVersionAction[] = [];
  if (circuit && editable && version.status === "draft" && !version.outdated)
    result.push("submit");
  if (canDecide && version.status === "review")
    result.push("approve", "reject");
  if (
    manageable &&
    (version.status === "approved" ||
      version.status === "archived" ||
      (!circuit && version.status === "draft"))
  )
    result.push("publish");
  // Gérer takes a version out of review without deciding it.
  if (manageable && version.status === "review") result.push("withdraw");
  if (manageable && version.status !== "archived") result.push("archive");
  return result;
}
function VersionDetails({
  api,
  processId,
  id,
  editable,
  manageable,
  circuit,
  blocked,
  onBack,
  onDecided,
  sessionId,
  onRestored,
}: {
  api: ApiClient;
  processId: string;
  id: string;
  editable: boolean;
  manageable: boolean;
  circuit: boolean;
  blocked: { step: string; who: string }[];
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
    async (signal: AbortSignal) => {
      const [version, review] = await Promise.all([
        api.request(
          `/api/v1/processes/${processId}/versions/${id}`,
          processVersionSchema,
          { signal },
        ),
        api.request(
          `/api/v1/processes/${processId}/versions/${id}/review`,
          reviewProgressSchema,
          { signal },
        ),
      ]);
      return { ...version, review };
    },
    [api, processId, id],
  );
  const { state, reload } = useResource(load, true);
  useEffect(() => {
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [reload]);
  const decision = useRef(false);
  const mutation = useMutation(() => {
    setReason("");
    if (decision.current && !editable && !manageable) onDecided();
    else reload();
  });
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const { version, metadata, snapshot, events, responsibilities, review } =
    state.data;
  const nameOf = (id: string) => review.names[id] ?? null;
  // Who the current step waits for.
  const waitingFor =
    version.status === "review" && review.steps[review.stage]
      ? review.steps[review.stage]!.validators.map(
          (v) => nameOf(v.subjectId) ?? "?",
        )
      : [];
  // An approval agrees to one step; only the last one validates the version.
  const lastStep =
    review.steps.length === 0 || review.stage + 1 >= review.steps.length;
  // A rejected copy sent again unchanged.
  const rejected =
    version.status === "draft" && events.some((e) => e.action === "reject");
  const unavailable =
    mutation.error instanceof ApiError &&
    mutation.error.code === "VALIDATOR_UNAVAILABLE";
  const available = allowed(
    version,
    editable,
    manageable,
    state.data.review.canDecide,
    circuit,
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
          {t(`modeling.versions.status.${version.status}`)}
        </span>
      </div>
      <p className="muted">
        {t("modeling.versions.savedOn", {
          date: formatDate(version.createdAt, {
            dateStyle: "short",
            timeStyle: "medium",
          }),
        })}
      </p>
      {version.outdated && (
        <p className="notice">{t("modeling.versions.outdatedDetail")}</p>
      )}
      {metadata.description && <p>{metadata.description}</p>}
      {waitingFor.length > 0 && (
        <p className="muted" role="status">
          {t("modeling.versions.waitingFor", {
            step: review.steps[review.stage]!.name,
            names: waitingFor.join(", "),
          })}
        </p>
      )}
      {!!state.data.review.steps.length && (
        <ol
          className="version-events"
          aria-label={t("modeling.versions.steps")}
        >
          {state.data.review.steps.map((step, index) => (
            <li
              key={index}
              aria-current={
                version.status === "review" && state.data.review.stage === index
                  ? "step"
                  : undefined
              }
            >
              {step.name} ·{" "}
              {state.data.review.decisions.find((d) => d.stage === index)
                ?.action === "reject"
                ? t("modeling.versions.step.rejected")
                : index < state.data.review.stage
                  ? t("modeling.versions.step.approved")
                  : index === state.data.review.stage &&
                      version.status === "review"
                    ? t("modeling.versions.step.waiting")
                    : t("modeling.versions.step.upcoming")}
            </li>
          ))}
        </ol>
      )}
      <Button aria-expanded={preview} onClick={() => setPreview(!preview)}>
        {preview
          ? t("modeling.versions.hideDiagram")
          : t("modeling.versions.showDiagram")}
      </Button>
      {preview && (
        <VersionPreview
          api={api}
          versionId={id}
          snapshot={snapshot}
          responsibilities={responsibilities}
        />
      )}
      {editable && (
        <Button
          disabled={mutation.busy}
          aria-expanded={restoring}
          onClick={() => setRestoring(!restoring)}
        >
          {t("modeling.versions.restore")}
        </Button>
      )}
      {restoring && editable && (
        <RestoreVersion
          api={api}
          processId={processId}
          versionId={id}
          sessionId={sessionId}
          onRestored={onRestored}
          onCancel={() => setRestoring(false)}
        />
      )}
      {!restoring && rejected && available.includes("submit") && (
        <p className="notice" role="note">
          {t("modeling.versions.rejectedUnchanged")}
        </p>
      )}
      {!restoring &&
        available.includes("submit") &&
        blocked.map((b) => (
          <p className="notice" role="note" key={b.step}>
            {t("modeling.versions.blocked", b)}
          </p>
        ))}
      {!restoring && !!available.length && (
        <>
          {available.some((a) => a === "reject" || a === "archive") && (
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
          )}
          <div className="form-actions">
            {available.map((action) => (
              <Button
                key={action}
                className={
                  ["approve", "publish"].includes(action)
                    ? "primary"
                    : undefined
                }
                disabled={
                  mutation.busy ||
                  (action === "submit" && blocked.length > 0) ||
                  (["reject", "archive"].includes(action) && !reason.trim())
                }
                onClick={() => {
                  decision.current =
                    action === "approve" || action === "reject";
                  void mutation.run(() =>
                    api.request(
                      `/api/v1/processes/${processId}/versions/${id}/transitions`,
                      okSchema,
                      {
                        method: "POST",
                        body: {
                          action,
                          stateVersion: version.stateVersion,
                          reason: reason.trim(),
                        },
                      },
                    ),
                  );
                }}
              >
                {action === "approve" && !lastStep
                  ? t("modeling.versions.actions.approveStep", {
                      step: review.steps[review.stage]?.name ?? "",
                    })
                  : action === "publish" && version.status === "archived"
                    ? t("modeling.versions.actions.republish", {
                        number: version.number,
                      })
                    : t(`modeling.versions.actions.${action}`)}
              </Button>
            ))}
          </div>
        </>
      )}
      {mutation.error != null &&
        (unavailable ? (
          <p role="alert" className="notice error">
            {blocked.length
              ? blocked.map((b) => t("modeling.versions.blocked", b)).join(" ")
              : t("modeling.versions.blockedUnknown")}
          </p>
        ) : (
          <ErrorNotice error={mutation.error} retry={reload} />
        ))}
      <h3>{t("modeling.versions.history")}</h3>
      <ol className="version-events">
        {events.map((event) => (
          <li key={event.sequence}>
            <strong>
              {event.action === "approve" && event.toStatus === "review"
                ? t("modeling.versions.events.stageApproved", {
                    step:
                      (event.stage !== null &&
                        review.steps[event.stage]?.name) ||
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
  return superseded
    ? t("modeling.versions.events.supersededBy", { number: superseded[1]! })
    : reason;
}
