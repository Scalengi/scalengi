import type { DiagramDocument } from "@scalengi/modeling/core";
import { idResponseSchema, okSchema } from "@scalengi/contracts";
import { useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice, Field, FilePicker } from "../../shared/ui.js";
import { codecs } from "./formats.js";
import { registry } from "./registry.js";
import { useI18n } from "../../shared/i18n/public.js";
import { modelingText, modelingTexts } from "./diagnostics.js";
/**
 * One diagram read from a file. Shown in place, inside the diagram creation
 * of the catalog page, which gives the title and the way back.
 * With `entry`, the file becomes the diagram of that catalogue entry, which
 * keeps its name, place and children. With `parentId`, the new diagram is created
 * under that entry (a sub-diagram).
 */
export function ImportProcess({
  api,
  catalogId,
  entry,
  parentId,
  categories,
  onClose,
  onSaved,
}: {
  api: ApiClient;
  catalogId: string;
  entry?: { id: string; returnTo: string } | undefined;
  parentId?: string | undefined;
  /**
   * Categories a first-level import may land in; "" (no
   * category) is offered only when listed.
   */
  categories?: readonly { id: string; name: string }[] | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [format, setFormat] = useState("json"),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [categoryId, setCategoryId] = useState(categories?.[0]?.id ?? "");
  const { t, locale } = useI18n();
  const [preview, setPreview] = useState<{
    document: DiagramDocument;
    warnings: string[];
    requestId: string;
  } | null>(null);
  const [message, setMessage] = useState(""),
    [reason, setReason] = useState(""),
    [error, setError] = useState<unknown>(null),
    [accepted, setAccepted] = useState(false);
  const codec = codecs.find((codec) => codec.id === format)!;
  async function read(file: File) {
    setPreview(null);
    setAccepted(false);
    setMessage("");
    setReason("");
    setError(null);
    setBusy(true);
    try {
      if (file.size > 5_000_000)
        throw new Error("Le fichier dépasse la limite de 5 Mo.");
      const result = await codec.decode!(await file.text(), registry);
      setPreview({
        document: result.value,
        warnings: modelingTexts(locale, result.warnings),
        requestId: crypto.randomUUID(),
      });
      setName((result.value.title || file.name).slice(0, 120));
    } catch (error) {
      setMessage(t("modeling.import.unreadable"));
      // The codec names what it could not read (element, attribute, limit).
      if (error instanceof Error)
        setReason(modelingText(locale, error).slice(0, 300));
    } finally {
      setBusy(false);
    }
  }
  function submit() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const request = entry
      ? api
          .request(`/api/v1/processes/${entry.id}/diagram/import`, okSchema, {
            method: "POST",
            body: { document: preview.document },
          })
          .then(() => ({ id: entry.id, returnTo: entry.returnTo }))
      : api
          .request(
            `/api/v1/catalogs/${catalogId}/processes/import`,
            idResponseSchema,
            {
              method: "POST",
              body: {
                requestId: preview.requestId,
                name,
                document: preview.document,
                ...(parentId ? { parentId } : {}),
                ...(!parentId && categoryId ? { categoryId } : {}),
              },
            },
          )
          .then((result) => ({
            id: result.id,
            returnTo: `#processes?catalogId=${catalogId}`,
          }));
    void request
      .then((result) => {
        onSaved();
        location.hash = `#modeling/${result.id}?returnTo=${encodeURIComponent(result.returnTo)}&mode=edit`;
      })
      .catch(setError)
      .finally(() => setBusy(false));
  }
  return (
    <div className="import-process">
      <p className="muted">{t("modeling.import.description")}</p>
      <Field label={t("modeling.import.format")}>
        <select
          disabled={busy}
          value={format}
          onChange={(e) => {
            setFormat(e.target.value);
            setPreview(null);
            setMessage("");
            setReason("");
            setAccepted(false);
          }}
        >
          {codecs
            .filter((c) => c.decode)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
        </select>
      </Field>
      <Field label={t("modeling.import.file")}>
        <FilePicker
          key={format}
          label={t("modeling.import.file")}
          disabled={busy}
          accept={codec.extensions.map((e) => `.${e}`).join(",")}
          onFile={(file) => void read(file)}
        />
      </Field>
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
      {error != null && <ErrorNotice error={error} />}
      {preview && (
        <>
          {!entry && (
            <Field label={t("modeling.import.name")}>
              <input
                required
                maxLength={120}
                value={name}
                disabled={busy}
                onChange={(e) => {
                  setName(e.target.value);
                  setPreview({ ...preview, requestId: crypto.randomUUID() });
                }}
              />
            </Field>
          )}
          {!entry && !parentId && categories && categories.length > 0 && (
            <Field label={t("catalog.process.category")}>
              <select
                value={categoryId}
                disabled={busy}
                onChange={(e) => {
                  setCategoryId(e.target.value);
                  setPreview({ ...preview, requestId: crypto.randomUUID() });
                }}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || t("catalog.process.noCategory")}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <p>
            {t("modeling.import.counts", {
              nodes: preview.document.nodes.length,
              edges: preview.document.edges.length,
            })}
          </p>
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
        </>
      )}
      <div className="form-actions">
        <Button disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        {preview && (
          <Button
            className="primary"
            disabled={
              busy ||
              (!entry && !name.trim()) ||
              (preview.warnings.length > 0 && !accepted)
            }
            onClick={submit}
          >
            {busy ? t("modeling.import.busy") : t("modeling.import.create")}
          </Button>
        )}
      </div>
    </div>
  );
}
