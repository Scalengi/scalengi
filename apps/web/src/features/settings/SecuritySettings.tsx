import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  securityEventListSchema,
  securityExportMaxEvents,
  securityExportSchema,
  securityFamilies,
  securityRetentionMaxDays,
  securityRetentionMinDays,
  securityRetentionSchema,
  type SecurityEvent,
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
import { Archive, Download } from "lucide-react";
import {
  changeSuffix,
  detailBase,
  detailCompare,
  DetailValue,
} from "./AuditSettings.js";

type Translate = ReturnType<typeof useI18n>["t"];

const eventsPath = "/api/admin/security-events";
const retentionPath = "/api/admin/settings/security-retention";

/** Words of a code; one the interface does not know is shown as it is, never hidden. */
function worded(t: Translate, group: string, code: string): string {
  const key = `settings.security.${group}.${code}`;
  const label = t(key as MessageKey);
  return label === key ? code : label;
}
export const securityActionLabel = (t: Translate, action: string) =>
  worded(t, "actions", action);
export const securityReasonLabel = (t: Translate, reason: string) =>
  worded(t, "reasons", reason);

/** Label of a detail key; `roleBefore` and `roleAfter` take the label of `role`. */
export function securityFieldLabel(t: Translate, key: string): string {
  const label = worded(t, "fields", detailBase(key));
  const change = changeSuffix.exec(key)?.[1];
  if (!change) return label;
  return t(
    change === "Before"
      ? "settings.audit.fieldChange.before"
      : "settings.audit.fieldChange.after",
    { field: label },
  );
}

// Only these details hold codes; a name or an address is shown as recorded.
const codedDetails = new Set(["method", "source", "role", "signIn", "outcome"]);
function detailValue(
  t: Translate,
  key: string,
  value: SecurityEvent["details"][string],
): SecurityEvent["details"][string] {
  if (typeof value !== "string") return value;
  if (key === "family") return worded(t, "families", value);
  return codedDetails.has(detailBase(key)) ? worded(t, "values", value) : value;
}

const person = (name: string | null, email: string | null) => name ?? email;

type Period = "all" | "day" | "week" | "month" | "custom";
const periods: readonly Period[] = ["all", "day", "week", "month", "custom"];
const hours: Partial<Record<Period, number>> = {
  day: 24,
  week: 7 * 24,
  month: 30 * 24,
};
/** Midnight of a chosen day in the reader's time zone, as a UTC instant. */
function midnight(day: string, offset = 0): string | undefined {
  const date = new Date(`${day}T00:00:00`);
  if (!day || Number.isNaN(date.getTime())) return undefined;
  date.setDate(date.getDate() + offset);
  return date.toISOString();
}

/** The events as a spreadsheet file: one line per event, everything it recorded. */
function securityCsv(t: Translate, events: SecurityEvent[]): string {
  const header = [
    t("settings.audit.detail.number"),
    t("settings.audit.detail.date"),
    t("settings.audit.detail.action"),
    t("settings.audit.detail.code"),
    t("settings.security.outcome"),
    t("settings.security.detail.reason"),
    t("settings.security.actor"),
    t("settings.security.detail.actorEmail"),
    t("settings.security.detail.actorId"),
    t("settings.security.subject"),
    t("settings.security.detail.subjectEmail"),
    t("settings.security.detail.subjectId"),
    t("settings.audit.detail.changes"),
    t("settings.audit.detail.requestId"),
    t("settings.audit.detail.clientAddress"),
    t("settings.audit.detail.userAgent"),
  ];
  return csvFile([
    header,
    ...events.map((event) => [
      event.id,
      event.createdAt,
      securityActionLabel(t, event.action),
      event.action,
      t(`settings.security.outcomes.${event.outcome}`),
      event.reason ? securityReasonLabel(t, event.reason) : "",
      event.actorName ?? "",
      event.actorEmail ?? "",
      event.actorId ?? "",
      event.subjectName ?? "",
      event.subjectEmail ?? "",
      event.subjectId ?? "",
      Object.entries(event.details)
        .sort(detailCompare)
        .map(
          ([key, value]) =>
            `${securityFieldLabel(t, key)}: ${detailValue(t, key, value) ?? ""}`,
        )
        .join(" | "),
      event.requestId ?? "",
      event.clientAddress ?? "",
      event.userAgent ?? "",
    ]),
  ]);
}

