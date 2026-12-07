import {
  inventoriesSchema,
  inventoryObjectSchema,
  type InventoryDefinition,
  type InventoryObject,
} from "@scalengi/contracts";
import { ArrowLeft, Boxes, ExternalLink, Eye, Lock } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { ApiError, type ApiClient } from "../../shared/api.js";
import { useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useOrganizationModules } from "../../shared/modules.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import {
  choiceLabels,
  formatDateValue,
  getItemTitle,
  groupAttributes,
  isWebAddress,
} from "../inventory/model/public.js";
import { FieldSection } from "../../shared/fields/public.js";

/** An inventory object opened from a diagram element. */
export type InventoryObjectTarget = {
  inventoryId: string;
  objectId: string;
  /** Name known before loading (the link label), shown while the object loads. */
  label?: string;
};
type Attribute = InventoryDefinition["attributes"][number];
/** Relation targets resolved per object; more are counted, never fetched. */
const RELATION_LIMIT = 25;

/**
 * Element properties with a stack of inventory objects over them: opening a linked
 * object shows its read-only properties in the same panel, a relation opens the next
 * one, and the back button returns to the previous object, then to the element.
 * Remount it (key) when the element changes so the stack starts empty.
 */
export function InventoryObjectStack({
  api,
  elementLabel,
  initial,
  children,
}: {
  api: ApiClient;
  elementLabel: string;
  /** Opened from a canvas badge, the object shows first. */
  initial?: InventoryObjectTarget | undefined;
  children: (open: (target: InventoryObjectTarget) => void) => ReactNode;
}) {
  const [stack, setStack] = useState<readonly InventoryObjectTarget[]>(
    initial ? [initial] : [],
  );
  const open = useCallback(
    (target: InventoryObjectTarget) =>
      setStack((current) => [...current, target].slice(-20)),
    [],
  );
  const top = stack.at(-1);
  if (!top) return <>{children(open)}</>;
  const previous = stack.at(-2);
  return (
    <InventoryObjectProperties
      key={`${stack.length}:${top.objectId}`}
      api={api}
      target={top}
      backLabel={previous ? (previous.label ?? "") : elementLabel}
      onBack={() => setStack((current) => current.slice(0, -1))}
      onOpen={open}
    />
  );
}

export type LoadedInventoryObject =
  | { status: "denied" }
  | {
      status: "ready";
      inventory: InventoryDefinition;
      item: InventoryObject;
      /** Readable relation targets per attribute key. */
      relations: Record<string, RelationTarget[]>;
      /** Relation targets left out: unreadable or beyond the limit. */
      hidden: number;
    };
type RelationTarget = { inventoryId: string; objectId: string; title: string };

const denied = (failure: unknown) =>
  failure instanceof ApiError && [401, 403, 404].includes(failure.status);

const isEmpty = (value: InventoryObject["values"][string] | undefined) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && !value.length);

/**
 * Loads an object, its inventory's attribute definitions and the titles of its readable
 * relation targets. A refused or missing object (rights, restricted inventory) is
 * "denied"; an unreadable relation target is only counted.
 */
export async function loadInventoryObject(
  api: Pick<ApiClient, "request">,
  target: InventoryObjectTarget,
  readable: boolean,
  signal: AbortSignal,
): Promise<LoadedInventoryObject> {
  if (!readable) return { status: "denied" };
  let definitions, item;
  try {
    [definitions, item] = await Promise.all([
      api.request("/api/v1/inventories", inventoriesSchema, { signal }),
      api.request(
        `/api/v1/inventories/${target.inventoryId}/objects/${target.objectId}`,
        inventoryObjectSchema,
        { signal },
      ),
    ]);
  } catch (failure) {
    if (denied(failure)) return { status: "denied" };
    throw failure;
  }
  const byId = new Map(definitions.inventories.map((d) => [d.id, d]));
  const inventory = byId.get(target.inventoryId);
  if (!inventory) return { status: "denied" };
  const wanted: { key: string; inventoryId: string; objectId: string }[] = [];
  let hidden = 0;
  for (const attribute of inventory.attributes) {
    const value = item.values[attribute.key];
    if (attribute.type !== "relation" || isEmpty(value)) continue;
    const ids = Array.isArray(value) ? value : [String(value)];
    for (const objectId of ids) {
      const related = attribute.relationInventoryId;
      if (!related || !byId.has(related) || wanted.length >= RELATION_LIMIT)
        hidden += 1;
      else wanted.push({ key: attribute.key, inventoryId: related, objectId });
    }
  }
  const resolved = await Promise.allSettled(
    wanted.map((entry) =>
      api.request(
        `/api/v1/inventories/${entry.inventoryId}/objects/${entry.objectId}`,
        inventoryObjectSchema,
        { signal },
      ),
    ),
  );
  signal.throwIfAborted();
  const relations: Record<string, RelationTarget[]> = {};
  resolved.forEach((result, index) => {
    const entry = wanted[index]!;
    const definition = byId.get(entry.inventoryId)!;
    // Unavailable targets never reveal an identifier.
    if (result.status === "rejected") {
      hidden += 1;
      return;
    }
    (relations[entry.key] ??= []).push({
      inventoryId: entry.inventoryId,
      objectId: entry.objectId,
      title: getItemTitle(result.value, definition),
    });
  });
  return { status: "ready", inventory, item, relations, hidden };
}

