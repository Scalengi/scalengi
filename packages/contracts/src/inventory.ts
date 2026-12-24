import { z } from "zod";
import { idSchema, localeSchema, nameSchema } from "./workspace.js";

const key = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
  .refine((v) => !["__proto__", "constructor", "prototype"].includes(v));
/** Attribute types of a metamodel type, including date, url and choice. */
export const inventoryAttributeTypes = [
  "text",
  "long_text",
  "number",
  "boolean",
  "date",
  "url",
  "choice",
  "relation",
] as const;
export const inventoryChoiceOptionLimit = 100;
/** One option of a choice attribute: the value stores its stable id. */
export const inventoryChoiceOptionSchema = z.strictObject({
  id: idSchema,
  label: z.string().trim().min(1).max(120),
});
export const inventoryAttributeSchema = z.strictObject({
  id: idSchema,
  key,
  label: nameSchema,
  type: z.enum(inventoryAttributeTypes),
  required: z.boolean(),
  relationInventoryId: idSchema.nullable().optional(),
  relationCardinality: z.enum(["single", "multiple"]).optional(),
  /** Choice only: the options in display order and single or multiple choice. */
  options: z
    .array(inventoryChoiceOptionSchema)
    .min(1)
    .max(inventoryChoiceOptionLimit)
    .optional(),
  choiceCardinality: z.enum(["single", "multiple"]).optional(),
  /** The attribute group it shows in; none means the default section. */
  groupId: idSchema.nullable().optional(),
});
export const inventoryAttributeGroupLimit = 20;
/** A named group of attributes of a type, in display order. */
export const inventoryAttributeGroupSchema = z.strictObject({
  id: idSchema,
  label: z.string().trim().min(1).max(120),
});
export const inventoryDefinitionInputSchema = z.strictObject({
  id: idSchema,
  name: nameSchema,
  description: z.string().max(2000),
  icon: z.string().regex(/^[a-z][a-z0-9-]{0,49}$/),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  attributes: z.array(inventoryAttributeSchema).min(1).max(100),
  /** Optional so that earlier files and presets still parse. */
  attributeGroups: z
    .array(inventoryAttributeGroupSchema)
    .max(inventoryAttributeGroupLimit)
    .optional(),
});
/** A stored type may hold relations only, which are not among its attributes (ADR 0055). */
const storedAttributes = {
  attributes: z.array(inventoryAttributeSchema).max(100),
};
const version = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const dates = {
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
};
export const inventoryDefinitionSchema = inventoryDefinitionInputSchema.extend({
  ...storedAttributes,
  ...dates,
  version,
  /** Shared with chosen members or roles only. */
  restricted: z.boolean().optional(),
  /** Its objects show where they are linked; only administrators open its list. */
  linksOnly: z.boolean().optional(),
  /** The reader's grant: owner or admin, or an explicit share. Null when open to all. */
  access: z.enum(["admin", "edit", "view"]).nullable().optional(),
  /** An OData feed drives the attributes and the objects, read-only here. */
  fed: z.boolean().optional(),
  /** Whether the reader may write its objects. */
  editable: z.boolean().optional(),
});
/** Access to one inventory: open to all readers until restricted. */
export const inventoryAccessInputSchema = z.strictObject({
  restricted: z.boolean(),
  /** Absent: unchanged. Set by administrators only, never with `restricted`. */
  linksOnly: z.boolean().optional(),
});
export const inventoryAccessSchema = z.strictObject({
  restricted: z.boolean(),
  linksOnly: z.boolean(),
  /** Whether the reader may enter or leave the "links only" mode. */
  administrator: z.boolean(),
  /** Configure right, and editing access once restricted. */
  manageable: z.boolean(),
  permissions: z
    .array(
      z.strictObject({
        id: idSchema,
        userId: idSchema.nullable(),
        roleId: idSchema.nullable(),
        permission: z.enum(["view", "edit"]),
        label: z.string(),
      }),
    )
    .max(1500),
  directory: z.strictObject({
    members: z.array(z.strictObject({ id: idSchema, name: nameSchema })),
    roles: z.array(z.strictObject({ id: idSchema, name: nameSchema })),
  }),
});
export type InventoryAccess = z.infer<typeof inventoryAccessSchema>;
export const inventoryValueSchema = z.union([
  z.string().max(20000),
  z.number().finite(),
  z.boolean(),
  z.array(idSchema).max(1000),
  z.null(),
]);
export const inventoryValuesSchema = z.record(key, inventoryValueSchema);
/** Text attributes in one more language, by key (ADR 0057); an empty text is not kept. */
export const inventoryTranslationsSchema = z.partialRecord(
  localeSchema,
  z.record(key, z.string().max(20000)),
);
export type InventoryTranslations = z.infer<typeof inventoryTranslationsSchema>;
/** The object came from the inventory's OData source. */
export const inventoryObjectSourceSchema = z.strictObject({
  key: z.string().max(500),
  missing: z.boolean(),
});
export const inventoryObjectSchema = z.strictObject({
  id: idSchema,
  inventoryId: idSchema,
  /** Always the reference, whatever the language asked for. */
  values: inventoryValuesSchema,
  /** The languages the organization offers; absent while the option is off. */
  translations: inventoryTranslationsSchema.optional(),
  ...dates,
  version,
  source: inventoryObjectSourceSchema.nullable().optional(),
});
export const inventorySaveInputSchema = z.strictObject({
  definition: inventoryDefinitionInputSchema,
  expectedVersion: version.nullable(),
});
/** The objects a type change could not convert, per attribute. */
export const inventoryConversionCheckSchema = z.strictObject({
  blockers: z
    .array(
      z.strictObject({
        attributeId: z.string().max(120),
        attribute: z.string().max(120),
        objects: z
          .array(z.strictObject({ id: z.uuid(), name: z.string().max(500) }))
          .max(5),
        count: z.number().int().min(1),
      }),
    )
    .max(200),
});
/*
 * Relations of the metamodel (ADR 0055): one type of link between two inventory types, with
 * a text for each reading direction. A link is stored once; the opposite is a reading.
 */
