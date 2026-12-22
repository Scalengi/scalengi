import {
  createTransaction,
  placeDocument,
  type DiagramDocument,
  type DiagramSession,
  type PlacementMode,
} from "@scalengi/modeling/core";
import { useState } from "react";
import { Button, Field, FilePicker } from "../../shared/ui.js";
import { useI18n } from "../../shared/i18n/public.js";
import { modelingText, modelingTexts } from "./diagnostics.js";
import { codecs, detectCodec } from "./formats.js";
import { registry } from "./registry.js";

const MAX_FILE_BYTES = 5_000_000;

/**
 * Brings a file into the open canvas, in any format the package reads. The
 * change goes through the collaborative session like any other edit.
 */
export function CanvasImport({
  session,
  onImported,
}: {
  session: DiagramSession;
  /** Called with the canvas after import, to frame what arrived. */
  onImported: () => void;
}) {
  const { t, locale } = useI18n();
  const readable = codecs.filter((codec) => codec.decode);
  const [format, setFormat] = useState(""),
    [file, setFile] = useState<File | null>(null),
    [mode, setMode] = useState<PlacementMode>("beside"),
    [busy, setBusy] = useState(false),
    [accepted, setAccepted] = useState(false),
    [message, setMessage] = useState(""),
    [reason, setReason] = useState("");
  const [preview, setPreview] = useState<{
    document: DiagramDocument;
    warnings: string[];
  } | null>(null);
  const empty = session.getSnapshot().document.nodes.length === 0;

  async function read(chosen: File, formatId: string) {
    setPreview(null);
    setAccepted(false);
    setMessage("");
    setReason("");
    setBusy(true);
    try {
      if (chosen.size > MAX_FILE_BYTES)
        throw new Error(t("modeling.canvasImport.tooLarge"));
      const source = await chosen.text();
      const codec =
        readable.find((c) => c.id === formatId) ??
        detectCodec(source, chosen.name);
      if (!codec) throw new Error(t("modeling.canvasImport.unknownFormat"));
      setFormat(codec.id);
      const result = await codec.decode!(source, registry);
      if (!result.value.nodes.length)
        throw new Error(t("modeling.canvasImport.nothing"));
      setPreview({
        document: result.value,
        warnings: modelingTexts(locale, result.warnings),
      });
    } catch (error) {
      setMessage(t("modeling.canvasImport.unreadable"));
      // The codec names what it could not read (element, attribute, limit).
      if (error instanceof Error)
        setReason(modelingText(locale, error).slice(0, 300));
    } finally {
      setBusy(false);
    }
  }

  function apply() {
    if (!preview) return;
    setMessage("");
    setReason("");
    try {
      const state = session.getSnapshot();
      const next = placeDocument(
        state.document,
        preview.document,
        registry,
        empty ? "replace" : mode,
      );
      const transaction = createTransaction(state.document, next, {
        id: crypto.randomUUID(),
        baseRevision: state.revision,
      });
      if (transaction) session.submit(transaction);
      onImported();
    } catch (error) {
      setMessage(t("modeling.canvasImport.failed"));
      if (error instanceof Error)
        setReason(modelingText(locale, error).slice(0, 300));
    }
  }

  return (
    <div className="canvas-import">
      <Field label={t("modeling.canvasImport.file")}>
        <FilePicker
          label={t("modeling.canvasImport.file")}
          disabled={busy}
          accept={[...new Set(readable.flatMap((c) => c.extensions))]
            .map((e) => `.${e}`)
            .join(",")}
          onFile={(chosen) => {
            setFile(chosen);
            setFormat("");
            void read(chosen, "");
          }}
        />
      </Field>
      {file && (
        <Field label={t("modeling.canvasImport.format")}>
          <select
            disabled={busy}
            value={format}
            onChange={(e) => {
              setFormat(e.target.value);
              void read(file, e.target.value);
            }}
          >
            {!format && <option value="" />}
            {readable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </Field>
      )}
      {message && (
        <div role="alert">
          <p>{message}</p>
          {reason && (
            <p className="muted small">
              {t("modeling.import.reason", { reason })}
            </p>
          )}
        </div>
      )}
      {preview && (
        <>
          <p>
            {t("modeling.import.counts", {
              nodes: preview.document.nodes.length,
              edges: preview.document.edges.length,
            })}
          </p>
          {!empty && (
            <fieldset className="canvas-import-mode">
              <legend>{t("modeling.canvasImport.placement")}</legend>
              <label>
                <input
                  type="radio"
                  name="canvas-import-mode"
                  checked={mode === "beside"}
                  onChange={() => setMode("beside")}
                />{" "}
                {t("modeling.canvasImport.beside")}
              </label>
              <label>
                <input
                  type="radio"
                  name="canvas-import-mode"
                  checked={mode === "replace"}
                  onChange={() => setMode("replace")}
                />{" "}
                {t("modeling.canvasImport.replace")}
              </label>
              {mode === "replace" && (
                <p className="muted small">
                  {t("modeling.canvasImport.replaceNote")}
                </p>
              )}
            </fieldset>
          )}
          {preview.warnings.length > 0 && (
            <>
              <p>{t("modeling.import.adaptations")}</p>
              <ul>
                {preview.warnings.map((warning, i) => (
                  <li key={i}>{warning}</li>
                ))}
              </ul>
              <label>
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />{" "}
                {t("modeling.import.accept")}
              </label>
            </>
          )}
          <Button
            className="primary"
            disabled={busy || (preview.warnings.length > 0 && !accepted)}
            onClick={apply}
          >
            {empty || mode === "beside"
              ? t("modeling.canvasImport.add")
              : t("modeling.canvasImport.replaceAction")}
          </Button>
        </>
      )}
    </div>
  );
}
