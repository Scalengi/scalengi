import type {
  ProcessLink,
  ProcessLinkScope,
  ProcessLinkSource,
  ProcessLinkTarget,
} from "@scalengi/contracts";
import {
  EXTERNAL_LINKS_MAX,
  externalLinkUrlSchema,
  modelingElementsSchema,
  processLinkScopesSchema,
  processLinksSchema,
  processLinkTargetsSchema,
} from "@scalengi/contracts";
import {
  ArrowUpRight,
  Boxes,
  ChevronDown,
  ChevronRight,
  CornerLeftUp,
  Crosshair,
  ExternalLink,
  Link2,
  Lock,
  Pencil,
  X,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { ApiClient } from "../../shared/api.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import {
  PropertyList,
  PropertyRow,
  PropertyAddButton,
  PropertyRemoveButton,
  PropertyCombobox,
  useAnchoredPropertyMenu,
} from "../../shared/property-controls/public.js";
import { useResource } from "../../shared/use-resource.js";
import { useWorkspaceModeBlock } from "../../shared/workspace-mode/public.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useCan } from "../../shared/access.js";
import { useOrganizationModules } from "../../shared/modules.js";
import { shapeTitle } from "./shape-title.js";
import type { InventoryObjectTarget } from "./InventoryObjectProperties.js";
import { ChoiceMenu } from "../../shared/overlays/public.js";

/** Menu key of "every catalog or inventory": scope ids are UUIDs. */
const ALL_SCOPES = "all-scopes";
/**
 * The organization of the diagram showing the link travels with it: a new tab
 * opens the target there, whatever organization another tab chose since.
 */
const inOrganization = (organizationId: string | null | undefined) =>
  organizationId ? `organizationId=${encodeURIComponent(organizationId)}` : "";
const withQuery = (hash: string, ...parts: string[]) => {
  const query = parts.filter(Boolean).join("&");
  return query ? `${hash}${hash.includes("?") ? "&" : "?"}${query}` : hash;
};
/**
 * The address of an external link, or nothing when it is not a web address: the
 * server refuses those, the page never turns one into a link either way.
 */
export const externalLinkHref = (url: string | undefined) =>
  externalLinkUrlSchema.safeParse(url).data;
/** The site an external link leads to, shown next to its label. */
export const externalLinkHost = (url: string | undefined) => {
  try {
    return new URL(url ?? "").host;
  } catch {
    return "";
  }
};
/** The site as a caption, unless it already names the link. */
export const externalSite = (link: Pick<ProcessLink, "label" | "url">) => {
  const host = externalLinkHost(link.url);
  return host === link.label ? undefined : host;
};
/** A diagram link naming an element opens the diagram on it. */
export const processLinkHref = (
  target: Pick<
    ProcessLink,
    | "targetType"
    | "targetId"
    | "inventoryId"
    | "targetElementId"
    | "targetElementMissing"
  >,
  organizationId?: string | null,
) =>
  target.targetType === "process"
    ? withQuery(
        `#modeling/${target.targetId}?returnTo=%23processes`,
        target.targetElementId && !target.targetElementMissing
          ? `element=${encodeURIComponent(target.targetElementId)}`
          : "",
        inOrganization(organizationId),
      )
    : withQuery(
        `#inventory/${target.inventoryId}/${target.targetId}`,
        inOrganization(organizationId),
      );
/** Business links point at diagrams, inventory objects and external pages. */
export const linkKinds = {
  process: { icon: Link2 },
  inventory: { icon: Boxes },
  external: { icon: ExternalLink },
} as const;
type LinkKind = keyof typeof linkKinds;
/** Kinds whose targets are searched in Scalengi. */
type SearchedKind = Exclude<LinkKind, "external">;
const LinkIndicator = ({ kind, label }: { kind: LinkKind; label?: string }) => {
  const Icon = linkKinds[kind].icon;
  return (
    <span
      className={`responsibility-indicator link-indicator link-${kind}`}
      {...(label ? { title: label, "aria-label": label } : {})}
    >
      <Icon size={12} />
    </span>
  );
};
type LinkOption = ProcessLinkTarget & {
  id: string;
  label: string;
  caption?: string;
};
/** Elements of a linked diagram; "whole diagram" is offered once an element is targeted. */
type ElementOption = { id: string; label: string; caption?: string };
const WHOLE_DIAGRAM = "\u0000whole";
/** A link held by a container of the element (pool, lane, group…), read-only here. */
export type InheritedLink = { link: ProcessLink; from: string };
/**
 * A parent of the diagram: an element of another diagram linking here.
 * `inheritedFrom` names this diagram when the parent links to the whole diagram:
 * every element then inherits it, like a link held by the outermost container.
 */
