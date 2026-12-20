import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  auditEventListSchema,
  auditExportMaxEvents,
  auditExportSchema,
  auditFamilies,
  auditRetentionMaxDays,
  auditRetentionSchema,
  type AuditEvent,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button, Empty, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import {
  DetailPanel,
  ListWithDetail,
} from "../../shared/detail-panel/DetailPanel.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import {
  EditPanel,
  PageBar,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";
import { useI18n, type MessageKey } from "../../shared/i18n/public.js";
import { csvFile, downloadCsv } from "../../shared/csv.js";
import { Archive, Download, UserRound, X } from "lucide-react";
import { PeriodFilter, usePeriod } from "./PeriodFilter.js";

type Translate = ReturnType<typeof useI18n>["t"];

// The database returns keys in its own order: what it was comes before what it is, and
// a field's former value (`nameBefore`) sits just before its new one (`nameAfter`).
const detailOrder = ["name", "subject", "module", "before", "after"];
export const changeSuffix = /(Before|After)$/;
export const detailBase = (key: string) => key.replace(changeSuffix, "");
const detailRank = (key: string) => {
  const index = detailOrder.indexOf(detailBase(key));
  return index < 0 ? detailOrder.length : index;
};
const suffixRank = (key: string) =>
  key.endsWith("After") ? 2 : key.endsWith("Before") ? 1 : 0;
export const detailCompare = ([a]: [string, unknown], [b]: [string, unknown]) =>
  detailRank(a) - detailRank(b) ||
  detailBase(a).localeCompare(detailBase(b)) ||
  suffixRank(a) - suffixRank(b);

/**
 * Words of an action code. A code the interface does not know (a newer server, an
 * extension) is shown as it is, never hidden.
 */
export function auditActionLabel(t: Translate, action: string): string {
  const module = /^module\.(.+)\.(enabled|disabled)$/.exec(action);
  if (module)
    return t(
      module[2] === "enabled"
        ? "settings.audit.moduleEnabled"
        : "settings.audit.moduleDisabled",
      { module: module[1] ?? "" },
    );
  const key = `settings.audit.actions.${action}`;
  const label = t(key as MessageKey);
  return label === key ? action : label;
}

/**
 * Label of a detail key; a key the interface does not know is shown as it is. A field's
 * former and new values (`statusBefore`, `statusAfter`) take the field's label.
 */
function auditFieldLabel(t: Translate, key: string): string {
  const message = `settings.audit.fields.${key}`;
  const label = t(message as MessageKey);
  if (label !== message) return label;
  const change = changeSuffix.exec(key);
  if (change) {
    const base = auditFieldLabel(t, detailBase(key));
    if (base !== detailBase(key))
      return t(
        change[1] === "Before"
          ? "settings.audit.fieldChange.before"
          : "settings.audit.fieldChange.after",
        { field: base },
      );
  }
  return key;
}

/** The events as a spreadsheet file: one line per event, everything it recorded. */
function auditCsv(t: Translate, events: AuditEvent[]): string {
  const d = (key: string) => t(`settings.audit.detail.${key}` as MessageKey);
  const header = [
    d("number"),
    d("date"),
    d("actor"),
    d("email"),
    d("actorId"),
    d("action"),
    d("code"),
    d("resource"),
    d("resourceId"),
    d("changes"),
    d("request"),
    d("requestId"),
    d("clientAddress"),
    d("userAgent"),
  ];
  const lines = events.map((event) => [
    event.id,
    event.createdAt,
    event.actorName ?? "",
    event.actorEmail ?? "",
    event.actorId,
    auditActionLabel(t, event.action),
    event.action,
    event.resourceName ?? "",
    event.resourceId ?? "",
    Object.entries(event.details)
      .sort(detailCompare)
      .map(([key, value]) => `${auditFieldLabel(t, key)}: ${value ?? ""}`)
      .join(" | "),
    event.method && event.route ? `${event.method} ${event.route}` : "",
    event.requestId ?? "",
    event.clientAddress ?? "",
    event.userAgent ?? "",
  ]);
  return csvFile([header, ...lines]);
}

const retentionPath = "/api/v1/audit-retention";

/**
 * How long events are kept, a number of days (0 for no limit), in the panel.
 * Erasing old events stays with administrators; audit.read only reads.
 */
