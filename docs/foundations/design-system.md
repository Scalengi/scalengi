# Scalengi visual identity

The owner asked for a visual identity specific to Scalengi, reusable in the modeling libraries. The first shared base, Scalengi Atelier v1, is defined in the Modeling package.

The [versioned guidelines](https://github.com/Scalengi/scalengi-modeling/blob/main/docs/design/scalengi-atelier.md) and their executable values have a single source: `docs/design/scalengi-atelier.md` and `packages/core/src/appearance.ts` in the standalone Modeling repository. Palette and metrics are public data exported by `/core`, with no React, DOM or transport. Shape libraries reuse `ShapeDefinition.appearance`, the same primitives and the same interaction states. A custom inspector can use the controlled `DiagramColorPresets` component.

Every new library must pick its business silhouette within this base and stay neutral by default. Automatic colours require a documented convention and `appearance.colorPolicy = "notation"`, as ArchiMate does; manual colours keep priority. A library must keep the differences between notations, then check readability, accessibility, export and small screens. Drawing rules must not be duplicated in the platform. The package's internal classes and React Flow stay out of the host. For another standalone product, reuse the rules and presentation data through its public contract; do not import a renderer or a business API just to share a colour.

The logo, navigation, themes and proportions of the Scalengi interface remain the platform's reference. The guidelines for drawing content complete this reference.
