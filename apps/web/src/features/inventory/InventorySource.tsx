import { useCallback, useEffect, useState } from "react";
import {
  inventorySourceDiscoverySchema,
  inventorySourcePreviewSchema,
  inventorySourceSchema,
  type InventoryDefinition,
  type InventorySource as Source,
  type InventorySourceDiscovery,
  type InventorySourcePreview,
} from "@scalengi/contracts";
import { RefreshCw, Trash2 } from "lucide-react";
import type { ApiClient } from "../../shared/api.js";
import { ApiError } from "../../shared/api.js";
import {
  Button,
  Confirm,
  ErrorNotice,
  Field,
  Loading,
  Modal,
} from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n, type MessageKey } from "../../shared/i18n/public.js";

type Attribute = InventoryDefinition["attributes"][number];
type AuthKind = "none" | "basic" | "bearer";
type Schedule = "off" | "minutes" | "hours" | "days";
type EntitySet = InventorySourceDiscovery["entitySets"][number];

/** Translated message of a connector error code, with its safe detail. */
function useSourceError() {
  const { t } = useI18n();
  return useCallback(
    (code: string, detail?: string | null) => {
      const key = `inventory.source.errors.${code}` as MessageKey;
      const text = t(key, { detail: detail ?? "" });
      return text === key
        ? t("inventory.source.errors.generic", { code })
        : text;
    },
    [t],
  );
}

/**
 * OData source of one inventory: connection, entity set, preview, schedule,
 * manual run and history. The secret is write-only. the feed drives the
 * inventory: its attributes and items are replaced by the feed's after a confirmation.
 */
export function InventorySource({
  api,
  inventoryId,
  name,
}: {
  api: ApiClient;
  inventoryId: string;
  name: string;
  /** Kept for the caller; the attributes now come from the feed. */
  attributes?: readonly Attribute[];
}) {
  const { t } = useI18n();
  const path = `/api/v1/inventories/${inventoryId}/source`;
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(path, inventorySourceSchema, { signal }),
    [api, path],
  );
  const { state, reload } = useResource(load, true);
  const pending =
    state.status === "ready" ? Boolean(state.data.source?.pending) : false;
  // While a run waits or runs, the history follows it.
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(reload, 1500);
    return () => clearInterval(timer);
  }, [pending, reload]);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  return (
    <section
      className="inventory-source"
      aria-label={t("inventory.source.title", { name })}
    >
      <p className="muted small">{t("inventory.source.intro")}</p>
      <SourceForm
        key={state.data.source?.version ?? 0}
        api={api}
        path={path}
        data={state.data}
        name={name}
        onChanged={reload}
      />
      <SourceRuns data={state.data} />
    </section>
  );
}

