import { localizedItem } from "../../shared/content-languages.js";
import { useRef, useState } from "react";
import { Download, PencilLine, Trash2, X } from "lucide-react";
import {
  inventoryBulkResultSchema,
  type InventoryObject,
  type Locale,
} from "@scalengi/contracts";
import { AnchoredPopover } from "../../shared/AnchoredPopover.js";
import type { ApiClient } from "../../shared/api.js";
import { Button, Confirm, ErrorNotice, Field } from "../../shared/ui.js";
import { useMutation } from "../../shared/use-resource.js";
import { useI18n } from "../../shared/i18n/public.js";
import { editableInline, type ListField } from "./list-fields.js";
import { spreadsheetCell } from "../../shared/csv.js";

/** Actions on the selected objects, all or nothing on the server. */
export function BulkBar({
  api,
  inventoryId,
  fields,
  selected,
  canEdit,
  onExport,
  onClear,
  onDone,
}: {
  api: ApiClient;
  inventoryId: string;
  fields: ListField[];
  selected: InventoryObject[];
  canEdit: boolean;
  onExport: () => void;
  onClear: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLButtonElement>(null);
  const [setting, setSetting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const mutation = useMutation(() => {
    setSetting(false);
    setDeleting(false);
    onDone();
  });
  const items = selected.map((item) => ({
    id: item.id,
    expectedVersion: item.version,
  }));
  const run = (body: object) =>
    void mutation.run(() =>
      api.request(
        `/api/v1/inventories/${inventoryId}/objects/bulk`,
        inventoryBulkResultSchema,
        {
          method: "POST",
          body: { items, ...body },
        },
      ),
    );
  const editable = fields.filter(editableInline);
  return (
    <div
      className="bulk-bar"
      role="region"
      aria-label={t("inventory.list.selection")}
    >
      <strong>
        {t("inventory.list.selected", { count: selected.length })}
      </strong>
      {canEdit && editable.length > 0 && (
        <button
          type="button"
          ref={anchor}
          aria-expanded={setting}
          disabled={selected.length > 100}
          onClick={() => setSetting(true)}
        >
          <PencilLine size={16} />
          {t("inventory.list.setField")}
        </button>
      )}
      <Button onClick={onExport}>
        <Download size={16} />
        {t("inventory.list.export")}
      </Button>
      {canEdit && (
        <Button
          className="danger"
          disabled={selected.length > 100}
          onClick={() => setDeleting(true)}
        >
          <Trash2 size={16} />
          {t("inventory.list.deleteSelected")}
        </Button>
      )}
      <Button
        className="ghost"
        aria-label={t("inventory.list.clearSelection")}
        onClick={onClear}
      >
        <X size={16} />
      </Button>
      {selected.length > 100 && <small>{t("inventory.list.bulkLimit")}</small>}
      {mutation.error !== null && mutation.error !== undefined && !deleting && (
        <ErrorNotice error={mutation.error} />
      )}
      {setting && (
        <AnchoredPopover
          anchor={anchor}
          title={t("inventory.list.setField")}
          side="bottom-start"
          width={320}
          onClose={() => setSetting(false)}
        >
          <SetField
            fields={editable}
            busy={mutation.busy}
            onApply={(key, value) => run({ set: { [key]: value } })}
          />
        </AnchoredPopover>
      )}
      {deleting && (
        <Confirm
          title={t("inventory.list.bulkDeleteTitle", {
            count: selected.length,
          })}
          description={t("inventory.list.bulkDeleteDescription")}
          busy={mutation.busy}
          error={mutation.error}
          onClose={() => setDeleting(false)}
          onConfirm={() => run({ delete: true })}
        />
      )}
    </div>
  );
}

function SetField({
  fields,
  busy,
  onApply,
}: {
  fields: ListField[];
  busy: boolean;
  onApply: (key: string, value: string | number | boolean | null) => void;
}) {
  const { t } = useI18n();
  const [key, setKey] = useState(fields[0]!.key);
  const [value, setValue] = useState("");
  const field = fields.find((f) => f.key === key)!;
  const parsed =
    value === ""
      ? null
      : field.kind === "number"
        ? Number(value)
        : field.kind === "boolean"
          ? value === "true"
          : value;
  const valid = !(
    field.kind === "number" &&
    parsed !== null &&
    !Number.isFinite(parsed)
  );
  return (
    <form
      className="filter-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onApply(key, parsed);
      }}
    >
      <Field label={t("inventory.list.field")}>
        <select
          value={key}
          data-autofocus
          onChange={(e) => {
            setKey(e.target.value);
            setValue("");
          }}
        >
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t("inventory.list.value")}>
        {field.kind === "boolean" ? (
          <select value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="">—</option>
            <option value="true">{t("inventory.yes")}</option>
            <option value="false">{t("inventory.no")}</option>
          </select>
        ) : (
          <input
            type={field.kind === "number" ? "number" : "text"}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
      <Button type="submit" className="primary" disabled={busy || !valid}>
        {t("inventory.list.apply")}
      </Button>
    </form>
  );
}

/** Semicolon CSV with a BOM, as spreadsheet tools open it in French locales. */
export function downloadCsv(
  filename: string,
  fields: ListField[],
  rows: InventoryObject[],
  titles: Record<string, string>,
  /** The translated language of the page (ADR 0057): the file says what the list shows. */
  language: Locale | null,
) {
  const cell = (field: ListField, item: InventoryObject) => {
    if (field.kind === "date")
      return field.key === "createdAt" ? item.createdAt : item.updatedAt;
    const value = item.values[field.key];
    if (value === null || value === undefined) return "";
    if (field.kind === "relation")
      // A choice shows its option labels, a relation the names of its targets.
      return (Array.isArray(value) ? value : [String(value)])
        .map(
          (id) =>
            (field.options
              ? field.options.find((option) => option.id === id)?.label
              : titles[id]) ?? "",
        )
        .filter(Boolean)
        .join(", ");
    return typeof value === "number" || typeof value === "boolean"
      ? value
      : String(value);
  };
  const lines = [
    fields.map((f) => spreadsheetCell(f.label)).join(";"),
    ...rows
      .map((row) => localizedItem(row, language))
      .map((item) =>
        fields.map((f) => spreadsheetCell(cell(f, item))).join(";"),
      ),
  ];
  const url = URL.createObjectURL(
    new Blob(["﻿" + lines.join("\n")], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