const cardinality = z.enum(["single", "multiple"]);
const relationFields = {
  id: idSchema,
  key,
  sourceTypeId: idSchema,
  targetTypeId: idSchema,
  /** Reads from the source to the target: "uses". */
  forwardLabel: z.string().trim().min(1).max(120),
  /** Reads from the target to the source: "is used by". Null: not written yet, or the
   * relation reads the same both ways. */
  reverseLabel: z.string().trim().min(1).max(120).nullable(),
  description: z.string().max(2000),
  targetsPerSource: cardinality,
  sourcesPerTarget: cardinality,
  /** Every source needs at least one target: refused at save. */
  targetRequired: z.boolean(),
  /** Every target should have a source: shown, never refused. */
  sourceRequired: z.boolean(),
  /** Reads the same both ways, between objects of one type. */
  symmetric: z.boolean(),
  /** No object may lead back to itself. */
  acyclic: z.boolean(),
};
export const inventoryRelationInputSchema = z.strictObject(relationFields);
export const inventoryRelationSchema = z.strictObject({
  ...relationFields,
  ...dates,
  version,
  /** Links in use; null without the right to manage the metamodel. */
  links: z.number().int().nonnegative().nullable(),
});
export const inventoryRelationsSchema = z.strictObject({
  relations: z.array(inventoryRelationSchema).max(25000),
  canEdit: z.boolean(),
});
export const inventoryRelationSaveInputSchema = z.strictObject({
  relation: inventoryRelationInputSchema,
  expectedVersion: version.nullable(),
});
/** What the stored links or objects would break in new rules. */
export const inventoryRelationCheckSchema = z.strictObject({
  blockers: z
    .array(
      z.strictObject({
        reason: z.enum([
          "types",
          "targets",
          "sources",
          "loop",
          "required",
          "duplicate",
        ]),
        objects: z
          .array(z.strictObject({ id: idSchema, name: z.string().max(500) }))
          .max(5),
        count: z.number().int().min(1),
      }),
    )
    .max(6),
});
const linkDirection = z.enum(["forward", "reverse", "both"]);
const linkChanges = z
  .array(
    z.strictObject({
      relationId: idSchema,
      /** Seen from the object of the request; "both" for a symmetric relation. */
      direction: linkDirection,
      objectId: idSchema,
    }),
  )
  .max(1000);
