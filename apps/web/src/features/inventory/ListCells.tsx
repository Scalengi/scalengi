import {
  Untranslated,
  filledTranslations,
  localizedItem,
  useContentLanguages,
} from "../../shared/content-languages.js";
import { useRef, useState } from "react";
import {
  inventoryObjectSchema,
  type InventoryObject,
} from "@scalengi/contracts";
import { ApiError, errorMessage, type ApiClient } from "../../shared/api.js";
import { localeNames, useI18n } from "../../shared/i18n/public.js";
import { formatDateValue, isWebAddress } from "./model/public.js";
import { editableInline, type ListField } from "./list-fields.js";

type Value = InventoryObject["values"][string];

/** The object comes from the inventory's OData source, or left it. */
export function SourceBadge({ item }: { item: InventoryObject }) {
  const { t } = useI18n();
  if (!item.source) return null;
  const missing = item.source.missing;
  return (
    <span
      className={`badge inventory-source-badge${missing ? " missing" : ""}`}
      title={t(
        missing ? "inventory.source.missingHint" : "inventory.source.badgeHint",
        { key: item.source.key },
      )}
    >
      {t(missing ? "inventory.source.missing" : "inventory.source.badge")}
    </span>
  );
}

/** A field the source writes cannot be changed on the objects it brings. */
export function sourceLocked(
  item: InventoryObject | undefined,
  locked: readonly string[],
  key: string,
) {
  return Boolean(item?.source) && locked.includes(key);
}

/** Display value of a cell: relation titles, localized numbers and dates, « — » when empty. */
export function CellValue({
  field,
  item,
  titles,
}: {
  field: ListField;
  item: InventoryObject;
  titles: Record<string, string>;
}) {
  const { t, locale } = useI18n();
  const { locale: language } = useContentLanguages();
  if (field.kind === "date") {
    const at = field.key === "createdAt" ? item.createdAt : item.updatedAt;
    return (
      <span className="cell-date">
        {new Date(at).toLocaleDateString(locale)}
      </span>
    );
  }
  const value: Value | undefined = localizedItem(item, language).values[
    field.key
  ];
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && !value.length)
  )
    return <span className="cell-empty">—</span>;
  if (field.kind === "boolean")
    return (
      <span className={`cell-flag ${value ? "on" : "off"}`}>
        {t(value ? "inventory.yes" : "inventory.no")}
      </span>
    );
  if (field.kind === "number" && typeof value === "number")
    return <span className="cell-number">{value.toLocaleString(locale)}</span>;
  if (field.options) {
    // A choice shows its option labels.
    const chosen = Array.isArray(value) ? value : [String(value)];
    const labels = field.options.filter((o) => chosen.includes(o.id));
    return labels.length ? (
      <span className="cell-chips">
        {labels.map((o) => (
          <span key={o.id} className="badge">
            {o.label}
          </span>
        ))}
      </span>
    ) : (
      <span className="cell-empty">—</span>
    );
  }
  if (field.type === "date" && typeof value === "string")
    return <span className="cell-date">{formatDateValue(value, locale)}</span>;
  if (field.type === "url" && typeof value === "string" && isWebAddress(value))
    return (
      <a
        className="cell-text cell-link"
        href={value}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        {value}
      </a>
    );
  if (field.kind === "relation") {
    const ids = Array.isArray(value) ? value : [String(value)];
    // Unavailable targets never reveal an identifier.
    const names = ids
      .map((id) => titles[id])
      .filter((n): n is string => Boolean(n));
    return names.length ? (
      <span className="cell-chips">
        {names.map((name, index) => (
          <span key={`${name}-${index}`} className="badge">
            {name}
          </span>
        ))}
      </span>
    ) : (
      <span className="cell-empty">—</span>
    );
  }
  return (
    <span className="cell-text">
      {String(value)}
      {inTranslation(field) && (
        <Untranslated of={item} field={field.key} text={value} />
      )}
    </span>
  );
}

const inTranslation = (field: ListField) =>
  field.type === "text" || field.type === "long_text";

/**
 * A text, number or boolean cell edited in place. The value is written on the stored
 * object (never on live values laid over it), with its version. A refused save keeps
 * the cell open with the draft and says why: a conflict reloads the
 * current value so the draft can be validated again; Escape cancels. A page read in a
 * translated language edits that translation, never the reference (ADR 0057).
 */
