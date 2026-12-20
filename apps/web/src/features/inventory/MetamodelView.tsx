import { useI18n } from "../../shared/i18n/public.js";
import { useMemo } from "react";
import { PackageMount } from "../../shared/package-ui.js";
import { ViewSurface } from "../../shared/view-surface/public.js";
import { MetamodelMap } from "./metamodel-map/MetamodelMap.js";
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
  // The texts of the projection follow the language: recompute on a change.
  const map = useMemo(
    () => prepareMetamodel(definitions, groups),
    [definitions, groups, locale],
  );
  return (
    <div className="settings-metamodel-canvas">
      <PackageMount>
        <ViewSurface
          label={map.title}
          toolbarMode={onOpen ? "bar" : "floating"}
          showTitle={!onOpen}
        >
          <MetamodelMap
            {...map}
            onOpenItem={onOpen}
            selectedItemId={selectedId ?? undefined}
          />
        </ViewSurface>
      </PackageMount>
    </div>
  );
}
