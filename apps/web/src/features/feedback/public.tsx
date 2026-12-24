import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { MessageCircle, Star, Cloud, X, Workflow } from "lucide-react";
import { idResponseSchema, catalogsResponseSchema } from "@scalengi/contracts";
import {
  feedbackPageSchema,
  type FeedbackThread,
} from "@scalengi/contracts/extensions";
import type { ApiClient } from "../../shared/api.js";
import { Button, Loading, ErrorNotice, Empty } from "../../shared/ui.js";
import { useResource, sameResource } from "../../shared/use-resource.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { ListBar } from "../../shared/data-table/ListBar.js";
import { Composer } from "./Composer.js";
import { ThreadPanel, statusNames } from "./ThreadPanel.js";
import { useVisibleRefresh } from "./hooks.js";
import "./style.css";
export { ThreadPanel, feedbackHref } from "./ThreadPanel.js";
export { useCanvasFeedback } from "./use-canvas-feedback.js";
export const verbatimHref = (processId?: string, elementId?: string | null) =>
  `#feedback-analysis?${new URLSearchParams({ ...(processId ? { processId } : {}), ...(elementId ? { elementId } : {}) })}`;
export function Feedbacks({
  api,
  initialId,
}: {
  api: ApiClient;
  initialId?: string | undefined;
}) {
  const [selected, setSelected] = useState(initialId);
  const { t: translate } = useI18n();
  const [catalogId, setCatalog] = useState("");
  const [status, setStatus] = useState("all");
  const [featured, setFeatured] = useState(false);
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const filters = new URLSearchParams({
    status,
    featured: String(featured),
    archived: String(archived),
    search: term,
    ...(catalogId ? { catalogId } : {}),
  }).toString();
  // Cursor pages appended while scrolling, like the other lists.
  const [items, setItems] = useState<FeedbackThread[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const page = await api.request(
        `/api/v1/feedbacks?${filters}`,
        feedbackPageSchema,
      );
      if (current !== generation.current) return;
      setItems(page.items);
      setTotal(page.total);
      setCursor(page.nextCursor ?? null);
      setError(null);
    } catch (cause) {
      if (current === generation.current) setError(cause);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [api, filters]);
  useEffect(() => {
    void reload();
  }, [reload]);
  useVisibleRefresh(() => void reload());
  const loadMore = async () => {
    if (loading || !cursor) return;
    const current = generation.current;
    setLoading(true);
    try {
      const page = await api.request(
        `/api/v1/feedbacks?${filters}&${new URLSearchParams({ cursor }).toString()}`,
        feedbackPageSchema,
      );
      if (current !== generation.current) return;
      setItems((rows) => {
        const seen = new Set(rows.map((r) => r.id));
        return [...rows, ...page.items.filter((r) => !seen.has(r.id))];
      });
      setCursor(page.nextCursor ?? null);
    } catch (cause) {
      setError(cause);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  };
  const catalogsLoad = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/catalogs", catalogsResponseSchema, { signal }),
    [api],
  );
  const catalogs = useResource(catalogsLoad);
  const columns = useFeedbackColumns(setSelected);
  return (
    <div className="admin-page feedback-page">
      <header className="workspace-header">
        <div className="workspace-heading">
          <h1>{translate("feedback.analysis.feedbacks")}</h1>
        </div>
        <div className="workspace-header-actions">
          <a
            className="button ghost"
            href={
              verbatimHref() +
              `&${new URLSearchParams({ status, featured: String(featured), archived: String(archived), search, ...(catalogId ? { catalogId } : {}) })}`
            }
          >
            <Cloud size={16} />
            {translate("feedback.analyze")}
          </a>
        </div>
      </header>
      <div className="feedback-layout">
        <section className="feedback-list page-list">
          <ListBar
            label={translate("feedback.list.search")}
            placeholder={translate("controls.search")}
            search={search}
            onSearch={setSearch}
            count={translate("feedback.count", { count: total })}
          >
            <select
              aria-label={translate("feedback.list.catalog")}
              value={catalogId}
              onChange={(e) => setCatalog(e.target.value)}
            >
              <option value="">{translate("feedback.list.allCatalogs")}</option>
              {catalogs.state.status === "ready" &&
                catalogs.state.data.catalogs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
            <select
              aria-label={translate("feedback.list.status")}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="all">
                {translate("catalog.explorer.allStatuses")}
              </option>
              {Object.entries(statusNames).map(([v, n]) => (
                <option key={v} value={v}>
                  {translate(n)}
                </option>
              ))}
            </select>
            <Button
              className="ghost"
              aria-pressed={featured}
              onClick={() => setFeatured((v) => !v)}
            >
              <Star size={16} />
              {translate("feedback.analysis.featured")}
            </Button>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={archived}
                onChange={(e) => setArchived(e.target.checked)}
              />
              {translate("feedback.list.archived")}
            </label>
          </ListBar>
          {error !== null ? (
            <ErrorNotice error={error} retry={() => void reload()} />
          ) : (
            <DataTable
              caption={translate("feedback.analysis.feedbacks")}
              data={items}
              columns={columns}
              getRowId={(t) => t.id}
              activeId={selected}
              onOpen={(t) => setSelected(t.id)}
              hasMore={Boolean(cursor)}
              loading={loading}
              onLoadMore={() => void loadMore()}
              empty={<Empty title={translate("feedback.list.empty")} />}
            />
          )}
        </section>
        {selected && (
          <ThreadPanel
            key={selected}
            api={api}
            id={selected}
            onChanged={() => void reload()}
            onClose={() => {
              setSelected(undefined);
              void reload();
            }}
          />
        )}
      </div>
    </div>
  );
}
/**
 * One dense row per feedback, like the shared lists of the inventories:
 * the text is cut to one line and stays whole on hover and in the thread panel.
 * A feedback may concern any kind of diagram, so the column reads "Schéma".
 */
function useFeedbackColumns(onSelect: (id: string) => void) {
  const { t: translate, formatDate } = useI18n();
  return useMemo<ColumnDef<FeedbackThread>[]>(
    () => [
      {
        id: "feedback",
        header: translate("feedback.list.feedback"),
        accessorFn: (t) => t.content,
        size: 350,
        cell: ({ row: { original: t } }) => (
          <button
            type="button"
            className="feedback-row-open"
            title={t.content}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(t.id);
            }}
          >
            {t.highlighted && (
              <Star
                size={13}
                aria-label={translate("feedback.featured")}
                className="feedback-row-featured"
              />
            )}
            <span>{t.content}</span>
          </button>
        ),
      },
      {
        id: "schema",
        header: translate("feedback.list.schema"),
        accessorFn: (t) => `${t.processName} ${t.elementLabel ?? ""}`.trim(),
        size: 240,
        cell: ({ row: { original: t } }) => {
          const target = t.elementLabel ?? translate("feedback.schemaFeedback");
          return (
            <span
              className="feedback-row-schema"
              title={`${t.catalogName} › ${t.processName} › ${target}`}
            >
              <a
                href={`#modeling/${t.processId}`}
                onClick={(e) => e.stopPropagation()}
              >
                {t.processName}
              </a>
              {t.elementLabel && <small>{t.elementLabel}</small>}
            </span>
          );
        },
      },
      {
        id: "date",
        header: translate("feedback.list.date"),
        accessorFn: (t) => t.createdAt,
        size: 100,
        cell: ({ row: { original: t } }) => (
          <span className="cell-date">
            {formatDate(t.createdAt, { dateStyle: "short" })}
          </span>
        ),
      },
      {
        id: "author",
        header: translate("feedback.list.author"),
        accessorFn: (t) => t.authorName,
        size: 150,
        cell: ({ row: { original: t } }) => t.authorName,
      },
      {
        id: "status",
        header: translate("catalog.explorer.status"),
        accessorFn: (t) => t.status,
        meta: {
          filter: "select",
          label: (s) => translate(statusNames[s as FeedbackThread["status"]]),
        },
        size: 100,
        cell: ({ row: { original: t } }) => (
          <span className="badge">{translate(statusNames[t.status])}</span>
        ),
      },
      {
        id: "votes",
        header: translate("feedback.list.votes"),
        accessorFn: (t) => t.upvotes - t.downvotes,
        size: 90,
        cell: ({ row: { original: t } }) => (
          <span className="cell-number">{t.upvotes - t.downvotes}</span>
        ),
      },
      {
        id: "replies",
        header: translate("feedback.list.replies"),
        accessorFn: (t) => t.replyCount,
        size: 110,
        cell: ({ row: { original: t } }) => (
          <span
            className="cell-number feedback-row-replies"
            title={translate("feedback.replies", { count: t.replyCount })}
          >
            <MessageCircle size={13} aria-hidden />
            {t.replyCount}
          </span>
        ),
      },
    ],
    [translate, formatDate, onSelect],
  );
}
export function ProcessFeedback({
  api,
  processId,
  elementId,
  label,
  initialId,
  onChanged,
  onClose,
  embedded = false,
}: {
  api: ApiClient;
  processId: string;
  elementId: string | null;
  label: string;
  initialId?: string | undefined;
  onChanged: () => void;
  onClose: () => void;
  embedded?: boolean;
}) {
  const [selected, setSelected] = useState(initialId);
  const [cursors, setCursors] = useState<string[]>([]);
  const params = new URLSearchParams({
    processId,
    archived: "true",
    ...(elementId ? { elementId } : { globalOnly: "true" }),
    ...(cursors.length ? { cursor: cursors.at(-1)! } : {}),
  });
  const canComment = useCan()("process.comment");
  const { t: translate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(`/api/v1/feedbacks?${params}`, feedbackPageSchema, {
        signal,
      }),
    [api, params.toString()],
  );
  const { state, reload } = useResource(load, true, sameResource);
  useVisibleRefresh(reload);
  const changed = () => {
    reload();
    onChanged();
  };
  const Container = embedded ? "div" : "aside";
  return (
    <Container
      className={
        embedded
          ? "feedback-process-panel modeling-inspector-content"
          : "modeling-inspector feedback-process-panel"
      }
      aria-label={translate("feedback.panel.label")}
    >
      {!embedded && (
        <header className="panel-heading">
          <div>
            <small>{translate("feedback.panel.title")}</small>
            <h2>{label}</h2>
          </div>
          <Button
            onClick={onClose}
            aria-label={translate("feedback.panel.close")}
          >
            <X size={16} />
          </Button>
        </header>
      )}
      {selected ? (
        <ThreadPanel
          key={selected}
          api={api}
          id={selected}
          onChanged={changed}
          onClose={() => {
            setSelected(undefined);
            changed();
          }}
          embedded
        />
      ) : (
        <div className="feedback-process-body">
          {!canComment ? (
            <p className="muted" role="note">
              {translate("access.denied.comment")}
            </p>
          ) : (
            <Composer
              submit={async (id, content) => {
                const value = await api.request(
                  "/api/v1/feedbacks",
                  idResponseSchema,
                  {
                    method: "POST",
                    body: { id, processId, elementId, content },
                  },
                );
                changed();
                setSelected(value.id);
              }}
            />
          )}
          <a href={verbatimHref(processId, elementId)}>
            <Cloud size={14} />
            {translate("feedback.analyze")}
          </a>
          {state.status === "loading" ? (
            <Loading />
          ) : state.status === "error" ? (
            <ErrorNotice error={state.error} retry={reload} />
          ) : (
            <>
              <p className="muted">
                {translate("feedback.count", { count: state.data.total })}
              </p>
              {state.data.items.map((t) => (
                <button
                  className="feedback-card"
                  key={t.id}
                  onClick={() => setSelected(t.id)}
                >
                  <p>{t.content}</p>
                  <small>
                    {t.authorName} ·{" "}
                    {translate("feedback.replies", { count: t.replyCount })}
                  </small>
                </button>
              ))}
              <div className="feedback-pagination">
                <Button
                  disabled={!cursors.length}
                  onClick={() => setCursors((v) => v.slice(0, -1))}
                >
                  {translate("modeling.versions.previous")}
                </Button>
                <Button
                  disabled={!state.data.nextCursor}
                  onClick={() =>
                    state.data.nextCursor &&
                    setCursors((v) => [...v, state.data.nextCursor!])
                  }
                >
                  {translate("modeling.versions.next")}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Container>
  );
}
export function RecentFeedbacks({
  api,
  catalogId,
}: {
  api: ApiClient;
  catalogId?: string | undefined;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/feedbacks?limit=4${catalogId ? `&catalogId=${catalogId}` : ""}`,
        feedbackPageSchema,
        { signal },
      ),
    [api, catalogId],
  );
  const { state, reload } = useResource(load, true, sameResource);
  useVisibleRefresh(reload);
  const { t: translate, formatDate } = useI18n();
  return state.status === "loading" ? (
    <Loading />
  ) : state.status === "error" ? (
    <ErrorNotice error={state.error} retry={reload} />
  ) : (
    <div className="recent-feedbacks">
      {!state.data.items.length ? (
        <Empty title={translate("feedback.recent.empty")} />
      ) : (
        <ul>
          {state.data.items.map((t) => (
            <li key={t.id}>
              <a
                href={`#feedbacks/${t.id}`}
                title={`${t.catalogName} › ${t.processName}${t.elementLabel ? ` › ${t.elementLabel}` : ""}`}
              >
                <span className="recent-feedback-text">
                  <span>{t.content}</span>
                  <time dateTime={t.createdAt}>
                    {formatDate(t.createdAt, { dateStyle: "short" })}
                  </time>
                </span>
                <span className="recent-feedback-schema">
                  <Workflow size={12} aria-hidden />
                  <span className="sr-only">
                    {translate("feedback.recent.onDiagram")}
                  </span>
                  <strong>{t.processName}</strong>
                  {t.elementLabel && <span>› {t.elementLabel}</span>}
                </span>
                <span className="recent-feedback-meta">
                  {t.authorName}
                  {t.replyCount > 0 && (
                    <>
                      {" · "}
                      <MessageCircle size={11} aria-hidden />
                      {translate("feedback.replies", { count: t.replyCount })}
                    </>
                  )}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      <a className="recent-feedbacks-all" href="#feedbacks">
        {translate("feedback.recent.all")} →
      </a>
    </div>
  );
}
