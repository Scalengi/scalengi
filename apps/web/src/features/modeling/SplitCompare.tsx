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
import { useCallback, useMemo, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, ErrorNotice, Loading, Modal } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { describeChange } from "./DraftChanges.js";
import { ReadOnlyDiagram } from "./ReadOnlyDiagram.js";
import { registry } from "./registry.js";

/** Colours of the comparison: removed, added and changed elements. */
export const changeColors = {
  removed: "#c62828",
  added: "#2e7d32",
  changed: "#b26a00",
} as const;

/**
 * The published version and the draft (or the proposal in approval) side by side
 * (backlog item 34): removed elements on the left, added on the right, changed on both.
 * The list centres both sides on an element.
 */
export function SplitCompare({
  api,
  id,
  proposal = false,
  revision,
  onClose,
}: {
  api: ApiClient;
  id: string;
  /** Compare the proposal in approval instead of the draft. */
  proposal?: boolean;
  /** Current revision of the draft: a newer one than at opening asks to refresh. */
  revision: number;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [side, setSide] = useState<"before" | "after">("after");
  /** Each side centres only on an element it holds. */
  const [focus, setFocus] = useState<{
    before?: DiagramViewportRequest;
    after?: DiagramViewportRequest;
  }>({});
  const draftApi = useMemo(() => api.readingDraft(), [api]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const changes = await draftApi.request(
        `/api/v1/processes/${id}/changes?page=1&limit=100&proposal=${proposal}`,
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
      if (proposal) {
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
    // The revision is read once: a newer draft shows a notice, not a new drawing.
    [draftApi, id, proposal],
  );
  const { state, reload } = useResource(load);
  const title = proposal
    ? t("modeling.compare.titleProposal")
    : t("modeling.compare.title");
  if (state.status !== "ready")
    return (
      <Modal title={title} onClose={onClose} className="split-compare">
        {state.status === "loading" ? (
          <Loading />
        ) : (
          <ErrorNotice error={state.error} retry={reload} />
        )}
      </Modal>
    );
  const { changes, before, after, openedAt } = state.data;
  const stale = !proposal && revision > openedAt;
  const center = (elementId: string) => {
    const node = (doc: DiagramDocument) =>
      doc.nodes.some((n) => n.id === elementId)
        ? elementId
        : doc.edges.find((e) => e.id === elementId)?.sourceNodeId;
    setFocus((previous) => {
      const key =
        Math.max(previous.before?.key ?? 0, previous.after?.key ?? 0) + 1;
      const next = { ...previous };
      for (const [name, doc] of [
        ["before", before],
        ["after", after],
      ] as const) {
        const nodeId = node(doc);
        if (nodeId) next[name] = { key, nodeId };
      }
      return next;
    });
  };
  return (
    <Modal title={title} onClose={onClose} className="split-compare">
      {stale && (
        <p className="notice" role="status">
          {t("modeling.compare.stale")}{" "}
          <Button onClick={reload}>{t("modeling.compare.refresh")}</Button>
        </p>
      )}
      {changes.record.length > 0 && (
        <p>
          {t("modeling.changes.record", {
            fields: changes.record
              .map((field) => t(`modeling.changes.field.${field}`))
              .join(", "),
          })}
        </p>
      )}
      <div
        className="split-compare-tabs"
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
            {name === "before"
              ? sideTitle(changes, t)
              : proposal
                ? t("modeling.compare.proposal")
                : t("modeling.compare.draft")}
          </button>
        ))}
      </div>
      <div className="split-compare-sides" data-side={side}>
        <CompareSide
          label={sideTitle(changes, t)}
          side="before"
          document={before}
          changes={changes}
          focus={focus.before}
        />
        <CompareSide
          label={
            proposal
              ? t("modeling.compare.proposal")
              : t("modeling.compare.draft")
          }
          side="after"
          document={after}
          changes={changes}
          focus={focus.after}
        />
      </div>
      <ul
        className="split-compare-list"
        aria-label={t("modeling.changes.title")}
      >
        {changes.changes.length === 0 && (
          <li className="muted">{t("modeling.changes.none")}</li>
        )}
        {changes.changes.map((change) => (
          <li key={change.elementId}>
            <button
              type="button"
              data-change={change.layoutOnly ? "layout" : change.change}
              onClick={() => center(change.elementId)}
            >
              {describeChange(change, t)}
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
    </Modal>
  );
}

function sideTitle(
  changes: ProcessChanges,
  t: ReturnType<typeof useI18n>["t"],
) {
  return changes.base
    ? t("modeling.compare.published", { number: changes.base.number })
    : t("modeling.compare.nothingPublished");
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
  changes: ProcessChanges;
  focus: DiagramViewportRequest | undefined;
}) {
  const { t } = useI18n();
  // Removed elements are drawn only on the left, added only on the right.
  const presence = useMemo<DiagramPresence[]>(() => {
    const ids = (kind: "added" | "removed" | "changed") =>
      changes.changes
        .filter(
          (c) => c.change === kind && !(kind === "changed" && c.layoutOnly),
        )
        .map((c) => c.elementId);
    const entries: DiagramPresence[] = [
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
    return entries;
  }, [changes, side, t]);
  return (
    <section className="split-compare-side" data-side={side} aria-label={label}>
      <h3>{label}</h3>
      <div className="split-compare-canvas">
        <ReadOnlyDiagram
          minimap={false}
          document={document}
          presence={presence}
          {...(focus ? { viewportRequest: focus } : {})}
        />
      </div>
    </section>
  );
}