/** Links to add and to remove, all or nothing. */
export const inventoryLinksInputSchema = z.strictObject({
  add: linkChanges,
  remove: linkChanges,
});
/** The relations of an object, or of a type, read from its side. */
export const inventoryLinksSchema = z.strictObject({
  groups: z
    .array(
      z.strictObject({
        relationId: idSchema,
        direction: linkDirection,
        /** Null while the text of this direction is not written. */
        label: z.string().max(120).nullable(),
        forwardLabel: z.string().max(120),
        description: z.string().max(2000),
        typeId: idSchema,
        typeName: nameSchema,
        multiple: z.boolean(),
        required: z.boolean(),
        /** The reader may add and remove these links. */
        editable: z.boolean(),
        total: z.number().int().nonnegative(),
        links: z
          .array(z.strictObject({ id: idSchema, name: z.string().max(500) }))
          .max(1000),
      }),
    )
    .max(25000),
});
export type InventoryRelation = z.infer<typeof inventoryRelationSchema>;
export type InventoryRelationInput = z.infer<
  typeof inventoryRelationInputSchema
>;
export type InventoryRelations = z.infer<typeof inventoryRelationsSchema>;
export type InventoryRelationCheck = z.infer<
  typeof inventoryRelationCheckSchema
>;
export type InventoryLinks = z.infer<typeof inventoryLinksSchema>;
export type InventoryLinksInput = z.infer<typeof inventoryLinksInputSchema>;
export const inventoryObjectInputSchema = z.strictObject({
  values: inventoryValuesSchema,
  /** Those sent replace the stored ones; left out, they stay. */
  translations: inventoryTranslationsSchema.optional(),
  /** Links changed with the object, in either direction, applied after the values. */
  links: inventoryLinksInputSchema.optional(),
  expectedVersion: version.nullable(),
});
export const inventoryDeleteInputSchema = z.strictObject({
  expectedVersion: version,
});
export const inventoriesSchema = z.strictObject({
  inventories: z.array(inventoryDefinitionSchema).max(250),
  canEdit: z.boolean(),
});
export const inventoryPageSchema = z.strictObject({
  /** Present when an extension lays live values over numeric fields. */
  liveValues: z
    .strictObject({
      boundCount: z.number().int().nonnegative(),
      unavailableCount: z.number().int().nonnegative(),
    })
    .optional(),
  inventory: inventoryDefinitionSchema,
  items: z.array(inventoryObjectSchema).max(50),
  titles: z.record(idSchema, z.string().max(20000)),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  limit: z.number().int().positive().max(50),
  /** Attributes fed by the OData source, read-only on the objects it brings. */
  sourceAttributes: z.array(key).max(100).optional(),
});
/*
 * Metamodel layers of an organization: ordered groups of inventory types on the
 * metamodel map. A type sits in one layer at most; without one it shows in "Other types".
 * One version covers the whole set: every write sends the version it read.
 */
