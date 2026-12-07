import type { ReactNode, RefObject } from "react";
import type { LucideIcon } from "lucide-react";
import type { DiagramNode } from "@scalengi/modeling/core";
import type {
  DiagramInspectorPanel,
  ElementDecorationSource,
} from "@scalengi/modeling/react";
import type { ApiClient } from "../shared/api.js";
import type { LocalizedText } from "../shared/i18n/localized.js";

export type { LocalizedText };

/**
 * Contract between the Scalengi core and its optional extensions (ADR 0030).
 *
 * The core never imports an extension. The modules of the Core itself are compiled
 * in by two composition entries: `#scalengi/installed-extensions` for the shell
 * (navigation, pages, dashboard, settings) and
 * `#scalengi/installed-modeling-extensions`, loaded with the editor only so the
 * shell bundle stays small. The core edition resolves both to empty lists.
 * Separately distributed extensions are loaded at run time (`runtime.ts`). Organization switches (ADR 0029) still decide at runtime whether a
 * compiled extension is available: every contribution reads
 * `useOrganizationModules()` and must render nothing when disabled.
 */
export type ExtensionId = string;

export interface NavigationContribution {
  /** Page key, also the hash prefix: `#<page>`. */
  readonly page: string;
  /** In several languages when possible (ADR 0033); French is the fallback. */
  readonly label: LocalizedText;
  readonly icon: LucideIcon;
  /** Position inside the "Gestion" group; core entries use 0 and 100. */
  readonly order: number;
  /**
   * Access role permission needed to see this contribution (ADR 0032), such as
   * `inventory.browse`. Display only: the API re-checks every request.
   */
  readonly permission?: string;
}

export interface PageContext {
  readonly api: ApiClient;
  readonly organizationId: string;
  /** Current hash, `#page/...?query`. Parsed by the extension itself. */
  readonly hash: string;
}

export interface PageContribution {
  readonly page: string;
  /**
   * Access role permission needed to see this contribution (ADR 0032), such as
   * `inventory.browse`. Display only: the API re-checks every request.
   */
  readonly permission?: string;
  readonly render: (context: PageContext) => ReactNode;
}

export interface DashboardContribution {
  readonly id: string;
  /**
   * Access role permission needed to see this contribution (ADR 0032), such as
   * `inventory.read`. Display only: the API re-checks every request.
   */
  readonly permission?: string;
  readonly render: (context: { readonly api: ApiClient }) => ReactNode;
}

export interface SettingsContribution {
  /**
   * Hash section: `#settings/<section>`. Reserved to administrators, unless
   * `permission` names the access role permission that opens it.
   */
  readonly section: string;
  readonly permission?: string;
  readonly label: LocalizedText;
  /** Inserted after this core section. */
  readonly after: "catalogs" | "roles";
  readonly render: (context: {
    readonly api: ApiClient;
    readonly selectedType: string | null;
  }) => ReactNode;
}

/** What the editor lends to an extension. Never a privilege: the API rechecks every right. */
export interface ModelingHost {
  readonly api: ApiClient;
  readonly processId: string;
  readonly revision: number;
  readonly nodes: readonly DiagramNode[];
  readonly canvas: RefObject<HTMLDivElement | null>;
  /** The current user may write in the open mode. */
  readonly editing: boolean;
  readonly pending: boolean;
  readonly denied: boolean;
  readonly connected: boolean;
  readonly presenting: boolean;
  /** A form of the editor holds the mode (unsaved input). */
  readonly modeBlocked: boolean;
  readonly badges: boolean;
  /** A historical state is displayed: host and extensions must not offer writes. */
  readonly frozen: boolean;
  /** Increments after any business change; extensions reload their projections. */
  readonly changed: number;
  /** Extension currently owning the canvas, if any. */
  readonly activity: ExtensionId | null;
  readonly inspected: string | null;
  readonly selected: readonly string[];
  notifyChanged(): void;
  /**
   * Give the canvas to one extension: the canvas becomes read-only, host
   * dialogs close, the inspector and selection are released and any other
   * activity ends.
   */
  startActivity(id: ExtensionId, options?: ActivityOptions): void;
  endActivity(id: ExtensionId): void;
  releaseSelection(): void;
  /** Open the host inspector on an element (or let the active extension consume it). */
  inspect(elementId: string): void;
  /** Center an element, or the whole document when omitted. */
  focus(elementId?: string | null): void;
  setFrozen(id: ExtensionId, frozen: boolean): void;
}

export interface ActivityOptions {
  /** Switch to visualization (historical views). */
  readonly view?: boolean;
  /** Force business badges on. */
  readonly badges?: boolean;
  /** Close the RACI matrix (bottom panels cannot share the screen). */
  readonly closeMatrix?: boolean;
}

