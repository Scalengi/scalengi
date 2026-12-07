import { ViewReport, viewLocale } from "../renderers/public.js";
import { useI18n } from "../../shared/i18n/public.js";
import { useMemo } from "react";
import { PackageMount } from "../../shared/package-ui.js";
import {
  prepareMetamodel,
  type MetamodelDefinition,
  type MetamodelLayer,
} from "./metamodel-projection.js";
export function MetamodelView({
  definitions,
  groups,
  selectedId,
  onOpen,
}: {
  definitions: readonly MetamodelDefinition[];
  groups: readonly MetamodelLayer[];
  /** Type shown in the page's detail panel. */
  selectedId?: string | null | undefined;
  /** A click on a type opens it in the page, never inside the canvas. */
  onOpen?: ((id: string) => void) | undefined;
}) {
  const { locale } = useI18n();
  const report = useMemo(
    () => prepareMetamodel(definitions, groups),
    [definitions, groups],
  );
  return (
    <div className="settings-metamodel-canvas">
      <PackageMount>
        <ViewReport
          {...report}
          locale={viewLocale(locale)}
          toolbarMode={onOpen ? "bar" : "floating"}
          showTitle={!onOpen}
          onOpenItem={onOpen}
          selectedItemId={selectedId ?? undefined}
        />
      </PackageMount>
    </div>
  );
}
