/**
 * Surface of the two canvases kept from the former Views (backlog #19): the
 * verbatim cloud of the feedback analysis and the metamodel map. It gives them
 * one style sheet scoped to `.scalengi-views-surface`, a compact toolbar and the
 * texts React Flow reads out. Mount it inside a `PackageMount`, like the
 * Modeling canvas, so the host's element styles stay out (ADR 0034).
 */
import "@xyflow/react/dist/style.css";
import "../../styles/views.css";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { AriaLabelConfig } from "@xyflow/react";
import { useI18n } from "../i18n/public.js";

export type ToolbarMode = "bar" | "floating";

const ToolbarContext = createContext<{
  mode: ToolbarMode;
  showTitle: boolean;
}>({ mode: "bar", showTitle: true });

export function ViewSurface({
  label,
  toolbarMode = "bar",
  showTitle = true,
  children,
}: {
  label: string;
  /** Floating tools keep the canvas free of horizontal page bars. */
  toolbarMode?: ToolbarMode | undefined;
  /** False when the host page already shows the name. */
  showTitle?: boolean | undefined;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ mode: toolbarMode, showTitle }),
    [toolbarMode, showTitle],
  );
  return (
    <section className="scalengi-views-surface" aria-label={label}>
      <ToolbarContext.Provider value={value}>
        {children}
      </ToolbarContext.Provider>
    </section>
  );
}

/** Compact toolbar of a surface: identity, legend, filters and actions. */
export function ViewToolbar({
  title,
  icon,
  children,
  className = "",
}: {
  title: string;
  icon: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const { mode, showTitle } = useContext(ToolbarContext);
  return (
    <header
      className={`common-view-toolbar ${mode === "floating" ? "is-floating" : ""} ${className}`.trim()}
    >
      {showTitle && (
        <div className="common-view-toolbar-title">
          <span>{icon}</span>
          <strong>{title}</strong>
        </div>
      )}
      <div className="common-view-toolbar-content">{children}</div>
    </header>
  );
}

/**
 * Texts React Flow reads out (node and relation help, zoom controls), which it
 * otherwise gives in English whatever the interface language.
 */
export function useFlowAriaLabels(): Partial<AriaLabelConfig> {
  const { t } = useI18n();
  return useMemo(
    () => ({
      "node.a11yDescription.default": t("viewSurface.flow.nodeHelp"),
      "node.a11yDescription.keyboardDisabled": t("viewSurface.flow.nodeHelp"),
      "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
        t("viewSurface.flow.moved", { direction, x, y }),
      "edge.a11yDescription.default": t("viewSurface.flow.edgeHelp"),
      "controls.ariaLabel": t("viewSurface.flow.controls"),
      "controls.zoomIn.ariaLabel": t("viewSurface.flow.zoomIn"),
      "controls.zoomOut.ariaLabel": t("viewSurface.flow.zoomOut"),
      "controls.fitView.ariaLabel": t("viewSurface.flow.fitView"),
      "controls.interactive.ariaLabel": t("viewSurface.flow.interactive"),
      "minimap.ariaLabel": t("viewSurface.flow.minimap"),
      "handle.ariaLabel": t("viewSurface.flow.handle"),
    }),
    [t],
  );
}
