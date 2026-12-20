import type { DiagramDocument } from "@scalengi/modeling/core";
import type { DiagramViewportRequest } from "@scalengi/modeling/react";
import { processLinkSourcesSchema } from "@scalengi/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { useResource } from "../../shared/use-resource.js";
import type { ParentLink } from "./ElementLinks.js";
import { inheritedLinks } from "./link-inheritance.js";
import { prefetchProcess } from "./load-process.js";
import {
  readAsides,
  saveAsides,
  type PresentationAsides,
  type PresentationLink,
} from "./PresentationAside.js";
import { registry } from "./registry.js";
import { sceneTransition } from "./transition.js";
import type { useCanvasDecorations } from "./use-canvas-decorations.js";

type Focus = (
  elementId?: string | null,
  effect?: DiagramViewportRequest["effect"],
  onComplete?: () => void,
) => void;

/**
 * Links a presentation follows: the side cards, the parents of this diagram
 * (elements of other diagrams linking here), the dive into a linked diagram and
 * the way back up.
 */
export function usePresentationLinks({
  api,
  document,
  processName,
  returnTo,
  cameFromRoute,
  presenting,
  focused,
  setFocused,
  focusElement,
  projection,
}: {
  api: ApiClient;
  document: DiagramDocument;
  processName: string;
  returnTo: string;
  cameFromRoute: { processId: string; elementId: string } | undefined;
  presenting: boolean;
  focused: string | null;
  setFocused: (id: string | null) => void;
  focusElement: Focus;
  projection: ReturnType<typeof useCanvasDecorations>["projection"];
}) {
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
        `/api/v1/processes/${document.id}/link-sources`,
        processLinkSourcesSchema,
        { signal },
      ),
    [api, document.id],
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
                inheritedFrom: processName,
              })),
          ],
    [sources, processName],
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
      const origin = `&from=${document.id}&fromElement=${encodeURIComponent(dive)}`;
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
    [api, returnTo, focused, setFocused, focusElement, entering, document.id],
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
  const diagrams = useMemo(() => {
    if (!focused) return [];
    const own = (projection?.links ?? []).filter(
      (link) => link.elementId === focused && link.targetType === "process",
    );
    return own.length
      ? own
      : inheritedLinks(document, registry, projection, focused)
          .map(({ link }) => link)
          .filter((link) => link.targetType === "process");
  }, [focused, projection, document]);
  useEffect(() => {
    // The single diagram "Next" would enter is fetched ahead, so the entry is instant.
    const only = diagrams.length === 1 && diagrams[0];
    if (presenting && only)
      prefetchProcess(api.readingPublished(), only.targetId);
    if (presenting && cameFrom)
      prefetchProcess(api.readingPublished(), cameFrom.source.processId);
  }, [presenting, diagrams, cameFrom, api]);
  return {
    asides,
    toggleAside,
    entering,
    leave: useCallback(() => setEntering(null), []),
    sources,
    parentsFor,
    cameFrom,
    openDiagram,
    goUp,
    diagrams,
  };
}