export const inventoryLayerLimit = 20;
const layerLabel = z.string().trim().min(1).max(120);
export const inventoryLayerSchema = z.strictObject({
  id: idSchema,
  label: layerLabel,
  typeIds: z.array(idSchema).max(250),
});
export const inventoryLayersSchema = z.strictObject({
  layers: z.array(inventoryLayerSchema).max(inventoryLayerLimit),
  version,
  canEdit: z.boolean(),
});
export const inventoryLayerInputSchema = z.strictObject({
  label: layerLabel,
  expectedVersion: version,
});
export const inventoryLayerOrderInputSchema = z.strictObject({
  ids: z.array(idSchema).max(inventoryLayerLimit),
  expectedVersion: version,
});
export const inventoryLayerAssignInputSchema = z.strictObject({
  layerId: idSchema.nullable(),
  expectedVersion: version,
});
export const inventoryRepositorySchema = z.strictObject({
  /** 1: relations among the attributes. 2: relations apart, with both texts. */
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  id: idSchema,
  name: nameSchema,
  ...dates,
  inventories: z
    .array(
      inventoryDefinitionInputSchema.extend({ ...storedAttributes, ...dates }),
    )
    .max(250),
  items: z
    .array(inventoryObjectSchema.omit({ version: true, source: true }))
    .max(10000),
  /** Optional so that earlier files still import. */
  layers: z.array(inventoryLayerSchema).max(inventoryLayerLimit).optional(),
  relations: z.array(inventoryRelationInputSchema).max(25000).optional(),
});
export const inventoryImportInputSchema = z.strictObject({
  repository: inventoryRepositorySchema,
  mode: z.literal("merge"),
});
export const inventoryImportResultSchema = z.strictObject({
  inventories: z.number().int().nonnegative(),
  objects: z.number().int().nonnegative(),
});
export type InventoryDefinition = z.infer<typeof inventoryDefinitionSchema>;
export type InventoryAttributeDefinition = z.infer<
  typeof inventoryAttributeSchema
>;
export type InventoryAttributeGroup = z.infer<
  typeof inventoryAttributeGroupSchema
>;
export type InventoryObject = z.infer<typeof inventoryObjectSchema>;
export type InventoryLayer = z.infer<typeof inventoryLayerSchema>;
export type InventoryLayers = z.infer<typeof inventoryLayersSchema>;

export const metamodelPresetSchema = z.strictObject({
  key: z.literal("enterprise-v4"),
  version: z.literal(1),
  name: nameSchema,
  description: z.string().max(2000),
  groups: z
    .array(
      z.strictObject({
        id: z.string().max(40),
        label: nameSchema,
        typeIds: z.array(idSchema).max(250),
      }),
    )
    .max(10),
  definitions: z.array(inventoryDefinitionInputSchema).length(12),
  relations: z.array(inventoryRelationInputSchema).max(200),
  availability: z.enum(["available", "installed", "partial", "conflict"]),
});
export const metamodelInstallInputSchema = z.strictObject({});
export type MetamodelPreset = z.infer<typeof metamodelPresetSchema>;

/*
 * Inventory lists (ADR 0034): filters, sort and saved list views. The API
 * checks every field against the inventory definition and the operator against its type.
 */