function SourceForm({
  api,
  path,
  data,
  name,
  onChanged,
}: {
  api: ApiClient;
  path: string;
  data: Source;
  name: string;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const message = useSourceError();
  const stored = data.source;
  const [serviceUrl, setServiceUrl] = useState(stored?.serviceUrl ?? "");
  const [authKind, setAuthKind] = useState<AuthKind>(
    stored?.authKind ?? "basic",
  );
  const [username, setUsername] = useState(stored?.username ?? "");
  const [secret, setSecret] = useState("");
  const [sets, setSets] = useState<EntitySet[] | null>(null);
  const [entitySet, setEntitySet] = useState(stored?.entitySet ?? "");
  const [keyProperty, setKeyProperty] = useState(stored?.keyProperty ?? "");
  const [schedule, setSchedule] = useState<Schedule>(stored?.schedule ?? "off");
  // Every N minutes (at least 15), hours or days.
  const [every, setEvery] = useState(stored?.scheduleEvery ?? 1);
  const minimum = schedule === "minutes" ? 15 : 1;
  const [preview, setPreview] = useState<InventorySourcePreview | null>(null);
  const [removing, setRemoving] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const discovery = useMutation(() => undefined);
  const previewing = useMutation(() => undefined);
  const saving = useMutation(() => {
    setReplacing(false);
    onChanged();
  });
  const [accepting, setAccepting] = useState(false);
  const syncing = useMutation(() => {
    setAccepting(false);
    onChanged();
  });
  // The last run refused to remove many objects: only a person can confirm it.
  const refused =
    data.runs[0]?.error === "ODATA_FEED_SHRUNK" ? data.runs[0] : null;
  const synchronize = (body: { acceptRun?: string }) =>
    void syncing.run(() =>
      api.request(`${path}/sync`, inventorySourceSchema, {
        method: "POST",
        body,
      }),
    );
  const removal = useMutation(() => {
    setRemoving(false);
    onChanged();
  });
  const editable = data.manageable;
  const current = sets?.find((s) => s.name === entitySet);
  const properties = current
    ? current.properties.map((p) => p.name)
    : [
        ...new Set([
          ...(stored ? [stored.keyProperty] : []),
          ...(stored?.mapping ?? []).map((m) => m.property),
        ]),
      ].filter(Boolean);
  const connection = () => ({
    serviceUrl: serviceUrl.trim(),
    authKind,
    username: authKind === "basic" ? username : "",
    secret: authKind === "none" || secret === "" ? null : secret,
  });
  /** A new entity set: its declared key. */
  const choose = (name: string, list = sets) => {
    setEntitySet(name);
    setPreview(null);
    const set = list?.find((s) => s.name === name);
    if (!set) return;
    setKeyProperty(set.key[0] ?? set.properties[0]?.name ?? "");
  };
  const secretLabel =
    authKind === "bearer"
      ? t("inventory.source.token")
      : t("inventory.source.password");
  const keepsSecret =
    stored?.hasSecret && stored.authKind === authKind && authKind !== "none";
  const ready = Boolean(serviceUrl && entitySet && keyProperty);
  // Connecting, or pointing at another feed, replaces the inventory's content.
  const replaces =
    !stored ||
    stored.serviceUrl !== serviceUrl.trim() ||
    stored.entitySet !== entitySet ||
    stored.keyProperty !== keyProperty;
  const save = () =>
    void saving.run(() =>
      api.request(path, inventorySourceSchema, {
        method: "PUT",
        body: {
          ...connection(),
          entitySet,
          keyProperty,
          schedule,
          scheduleEvery: schedule === "off" ? 1 : Math.max(every, minimum),
          expectedVersion: stored?.version ?? null,
        },
      }),
    );
  const failure = (error: unknown) =>
    error instanceof ApiError ? (
      <p className="error small" role="alert">
        {message(error.code)}
      </p>
    ) : error != null ? (
      <ErrorNotice error={error} />
    ) : null;
  return (
    <form
      className="inventory-source-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (replaces) setReplacing(true);
        else save();
      }}
    >
      <fieldset disabled={!editable || saving.busy}>
        {!data.encryption && (
          <p className="muted small">{t("inventory.source.noEncryption")}</p>
        )}
        <Field label={t("inventory.source.serviceUrl")}>
          <input
            type="url"
            required
            maxLength={2000}
            value={serviceUrl}
            onChange={(e) => setServiceUrl(e.target.value)}
          />
        </Field>
        <Field label={t("inventory.source.auth")}>
          <select
            value={authKind}
            onChange={(e) => setAuthKind(e.target.value as AuthKind)}
          >
            <option value="none">{t("inventory.source.authNone")}</option>
            <option value="basic">{t("inventory.source.authBasic")}</option>
            <option value="bearer">{t("inventory.source.authBearer")}</option>
          </select>
        </Field>
        {authKind === "basic" && (
          <Field label={t("inventory.source.username")}>
            <input
              required
              autoComplete="off"
              maxLength={200}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
        )}
        {authKind !== "none" && (
          <Field label={secretLabel}>
            <input
              type="password"
              autoComplete="new-password"
              maxLength={4000}
              required={!keepsSecret}
              placeholder={
                keepsSecret ? t("inventory.source.secretSaved") : undefined
              }
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </Field>
        )}
        <div className="inventory-source-actions">
          <Button
            disabled={!serviceUrl || discovery.busy}
            onClick={() =>
              void discovery.run(async () => {
                const found = await api.request(
                  `${path}/discover`,
                  inventorySourceDiscoverySchema,
                  { method: "POST", body: connection() },
                );
                setSets(found.entitySets);
                const keep = found.entitySets.some((s) => s.name === entitySet);
                if (keep) setPreview(null);
                else if (found.entitySets.length === 1)
                  choose(found.entitySets[0]!.name, found.entitySets);
              })
            }
          >
            {discovery.busy
              ? t("inventory.source.discovering")
              : t("inventory.source.discover")}
          </Button>
        </div>
        {failure(discovery.error)}
        {(sets || stored) && (
          <>
            <Field label={t("inventory.source.entitySet")}>
              <select
                required
                value={entitySet}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="" disabled>
                  {t("inventory.source.chooseEntitySet")}
                </option>
                {(sets ?? [{ name: entitySet }]).map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("inventory.source.keyProperty")}>
              <select
                required
                value={keyProperty}
                onChange={(e) => setKeyProperty(e.target.value)}
              >
                {properties.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </Field>
            <div className="inventory-source-schedule">
              <Field label={t("inventory.source.schedule")}>
                <select
                  value={schedule}
                  onChange={(e) => {
                    const next = e.target.value as Schedule;
                    setSchedule(next);
                    if (next === "minutes" && every < 15) setEvery(15);
                  }}
                >
                  <option value="off">
                    {t("inventory.source.scheduleOff")}
                  </option>
                  <option value="minutes">
                    {t("inventory.source.scheduleMinutes")}
                  </option>
                  <option value="hours">
                    {t("inventory.source.scheduleHours")}
                  </option>
                  <option value="days">
                    {t("inventory.source.scheduleDays")}
                  </option>
                </select>
              </Field>
              {schedule !== "off" && (
                <Field
                  label={t("inventory.source.scheduleEvery")}
                  {...(schedule === "minutes"
                    ? { hint: t("inventory.source.scheduleMinimum") }
                    : {})}
                >
                  <input
                    type="number"
                    name="scheduleEvery"
                    min={minimum}
                    max={999}
                    step={1}
                    required
                    value={every}
                    onChange={(e) =>
                      setEvery(Number(e.target.value) || minimum)
                    }
                  />
                </Field>
              )}
            </div>
            <div className="inventory-source-actions">
              <Button
                disabled={!ready || previewing.busy}
                onClick={() =>
                  void previewing.run(async () => {
                    setPreview(
                      await api.request(
                        `${path}/preview`,
                        inventorySourcePreviewSchema,
                        {
                          method: "POST",
                          body: {
                            ...connection(),
                            entitySet,
                            keyProperty,
                          },
                        },
                      ),
                    );
                  })
                }
              >
                {t("inventory.source.preview")}
              </Button>
              <Button type="submit" className="primary" disabled={!ready}>
                {saving.busy
                  ? t("common.saving")
                  : stored
                    ? t("inventory.source.save")
                    : t("inventory.source.connect")}
              </Button>
            </div>
            {failure(previewing.error)}
            {failure(saving.error)}
            {preview && <SourcePreview preview={preview} />}
          </>
        )}
      </fieldset>
      {!editable && (
        <p className="muted small">{t("inventory.source.readOnly")}</p>
      )}
      {stored && (
        <div className="inventory-source-actions">
          <Button
            disabled={!data.canSync || stored.pending || syncing.busy}
            onClick={() => synchronize({})}
          >
            <RefreshCw size={14} />{" "}
            {stored.pending
              ? t("inventory.source.pending")
              : t("inventory.source.syncNow")}
          </Button>
          {refused && data.canSync && !stored.pending && (
            <Button className="ghost" onClick={() => setAccepting(true)}>
              {t("inventory.source.shrinkAccept")}
            </Button>
          )}
          {editable && (
            <Button className="ghost" onClick={() => setRemoving(true)}>
              <Trash2 size={14} /> {t("inventory.source.remove")}
            </Button>
          )}
        </div>
      )}
      {failure(syncing.error)}
      {replacing && (
        <Modal
          title={t("inventory.source.replaceTitle", { name })}
          onClose={() => setReplacing(false)}
        >
          <p>
            {t("inventory.source.replaceDescription", {
              attributes: data.impact.attributes,
              objects: data.impact.objects,
            })}
          </p>
          {data.impact.linkedObjects > 0 && (
            <p>
              <strong>
                {t("inventory.source.replaceLinks", {
                  linked: data.impact.linkedObjects,
                })}
              </strong>
            </p>
          )}
          <p className="muted small">{t("inventory.source.replaceReadOnly")}</p>
          {saving.error != null && failure(saving.error)}
          <div className="form-actions">
            <Button disabled={saving.busy} onClick={() => setReplacing(false)}>
              {t("common.cancel")}
            </Button>
            <Button className="danger" disabled={saving.busy} onClick={save}>
              {saving.busy
                ? t("common.saving")
                : t("inventory.source.replaceConfirm")}
            </Button>
          </div>
        </Modal>
      )}
      {accepting && refused && (
        <Modal
          title={t("inventory.source.shrinkTitle")}
          onClose={() => setAccepting(false)}
        >
          <p>
            {t("inventory.source.shrinkFeed", {
              detail: refused.errorDetail ?? "",
            })}
          </p>
          <p>
            <strong>{t("inventory.source.shrinkLinks")}</strong>
          </p>
          {failure(syncing.error)}
          <div className="form-actions">
            <Button disabled={syncing.busy} onClick={() => setAccepting(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              className="danger"
              disabled={syncing.busy}
              onClick={() => synchronize({ acceptRun: refused.id })}
            >
              {t("inventory.source.shrinkConfirm")}
            </Button>
          </div>
        </Modal>
      )}
      {removing && (
        <Confirm
          title={t("inventory.source.removeConfirm")}
          description={t("inventory.source.removeDescription")}
          busy={removal.busy}
          error={removal.error}
          onClose={() => setRemoving(false)}
          onConfirm={() =>
            void removal.run(() =>
              api.request(path, inventorySourceSchema, { method: "DELETE" }),
            )
          }
        />
      )}
    </form>
  );
}

export function SourcePreview({
  preview,
}: {
  preview: InventorySourcePreview;
}) {
  const { t } = useI18n();
  const message = useSourceError();
  const fields = preview.attributes;
  return (
    <div className="inventory-source-preview">
      <h3>{t("inventory.source.structureTitle")}</h3>
      {fields.length ? (
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventory.source.attribute")}</th>
              <th>{t("inventory.source.type")}</th>
              <th>{t("inventory.source.property")}</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((a, index) => (
              <tr key={a.key}>
                <td>
                  {a.label}
                  {index === 0 && (
                    <small className="muted">
                      {" · "}
                      {t("inventory.source.titleMark")}
                    </small>
                  )}
                </td>
                <td>{t(`inventory.definition.types.${a.type}`)}</td>
                <td>{a.property}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">{t("inventory.source.structureEmpty")}</p>
      )}
      <h3>{t("inventory.source.previewTitle")}</h3>
      {preview.error && (
        <p className="error small" role="alert">
          {message(preview.error.code, preview.error.detail)}
        </p>
      )}
      {preview.rows.length ? (
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventory.source.keyColumn")}</th>
              {fields.map((a) => (
                <th key={a.key}>{a.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) => (
              <tr key={row.key}>
                <td>{row.key}</td>
                {fields.map((a) => {
                  const value = row.values[a.key];
                  return (
                    <td key={a.key}>
                      {value === null || value === undefined
                        ? "—"
                        : typeof value === "boolean"
                          ? t(value ? "inventory.yes" : "inventory.no")
                          : String(value)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !preview.error && (
          <p className="muted small">{t("inventory.source.previewEmpty")}</p>
        )
      )}
    </div>
  );
}

function SourceRuns({ data }: { data: Source }) {
  const { t, locale } = useI18n();
  const message = useSourceError();
  const next = data.source?.nextRunAt;
  return (
    <div className="inventory-source-runs">
      <h3>{t("inventory.source.history")}</h3>
      {next && (
        <p className="muted small">
          {t("inventory.source.nextRun", {
            date: new Date(next).toLocaleString(locale),
          })}
        </p>
      )}
      {data.runs.length ? (
        <table className="data-table">
          <thead>
            <tr>
              <th>{t("inventory.source.date")}</th>
              <th>{t("inventory.source.trigger")}</th>
              <th>{t("inventory.source.status")}</th>
            </tr>
          </thead>
          <tbody>
            {data.runs.map((run) => (
              <tr key={run.id}>
                <td>{new Date(run.startedAt).toLocaleString(locale)}</td>
                <td>
                  {t(
                    run.trigger === "manual"
                      ? "inventory.source.manual"
                      : "inventory.source.scheduled",
                  )}
                </td>
                <td>
                  <strong>{t(`inventory.source.${run.status}`)}</strong>
                  <br />
                  <small className={run.error ? "error" : "muted"}>
                    {run.error
                      ? message(run.error, run.errorDetail)
                      : run.status === "succeeded"
                        ? t("inventory.source.counts", {
                            created: run.created,
                            updated: run.updated,
                            missing: run.missing,
                          })
                        : ""}
                  </small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">{t("inventory.source.noRun")}</p>
      )}
    </div>
  );
}
