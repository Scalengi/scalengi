import { useI18n } from "../../shared/i18n/public.js";
import { useMemo } from "react";
import type { InventoryRelationInput } from "@scalengi/contracts";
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
  relations,
  groups,
  selectedId,
  selectedRelationId,
  onOpen,
  onOpenRelation,
}: {
  definitions: readonly MetamodelDefinition[];
  relations: readonly InventoryRelationInput[];
  groups: readonly MetamodelLayer[];
  /** Type shown in the page's detail panel. */
  selectedId?: string | null | undefined;
  /** A click on a type opens it in the page, never inside the canvas. */
  onOpen?: ((id: string) => void) | undefined;
  /** Relation shown in that panel, opened by a click on its line. */
  selectedRelationId?: string | undefined;
  onOpenRelation?: ((id: string) => void) | undefined;
}) {
  const { locale } = useI18n();
  // The texts of the projection follow the language: recompute on a change.
  const map = useMemo(
    () => prepareMetamodel(definitions, groups, relations),
    [definitions, groups, relations, locale],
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
            onOpenRelation={onOpenRelation}
            selectedRelationId={selectedRelationId}
          />
        </ViewSurface>
      </PackageMount>
    </div>
  );
}
