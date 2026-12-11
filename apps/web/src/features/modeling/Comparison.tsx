import { validateDocument } from "@scalengi/modeling/core";
import type { DiagramDocument } from "@scalengi/modeling/core";
import type {
  DiagramPresence,
  DiagramViewportRequest,
} from "@scalengi/modeling/react";
import type { ProcessChanges } from "@scalengi/contracts";
import {
  modelingSnapshotSchema,
  processChangesSchema,
  processDraftSchema,
  processVersionSchema,
} from "@scalengi/contracts";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { ReadOnlyDiagram } from "./ReadOnlyDiagram.js";
import { registry } from "./registry.js";

/** Colours of the comparison: removed, added and changed elements. */
export const changeColors = {
  removed: "#c62828",
  added: "#2e7d32",
  changed: "#b26a00",
} as const;

/** What the right side shows; the left side is always the published version. */
export type CompareTarget =
  | { kind: "draft" }
  | { kind: "proposal" }
  | { kind: "version"; id: string; number: number };

type Translate = ReturnType<typeof useI18n>["t"];
type ProcessChange = ProcessChanges["changes"][number];

/**
 * Loads one comparison (ADR 0043, backlog items 31 and 34): the changes, computed by the
 * server, and both drawings. The revision of the draft is read once: a newer draft shows
 * a notice, not a new drawing.
 */
export function useComparison(
  api: ApiClient,
  id: string,
  /** Nothing is loaded while the canvas is not split. */
  target: CompareTarget | null,
  revision: number,
) {
  const draftApi = useMemo(() => api.readingDraft(), [api]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!target) return null;
      const query =
        target.kind === "proposal"
          ? "&proposal=true"
          : target.kind === "version"
            ? `&version=${target.id}`
            : "";
      const changes = await draftApi.request(
        `/api/v1/processes/${id}/changes?page=1&limit=100${query}`,
        processChangesSchema,
        { signal },
      );
      const empty: DiagramDocument = {
        schemaVersion: 1,
        id,
        title: "",
        nodes: [],
        edges: [],
      };
      const copy = (versionId: string) =>
        draftApi
          .request(
            `/api/v1/processes/${id}/history/${versionId}`,
            processVersionSchema,
            { signal },
          )
          .then((v) => validateDocument(v.snapshot.document, registry));
      const before = changes.base ? await copy(changes.base.id) : empty;
      let after: DiagramDocument;
      let openedAt = revision;
      if (target.kind === "version") after = await copy(target.id);
      else if (target.kind === "proposal") {
        const draft = await draftApi.request(
          `/api/v1/processes/${id}/draft`,
          processDraftSchema,
          { signal },
        );
        after = draft.proposal ? await copy(draft.proposal.id) : empty;
      } else {
        const current = await draftApi.request(
          `/api/v1/processes/${id}/document`,
          modelingSnapshotSchema,
          { signal },
        );
        after = validateDocument(current.document, registry);
        openedAt = current.revision;
      }
      return { changes, before, after, openedAt };
    },
    [draftApi, id, target],
  );
  const { state, reload } = useResource(load);
  const [focus, setFocus] = useState<{
    key: number;
    before?: DiagramViewportRequest;
    after?: DiagramViewportRequest;
  }>({ key: 0 });
  /** Centres each side on the element, when that side holds it. */
  const center = (elementId: string) => {
    if (state.status !== "ready" || !state.data) return;
    const { before, after } = state.data;
    const node = (doc: DiagramDocument) =>
      doc.nodes.some((n) => n.id === elementId)
        ? elementId
        : doc.edges.find((e) => e.id === elementId)?.sourceNodeId;
    setFocus((previous) => {
      const key = previous.key + 1;
      const next: typeof previous = { ...previous, key };
      const left = node(before);
      const right = node(after);
      if (left) next.before = { key, nodeId: left };
      if (right) next.after = { key, nodeId: right };
      return next;
    });
  };
  return { state, reload, focus, center };
}
export type Comparison = ReturnType<typeof useComparison>;

export function targetLabel(target: CompareTarget, t: Translate) {
  return target.kind === "proposal"
    ? t("modeling.compare.proposal")
    : target.kind === "version"
      ? t("modeling.versions.number", { number: target.number })
      : t("modeling.compare.draft");
}
function baseLabel(changes: ProcessChanges, t: Translate) {
  return changes.base
    ? t("modeling.compare.published", { number: changes.base.number })
    : t("modeling.compare.nothingPublished");
}

/**
 * The canvas split in two, in place of the diagram: the published version on the left,
 * read-only; the draft, the proposal or an earlier version on the right. Removed elements
 * are outlined on the left, added ones on the right, changed ones on both.
 */
export function CompareCanvas({
  comparison,
  target,
}: {
  comparison: Comparison;
  target: CompareTarget;
}) {
  const { t } = useI18n();
  const [side, setSide] = useState<"before" | "after">("after");
  const { state, reload, focus } = comparison;
  if (state.status !== "ready" || !state.data)
    return (
      <div className="compare-canvas is-loading">
        {state.status !== "error" ? (
          <Loading />
        ) : (
          <ErrorNotice error={state.error} retry={reload} />
        )}
      </div>
    );
  const { changes, before, after } = state.data;
  const labels = {
    before: baseLabel(changes, t),
    after: targetLabel(target, t),
  };
  return (
    <div className="compare-canvas" data-side={side}>
      <div
        className="compare-tabs"
        role="tablist"
        aria-label={t("modeling.compare.sides")}
      >
        {(["before", "after"] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={side === name}
            onClick={() => setSide(name)}
          >
            {labels[name]}
          </button>
        ))}
      </div>
      <CompareSide
        label={labels.before}
        side="before"
        document={before}
        changes={changes.changes}
        focus={focus.before}
      />
      <CompareSide
        label={labels.after}
        side="after"
        document={after}
        changes={changes.changes}
        focus={focus.after}
      />
    </div>
  );
}