export function EditableCell({
  api,
  inventoryId,
  field,
  item,
  titles,
  onSaved,
  onConflict,
}: {
  api: ApiClient;
  inventoryId: string;
  field: ListField;
  item: InventoryObject;
  titles: Record<string, string>;
  onSaved: (item: InventoryObject) => void;
  onConflict: () => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const control = useRef<HTMLInputElement & HTMLSelectElement>(null);
  // After a conflict, the version the person has now seen: validating again saves
  // over it even before the reloaded list reaches this cell.
  const seen = useRef<number | null>(null);
  const content = useContentLanguages();
  const language = inTranslation(field) ? content.locale : null;
  const editable = editableInline(field);
  if (!editable) return <CellValue field={field} item={item} titles={titles} />;
  const start = () => {
    const value = language
      ? item.translations?.[language]?.[field.key]
      : item.values[field.key];
    setDraft(value === null || value === undefined ? "" : String(value));
    setFailure(null);
    seen.current = null;
    setEditing(true);
  };
  const cancel = () => {
    setFailure(null);
    setEditing(false);
  };
  const refused = (message: string) => {
    setFailure(message);
    // The control was disabled while saving and lost the focus.
    requestAnimationFrame(() => control.current?.focus());
  };
  const save = async (raw: string) => {
    const value: Value =
      raw === ""
        ? null
        : field.kind === "number"
          ? Number(raw)
          : field.kind === "boolean"
            ? raw === "true"
            : raw;
    if (field.kind === "number" && value !== null && !Number.isFinite(value))
      return;
    setBusy(true);
    setFailure(null);
    let stored: InventoryObject | null = null;
    try {
      stored = await api.request(
        `/api/v1/inventories/${inventoryId}/objects/${item.id}`,
        inventoryObjectSchema,
      );
      if (stored.version !== (seen.current ?? item.version))
        throw new ApiError("INVENTORY_VERSION_CONFLICT", 409);
      const saved = await api.request(
        `/api/v1/inventories/${inventoryId}/objects/${item.id}`,
        inventoryObjectSchema,
        {
          method: "PUT",
          body: {
            ...(language
              ? {
                  values: stored.values,
                  translations: filledTranslations({
                    ...stored.translations,
                    [language]: {
                      ...stored.translations?.[language],
                      [field.key]: raw,
                    },
                  }),
                }
              : { values: { ...stored.values, [field.key]: value } }),
            expectedVersion: stored.version,
          },
        },
      );
      onSaved({
        ...saved,
        values: language ? item.values : { ...item.values, [field.key]: value },
      });
      setEditing(false);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "INVENTORY_VERSION_CONFLICT"
      ) {
        if (stored) seen.current = stored.version;
        onConflict();
        refused(t("inventory.list.cellConflict"));
      } else refused(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  if (!editing)
    return (
      // Double-click edits in place; the keyboard path is the detail panel (Enter on the
      // row). No label here: the cell keeps its value as accessible name.
      <span
        className="cell-editable"
        title={t("inventory.list.editHint")}
        onDoubleClick={(e) => {
          e.stopPropagation();
          start();
        }}
      >
        <CellValue field={field} item={item} titles={titles} />
      </span>
    );
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  // Leaving the cell cancels, except after a refusal: the draft and its reason stay.
  const blur = () => {
    if (!busy && !failure) setEditing(false);
  };
  const error = failure && (
    <span role="alert" className="cell-error">
      {failure}
    </span>
  );
  const label = language
    ? t("content.field", {
        field: field.label,
        language: localeNames[language],
      })
    : field.label;
  const described = failure ? { "aria-invalid": true as const } : {};
  return field.kind === "boolean" ? (
    <span className="cell-editor">
      <select
        ref={control}
        autoFocus
        disabled={busy}
        aria-label={field.label}
        {...described}
        value={draft}
        onClick={stop}
        onKeyDown={(e) => {
          stop(e);
          if (e.key === "Escape") cancel();
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          void save(e.target.value);
        }}
        onBlur={blur}
      >
        <option value="">—</option>
        <option value="true">{t("inventory.yes")}</option>
        <option value="false">{t("inventory.no")}</option>
      </select>
      {error}
    </span>
  ) : (
    <span className="cell-editor">
      <input
        ref={control}
        autoFocus
        className="cell-input"
        disabled={busy}
        aria-label={label}
        placeholder={
          language ? String(item.values[field.key] ?? "") : undefined
        }
        {...described}
        type={field.kind === "number" ? "number" : "text"}
        value={draft}
        onClick={stop}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          stop(e);
          if (e.key === "Enter") void save(draft);
          if (e.key === "Escape") cancel();
        }}
        onBlur={blur}
      />
      {error}
    </span>
  );
}
