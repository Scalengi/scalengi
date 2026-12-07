import "@xyflow/react/dist/style.css";
import "../../styles/views.css";
import { useMemo, type ReactNode } from "react";
import { ControlledI18nProvider, translate, type AppLocale } from "./i18n.js";
import { prepareViewReport } from "./report.js";
import { ViewToolbarExtensionProvider } from "./ViewToolbar.js";
import type { ViewConfiguration } from "./configuration.js";
import type { ViewDataset } from "./types.js";
import type { ViewDefinition } from "./view-registry.js";

export interface ViewReportProps {
  definition: ViewDefinition;
  data: ViewDataset;
  configuration?: ViewConfiguration;
  locale: AppLocale;
  /** Host supplies its own export/actions UI. */
  actions?: ReactNode;
  /** Floating tools keep the report canvas free of horizontal page bars. */
  toolbarMode?: "bar" | "floating";
  /** False when the host page already shows the report name. */
  showTitle?: boolean;
  onOpenItem?: ((id: string) => void) | undefined;
  selectedItemId?: string | undefined;
}

/** Renderer only: no login, sidebar, Structure/Data screens, storage or data fetching. */
export function ViewReport({
  definition,
  data,
  configuration,
  locale,
  actions,
  toolbarMode = "bar",
  showTitle = true,
  onOpenItem,
  selectedItemId,
}: ViewReportProps) {
  const report = useMemo(
    () => prepareViewReport(definition, data, configuration),
    [definition, data, configuration],
  );
  const Renderer = definition.component;
  return (
    <section
      className="scalengi-views-surface"
      aria-label={translate(locale, configuration?.label ?? definition.title)}
    >
      <ControlledI18nProvider locale={locale}>
        <ViewToolbarExtensionProvider
          action={actions}
          mode={toolbarMode}
          showTitle={showTitle}
        >
          <Renderer
            key={definition.id}
            data={report.data}
            configuration={report.configuration}
            onOpenItem={onOpenItem}
            selectedItemId={selectedItemId}
          />
        </ViewToolbarExtensionProvider>
      </ControlledI18nProvider>
    </section>
  );
}
