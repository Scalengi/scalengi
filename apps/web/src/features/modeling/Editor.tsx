import { CanvasFeedback } from "./CanvasFeedback.js";
import type { DiagramSession } from "@scalengi/modeling/core";
import type {
  DiagramInspectorPanel,
  DiagramViewportRequest,
  LocalPresence,
} from "@scalengi/modeling/react";
import {
  CollaborativeDiagramProvider,
  DiagramCanvas,
  DiagramInspector,
  DiagramPalette,
  AnimatedSurface,
} from "@scalengi/modeling/react";
import type { ProcessContext } from "@scalengi/contracts";
import { processContextSchema, processDraftSchema } from "@scalengi/contracts";
import {
  PanelLeftClose,
  PanelLeftOpen,
  Download,
  Upload,
  ShieldUser,
  Stamp,
  History,
  Share2,
  SquarePen,
  Tags,
} from "lucide-react";
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type {
  ActivityOptions,
  ElementTarget,
  ExtensionId,
  ModelingHost,
} from "../../extensions/contract.js";
import { useModelingContributions } from "../../extensions/modeling.js";
import { statusLabels } from "../../shared/labels.js";
import { useFullscreen } from "../../shared/use-fullscreen.js";
import type { WorkspaceMode } from "../../shared/workspace-mode/public.js";
import {
  WorkspaceModeBoundary,
  WorkspaceModeControl,
  workspaceModePolicy,
} from "../../shared/workspace-mode/public.js";
import { autoLayout } from "./auto-layout.js";
import { DrawingToolbar } from "./DrawingToolbar.js";
import { EmptyCanvasHint } from "./EmptyCanvasHint.js";
import { ElementInspector } from "./ElementInspector.js";
import {
  InventoryObjectStack,
  type InventoryObjectTarget,
} from "./InventoryObjectProperties.js";
import { ElementResponsibilities } from "./ElementResponsibilities.js";
import { presentationSteps } from "./presentation.js";
import { PresentationControls } from "./PresentationControls.js";
import {
  PresentationAside,
  readAsides,
  saveAsides,
  type PresentationAsides,
  type PresentationLink,
} from "./PresentationAside.js";
import { ProcessMetadata } from "./ProcessMetadata.js";
import { ProcessDeletion } from "./ProcessDeletion.js";
import { ProcessPlacement } from "./ProcessPlacement.js";
import {
  numberIn,
  ProcessChildren,
  ProcessOrder,
  processPath,
  useHierarchy,
} from "./ProcessHierarchy.js";
import { ProcessFavorite } from "./ProcessFavorite.js";
import { useMetadataDraft } from "./use-metadata-draft.js";
import { ReadingToolbar } from "./ReadingToolbar.js";

import "@scalengi/modeling/style.css";
import type { ApiClient } from "../../shared/api.js";
import { ApiError } from "../../shared/api.js";
import { HostSlot, PackageMount } from "../../shared/package-ui.js";
import { TooltipButton } from "../../shared/TooltipButton.js";
import { useAdministrator, useCan } from "../../shared/access.js";
import { useI18n } from "../../shared/i18n/public.js";
import { AnchoredPopover } from "../../shared/AnchoredPopover.js";
import { Loading } from "../../shared/ui.js";
import type { CanvasBadge } from "./canvas-badges.js";
import { DraftBanner } from "./DraftBanner.js";
import { VersionPicker, type ShownVersion } from "./VersionPicker.js";
import { ValidationMenu } from "./ValidationMenu.js";
import { Unarchive } from "./Unarchive.js";
import {
  CompareCanvas,
  CompareChanges,
  type CompareTarget,
  useComparison,
} from "./Comparison.js";
import { ProposalReview } from "./ProposalReview.js";
import { ElementLinks, type ParentLink } from "./ElementLinks.js";
import { processLinkSourcesSchema } from "@scalengi/contracts";
import { useResource } from "../../shared/use-resource.js";
import { inheritedLinks } from "./link-inheritance.js";
import { prefetchProcess } from "./load-process.js";
import { sceneTransition } from "./transition.js";
import logo from "../../assets/logo-scalengi.png";
import { useShellNavigation } from "../../shared/shell-navigation.js";
import { usePaletteSize } from "./use-palette-size.js";
import { guidedRegistry, registry } from "./registry.js";

// Occasional panels load on first use: the editor chunk keeps only the canvas
// path, and the export dialog brings the XML codecs and image capture with it.
const ProcessExport = lazy(() =>
  import("./ProcessExport.js").then((module) => ({
    default: module.ProcessExport,
  })),
);
const CanvasImport = lazy(() =>
  import("./CanvasImport.js").then((module) => ({
    default: module.CanvasImport,
  })),
);
const ProcessSharing = lazy(() =>
  import("./ProcessSharing.js").then((module) => ({
    default: module.ProcessSharing,
  })),
);
const ProcessVersions = lazy(() =>
  import("./ProcessVersions.js").then((module) => ({
    default: module.ProcessVersions,
  })),
);
const RestoreFromComparison = lazy(() =>
  import("./ProcessVersions.js").then((module) => ({
    default: module.RestoreFromComparison,
  })),
);
const RaciMatrixPanel = lazy(() =>
  import("./RaciMatrixPanel.js").then((module) => ({
    default: module.RaciMatrixPanel,
  })),
);
import "./style.css";
import { useCanvasDecorations } from "./use-canvas-decorations.js";
import { useEditorConnection } from "./use-editor-connection.js";

type HostPanel =
  "metadata" | "sharing" | "export" | "import" | "versions" | "review";

/**
 * Process editor of the core. Optional modules (Telemetry, Cases, Feedback…)
 * contribute through the extension contract only (ADR 0030): this file never
 * imports them.
 */
