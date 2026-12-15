import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelingContribution } from "../../extensions/contract.js";
import { combineDecorations } from "../../shared/combine-decorations.js";

import type { DiagramSession } from "@scalengi/modeling/core";
import type {
  ElementDecoration,
  ElementDecorationSource,
} from "@scalengi/modeling/react";
import type { CanvasProjection } from "@scalengi/contracts";
import { canvasProjectionSchema } from "@scalengi/contracts";
import { Boxes, ExternalLink, Link2 } from "lucide-react";
import type { ApiClient } from "../../shared/api.js";
import { KeyedStore } from "../../shared/keyed-store.js";
import { HostSlot } from "../../shared/package-ui.js";
import type { CanvasBadge } from "./canvas-badges.js";
import { canvasBadges } from "./canvas-badges.js";
import { responsibilityRoles } from "../../shared/responsibilities/public.js";
/** RACI badges reuse the icons of the responsibility editor. */
const icons = {
  executor: responsibilityRoles.executor.icon,
  supervisor: responsibilityRoles.supervisor.icon,
  improver: responsibilityRoles.improver.icon,
  viewer: responsibilityRoles.viewer.icon,
  process: Link2,
  inventory: Boxes,
  external: ExternalLink,
};
const empty: readonly ElementDecoration[] = Object.freeze([]);
type DecorationContribution = Pick<
  ModelingContribution,
  "decorations" | "exclusiveDecorations" | "error"
>;
/**
 * Core business badges (responsibilities, links) combined with the decorations
 * of installed extensions, in their composition order.
 */
export function useCanvasDecorations({
  api,
  session,
  revision,
  changed,
  denied,
  enabled,
  visible = true,
  frozen,
  onActivate,
  extensions,
}: {
  api: ApiClient;
  session: DiagramSession;
  revision: number;
  changed: number;
  denied: boolean;
  enabled: boolean;
  /**
   * Badges drawn on the canvas. Off, the projection still loads: the inspector and
   * the presentation cards read their links and responsibilities from it.
   */
  visible?: boolean;
  /** A historical state is displayed: current badges are hidden. */
  frozen: boolean;
  onActivate: (elementId: string, badge: CanvasBadge) => void;
  extensions: readonly DecorationContribution[];
}) {
  const documentId = session.getSnapshot().document.id;
  const store = useMemo(() => new KeyedStore(empty), [api, documentId]);
  const businessSource = useMemo<ElementDecorationSource>(
    () => ({
      getSnapshot: (reference) =>
        reference.documentId === documentId
          ? store.get(reference.elementId)
          : empty,
      subscribe: (reference, listener) =>
        reference.documentId === documentId
          ? store.subscribe(reference.elementId, listener)
          : () => {},
    }),
    [store, documentId],
  );
  const [loaded, setLoaded] = useState<{
    store: typeof store;
    value: CanvasProjection;
  } | null>(null);
  const projection = loaded?.store === store ? loaded.value : null;
  const activate = useRef(onActivate);
  useEffect(() => {
    activate.current = onActivate;
  }, [onActivate]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (denied || !enabled || frozen) {
      store.clear();
      setLoaded(null);
      return;
    }
    const controller = new AbortController();
    let active = false;
    async function load() {
      if (active || controller.signal.aborted) return;
      active = true;
      try {
        const value = await api.request(
          `/api/v1/processes/${documentId}/canvas-projection`,
          canvasProjectionSchema,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setLoaded((previous) =>
          previous?.store === store &&
          JSON.stringify(previous.value) === JSON.stringify(value)
            ? previous
            : { store, value },
        );
        setError(null);
      } catch (failure) {
        if (controller.signal.aborted) return;
        // Revalidation failures never leave previously authorized labels on the canvas.
        store.clear();
        setLoaded(null);
        setError(failure);
      } finally {
        active = false;
      }
    }
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, documentId, revision, changed, denied, enabled, store, frozen]);
  useEffect(() => {
    if (
      denied ||
      !enabled ||
      !visible ||
      frozen ||
      !projection ||
      projection.documentRevision !== revision
    ) {
      store.clear();
      return;
    }
    store.replace(
      canvasBadges(session.getSnapshot().document, projection),
      JSON.stringify,
      (badges, elementId) =>
        badges.map((badge) => {
          const Icon = icons[badge.type];
          return {
            id: badge.id,
            placement: badge.placement,
            content: (
              <HostSlot key={badge.id}>
                <button
                  type="button"
                  className={`canvas-business-badge badge-${badge.type}`}
                  title={badge.label}
                  aria-label={badge.label}
                  onClick={() => activate.current(elementId, badge)}
                >
                  <Icon size={14} />
                  {badge.count > 1 && (
                    <span className="canvas-business-count">{badge.count}</span>
                  )}
                </button>
              </HostSlot>
            ),
          };
        }),
    );
  }, [store, session, projection, revision, denied, enabled, visible, frozen]);
  useEffect(() => () => store.clear(), [store]);
  const exclusive = extensions.find((entry) => entry.exclusiveDecorations);
  // One slot per installed extension: the dependency list keeps its length.
  const sources = extensions.map((entry) => entry.decorations ?? null);
  const source = useMemo(
    () =>
      exclusive?.exclusiveDecorations ??
      sources.reduce<ElementDecorationSource>(
        (combined, next) =>
          next ? combineDecorations(combined, next) : combined,
        businessSource,
      ),
    // Sources are stable store adapters; recombine only when one changes.
    [businessSource, exclusive?.exclusiveDecorations, ...sources],
  );
  return {
    source,
    projection,
    error: exclusive
      ? exclusive.error
      : (error ?? extensions.find((entry) => entry.error != null)?.error),
  };
}
