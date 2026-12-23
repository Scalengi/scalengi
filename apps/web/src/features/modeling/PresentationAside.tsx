import {
  Untranslated,
  type Translations,
} from "../../shared/content-languages.js";
import type { DiagramDocument, ShapeRegistry } from "@scalengi/modeling/core";
import type { CanvasProjection } from "@scalengi/contracts";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Boxes,
  CornerLeftUp,
  Crosshair,
  ExternalLink,
  Lock,
  LogIn,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  PropertyList,
  PropertyRow,
} from "../../shared/property-controls/public.js";
import { ResponsibilityEditor } from "../../shared/responsibilities/public.js";
import { useI18n } from "../../shared/i18n/public.js";
import type { ApiClient } from "../../shared/api.js";
import {
  externalLinkHref,
  externalSite,
  linkKinds,
  type ParentLink,
} from "./ElementLinks.js";
import {
  InventoryObjectProperties,
  type InventoryObjectTarget,
} from "./InventoryObjectProperties.js";
import { inheritedLinks } from "./link-inheritance.js";
import { shapeTitle } from "./shape-title.js";

export type PresentationLink = CanvasProjection["links"][number];
/** Which side cards the presentation shows; each toolbar toggle owns one. */
export type PresentationAsides = { details: boolean; relations: boolean };
const ASIDES_KEY = "scalengi:presentation-asides";
export function readAsides(): PresentationAsides {
  try {
    const value = JSON.parse(localStorage.getItem(ASIDES_KEY) ?? "null");
    if (value && typeof value === "object")
      return {
        details: value.details !== false,
        relations: value.relations !== false,
      };
  } catch {
    // Private windows and blocked storage keep the default.
  }
  return { details: true, relations: true };
}
export function saveAsides(value: PresentationAsides) {
  try {
    localStorage.setItem(ASIDES_KEY, JSON.stringify(value));
  } catch {
    // The choice still applies to this presentation.
  }
}
/** Description fields of the libraries: business, BPMN and ArchiMate notations. */
const DESCRIPTION_KEYS = [
  "description",
  "bpmn:documentation",
  "archimate:documentation",
];
const noop = async () => {};
const noSubjects = async () => [];

/**
 * Side cards of the guided presentation. On an object: its record on
 * the left, its relations on the right. On the whole diagram (overview): the
 * diagram's record and its relations (parent diagrams, links of its elements).
 * Read-only; data comes from the open document, the rights-filtered canvas
 * projection and the diagram's readable parents.
 */