function CompareSide({
  label,
  side,
  document,
  changes,
  focus,
}: {
  label: string;
  side: "before" | "after";
  document: DiagramDocument;
  changes: ProcessChange[];
  focus: DiagramViewportRequest | undefined;
}) {
  const { t } = useI18n();
  const presence = useMemo<DiagramPresence[]>(() => {
    const ids = (kind: "added" | "removed" | "changed") =>
      changes
        .filter(
          (c) => c.change === kind && !(kind === "changed" && c.layoutOnly),
        )
        .map((c) => c.elementId);
    return [
      {
        sessionId: "changed",
        name: t("modeling.compare.legend.changed"),
        color: changeColors.changed,
        selectedElementIds: ids("changed"),
      },
      side === "before"
        ? {
            sessionId: "removed",
            name: t("modeling.compare.legend.removed"),
            color: changeColors.removed,
            selectedElementIds: ids("removed"),
          }
        : {
            sessionId: "added",
            name: t("modeling.compare.legend.added"),
            color: changeColors.added,
            selectedElementIds: ids("added"),
          },
    ];
  }, [changes, side, t]);
  return (
    <section className="compare-side" data-side={side} aria-label={label}>
      <span className="compare-side-label" data-side={side}>
        {label}
      </span>
      <ReadOnlyDiagram
        minimap={false}
        document={document}
        presence={presence}
        {...(focus ? { viewportRequest: focus } : {})}
      />
    </section>
  );
}

/** The list of changes, in the right panel while the canvas is split. */
export function CompareChanges({
  comparison,
  target,
  revision,
  children,
}: {
  comparison: Comparison;
  target: CompareTarget;
  revision: number;
  /** The validator's decision, under the changes of the proposal. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { state, reload, center } = comparison;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  if (state.status === "loading" || !state.data) return <Loading />;
  const { changes, openedAt } = state.data;
  const stale = target.kind === "draft" && revision > openedAt;
  const { summary } = changes;
  return (
    <div className="compare-changes">
      <p className="compare-sides-line">
        <span data-side="before">{baseLabel(changes, t)}</span>
        <span aria-hidden="true">→</span>
        <span data-side="after">{targetLabel(target, t)}</span>
      </p>
      {/* The decision (or the restore) stays on top, above a long list of changes. */}
      {children}
      <ul
        className="compare-summary"
        aria-label={t("modeling.changes.summary")}
      >
        {(
          [
            ["added", summary.added],
            ["removed", summary.removed],
            ["changed", summary.changed],
            ["layout", summary.layout],
          ] as const
        ).map(([kind, count]) => (
          <li key={kind} data-change={kind}>
            {t(`modeling.changes.count.${kind}`, { count })}
          </li>
        ))}
      </ul>
      {stale && (
        <p className="notice" role="status">
          {t("modeling.compare.stale")}{" "}
          <Button onClick={reload}>{t("modeling.compare.refresh")}</Button>
        </p>
      )}
      {changes.record.length > 0 && (
        <p className="compare-record">
          {t("modeling.changes.record", {
            fields: changes.record
              .map((field) => t(`modeling.changes.field.${field}`))
              .join(", "),
          })}
        </p>
      )}
      <ul className="compare-list" aria-label={t("modeling.changes.title")}>
        {changes.changes.length === 0 && changes.record.length === 0 && (
          <li className="muted">{t("modeling.changes.none")}</li>
        )}
        {changes.changes.map((change) => (
          <li key={change.elementId}>
            <button
              type="button"
              data-change={change.layoutOnly ? "layout" : change.change}
              onClick={() => center(change.elementId)}
            >
              <span className="compare-dot" aria-hidden="true" />
              <span>{describeChange(change, t)}</span>
            </button>
          </li>
        ))}
        {changes.total > changes.changes.length && (
          <li className="muted">
            {t("modeling.compare.more", {
              count: changes.total - changes.changes.length,
            })}
          </li>
        )}
      </ul>
    </div>
  );
}

/** One line per change, in the reader's language. */
export function describeChange(change: ProcessChange, t: Translate) {
  const name =
    change.label?.trim() ||
    t(
      change.kind === "edge"
        ? "modeling.changes.unnamedLink"
        : "modeling.changes.unnamedShape",
    );
  if (change.change !== "changed")
    return t(`modeling.changes.${change.change}.${change.kind}`, { name });
  if (change.layoutOnly) return t("modeling.changes.layoutOnly", { name });
  const parts = change.aspects
    .filter((aspect) => aspect !== "layout")
    .map((aspect) =>
      aspect === "label"
        ? t("modeling.changes.aspect.label", {
            before:
              change.labelBefore?.trim() || t("modeling.changes.emptyLabel"),
          })
        : t(`modeling.changes.aspect.${aspect}`),
    );
  return t("modeling.changes.changed", { name, what: parts.join(", ") });
}
