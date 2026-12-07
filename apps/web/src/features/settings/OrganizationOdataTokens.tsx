// The people who manage members see every active feed token of
// the organization, with its owner, and revoke one after a leak. The secret is never
// stored, so it is never shown.
import { useCallback, useMemo, useState } from "react";
import {
  okSchema,
  organizationOdataTokensSchema,
  type OrganizationOdataToken,
} from "@scalengi/contracts";
import type { ApiClient } from "../../shared/api.js";
import { Empty, ErrorNotice } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { InlineConfirm } from "../../shared/settings-page/SettingsPage.js";

export function OrganizationOdataTokens({
  api,
  onRevoked,
}: {
  api: ApiClient;
  /** The personal list reloads too: one's own token may be among these. */
  onRevoked: () => void;
}) {
  const { t, formatDate } = useI18n();
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        "/api/v1/odata/organization-tokens",
        organizationOdataTokensSchema,
        { signal },
      ),
    [api],
  );
  const { state, reload } = useResource(load, true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const revocation = useMutation(() => {
    setSelectedId(null);
    reload();
    onRevoked();
  });
  const date = useCallback(
    (value: string) => formatDate(value, { dateStyle: "medium" }),
    [formatDate],
  );
  const columns = useMemo<ColumnDef<OrganizationOdataToken>[]>(
    () => [
      {
        id: "member",
        header: t("odata.organization.member"),
        accessorFn: (token) => token.member.name,
        size: 220,
      },
      {
        id: "name",
        header: t("odata.name"),
        accessorFn: (token) => token.name,
        size: 220,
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
        accessorFn: (token) =>
          t("odata.expires", { date: date(token.expiresAt) }),
        size: 180,
      },
      {
        id: "lastUsed",
        header: t("odata.lastUse"),
        accessorFn: (token) =>
          token.lastUsedAt
            ? t("odata.lastUsed", { date: date(token.lastUsedAt) })
            : t("odata.neverUsed"),
        size: 180,
      },
    ],
    [t, date],
  );
  const tokens = state.status === "ready" ? state.data.tokens : [];
  const selected = tokens.find((token) => token.id === selectedId);
  return (
    <section
      className="odata-organization-tokens"
      aria-label={t("odata.organization.title")}
    >
      <h2>{t("odata.organization.title")}</h2>
      <p className="muted">{t("odata.organization.description")}</p>
      {state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <DataTable
          caption={t("odata.organization.title")}
          data={[...tokens]}
          columns={columns}
          getRowId={(token) => token.id}
          activeId={selected?.id}
          onOpen={(token) => setSelectedId(token.id)}
          loading={state.status === "loading"}
          hasMore={false}
          onLoadMore={() => undefined}
          density="compact"
          empty={<Empty title={t("odata.organization.empty")} />}
        />
      )}
      {selected && (
        <InlineConfirm
          title={t("odata.organization.revokeTitle", {
            name: selected.name,
            member: selected.member.name,
          })}
          description={t("odata.organization.revokeDescription")}
          confirmLabel={t("odata.revoke")}
          busyLabel={t("odata.revoking")}
          busy={revocation.busy}
          error={revocation.error}
          onCancel={() => setSelectedId(null)}
          onConfirm={() =>
            void revocation.run(() =>
              api.request(
                `/api/v1/odata/organization-tokens/${selected.id}`,
                okSchema,
                { method: "DELETE" },
              ),
            )
          }
        />
      )}
    </section>
  );
}