export function Editor({
  api,
  session,
  storageKey,
  initialContext,
  returnTo,
  showMinimap = false,
  alignmentGuides = true,
  favoriteShapeIds,
  onFavoriteShapeIdsChange,
  initialElement,
  initialPresentation = false,
  initialEdit = false,
  arrival = "arrive",
  cameFromRoute,
  surface: routeSurface,
  onOpenDraft,
  onShow,
}: {
  api: ApiClient;
  session: DiagramSession;
  storageKey: string;
  initialContext: ProcessContext;
  returnTo: string;
  showMinimap?: boolean;
  alignmentGuides?: boolean;
  favoriteShapeIds?: readonly string[];
  onFavoriteShapeIdsChange?: (ids: readonly string[]) => void;
  /** Element opened in the properties panel on arrival (`element` in the route). */
  initialElement?: string | undefined;
  /** Arrival from a linked diagram during a presentation (`present` in the route). */
  initialPresentation?: boolean;
  /** A diagram just created opens ready to draw (`mode=edit` in the route). */
  initialEdit?: boolean;
  /** How the camera enters on a presentation arrival: down from a parent, or back up. */
  arrival?: "arrive" | "emerge";
  /** The parent diagram and element a presentation dived from. */
  cameFromRoute?: { processId: string; elementId: string } | undefined;
  /** Element that outlives this editor (the route): fullscreen stays on it. */
  surface?: RefObject<HTMLElement | null>;
  /** Leaves the published version for the draft, in edit mode (ADR 0043). */
  onOpenDraft?: () => void;
  /** Reads the published version or the draft, in reading mode. */
  onShow?: (next: ShownVersion) => void;
}) {
  const surface = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 650px)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(max-width: 650px)");
    const changed = () => setCompact(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);

  const fullscreen = useFullscreen(routeSurface ?? surface, {
    keepOnUnmount: routeSurface !== undefined,
  });
  const [presenting, setPresenting] = useState(false);
  /** Inventory objects opened in the presentation's side card, most recent last. */
  const [presentationObjects, setPresentationObjects] = useState<
    readonly InventoryObjectTarget[]
  >([]);
  // Role ceiling (ADR 0032): `editable` and `manageable` already include it server-side;
  // export and versions are explained here, the API still checks every write.
  const can = useCan();
  const administrator = useAdministrator();
  const { t } = useI18n();
  const canExport = can("process.export");
  const [focused, setFocused] = useState<string | null>(null);
  const [viewportRequest, setViewportRequest] =
    useState<DiagramViewportRequest>();
  const [restoreTarget, setRestoreTarget] = useState<number | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const versionsTrigger = useRef<HTMLButtonElement>(null);
  const sharingTrigger = useRef<HTMLButtonElement>(null);
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const importTrigger = useRef<HTMLButtonElement>(null);
  const raciTrigger = useRef<HTMLButtonElement>(null);
  const raciFocusOnClose = useRef(false);
  const [raciOpen, setRaciOpen] = useState(false);
  const [raciHeight, setRaciHeight] = useState(() =>
    window.innerWidth < 600 ? 220 : 300,
  );
  const [responsibilitiesChanged, setResponsibilitiesChanged] = useState(0);
  const [inspectedElement, setInspectedElement] = useState<string | null>(null);
  /** The linked object a canvas badge opened, in the inspector. */
  const [badgeObject, setBadgeObject] = useState<{
    elementId: string;
    inventoryId: string;
    objectId: string;
  } | null>(null);
  const refreshResponsibilities = useCallback(
    () => setResponsibilitiesChanged((value) => value + 1),
    [],
  );
  function closeRaci() {
    raciFocusOnClose.current = true;
    setRaciOpen(false);
  }
  useEffect(() => {
    // The reading dock can be replaced by the editing dock when a panel closes.
    if (raciFocusOnClose.current && !raciOpen) {
      raciTrigger.current?.focus();
      raciFocusOnClose.current = false;
    }
  }, [raciOpen]);
  const [context, setContext] = useState(initialContext);
  // Place in the catalog hierarchy (path, number, sub-diagrams).
  const { hierarchy, reload: reloadHierarchy } = useHierarchy(
    api,
    context.process.catalogId,
  );
  const processNumber = numberIn(hierarchy, context.process.id);
  const metadata = useMetadataDraft(storageKey, context.process);
  // A diagram opens for reading; editing is one click away for those allowed.
  const [requestedMode, setRequestedMode] = useState<WorkspaceMode>(() =>
    initialEdit && initialContext.editable ? "edit" : "view",
  );
  const [modeBlocks, setModeBlocks] = useState(0);
  const blockMode = useCallback(() => {
    setModeBlocks((count) => count + 1);
    return () => setModeBlocks((count) => count - 1);
  }, []);

  const [panel, setPanel] = useState<HostPanel | null>(null);
  /** Extension owning the canvas (tracking, picking, thread…). */
  const [activity, setActivity] = useState<ExtensionId | null>(null);
  const [frozenBy, setFrozenBy] = useState<ReadonlySet<ExtensionId>>(
    () => new Set(),
  );
  const frozen = frozenBy.size > 0;
  const { error, setError, denied, setDenied, connection, live } =
    useEditorConnection(api, session);
  const [storageFailed, setStorageFailed] = useState(false);
  // Business badges stay folded until the reader asks for them.
  const [badgesEnabled, setBadgesEnabled] = useState(false);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  // "Wait for the save" hint of a subprocess badge, gone once nothing is pending.
  const [waitHint, setWaitHint] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!state.pending.length) setWaitHint(null);
  }, [state.pending.length]);
  const selection = useRef<readonly string[]>([]);
  const [selected, setSelected] = useState<readonly string[]>([]);
  // A writer reading the published version edits by opening the draft.
  // An archived diagram is read only: no draft to open, for managers either.
  const draftBehind =
    context.reading === "published" &&
    context.level !== "view" &&
    context.process.status !== "archived" &&
    onOpenDraft !== undefined;
  /** The canvas split in two: the published version and what it is compared with. */
  const [comparing, setComparing] = useState<CompareTarget | null>(null);
  const mode = workspaceModePolicy(requestedMode, {
    editable:
      draftBehind || (context.editable && (!live.connected || live.editable)),
    manageable: context.manageable,
    connected: live.connected && restoreTarget === null,
    denied,
  });
  const releaseSelection = useCallback(() => {
    setSelected([]);
    selection.current = [];
    connection.publishPresence({ selectedElementIds: [] });
  }, [connection]);
  const focusElement = useCallback(
    (
      elementId?: string | null,
      effect?: DiagramViewportRequest["effect"],
      onComplete?: () => void,
      onStart?: () => void,
    ) => {
      setViewportRequest((previous) => ({
        key: (previous?.key ?? 0) + 1,
        ...(elementId ? { nodeId: elementId } : {}),
        ...(effect ? { effect } : {}),
        ...(onComplete ? { onComplete } : {}),
        ...(onStart ? { onStart } : {}),
      }));
    },
    [],
  );
  const startActivity = useCallback(
    (id: ExtensionId, options: ActivityOptions = {}) => {
      releaseSelection();
      setPanel(null);
      setInspectedElement(null);
      if (options.closeMatrix) setRaciOpen(false);
      if (options.view) setRequestedMode("view");
      if (options.badges) setBadgesEnabled(true);
      setActivity(id);
    },
    [releaseSelection],
  );
  const endActivity = useCallback((id: ExtensionId) => {
    setActivity((current) => (current === id ? null : current));
  }, []);
  const setFrozen = useCallback((id: ExtensionId, value: boolean) => {
    setFrozenBy((current) => {
      if (current.has(id) === value) return current;
      const next = new Set(current);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Contributions are read by callbacks created before them in the render.
  const contributionsRef = useRef<ReturnType<typeof useModelingContributions>>(
    [],
  );
  const activePolicy = () =>
    contributionsRef.current.find((entry) => entry.id === activity)?.activity;
  const inspectElement = useCallback(
    (elementId: string) => {
      const policy = contributionsRef.current.find(
        (entry) => entry.id === activity,
      )?.activity;
      if (policy?.onInspect?.(elementId)) return;
      if (activity && !policy?.keepOnInspect) setActivity(null);
      setPanel((current) => (current === "metadata" ? null : current));
      setInspectedElement(elementId);
      releaseSelection();
    },
    [activity, releaseSelection],
  );
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !initialElement) return;
    arrived.current = true;
    if (initialPresentation) return;
    if (
      state.document.nodes.some((node) => node.id === initialElement) ||
      state.document.edges.some((edge) => edge.id === initialElement)
    ) {
      inspectElement(initialElement);
      // A link to one element opens the diagram on it.
      if (state.document.nodes.some((node) => node.id === initialElement))
        focusElement(initialElement);
    }
  }, [
    initialElement,
    initialPresentation,
    inspectElement,
    focusElement,
    state.document,
  ]);
  const host: ModelingHost = {
    api,
    processId: state.document.id,
    revision: state.revision,
    nodes: state.document.nodes,
    canvas,
    editing: mode.editing,
    pending: state.pending.length > 0,
    denied,
    connected: live.connected,
    presenting,
    modeBlocked: modeBlocks > 0,
    badges: badgesEnabled,
    frozen,
    changed: responsibilitiesChanged,
    activity,
    inspected: inspectedElement,
    selected,
    notifyChanged: refreshResponsibilities,
    startActivity,
    endActivity,
    releaseSelection,
    inspect: inspectElement,
    focus: focusElement,
    setFrozen,
  };
  const contributions = useModelingContributions(host);
  contributionsRef.current = contributions;
  const active = contributions.find((entry) => entry.id === activity);
  const policy = active?.activity;
  const exclusive = policy?.exclusive === true;
  useEffect(() => {
    // A module disabled during the session withdraws its activity.
    if (activity && !policy) setActivity(null);
  }, [activity, policy]);

  function closeInspector() {
    if (panel === "versions") {
      setPanel(null);
      versionsTrigger.current?.focus();
      return;
    }
    setPanel(null);
    canvas.current
      ?.querySelector<HTMLButtonElement>('[aria-controls="process-inspector"]')
      ?.focus();
  }
  useEffect(() => {
    if (
      (panel === "metadata" &&
        (!context.editable || requestedMode === "view")) ||
      (panel === "sharing" && (!context.manageable || requestedMode === "view"))
    )
      setPanel(null);
  }, [context.editable, context.manageable, requestedMode, panel]);
  useEffect(() => {
    if (panel !== "versions") return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(":popover-open")
      ) {
        setPanel(null);
        versionsTrigger.current?.focus();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [panel]);
  const activateBadge = useCallback(
    (elementId: string, badge: CanvasBadge) => {
      if (!badge.targetId) {
        inspectElement(elementId);
        return;
      }
      if (session.getSnapshot().pending.length) {
        // Not a save failure: a hint in the canvas status, the save keeps going.
        setWaitHint({ text: t("modeling.editor.subprocessWait") });
        return;
      }
      const targetId = badge.targetId;
      const element = badge.targetElementId
        ? `&element=${encodeURIComponent(badge.targetElementId)}`
        : "";
      if (badge.type === "inventory" && badge.inventoryId && presenting) {
        // The presentation keeps going: the object shows in its side card.
        setPresentationObjects([
          { inventoryId: badge.inventoryId, objectId: targetId },
        ]);
        return;
      }
      if (badge.type === "inventory" && badge.inventoryId) {
        // The object opens read-only beside the diagram; the
        // Inventories area stays a link for those who may browse it.
        setBadgeObject({
          elementId,
          inventoryId: badge.inventoryId,
          objectId: targetId,
        });
        inspectElement(elementId);
        return;
      }
      void api
        .request(`/api/v1/processes/${targetId}/context`, processContextSchema)
        .then(() => {
          if (session.getSnapshot().pending.length) return;
          location.hash = `#modeling/${targetId}?organizationId=${api.organizationId}&returnTo=${encodeURIComponent(returnTo)}${element}`;
        })
        .catch(setError);
    },
    [api, session, returnTo, inspectElement, t, presenting],
  );
  // Another object, the overview or the end of the presentation closes the card.
  useEffect(() => setPresentationObjects([]), [focused, presenting]);
  const decorations = useCanvasDecorations({
    api,
    session,
    revision: state.revision,
    changed: responsibilitiesChanged,
    denied,
    enabled: true,
    visible: badgesEnabled,
    frozen,
    onActivate: activateBadge,
    extensions: contributions,
  });
  const canvasReadOnly = activity !== null || !mode.editing;
  // The draft drives the Versions panel, the banner and the validator's review.
  // Readers get 403: none of them shows.
  // A validator without writing rights reads the draft only while it waits for them.
  const [decidedOnly, setDecidedOnly] = useState(false);
  const loadDraft = useCallback(
    (signal: AbortSignal) => {
      void state.revision;
      void context.process.version;
      return context.history && !decidedOnly
        ? api
            .request(
              `/api/v1/processes/${context.process.id}/draft`,
              processDraftSchema,
              { signal },
            )
            .catch(() => null)
        : Promise.resolve(null);
    },
    [
      api,
      context.history,
      context.process.id,
      context.process.version,
      decidedOnly,
      state.revision,
    ],
  );
  const draftResource = useResource(loadDraft, true);
  const draft =
    draftResource.state.status === "ready" ? draftResource.state.data : null;
  const reviewable = draft?.progress?.canDecide === true;
  // The orange mark is for the people a step names, not for every administrator.
  const awaitsMe = reviewable && draft?.progress?.asAdministrator !== true;
  /** The validation menu, above the toolbar in both modes (owner review 2026-12-11). */
  const [validationOpen, setValidationOpen] = useState(false);
  /** Comparing reads: from edit mode it goes back to reading first. */
  // Only a saved version offers its restore; comparing the draft with the
  // published version is just a comparison (owner review 2026-12-11).
  const restorable = (target: CompareTarget) =>
    target.kind === "version" ? target : null;
  const consult = (target: CompareTarget) => {
    if (mode.editing) setRequestedMode("view");
    setValidationOpen(false);
    setInspectedElement(null);
    setComparing(target);
  };
  /** After a decision: back to the diagram, the draft read again. */
  /** The proposal was replaced while a validator decided: say so on the new one. */
  const [replaced, setReplaced] = useState<unknown>(null);
  const stale = (cause: unknown) => {
    setReplaced(cause);
    draftResource.reload();
    comparison.reload();
  };
  useEffect(() => {
    if (!comparing && panel !== "review") setReplaced(null);
  }, [comparing, panel]);
  const decided = () => {
    setReplaced(null);
    setPanel(null);
    setComparing(null);
    if (draft && !draft.editable && !draft.manageable) setDecidedOnly(true);
    else draftResource.reload();
    void refreshContext();
  };
  useEffect(() => {
    // Versions, review and comparison belong to reading: editing closes them.
    if (!mode.editing) return;
    setComparing(null);
    setPanel((current) =>
      current === "versions" || current === "review" ? null : current,
    );
  }, [mode.editing]);
  const comparison = useComparison(
    api,
    context.process.id,
    comparing,
    state.revision,
  );
  useEffect(() => {
    connection.setEditing(!canvasReadOnly);
    if (!context.editable || (live.connected && !live.editable) || denied)
      setRequestedMode("view");
  }, [
    connection,
    canvasReadOnly,
    mode.mode,
    context.editable,
    live.connected,
    live.editable,
    denied,
  ]);
  function changeMode(next: WorkspaceMode) {
    if (
      exclusive ||
      state.pending.length ||
      panel ||
      modeBlocks ||
      presenting ||
      !mode.canChooseEdit
    )
      return;
    if (draftBehind) {
      if (next === "edit") onOpenDraft();
      return;
    }
    connection.setEditing(next === "edit");
    setInspectedElement(null);
    setSelected([]);
    selection.current = [];
    connection.publishPresence({ selectedElementIds: [] });
    setRequestedMode(next);
  }
  const steps = useMemo(
    () => presentationSteps(state.document, registry),
    [state.document],
  );
  const focusPresentation = useCallback(
    (
      id: string,
      effect?: DiagramViewportRequest["effect"],
      onComplete?: () => void,
      onStart?: () => void,
    ) => {
      setFocused(id);
      focusElement(id, effect, onComplete, onStart);
      connection.publishPresence({ selectedElementIds: [id] });
      setInspectedElement((current) => (current ? id : null));
    },
    [connection, focusElement],
  );
  const canPresent =
    mode.canConsult &&
    !exclusive &&
    !state.pending.length &&
    panel === null &&
    modeBlocks === 0 &&
    steps.length > 0;
  function startPresentation(
    effect?: DiagramViewportRequest["effect"],
    first?: string | null,
    onComplete?: () => void,
    onStart?: () => void,
  ) {
    if (!canPresent) return;
    connection.setEditing(false);
    setRequestedMode("view");
    setRaciOpen(false);
    setInspectedElement(null);
    setSelected([]);
    selection.current = [];
    setPresenting(true);
    if (first === null) {
      // `null` opens on the overview: the whole diagram is framed.
      setFocused(null);
      connection.publishPresence({ selectedElementIds: [] });
      focusElement(null, effect, onComplete, onStart);
      return;
    }
    focusPresentation(
      steps.find((s) => s.id === (first ?? inspectedElement ?? selected[0]))
        ?.id ??
        steps.find((s) => !s.previous.length)?.id ??
        steps[0]!.id,
      effect,
      onComplete,
      onStart,
    );
  }
  // The side cards of the presentation and the dive into a linked diagram.
  const [asides, setAsides] = useState<PresentationAsides>(readAsides);
  const toggleAside = useCallback((side: keyof PresentationAsides) => {
    setAsides((current) => {
      const next = { ...current, [side]: !current[side] };
      saveAsides(next);
      return next;
    });
  }, []);
  const [entering, setEntering] = useState<{
    label: string;
    up?: boolean;
  } | null>(null);
  // Parents of this diagram: elements of other diagrams linking here.
  const loadSources = useCallback(
    (signal: AbortSignal) =>
      api.request(
        `/api/v1/processes/${state.document.id}/link-sources`,
        processLinkSourcesSchema,
        { signal },
      ),
    [api, state.document.id],
  );
  const sourcesResource = useResource(loadSources, true);
  useEffect(() => {
    const timer = setInterval(sourcesResource.reload, 15000);
    return () => clearInterval(timer);
  }, [sourcesResource.reload]);
  const sources = useMemo(
    () =>
      sourcesResource.state.status === "ready"
        ? sourcesResource.state.data.sources
        : [],
    [sourcesResource.state],
  );
  /**
   * Parents shown for an element: links aiming at it, then links to the whole
   * diagram, which every element inherits (the diagram is its outermost
   * container). The overview shows every parent.
   */
  const parentsFor = useCallback(
    (elementId: string | null): ParentLink[] =>
      elementId === null
        ? sources.map((source) => ({ source }))
        : [
            ...sources
              .filter((source) => source.targetElementId === elementId)
              .map((source) => ({ source })),
            ...sources
              .filter((source) => !source.targetElementId)
              .map((source) => ({
                source,
                inheritedFrom: context.process.name,
              })),
          ],
    [sources, context.process.name],
  );
  // Going back up returns to the element this diagram was entered from.
  const cameFrom = useMemo<ParentLink | undefined>(() => {
    if (!cameFromRoute) return undefined;
    const source = sources.find(
      (item) => item.processId === cameFromRoute.processId,
    );
    return source
      ? { source: { ...source, elementId: cameFromRoute.elementId } }
      : undefined;
  }, [cameFromRoute, sources]);
  const openDiagram = useCallback(
    (link: PresentationLink, from?: string) => {
      if (link.targetType !== "process" || entering) return;
      const element =
        link.targetElementId && !link.targetElementMissing
          ? `&element=${encodeURIComponent(link.targetElementId)}`
          : "";
      const dive = from ?? focused ?? link.elementId;
      const origin = `&from=${state.document.id}&fromElement=${encodeURIComponent(dive)}`;
      const go = () => {
        location.hash = `#modeling/${link.targetId}?organizationId=${api.organizationId}&returnTo=${encodeURIComponent(returnTo)}&present=1${element}${origin}`;
      };
      setEntering({ label: link.label });
      // Loaded during the dive; a cover fades in over its last part, so the
      // route switch underneath is never seen.
      prefetchProcess(api.readingPublished(), link.targetId);
      sceneTransition.begin();
      // The camera dives into the object, then the next diagram takes over.
      if (from) setFocused(from);
      focusElement(dive, "dive", go);
    },
    [api, returnTo, focused, focusElement, entering, state.document.id],
  );
  /** Back up to a parent: the camera rises, the parent emerges from its element. */
  const goUp = useCallback(
    (parent: ParentLink) => {
      if (entering) return;
      const { processId, elementId } = parent.source;
      const go = () => {
        location.hash = `#modeling/${processId}?organizationId=${api.organizationId}&returnTo=${encodeURIComponent(returnTo)}&present=1&via=up&element=${encodeURIComponent(elementId)}`;
      };
      setEntering({ label: parent.source.processName, up: true });
      prefetchProcess(api.readingPublished(), processId);
      sceneTransition.begin();
      focusElement(null, "rise", go);
    },
    [api, returnTo, focusElement, entering],
  );
  // Diagrams entered by "Next" at the end of a chain: the object's own, else
  // those inherited from its containers.
  const presentationDiagrams = useMemo(() => {
    if (!focused) return [];
    const own = (decorations.projection?.links ?? []).filter(
      (link) => link.elementId === focused && link.targetType === "process",
    );
    return own.length
      ? own
      : inheritedLinks(
          state.document,
          registry,
          decorations.projection,
          focused,
        )
          .map(({ link }) => link)
          .filter((link) => link.targetType === "process");
  }, [focused, decorations.projection, state.document]);
  const arrivedPresenting = useRef(false);
  useEffect(() => {
    if (!initialPresentation || arrivedPresenting.current || !canPresent)
      return;
    arrivedPresenting.current = true;
    // A reload after the presentation opens the diagram normally.
    const url = new URL(location.href);
    for (const name of ["present", "via", "from", "fromElement"])
      url.hash = url.hash.replace(
        new RegExp(`([?&])${name}=[^&]*(&|$)`),
        (_, lead, tail) => (tail ? lead : ""),
      );
    history.replaceState(history.state, "", url);
    // The camera starts high above the destination, the cover lifts, and the
    // camera zooms in onto the linked element or the whole diagram.
    // A link to the whole diagram arrives on the overview, never on a step.
    startPresentation(arrival, initialElement ?? null, undefined, () =>
      sceneTransition.reveal(),
    );
    // startPresentation reads the current render; it runs once on arrival.
  });
  useEffect(() => {
    // A diagram that cannot be presented (empty, rights) still lifts the cover.
    if (!initialPresentation) return;
    const timer = setTimeout(() => sceneTransition.reveal(), 2500);
    return () => clearTimeout(timer);
  }, [initialPresentation]);
  useEffect(() => {
    // The single diagram "Next" would enter is fetched ahead, so the entry is instant.
    const only = presentationDiagrams.length === 1 && presentationDiagrams[0];
    if (presenting && only)
      prefetchProcess(api.readingPublished(), only.targetId);
    if (presenting && cameFrom)
      prefetchProcess(api.readingPublished(), cameFrom.source.processId);
  }, [presenting, presentationDiagrams, cameFrom, api]);
  const exitPresentation = useCallback(() => {
    fullscreen.exit();
    setPresenting(false);
    setEntering(null);
    setFocused(null);
    connection.publishPresence({ selectedElementIds: [] });
    setInspectedElement(null);
    focusElement();
  }, [fullscreen.exit, connection, focusElement]);
  useEffect(() => {
    if (denied) {
      exitPresentation();
    }
  }, [denied, exitPresentation]);
  useEffect(() => {
    if (presenting && focused && !steps.some((s) => s.id === focused)) {
      if (steps[0]) focusPresentation(steps[0].id);
      else setFocused(null);
    }
  }, [presenting, focused, steps, focusPresentation]);
  const onPresence = useCallback(
    (presence: LocalPresence) => {
      connection.publishPresence(presence);
    },
    [connection],
  );
  const onSelectionChange = useCallback(
    (ids: readonly string[]) => {
      if (activePolicy()?.onSelect?.(ids)) return;
      const target = ids[0];
      if (target) {
        setPanel((current) => (current === "metadata" ? null : current));
      }
      if (selection.current.join("\0") !== ids.join("\0")) {
        setPanel((current) => (current === "metadata" ? null : current));
        if (!presenting)
          setInspectedElement(mode.mode === "view" ? (ids[0] ?? null) : null);
        selection.current = ids;
      }
      setSelected(ids);
      const id = ids[0];
      if (presenting && id && steps.some((step) => step.id === id))
        focusPresentation(id);
    },
    // activePolicy reads the latest contributions through a ref.
    [mode.mode, activity, presenting, steps, focusPresentation],
  );
  // Presence is for editing: reading shows nobody, and only those editing show.
  const editors = mode.editing
    ? live.participants.filter(
        (peer) =>
          peer.sessionId === live.sessionId || peer.presence.editing !== false,
      )
    : [];
  const peers = editors.filter((peer) => peer.sessionId !== live.sessionId);
  const inspectedNode = state.document.nodes.find(
    (node) => node.id === inspectedElement,
  );
  const inspected = [...state.document.nodes, ...state.document.edges].find(
    (element) => element.id === inspectedElement,
  );
  /** Extension sections of one element, in composition order. */
  const elementSections = (target: ElementTarget) =>
    contributions.map((entry) =>
      entry.elementSection ? (
        <Fragment key={entry.id}>{entry.elementSection(target)}</Fragment>
      ) : null,
    );
  const businessPanel: DiagramInspectorPanel | undefined = denied
    ? undefined
    : comparing
      ? {
          title: t("modeling.compare.title"),
          label: t("modeling.compare.title"),
          closeLabel: t("modeling.compare.close"),
          id: "process-compare-inspector",
          onClose: () => setComparing(null),
          content: (
            <HostSlot>
              <div className="modeling-inspector-content">
                <CompareChanges
                  comparison={comparison}
                  target={comparing}
                  revision={state.revision}
                >
                  {restorable(comparing) &&
                    draft &&
                    ((draft.editable && can("process.versions")) ||
                      (administrator &&
                        context.published?.id !==
                          restorable(comparing)!.id)) && (
                      <Suspense fallback={null}>
                        <RestoreFromComparison
                          key={restorable(comparing)!.id}
                          api={api}
                          processId={context.process.id}
                          versionId={restorable(comparing)!.id}
                          number={restorable(comparing)!.number}
                          sessionId={live.sessionId}
                          circuit={context.circuit}
                          publishes={!context.circuit && draft.canPublish}
                          inApproval={draft.state === "in_approval"}
                          // Restoring the version in force only drops a draft that differs.
                          restorable={
                            draft.editable &&
                            can("process.versions") &&
                            (draft.changed ||
                              context.published?.id !==
                                restorable(comparing)!.id)
                          }
                          removable={
                            administrator &&
                            comparing.kind === "version" &&
                            context.published?.id !== comparing.id
                          }
                          onRemoved={() => {
                            setComparing(null);
                            setPanel("versions");
                          }}
                          onRestored={(revision) => {
                            setComparing(null);
                            setRestoreTarget(revision);
                            connection.publishPresence({
                              selectedElementIds: [],
                            });
                            selection.current = [];
                            setSelected([]);
                            setPanel(null);
                            setInspectedElement(null);
                            draftResource.reload();
                            void refreshContext();
                            refreshResponsibilities();
                          }}
                        />
                      </Suspense>
                    )}
                  {comparing.kind === "proposal" && draft && reviewable && (
                    <ProposalReview
                      api={api}
                      id={context.process.id}
                      draft={draft}
                      onDecided={decided}
                      onStale={stale}
                      stale={replaced}
                    />
                  )}
                </CompareChanges>
              </div>
            </HostSlot>
          ),
        }
      : panel === "review" && draft && reviewable
        ? {
            title: t("modeling.review.title"),
            label: t("modeling.review.title"),
            closeLabel: t("modeling.review.close"),
            id: "process-review-inspector",
            onClose: () => setPanel(null),
            content: (
              <HostSlot>
                <div className="modeling-inspector-content review-inspector">
                  <ProposalReview
                    api={api}
                    id={context.process.id}
                    draft={draft}
                    onCompare={() => setComparing({ kind: "proposal" })}
                    onDecided={decided}
                    onStale={stale}
                    stale={replaced}
                  />
                </div>
              </HostSlot>
            ),
          }
        : panel === "versions" && draft
          ? {
              title: t("modeling.editor.versions"),
              label: t("modeling.editor.versions"),
              closeLabel: t("modeling.editor.closeVersions"),
              id: "process-versions-inspector",
              onClose: closeInspector,
              content: (
                <HostSlot>
                  <div
                    className="modeling-inspector-content versions-inspector"
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.stopPropagation();
                        closeInspector();
                      }
                    }}
                  >
                    <Suspense fallback={<Loading />}>
                      <ProcessVersions
                        api={api}
                        id={state.document.id}
                        draft={draft}
                        circuit={context.circuit}
                        pending={state.pending.length > 0}
                        onChanged={() => {
                          draftResource.reload();
                          void refreshContext();
                        }}
                        revision={state.revision}
                        onCompare={consult}
                      />
                    </Suspense>
                  </div>
                </HostSlot>
              ),
            }
          : active
            ? active.inspectorPanel
            : panel === "metadata" && mode.editing
              ? {
                  title: t("modeling.editor.record"),
                  label: t("modeling.editor.record"),
                  closeLabel: t("modeling.editor.closeRecord"),
                  id: "process-inspector",
                  onClose: closeInspector,
                  content: (
                    <HostSlot>
                      <div
                        className="modeling-inspector-content"
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.stopPropagation();
                            closeInspector();
                          }
                        }}
                      >
                        <ProcessMetadata
                          api={api}
                          context={context}
                          draft={metadata.draft}
                          values={metadata.values}
                          onChange={metadata.update}
                          onDiscard={metadata.discard}
                          storageFailed={metadata.storageFailed}
                          onClose={closeInspector}
                          onSaved={() => {
                            closeInspector();
                            void refreshContext();
                          }}
                        />
                        <ProcessPlacement
                          api={api}
                          context={context}
                          hierarchy={hierarchy}
                          linkedParentIds={sources.map((s) => s.processId)}
                          onSaved={() => {
                            reloadHierarchy();
                            void refreshContext();
                          }}
                        />
                        <ProcessOrder
                          api={api}
                          context={context}
                          hierarchy={hierarchy}
                          onChanged={reloadHierarchy}
                        />
                        <ProcessChildren
                          api={api}
                          context={context}
                          hierarchy={hierarchy}
                          returnTo={returnTo}
                          onChanged={reloadHierarchy}
                        />
                        <ProcessDeletion
                          api={api}
                          context={context}
                          returnTo={returnTo}
                          onDeleted={metadata.discard}
                        />
                      </div>
                    </HostSlot>
                  ),
                }
              : inspected
                ? {
                    title: inspected.label || t("modeling.unnamedElement"),
                    label:
                      mode.mode === "view"
                        ? t("modeling.inspector.details")
                        : t("modeling.inspector.responsibilitiesOf", {
                            name:
                              inspected.label ||
                              t("modeling.inspector.theElement"),
                          }),
                    closeLabel:
                      mode.mode === "view"
                        ? t("modeling.inspector.closeDetails")
                        : t("modeling.inspector.closeResponsibilities"),
                    onClose: () => {
                      setBadgeObject(null);
                      setInspectedElement(null);
                    },
                    content: (
                      <ElementInspector
                        embedded
                        api={api}
                        documentId={state.document.id}
                        element={inspected}
                        revision={state.revision}
                        pending={state.pending.length > 0}
                        readOnly={!mode.editing}
                        responsibilityMode={context.responsibilityMode}
                        onSaved={refreshResponsibilities}
                        sections={elementSections({
                          documentId: state.document.id,
                          elementId: inspected.id,
                          kind: "shapeId" in inspected ? "node" : "edge",
                        })}
                        inheritedLinks={inheritedLinks(
                          state.document,
                          registry,
                          decorations.projection,
                          inspected.id,
                        )}
                        parentLinks={parentsFor(inspected.id)}
                        initialInventory={
                          badgeObject?.elementId === inspected.id
                            ? {
                                inventoryId: badgeObject.inventoryId,
                                objectId: badgeObject.objectId,
                              }
                            : undefined
                        }
                        onClose={() => {
                          setBadgeObject(null);
                          setInspectedElement(null);
                        }}
                      />
                    ),
                  }
                : undefined;
  const diagramPresence = [
    ...peers.map((peer) => ({
      sessionId: peer.sessionId,
      name: peer.name,
      color: peer.color,
      selectedElementIds: peer.presence.selectedElementIds,
      ...(peer.presence.cursor ? { cursor: peer.presence.cursor } : {}),
    })),
  ];
  const diagramInteractions = peers.flatMap((peer) =>
    peer.interaction
      ? [
          {
            sessionId: peer.sessionId,
            name: peer.name,
            color: peer.color,
            interaction: peer.interaction,
          },
        ]
      : [],
  );

  useEffect(() => {
    const save = () => {
      try {
        sessionStorage.setItem(
          storageKey,
          JSON.stringify(session.checkpoint()),
        );
        setStorageFailed(false);
      } catch {
        setStorageFailed(true);
      }
    };
    save();
    return session.subscribe(save);
  }, [session, storageKey]);
  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (session.getSnapshot().pending.length || metadata.current.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [session, metadata.current]);
  const refreshContext = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const value = await api.request(
          `/api/v1/processes/${session.getSnapshot().document.id}/context`,
          processContextSchema,
          signal ? { signal } : {},
        );
        if (!signal?.aborted) setContext(value);
      } catch (error) {
        if (signal?.aborted) return;
        if (
          error instanceof ApiError &&
          [401, 403, 404].includes(error.status)
        ) {
          setDenied(true);
          setPanel(null);
        }
        setError(error);
      }
    },
    [api, session],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setInterval(
      () => void refreshContext(controller.signal),
      5000,
    );
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [refreshContext]);
  useEffect(() => {
    if (restoreTarget !== null && state.revision >= restoreTarget) {
      setRestoreTarget(null);
      void refreshContext();
    }
  }, [restoreTarget, state.revision, refreshContext]);
  const shellNavigation = useShellNavigation();
  const [paletteSize, setPaletteSize] = usePaletteSize();
  // One calm indicator: a dot while everything is fine, words only when the
  // user must notice something (lost access, reconnection, failed save). The
  // mode itself is already shown by the mode control.
  const sync: {
    tone: "ok" | "busy" | "idle" | "warning" | "error";
    label: string;
    visible: boolean;
  } = denied
    ? { tone: "error", label: t("modeling.sync.denied"), visible: true }
    : !live.connected
      ? {
          tone: "warning",
          label: t("modeling.sync.reconnecting"),
          visible: true,
        }
      : !mode.editing
        ? restoreTarget !== null
          ? { tone: "busy", label: t("modeling.restore.busy"), visible: true }
          : {
              tone: "idle",
              label: presenting
                ? t("modeling.toolbar.present")
                : t("modeling.sync.viewing"),
              visible: false,
            }
        : error
          ? {
              tone: "error",
              label: t("modeling.sync.interrupted"),
              visible: true,
            }
          : state.pending.length
            ? {
                tone: "busy",
                label: t("modeling.sync.saving"),
                visible: false,
              }
            : { tone: "ok", label: t("modeling.sync.saved"), visible: false };
  const toolbarActions = (
    <>
      <TooltipButton
        className="is-toggle"
        aria-label={t("modeling.editor.showBadges")}
        tooltip={t("modeling.editor.badges")}
        aria-pressed={badgesEnabled}
        onClick={() => setBadgesEnabled((value) => !value)}
      >
        <Tags size={16} />
      </TooltipButton>
      <TooltipButton
        type="button"
        ref={raciTrigger}
        aria-label={t("modeling.editor.raci")}
        tooltip={t("modeling.editor.raci")}
        aria-controls="process-raci"
        aria-expanded={raciOpen && !denied}
        disabled={frozen || denied || !live.connected}
        onClick={() => {
          setPanel(null);
          if (exclusive) setActivity(null);
          setRaciOpen((value) => !value);
        }}
      >
        <ShieldUser size={16} />
      </TooltipButton>
      {!policy?.hideToolbar &&
        draft &&
        // A proposal outlives a workflow removed meanwhile: keep its menu.
        ((context.circuit || draft.proposal) &&
        context.process.status !== "archived" ? (
          <TooltipButton
            className={`is-toggle${awaitsMe ? " modeling-review-trigger" : ""}`}
            aria-label={
              awaitsMe
                ? `${t("modeling.approvalMenu.open")} · ${t("modeling.approvalMenu.awaits")}`
                : t("modeling.approvalMenu.open")
            }
            tooltip={t("modeling.approvalMenu.open")}
            aria-controls="process-validation-menu"
            aria-expanded={validationOpen}
            aria-pressed={validationOpen}
            disabled={frozen || denied}
            onClick={() => {
              setRaciOpen(false);
              setValidationOpen((value) => !value);
            }}
          >
            <Stamp size={16} />
          </TooltipButton>
        ) : (
          <TooltipButton
            ref={versionsTrigger}
            className="is-toggle"
            aria-label={t("modeling.approvalMenu.history")}
            tooltip={t("modeling.approvalMenu.history")}
            aria-controls="process-versions-inspector"
            aria-pressed={panel === "versions"}
            disabled={frozen || denied || !live.connected}
            onClick={() => {
              setActivity(null);
              setInspectedElement(null);
              setRaciOpen(false);
              setPanel(panel === "versions" ? null : "versions");
            }}
          >
            <History size={16} />
          </TooltipButton>
        ))}
      {contributions.map((entry) =>
        entry.toolbar ? (
          <Fragment key={entry.id}>{entry.toolbar}</Fragment>
        ) : null,
      )}
    </>
  );
  const readingToolbar = !presenting && (
    <ReadingToolbar
      embedded
      disabled={!mode.canConsult}
      canPresent={canPresent}
      onOverview={() => {
        setInspectedElement(null);
        focusElement();
      }}
      onPresent={() => startPresentation()}
    >
      {!policy?.hideToolbar && toolbarActions}
    </ReadingToolbar>
  );
  return (
    <WorkspaceModeBoundary block={blockMode}>
      <section
        ref={surface}
        className={`modeling-page${presenting ? " is-presenting" : ""}${entering ? " is-entering" : ""}${policy?.surfaceClass ? ` ${policy.surfaceClass}` : ""}`}
        aria-label={t("modeling.editor.label")}
      >
        <CanvasFeedback
          issue={
            error ??
            (storageFailed ? t("modeling.editor.storageDetail") : null) ??
            decorations.error ??
            fullscreen.error ??
            waitHint?.text
          }
          message={
            denied
              ? t("modeling.editor.issue.denied")
              : !live.connected
                ? t("modeling.editor.issue.connecting")
                : error
                  ? t("modeling.editor.issue.save")
                  : storageFailed
                    ? t("modeling.editor.issue.storage")
                    : decorations.error
                      ? t("modeling.editor.issue.business")
                      : fullscreen.error
                        ? t("modeling.editor.issue.fullscreen")
                        : t("modeling.editor.issue.wait")
          }
        />
        {(panel === "sharing" || panel === "export" || panel === "import") &&
          !denied && (
            <AnchoredPopover
              anchor={
                panel === "export"
                  ? exportTrigger
                  : panel === "import"
                    ? importTrigger
                    : sharingTrigger
              }
              title={
                panel === "sharing"
                  ? t("modeling.editor.shareTitle")
                  : panel === "import"
                    ? t("modeling.canvasImport.title")
                    : t("modeling.editor.exportTitle")
              }
              width={panel === "sharing" ? 400 : 320}
              className="modeling-popup"
              onClose={() => setPanel(null)}
            >
              <Suspense fallback={<Loading />}>
                {panel === "sharing" && mode.canManage && (
                  <ProcessSharing api={api} id={state.document.id} />
                )}
                {panel === "export" && (
                  <ProcessExport
                    api={api}
                    session={session}
                    canvas={canvas}
                    published={
                      context.reading === "published"
                        ? (context.published?.number ?? null)
                        : null
                    }
                  />
                )}
                {panel === "import" &&
                  !canvasReadOnly &&
                  can("catalog.import") && (
                    <CanvasImport
                      session={session}
                      onImported={() => {
                        setPanel(null);
                        // Frame the whole canvas once the new shapes are drawn.
                        requestAnimationFrame(() => focusElement(null));
                      }}
                    />
                  )}
              </Suspense>
            </AnchoredPopover>
          )}
        <div className="modeling-canvas" ref={canvas}>
          <div className="modeling-overlay">
            <div className="modeling-header">
              <div className="modeling-summary">
                <a
                  className="modeling-home"
                  href={returnTo}
                  aria-label={t("modeling.editor.back")}
                  title={t("modeling.editor.back")}
                >
                  <img src={logo} alt="" />
                </a>
                {shellNavigation.available && (
                  <TooltipButton
                    side="bottom"
                    className="modeling-navigation-toggle"
                    data-navigation-control=""
                    aria-label={
                      shellNavigation.hidden
                        ? t("modeling.editor.showNavigation")
                        : t("modeling.editor.hideNavigation")
                    }
                    tooltip={
                      shellNavigation.hidden
                        ? t("modeling.editor.showNavigation")
                        : t("modeling.editor.hideNavigationHint")
                    }
                    aria-controls="scalengi-navigation"
                    aria-expanded={!shellNavigation.hidden}
                    onClick={shellNavigation.toggle}
                  >
                    {shellNavigation.hidden ? (
                      <PanelLeftOpen size={16} />
                    ) : (
                      <PanelLeftClose size={16} />
                    )}
                  </TooltipButton>
                )}
                <span
                  className="modeling-summary-separator"
                  aria-hidden="true"
                />
                <h1 title={processPath(context, hierarchy)}>
                  {processNumber && (
                    <>
                      <span className="process-number">
                        {processNumber}
                      </span>{" "}
                    </>
                  )}
                  {context.process.name}
                </h1>
                {context.circuit && context.process.status !== "archived" ? (
                  <VersionPicker
                    shown={
                      context.reading === "published" &&
                      context.published?.status === "published"
                        ? "published"
                        : "draft"
                    }
                    published={
                      context.published?.status === "published"
                        ? context.published.number
                        : null
                    }
                    inApproval={
                      draft?.state === "in_approval" ||
                      context.published?.status === "review"
                    }
                    onShow={
                      onShow &&
                      context.level !== "view" &&
                      !mode.editing &&
                      !state.pending.length
                        ? onShow
                        : undefined
                    }
                  />
                ) : (
                  <span className={`badge status-${context.process.status}`}>
                    {t(statusLabels[context.process.status])}
                  </span>
                )}
                {context.process.status === "archived" &&
                  context.level === "manage" && (
                    <Unarchive
                      api={api}
                      context={context}
                      onDone={() => void refreshContext()}
                    />
                  )}
                {context.process.status === "archived" && (
                  <ProcessDeletion
                    compact
                    api={api}
                    context={context}
                    returnTo={returnTo}
                    onDeleted={() => undefined}
                  />
                )}
                {!denied && (
                  <ProcessFavorite
                    api={api}
                    process={context.process}
                    onChanged={() => void refreshContext()}
                  />
                )}
                <span
                  role="status"
                  className="modeling-sync"
                  data-tone={sync.tone}
                  title={t("modeling.sync.revision", {
                    status: sync.label,
                    revision: state.revision,
                  })}
                >
                  <span className="modeling-sync-dot" aria-hidden="true" />
                  <span className="sr-only">{sync.label}</span>
                  <span className="sr-only">
                    {" · "}
                    {t("modeling.sync.revisionShort", {
                      revision: state.revision,
                    })}
                  </span>
                </span>
                {editors.length > 1 && (
                  <div
                    className="modeling-participants"
                    aria-label={t("modeling.editor.participants")}
                  >
                    {editors.slice(0, 4).map((peer) => (
                      <span
                        key={peer.sessionId}
                        title={
                          peer.sessionId === live.sessionId
                            ? t("modeling.editor.you", { name: peer.name })
                            : peer.name
                        }
                        aria-label={
                          peer.sessionId === live.sessionId
                            ? t("modeling.editor.you", { name: peer.name })
                            : peer.name
                        }
                        style={{ backgroundColor: peer.color }}
                      >
                        {initials(peer.name)}
                      </span>
                    ))}
                    {editors.length > 4 && (
                      <span className="modeling-participants-more">
                        +{editors.length - 4}
                      </span>
                    )}
                  </div>
                )}
                <span
                  className="modeling-connection sr-only"
                  aria-label={t("modeling.editor.collaboration")}
                >
                  {live.connected
                    ? t("modeling.editor.connected", {
                        count: Math.max(editors.length, 1),
                      })
                    : t("modeling.editor.connecting")}
                </span>
              </div>
            </div>
            <div
              className="modeling-actions"
              role="toolbar"
              aria-label={t("modeling.editor.actions")}
            >
              {context.reading === "published" &&
                context.published?.status === "published" &&
                context.process.status !== "archived" &&
                (context.level !== "view" || context.history) &&
                panel !== "versions" &&
                !comparing &&
                !presenting &&
                draft && (
                  <DraftBanner
                    draft={draft}
                    canEdit={draftBehind}
                    onCompare={(proposal) =>
                      setComparing({ kind: proposal ? "proposal" : "draft" })
                    }
                    onEdit={() => onOpenDraft?.()}
                  />
                )}
              {contributions.map((entry) =>
                entry.header ? (
                  <Fragment key={entry.id}>{entry.header}</Fragment>
                ) : null,
              )}
              <WorkspaceModeControl
                mode={mode.mode}
                canChooseEdit={mode.canChooseEdit && !policy?.viewOnly}
                disabled={
                  state.pending.length > 0 ||
                  panel !== null ||
                  (exclusive && !policy?.viewOnly) ||
                  modeBlocks > 0 ||
                  presenting
                }
                reason={
                  state.pending.length
                    ? t("modeling.editor.waitSave")
                    : t("modeling.editor.closeInput")
                }
                {...(can("process.edit")
                  ? {}
                  : { readOnlyReason: t("access.denied.edit") })}
                onChange={changeMode}
              />

              {mode.editing && (
                <TooltipButton
                  side="bottom"
                  aria-label={t("modeling.editor.recordShort")}
                  tooltip={t("modeling.editor.record")}
                  aria-controls="process-inspector"
                  aria-expanded={panel === "metadata"}
                  onClick={() => {
                    releaseSelection();
                    setActivity(null);
                    setInspectedElement(null);
                    setPanel(panel === "metadata" ? null : "metadata");
                  }}
                >
                  <SquarePen size={16} />
                </TooltipButton>
              )}
              {mode.canManage && (
                <TooltipButton
                  side="bottom"
                  ref={sharingTrigger}
                  aria-label={t("modeling.editor.share")}
                  tooltip={t("modeling.editor.share")}
                  aria-haspopup="dialog"
                  aria-expanded={panel === "sharing"}
                  onClick={() =>
                    setPanel(panel === "sharing" ? null : "sharing")
                  }
                >
                  <Share2 size={16} />
                </TooltipButton>
              )}
              <TooltipButton
                side="bottom"
                ref={exportTrigger}
                aria-label={t("modeling.export.action")}
                tooltip={
                  canExport
                    ? t("modeling.export.action")
                    : t("access.denied.export")
                }
                aria-haspopup="dialog"
                disabled={
                  !canExport ||
                  frozen ||
                  denied ||
                  !live.connected ||
                  state.pending.length > 0
                }
                aria-expanded={panel === "export"}
                onClick={() => setPanel(panel === "export" ? null : "export")}
              >
                <Download size={16} />
              </TooltipButton>
              {/* Importing into a diagram is the import right. */}
              {mode.editing && can("catalog.import") && (
                <TooltipButton
                  side="bottom"
                  ref={importTrigger}
                  aria-label={t("modeling.canvasImport.action")}
                  tooltip={t("modeling.canvasImport.action")}
                  aria-haspopup="dialog"
                  disabled={
                    canvasReadOnly ||
                    frozen ||
                    denied ||
                    !live.connected ||
                    state.pending.length > 0
                  }
                  aria-expanded={panel === "import"}
                  onClick={() => setPanel(panel === "import" ? null : "import")}
                >
                  <Upload size={16} />
                </TooltipButton>
              )}
            </div>
          </div>

          <div className="modeling-extension-notices">
            {contributions.map((entry) =>
              entry.notice ? (
                <Fragment key={entry.id}>{entry.notice}</Fragment>
              ) : null,
            )}
          </div>
          {contributions.map((entry) =>
            entry.canvasPopover ? (
              <Fragment key={entry.id}>{entry.canvasPopover}</Fragment>
            ) : null,
          )}
          {!context.paletteLibraryIds.length && (
            <CanvasFeedback
              issue={t("modeling.editor.noLibraryDetail")}
              message={t("modeling.editor.noLibrary")}
            />
          )}
          <PackageMount>
            <CollaborativeDiagramProvider
              decorations={decorations.source}
              className={canvasReadOnly ? "modeling-viewer" : ""}
              session={session}
              registry={guidedRegistry(context.modelingGuidance)}
              paletteLibraryIds={context.paletteLibraryIds}
              // Fitting lives in the Scalengi toolbar and zoom on wheel/pinch:
              // the renderer's own stack would repeat it. The overview map only
              // helps once there is something to navigate.
              bpmnGuidance={context.modelingGuidance.bpmn}
              autoLayout={autoLayout}
              controls={false}
              // Profile preferences (alpha.24): guides and starred palette shapes.
              alignmentGuides={alignmentGuides}
              {...(favoriteShapeIds ? { favoriteShapeIds } : {})}
              {...(onFavoriteShapeIdsChange
                ? { onFavoriteShapeIdsChange }
                : {})}
              minimap={
                showMinimap &&
                !compact &&
                !presenting &&
                state.document.nodes.length > 0
              }
              {...(canvasReadOnly ? { mode: "pan" as const } : {})}
              onSelectionChange={onSelectionChange}
              selectedElementIds={selected}
              {...(viewportRequest ? { viewportRequest } : {})}
              presence={diagramPresence}
              interactions={diagramInteractions}
              onPresenceChange={onPresence}
              onInteractionChange={connection.publishInteraction}
              access={{
                readOnly: canvasReadOnly,
                locks: live.locks.filter(
                  (lock) => lock.ownerSessionId !== live.sessionId,
                ),
                lockedElementIds: live.blocked,
              }}
              renderElementProperties={({ reference }) => (
                <HostSlot>
                  <InventoryObjectStack
                    key={`inventory-${reference.elementId}`}
                    api={api}
                    elementLabel={
                      [...state.document.nodes, ...state.document.edges].find(
                        (element) => element.id === reference.elementId,
                      )?.label || t("modeling.unnamedElement")
                    }
                  >
                    {(openInventory) => (
                      <>
                        {elementSections({
                          documentId: reference.documentId,
                          elementId: reference.elementId,
                          kind: reference.kind,
                        })}
                        <ElementResponsibilities
                          key={`responsibilities-${reference.elementId}`}
                          api={api}
                          documentId={reference.documentId}
                          elementId={reference.elementId}
                          revision={state.revision}
                          pending={state.pending.length > 0}
                          readOnly={!mode.editing}
                          responsibilityMode={context.responsibilityMode}
                          onSaved={refreshResponsibilities}
                        />
                        <ElementLinks
                          readOnly={!mode.editing}
                          key={reference.elementId}
                          api={api}
                          documentId={reference.documentId}
                          elementId={reference.elementId}
                          revision={state.revision}
                          pending={state.pending.length > 0}
                          onSaved={refreshResponsibilities}
                          inherited={inheritedLinks(
                            state.document,
                            registry,
                            decorations.projection,
                            reference.elementId,
                          )}
                          parents={parentsFor(reference.elementId)}
                          onOpenInventory={openInventory}
                        />
                      </>
                    )}
                  </InventoryObjectStack>
                </HostSlot>
              )}
            >
              <div
                className="modeling-viewer-canvas"
                style={{
                  display: "flex",
                  flex: 1,
                  minWidth: 0,
                  height: "100%",
                  position: "relative",
                }}
              >
                {comparing && (
                  <HostSlot>
                    <CompareCanvas comparison={comparison} target={comparing} />
                  </HostSlot>
                )}
                <DiagramCanvas>
                  {!presenting && !comparing && (
                    <HostSlot>
                      <EmptyCanvasHint
                        canAdd={context.paletteLibraryIds.length > 0}
                      />
                      <div className="modeling-command-dock">
                        <PackageMount fill={false}>
                          <DiagramPalette
                            size={paletteSize}
                            onSizeChange={setPaletteSize}
                          />
                        </PackageMount>
                        {validationOpen && draft && !policy?.hideToolbar && (
                          <PackageMount fill={false}>
                            <HostSlot>
                              <ValidationMenu
                                api={api}
                                id={context.process.id}
                                draft={draft}
                                pending={state.pending.length > 0}
                                reviewable={reviewable}
                                onClose={() => setValidationOpen(false)}
                                onChanged={() => {
                                  draftResource.reload();
                                  void refreshContext();
                                }}
                                onCompare={consult}
                                onShowVersions={() => {
                                  setActivity(null);
                                  setInspectedElement(null);
                                  setRaciOpen(false);
                                  setPanel("versions");
                                }}
                              />
                            </HostSlot>
                          </PackageMount>
                        )}
                        <PackageMount fill={false}>
                          <HostSlot>
                            <AnimatedSurface
                              asChild
                              layoutKey={canvasReadOnly ? "reading" : "drawing"}
                            >
                              <div
                                className={`modeling-drawing-toolbar${canvasReadOnly ? " modeling-reading-toolbar" : ""}`}
                                role="toolbar"
                                aria-label={
                                  canvasReadOnly
                                    ? t("modeling.toolbar.readingTools")
                                    : t("modeling.toolbar.editorTools")
                                }
                              >
                                <div
                                  key={canvasReadOnly ? "reading" : "drawing"}
                                  className="modeling-toolbar-content"
                                >
                                  {!canvasReadOnly ? (
                                    <DrawingToolbar embedded>
                                      {toolbarActions}
                                    </DrawingToolbar>
                                  ) : (
                                    readingToolbar
                                  )}
                                </div>
                              </div>
                            </AnimatedSurface>
                          </HostSlot>
                        </PackageMount>
                      </div>
                    </HostSlot>
                  )}
                </DiagramCanvas>
              </div>
              <DiagramInspector
                topInset={compact ? 110 : 60}
                {...(businessPanel
                  ? {
                      panel: {
                        ...businessPanel,
                        title: (
                          <span role="heading" aria-level={2}>
                            {businessPanel.title}
                          </span>
                        ),
                      },
                    }
                  : {})}
                {...(!businessPanel && (canvasReadOnly || denied)
                  ? { inspector: false }
                  : {})}
              />
            </CollaborativeDiagramProvider>
          </PackageMount>
        </div>
        {contributions.map((entry) =>
          entry.overlay ? (
            <Fragment key={entry.id}>{entry.overlay}</Fragment>
          ) : null,
        )}
        {presenting && !denied && (
          <>
            {!compact && (
              <PresentationAside
                api={api}
                objects={presentationObjects}
                onObjects={setPresentationObjects}
                document={state.document}
                registry={registry}
                projection={decorations.projection}
                diagram={{
                  name: context.process.name,
                  description: context.process.description,
                }}
                parents={parentsFor(focused)}
                onGoUp={goUp}
                focused={focused}
                asides={asides}
                disabled={!mode.canConsult || entering !== null}
                onFocus={focusPresentation}
                onOpenDiagram={openDiagram}
              />
            )}
            <PresentationControls
              steps={steps}
              focused={focused}
              fullscreen={fullscreen.active}
              asides={asides}
              showAsides={!compact}
              badges={badgesEnabled}
              onToggleBadges={() => setBadgesEnabled((value) => !value)}
              diagrams={presentationDiagrams}
              parents={parentsFor(focused)}
              cameFrom={cameFrom}
              onGoUp={goUp}
              disabled={!mode.canConsult || entering !== null}
              onFocus={focusPresentation}
              onOverview={() => {
                setFocused(null);
                setInspectedElement(null);
                focusElement();
                connection.publishPresence({ selectedElementIds: [] });
              }}
              onToggleAside={toggleAside}
              onOpenDiagram={openDiagram}
              onFullscreen={() => void fullscreen.toggle()}
              onExit={exitPresentation}
            />
            {entering && (
              <p className="sr-only" role="status">
                {t(
                  entering.up
                    ? "modeling.presentation.leaving"
                    : "modeling.presentation.entering",
                  { name: entering.label },
                )}
              </p>
            )}
          </>
        )}
        {raciOpen && !denied && live.connected && (
          <Suspense fallback={null}>
            <RaciMatrixPanel
              projection={decorations.projection}
              api={api}
              session={session}
              name={context.process.name}
              revision={state.revision}
              pending={state.pending.length > 0}
              changed={responsibilitiesChanged}
              selected={inspectedNode ? [inspectedNode.id] : selected}
              height={raciHeight}
              onHeightChange={setRaciHeight}
              onInspect={(elementId) => {
                setPanel(null);
                // Selected on the canvas and brought into view, properties open.
                selection.current = [elementId];
                setSelected([elementId]);
                connection.publishPresence({ selectedElementIds: [elementId] });
                setInspectedElement(elementId);
                focusElement(elementId);
              }}
              onClose={closeRaci}
              editable={mode.editing}
              responsibilityMode={context.responsibilityMode}
              onSaved={refreshResponsibilities}
            />
          </Suspense>
        )}
      </section>
    </WorkspaceModeBoundary>
  );
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join("");
}
