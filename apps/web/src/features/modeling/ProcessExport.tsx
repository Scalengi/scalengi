import type { DiagramSession } from "@scalengi/modeling/core";
import { exportDiagramPng, exportDiagramSvg } from "@scalengi/modeling/react";
import {
  modelingSnapshotSchema,
  processContextSchema,
} from "@scalengi/contracts";
import type { RefObject } from "react";
import { useMemo, useState, useSyncExternalStore } from "react";
import type { ApiClient } from "../../shared/api.js";
import { ApiError } from "../../shared/api.js";
import { Button, ErrorNotice, Field } from "../../shared/ui.js";
import {
  capturedImage,
  downloadBlob,
  downloadFile,
  fileName,
} from "./download.js";
import { exportOptions } from "./formats.js";
import { registry } from "./registry.js";
import { useI18n } from "../../shared/i18n/public.js";
import { modelingText, modelingTexts } from "./diagnostics.js";
export function ProcessExport({
  api,
  session,
  canvas,
  published = null,
}: {
  api: ApiClient;
  session: DiagramSession;
  canvas: RefObject<HTMLDivElement | null>;
  /** The number of the published version the reader exports. */
  published?: number | null;
}) {
  const { t, locale } = useI18n();
  const [format, setFormat] = useState("json"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null),
    [message, setMessage] = useState("");
  const canvasDocument = useSyncExternalStore(
    session.subscribe,
    () => session.getSnapshot().document,
  );
  // Formats follow the libraries on the canvas; a format that no longer
  // carries anything falls back to JSON.
  const options = useMemo(
    () => exportOptions(canvasDocument),
    [canvasDocument],
  );
  const chosen =
    format === "png" || format === "svg"
      ? undefined
      : options.find((o) => o.codec.id === format);
  const selected =
    format === "png" || format === "svg" ? format : chosen ? format : "json";
  const partial =
    chosen &&
    (chosen.projection.excludedNodeIds.length > 0 ||
      chosen.projection.excludedEdgeIds.length > 0)
      ? chosen.projection
      : undefined;
  const [prepared, setPrepared] = useState<{
    value: string;
    warnings: string[];
    name: string;
    mime: string;
    revision: number;
    documentId: string;
  } | null>(null);
  async function current(documentId: string, revision: number) {
    const snapshot = await api.request(
      `/api/v1/processes/${documentId}/document`,
      modelingSnapshotSchema,
    );
    const state = session.getSnapshot();
    if (
      state.document.id !== documentId ||
      state.pending.length ||
      state.revision !== revision ||
      snapshot.revision !== revision
    ) {
      setPrepared(null);
      setMessage(t("modeling.export.changed"));
      return false;
    }
    return true;
  }
  async function downloadPrepared() {
    if (!prepared) return;
    setBusy(true);
    setError(null);
    try {
      if (await current(prepared.documentId, prepared.revision)) {
        downloadFile(prepared.value, prepared.mime, prepared.name);
        setPrepared(null);
      }
    } catch (error) {
      setError(error);
      setPrepared(null);
    } finally {
      setBusy(false);
    }
  }
  async function prepare(chosenFormat = selected) {
    setBusy(true);
    setError(null);
    setMessage("");
    setPrepared(null);
    try {
      const state = session.getSnapshot();
      const id = state.document.id;
      const [snapshot, context] = await Promise.all([
        api.request(`/api/v1/processes/${id}/document`, modelingSnapshotSchema),
        api.request(`/api/v1/processes/${id}/context`, processContextSchema),
      ]);
      if (
        state.pending.length ||
        state.revision !== snapshot.revision ||
        session.getSnapshot() !== state
      ) {
        setMessage(t("modeling.export.wait"));
        return;
      }
      if (chosenFormat === "png" || chosenFormat === "svg") {
        if (!canvas.current) throw new Error("Canevas indisponible");
        const value = await (
          chosenFormat === "png" ? exportDiagramPng : exportDiagramSvg
        )(canvas.current, state.document);
        const image = capturedImage(value);
        if (!(await current(id, state.revision))) return;
        downloadBlob(image, fileName(context.process.name, chosenFormat));
      } else {
        const option = exportOptions(state.document).find(
          (o) => o.codec.id === chosenFormat,
        );
        if (!option) throw new Error(t("modeling.export.nothing"));
        const { codec, projection } = option;
        const encoded = await codec.encode!(projection.document, registry);
        if (!(await current(id, state.revision))) return;
        const left = {
          nodes: projection.excludedNodeIds.length,
          edges: projection.excludedEdgeIds.length,
        };
        const result = {
          value: encoded.value,
          warnings: [
            ...(left.nodes || left.edges
              ? [t("modeling.export.partial", { format: codec.title, ...left })]
              : []),
            ...modelingTexts(locale, encoded.warnings),
          ],
        };
        setPrepared({
          ...result,
          revision: state.revision,
          documentId: id,
          name: fileName(context.process.name, codec.extensions[0]!),
          mime: codec.mimeType,
        });
        if (!result.warnings.length)
          downloadFile(
            result.value,
            codec.mimeType,
            fileName(context.process.name, codec.extensions[0]!),
          );
      }
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="export-content">
      <div className="export-images">
        <Button disabled={busy} onClick={() => void prepare("png")}>
          {t("modeling.export.png")}
        </Button>
        <Button disabled={busy} onClick={() => void prepare("svg")}>
          {t("modeling.export.svg")}
        </Button>
      </div>
      <p className="muted small">
        {published === null
          ? t("modeling.export.current")
          : t("modeling.export.published", { number: published })}
      </p>
      <details className="export-formats">
        <summary>{t("modeling.export.otherFormats")}</summary>
        <Field label={t("modeling.export.format")}>
          <select
            disabled={busy}
            value={selected}
            onChange={(e) => {
              setFormat(e.target.value);
              setPrepared(null);
              setMessage("");
            }}
          >
            {options.map(({ codec }) => (
              <option key={codec.id} value={codec.id}>
                {codec.title}
              </option>
            ))}
            <option value="png">PNG</option>
            <option value="svg">{t("modeling.export.svgRender")}</option>
          </select>
        </Field>
        <p className="muted small">{t("modeling.export.byLibrary")}</p>
        {partial && chosen && !prepared && (
          <p className="muted small" role="note">
            {t("modeling.export.partial", {
              format: chosen.codec.title,
              nodes: partial.excludedNodeIds.length,
              edges: partial.excludedEdgeIds.length,
            })}
          </p>
        )}
        <Button disabled={busy} onClick={() => void prepare()}>
          {busy ? t("modeling.export.preparing") : t("modeling.export.action")}
        </Button>
      </details>
      {busy && <p role="status">{t("modeling.export.preparing")}</p>}
      {message && <p role="status">{message}</p>}
      {error != null &&
        (error instanceof ApiError ? (
          <ErrorNotice error={error} />
        ) : (
          <p role="alert">
            {t("modeling.export.failed", {
              reason:
                error instanceof Error
                  ? modelingText(locale, error).slice(0, 500)
                  : t("modeling.export.impossible"),
            })}
          </p>
        ))}
      {prepared && prepared.warnings.length > 0 && (
        <>
          <p>{t("modeling.export.adaptations")}</p>
          <ul>
            {prepared.warnings.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
          <Button disabled={busy} onClick={() => void downloadPrepared()}>
            {t("modeling.export.downloadAdapted")}
          </Button>
        </>
      )}
    </div>
  );
}
