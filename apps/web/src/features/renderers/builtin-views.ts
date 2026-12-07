import { createDefaultConfiguration } from "./builtin-configurations.js";
import { SIMetamodelView } from "./SIMetamodelView.js";
import { VerbatimCloudView } from "./VerbatimCloudView.js";
import { ViewRegistry, type ViewDefinition } from "./view-registry.js";

const verbatimCloud: ViewDefinition = {
  id: "verbatim-cloud",
  title: "Nuage de verbatims",
  shortTitle: "Verbatims",
  description:
    "Faire émerger les dysfonctionnements, besoins et attentes exprimés par les équipes à partir de leurs propres mots.",
  icon: "cloud",
  component: VerbatimCloudView,
  report: { configuration: "automatic" },
  createDefaultConfiguration: () =>
    createDefaultConfiguration("verbatim-cloud"),
};

const siMetamodel: ViewDefinition = {
  id: "si-metamodel",
  title: "Métamodèle du SI",
  shortTitle: "Métamodèle SI",
  description:
    "Définir la grammaire du référentiel : couches, types d’objets, relations autorisées et cardinalités.",
  icon: "network",
  component: SIMetamodelView,
  report: {
    configuration: "provided",
    reason:
      "Le métamodèle doit provenir des types et relations du référentiel.",
  },
  createDefaultConfiguration: () => createDefaultConfiguration("si-metamodel"),
};

export const viewRegistry = new ViewRegistry([verbatimCloud, siMetamodel]);