export type ParentLink = { source: ProcessLinkSource; inheritedFrom?: string };
export const parentLinkHref = (
  source: ProcessLinkSource,
  organizationId?: string | null,
) =>
  withQuery(
    `#modeling/${source.processId}?returnTo=%23processes`,
    `element=${encodeURIComponent(source.elementId)}`,
    inOrganization(organizationId),
  );
export function ElementLinks({
  api,
  documentId,
  elementId,
  revision,
  pending,
  readOnly,
  versionId,
  inherited = [],
  parents = [],
  onSaved,
  onOpenInventory,
}: {
  api: ApiClient;
  documentId: string;
  elementId: string;
  revision: number;
  pending: boolean;
  readOnly: boolean;
  versionId?: string;
  /** Links of the containers, shown like inherited responsibilities. */
  inherited?: readonly InheritedLink[];
  /** Diagrams whose elements link here, shown first and read-only. */
  parents?: readonly ParentLink[];
  onSaved?: () => void;
  /**
   * Opens a linked inventory object in the properties panel, read-only,
   * instead of navigating to the inventory page.
   */
  onOpenInventory?: ((target: InventoryObjectTarget) => void) | undefined;
}) {
  /** The section whose add row is open. */
  const [adding, setAdding] = useState<LinkKind | null>(null),
    /** Diagram link whose target element is being chosen (optional refinement). */
    [targeting, setTargeting] = useState<string | null>(null),
    /** External link being corrected, in place of its row. */
    [editing, setEditing] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  const addButtons: Record<LinkKind, RefObject<HTMLButtonElement | null>> = {
    process: useRef<HTMLButtonElement>(null),
    inventory: useRef<HTMLButtonElement>(null),
    external: useRef<HTMLButtonElement>(null),
  };
  const load = useCallback(
    (signal: AbortSignal) => {
      void revision;
      // The server does not know a shape just pasted: asked once it is saved.
      if (pending) return new Promise<never>(() => undefined);
      return api.request(
        versionId
          ? `/api/v1/processes/${documentId}/history/${versionId}/elements/${encodeURIComponent(elementId)}/links`
          : `/api/v1/processes/${documentId}/document/elements/${encodeURIComponent(elementId)}/links`,
        processLinksSchema,
        { signal },
      );
    },
    [api, documentId, elementId, pending, revision, versionId],
  );
  const { state, reload } = useResource(load, true);
  const { t } = useI18n();
  const can = useCan();
  const modules = useOrganizationModules();
  // Inventory objects are offered only where the inventory can be read.
  const inventoryReadable = modules.inventory && can("inventory.read");
  useWorkspaceModeBlock(
    adding !== null || busy || targeting !== null || editing !== null,
  );
  useEffect(() => {
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [reload]);
  useEffect(() => {
    if (readOnly) {
      setAdding(null);
      setTargeting(null);
      setEditing(null);
    }
  }, [readOnly]);
  if (pending)
    return <p className="muted small">{t("modeling.links.afterSave")}</p>;
  if (state.status === "loading") return <Loading />;
  if (state.status === "error")
    return <ErrorNotice error={state.error} retry={reload} />;
  const data = state.data,
    links = data.links,
    editable = !readOnly && data.editable && !data.unavailable;
  async function save(next: readonly ProcessLinkTarget[]) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/api/v1/processes/${documentId}/document/elements/${encodeURIComponent(elementId)}/links`,
        processLinksSchema,
        {
          method: "PUT",
          body: {
            revision: data.revision,
            links: next.map(
              ({ targetType, targetId, targetElementId, label, url }) =>
                targetType === "external"
                  ? { targetType, targetId, label, url }
                  : {
                      targetType,
                      targetId,
                      ...(targetElementId ? { targetElementId } : {}),
                    },
            ),
          },
        },
      );
      const kind = adding;
      setAdding(null);
      setTargeting(null);
      setEditing(null);
      if (kind) addButtons[kind].current?.focus();
      reload();
      onSaved?.();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  const externals = links.filter((link) => link.targetType === "external");
  const full = (kind: LinkKind) =>
    links.length >= 32 ||
    (kind === "external" && externals.length >= EXTERNAL_LINKS_MAX);
  const kindsShown = (Object.keys(linkKinds) as LinkKind[]).filter(
    (kind) =>
      kind === "process" ||
      (kind === "external" && editable) ||
      inventoryReadable ||
      links.some((link) => link.targetType === kind) ||
      inherited.some(({ link }) => link.targetType === kind),
  );
  return (
    <div className="element-links" aria-label={t("modeling.links.region")}>
      {error != null && <ErrorNotice error={error} />}
      {kindsShown.map((kind) => {
        const own = links.filter((link) => link.targetType === kind);
        const heirs = inherited.filter(
          ({ link }) =>
            link.targetType === kind &&
            !links.some(
              (item) =>
                item.targetType === link.targetType &&
                item.targetId === link.targetId,
            ),
        );
        const ancestors = kind === "process" ? parents : [];
        const addable = editable && (kind !== "inventory" || inventoryReadable);
        return (
          <section
            key={kind}
            className={`element-link-section element-link-section-${kind}`}
            aria-label={t(`modeling.links.${kind}Section`)}
          >
            <h3>{t(`modeling.links.${kind}Section`)}</h3>
            <PropertyList className="responsibility-editor element-link-editor">
              {!own.length &&
                !heirs.length &&
                !ancestors.length &&
                !addable && (
                  <p className="responsibility-empty">
                    {t("modeling.links.none")}
                  </p>
                )}
              <div className="responsibility-rows">
                {ancestors.map((parent) => (
                  <ParentRow
                    key={`parent:${parent.source.processId}:${parent.source.elementId}`}
                    {...parent}
                    organizationId={api.organizationId}
                  />
                ))}
                {heirs.map(({ link, from }) => (
                  <LinkRow
                    key={`inherited:${link.targetType}:${link.targetId}`}
                    link={link}
                    organizationId={api.organizationId}
                    inheritedFrom={from}
                    onOpenInventory={onOpenInventory}
                  />
                ))}
                {own.map((link) => {
                  const others = links.filter(
                    (item) =>
                      item.targetId !== link.targetId ||
                      item.targetType !== link.targetType,
                  );
                  if (editable && editing === link.targetId)
                    return (
                      <ExternalLinkForm
                        key={link.targetType + link.targetId}
                        link={link}
                        disabled={busy}
                        onSubmit={(next) =>
                          save(
                            links.map((item) => (item === link ? next : item)),
                          )
                        }
                        onCancel={() => setEditing(null)}
                      />
                    );
                  return (
                    <Fragment key={link.targetType + link.targetId}>
                      <LinkRow
                        link={link}
                        organizationId={api.organizationId}
                        onOpenInventory={onOpenInventory}
                      >
                        {editable && link.targetType === "process" && (
                          <button
                            type="button"
                            className="element-link-aim"
                            disabled={busy}
                            aria-pressed={targeting === link.targetId}
                            aria-label={t(
                              link.targetElementId
                                ? "modeling.links.changeElement"
                                : "modeling.links.aimElement",
                              { name: link.label },
                            )}
                            title={t(
                              link.targetElementId
                                ? "modeling.links.changeElement"
                                : "modeling.links.aimElement",
                              { name: link.label },
                            )}
                            onClick={() =>
                              setTargeting(
                                targeting === link.targetId
                                  ? null
                                  : link.targetId,
                              )
                            }
                          >
                            <Crosshair size={13} />
                          </button>
                        )}
                        {editable && link.targetType === "external" && (
                          <button
                            type="button"
                            className="element-link-aim"
                            disabled={busy}
                            aria-label={t("modeling.links.externalEdit", {
                              name: link.label,
                            })}
                            title={t("modeling.links.externalEdit", {
                              name: link.label,
                            })}
                            onClick={() => setEditing(link.targetId)}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        {editable && (
                          <PropertyRemoveButton
                            className="responsibility-remove"
                            disabled={busy}
                            aria-label={t("modeling.links.remove", {
                              name: link.label,
                            })}
                            onClick={() => void save(others)}
                          />
                        )}
                      </LinkRow>
                      {editable && targeting === link.targetId && (
                        <ElementTargetPicker
                          api={api}
                          link={link}
                          disabled={busy}
                          onSelect={(targetElementId) =>
                            save(
                              links.map((item) =>
                                item === link
                                  ? {
                                      targetType: item.targetType,
                                      targetId: item.targetId,
                                      ...(targetElementId
                                        ? { targetElementId }
                                        : {}),
                                    }
                                  : item,
                              ),
                            )
                          }
                          onCancel={() => setTargeting(null)}
                        />
                      )}
                    </Fragment>
                  );
                })}
              </div>
              {addable &&
                (adding === "external" && kind === "external" ? (
                  <ExternalLinkForm
                    disabled={busy}
                    onSubmit={(link) => save([...links, link])}
                    onCancel={() => {
                      setAdding(null);
                      addButtons[kind].current?.focus();
                    }}
                  />
                ) : adding === kind && kind !== "external" ? (
                  <LinkTargetPicker
                    api={api}
                    documentId={documentId}
                    kind={kind}
                    excluded={links}
                    disabled={busy}
                    onSelect={(link) => save([...links, link])}
                    onCancel={() => {
                      setAdding(null);
                      addButtons[kind].current?.focus();
                    }}
                  />
                ) : (
                  <PropertyAddButton
                    ref={addButtons[kind]}
                    className="responsibility-add"
                    disabled={busy || full(kind)}
                    onClick={() => setAdding(kind)}
                  >
                    {t(`modeling.links.${kind}Add`)}
                  </PropertyAddButton>
                ))}
            </PropertyList>
          </section>
        );
      })}
      {/* Only someone who could change the list hears of it. */}
      {data.unavailable > 0 && !readOnly && data.editable && (
        <p className="muted small">
          {t("modeling.links.hidden", { count: data.unavailable })}
        </p>
      )}
    </div>
  );
}
/** Types an external link, new or to correct: the text shown and the page it opens. */
function ExternalLinkForm({
  link,
  disabled,
  onSubmit,
  onCancel,
}: {
  link?: ProcessLink;
  disabled: boolean;
  onSubmit: (link: ProcessLinkTarget) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [label, setLabel] = useState(link?.label ?? "");
  const [url, setUrl] = useState(link?.url ?? "");
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="external-link-form"
      aria-label={t(
        link ? "modeling.links.externalEdit" : "modeling.links.externalAdd",
        { name: link?.label ?? "" },
      )}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const address = externalLinkHref(url.trim());
        if (!address || !externalLinkHost(address)) {
          setInvalid(true);
          return;
        }
        void onSubmit({
          targetType: "external",
          targetId: link?.targetId ?? crypto.randomUUID(),
          // Without a text, the site names the link.
          label: (label.trim() || externalLinkHost(address)).slice(0, 120),
          url: address,
        });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onCancel();
      }}
    >
      <label htmlFor={`${id}-url`}>{t("modeling.links.externalUrl")}</label>
      <input
        id={`${id}-url`}
        type="url"
        inputMode="url"
        autoFocus
        maxLength={2000}
        value={url}
        disabled={disabled}
        placeholder={t("modeling.links.externalUrlPlaceholder")}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          setUrl(event.target.value);
          setInvalid(false);
        }}
      />
      {invalid && (
        <p className="external-link-error" id={`${id}-error`} role="alert">
          {t("modeling.links.externalInvalid")}
        </p>
      )}
      <label htmlFor={`${id}-label`}>{t("modeling.links.externalLabel")}</label>
      <input
        id={`${id}-label`}
        maxLength={120}
        value={label}
        disabled={disabled}
        onChange={(event) => setLabel(event.target.value)}
      />
      <div className="external-link-actions">
        <button type="button" disabled={disabled} onClick={onCancel}>
          {t("modeling.links.externalCancel")}
        </button>
        <button
          type="submit"
          className="primary"
          disabled={disabled || !url.trim()}
        >
          {t("modeling.links.externalSave")}
        </button>
      </div>
    </form>
  );
}
/**
 * Adds a link of one kind. As the role for a responsibility, a first button
 * chooses where to look (a catalog for diagrams, an inventory for objects);
 * the search then lists what that place holds. Only places holding something
 * the person can read are offered.
 */
function LinkTargetPicker({
  api,
  documentId,
  kind,
  excluded,
  disabled,
  onSelect,
  onCancel,
}: {
  api: ApiClient;
  documentId: string;
  kind: SearchedKind;
  excluded: readonly ProcessLinkTarget[];
  disabled: boolean;
  onSelect: (link: ProcessLinkTarget) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [scope, setScope] = useState<ProcessLinkScope | null>(null);
  const [menu, setMenu] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useAnchoredPropertyMenu(menu, trigger, menuRef, false, 240);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setMenu(false);
    };
    if (menu) document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);
  const loadScopes = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes/${documentId}/link-scopes?${new URLSearchParams({ targetType: kind })}`,
        processLinkScopesSchema,
        { signal },
      ),
    [api, documentId, kind],
  );
  const { state: scopes } = useResource(loadScopes);
  const Icon = linkKinds[kind].icon;
  const loadOptions = useCallback(
    async (query: string, page: number, signal: AbortSignal) => {
      const data = await api.request(
        `/api/v1/processes/${documentId}/link-targets?${new URLSearchParams({
          targetType: kind,
          search: query,
          page: String(page),
          limit: "20",
          ...(scope ? { scopeId: scope.id } : {}),
        })}`,
        processLinkTargetsSchema,
        { signal },
      );
      return {
        items: data.targets.map(
          ({ targetType, targetId, label, inventoryName }) => ({
            targetType,
            targetId,
            label,
            ...(inventoryName && !scope ? { caption: inventoryName } : {}),
            id: `${targetType}:${targetId}`,
          }),
        ),
        hasNext: page * data.limit < data.total,
      };
    },
    [api, documentId, kind, scope],
  );
  const scopeName = scope?.name ?? t(`modeling.links.${kind}AllScopes`);
  const choose = (next: ProcessLinkScope | null) => {
    setScope(next);
    setMenu(false);
    trigger.current?.focus();
  };
  return (
    <div className="responsibility-add-row element-link-add-row">
      <div className="responsibility-role-picker" ref={pickerRef}>
        <button
          type="button"
          ref={trigger}
          className={`responsibility-role-trigger element-link-scope link-${kind}`}
          disabled={disabled}
          aria-label={t(`modeling.links.${kind}ScopeOf`, { name: scopeName })}
          title={scopeName}
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setMenu(false);
            }
          }}
        >
          <Icon size={14} />
          <span className="element-link-scope-name">{scopeName}</span>
          <ChevronDown size={12} />
        </button>
        {menu && (
          <div
            popover="manual"
            ref={menuRef}
            className="responsibility-role-menu element-link-scope-menu"
            aria-label={t(`modeling.links.${kind}Scopes`)}
          >
            <ChoiceMenu
              label={t(`modeling.links.${kind}Scopes`)}
              selectedId={scope?.id ?? ALL_SCOPES}
              onChoose={(id) =>
                choose(
                  id === ALL_SCOPES
                    ? null
                    : scopes.status === "ready"
                      ? (scopes.data.scopes.find((item) => item.id === id) ??
                        null)
                      : null,
                )
              }
              onClose={() => {
                setMenu(false);
                trigger.current?.focus();
              }}
              items={[
                {
                  id: ALL_SCOPES,
                  textValue: t(`modeling.links.${kind}AllScopes`),
                  content: (
                    <>
                      <LinkIndicator kind={kind} />
                      <span className="element-link-scope-name">
                        {t(`modeling.links.${kind}AllScopes`)}
                      </span>
                    </>
                  ),
                },
                ...(scopes.status === "ready" ? scopes.data.scopes : []).map(
                  (item) => ({
                    id: item.id,
                    textValue: item.name,
                    content: (
                      <>
                        <LinkIndicator kind={kind} />
                        <span className="element-link-scope-name">
                          {item.name}
                        </span>
                        <small>{item.count}</small>
                      </>
                    ),
                  }),
                ),
              ]}
            />
            {scopes.status === "loading" && <Loading />}
            {scopes.status === "error" && <ErrorNotice error={scopes.error} />}
            {scopes.status === "ready" && !scopes.data.scopes.length && (
              <p className="muted small">
                {t(`modeling.links.${kind}NoScope`)}
              </p>
            )}
          </div>
        )}
      </div>
      <PropertyCombobox<LinkOption>
        className="responsibility-combobox"
        label={t(`modeling.links.${kind}Choose`)}
        searchLabel={t("modeling.links.search")}
        listLabel={t("modeling.links.targets")}
        loadOptions={loadOptions}
        onSelect={({ targetType, targetId }) =>
          onSelect({ targetType, targetId })
        }
        disabled={disabled}
        selectedIds={excluded.map(
          (item) => `${item.targetType}:${item.targetId}`,
        )}
        resetKey={`${documentId}:${kind}:${scope?.id ?? ""}`}
        renderIcon={(option) => (
          <LinkIndicator kind={option.targetType as LinkKind} />
        )}
      />
      <button
        type="button"
        className="responsibility-close"
        aria-label={t("modeling.links.cancel")}
        disabled={disabled}
        onClick={onCancel}
      >
        <X size={16} />
      </button>
    </div>
  );
}
/** One business link: kind, target, and the element of a diagram when one is aimed at. */
function LinkRow({
  link,
  organizationId,
  inheritedFrom,
  onOpenInventory,
  children,
}: {
  link: ProcessLink;
  organizationId: string | null;
  inheritedFrom?: string;
  onOpenInventory?: ((target: InventoryObjectTarget) => void) | undefined;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const kind = link.targetType as LinkKind;
  const element = link.targetElementId
    ? link.targetElementMissing
      ? t("modeling.links.elementMissing")
      : (link.targetElementLabel ?? "")
    : null;
  const caption =
    element ?? (kind === "external" ? externalSite(link) : link.inventoryName);
  const inherited =
    inheritedFrom !== undefined
      ? t("modeling.raci.inheritedFrom", {
          name: inheritedFrom || t("modeling.responsibilities.thisContainer"),
        })
      : null;
  const label =
    (element !== null
      ? t("modeling.links.processElement", {
          name: link.label,
          element,
        })
      : t(`modeling.links.${kind}`, { name: link.label })) +
    (inherited ? ` · ${inherited}` : "");
  const content = (
    <>
      <span className="responsibility-name">{link.label}</span>
      {caption && (
        <small
          className={`element-link-caption${element !== null ? " element-link-element" : ""}${kind === "external" ? " element-link-site" : ""}${link.targetElementMissing ? " is-missing" : ""}`}
        >
          {element !== null && <Crosshair size={10} aria-hidden="true" />}
          {caption}
        </small>
      )}
    </>
  );
  // An inventory object opens in the same panel; diagrams still navigate.
  const inventoryId = kind === "inventory" ? link.inventoryId : undefined;
  return (
    <PropertyRow
      className={`responsibility-row${inherited ? " responsibility-inherited" : ""}`}
    >
      <LinkIndicator kind={kind} label={t(`modeling.links.${kind}Kind`)} />
      {inventoryId && onOpenInventory ? (
        <button
          type="button"
          className="element-link-target element-link-open"
          aria-label={t("modeling.links.inventoryOpen", { name: label })}
          title={caption ? `${link.label} · ${caption}` : link.label}
          onClick={() =>
            onOpenInventory({
              inventoryId,
              objectId: link.targetId,
              label: link.label,
            })
          }
        >
          {content}
          <ChevronRight size={12} aria-hidden="true" />
        </button>
      ) : kind === "external" ? (
        <a
          className="element-link-target"
          href={externalLinkHref(link.url)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={label}
          title={link.url}
        >
          {content}
          <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      ) : (
        <a
          className="element-link-target"
          href={processLinkHref(link, organizationId)}
          aria-label={label}
          title={caption ? `${link.label} · ${caption}` : link.label}
        >
          {content}
          <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      )}
      {inherited && (
        <Lock size={10} aria-hidden="true">
          <title>{inherited}</title>
        </Lock>
      )}
      {children}
    </PropertyRow>
  );
}
/**
 * Optional refinement of a saved diagram link: one click on the target
 * button opens the elements of that diagram; "whole diagram" removes the target.
 */
function ElementTargetPicker({
  api,
  link,
  disabled,
  onSelect,
  onCancel,
}: {
  api: ApiClient;
  link: ProcessLink;
  disabled: boolean;
  onSelect: (targetElementId: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const { t, locale } = useI18n();
  const cursors = useRef<Map<number, string | null>>(new Map());
  const loadElements = useCallback(
    async (query: string, page: number, signal: AbortSignal) => {
      if (page === 1) cursors.current = new Map([[1, null]]);
      const after = cursors.current.get(page);
      const data = await api.request(
        `/api/v1/processes/${link.targetId}/document/elements?${new URLSearchParams(
          {
            kind: "node",
            limit: "20",
            ...(query ? { search: query } : {}),
            ...(after ? { after } : {}),
          },
        )}`,
        modelingElementsSchema,
        { signal },
      );
      cursors.current.set(page + 1, data.next);
      const items: ElementOption[] = data.elements.map((element) => {
        const title = shapeTitle(element.type, locale);
        return {
          id: element.id,
          label: element.label || title || element.semanticType || element.type,
          ...(title && element.label ? { caption: title } : {}),
        };
      });
      return {
        items:
          page === 1 && !query && link.targetElementId
            ? [
                {
                  id: WHOLE_DIAGRAM,
                  label: t("modeling.links.wholeDiagram"),
                  caption: t("modeling.links.wholeDiagramCaption"),
                },
                ...items,
              ]
            : items,
        hasNext: data.next !== null,
      };
    },
    [api, link.targetId, link.targetElementId, t],
  );
  return (
    <div className="responsibility-add-row element-link-add-row">
      <PropertyCombobox<ElementOption>
        className="responsibility-combobox"
        label={t("modeling.links.elementChoose", { name: link.label })}
        searchLabel={t("modeling.links.elementSearch")}
        listLabel={t("modeling.links.elements")}
        loadOptions={loadElements}
        defaultOpen
        onSelect={(option) =>
          onSelect(option.id === WHOLE_DIAGRAM ? null : option.id)
        }
        disabled={disabled}
        selectedIds={link.targetElementId ? [link.targetElementId] : []}
        resetKey={link.targetId}
        renderIcon={(option) =>
          option.id === WHOLE_DIAGRAM ? (
            <LinkIndicator kind="process" />
          ) : (
            <span className="responsibility-indicator link-indicator link-process">
              <Crosshair size={12} />
            </span>
          )
        }
      />
      <button
        type="button"
        className="responsibility-close"
        aria-label={t("modeling.links.cancelElement")}
        disabled={disabled}
        onClick={onCancel}
      >
        <X size={16} />
      </button>
    </div>
  );
}
/** A parent diagram: its name, the element linking here, and where it is inherited from. */
function ParentRow({
  source,
  inheritedFrom,
  organizationId,
}: ParentLink & { organizationId: string | null }) {
  const { t } = useI18n();
  const inherited =
    inheritedFrom !== undefined
      ? t("modeling.raci.inheritedFrom", { name: inheritedFrom })
      : null;
  return (
    <PropertyRow
      className={`responsibility-row element-link-parent${inherited ? " responsibility-inherited" : ""}`}
    >
      <span
        className="responsibility-indicator link-indicator link-process"
        title={t("modeling.links.parentKind")}
        aria-label={t("modeling.links.parentKind")}
      >
        <CornerLeftUp size={12} />
      </span>
      <a
        className="element-link-target"
        href={parentLinkHref(source, organizationId)}
        aria-label={
          t("modeling.links.parent", {
            name: source.processName,
            element: source.elementLabel,
          }) + (inherited ? ` · ${inherited}` : "")
        }
        title={`${source.processName} · ${source.elementLabel}`}
      >
        <span className="responsibility-name">{source.processName}</span>
        <small className="element-link-caption">{source.elementLabel}</small>
        <ArrowUpRight size={12} aria-hidden="true" />
      </a>
      {inherited && (
        <Lock size={10} aria-hidden="true">
          <title>{inherited}</title>
        </Lock>
      )}
    </PropertyRow>
  );
}
