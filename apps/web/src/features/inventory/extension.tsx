import { lazy, Suspense } from "react";
import { Boxes } from "lucide-react";
import type { WebExtension } from "../../extensions/contract.js";
import { Loading } from "../../shared/ui.js";

const Inventory = lazy(() =>
  import("./public.js").then((m) => ({ default: m.Inventory })),
);
const MetamodelSettings = lazy(() =>
  import("./MetamodelSettings.js").then((m) => ({
    default: m.MetamodelSettings,
  })),
);

export const inventoryExtension: WebExtension = {
  id: "inventory",
  navigation: [
    {
      page: "inventory",
      label: {
        fr: "Inventaires",
        en: "Inventories",
        es: "Inventarios",
        de: "Inventare",
      },
      icon: Boxes,
      order: 10,
      // A role may see linked objects in diagrams without this area.
      permission: "inventory.browse",
    },
  ],
  pages: [
    {
      page: "inventory",
      permission: "inventory.browse",
      render: ({ api, organizationId, hash }) => (
        <Suspense fallback={<Loading />}>
          <Inventory key={organizationId} api={api} hash={hash} />
        </Suspense>
      ),
    },
  ],
  settings: [
    {
      section: "metamodel",
      // The metamodel has its own permission.
      permission: "metamodel.manage",
      label: {
        fr: "Métamodèle",
        en: "Metamodel",
        es: "Metamodelo",
        de: "Metamodell",
      },
      after: "catalogs",
      render: ({ api, selectedType }) => (
        <Suspense fallback={<Loading />}>
          <MetamodelSettings api={api} initialType={selectedType} />
        </Suspense>
      ),
    },
  ],
};
