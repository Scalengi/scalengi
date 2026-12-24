import {
  TranslationsSection,
  Untranslated,
  filledTranslations,
  localizedItem,
  sameTranslations,
  translatable,
  useContentLanguages,
  type Translations,
} from "../../shared/content-languages.js";
import { useInventoryObjectContributions } from "../../extensions/public.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  inventoryLinksSchema,
  inventoryObjectSchema,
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
  SwitchField,
  TextField,
  UrlField,
} from "../../shared/fields/public.js";
import { useMutation } from "../../shared/use-resource.js";
import { useSavableForm } from "../../shared/unsaved-changes.js";
import { X } from "lucide-react";
import { SourceBadge, sourceLocked } from "./ListCells.js";
import { useI18n } from "../../shared/i18n/public.js";
import { ObjectOccurrences } from "./ObjectOccurrences.js";
import { ObjectRelations, useObjectLinks } from "./ObjectRelations.js";
import { groupKey, linkChanges, type LinkedObject } from "./model/relations.js";

/** As the contract bounds one translated text. */
const TRANSLATION_LIMIT = 20000;

type Values = Record<string, InventoryValue>;

const ids = (value: InventoryValue | undefined): string[] =>
  Array.isArray(value)
    ? value
    : typeof value === "string" && value
      ? [value]
      : [];

/** Read-only value of one attribute, typed: dates, links, choices, yes/no. */
function ValueView({
  attribute,
  value,
}: {
  attribute: InventoryAttribute;
  value: InventoryValue | undefined;
}) {
  const { t, locale } = useI18n();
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
    case "choice": {
      const labels = (attribute.options ?? [])
        .filter((o) => ids(value).includes(o.id))
        .map((o) => o.label);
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
  const content = useContentLanguages();
  const [translations, setTranslations] = useState<Translations | undefined>(
    item?.translations,
  );
  const translated = inventory.attributes.filter(translatable).map((a) => ({
    key: a.key,
    label: a.label,
    multiline: a.type === "long_text",
    maxLength: TRANSLATION_LIMIT,
    source: typeof values[a.key] === "string" ? String(values[a.key]) : "",
  }));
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
  // Links are chosen per relation and direction, then saved with the attributes.
  const links = useObjectLinks(api, inventory.id, item?.id ?? null);
  const [linked, setLinked] = useState<Record<string, LinkedObject[]>>({});
  const changes = linkChanges(
    links.state.status === "ready" ? links.state.data : [],
    linked,
  );
  const linksChanged = changes.add.length + changes.remove.length > 0;
  const dirty =
    !sameValues(values, initial) ||
    linksChanged ||
    !sameTranslations(translations, item?.translations);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const discard = () => {
    setValues(structuredClone(initial));
    setLinked({});
    setTranslations(item?.translations);
  };
  // Leaving with changes asks « Voulez-vous enregistrer… ? ».
  const formRef = useRef<HTMLFormElement>(null);
  useSavableForm({
    form: formRef,
    busy: mutation.busy,
    error: mutation.error,
    dirty,
    discard,
  });
  // Leaving the form never leaves a stale "unsaved" state behind.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const showBar = dirty || (canEdit && !item);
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
          <div>
            {" "}
            <ValueView
              attribute={a}
              value={
                item && translatable(a)
                  ? localizedItem(item, content.locale).values[a.key]
                  : value
              }
            />
            {item && translatable(a) && (
              <Untranslated of={item} field={a.key} text={value} />
            )}
          </div>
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
  const sections = groupAttributes(
    inventory,
    inventory.attributes.filter((a) => a.type !== "relation"),
  );
  const grouped = sections.some((s) => s.id !== null);
  return (
    <section
      className="inventory-detail object-form"
      data-dirty={dirty ? "" : undefined}
    >
      <header className="object-form-heading">
        <h2>
          {item
            ? getItemTitle(localizedItem(item, content.locale), inventory)
            : t("inventory.create")}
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
            const path = `/api/v1/inventories/${inventory.id}/objects/${key}`;
            void mutation.run(async () => {
              // The object may be read-only while its links are not: another inventory
              // holds them, or a feed brings the object.
              if (canEdit)
                await api.request(path, inventoryObjectSchema, {
                  method: "PUT",
                  body: {
                    values,
                    ...(content.enabled
                      ? { translations: filledTranslations(translations) }
                      : {}),
                    ...(linksChanged ? { links: changes } : {}),
                    expectedVersion: item?.version ?? null,
                  },
                });
              else if (linksChanged)
                await api.request(`${path}/links`, inventoryLinksSchema, {
                  method: "POST",
                  body: changes,
                });
            });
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
              : sections.flatMap((s) => s.attributes).map(field)}
            {canEdit && (
              <TranslationsSection
                fields={translated}
                value={translations}
                onChange={setTranslations}
              />
            )}
            <ObjectRelations
              api={api}
              objectId={key}
              resource={links}
              draft={linked}
              onChange={(group, next) =>
                setLinked((current) => ({
                  ...current,
                  [groupKey(group)]: next,
                }))
              }
            />
            {showBar && (
              <div
                className="object-save-bar"
                role="group"
                aria-label={t("inventory.fields.unsaved")}
              >
                {/* Next to the button, in view: the record is longer than the screen. */}
                {mutation.error != null && (
                  <ErrorNotice error={mutation.error} />
                )}
                <span className="object-save-state">
                  {dirty ? t("inventory.fields.unsaved") : null}
                </span>
                <Button
                  disabled={mutation.busy}
                  onClick={() => (item ? discard() : onCancel())}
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