export function PresentationAside({
  api,
  objects,
  onObjects,
  document,
  registry,
  projection,
  diagram,
  parents,
  focused,
  asides,
  disabled,
  onFocus,
  onOpenDiagram,
  onGoUp,
}: {
  api: ApiClient;
  /**
   * Inventory objects opened from the cards or the canvas, most recent last: the top
   * one replaces the record card, and its way back returns to the previous one.
   */
  objects: readonly InventoryObjectTarget[];
  onObjects: (objects: readonly InventoryObjectTarget[]) => void;
  document: DiagramDocument;
  registry: ShapeRegistry;
  projection: CanvasProjection | null;
  diagram: {
    name: string;
    description: string;
    translations?: Translations | undefined;
  };
  /** Parents of the focused object, or of the whole diagram in the overview. */
  parents: readonly ParentLink[];
  focused: string | null;
  asides: PresentationAsides;
  disabled: boolean;
  onFocus: (id: string) => void;
  /** Enters a linked diagram, diving into `from` (the focused object by default). */
  onOpenDiagram: (link: PresentationLink, from?: string) => void;
  onGoUp: (parent: ParentLink) => void;
}) {
  const { t, locale } = useI18n();
  const nameOf = (id: string) => {
    const other = document.nodes.find((item) => item.id === id);
    return (
      other?.label ||
      (other && shapeTitle(other.shapeId, locale)) ||
      t("modeling.unnamedElement")
    );
  };
  const inheritedLabel = (from: string) =>
    t("modeling.raci.inheritedFrom", {
      name: from || t("modeling.responsibilities.thisContainer"),
    });
  const parentRows = parents.length ? (
    <PropertyList className="responsibility-editor element-link-editor">
      <div className="responsibility-rows">
        {parents.map(({ source, inheritedFrom }) => {
          const inherited =
            inheritedFrom !== undefined ? inheritedLabel(inheritedFrom) : null;
          const label =
            t("modeling.presentation.goUp", { name: source.processName }) +
            (inherited ? ` · ${inherited}` : "");
          return (
            <PropertyRow
              className={`responsibility-row${inherited ? " responsibility-inherited" : ""}`}
              key={`${source.processId}:${source.elementId}`}
            >
              <span
                className="responsibility-indicator link-indicator link-process"
                aria-hidden="true"
              >
                <CornerLeftUp size={12} />
              </span>
              <button
                type="button"
                className="presentation-aside-target"
                data-presentation-up=""
                disabled={disabled}
                aria-label={label}
                title={label}
                onClick={() =>
                  onGoUp({
                    source,
                    ...(inheritedFrom !== undefined ? { inheritedFrom } : {}),
                  })
                }
              >
                <span className="responsibility-name">
                  {source.processName}
                </span>
                <small className="element-link-caption">
                  {source.elementLabel}
                </small>
              </button>
              {inherited && (
                <Lock
                  className="presentation-aside-inherited"
                  size={10}
                  aria-hidden="true"
                >
                  <title>{inherited}</title>
                </Lock>
              )}
            </PropertyRow>
          );
        })}
      </div>
    </PropertyList>
  ) : (
    <p className="muted small">{t("modeling.presentation.noParents")}</p>
  );
  /** Business link rows; `owner` shows which element holds the link (overview). */
  const linkRows = (
    links: readonly { link: PresentationLink; from?: string; owner?: string }[],
  ) =>
    links.length ? (
      <PropertyList className="responsibility-editor element-link-editor">
        <div className="responsibility-rows">
          {links.map(({ link, from, owner }) => {
            const kind = link.targetType;
            const Icon = linkKinds[kind].icon;
            const inherited = from !== undefined ? inheritedLabel(from) : null;
            const element = link.targetElementId
              ? link.targetElementMissing
                ? t("modeling.links.elementMissing")
                : (link.targetElementLabel ?? "")
              : null;
            const caption = owner ?? element;
            const enter =
              t("modeling.presentation.enterDiagram", { name: link.label }) +
              (inherited ? ` · ${inherited}` : "");
            return (
              <PropertyRow
                className={`responsibility-row${inherited ? " responsibility-inherited" : ""}`}
                key={`${link.elementId}:${kind}:${link.targetId}`}
              >
                <span
                  className={`responsibility-indicator link-indicator link-${kind}`}
                  aria-hidden="true"
                >
                  <Icon size={12} />
                </span>
                {kind === "process" ? (
                  <button
                    type="button"
                    className="presentation-aside-target"
                    data-presentation-down=""
                    disabled={disabled}
                    aria-label={owner ? `${enter} · ${owner}` : enter}
                    title={enter}
                    onClick={() =>
                      onOpenDiagram(link, owner ? link.elementId : undefined)
                    }
                  >
                    <span className="responsibility-name">{link.label}</span>
                    {caption !== null && caption !== undefined && (
                      <small
                        className={`element-link-caption${owner ? "" : " element-link-element"}`}
                      >
                        {!owner && <Crosshair size={10} aria-hidden="true" />}
                        {caption}
                      </small>
                    )}
                    <LogIn size={12} aria-hidden="true" />
                  </button>
                ) : kind === "external" ? (
                  <a
                    className="presentation-aside-target element-link-target"
                    href={externalLinkHref(link.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={
                      t("modeling.links.external", { name: link.label }) +
                      (inherited ? ` · ${inherited}` : "") +
                      (owner ? ` · ${owner}` : "")
                    }
                    title={link.url}
                  >
                    <span className="responsibility-name">{link.label}</span>
                    {(owner ?? externalSite(link)) && (
                      <small className="element-link-caption element-link-site">
                        {owner ?? externalSite(link)}
                      </small>
                    )}
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                ) : (
                  <button
                    type="button"
                    className="presentation-aside-target element-link-target"
                    disabled={disabled || !link.inventoryId}
                    aria-label={
                      t("modeling.links.inventory", { name: link.label }) +
                      (inherited ? ` · ${inherited}` : "") +
                      (owner ? ` · ${owner}` : "")
                    }
                    onClick={() =>
                      link.inventoryId &&
                      onObjects([
                        {
                          inventoryId: link.inventoryId,
                          objectId: link.targetId,
                          label: link.label,
                        },
                      ])
                    }
                  >
                    <span className="responsibility-name">{link.label}</span>
                    {(owner ?? link.inventoryName) && (
                      <small className="element-link-caption">
                        {owner ?? link.inventoryName}
                      </small>
                    )}
                    <Boxes size={12} aria-hidden="true" />
                  </button>
                )}
                {inherited && (
                  <Lock
                    className="presentation-aside-inherited"
                    size={10}
                    aria-hidden="true"
                  >
                    <title>{inherited}</title>
                  </Lock>
                )}
              </PropertyRow>
            );
          })}
        </div>
      </PropertyList>
    ) : (
      <p className="muted small">{t("modeling.links.none")}</p>
    );
  const cards = (
    key: string,
    details: ReactNode,
    relations: ReactNode,
    names: { details: string; relations: string; title: string },
  ) => {
    const object = objects.at(-1);
    const previous = objects.at(-2);
    return (
      <>
        {object ? (
          // The opened object takes the record's place, shown even when the record
          // card is folded: the reader asked for it.
          <aside
            key={`object:${objects.length}:${object.objectId}`}
            className="presentation-aside presentation-aside-details presentation-aside-object"
          >
            <InventoryObjectProperties
              api={api}
              target={object}
              backLabel={previous ? (previous.label ?? "") : names.title}
              onBack={() => onObjects(objects.slice(0, -1))}
              onOpen={(next) => onObjects([...objects, next].slice(-20))}
            />
          </aside>
        ) : (
          asides.details && (
            <aside
              key={`details:${key}`}
              className="presentation-aside presentation-aside-details"
              aria-label={names.details}
            >
              {details}
            </aside>
          )
        )}
        {asides.relations && (
          <aside
            key={`relations:${key}`}
            className="presentation-aside presentation-aside-relations"
            aria-label={names.relations}
          >
            {relations}
          </aside>
        )}
      </>
    );
  };

  // Whole diagram framed: its own record and relations.
  if (focused === null) {
    const elementLinks = (projection?.links ?? [])
      .filter((link) =>
        document.nodes.some((node) => node.id === link.elementId),
      )
      .map((link) => ({ link, owner: nameOf(link.elementId) }));
    return cards(
      "diagram",
      <>
        <p className="presentation-aside-kind">
          {t("modeling.presentation.diagramKind")}
        </p>
        <h2>
          {diagram.name}
          <Untranslated of={diagram} field="name" text={diagram.name} />
        </h2>
        {diagram.description.trim() ? (
          <p className="presentation-aside-description">
            {diagram.description.trim()}
            <Untranslated
              of={diagram}
              field="description"
              text={diagram.description}
            />
          </p>
        ) : (
          <p className="muted small">
            {t("modeling.presentation.noDescription")}
          </p>
        )}
      </>,
      <>
        <h3>{t("modeling.presentation.parents")}</h3>
        {parentRows}
        <h3>{t("modeling.presentation.elementLinks")}</h3>
        {linkRows(elementLinks)}
      </>,
      {
        details: t("modeling.presentation.diagramDetails", {
          name: diagram.name,
        }),
        relations: t("modeling.presentation.diagramRelations", {
          name: diagram.name,
        }),
        title: diagram.name,
      },
    );
  }

  const node = document.nodes.find((item) => item.id === focused);
  if (!node) return null;
  const shape = registry.get(node.shapeId);
  const kind = shapeTitle(node.shapeId, locale);
  const title = node.label || kind || t("modeling.unnamedElement");
  const description =
    DESCRIPTION_KEYS.map((key) => node.properties[key])
      .find(
        (value): value is string => typeof value === "string" && !!value.trim(),
      )
      ?.trim() ?? "";
  const fields = (shape?.propertyFields ?? []).flatMap((field) => {
    if (DESCRIPTION_KEYS.includes(field.key) || field.key.startsWith("$"))
      return [];
    const raw = node.properties[field.key];
    if (raw === undefined || raw === null || raw === "") return [];
    const value =
      field.type === "boolean"
        ? raw === true
          ? t("modeling.presentation.yes")
          : t("modeling.presentation.no")
        : field.type === "select"
          ? (field.options?.find((option) => option.value === raw)?.label ??
            String(raw))
          : String(raw);
    return [{ key: field.key, label: field.label, value }];
  });
  const assignments = (projection?.assignments ?? []).filter(
    (item) => item.elementId === node.id,
  );
  const outgoing = document.edges.filter(
    (edge) => edge.sourceNodeId === node.id,
  );
  const incoming = document.edges.filter(
    (edge) => edge.targetNodeId === node.id,
  );
  // Own links first, then those held by the containers.
  const links: { link: PresentationLink; from?: string }[] = [
    ...(projection?.links ?? [])
      .filter((link) => link.elementId === node.id)
      .map((link) => ({ link })),
    ...inheritedLinks(document, registry, projection, node.id),
  ];
  const connection = (
    edge: (typeof outgoing)[number],
    direction: "in" | "out",
  ) => {
    const other = direction === "out" ? edge.targetNodeId : edge.sourceNodeId;
    const name = nameOf(other);
    const Icon = direction === "out" ? ArrowUpRight : ArrowDownLeft;
    return (
      <PropertyRow
        className="responsibility-row"
        key={`${direction}:${edge.id}`}
      >
        <span
          className={`responsibility-indicator presentation-flow presentation-flow-${direction}`}
          aria-hidden="true"
        >
          <Icon size={12} />
        </span>
        <button
          type="button"
          className="presentation-aside-target"
          disabled={disabled}
          aria-label={t(
            direction === "out"
              ? "modeling.presentation.goTo"
              : "modeling.presentation.comeFrom",
            { name },
          )}
          onClick={() => onFocus(other)}
        >
          <span className="responsibility-name">{name}</span>
          {edge.label && (
            <small className="element-link-caption">{edge.label}</small>
          )}
        </button>
      </PropertyRow>
    );
  };
  return cards(
    node.id,
    <>
      <p className="presentation-aside-kind">{kind}</p>
      <h2>{title}</h2>
      {description ? (
        <p className="presentation-aside-description">{description}</p>
      ) : (
        <p className="muted small">
          {t("modeling.presentation.noDescription")}
        </p>
      )}
      {fields.length > 0 && (
        <dl className="presentation-aside-fields">
          {fields.map((field) => (
            <div key={field.key}>
              <dt>{field.label}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3>{t("modeling.presentation.responsibilities")}</h3>
      {assignments.length ? (
        <ResponsibilityEditor
          direct={assignments}
          readOnly
          showRoleLabel
          loadSubjects={noSubjects}
          onAdd={noop}
          onRemove={noop}
        />
      ) : (
        <p className="muted small">
          {t("modeling.presentation.noResponsibilities")}
        </p>
      )}
    </>,
    <>
      <h3>{t("modeling.presentation.flows")}</h3>
      {outgoing.length + incoming.length ? (
        <PropertyList className="responsibility-editor element-link-editor">
          <div className="responsibility-rows">
            {incoming.slice(0, 16).map((edge) => connection(edge, "in"))}
            {outgoing.slice(0, 16).map((edge) => connection(edge, "out"))}
          </div>
        </PropertyList>
      ) : (
        <p className="muted small">{t("modeling.presentation.noFlows")}</p>
      )}
      {parents.length > 0 && (
        <>
          <h3>{t("modeling.presentation.parents")}</h3>
          {parentRows}
        </>
      )}
      <h3>{t("modeling.links.title")}</h3>
      {linkRows(links)}
    </>,
    {
      details: t("modeling.presentation.detailsOf", { name: title }),
      relations: t("modeling.presentation.relationsOf", { name: title }),
      title,
    },
  );
}
