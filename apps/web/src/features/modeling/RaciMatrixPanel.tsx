import type { DiagramSession } from "@scalengi/modeling/core";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import type { CanvasProjection, ResponsibilityMode } from "@scalengi/contracts";
import {
  responsibilityMatrixSchema,
  responsibilitySubjectTypes,
} from "@scalengi/contracts";
import { Download, Plus, ShieldUser, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { downloadFile, fileName } from "./download.js";
import { RaciCellEditor } from "./RaciCellEditor.js";
import "./raci.css";
import {
  raciAncestors,
  raciCells,
  raciCsv,
  RaciExportError,
  raciIndex,
  raciRows,
  raciTypes,
} from "./raci.js";
import { registry } from "./registry.js";
import { shapeTitle } from "./shape-title.js";

export function RaciMatrixPanel({
  api,
  session,
  revision,
  pending,
  changed,
  selected,
  name,
  height,
  onHeightChange,
  onInspect,
  onClose,
  projection,
  editable = false,
  responsibilityMode = "both",
  onSaved,
}: {
  api: ApiClient;
  session: DiagramSession;
  revision: number;
  pending: boolean;
  changed: number;
  selected: readonly string[];
  name: string;
  height: number;
  onHeightChange: (height: number) => void;
  onInspect: (id: string) => void;
  onClose: () => void;
  projection?: CanvasProjection | null;
  /** Edit mode: a cell adds a function or a person to the element's responsibilities. */
  editable?: boolean;
  responsibilityMode?: ResponsibilityMode | undefined;
  onSaved?: () => void;
}) {
  const canExport = useCan()("process.export");
  const { t, locale } = useI18n();
  const actorLabel = (
    actor: { label: string; subjectType: string; inheritedFrom: string | null },
    separator: string,
  ) =>
    [
      actor.label,
      t(
        actor.subjectType === "user"
          ? "modeling.raci.user"
          : "modeling.raci.function",
      ),
      ...(actor.inheritedFrom
        ? [t("modeling.raci.inheritedFrom", { name: actor.inheritedFrom })]
        : []),
    ].join(separator);
  const [editing, setEditing] = useState<{
    elementId: string;
    type: (typeof raciTypes)[number];
  } | null>(null);
  const [pool, setPool] = useState<string | null>(null),
    [page, setPage] = useState(0);
  const [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState<unknown>(null);
  const panel = useRef<HTMLElement>(null);
  const exportController = useRef<AbortController | null>(null);
  useEffect(() => {
    panel.current?.focus();
    return () => exportController.current?.abort();
  }, []);
  const path = `/api/v1/processes/${session.getSnapshot().document.id}/responsibility-matrix`;
  const load = useCallback(
    (signal: AbortSignal) => {
      void revision;
      void changed;
      return pending
        ? Promise.resolve(null)
        : projection
          ? Promise.resolve({
              documentRevision: projection.documentRevision,
              revision: projection.responsibilityRevision,
              assignments: projection.assignments,
            })
          : api.request(path, responsibilityMatrixSchema, { signal });
    },
    [api, path, revision, changed, pending, projection],
  );
  const { state, reload } = useResource(load, true);
  useEffect(() => {
    if (projection) return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [reload, projection]);
  const document = session.getSnapshot().document;
  const data = state.status === "ready" ? state.data : null;
  const index = useMemo(
    () => raciIndex(document, data?.assignments ?? []),
    [document, data],
  );
  const pools = document.nodes.filter(
    (node) => registry.get(node.shapeId)?.semanticType === "bpmn:Participant",
  );
  const filter = pool && pools.some((node) => node.id === pool) ? pool : null;
  const allRows = useMemo(() => raciRows(index, registry, null), [index]);
  const poolCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const node of allRows)
      for (const parent of raciAncestors(node, index))
        counts.set(parent.id, (counts.get(parent.id) ?? 0) + 1);
    return counts;
  }, [allRows, index]);
  const rows = useMemo(
    () =>
      filter
        ? allRows.filter((node) =>
            raciAncestors(node, index).some((parent) => parent.id === filter),
          )
        : allRows,
    [allRows, index, filter],
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(rows.length / 100) - 1),
  );
  const selectedId = selected[0];
  useEffect(() => {
    const at = rows.findIndex((row) => row.id === selectedId);
    if (at >= 0) setPage(Math.floor(at / 100));
  }, [rows, selectedId]);
  useEffect(() => {
    const row = panel.current?.querySelector('[aria-current="true"]');
    row?.scrollIntoView({ block: "nearest" });
  }, [currentPage, selected]);
  const coherent = !pending && data?.documentRevision === revision;
  async function exportCsv() {
    const controller = new AbortController();
    exportController.current = controller;
    setExporting(true);
    setExportError(null);
    try {
      const before = session.getSnapshot();
      const fresh = await api.request(path, responsibilityMatrixSchema, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (
        before !== session.getSnapshot() ||
        before.pending.length ||
        before.revision !== fresh.documentRevision
      )
        throw new RaciExportError(t("modeling.raci.changed"));
      const freshIndex = raciIndex(before.document, fresh.assignments);
      downloadFile(
        raciCsv(raciRows(freshIndex, registry, filter), freshIndex),
        "text/csv;charset=utf-8",
        fileName(
          `RACI_${name}_${filter ? index.nodes.get(filter)?.label : "global"}`,
          "csv",
        ),
      );
      reload();
    } catch (error) {
      if (controller.signal.aborted) return;
      setExportError(error);
      reload();
    } finally {
      setExporting(false);
    }
  }
  const boundedHeight = useCallback(
    (value: number) => {
      const available =
        panel.current?.parentElement?.getBoundingClientRect().height ??
        window.innerHeight;
      onHeightChange(
        Math.max(
          200,
          Math.min(
            value,
            Math.max(200, Math.min(window.innerHeight * 0.8, available - 400)),
          ),
        ),
      );
    },
    [onHeightChange],
  );
  useEffect(() => {
    const resize = () => boundedHeight(height);
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [boundedHeight, height]);
  return (
    <section
      id="process-raci"
      tabIndex={-1}
      ref={panel}
      className="raci-panel"
      aria-label={t("modeling.editor.raci")}
      style={{ height }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div
        className="raci-resize"
        role="separator"
        tabIndex={0}
        aria-label={t("modeling.raci.height")}
        aria-orientation="horizontal"
        aria-valuemin={200}
        aria-valuemax={Math.max(200, Math.floor(window.innerHeight * 0.8))}
        aria-valuenow={height}
        onKeyDown={(event) => {
          if (["ArrowUp", "ArrowDown", "Home"].includes(event.key)) {
            event.preventDefault();
            boundedHeight(
              event.key === "Home"
                ? 200
                : height + (event.key === "ArrowUp" ? 24 : -24),
            );
          }
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            boundedHeight(
              (panel.current?.getBoundingClientRect().bottom ??
                window.innerHeight) - event.clientY,
            );
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
        }}
      />
      <header className="raci-heading">
        <h2>
          <ShieldUser size={16} />
          {t("modeling.raci.title")}
        </h2>
        {pools.length > 0 && (
          <select
            aria-label={t("modeling.raci.scope")}
            value={filter ?? ""}
            onChange={(event) => {
              setPool(event.target.value || null);
              setPage(0);
            }}
          >
            <option value="">
              {t("modeling.raci.global", { count: allRows.length })}
            </option>
            {pools.map((node) => (
              <option key={node.id} value={node.id}>
                {t("modeling.raci.pool", {
                  name: node.label || t("modeling.raci.unnamedPool"),
                  count: poolCounts.get(node.id) ?? 0,
                })}
              </option>
            ))}
          </select>
        )}
        <span className="raci-count">
          {t("modeling.raci.count", { count: rows.length })}
        </span>
        <Button
          aria-label={t("modeling.raci.export")}
          title={
            canExport
              ? t("modeling.raci.exportTitle")
              : t("access.denied.export")
          }
          disabled={!canExport || !coherent || exporting}
          onClick={() => void exportCsv()}
        >
          <Download size={16} />
        </Button>
        <Button
          aria-label={t("modeling.raci.close")}
          title={t("modeling.versions.close")}
          onClick={onClose}
        >
          <X size={16} />
        </Button>
      </header>
      {exportError != null &&
        (exportError instanceof RaciExportError ? (
          <p role="alert" className="raci-notice">
            {exportError.message}
          </p>
        ) : (
          <ErrorNotice error={exportError} />
        ))}
      {state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : !coherent ? (
        <div className="raci-notice">
          {pending ? (
            t("modeling.responsibilities.afterSave")
          ) : state.status === "loading" ? (
            <Loading />
          ) : (
            t("modeling.raci.syncing")
          )}
        </div>
      ) : (
        <>
          <div
            className="raci-scroll"
            tabIndex={0}
            aria-label={t("modeling.raci.matrix")}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">{t("modeling.raci.element")}</th>
                  {raciTypes.map((type) => (
                    <th scope="col" key={type} className={`raci-${type}`}>
                      {t(`modeling.responsibilities.roles.${type}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="raci-empty">
                      <ShieldUser size={24} />
                      {t("modeling.raci.empty")}
                    </td>
                  </tr>
                )}
                {rows
                  .slice(currentPage * 100, (currentPage + 1) * 100)
                  .map((node) => {
                    const projected = raciCells(node, index);
                    return (
                      <tr
                        key={node.id}
                        aria-current={
                          selected.includes(node.id) ? "true" : undefined
                        }
                      >
                        <th scope="row">
                          <Button
                            onClick={() => onInspect(node.id)}
                            title={t("modeling.raci.open", {
                              name: node.label || t("modeling.unnamedElement"),
                            })}
                          >
                            {node.label || t("modeling.unnamedElement")}
                            <small>
                              {shapeTitle(node.shapeId, locale)}
                              {projected.truncated
                                ? ` · ${t("modeling.versions.inheritedLimit")}`
                                : ""}
                            </small>
                          </Button>
                        </th>
                        {raciTypes.map((type) => {
                          const open =
                            editing?.elementId === node.id &&
                            editing.type === type;
                          return (
                            <td
                              key={type}
                              className={editable ? "raci-editable" : undefined}
                            >
                              <div className="raci-actors">
                                {projected.cells[type].map((actor) => (
                                  <span
                                    key={`${actor.subjectType}:${actor.subjectId}`}
                                    className={`raci-name raci-${actor.subjectType}`}
                                    tabIndex={0}
                                    aria-label={actorLabel(actor, " · ")}
                                    title={actorLabel(actor, " · ")}
                                  >
                                    {actor.alias || actor.label}
                                  </span>
                                ))}
                                {editable && (
                                  <button
                                    type="button"
                                    className="raci-add"
                                    aria-expanded={open}
                                    aria-label={t("modeling.raci.add", {
                                      role: t(
                                        `modeling.responsibilities.roles.${type}`,
                                      ),
                                      name:
                                        node.label ||
                                        t("modeling.unnamedElement"),
                                    })}
                                    title={t("modeling.raci.add", {
                                      role: t(
                                        `modeling.responsibilities.roles.${type}`,
                                      ),
                                      name:
                                        node.label ||
                                        t("modeling.unnamedElement"),
                                    })}
                                    onClick={() =>
                                      setEditing(
                                        open
                                          ? null
                                          : { elementId: node.id, type },
                                      )
                                    }
                                  >
                                    <Plus size={14} />
                                  </button>
                                )}
                              </div>
                              {open && (
                                <RaciCellEditor
                                  api={api}
                                  documentId={document.id}
                                  elementId={node.id}
                                  type={type}
                                  subjectTypes={responsibilitySubjectTypes(
                                    responsibilityMode,
                                  )}
                                  present={projected.cells[type]
                                    .filter((actor) => !actor.inheritedFrom)
                                    .map(
                                      (actor) =>
                                        `${actor.subjectType}:${actor.subjectId}`,
                                    )}
                                  onClose={() => setEditing(null)}
                                  onSaved={() => {
                                    setEditing(null);
                                    onSaved?.();
                                    reload();
                                  }}
                                />
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
          {rows.length > 100 && (
            <nav className="raci-pages" aria-label={t("modeling.raci.pages")}>
              <Button
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                {t("modeling.versions.previous")}
              </Button>
              <span>
                {currentPage + 1} / {Math.ceil(rows.length / 100)}
              </span>
              <Button
                disabled={(currentPage + 1) * 100 >= rows.length}
                onClick={() => setPage(currentPage + 1)}
              >
                {t("modeling.versions.next")}
              </Button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
