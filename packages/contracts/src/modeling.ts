import { z } from "zod";
import { idSchema } from "./workspace.js";
export const MODELING_PACKAGE_VERSION = "1.0.0";
// Explicitly reviewed producers of the same v1 document/transaction format.
export const MODELING_DOCUMENT_PACKAGE_VERSIONS = [
  "0.1.0-alpha.2",
  "0.1.0-alpha.3",
  "0.1.0-alpha.4",
  "0.1.0-alpha.5",
  "0.1.0-alpha.6",
  "0.1.0-alpha.7",
  "0.1.0-alpha.8",
  "0.1.0-alpha.10",
  "0.1.0-alpha.11",
  "0.1.0-alpha.12",
  "0.1.0-alpha.13",
  "0.1.0-alpha.14",
  "0.1.0-alpha.15",
  "0.1.0-alpha.16",
  "0.1.0-alpha.17",
  "0.1.0-alpha.18",
  "0.1.0-alpha.19",
  "0.1.0-alpha.20",
  "0.1.0-alpha.21",
  "0.1.0-alpha.22",
  "0.1.0-alpha.23",
  "0.1.0-alpha.24",
  "0.1.0-alpha.25",
  "0.1.0-alpha.26",
  "0.1.0-alpha.27",
  "0.1.0-alpha.28",
  MODELING_PACKAGE_VERSION,
] as const;
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const occurrenceIdSchema = z
  .string()
  .min(1)
  .max(120)
  .refine((id) => !["__proto__", "constructor", "prototype"].includes(id));
export const modelingTransactionInputSchema = z.strictObject({
  protocolVersion: z.literal(1),
  id: idSchema,
  documentId: idSchema,
  baseRevision: revision,
  mutations: z.array(z.unknown()).min(1).max(100000),
});
export const modelingSnapshotSchema = z.strictObject({
  revision,
  document: z.unknown(),
  editable: z.boolean(),
  packageVersion: z.enum(MODELING_DOCUMENT_PACKAGE_VERSIONS),
  libraries: z
    .array(z.strictObject({ id: z.string(), version: z.string() }))
    .max(100),
});
export const modelingCommitSchema = z.strictObject({
  revision: revision.min(1),
  transaction: modelingTransactionInputSchema,
});
export const modelingJournalSchema = z.strictObject({
  commits: z.array(modelingCommitSchema).max(100),
  revision,
});
export const modelingJournalInputSchema = z.strictObject({
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
});
export const modelingResumeInputSchema = z.strictObject({
  ids: z.array(idSchema).max(1000),
});
export const modelingResumeSchema = z.strictObject({
  snapshot: modelingSnapshotSchema,
  resolutions: z
    .array(
      z.strictObject({ id: idSchema, status: z.enum(["accepted", "unseen"]) }),
    )
    .max(1000),
});
const propertyValue = z.union([
  z.string().max(1000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export const modelingElementSchema = z.strictObject({
  id: occurrenceIdSchema,
  kind: z.enum(["node", "edge"]),
  type: z.string().max(120),
  semanticType: z.string().nullable(),
  label: z.string().max(300),
  parentId: occurrenceIdSchema.nullable(),
  sourceId: occurrenceIdSchema.nullable(),
  targetId: occurrenceIdSchema.nullable(),
  properties: z.record(z.string(), propertyValue),
});
export const modelingElementsSchema = z.strictObject({
  elements: z.array(modelingElementSchema).max(100),
  next: occurrenceIdSchema.nullable(),
});
export const modelingElementsInputSchema = z
  .strictObject({
    kind: z.enum(["node", "edge"]).optional(),
    type: z.string().min(1).max(120).optional(),
    semanticType: z.string().min(1).max(120).optional(),
    search: z.string().max(120).optional(),
    parentId: occurrenceIdSchema.optional(),
    propertyKey: z.string().min(1).max(80).optional(),
    propertyValue: z.string().max(1000).optional(),
    propertyType: z
      .enum(["string", "number", "boolean", "null"])
      .default("string"),
    after: occurrenceIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(
    (input) =>
      (input.propertyKey === undefined) === (input.propertyValue === undefined),
    "Property key and value required together",
  )
  .refine(
    (input) =>
      input.propertyValue === undefined ||
      input.propertyType === "string" ||
      (input.propertyType === "boolean" &&
        ["true", "false"].includes(input.propertyValue)) ||
      (input.propertyType === "null" && input.propertyValue === "null") ||
      (input.propertyType === "number" &&
        input.propertyValue.trim() !== "" &&
        Number.isFinite(Number(input.propertyValue)) &&
        Math.abs(Number(input.propertyValue)) <= 1000000),
    "Invalid typed property value",
  );
export const modelingNeighborhoodSchema = z.strictObject({
  element: modelingElementSchema,
  parent: modelingElementSchema.nullable(),
  children: z.array(modelingElementSchema).max(100),
  connections: z.array(modelingElementSchema).max(100),
  neighbors: z.array(modelingElementSchema).max(100),
  truncated: z.boolean(),
});
export type ModelingElementsInput = z.infer<typeof modelingElementsInputSchema>;