const listField = z.union([key, z.enum(["updatedAt", "createdAt"])]);
export const inventoryFilterSchema = z.discriminatedUnion("op", [
  z.strictObject({
    field: listField,
    op: z.enum(["contains", "equals"]),
    value: z.string().trim().min(1).max(200),
  }),
  z.strictObject({ field: listField, op: z.enum(["empty", "not_empty"]) }),
  z.strictObject({
    field: listField,
    op: z.enum(["eq", "lt", "gt"]),
    value: z.number().finite(),
  }),
  z.strictObject({
    field: listField,
    op: z.literal("between"),
    value: z.tuple([z.number().finite(), z.number().finite()]),
  }),
  z.strictObject({ field: listField, op: z.literal("is"), value: z.boolean() }),
  z.strictObject({
    field: listField,
    op: z.literal("includes_any"),
    value: z.array(idSchema).min(1).max(50),
  }),
  z.strictObject({
    field: listField,
    op: z.enum(["before", "after"]),
    value: z.iso.datetime({ offset: true }),
  }),
]);
export const inventorySortSchema = z.strictObject({
  field: listField,
  direction: z.enum(["asc", "desc"]),
});
/** Filters, sort and columns of a list, shared by the query and the saved views. */
export const inventoryListSettingsSchema = z.strictObject({
  filters: z.array(inventoryFilterSchema).max(10).default([]),
  match: z.enum(["all", "any"]).default("all"),
  sort: z.array(inventorySortSchema).max(2).default([]),
  /** Visible attribute keys, in order; empty means the default columns. */
  columns: z.array(key).max(100).default([]),
});
export const inventoryObjectsQueryInputSchema = z.strictObject({
  search: z.string().trim().max(120).default(""),
  filters: inventoryListSettingsSchema.shape.filters,
  match: inventoryListSettingsSchema.shape.match,
  sort: inventoryListSettingsSchema.shape.sort,
  page: z.number().int().min(1).max(10000).default(1),
  limit: z.number().int().min(1).max(50).default(50),
});
/** One change applied to several objects in one transaction: all or nothing. */
export const inventoryBulkInputSchema = z.union([
  z.strictObject({
    items: z
      .array(z.strictObject({ id: idSchema, expectedVersion: version }))
      .min(1)
      .max(100),
    set: inventoryValuesSchema.refine((v) => Object.keys(v).length === 1, {
      message: "Exactly one field",
    }),
  }),
  z.strictObject({
    items: z
      .array(z.strictObject({ id: idSchema, expectedVersion: version }))
      .min(1)
      .max(100),
    delete: z.literal(true),
  }),
]);
export const inventoryBulkResultSchema = z.strictObject({
  count: z.number().int().nonnegative(),
});
export const inventoryListViewInputSchema = z.strictObject({
  name: nameSchema,
  visibility: z.enum(["private", "organization"]),
  settings: inventoryListSettingsSchema,
  expectedVersion: version.nullable(),
});
export const inventoryListViewSchema = z.strictObject({
  id: idSchema,
  inventoryId: idSchema,
  name: nameSchema,
  visibility: z.enum(["private", "organization"]),
  settings: inventoryListSettingsSchema,
  /** True for the views of the current user. */
  owned: z.boolean(),
  version,
  updatedAt: dates.updatedAt,
});
export const inventoryListViewsSchema = z.strictObject({
  views: z.array(inventoryListViewSchema).max(200),
});
export type InventoryFilter = z.infer<typeof inventoryFilterSchema>;
export type InventorySort = z.infer<typeof inventorySortSchema>;
export type InventoryListSettings = z.infer<typeof inventoryListSettingsSchema>;
export type InventoryObjectsQuery = z.infer<
  typeof inventoryObjectsQueryInputSchema
>;
export type InventoryListView = z.infer<typeof inventoryListViewSchema>;

/*
 * OData source feeding one inventory. Secrets are write-only.
 * ADR 0038: the feed drives the inventory. Its attributes are derived from
 * the feed metadata on every run and its objects are exactly the feed rows; the stored
 * mapping is that derived correspondence, never chosen by hand.
 */
const odataName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z_][A-Za-z0-9_.]*$/);
export const inventorySourceAuthKindSchema = z.enum([
  "none",
  "basic",
  "bearer",
]);
/** Every `scheduleEvery` minutes (at least 15), hours or days. */
export const inventorySourceScheduleSchema = z.enum([
  "off",
  "minutes",
  "hours",
  "days",
]);
export const inventorySourceMappingSchema = z
  .array(z.strictObject({ property: odataName, attribute: key }))
  .max(100);
