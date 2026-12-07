import { useInventoryObjectContributions } from "../../extensions/public.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  inventoriesSchema,
  inventoryObjectSchema,
  inventoryPageSchema,
  type InventoryObject,
  type InventoryDefinition,
} from "@scalengi/contracts";
import {
  formatDateValue,
  getItemTitle,
  groupAttributes,
  isEmptyValue,
  sameValues,
  type InventoryAttribute,
  type InventoryValue,
} from "./model/public.js";
import type { ApiClient } from "../../shared/api.js";
import { Button, ErrorNotice } from "../../shared/ui.js";
import {
  ChoiceField,
  DateField,
  FieldSection,
  FieldsProvider,
  NumberField,
  ObjectPickerField,
  SwitchField,
  TextField,
  UrlField,
  type FieldOption,
} from "../../shared/fields/public.js";
import { useMutation } from "../../shared/use-resource.js";
import { useSavableForm } from "../../shared/unsaved-changes.js";
import { X } from "lucide-react";
import { SourceBadge, sourceLocked } from "./ListCells.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ObjectOccurrences } from "./ObjectOccurrences.js";

type Values = Record<string, InventoryValue>;
/** Relation targets shown per object; more are kept but listed as "selected object". */
const TITLE_LIMIT = 50;

const ids = (value: InventoryValue | undefined): string[] =>
  Array.isArray(value)
    ? value
    : typeof value === "string" && value
      ? [value]
      : [];

/**
 * Titles of the relation targets an object holds, read from the existing object route.
 * An unreadable target keeps its id and shows as "selected object".
 */
function useRelationTitles(
  api: ApiClient,
  inventory: InventoryDefinition,
  values: Values,
): [Record<string, string>, (options: readonly FieldOption[]) => void] {
  const [titles, setTitles] = useState<Record<string, string>>({});
  const wanted = useMemo(
    () =>
      inventory.attributes.flatMap((a) =>
        a.type === "relation" && a.relationInventoryId
          ? ids(values[a.key]).map((objectId) => ({
              inventoryId: a.relationInventoryId!,
              objectId,
            }))
          : [],
      ),
    [inventory.attributes, values],
  );
  useEffect(() => {
    const missing = wanted
      .filter((w) => !(w.objectId in titles))
      .slice(0, TITLE_LIMIT);
    if (!missing.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      // The target types give each object its title attribute.
      const definitions = await api
        .request("/api/v1/inventories", inventoriesSchema, { signal })
        .then((r) => new Map(r.inventories.map((d) => [d.id, d])))
        .catch(() => new Map<string, InventoryDefinition>());
      const results = await Promise.allSettled(
        missing.map((w) =>
          api.request(
            `/api/v1/inventories/${w.inventoryId}/objects/${w.objectId}`,
            inventoryObjectSchema,
            { signal },
          ),
        ),
      );
      if (signal.aborted) return;
      setTitles((current) => {
        const next = { ...current };
        results.forEach((result, index) => {
          const { objectId, inventoryId } = missing[index]!;
          const definition = definitions.get(inventoryId);
          // Unreadable targets never reveal anything: they stay "selected object".
          next[objectId] =
            result.status === "fulfilled" && definition
              ? getItemTitle(result.value, definition)
              : "";
        });
        return next;
      });
    })();
    return () => controller.abort();
    // Titles of objects already resolved are never fetched again.
  }, [api, wanted]);
  const remember = useCallback(
    (options: readonly FieldOption[]) =>
      setTitles((current) => {
        const next = { ...current };
        for (const option of options) next[option.id] = option.label;
        return next;
      }),
    [],
  );
  return [titles, remember];
}

/** Read-only value of one attribute, typed: dates, links, choices, yes/no. */
function ValueView({
  attribute,
  value,
  titles,
}: {
  attribute: InventoryAttribute;
  value: InventoryValue | undefined;
  titles: Record<string, string>;
}) {
  const { t, locale } = useI18n();
  const titleOf = (id: string) =>
    id in titles
      ? titles[id] || t("inventory.selected")
      : t("inventory.fields.resolving");
  if (isEmptyValue(value))
    return (
      <span className="object-value-empty">{t("inventory.fields.empty")}</span>
    );
  switch (attribute.type) {
    case "boolean":
      return <>{t(value ? "inventory.yes" : "inventory.no")}</>;
    case "number":
      return (
        <>
          {typeof value === "number"
            ? value.toLocaleString(locale)
            : String(value)}
        </>
      );
    case "date":
      return <>{formatDateValue(String(value), locale)}</>;
    case "url":
      return /^https?:\/\//i.test(String(value)) ? (
        <a href={String(value)} target="_blank" rel="noopener noreferrer">
          {String(value)}
        </a>
      ) : (
        <>{String(value)}</>
      );
    case "choice":
    case "relation": {
      const labels =
        attribute.type === "choice"
          ? (attribute.options ?? [])
              .filter((o) => ids(value).includes(o.id))
              .map((o) => o.label)
          : ids(value).map((id) => titleOf(id));
      return (
        <span className="object-value-chips">
          {labels.map((label, index) => (
            <span key={index} className="object-value-chip">
              {label}
            </span>
          ))}
        </span>
      );
    }
    default:
      return <span className="object-value-text">{String(value)}</span>;
  }
}