function AuditRetentionPanel({
  api,
  canChange,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  canChange: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(retentionPath, auditRetentionSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const [days, setDays] = useState<number | null>(null);
  const mutation = useMutation(() => {
    setDays(null);
    reload();
    onSaved();
  });
  const saved = state.status === "ready" ? state.data.days : null;
  const value = days ?? saved ?? 0;
  return (
    <EditPanel
      title={t("settings.audit.retention.title")}
      onClose={onClose}
      busy={mutation.busy}
      error={mutation.error}
      dirty={days !== null && days !== saved}
      readOnly={!canChange || state.status !== "ready"}
      onSubmit={(event) => {
        event.preventDefault();
        void mutation.run(() =>
          api.request(retentionPath, auditRetentionSchema, {
            method: "PUT",
            body: { days: value },
          }),
        );
      }}
    >
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <>
          <p className="muted edit-panel-intro">
            {state.data.days === 0
              ? t("settings.audit.retention.forever")
              : t("settings.audit.retention.kept", { count: state.data.days })}
          </p>
          <Field
            label={t("settings.audit.retention.label")}
            hint={t("settings.audit.retention.hint", {
              max: auditRetentionMaxDays,
            })}
          >
            <input
              name="days"
              type="number"
              inputMode="numeric"
              min={0}
              max={auditRetentionMaxDays}
              step={1}
              required
              value={value}
              onChange={(event) => setDays(Number(event.target.value))}
            />
          </Field>
          <p className="muted small">{t("settings.audit.retention.warning")}</p>
        </>
      )}
    </EditPanel>
  );
}

/** A value of the details of an event, as recorded: never reworded, dates excepted. */
export function DetailValue({
  value,
}: {
  value: AuditEvent["details"][string];
}) {
  const { t, formatDate } = useI18n();
  if (value === null || value === "")
    return <span className="muted">{t("settings.audit.detail.empty")}</span>;
  if (typeof value === "boolean")
    return (
      <>{t(value ? "settings.audit.detail.yes" : "settings.audit.detail.no")}</>
    );
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(value)
  )
    return (
      <time dateTime={value}>
        {formatDate(value, { dateStyle: "short", timeStyle: "medium" })}
      </time>
    );
  return <>{String(value)}</>;
}

