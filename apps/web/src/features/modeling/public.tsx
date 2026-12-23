import "@scalengi/modeling/style.css";
import type { ComponentProps } from "react";
import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiClient } from "../../shared/api.js";
import { ErrorNotice, Loading } from "../../shared/ui.js";
import { useResource } from "../../shared/use-resource.js";
import { Editor } from "./Editor.js";
import "./style.css";
import { loadProcess, takePrefetchedProcess } from "./load-process.js";
import { sceneTransition, useScenePhase } from "./transition.js";
import { entryHref } from "../catalog/public.js";
export { InventoryObjectStack } from "./InventoryObjectProperties.js";
const LazyImportProcess = lazy(() =>
  import("./ImportProcess.js").then((module) => ({
    default: module.ImportProcess,
  })),
);
/**
 * Loaded on demand with the file codecs; callers render it inside a Suspense
 * boundary. A plain component, so callers may wrap this module in their own
 * `lazy` (a lazy component cannot resolve to another lazy component).
 */
export function ImportProcess(props: ComponentProps<typeof LazyImportProcess>) {
  return <LazyImportProcess {...props} />;
}
const LazyImportHierarchy = lazy(() =>
  import("./ImportHierarchy.js").then((module) => ({
    default: module.ImportHierarchy,
  })),
);
/** A process map from a spreadsheet, loaded on demand like ImportProcess. */
export function ImportHierarchy(
  props: ComponentProps<typeof LazyImportHierarchy>,
) {
  return <LazyImportHierarchy {...props} />;
}
export function Modeling({
  api,
  id,
  returnTo,
  showMinimap = false,
  alignmentGuides = true,
  favoriteShapeIds,
  onFavoriteShapeIdsChange,
  focusElement,
  present = false,
  edit = false,
  arrival,
  cameFrom,
}: {
  api: ApiClient;
  id: string;
  returnTo: string;
  showMinimap?: boolean;
  /** Profile preference: centre alignment guides while shapes move. */
  alignmentGuides?: boolean;
  /** Profile preference: starred palette shapes. */
  favoriteShapeIds?: readonly string[];
  onFavoriteShapeIdsChange?: (ids: readonly string[]) => void;
  focusElement?: string | undefined;
  /** Arrival from a linked diagram in a running presentation. */
  present?: boolean;
  /** Opens in edit mode when allowed (`mode=edit` in the route). */
  edit?: boolean;
  /** "emerge" when going back up to a parent diagram. */
  arrival?: "arrive" | "emerge" | undefined;
  /** The parent diagram and element a presentation dived from. */
  cameFrom?: { processId: string; elementId: string } | undefined;
}) {
  // Everyone lands on the published version; writers open the draft to edit it (ADR 0043).
  // A writer can also read the draft without editing it (the version picker).
  const [draftOf, setDraftOf] = useState<{ id: string; edit: boolean } | null>(
    null,
  );
  const draft = edit || draftOf?.id === id;
  const editing = edit || (draftOf?.id === id && draftOf.edit);
  const reading = useMemo(() => api.readingPublished(), [api]);
  const shown = draft ? api : reading;
  const load = useCallback(
    (signal: AbortSignal) =>
      // A diagram entered from a presentation is usually loaded already.
      takePrefetchedProcess(shown, id) ?? loadProcess(shown, id, signal),
    [shown, id],
  );
  const { state, reload } = useResource(load);
  // The route outlives the editor of each diagram, so the scene cover and the
  // fullscreen presentation survive the switch from one diagram to the next.
  const route = useRef<HTMLDivElement>(null);
  const phase = useScenePhase();
  useEffect(() => {
    if (state.status === "error") sceneTransition.clear();
  }, [state.status]);
  // A catalogue entry without a diagram opens on its record, not on an editor.
  const entry =
    state.status === "ready" && !state.data.context.process.hasDiagram
      ? state.data.context.process
      : null;
  useEffect(() => {
    if (!entry) return;
    sceneTransition.clear();
    location.replace(entryHref(entry.catalogId, entry.id));
  }, [entry]);
  return (
    <div className="modeling-route" ref={route}>
      {state.status === "loading" || entry ? (
        phase === "idle" && <Loading />
      ) : state.status === "error" ? (
        <ErrorNotice error={state.error} retry={reload} />
      ) : (
        <Editor
          key={api.userId + ":" + api.organizationId + ":" + id + ":" + draft}
          api={shown}
          onOpenDraft={() => setDraftOf({ id, edit: true })}
          onShow={(next) =>
            setDraftOf(next === "draft" ? { id, edit: false } : null)
          }
          session={state.data.session}
          storageKey={state.data.key}
          initialContext={state.data.context}
          returnTo={returnTo}
          showMinimap={showMinimap}
          alignmentGuides={alignmentGuides}
          {...(favoriteShapeIds ? { favoriteShapeIds } : {})}
          {...(onFavoriteShapeIdsChange ? { onFavoriteShapeIdsChange } : {})}
          initialElement={focusElement}
          initialPresentation={present}
          initialEdit={editing}
          {...(arrival ? { arrival } : {})}
          cameFromRoute={cameFrom}
          surface={route}
        />
      )}
      {phase !== "idle" && (
        <div
          className={`modeling-scene-cover${phase === "revealing" ? " is-revealing" : ""}`}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