export function ObjectForm({
  api,
  inventory,
  item,
  canEdit,
  locked = [],
  onSaved,
  onIndicatorsChanged,
  onCancel,
  onDirtyChange,
}: {
  api: ApiClient;
  inventory: InventoryDefinition;
  item?: InventoryObject | undefined;
  canEdit: boolean;
  /** Attributes the OData source writes, read-only on its objects. */
  locked?: readonly string[];
  onSaved: () => void;
  onIndicatorsChanged?: () => void;
  onCancel: () => void;
  /**
   * Told whenever the object gains or loses unsaved changes, so that a host
   * can warn before leaving. A new object counts as unsaved once a value is entered.
   */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [initial] = useState<Values>(() => structuredClone(item?.values ?? {}));
  const [values, setValues] = useState<Values>(() => structuredClone(initial));
  const [key] = useState(() => item?.id ?? crypto.randomUUID());
  const { t } = useI18n();
  const contributions = useInventoryObjectContributions({
    api,
    inventoryId: inventory.id,
    objectId: key,
    exists: Boolean(item),
    attributes: inventory.attributes,
    canEdit,
    onChanged: () => onIndicatorsChanged?.(),
  });
  const mutation = useMutation(onSaved);
  const dirty = !sameValues(values, initial);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // Leaving with changes asks « Voulez-vous enregistrer… ? ».
  const formRef = useRef<HTMLFormElement>(null);
  useSavableForm({
    form: formRef,
    busy: mutation.busy,
    error: mutation.error,
    dirty: canEdit && dirty,
    discard: () => setValues(structuredClone(initial)),
  });
  // Leaving the form never leaves a stale "unsaved" state behind.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const [titles, rememberTitles] = useRelationTitles(api, inventory, values);
  // Not yet read: a neutral placeholder; unreadable: "selected object", never an id.
  const titleOf = (id: string) =>
    id in titles
      ? titles[id] || t("inventory.selected")
      : t("inventory.fields.resolving");
  const searchers = useMemo(() => {
    const map = new Map<
      string,
      (text: string, signal: AbortSignal) => Promise<FieldOption[]>
    >();
    for (const a of inventory.attributes) {
      if (a.type !== "relation" || !a.relationInventoryId) continue;
      const target = a.relationInventoryId;
      map.set(a.key, async (text, signal) => {
        const page = await api.request(
          `/api/v1/inventories/${target}/objects?${new URLSearchParams({
            search: text,
            page: "1",
            limit: "20",
          }).toString()}`,
          inventoryPageSchema,
          { signal },
        );
        return page.items
          .filter((o) => o.id !== key)
          .map((o) => ({ id: o.id, label: getItemTitle(o, page.inventory) }));
      });
    }
    return map;
  }, [api, inventory.attributes, key]);
  const showBar = canEdit && (dirty || !item);
  const field = (a: InventoryAttribute): ReactNode => {
    const value = values[a.key];
    const change = (v: InventoryValue) =>
      setValues((current) => ({ ...current, [a.key]: v }));
    const provided = contributions
      .map((c) => c.attribute?.(a.id, a.label))
      .find(Boolean);
    if (provided)
      return (
        <div className="field" key={a.id}>
          {provided}
        </div>
      );
    const fromSource = sourceLocked(item, locked, a.key);
    const readOnly = !canEdit || fromSource;
    const hint = fromSource ? t("inventory.source.badge") : undefined;
    if (!canEdit)
      return (
        <div className="object-value" key={a.id}>
          <span className="object-value-label">
            {a.label + (fromSource ? ` · ${t("inventory.source.badge")}` : "")}
          </span>
          <ValueView attribute={a} value={value} titles={titles} />
        </div>
      );
    const common = {
      label: a.label,
      required: a.required,
      readOnly,
      hint,
    };
    switch (a.type) {
      case "boolean":
        return (
          <SwitchField
            key={a.id}
            label={a.label}
            readOnly={readOnly}
            hint={hint}
            value={typeof value === "boolean" ? value : null}
            onChange={change}
            stateLabels={{
              yes: t("inventory.yes"),
              no: t("inventory.no"),
              unset: t("inventory.unset"),
            }}
          />
        );
      case "number":
        return (
          <NumberField
            key={a.id}
            {...common}
            value={typeof value === "number" ? value : null}
            onChange={change}
          />
        );
      case "date":
        return (
          <DateField
            key={a.id}
            {...common}
            value={typeof value === "string" && value ? value : null}
            onChange={change}
            pickLabel={t("inventory.fields.pickDate")}
            clearLabel={t("inventory.fields.clearDate")}
          />
        );
      case "url":
        return (
          <UrlField
            key={a.id}
            {...common}
            value={typeof value === "string" ? value : ""}
            onChange={change}
            invalidMessage={t("inventory.fields.invalidUrl")}
            openLabel={t("inventory.fields.openLink")}
          />
        );
      case "choice": {
        const multiple = a.choiceCardinality === "multiple";
        return (
          <ChoiceField
            key={a.id}
            {...common}
            options={a.options ?? []}
            multiple={multiple}
            value={ids(value)}
            onChange={(next) => change(multiple ? next : (next[0] ?? null))}
            placeholder={t(
              multiple
                ? "inventory.fields.chooseSeveral"
                : "inventory.fields.choose",
            )}
            noneLabel={t("inventory.fields.none")}
          />
        );
      }
      case "relation": {
        const multiple = a.relationCardinality === "multiple";
        const search = searchers.get(a.key);
        return (
          <ObjectPickerField
            key={a.id}
            {...common}
            multiple={multiple}
            value={ids(value).map((id) => ({
              id,
              label: titleOf(id),
            }))}
            onChange={(next) => {
              rememberTitles(next);
              const picked = next.map((o) => o.id);
              change(multiple ? picked : (picked[0] ?? null));
            }}
            search={search ?? (() => Promise.resolve([]))}
            texts={{
              search: t("inventory.fields.searchObjects"),
              noMatch: t("inventory.fields.noMatch"),
              remove: (name) => t("inventory.fields.remove", { name }),
              failed: t("inventory.fields.searchFailed"),
            }}
          />
        );
      }
      default:
        return (
          <TextField
            key={a.id}
            {...common}
            multiline={a.type === "long_text"}
            value={typeof value === "string" ? value : ""}
            onChange={change}
          />
        );
    }
  };
  const sections = groupAttributes(inventory);
  const grouped = sections.some((s) => s.id !== null);
  return (
    <section
      className="inventory-detail object-form"
      data-dirty={dirty ? "" : undefined}
    >
      <header className="object-form-heading">
        <h2>
          {item ? getItemTitle(item, inventory) : t("inventory.create")}
          {item && <SourceBadge item={item} />}
        </h2>
        <Button
          className="ghost icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onCancel}
        >
          <X size={15} aria-hidden="true" />
        </Button>
      </header>
      {item && (
        <ObjectOccurrences
          api={api}
          inventoryId={inventory.id}
          objectId={item.id}
        />
      )}
      <FieldsProvider>
        <form
          ref={formRef}
          noValidate={false}
          onSubmit={(e) => {
            e.preventDefault();
            if (!canEdit) return;
            void mutation.run(() =>
              api.request(
                `/api/v1/inventories/${inventory.id}/objects/${key}`,
                inventoryObjectSchema,
                {
                  method: "PUT",
                  body: { values, expectedVersion: item?.version ?? null },
                },
              ),
            );
          }}
        >
          <fieldset disabled={mutation.busy}>
            {grouped
              ? sections.map((section) => (
                  <FieldSection
                    key={section.id ?? "default"}
                    title={
                      section.label ?? t("inventory.fields.otherAttributes")
                    }
                    count={section.attributes.length}
                  >
                    {section.attributes.map(field)}
                  </FieldSection>
                ))
              : inventory.attributes.map(field)}
            {mutation.error != null && <ErrorNotice error={mutation.error} />}
            {showBar && (
              <div
                className="object-save-bar"
                role="group"
                aria-label={t("inventory.fields.unsaved")}
              >
                <span className="object-save-state">
                  {dirty ? t("inventory.fields.unsaved") : null}
                </span>
                <Button
                  disabled={mutation.busy}
                  onClick={() =>
                    item ? setValues(structuredClone(initial)) : onCancel()
                  }
                >
                  {t("inventory.fields.discard")}
                </Button>
                <Button
                  type="submit"
                  className="primary"
                  disabled={mutation.busy}
                >
                  {mutation.busy ? t("common.saving") : t("common.save")}
                </Button>
              </div>
            )}
          </fieldset>
        </form>
      </FieldsProvider>
      {contributions.map((c) => c.section)}
      {!canEdit && (
        <p className="muted">
          {t(inventory.fed ? "inventory.source.fedHint" : "inventory.readOnly")}
        </p>
      )}
    </section>
  );
}