/** Everything one event recorded, beside the list. */
function AuditEventPanel({
  event,
  onClose,
  onActor,
}: {
  event: AuditEvent;
  onClose: () => void;
  /** Keeps only the events of the member who acted. */
  onActor: () => void;
}) {
  const { t, formatDate } = useI18n();
  const details = Object.entries(event.details).sort(detailCompare);
  const origin =
    event.requestId ?? event.clientAddress ?? event.userAgent ?? event.route;
  return (
    <DetailPanel
      title={t("settings.audit.detail.title")}
      heading={auditActionLabel(t, event.action)}
      onClose={onClose}
      className="audit-panel"
    >
      <h3>{t("settings.audit.detail.event")}</h3>
      <dl className="audit-facts">
        <dt>{t("settings.audit.detail.date")}</dt>
        <dd>
          <time dateTime={event.createdAt}>
            {formatDate(event.createdAt, {
              dateStyle: "full",
              timeStyle: "long",
            })}
          </time>
        </dd>
        <dt>{t("settings.audit.detail.code")}</dt>
        <dd>
          <code>{event.action}</code>
        </dd>
        <dt>{t("settings.audit.detail.number")}</dt>
        <dd>{event.id}</dd>
        <dt>{t("settings.audit.detail.actor")}</dt>
        <dd>
          {event.actorName ?? (
            <span className="muted">{t("settings.audit.removedActor")}</span>
          )}
        </dd>
        {event.actorEmail && (
          <>
            <dt>{t("settings.audit.detail.email")}</dt>
            <dd>{event.actorEmail}</dd>
          </>
        )}
        <dt>{t("settings.audit.detail.actorId")}</dt>
        <dd>
          <code>{event.actorId}</code>
        </dd>
        <dt className="sr-only">{t("settings.audit.onlyActor")}</dt>
        <dd>
          <Button onClick={onActor}>
            <UserRound size={14} /> {t("settings.audit.onlyActor")}
          </Button>
        </dd>
        {event.resourceId && (
          <>
            <dt>{t("settings.audit.detail.resource")}</dt>
            <dd>
              {event.resourceName ?? (
                <span className="muted">
                  {t("settings.audit.deletedResource")}
                </span>
              )}
            </dd>
            <dt>{t("settings.audit.detail.resourceId")}</dt>
            <dd>
              <code>{event.resourceId}</code>
            </dd>
          </>
        )}
      </dl>
      {details.length > 0 && (
        <>
          <h3>{t("settings.audit.detail.changes")}</h3>
          <dl className="audit-facts">
            {details.map(([key, value]) => (
              <Fragment key={key}>
                <dt>{auditFieldLabel(t, key)}</dt>
                <dd>
                  <DetailValue value={value} />
                </dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}
      <h3>{t("settings.audit.detail.origin")}</h3>
      {origin ? (
        <dl className="audit-facts">
          {event.method && event.route && (
            <>
              <dt>{t("settings.audit.detail.request")}</dt>
              <dd>
                <code>
                  {event.method} {event.route}
                </code>
              </dd>
            </>
          )}
          {event.requestId && (
            <>
              <dt>{t("settings.audit.detail.requestId")}</dt>
              <dd>
                <code>{event.requestId}</code>
              </dd>
            </>
          )}
          {event.clientAddress && (
            <>
              <dt>{t("settings.audit.detail.clientAddress")}</dt>
              <dd>
                <code>{event.clientAddress}</code>
              </dd>
            </>
          )}
          {event.userAgent && (
            <>
              <dt>{t("settings.audit.detail.userAgent")}</dt>
              <dd>{event.userAgent}</dd>
            </>
          )}
        </dl>
      ) : (
        <p className="muted small audit-no-origin">
          {t("settings.audit.detail.noOrigin")}
        </p>
      )}
    </DetailPanel>
  );
}

/** Audit trail of the organization, for holders of audit.read. */
export function AuditSettings({
  api,
  canChangeRetention,
}: {
  api: ApiClient;
  canChangeRetention: boolean;
}) {
  const { t, formatDate } = useI18n();
  const [openId, setOpenId] = useState<string | null>(null);
  const [retention, setRetention] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [family, setFamily] = useState("");
  const [actor, setActor] = useState<{ id: string; name: string } | null>(null);
  const { bounds, control } = usePeriod();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  // The list and the export apply the same filters, so the file holds what is shown.
  const filters = useMemo(
    () => ({
      ...(term ? { search: term } : {}),
      ...(family ? { family } : {}),
      ...(actor ? { actor: actor.id } : {}),
      ...bounds,
    }),
    [term, family, actor, bounds],
  );
  const read = useCallback(
    (before: string | null, signal?: AbortSignal) => {
      const query = new URLSearchParams({ limit: "50", ...filters });
      if (before) query.set("before", before);
      return api.request(
        `/api/v1/audit-events?${query.toString()}`,
        auditEventListSchema,
        signal ? { signal } : {},
      );
    },
    [api, filters],
  );
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const current = ++generation.current;
      setLoading(true);
      try {
        const page = await read(null, signal);
        if (current !== generation.current) return;
        setEvents(page.events);
        setCursor(page.nextCursor);
        setError(null);
      } catch (cause) {
        if (current === generation.current && !signal?.aborted) setError(cause);
      } finally {
        if (current === generation.current) setLoading(false);
      }
    },
    [read],
  );
  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);
  const loadMore = async () => {
    if (!cursor || loading) return;
    const current = generation.current;
    setLoading(true);
    try {
      const page = await read(cursor);
      if (current !== generation.current) return;
      setEvents((previous) => [...previous, ...page.events]);
      setCursor(page.nextCursor);
    } catch (cause) {
      if (current === generation.current) setError(cause);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  };
  const columns = useMemo<ColumnDef<AuditEvent>[]>(
    () => [
      {
        id: "date",
        header: t("settings.audit.date"),
        accessorFn: (event) => event.createdAt,
        size: 170,
        cell: ({ row: { original: event } }) => (
          <time className="cell-date" dateTime={event.createdAt}>
            {formatDate(event.createdAt, {
              dateStyle: "short",
              timeStyle: "medium",
            })}
          </time>
        ),
      },
      {
        id: "actor",
        header: t("settings.audit.actor"),
        accessorFn: (event) =>
          event.actorName ?? t("settings.audit.removedActor"),
        size: 220,
        cell: ({ row: { original: event } }) =>
          event.actorName ? (
            <span title={event.actorEmail ?? undefined}>{event.actorName}</span>
          ) : (
            <span className="muted">{t("settings.audit.removedActor")}</span>
          ),
      },
      {
        id: "action",
        header: t("settings.audit.action"),
        accessorFn: (event) => auditActionLabel(t, event.action),
        size: 300,
        cell: ({ row: { original: event } }) => (
          <span>{auditActionLabel(t, event.action)}</span>
        ),
      },
      {
        id: "resource",
        header: t("settings.audit.resource"),
        accessorFn: (event) =>
          event.resourceName ??
          (event.resourceId ? t("settings.audit.deletedResource") : null),
        size: 280,
        cell: ({ row: { original: event } }) =>
          event.resourceName ? (
            <span>{event.resourceName}</span>
          ) : event.resourceId ? (
            <span className="muted">{t("settings.audit.deletedResource")}</span>
          ) : null,
      },
    ],
    [t, formatDate],
  );
  const open = events.find((event) => event.id === openId);
  const [truncated, setTruncated] = useState(false);
  const exporting = useMutation(() => void reload());
  const exportEvents = () =>
    void exporting.run(async () => {
      const exported = await api.request(
        "/api/v1/audit-events/export",
        auditExportSchema,
        {
          method: "POST",
          body: filters,
        },
      );
      setTruncated(exported.truncated);
      downloadCsv(t("settings.audit.exportFile"), auditCsv(t, exported.events));
    });
  return (
    <SettingsSurface
      bar={
        <PageBar
          title={t("settings.audit.title")}
          count={t("settings.audit.count", { count: events.length })}
          description={t("settings.audit.description")}
          search={{
            label: t("settings.audit.search"),
            value: search,
            onChange: setSearch,
          }}
        >
          <select
            aria-label={t("settings.audit.family")}
            value={family}
            onChange={(event) => setFamily(event.target.value)}
          >
            <option value="">{t("settings.audit.allFamilies")}</option>
            {auditFamilies.map((key) => (
              <option key={key} value={key}>
                {t(`settings.audit.families.${key}`)}
              </option>
            ))}
          </select>
          <PeriodFilter control={control} />
          {actor && (
            <Button
              aria-label={t("settings.audit.clearActor", { name: actor.name })}
              title={t("settings.audit.clearActor", { name: actor.name })}
              onClick={() => setActor(null)}
            >
              <UserRound size={14} /> {actor.name} <X size={14} />
            </Button>
          )}
          <Button disabled={exporting.busy} onClick={exportEvents}>
            <Download size={14} />{" "}
            {exporting.busy
              ? t("settings.audit.exporting")
              : t("settings.audit.export")}
          </Button>
          <Button
            aria-pressed={retention}
            onClick={() => {
              setOpenId(null);
              setRetention((open) => !open);
            }}
          >
            <Archive size={14} /> {t("settings.audit.retention.title")}
          </Button>
        </PageBar>
      }
    >
      <ListWithDetail
        detail={
          retention ? (
            <AuditRetentionPanel
              api={api}
              canChange={canChangeRetention}
              onClose={() => setRetention(false)}
              onSaved={() => void reload()}
            />
          ) : (
            open && (
              <AuditEventPanel
                key={open.id}
                event={open}
                onClose={() => setOpenId(null)}
                onActor={() =>
                  setActor({
                    id: open.actorId,
                    name:
                      open.actorName ??
                      open.actorEmail ??
                      t("settings.audit.removedActor"),
                  })
                }
              />
            )
          )
        }
      >
        <div className="settings-list audit-list">
          {truncated && (
            <p className="notice" role="status">
              {t("settings.audit.exportTruncated", {
                max: auditExportMaxEvents,
              })}
            </p>
          )}
          {exporting.error != null && <ErrorNotice error={exporting.error} />}
          {error !== null ? (
            <ErrorNotice error={error} retry={() => void reload()} />
          ) : (
            <DataTable
              caption={t("settings.audit.title")}
              data={events}
              columns={columns}
              getRowId={(event) => event.id}
              activeId={openId ?? undefined}
              onOpen={(event) => {
                setRetention(false);
                setOpenId(event.id);
              }}
              hasMore={Boolean(cursor)}
              loading={loading}
              onLoadMore={() => void loadMore()}
              density="compact"
              empty={<Empty title={t("settings.audit.empty")} />}
            />
          )}
        </div>
      </ListWithDetail>
    </SettingsSurface>
  );
}
