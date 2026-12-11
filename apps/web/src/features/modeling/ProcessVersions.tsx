import type { ProcessDraft, ProcessHistory } from "@scalengi/contracts";
import { okSchema, processHistorySchema } from "@scalengi/contracts";
import { useCallback, useEffect, useState } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import {
  DataTable,
  type ColumnDef,
} from "../../shared/data-table/DataTable.js";
import { useI18n } from "../../shared/i18n/public.js";
import { Button, Empty, ErrorNotice, Modal } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import type { CompareTarget } from "./Comparison.js";
import { RestoreVersion } from "./RestoreVersion.js";

type Version = ProcessHistory["versions"][number];

/**
 * The versions in force (ADR 0043) in a compact table: number and dates. Opening a
 * row compares it; restoring is offered from that comparison.
 */
export function ProcessVersions({
  api,
  id,
  draft,
  revision,
  circuit,
  pending,
  onChanged,
  onCompare,
}: {
  api: ApiClient;
  id: string;
  draft: ProcessDraft;
  revision: number;
  /** An approval workflow applies: versions are published through it. */
  circuit: boolean;
  /** Edits still being saved: publishing waits for them. */
  pending: boolean;
  /** After publishing: the draft is read again. */
  onChanged: () => void;
  onCompare: (target: CompareTarget) => void;
}) {
  const { t, formatDate } = useI18n();
  const [rows, setRows] = useState<Version[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const validatorOnly = !draft.editable && !draft.manageable;
  const page = useCallback(
    async (number: number, signal?: AbortSignal) => {
      setLoading(true);
      try {
        const data = await api.request(
          `/api/v1/processes/${id}/history?page=${number}&limit=50`,
          processHistorySchema,
          signal ? { signal } : {},
        );
        setRows((current) =>
          number === 1 ? data.versions : [...current, ...data.versions],
        );
        setTotal(data.total);
        setError(null);
      } catch (cause) {
        if (!signal?.aborted) setError(cause);
      } finally {
        setLoading(false);
      }
    },
    [api, id],
  );
  useEffect(() => {
    if (validatorOnly) return;
    const controller = new AbortController();
    void page(1, controller.signal);
    return () => controller.abort();
  }, [page, revision, reload, validatorOnly]);
  // Without a workflow there is one document; publishing only records a version.
  const publish = useMutation(() => {
    onChanged();
    setReload((n) => n + 1);
  });
  const date = (at: string | null) =>
    at ? formatDate(at, { dateStyle: "short" }) : "";
  const columns: ColumnDef<Version>[] = [
    {
      id: "number",
      header: t("modeling.versions.column.number"),
      accessorFn: (v) => v.number,
      cell: ({ row }) => (
        <>
          {t("modeling.versions.short", { number: row.original.number })}
          {row.original.restoredFrom != null && (
            <small className="versions-restored-from">
              {" "}
              {t("modeling.versions.restoredFrom", {
                number: row.original.restoredFrom,
              })}
            </small>
          )}
        </>
      ),
      size: 110,
      meta: { filter: false },
    },
    {
      id: "from",
      header: t("modeling.versions.column.from"),
      accessorFn: (v) => v.publishedAt,
      cell: ({ row }) => date(row.original.publishedAt),
      size: 100,
      meta: { filter: false },
    },
    {
      id: "to",
      header: t("modeling.versions.column.to"),
      accessorFn: (v) => v.supersededAt,
      cell: ({ row }) =>
        row.original.supersededAt
          ? date(row.original.supersededAt)
          : t("modeling.versions.inForce"),
      size: 100,
      meta: { filter: false },
    },
  ];
  if (validatorOnly) return null;
  return (
    <section
      className="process-versions versions-history"
      aria-label={t("modeling.versions.history")}
    >
      {!circuit && draft.canPublish && (draft.changed || !draft.published) && (
        <div className="versions-actions">
          <Button
            className="primary"
            disabled={publish.busy || pending}
            onClick={() =>
              void publish.run(() =>
                api.request(`/api/v1/processes/${id}/draft/publish`, okSchema, {
                  method: "POST",
                  body: { requestId: crypto.randomUUID() },
                }),
              )
            }
          >
            {t("modeling.versions.actions.publish")}
          </Button>
          {publish.error != null && <ErrorNotice error={publish.error} />}
        </div>
      )}
      {error != null ? (
        <ErrorNotice error={error} retry={() => setReload((n) => n + 1)} />
      ) : (
        <DataTable
          caption={t("modeling.versions.history")}
          data={rows}
          columns={columns}
          getRowId={(v) => v.id}
          onOpen={(v) =>
            onCompare({ kind: "version", id: v.id, number: v.number })
          }
          loading={loading}
          hasMore={rows.length < total}
          onLoadMore={() => void page(Math.floor(rows.length / 50) + 1)}
          density="compact"
          empty={<Empty title={t("modeling.versions.empty")} />}
        />
      )}
    </section>
  );
}

/**
 * Restoring the version being compared, with a reason (owner review 2026-12-11).
 * Under a workflow the restored draft is submitted for approval at once.
 */
export function RestoreFromComparison({
  api,
  processId,
  versionId,
  number,
  sessionId,
  circuit,
  publishes,
  inApproval,
  restorable = true,
  removable,
  onRestored,
  onRemoved,
}: {
  api: ApiClient;
  processId: string;
  versionId: string;
  number: number;
  sessionId: string | null;
  circuit: boolean;
  /** Without a workflow, a manager's restore is published at once. */
  publishes: boolean;
  /** A proposal already waits: the restored draft restarts its round by itself. */
  inApproval: boolean;
  /** Restoring needs to write: an archived diagram only offers the deletion. */
  restorable?: boolean;
  /** An administrator may delete a version no longer in force. */
  removable: boolean;
  onRestored: (revision: number) => void;
  onRemoved: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState(false);
  const removal = useMutation(onRemoved);
  const label = circuit
    ? t("modeling.versions.restoreSubmit")
    : t("modeling.versions.restoreDirect");
  return (
    <div className="versions-actions">
      {restorable && (
        <Button className="primary" onClick={() => setOpen(true)}>
          {label}
        </Button>
      )}
      {removable && !confirming && (
        <Button className="danger" onClick={() => setConfirming(true)}>
          {t("modeling.versions.remove")}
        </Button>
      )}
      {confirming && (
        <p className="notice versions-remove-confirm" role="alert">
          {t("modeling.versions.removeConfirm", { number })}{" "}
          <Button
            className="danger"
            disabled={removal.busy}
            onClick={() =>
              void removal.run(() =>
                api.request(
                  `/api/v1/processes/${processId}/history/${versionId}`,
                  okSchema,
                  { method: "DELETE" },
                ),
              )
            }
          >
            {t("modeling.versions.remove")}
          </Button>{" "}
          <Button onClick={() => setConfirming(false)}>
            {t("common.cancel")}
          </Button>
        </p>
      )}
      {removal.error != null && <ErrorNotice error={removal.error} />}
      {open && (
        <Modal
          title={t("modeling.versions.restoreTitle", { number })}
          onClose={() => setOpen(false)}
        >
          <RestoreVersion
            circuit={circuit}
            publishes={publishes}
            api={api}
            processId={processId}
            versionId={versionId}
            sessionId={sessionId}
            onRestored={(next) =>
              void (async () => {
                if (circuit && !inApproval)
                  try {
                    await api.request(
                      `/api/v1/processes/${processId}/draft/submit`,
                      okSchema,
                      {
                        method: "POST",
                        body: { requestId: crypto.randomUUID() },
                      },
                    );
                  } catch (cause) {
                    // Restoring the version in force leaves nothing to submit.
                    if (!(
                      cause instanceof ApiError &&
                      cause.code === "DRAFT_UNCHANGED"
                    )) {
                      setError(cause);
                      onRestored(next);
                      return;
                    }
                  }
                setOpen(false);
                onRestored(next);
              })()
            }
            onCancel={() => setOpen(false)}
          />
          {error != null && <ErrorNotice error={error} />}
        </Modal>
      )}
    </div>
  );
}