/** How long events are kept, a number of days (0 for no limit), in the panel. */
function SecurityRetentionPanel({
  api,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(retentionPath, securityRetentionSchema, { signal }),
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
  const limits = {
    min: securityRetentionMinDays,
    max: securityRetentionMaxDays,
  };
  const hint = t("settings.security.retention.hint", limits);
  return (
    <EditPanel
      title={t("settings.audit.retention.title")}
      onClose={onClose}
      busy={mutation.busy}
      error={mutation.error}
      dirty={days !== null && days !== saved}
      readOnly={state.status !== "ready"}
      onSubmit={(event) => {
        event.preventDefault();
        void mutation.run(() =>
          api.request(retentionPath, securityRetentionSchema, {
            method: "PATCH",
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
          <Field label={t("settings.security.retention.label")} hint={hint}>
            <input
              name="days"
              type="number"
              inputMode="numeric"
              min={0}
              max={securityRetentionMaxDays}
              step={1}
              required
              value={value}
              onChange={(event) => {
                const next = Number(event.target.value);
                // Between 1 and 29, the browser refuses the form and says the rule.
                event.target.setCustomValidity(
                  next > 0 && next < securityRetentionMinDays ? hint : "",
                );
                setDays(next);
              }}
            />
          </Field>
          <p className="muted small">
            {t("settings.security.retention.warning", {
              min: securityRetentionMinDays,
            })}
          </p>
        </>
      )}
    </EditPanel>
  );
}

/** Everything one event recorded, beside the list. */
function SecurityEventPanel({
  event,
  onClose,
}: {
  event: SecurityEvent;
  onClose: () => void;
}) {
  const { t, formatDate } = useI18n();
  const details = Object.entries(event.details).sort(detailCompare);
  const facts = (
    entries: readonly (readonly [string, string | null, boolean?])[],
  ) =>
    entries.map(
      ([label, value, code]) =>
        value && (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{code ? <code>{value}</code> : value}</dd>
          </Fragment>
        ),
    );
  const origin = [
    [t("settings.audit.detail.requestId"), event.requestId, true],
    [t("settings.audit.detail.clientAddress"), event.clientAddress, true],
    [t("settings.audit.detail.userAgent"), event.userAgent],
  ] as const;
  return (
    <DetailPanel
      title={t("settings.audit.detail.title")}
      heading={securityActionLabel(t, event.action)}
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
        {facts([
          [
            t("settings.security.outcome"),
            t(`settings.security.outcomes.${event.outcome}`),
          ],
          [
            t("settings.security.detail.reason"),
            event.reason && securityReasonLabel(t, event.reason),
          ],
          [t("settings.audit.detail.code"), event.action, true],
          [t("settings.audit.detail.number"), event.id],
          [
            t("settings.security.actor"),
            person(event.actorName, event.actorEmail) ??
              t("settings.security.noActor"),
          ],
          [t("settings.security.detail.actorEmail"), event.actorEmail],
          [t("settings.security.detail.actorId"), event.actorId, true],
          [t("settings.security.subject"), event.subjectName],
          [t("settings.security.detail.subjectEmail"), event.subjectEmail],
          [t("settings.security.detail.subjectId"), event.subjectId, true],
        ])}
      </dl>
      {details.length > 0 && (
        <>
          <h3>{t("settings.audit.detail.changes")}</h3>
          <dl className="audit-facts">
            {details.map(([key, value]) => (
              <Fragment key={key}>
                <dt>{securityFieldLabel(t, key)}</dt>
                <dd>
                  <DetailValue value={detailValue(t, key, value)} />
                </dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}
      <h3>{t("settings.audit.detail.origin")}</h3>
      {origin.some(([, value]) => value) ? (
        <dl className="audit-facts">{facts(origin)}</dl>
      ) : (
        <p className="muted small audit-no-origin">
          {t("settings.audit.detail.noOrigin")}
        </p>
      )}
    </DetailPanel>
  );
}

/** Security log of the instance, for its administrators (ADR 0046). */
export function SecuritySettings({ api }: { api: ApiClient }) {
  const { t, formatDate } = useI18n();
  const [openId, setOpenId] = useState<string | null>(null);
  const [retention, setRetention] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [family, setFamily] = useState("");
  const [outcome, setOutcome] = useState("");
  const [period, setPeriod] = useState<Period>("all");
  const [since, setSince] = useState<string | undefined>();
  const [firstDay, setFirstDay] = useState("");
  const [lastDay, setLastDay] = useState("");
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const filters = useMemo(() => {
    const from = period === "custom" ? midnight(firstDay) : since;
    // The last day is included: the bound is the midnight that follows it.
    const to = period === "custom" ? midnight(lastDay, 1) : undefined;
    return {
      ...(term ? { search: term } : {}),
      ...(family ? { family } : {}),
      ...(outcome ? { outcome } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }, [term, family, outcome, period, since, firstDay, lastDay]);
  const read = useCallback(
    (before: string | null, signal?: AbortSignal) => {
      const query = new URLSearchParams({ limit: "50", ...filters });
      if (before) query.set("before", before);
      return api.request(
        `/api/admin/security-events?${query.toString()}`,
        securityEventListSchema,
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
  const columns = useMemo<ColumnDef<SecurityEvent>[]>(
    () => [
      {
        id: "date",
        header: t("settings.audit.date"),
        accessorFn: (event) => event.createdAt,
        size: 160,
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
        id: "action",
        header: t("settings.audit.action"),
        accessorFn: (event) => securityActionLabel(t, event.action),
        size: 230,
      },
      {
        id: "reason",
        header: t("settings.security.detail.reason"),
        accessorFn: (event) =>
          event.reason ? securityReasonLabel(t, event.reason) : null,
        size: 220,
      },
      {
        id: "subject",
        header: t("settings.security.subject"),
        accessorFn: (event) => person(event.subjectName, event.subjectEmail),
        size: 210,
        cell: ({ row: { original: event } }) => (
          <span title={event.subjectEmail ?? undefined}>
            {person(event.subjectName, event.subjectEmail)}
          </span>
        ),
      },
      {
        id: "actor",
        header: t("settings.security.actor"),
        accessorFn: (event) => person(event.actorName, event.actorEmail),
        size: 190,
        cell: ({ row: { original: event } }) => (
          <span title={event.actorEmail ?? undefined}>
            {person(event.actorName, event.actorEmail)}
          </span>
        ),
      },
      {
        id: "address",
        header: t("settings.security.address"),
        accessorFn: (event) => event.clientAddress,
        size: 140,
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
        `${eventsPath}/export`,
        securityExportSchema,
        { method: "POST", body: filters },
      );
      setTruncated(exported.truncated);
      downloadCsv(
        t("settings.security.exportFile"),
        securityCsv(t, exported.events),
      );
    });
  return (
    <SettingsSurface
      bar={
        <PageBar
          title={t("settings.security.title")}
          count={t("settings.security.count", { count: events.length })}
          description={t("settings.security.description")}
          search={{
            label: t("settings.security.search"),
            value: search,
            onChange: setSearch,
          }}
        >
          <select
            aria-label={t("settings.security.family")}
            value={family}
            onChange={(event) => setFamily(event.target.value)}
          >
            <option value="">{t("settings.security.allFamilies")}</option>
            {securityFamilies.map((key) => (
              <option key={key} value={key}>
                {t(`settings.security.families.${key}`)}
              </option>
            ))}
          </select>
          <select
            aria-label={t("settings.security.outcome")}
            value={outcome}
            onChange={(event) => setOutcome(event.target.value)}
          >
            <option value="">{t("settings.security.allOutcomes")}</option>
            {(["success", "failure"] as const).map((key) => (
              <option key={key} value={key}>
                {t(`settings.security.outcomes.${key}`)}
              </option>
            ))}
          </select>
          <select
            aria-label={t("settings.security.period")}
            value={period}
            onChange={(event) => {
              const next = event.target.value as Period;
              const length = hours[next];
              setPeriod(next);
              setSince(
                length
                  ? new Date(Date.now() - length * 3_600_000).toISOString()
                  : undefined,
              );
            }}
          >
            {periods.map((key) => (
              <option key={key} value={key}>
                {t(`settings.security.periods.${key}`)}
              </option>
            ))}
          </select>
          {period === "custom" && (
            <>
              <input
                type="date"
                aria-label={t("settings.security.from")}
                value={firstDay}
                max={lastDay || undefined}
                onChange={(event) => setFirstDay(event.target.value)}
              />
              <input
                type="date"
                aria-label={t("settings.security.to")}
                value={lastDay}
                min={firstDay || undefined}
                onChange={(event) => setLastDay(event.target.value)}
              />
            </>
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
            <SecurityRetentionPanel
              api={api}
              onClose={() => setRetention(false)}
              onSaved={() => void reload()}
            />
          ) : (
            open && (
              <SecurityEventPanel
                key={open.id}
                event={open}
                onClose={() => setOpenId(null)}
              />
            )
          )
        }
      >
        <div className="settings-list audit-list">
          {truncated && (
            <p className="notice" role="status">
              {t("settings.audit.exportTruncated", {
                max: securityExportMaxEvents,
              })}
            </p>
          )}
          {exporting.error != null && <ErrorNotice error={exporting.error} />}
          {error !== null ? (
            <ErrorNotice error={error} retry={() => void reload()} />
          ) : (
            <DataTable
              caption={t("settings.security.title")}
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
              empty={<Empty title={t("settings.security.empty")} />}
            />
          )}
        </div>
      </ListWithDetail>
    </SettingsSurface>
  );
}