const connection = {
  serviceUrl: z
    .string()
    .min(9)
    .max(2000)
    .regex(/^https?:\/\/[^\s]+$/),
  authKind: inventorySourceAuthKindSchema,
  username: z.string().max(200),
  /** Null keeps the stored secret, only while the service host is unchanged. */
  secret: z.string().min(1).max(4000).nullable(),
};
export const inventorySourceDiscoverInputSchema = z.strictObject(connection);
export const inventorySourceDiscoverySchema = z.strictObject({
  entitySets: z
    .array(
      z.strictObject({
        name: z.string().max(200),
        entityType: z.string().max(400),
        key: z.array(z.string().max(200)).max(20),
        properties: z
          .array(
            z.strictObject({
              name: z.string().max(200),
              type: z.string().max(400),
              nullable: z.boolean(),
            }),
          )
          .max(500),
      }),
    )
    .max(500),
});
export const inventorySourcePreviewInputSchema = z.strictObject({
  ...connection,
  entitySet: odataName,
  keyProperty: odataName,
});
export const inventorySourceErrorSchema = z.strictObject({
  code: z.string().max(80),
  detail: z.string().max(200).nullable(),
});
export const inventorySourcePreviewSchema = z.strictObject({
  /** Attributes the inventory will take from the feed, title first. */
  attributes: z
    .array(
      z.strictObject({
        key,
        label: z.string().max(120),
        type: z.enum(["text", "boolean", "number"]),
        property: z.string().max(200),
      }),
    )
    .max(100),
  rows: z
    .array(
      z.strictObject({
        key: z.string().max(500),
        values: inventoryValuesSchema,
      }),
    )
    .max(20),
  error: inventorySourceErrorSchema.nullable(),
});
export const inventorySourceInputSchema = z.strictObject({
  ...connection,
  entitySet: odataName,
  keyProperty: odataName,
  schedule: inventorySourceScheduleSchema,
  scheduleEvery: z.number().int().min(1).max(999).default(1),
  expectedVersion: version.nullable(),
});
const timestamp = z.iso.datetime({ offset: true });
export const inventorySourceRunSchema = z.strictObject({
  id: idSchema,
  trigger: z.enum(["manual", "schedule"]),
  status: z.enum(["running", "succeeded", "failed"]),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  /** Objects removed because the feed no longer has them. */
  missing: z.number().int().nonnegative(),
  error: z.string().max(80).nullable(),
  errorDetail: z.string().max(200).nullable(),
  startedAt: timestamp,
  finishedAt: timestamp.nullable(),
});
export const inventorySourceSchema = z.strictObject({
  source: z
    .strictObject({
      serviceUrl: z.string().max(2000),
      entitySet: z.string().max(200),
      authKind: inventorySourceAuthKindSchema,
      username: z.string().max(200),
      hasSecret: z.boolean(),
      keyProperty: z.string().max(200),
      mapping: inventorySourceMappingSchema,
      schedule: inventorySourceScheduleSchema,
      scheduleEvery: z.number().int().min(1).max(999),
      version,
      /** A manual run waits or a run is in progress. */
      pending: z.boolean(),
      nextRunAt: timestamp.nullable(),
      updatedAt: timestamp,
    })
    .nullable(),
  runs: z.array(inventorySourceRunSchema).max(20),
  /** What connecting the feed replaces: objects (some linked to diagram elements) and attributes. */
  impact: z.strictObject({
    objects: z.number().int().nonnegative(),
    linkedObjects: z.number().int().nonnegative(),
    attributes: z.number().int().nonnegative(),
  }),
  /** Configure right and editing access to the inventory. */
  manageable: z.boolean(),
  /** Editing right: may ask for a run. */
  canSync: z.boolean(),
  /** A server key is configured: passwords and tokens can be stored. */
  encryption: z.boolean(),
  /**
   * The inventory is fed by an external source. Without
   * `odata.manage` or `inventory.configure`, this is all the answer says.
   */
  external: z.boolean(),
});
export const inventorySourceSyncInputSchema = z.strictObject({
  /** The refused run (`ODATA_FEED_SHRUNK`) whose removals the person confirms. */
  acceptRun: idSchema.optional(),
});
export type InventorySource = z.infer<typeof inventorySourceSchema>;
export type InventorySourceDiscovery = z.infer<
  typeof inventorySourceDiscoverySchema
>;
export type InventorySourcePreview = z.infer<
  typeof inventorySourcePreviewSchema
>;
