import {
  Untranslated,
  localizedItem,
  translatable,
  useContentLanguages,
} from "../../shared/content-languages.js";
import {
  inventoriesSchema,
  inventoryLinksSchema,
  inventoryObjectSchema,
  type InventoryDefinition,
  type InventoryLinks,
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
  useGroupLabel,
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
  onClose,
  children,
}: {
  api: ApiClient;
  elementLabel: string;
  /** Opened from a canvas badge, the object shows first. */
  initial?: InventoryObjectTarget | undefined;
  /** Outside an element, going back from the first object closes the stack. */
  onClose?: () => void;
  children?: (open: (target: InventoryObjectTarget) => void) => ReactNode;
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
  if (!top) return <>{children?.(open)}</>;
  const previous = stack.at(-2);
  return (
    <InventoryObjectProperties
      key={`${stack.length}:${top.objectId}`}
      api={api}
      target={top}
      backLabel={previous ? (previous.label ?? "") : elementLabel}
      onBack={() => {
        if (!previous && onClose) onClose();
        else setStack((current) => current.slice(0, -1));
      }}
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
      /** Its links, read from it: only the objects the reader may see. */
      relations: InventoryLinks["groups"];
      /** Links beyond those the server lists. */
      hidden: number;
    };

const denied = (failure: unknown) =>
  failure instanceof ApiError && [401, 403, 404].includes(failure.status);

const isEmpty = (value: InventoryObject["values"][string] | undefined) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && !value.length);

/**
 * Loads an object, its inventory's attribute definitions and its links in both
 * directions. A refused or missing object (rights, restricted inventory) is "denied"; the
 * server leaves out the relations and objects the reader may not see.
 */
export async function loadInventoryObject(
  api: Pick<ApiClient, "request">,
  target: InventoryObjectTarget,
  readable: boolean,
  signal: AbortSignal,
): Promise<LoadedInventoryObject> {
  if (!readable) return { status: "denied" };
  let definitions, item, links;
  const path = `/api/v1/inventories/${target.inventoryId}/objects/${target.objectId}`;
  try {
    [definitions, item, links] = await Promise.all([
      api.request("/api/v1/inventories", inventoriesSchema, { signal }),
      api.request(path, inventoryObjectSchema, { signal }),
      api.request(`${path}/links`, inventoryLinksSchema, { signal }),
    ]);
  } catch (failure) {
    if (denied(failure)) return { status: "denied" };
    throw failure;
  }
  const inventory = definitions.inventories.find(
    (d) => d.id === target.inventoryId,
  );
  if (!inventory) return { status: "denied" };
  return {
    status: "ready",
    inventory,
    item,
    relations: links.groups.filter((group) => group.links.length),
    hidden: links.groups.reduce((n, g) => n + g.total - g.links.length, 0),
  };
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
  const groupLabel = useGroupLabel();
  const can = useCan();
  const modules = useOrganizationModules();
  const readable = modules.inventory && can("inventory.read");
  const { inventoryId, objectId } = target;
  const { locale: language } = useContentLanguages();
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
    ? getItemTitle(localizedItem(loaded.item, language), loaded.inventory)
    : (target.label ?? t("modeling.inventoryObject.unnamed"));
  const value = (attribute: Attribute, item: InventoryObject) => {
    const raw = localizedItem(item, language).values[attribute.key];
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
        {translatable(attribute) && (
          <Untranslated of={item} field={attribute.key} text={raw} />
        )}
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
      {loaded &&
        modules.inventory &&
        can("inventory.browse") &&
        (loaded.inventory.linksOnly !== true ||
          loaded.inventory.access === "admin") && (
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
          {groupAttributes(
            loaded.inventory,
            loaded.inventory.attributes.filter((a) => a.type !== "relation"),
          ).map((section, _, sections) => {
            const list = (
              <dl className="inventory-object-attributes">
                {section.attributes.map((attribute) => (
                  <div
                    key={attribute.id}
                    className="inventory-object-attribute"
                  >
                    <dt>{attribute.label}</dt>
                    <dd>{value(attribute, loaded.item)}</dd>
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
          {loaded.relations.length > 0 && (
            <FieldSection
              title={t("inventory.metamodel.relations")}
              count={loaded.relations.length}
            >
              <dl className="inventory-object-attributes">
                {loaded.relations.map((group) => (
                  <div
                    key={`${group.relationId}:${group.direction}`}
                    className="inventory-object-attribute"
                  >
                    <dt>{groupLabel(group)}</dt>
                    <dd>
                      <ul className="inventory-object-relations">
                        {group.links.map((related) => (
                          <li key={related.id}>
                            <button
                              type="button"
                              className="inventory-object-relation"
                              aria-label={t(
                                "modeling.inventoryObject.openRelated",
                                { name: related.name },
                              )}
                              onClick={() =>
                                onOpen({
                                  inventoryId: group.typeId,
                                  objectId: related.id,
                                  label: related.name,
                                })
                              }
                            >
                              <Boxes size={11} aria-hidden="true" />
                              {related.name}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
              </dl>
            </FieldSection>
          )}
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
