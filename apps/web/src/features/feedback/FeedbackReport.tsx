import {
  ViewReport,
  viewLocale,
  createEmptyDataset,
  viewRegistry,
} from "../renderers/public.js";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { catalogsResponseSchema, okSchema } from "@scalengi/contracts";
import {
  feedbackReportPreviewSchema,
  feedbackReportQuerySchema,
  savedFeedbackReportSchema,
  savedFeedbackReportsSchema,
  type FeedbackReportQuery,
} from "@scalengi/contracts/extensions";
import {
  ArrowLeft,
  RefreshCw,
  Cloud,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { PackageMount } from "../../shared/package-ui.js";
import {
  Button,
  Confirm,
  ErrorNotice,
  Field,
  Loading,
} from "../../shared/ui.js";
import { sameResource, useResource } from "../../shared/use-resource.js";
import { ThreadPanel } from "./ThreadPanel.js";
type Saved = ReturnType<typeof savedFeedbackReportSchema.parse>;
function localDateInput(value: string | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function initialQuery() {
  const params = new URLSearchParams(location.hash.split("?")[1]);
  const values = Object.fromEntries(
    [...params].filter(([k]) =>
      [
        "processId",
        "catalogId",
        "elementId",
        "status",
        "featured",
        "archived",
        "search",
        "globalOnly",
      ].includes(k),
    ),
  );
  const query = feedbackReportQuerySchema.safeParse(values);
  return query.success ? query.data : feedbackReportQuerySchema.parse({});
}
export function FeedbackReport({ api }: { api: ApiClient }) {
  const canManage = useCan()("process.comment");
  const { t, locale } = useI18n();

  const [query, setQuery] = useState<FeedbackReportQuery>(initialQuery);
  const [controls, setControls] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [saved, setSaved] = useState<Saved | null>(null);
  const [name, setName] = useState(() => t("feedback.analysis.defaultName"));
  const [visibility, setVisibility] = useState<"private" | "organization">(
    "private",
  );
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        "/api/v1/feedback-reports/preview",
        feedbackReportPreviewSchema,
        { method: "POST", body: query, signal },
      ),
    [api, query],
  );
  const result = useResource(load, true, sameResource);
  const loadReports = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/feedback-reports", savedFeedbackReportsSchema, {
        signal,
      }),
    [api],
  );
  const reports = useResource(loadReports);
  const loadCatalogs = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/catalogs", catalogsResponseSchema, { signal }),
    [api],
  );
  const catalogs = useResource(loadCatalogs);
  const prepared = useMemo(() => {
    if (result.state.status !== "ready") return null;
    const data = createEmptyDataset();
    data.verbatims = result.state.data.verbatims;
    const definition = viewRegistry.get("verbatim-cloud")!;
    const configuration = definition.createDefaultConfiguration();
    delete configuration.exampleData;
    const categories = configuration.sections.find(
      (s) => s.id === "categories",
    )!;
    categories.minItems = 0;
    categories.items = [...new Set(data.verbatims.map((v) => v.category))].map(
      (id, index) => ({
        id,
        label: id,
        description: "",
        color: ["#2563eb", "#7c3aed", "#059669", "#d97706"][index % 4]!,
      }),
    );
    return { data, configuration, definition };
  }, [result.state]);
  function patch(value: Partial<FeedbackReportQuery>) {
    setSelected(undefined);
    setQuery((q) => ({ ...q, ...value }));
  }
  async function save() {
    setError(null);
    setBusy(true);
    try {
      const current = saved?.canEdit ? saved : null;
      const value = await api.request(
        `/api/v1/feedback-reports/${current?.id ?? crypto.randomUUID()}`,
        savedFeedbackReportSchema,
        {
          method: "PUT",
          body: {
            recipe: {
              schemaVersion: 2,
              source: "feedback",
              viewType: "verbatim-cloud",
              name,
              query,
            },
            visibility,
            expectedVersion: current?.version ?? null,
          },
        },
      );
      setSaved(value);
      reports.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="admin-page reports-page feedback-report">
      <header className="workspace-header">
        <div className="workspace-heading">
          <h1>{t("feedback.analysis.title")}</h1>
        </div>
      </header>
      <div className="report-bar">
        <div className="report-bar-title">
          <a className="button ghost" href="#feedbacks">
            <ArrowLeft size={16} />
            {t("feedback.analysis.feedbacks")}
          </a>
          <strong>
            <Cloud size={16} aria-hidden />
            {saved?.recipe.name ?? t("feedback.analysis.verbatims")}
          </strong>
        </div>
        <div
          className="report-bar-actions"
          role="toolbar"
          aria-label={t("feedback.analysis.tools")}
        >
          <a className="button ghost" href="#feedbacks">
            {t("feedback.analysis.feedbacks")}
          </a>
          <Button className="ghost" onClick={result.reload}>
            <RefreshCw size={16} />
            {t("feedback.analysis.refresh")}
          </Button>
          <Button
            className="primary"
            aria-pressed={controls}
            onClick={() => setControls((v) => !v)}
          >
            <SlidersHorizontal size={16} />
            {t("feedback.analysis.scope")}
          </Button>
        </div>
      </div>
      <div className="feedback-report-surface">
        {controls && (
          <aside className="feedback-report-controls">
            <header className="panel-heading">
              <h2>{t("feedback.analysis.scope")}</h2>
              <Button
                aria-label={t("feedback.analysis.closeFilters")}
                onClick={() => setControls(false)}
              >
                <X size={16} />
              </Button>
            </header>
            <Field label={t("feedback.analysis.savedReport")}>
              <select
                value={saved?.id ?? ""}
                onChange={(e) => {
                  const s =
                    reports.state.status === "ready"
                      ? reports.state.data.reports.find(
                          (r) => r.id === e.target.value,
                        )
                      : undefined;
                  setSaved(s ?? null);
                  if (s) {
                    setQuery(s.recipe.query);
                    setName(s.recipe.name);
                    setVisibility(s.visibility);
                  }
                }}
              >
                <option value="">{t("feedback.analysis.newReport")}</option>
                {reports.state.status === "ready" &&
                  reports.state.data.reports.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.recipe.name}
                    </option>
                  ))}
              </select>
            </Field>
            {reports.state.status === "error" && (
              <ErrorNotice error={reports.state.error} retry={reports.reload} />
            )}
            <Field label={t("catalog.create.catalog")}>
              <select
                value={query.catalogId ?? ""}
                onChange={(e) =>
                  patch({ catalogId: e.target.value || undefined })
                }
              >
                <option value="">{t("feedback.analysis.allCatalogs")}</option>
                {catalogs.state.status === "ready" &&
                  catalogs.state.data.catalogs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </Field>
            {query.processId && (
              <p>
                {query.elementId
                  ? t("feedback.analysis.contextElement")
                  : t("feedback.analysis.contextProcess")}{" "}
                <Button
                  onClick={() => {
                    const rest = { ...query };
                    delete rest.processId;
                    delete rest.elementId;
                    setQuery(rest);
                  }}
                >
                  {t("feedback.analysis.widen")}
                </Button>
              </p>
            )}
            <Field label={t("feedback.analysis.search")}>
              <input
                value={query.search}
                maxLength={200}
                onChange={(e) => patch({ search: e.target.value })}
              />
            </Field>
            <Field label={t("catalog.explorer.status")}>
              <select
                value={query.status}
                onChange={(e) =>
                  patch({
                    status: e.target.value as FeedbackReportQuery["status"],
                  })
                }
              >
                <option value="all">{t("catalog.explorer.allStatuses")}</option>
                <option value="new">{t("feedback.analysis.status.new")}</option>
                <option value="in_review">
                  {t("feedback.analysis.status.in_review")}
                </option>
                <option value="resolved">
                  {t("feedback.analysis.status.resolved")}
                </option>
              </select>
            </Field>
            <Field label={t("feedback.analysis.from")}>
              <input
                type="datetime-local"
                value={localDateInput(query.from)}
                onChange={(e) =>
                  patch({
                    from: e.target.value
                      ? new Date(e.target.value).toISOString()
                      : undefined,
                  })
                }
              />
            </Field>
            <Field label={t("feedback.analysis.to")}>
              <input
                type="datetime-local"
                value={localDateInput(query.to)}
                onChange={(e) =>
                  patch({
                    to: e.target.value
                      ? new Date(e.target.value).toISOString()
                      : undefined,
                  })
                }
              />
            </Field>
            <label>
              <input
                type="checkbox"
                checked={query.featured === "true"}
                onChange={(e) =>
                  patch({
                    featured: String(e.target.checked) as "true" | "false",
                  })
                }
              />
              {t("feedback.analysis.featured")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={query.archived === "true"}
                onChange={(e) =>
                  patch({
                    archived: String(e.target.checked) as "true" | "false",
                  })
                }
              />
              {t("feedback.analysis.archived")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={query.includeReplies}
                onChange={(e) => patch({ includeReplies: e.target.checked })}
              />
              {t("feedback.analysis.replies")}
            </label>
            <p className="muted">{t("feedback.analysis.limits")}</p>
            <Field label={t("feedback.analysis.name")}>
              <input
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label={t("feedback.analysis.visibility")}>
              <select
                value={visibility}
                onChange={(e) =>
                  setVisibility(e.target.value as typeof visibility)
                }
              >
                <option value="private">
                  {t("feedback.analysis.private")}
                </option>
                <option value="organization">
                  {t("feedback.analysis.organization")}
                </option>
              </select>
            </Field>
            <Button
              className="primary"
              disabled={
                !canManage ||
                busy ||
                !name.trim() ||
                result.state.status !== "ready"
              }
              title={
                canManage ? undefined : t("access.denied.feedbackAnalysis")
              }
              onClick={() => void save()}
            >
              <Save size={15} />
              {saved && !saved.canEdit
                ? t("feedback.analysis.saveCopy")
                : t("common.save")}
            </Button>
            {saved?.canEdit && canManage && (
              <Button disabled={busy} onClick={() => setDeleting(true)}>
                <Trash2 size={15} />
                {t("feedback.analysis.delete")}
              </Button>
            )}
            {error != null && <ErrorNotice error={error} />}
          </aside>
        )}
        {result.state.status === "loading" ? (
          <Loading />
        ) : result.state.status === "error" ? (
          <ErrorNotice error={result.state.error} retry={result.reload} />
        ) : (
          prepared && (
            <div className="feedback-report-view">
              <PackageMount>
                <ViewReport
                  definition={prepared.definition}
                  data={prepared.data}
                  configuration={prepared.configuration}
                  locale={viewLocale(locale)}
                  toolbarMode="bar"
                  showTitle={false}
                  onOpenItem={setSelected}
                />
              </PackageMount>
            </div>
          )
        )}
        {selected && result.state.status === "ready" && (
          <div className="feedback-report-detail">
            <ThreadPanel
              key={selected}
              api={api}
              id={selected}
              onChanged={result.reload}
              onClose={() => setSelected(undefined)}
            />
          </div>
        )}
      </div>
      {deleting && saved && (
        <Confirm
          title={t("feedback.analysis.delete")}
          description={t("feedback.analysis.deleteDescription")}
          busy={busy}
          error={error}
          onClose={() => setDeleting(false)}
          onConfirm={() => {
            setBusy(true);
            void api
              .request(`/api/v1/feedback-reports/${saved.id}`, okSchema, {
                method: "DELETE",
                body: { expectedVersion: saved.version },
              })
              .then(() => {
                setSaved(null);
                setDeleting(false);
                reports.reload();
              })
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        />
      )}
    </div>
  );
}
