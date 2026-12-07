import {
  processLinkSnapshotSchema,
  processLinkSchema,
} from "./process-links.js";
import { z } from "zod";
import { responsibilitySnapshotSchema } from "./responsibilities.js";
import { idSchema, processInputSchema } from "./workspace.js";
import { modelingSnapshotSchema } from "./modeling.js";

export const processVersionStatusSchema = z.enum([
  "draft",
  "review",
  "approved",
  "published",
  "archived",
]);
export const processVersionActionSchema = z.enum([
  "submit",
  "approve",
  "reject",
  "publish",
  "archive",
  /** Gérer takes a version out of review, back to draft. */
  "withdraw",
]);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const processVersionCaptureInputSchema = z.strictObject({
  requestId: idSchema,
  processVersion: z.number().int().positive(),
  linkRevision: revision.default(0),
  documentRevision: revision,
  responsibilityRevision: revision.default(0),
});
export const processVersionTransitionInputSchema = z
  .strictObject({
    action: processVersionActionSchema,
    stateVersion: z.number().int().min(1).max(199),
    reason: z.string().trim().max(2000).default(""),
  })
  .refine(
    (v) => !["reject", "archive"].includes(v.action) || v.reason.length > 0,
  );
export const processVersionSummarySchema = z.strictObject({
  id: idSchema,
  number: z.number().int().min(1).max(1000),
  status: processVersionStatusSchema,
  stateVersion: z.number().int().min(1).max(200),
  documentRevision: revision,
  responsibilityRevision: revision.default(0),
  linkRevision: revision.default(0),
  processVersion: z.number().int().positive(),
  name: z.string().max(120),
  createdBy: idSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  outdated: z.boolean(),
});
export const processVersionsSchema = z.strictObject({
  versions: z.array(processVersionSummarySchema).max(50),
  total: z.number().int().min(0).max(1000),
  page: z.number().int().min(1),
  limit: z.number().int().min(1).max(50),
  editable: z.boolean(),
  manageable: z.boolean(),
  processVersion: z.number().int().positive(),
  documentRevision: revision,
  responsibilityRevision: revision.default(0),
  linkRevision: revision.default(0),
  publishedVersionId: idSchema.nullable(),
});
export const processVersionMetadataSchema = processInputSchema.extend({
  version: z.number().int().positive(),
  catalogId: idSchema,
  ownerId: idSchema,
});
export const processVersionSchema = z.strictObject({
  version: processVersionSummarySchema,
  metadata: processVersionMetadataSchema,
  snapshot: modelingSnapshotSchema.extend({ editable: z.literal(false) }),
  responsibilities: responsibilitySnapshotSchema,
  links: z
    .array(processLinkSnapshotSchema.merge(processLinkSchema))
    .max(10000)
    .default([]),
  unavailableLinks: z.number().int().min(0).max(10000).default(0),
  events: z
    .array(
      z.strictObject({
        sequence: z.number().int().min(1).max(200),
        actorId: idSchema,
        action: z.enum([
          "capture",
          "submit",
          "approve",
          "reject",
          "publish",
          "archive",
          "supersede",
          "withdraw",
        ]),
        fromStatus: processVersionStatusSchema.nullable(),
        toStatus: processVersionStatusSchema,
        reason: z.string().max(2000),
        /** The step an approval agreed to, from 0. */
        stage: z.number().int().min(0).max(20).nullable().default(null),
        /** Who did it, when still a member. */
        actorName: z.string().nullable().default(null),
        createdAt: z.string(),
      }),
    )
    .max(200),
});
export type ProcessVersionSummary = z.infer<typeof processVersionSummarySchema>;
export type ProcessVersion = z.infer<typeof processVersionSchema>;
export type ProcessVersionAction = z.infer<typeof processVersionActionSchema>;

const restoreHeads = {
  documentRevision: revision,
  processVersion: z.number().int().positive(),
  responsibilityRevision: revision,
  linkRevision: revision,
};
export const processVersionRestoreInputSchema = z.strictObject({
  ...restoreHeads,
  requestId: idSchema,
  sessionId: idSchema,
  reason: z.string().trim().min(1).max(2000),
});
export const processVersionRestorePreviewSchema = z.strictObject({
  ...restoreHeads,
  editable: z.boolean(),
  changes: z.strictObject({
    added: z.number().int().min(0),
    removed: z.number().int().min(0),
    changed: z.number().int().min(0),
    responsibilities: z.number().int().min(0),
    links: z.number().int().min(0),
    metadata: z
      .array(z.enum(["name", "description", "status", "categoryId"]))
      .max(4),
  }),
  issues: z
    .array(
      z.enum([
        "RESPONSIBILITY_SUBJECT_UNAVAILABLE",
        "LINK_TARGET_UNAVAILABLE",
        "CATEGORY_UNAVAILABLE",
        "CAPACITY_REACHED",
      ]),
    )
    .max(4),
});
export const processVersionRestoreResultSchema = z.strictObject({
  ...restoreHeads,
  backupVersionId: idSchema,
});
