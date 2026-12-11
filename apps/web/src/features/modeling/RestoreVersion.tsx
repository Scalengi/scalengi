import {
  processVersionRestorePreviewSchema,
  processVersionRestoreResultSchema,
} from "@scalengi/contracts";
import { useCallback, useRef, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Field, Loading } from "../../shared/ui.js";
import { useMutation, useResource } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
export function RestoreVersion({
  api,
  processId,
  versionId,
  sessionId,
  circuit,
  publishes,
  onRestored,
  onCancel,
}: {
  api: ApiClient;
  processId: string;
  versionId: string;
  sessionId: string | null;
  /** Under a workflow the restored draft goes to approval; without, it is published. */
  circuit: boolean;
  publishes: boolean;
  onRestored: (revision: number) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const { t } = useI18n();
  const request = useRef<{ id: string; body: unknown } | null>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes/${processId}/history/${versionId}/restore-preview`,
        processVersionRestorePreviewSchema,
        { signal },
      ),
    [api, processId, versionId],
  );
  const { state, reload } = useResource(load);
  const mutation = useMutation(() => {});
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const data = state.data;
  // Nothing differs, so there is nothing to restore.
  const identical =
    data.changes.added +
      data.changes.removed +
      data.changes.changed +
      data.changes.responsibilities +
      data.changes.links ===
      0 && data.changes.metadata.length === 0;
  return (
    <section
      className="version-restore"
      aria-label={t("modeling.restore.preview")}
    >
      <p>{t("modeling.restore.backup")}</p>
      <p>
        {circuit
          ? t("modeling.restore.thenSubmitted")
          : publishes
            ? t("modeling.restore.thenPublished")
            : t("modeling.restore.thenReplaced")}
      </p>
      <ul>
        <li>
          {t("modeling.restore.objects", {
            added: data.changes.added,
            removed: data.changes.removed,
            changed: data.changes.changed,
          })}
        </li>
        <li>
          {t("modeling.restore.kept", {
            responsibilities: data.changes.responsibilities,
            links: data.changes.links,
          })}
        </li>
        <li>
          {t("modeling.restore.record", {
            fields: data.changes.metadata.length
              ? data.changes.metadata
                  .map((field) => t(`modeling.restore.fields.${field}`))
                  .join(", ")
              : t("modeling.restore.noChange"),
          })}
        </li>
      </ul>
      {identical && (
        <p className="notice" role="note">
          {t("modeling.restore.identical")}
        </p>
      )}
      {data.issues.map((issue) => (
        <p className="notice" key={issue}>
          {t(`modeling.restore.issues.${issue}`)}
        </p>
      ))}
      <Field label={t("modeling.restore.reason")}>
        <textarea
          value={reason}
          maxLength={2000}
          disabled={mutation.busy || request.current !== null}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {mutation.error != null && <ErrorNotice error={mutation.error} />}
      <div className="form-actions">
        <Button disabled={mutation.busy} onClick={onCancel}>
          {t("modeling.restore.cancel")}
        </Button>
        <Button
          disabled={
            mutation.busy ||
            !data.editable ||
            !sessionId ||
            !reason.trim() ||
            identical ||
            data.issues.length > 0
          }
          onClick={() =>
            void mutation.run(async () => {
              request.current ??= { id: crypto.randomUUID(), body: null };
              request.current.body ??= {
                requestId: request.current.id,
                sessionId,
                reason: reason.trim(),
                documentRevision: data.documentRevision,
                processVersion: data.processVersion,
                responsibilityRevision: data.responsibilityRevision,
                linkRevision: data.linkRevision,
              };
              const restored = await api.request(
                `/api/v1/processes/${processId}/history/${versionId}/restore`,
                processVersionRestoreResultSchema,
                { method: "POST", body: request.current.body },
              );
              onRestored(restored.documentRevision);
            })
          }
        >
          {mutation.busy
            ? t("modeling.restore.busy")
            : t("modeling.restore.confirm")}
        </Button>
      </div>
      {mutation.error != null && (
        <Button
          onClick={() => {
            request.current = null;
            reload();
          }}
        >
          {t("modeling.restore.refresh")}
        </Button>
      )}
    </section>
  );
}
