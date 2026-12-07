// "Flux OData" — feed address, personal feed tokens and a short how-to
// for spreadsheet and reporting tools. A section of the tool settings;
// the tokens are a list and a token is created or revoked in the
// panel on the right. A token is shown once, right after its creation.
// a token, revoked or still active, can also be deleted from its panel.
import { useCallback, useMemo, useState } from "react";
import { Copy, Check, Plus } from "lucide-react";
import {
  odataTokenCreatedSchema,
  odataTokenLifetimes,
  odataTokensSchema,
  okSchema,
  type OdataToken,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Button, Empty, ErrorNotice, Field, text } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { FeedAddress } from "../../shared/odata-feed.js";
import { useCan } from "../../shared/access.js";
import { OrganizationOdataTokens } from "./OrganizationOdataTokens.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import {
  DetailPanel,
  ListWithDetail,
} from "../../shared/detail-panel/DetailPanel.js";
import {
  EditPanel,
  InlineConfirm,
  PageBar,
  SettingsSurface,
} from "../../shared/settings-page/SettingsPage.js";

type Lifetime = (typeof odataTokenLifetimes)[number];
const active = (token: OdataToken) =>
  !token.revokedAt && new Date(token.expiresAt).getTime() > Date.now();

export function OdataFeedSettings({ api }: { api: ApiClient }) {
  const { t, formatDate } = useI18n();
  const can = useCan();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request("/api/v1/odata/tokens", odataTokensSchema, { signal }),
    [api],
  );
  const { state, reload } = useResource(load, true);
  /** The token open in the panel: an id, "new" while creating one. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** The secret of the token just created, shown once in its panel. */
  const [secret, setSecret] = useState<{ id: string; token: string } | null>(
    null,
  );
  const date = useCallback(
    (value: string) => formatDate(value, { dateStyle: "medium" }),
    [formatDate],
  );
  const status = useCallback(
    (token: OdataToken) =>
      token.revokedAt
        ? t("odata.revoked")
        : new Date(token.expiresAt).getTime() <= Date.now()
          ? t("odata.expired")
          : t("odata.expires", { date: date(token.expiresAt) }),
    [t, date],
  );
  const columns = useMemo<ColumnDef<OdataToken>[]>(
    () => [
      {
        id: "name",
        header: t("odata.name"),
        accessorFn: (token) => token.name,
        size: 260,
        cell: ({ row: { original: token } }) => (
          <span className="cell-person">
            <strong>{token.name}</strong>
            <small className="table-secondary">
              {t("odata.tokenSummary", {
                prefix: token.prefix,
                created: date(token.createdAt),
              })}
            </small>
          </span>
        ),
      },
      {
        id: "status",
        header: t("odata.status"),
        accessorFn: status,
        size: 200,
      },
      {
        id: "lastUsed",
        header: t("odata.lastUse"),
        accessorFn: (token) =>
          token.lastUsedAt
            ? t("odata.lastUsed", { date: date(token.lastUsedAt) })
            : t("odata.neverUsed"),
        size: 200,
      },
    ],
    [t, date, status],
  );
  const tokens = state.status === "ready" ? state.data.tokens : [];
  const selected =
    selectedId === "new"
      ? null
      : tokens.find((token) => token.id === selectedId);
  const create = (
    <Button className="primary" onClick={() => setSelectedId("new")}>
      <Plus size={15} /> {t("odata.create")}
    </Button>
  );
  return (
    <SettingsSurface
      bar={
        <PageBar
          title={t("odata.title")}
          count={
            state.status === "ready"
              ? t("odata.count", { count: tokens.length })
              : undefined
          }
          description={t("odata.description")}
        >
          {create}
        </PageBar>
      }
    >
      <ListWithDetail
        detail={
          selected === null ? (
            <TokenCreation
              api={api}
              onClose={() => setSelectedId(null)}
              onCreated={(id, token) => {
                setSecret({ id, token });
                setSelectedId(id);
                reload();
              }}
            />
          ) : (
            selected && (
              <TokenPanel
                key={selected.id}
                api={api}
                token={selected}
                status={status(selected)}
                secret={secret?.id === selected.id ? secret.token : null}
                onClose={() => {
                  setSecret(null);
                  setSelectedId(null);
                }}
                onRevoked={reload}
                onDeleted={() => {
                  setSecret(null);
                  setSelectedId(null);
                  reload();
                }}
              />
            )
          )
        }
      >
        <div className="settings-list">
          <div className="odata-feed-intro">
            <FeedAddress label={t("odata.allUrl")} hint={t("odata.personal")} />
            <details className="odata-howto">
              <summary>{t("odata.howTo")}</summary>
              <ol>
                <li>{t("odata.step1")}</li>
                <li>{t("odata.step2")}</li>
                <li>{t("odata.step3")}</li>
                <li>{t("odata.step4")}</li>
              </ol>
            </details>
          </div>
          {state.status === "error" ? (
            <ErrorNotice error={state.error} retry={reload} />
          ) : (
            <DataTable
              caption={t("odata.tokens")}
              data={[...tokens]}
              columns={columns}
              getRowId={(token) => token.id}
              activeId={selected?.id}
              onOpen={(token) => setSelectedId(token.id)}
              rowClassName={(token) => (active(token) ? "" : "row-inactive")}
              loading={state.status === "loading"}
              hasMore={false}
              onLoadMore={() => undefined}
              density="compact"
              empty={<Empty title={t("odata.tokensEmpty")}>{create}</Empty>}
            />
          )}
          {can("members.manage") && (
            <OrganizationOdataTokens api={api} onRevoked={reload} />
          )}
        </div>
      </ListWithDetail>
    </SettingsSurface>
  );
}