/** Read-only properties of one inventory object, from the existing read routes. */
export function InventoryObjectProperties({
  api,
  target,
  backLabel,
  onBack,
  onOpen,
}: {
  api: ApiClient;
  target: InventoryObjectTarget;
  backLabel: string;
  onBack: () => void;
  onOpen: (target: InventoryObjectTarget) => void;
}) {
  const { t, locale } = useI18n();
  const can = useCan();
  const modules = useOrganizationModules();
  const readable = modules.inventory && can("inventory.read");
  const { inventoryId, objectId } = target;
  const load = useCallback(
    (signal: AbortSignal) =>
      loadInventoryObject(api, { inventoryId, objectId }, readable, signal),
    [api, readable, inventoryId, objectId],
  );
  const { state, reload } = useResource(load);
  const loaded =
    state.status === "ready" && state.data.status === "ready"
      ? state.data
      : null;
  const title = loaded
    ? getItemTitle(loaded.item, loaded.inventory)
    : (target.label ?? t("modeling.inventoryObject.unnamed"));
  const value = (
    attribute: Attribute,
    data: Extract<LoadedInventoryObject, { status: "ready" }>,
  ) => {
    const raw = data.item.values[attribute.key];
    if (attribute.type === "relation") {
      const targets = data.relations[attribute.key] ?? [];
      if (!targets.length)
        return <span className="inventory-object-empty">—</span>;
      return (
        <ul className="inventory-object-relations">
          {targets.map((related) => (
            <li key={related.objectId}>
              <button
                type="button"
                className="inventory-object-relation"
                aria-label={t("modeling.inventoryObject.openRelated", {
                  name: related.title,
                })}
                onClick={() =>
                  onOpen({
                    inventoryId: related.inventoryId,
                    objectId: related.objectId,
                    label: related.title,
                  })
                }
              >
                <Boxes size={11} aria-hidden="true" />
                {related.title}
              </button>
            </li>
          ))}
        </ul>
      );
    }
    if (isEmpty(raw)) return <span className="inventory-object-empty">—</span>;
    if (attribute.type === "boolean")
      return t(raw ? "inventory.yes" : "inventory.no");
    // Dates in the reader's language, links that open, choices as labels.
    if (attribute.type === "date" && typeof raw === "string")
      return formatDateValue(raw, locale);
    if (attribute.type === "url" && typeof raw === "string")
      return isWebAddress(raw) ? (
        <a
          className="inventory-object-link"
          href={raw}
          target="_blank"
          rel="noopener noreferrer"
        >
          {raw}
        </a>
      ) : (
        raw
      );
    if (attribute.type === "choice")
      return (
        <span className="inventory-object-choices">
          {choiceLabels(attribute, raw).map((label) => (
            <span key={label} className="inventory-object-choice">
              {label}
            </span>
          ))}
        </span>
      );
    if (attribute.type === "number" && typeof raw === "number")
      return raw.toLocaleString(locale);
    return (
      <span
        className={
          attribute.type === "long_text" ? "inventory-object-long" : undefined
        }
      >
        {String(raw)}
      </span>
    );
  };
  return (
    <section
      className="inventory-object-properties"
      aria-label={t("modeling.inventoryObject.region", { name: title })}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <button
        type="button"
        className="inventory-object-back"
        // The panel content changes in place: focus the way back first.
        autoFocus
        onClick={onBack}
      >
        <ArrowLeft size={14} aria-hidden="true" />
        <span>
          {t("modeling.inventoryObject.back", {
            name: backLabel || t("modeling.inspector.theElement"),
          })}
        </span>
      </button>
      <header className="inventory-object-heading">
        <span
          className="responsibility-indicator link-indicator link-inventory"
          aria-hidden="true"
        >
          <Boxes size={12} />
        </span>
        <div>
          <h3>{title}</h3>
          {loaded && <small className="muted">{loaded.inventory.name}</small>}
        </div>
        <span
          className="badge inventory-object-readonly"
          title={t("modeling.inventoryObject.readOnlyHint")}
        >
          <Eye size={11} aria-hidden="true" />
          {t("modeling.inventoryObject.readOnly")}
        </span>
      </header>
      {/* The Inventories area only for those who may browse it. */}
      {loaded && modules.inventory && can("inventory.browse") && (
        <a
          className="inventory-object-open"
          href={`#inventory/${inventoryId}/${objectId}`}
        >
          <ExternalLink size={12} aria-hidden="true" />
          {t("modeling.inventoryObject.openInInventory")}
        </a>
      )}
      {state.status === "loading" ? (
        <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : !loaded ? (
        <p className="inventory-object-denied muted">
          <Lock size={12} aria-hidden="true" />
          {t("modeling.inventoryObject.denied")}
        </p>
      ) : loaded ? (
        <>
          {/* The attribute groups of the type, as in the inventory. */}
          {groupAttributes(loaded.inventory).map((section, _, sections) => {
            const list = (
              <dl className="inventory-object-attributes">
                {section.attributes.map((attribute) => (
                  <div
                    key={attribute.id}
                    className="inventory-object-attribute"
                  >
                    <dt>{attribute.label}</dt>
                    <dd>{value(attribute, loaded)}</dd>
                  </div>
                ))}
              </dl>
            );
            return sections.some((s) => s.id !== null) ? (
              <FieldSection
                key={section.id ?? "default"}
                title={section.label ?? t("inventory.fields.otherAttributes")}
                count={section.attributes.length}
              >
                {list}
              </FieldSection>
            ) : (
              <div key="default">{list}</div>
            );
          })}
          {loaded.hidden > 0 && (
            <p className="muted small">
              {t("modeling.inventoryObject.hiddenRelations", {
                count: loaded.hidden,
              })}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
