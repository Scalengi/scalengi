/**
 * Renderers kept after the removal of Reports and Views: the feedback verbatim
 * cloud and the inventory metamodel. Formerly `features/reports/views` (ADR 0034).
 */
export { ViewReport, type ViewReportProps } from "./ViewReport.js";
export { prepareViewReport } from "./report.js";
export { viewRegistry } from "./builtin-views.js";
export type {
  ViewDefinition,
  ViewRendererProps,
  ViewType,
} from "./view-registry.js";
export type { ViewConfiguration } from "./configuration.js";
export type { ViewDataset } from "./types.js";
export { sentimentCode } from "./types.js";
export type { AppLocale } from "./i18n.js";

/** Interface language of the host, as the views know it. */
export const viewLocale = (locale: string): "fr" | "en" | "es" =>
  locale === "en" || locale === "es" ? locale : "fr";
export { createEmptyDataset } from "./dataset.js";