/** A new token: its name and lifetime. */
function TokenCreation({
  api,
  onClose,
  onCreated,
}: {
  api: ApiClient;
  onClose: () => void;
  onCreated: (id: string, token: string) => void;
}) {
  const { t } = useI18n();
  const [days, setDays] = useState<Lifetime>(90);
  const creation = useMutation(() => undefined);
  return (
    <EditPanel
      title={t("odata.create")}
      onClose={onClose}
      busy={creation.busy}
      error={creation.error}
      submitLabel={t("odata.create")}
      onSubmit={(event) => {
        event.preventDefault();
        const name = text(event.currentTarget, "name");
        void creation.run(async () => {
          const created = await api.request(
            "/api/v1/odata/tokens",
            odataTokenCreatedSchema,
            { method: "POST", body: { name, expiresInDays: days } },
          );
          onCreated(created.record.id, created.token);
        });
      }}
    >
      <Field label={t("odata.name")}>
        <input
          autoFocus
          name="name"
          required
          maxLength={80}
          placeholder={t("odata.namePlaceholder")}
        />
      </Field>
      <Field label={t("odata.lifetime")}>
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value) as Lifetime)}
        >
          {odataTokenLifetimes.map((value) => (
            <option key={value} value={value}>
              {t("odata.days", { count: value })}
            </option>
          ))}
        </select>
      </Field>
    </EditPanel>
  );
}

/** A token: its secret once after creation, its use, its revocation and deletion. */
export function TokenPanel({
  api,
  token,
  status,
  secret,
  onClose,
  onRevoked,
  onDeleted,
}: {
  api: ApiClient;
  token: OdataToken;
  status: string;
  secret: string | null;
  onClose: () => void;
  onRevoked: () => void;
  onDeleted: () => void;
}) {
  const { t, formatDate } = useI18n();
  const [copied, setCopied] = useState(false);
  /** The question asked under the facts, if any. */
  const [asking, setAsking] = useState<"revoke" | "delete" | null>(null);
  const revocation = useMutation(() => {
    setAsking(null);
    onRevoked();
  });
  const deletion = useMutation(onDeleted);
  const live = active(token);
  const date = (value: string) => formatDate(value, { dateStyle: "medium" });
  return (
    <DetailPanel title={token.name} onClose={onClose}>
      <div className="odata-token-panel">
        {secret && (
          <div className="notice odata-secret" role="status">
            <Field label={t("odata.newToken")} hint={t("odata.newTokenHint")}>
              <span className="feed-address-value">
                <input
                  readOnly
                  value={secret}
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(secret)
                      .then(() => setCopied(true))
                      .catch(() => setCopied(false))
                  }
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? t("odata.copied") : t("odata.copy")}
                </Button>
              </span>
            </Field>
          </div>
        )}
        <dl className="audit-facts">
          <dt>{t("odata.prefix")}</dt>
          <dd>
            <code>{token.prefix}…</code>
          </dd>
          <dt>{t("odata.createdAt")}</dt>
          <dd>{date(token.createdAt)}</dd>
          <dt>{t("odata.status")}</dt>
          <dd>{status}</dd>
          <dt>{t("odata.lastUse")}</dt>
          <dd>
            {token.lastUsedAt
              ? t("odata.lastUsed", { date: date(token.lastUsedAt) })
              : t("odata.neverUsed")}
          </dd>
        </dl>
        {asking === "revoke" ? (
          <InlineConfirm
            title={t("odata.revokeTitle", { name: token.name })}
            description={t("odata.revokeDescription")}
            confirmLabel={t("odata.revoke")}
            busyLabel={t("odata.revoking")}
            busy={revocation.busy}
            error={revocation.error}
            onCancel={() => setAsking(null)}
            onConfirm={() =>
              void revocation.run(() =>
                api.request(`/api/v1/odata/tokens/${token.id}`, okSchema, {
                  method: "DELETE",
                }),
              )
            }
          />
        ) : asking === "delete" ? (
          <InlineConfirm
            title={t("odata.deleteTitle", { name: token.name })}
            description={t(
              live
                ? "odata.deleteActiveDescription"
                : "odata.deleteDescription",
            )}
            confirmLabel={t("odata.delete")}
            busyLabel={t("odata.deleting")}
            busy={deletion.busy}
            error={deletion.error}
            onCancel={() => setAsking(null)}
            onConfirm={() =>
              void deletion.run(() =>
                api.request(
                  `/api/v1/odata/tokens/${token.id}/permanent`,
                  okSchema,
                  { method: "DELETE" },
                ),
              )
            }
          />
        ) : (
          <div className="odata-token-actions">
            {live && (
              <Button
                className="ghost danger-text"
                aria-label={t("odata.revokeLabel", { name: token.name })}
                onClick={() => setAsking("revoke")}
              >
                {t("odata.revoke")}
              </Button>
            )}
            <Button
              className="ghost danger-text"
              aria-label={t("odata.deleteLabel", { name: token.name })}
              onClick={() => setAsking("delete")}
            >
              {t("odata.delete")}
            </Button>
          </div>
        )}
      </div>
    </DetailPanel>
  );
}
