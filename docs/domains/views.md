# Reports and Views — removed from V1

Status: removed on 30 November 2026 at the owner's request (removal notes). The original code (Reports page, builder, question library, six engines, Rust `views` module, `reports.ts` contracts) is kept in the `archive/reports-views-v0` branch (from `main` `7a71912`). History: [ADR 0019](../adr/0019-control-and-report-modules.md), [ADR 0034](../adr/0034-inventory-and-views-in-the-core.md).

## What remains

Two canvases, each in the feature that uses it:

- The **verbatim cloud** of the feedback analysis: `features/feedback/verbatim-cloud/VerbatimCloud.tsx`, shown by `features/feedback/FeedbackReport.tsx` (page `#feedback-analysis`). On the API side, `modules/feedback/analyses.rs` and the `/api/v1/feedback-reports*` routes. Contract: [Feedback](feedback.md).
- The **metamodel map** in the settings: `features/inventory/metamodel-map/MetamodelMap.tsx`, fed by `features/inventory/metamodel-projection.ts` and shown by `MetamodelView.tsx`. It describes the declared types and relations, with no invented object or example.

They share `shared/view-surface` (the surface, its compact toolbar and the texts React Flow reads out). Their texts are in the `fr`, `en` and `es` catalogs like the rest of the interface (`feedback.cloud`, `inventory.metamodel.map`, `viewSurface`). The map has its own `@xyflow/react` instance, isolated from Modeling. Both are mounted in a `PackageMount`; their style sheet `styles/views.css` stays limited to `.scalengi-views-surface` and reads the host's tokens (`--bg`, `--text`, `--line`, `--accent`, `--secondary`). The former registry, configuration schema, example data and second dictionary were removed in backlog #19. They are not a page and have no organization module or permission of their own.

## Data kept

The `saved_reports` table remains: it holds the verbatim analyses (`source_kind = 'feedback'`) and keeps the former inventory reports, which are no longer read. No data was deleted.
