import {
  processLinkSnapshotSchema,
  processLinkSchema,
} from "./process-links.js";
import { z } from "zod";
import { responsibilitySnapshotSchema } from "./responsibilities.js";
import {
  idSchema,
  processInputSchema,
  processReferenceSchema,
} from "./workspace.js";
import { modelingSnapshotSchema } from "./modeling.js";
import { reviewProgressSchema } from "./process-paths.js";

export const processVersionStatusSchema = z.enum([
  "draft",
  "review",
  "approved",
  "published",
  "archived",
]);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** Submit, publish or withdraw the draft (ADR 0043). */
export const processDraftInputSchema = z.strictObject({
  requestId: idSchema.optional(),
  /** The state of the proposal in approval, to withdraw it. */
  stateVersion: z.number().int().min(1).max(199).optional(),
  /** The proposal this decision is about: refused once another one replaced it. */
  versionId: idSchema.optional(),
  reason: z.string().trim().max(2000).default(""),
});
/** A validator's decision on the proposal in approval. */
export const processDraftDecisionInputSchema = z
  .strictObject({
    action: z.enum(["approve", "reject"]),
    stateVersion: z.number().int().min(1).max(199),
    /** The proposal the validator reviewed: refused once another one replaced it. */
    versionId: idSchema.optional(),
    reason: z.string().trim().max(2000).default(""),
  })
  .refine((v) => v.action !== "reject" || v.reason.length > 0);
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
  /** In force from, and until; a copy never in force has neither. */
  publishedAt: z.string().nullable().default(null),
  supersededAt: z.string().nullable().default(null),
  /** The number of the version this one was restored from. */
  restoredFrom: z.number().int().min(1).max(1000).nullable().default(null),
  outdated: z.boolean().default(false),
});
/** The versions that were in force, newest first. */
export const processHistorySchema = z.strictObject({
  versions: z
    .array(
      processVersionSummarySchema.extend({
        publishedBy: idSchema.nullable().default(null),
        publishedByName: z.string().nullable().default(null),
      }),
    )
    .max(50),
  total: z.number().int().min(0).max(1000),
  page: z.number().int().min(1),
  limit: z.number().int().min(1).max(50),
});
/** The draft of a diagram, for its authors and the validators of its proposal. */
export const processDraftSchema = z.strictObject({
  state: z.enum(["in_progress", "in_approval"]),
  circuit: z.boolean(),
  editable: z.boolean(),
  manageable: z.boolean(),
  /** Whether the draft differs from the version in force (always before a first one). */
  changed: z.boolean(),
  proposal: processVersionSummarySchema.nullable(),
  progress: reviewProgressSchema.nullable(),
  refusal: z
    .strictObject({
      reason: z.string().max(2000),
      actorId: idSchema,
      actorName: z.string().nullable(),
      createdAt: z.string(),
    })
    .nullable(),
  /** The last change to the drawing: who and when. */
  lastEdit: z
    .strictObject({ actorName: z.string().nullable(), at: z.string() })
    .nullable()
    .default(null),
  published: processVersionSummarySchema.nullable(),
  canSubmit: z.boolean(),
  canPublish: z.boolean(),
  canWithdraw: z.boolean(),
  processVersion: z.number().int().positive(),
  documentRevision: revision,
  responsibilityRevision: revision.default(0),
  linkRevision: revision.default(0),
});
/** A page of the changes between the version in force and the draft. */
export const processChangesQueryInputSchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Compare the proposal in approval instead of the draft. */
  proposal: z.enum(["true", "false"]).default("false"),
  /** Compare an earlier version in force (on the right) with the published one. */
  version: idSchema.optional(),
});
export const processChangeAspectSchema = z.enum([
  "label",
  "type",
  "ends",
  "properties",
  "parent",
  "responsibilities",
  "links",
  "layout",
]);
export const processChangesSchema = z.strictObject({
  /** The version in force compared with; none before a first publication. */
  base: z
    .strictObject({ id: idSchema, number: z.number().int().min(1) })
    .nullable(),
  /** Record fields that differ from the version in force. */
  record: z
    .array(z.enum(["name", "description", "categoryId", "translations"]))
    .max(4),
  summary: z.strictObject({
    added: z.number().int().min(0),
    removed: z.number().int().min(0),
    changed: z.number().int().min(0),
    layout: z.number().int().min(0),
  }),
  changes: z
    .array(
      z.strictObject({
        elementId: z.string().max(200),
        kind: z.enum(["node", "edge"]),
        change: z.enum(["added", "removed", "changed"]),
        shapeId: z.string().max(200).nullable(),
        label: z.string().max(10000).nullable(),
        labelBefore: z.string().max(10000).nullable(),
        aspects: z.array(processChangeAspectSchema).max(8),
        layoutOnly: z.boolean(),
      }),
    )
    .max(100),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  limit: z.number().int().min(1).max(100),
});
export type ProcessChanges = z.infer<typeof processChangesSchema>;
export type ProcessDraft = z.infer<typeof processDraftSchema>;
export type ProcessHistory = z.infer<typeof processHistorySchema>;
export const processVersionMetadataSchema = processInputSchema.extend({
  version: z.number().int().positive(),
  catalogId: idSchema,
  ownerId: idSchema,
  reference: processReferenceSchema.optional(),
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
          "revise",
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
      .array(
        z.enum(["name", "description", "status", "categoryId", "translations"]),
      )
      .max(5),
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