/** Behaviour of the editor while an extension owns the canvas. */
export interface ActivityPolicy {
  /** Blocks mode changes and presentation. */
  readonly exclusive: boolean;
  /**
   * Visualization only: editing cannot be chosen while active, but the mode
   * control stays usable (historical views). Otherwise an exclusive activity
   * disables the control.
   */
  readonly viewOnly?: boolean;
  /** Hide toolbar actions of the reading dock. */
  readonly hideToolbar?: boolean;
  /** Keep the activity when the host inspects another element. */
  readonly keepOnInspect?: boolean;
  /** Class added to the editor surface. */
  readonly surfaceClass?: string;
  /** Return true when the selection change is consumed. */
  readonly onSelect?: (ids: readonly string[]) => boolean;
  /** Return true when an inspection request is consumed. */
  readonly onInspect?: (elementId: string) => boolean;
}

export interface ElementTarget {
  readonly documentId: string;
  readonly elementId: string;
  readonly kind: "node" | "edge";
}

export interface ModelingContribution {
  /** Labelled action in the top-right management bar. */
  readonly header?: ReactNode;
  /** Icon actions of the drawing and reading docks. */
  readonly toolbar?: ReactNode;
  readonly decorations?: ElementDecorationSource | null;
  /** Replaces every other decoration (historical view). */
  readonly exclusiveDecorations?: ElementDecorationSource | null;
  readonly error?: unknown;
  /** Section of the element properties and of the visualization inspector. */
  readonly elementSection?: (target: ElementTarget) => ReactNode;
  /** Content of the single right panel, only used while this activity is active. */
  readonly inspectorPanel?: DiagramInspectorPanel;
  /** Short instruction shown above the canvas. */
  readonly notice?: ReactNode;
  /**
   * Floating content positioned by the extension inside the canvas (absolute,
   * relative to `host.canvas`), such as a quick comment bubble.
   */
  readonly canvasPopover?: ReactNode;
  /** Bottom panel, rendered below the canvas. */
  readonly overlay?: ReactNode;
  /** Only read while this extension owns the canvas. */
  readonly activity?: ActivityPolicy;
}

export interface ModelingExtension {
  readonly id: ExtensionId;
  /**
   * Called on every editor render, always in the same order (the installed
   * list is a constant): it may use React hooks and must follow their rules.
   */
  readonly useContribution: (host: ModelingHost) => ModelingContribution;
}

/** Inventory object form lent to an extension. Never a privilege: the API rechecks every right. */
export interface InventoryObjectHost {
  readonly api: ApiClient;
  readonly inventoryId: string;
  readonly objectId: string;
  /** False while the object is being created. */
  readonly exists: boolean;
  readonly attributes: readonly {
    readonly id: string;
    readonly label: string;
    readonly type: string;
  }[];
  readonly canEdit: boolean;
  onChanged(): void;
}

export interface InventoryObjectContribution {
  /** Replaces the input of an attribute whose value the extension provides. */
  readonly attribute?: (attributeId: string, label: string) => ReactNode | null;
  readonly section?: ReactNode;
}

/** One permission declared in the extension's server manifest (ADR 0032). */
export interface PermissionContribution {
  /** Key of the manifest, such as `data.read`. */
  readonly key: string;
  readonly label: LocalizedText;
  readonly hint?: LocalizedText;
}

/** The extension's permissions, shown as one family of the access role matrix. */
export interface PermissionFamilyContribution {
  readonly label: LocalizedText;
  readonly items: readonly PermissionContribution[];
}

export interface WebExtension {
  readonly id: ExtensionId;
  /**
   * Called on every object form render, always in the same order (the installed
   * list is a constant): it may use React hooks and must follow their rules.
   */
  readonly useInventoryObject?: (
    host: InventoryObjectHost,
  ) => InventoryObjectContribution;
  readonly navigation?: readonly NavigationContribution[];
  readonly pages?: readonly PageContribution[];
  readonly dashboard?: readonly DashboardContribution[];
  readonly settings?: readonly SettingsContribution[];
  /** Labels of the permissions declared by the server manifest; keys stay authoritative there. */
  readonly permissions?: PermissionFamilyContribution;
  /**
   * Name and description of the module in Settings → Modules, in several languages.
   * They replace the plain strings of the server manifest once the interface is loaded.
   */
  readonly module?: {
    readonly title: LocalizedText;
    readonly description: LocalizedText;
  };
}

/**
 * Default export of the interface module of a separately distributed extension,
 * loaded at run time from `/extensions/<id>/` (ADR 0031).
 */
export interface RuntimeExtension {
  readonly id: ExtensionId;
  readonly extension?: WebExtension;
  /** Editor contributions, fetched with the editor rather than with the shell. */
  readonly loadModeling?: () => Promise<ModelingExtension>;
}
