import { z } from "zod";
import { idSchema } from "./workspace.js";
import { occurrenceIdSchema } from "./modeling.js";
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/**
 * An element links to a process or an inventory object; a catalog is not a
 * link target.
 */
export const processLinkTargetTypeSchema = z.enum(["process", "inventory"]);
export const processLinkTargetSchema = z.strictObject({
  targetType: processLinkTargetTypeSchema,
  targetId: idSchema,
  /** Diagram targets only: the element the diagram opens on. */
  targetElementId: occurrenceIdSchema.optional(),
});
export const processLinkSnapshotSchema = processLinkTargetSchema.extend({
  elementId: z.string().min(1).max(120),
});
export const processLinkSchema = processLinkTargetSchema.extend({
  label: z.string().max(120),
  /** Process targets: the catalog that holds the process. */
  catalogId: idSchema.optional(),
  /** Inventory targets: the inventory of the object, for its link and its context. */
  inventoryId: idSchema.optional(),
  inventoryName: z.string().max(120).optional(),
  /** Current label of `targetElementId` in the target diagram. */
  targetElementLabel: z.string().max(120).optional(),
  /** The element was removed from the target: the link opens the whole diagram. */
  targetElementMissing: z.literal(true).optional(),
});
export const processLinksSchema = z.strictObject({
  revision,
  editable: z.boolean(),
  links: z.array(processLinkSchema).max(32),
  unavailable: z.number().int().min(0).max(32),
});
export const processLinksInputSchema = z.strictObject({
  revision,
  links: z.array(processLinkTargetSchema).max(32),
});
export const processLinkTargetsInputSchema = z.strictObject({
  targetType: processLinkTargetTypeSchema.default("process"),
  search: z.string().trim().max(120).default(""),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(20),
  /** Narrows the search to one catalog (diagrams) or one inventory (objects). */
  scopeId: idSchema.optional(),
});
export const processLinkScopesInputSchema = z.strictObject({
  targetType: processLinkTargetTypeSchema.default("process"),
});
/**
 * Catalogs holding diagrams the actor can read, or inventories holding objects:
 * the first choice of a link, as the role is for a responsibility.
 */
export const processLinkScopesSchema = z.strictObject({
  scopes: z
    .array(
      z.strictObject({
        id: idSchema,
        name: z.string().max(200),
        count: z.number().int().min(1),
      }),
    )
    .max(500),
});
export const processLinkTargetsSchema = z.strictObject({
  targets: z.array(processLinkSchema).max(20),
  total: z.number().int().min(0),
  page: z.number().int().positive(),
  limit: z.number().int().min(1).max(20),
});
/** Diagram elements that point at an inventory object. */
export const inventoryObjectOccurrencesSchema = z.strictObject({
  occurrences: z
    .array(
      z.strictObject({
        processId: idSchema,
        processName: z.string().max(200),
        catalogId: idSchema,
        elementId: z.string().min(1).max(120),
        elementLabel: z.string().max(120),
        shapeId: z.string().max(200),
      }),
    )
    .max(500),
  hidden: z.number().int().min(0),
});
/** Parents of a diagram: readable elements of other diagrams linking to it. */
export const processLinkSourcesSchema = z.strictObject({
  sources: z
    .array(
      z.strictObject({
        processId: idSchema,
        processName: z.string().max(200),
        catalogId: idSchema,
        elementId: z.string().min(1).max(120),
        elementLabel: z.string().max(120),
        /** The element of this diagram the parent's link aims at, if any. */
        targetElementId: occurrenceIdSchema.optional(),
      }),
    )
    .max(200),
  hidden: z.number().int().min(0),
});
export type ProcessLinkSource = z.infer<
  typeof processLinkSourcesSchema
>["sources"][number];
export type ProcessLinkTarget = z.infer<typeof processLinkTargetSchema>;
export type ProcessLinkTargetType = z.infer<typeof processLinkTargetTypeSchema>;
export type ProcessLink = z.infer<typeof processLinkSchema>;
export type ProcessLinkScope = z.infer<
  typeof processLinkScopesSchema
>["scopes"][number];
