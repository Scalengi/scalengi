import { z } from "zod";
import { idSchema } from "./workspace.js";
import { modelingSnapshotSchema } from "./modeling.js";
export const validatorSchema = z.strictObject({
  subjectType: z.enum(["user", "role"]),
  subjectId: idSchema,
});
export const validationStepSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  validators: z.array(validatorSchema).min(1).max(32),
  /** Advanced option: who may decide when no designated validator is active. */
  backups: z.array(validatorSchema).max(32).default([]),
});
const subjectDirectorySchema = z.strictObject({
  members: z
    .array(z.strictObject({ id: idSchema, name: z.string() }))
    .max(1000),
  roles: z.array(z.strictObject({ id: idSchema, name: z.string() })).max(500),
});
/** Separation of duties, on by default; options for small teams. */
const separationSchema = {
  authorCanValidate: z.boolean().default(false),
  multiStepValidator: z.boolean().default(false),
};
export const categoryValidationSchema = z.strictObject({
  categoryId: idSchema,
  steps: z.array(validationStepSchema).min(1).max(3),
  ...separationSchema,
});
/** One circuit per catalogue, off by default; a category may replace it (advanced). */
export const catalogValidationInputSchema = z
  .strictObject({
    revision: z.number().int().min(0).max(1000000),
    enabled: z.boolean(),
    steps: z.array(validationStepSchema).max(3),
    ...separationSchema,
    reminderDays: z.number().int().min(1).max(60).nullable().default(null),
    categories: z.array(categoryValidationSchema).max(500).default([]),
  })
  .refine((v) => !v.enabled || v.steps.length > 0, {
    message: "An enabled circuit needs a step",
    path: ["steps"],
  });
export const catalogValidationSchema = z.strictObject({
  revision: z.number().int().min(0).max(1000000),
  enabled: z.boolean(),
  steps: z.array(validationStepSchema).max(3),
  authorCanValidate: z.boolean(),
  multiStepValidator: z.boolean(),
  reminderDays: z.number().int().min(1).max(60).nullable(),
  categories: z.array(categoryValidationSchema).max(500),
  subjects: subjectDirectorySchema,
  /** Validators who cannot read the catalogue or the category they validate. */
  warnings: z
    .array(
      z.strictObject({
        subjectType: z.enum(["user", "role"]),
        subjectId: idSchema,
        name: z.string(),
        categoryId: idSchema.nullable(),
      }),
    )
    .max(2000),
});
/** The circuit that applies to one diagram, with the names of its validators only. */
export const validationConfigSchema = z.strictObject({
  enabled: z.boolean(),
  source: z.enum(["catalog", "category", "none"]),
  steps: z.array(validationStepSchema).max(3),
  authorCanValidate: z.boolean(),
  multiStepValidator: z.boolean(),
  subjects: subjectDirectorySchema,
  unavailable: z
    .array(
      z.strictObject({
        stage: z.number().int().min(0).max(2),
        subjectType: z.enum(["user", "role"]),
        subjectId: idSchema,
      }),
    )
    .max(300),
});
export const reviewProgressSchema = z.strictObject({
  round: z.number().int().min(0).max(200),
  stage: z.number().int().min(0).max(16),
  steps: z.array(validationStepSchema).max(16),
  canDecide: z.boolean(),
  decisions: z
    .array(
      z.strictObject({
        stage: z.number().int().min(0).max(15),
        actorId: idSchema,
        action: z.enum(["approve", "reject"]),
        reason: z.string().max(2000),
        createdAt: z.string(),
      }),
    )
    .max(16),
  /** Names of the validators and of the people who decided. */
  names: z.record(z.string(), z.string()).default({}),
  /** Who changed the meaning of the proposal during this round (ADR 0043). */
  contributors: z.array(idSchema).max(200).default([]),
});
export const publicShareInputSchema = z.strictObject({
  expiresInDays: z.number().int().min(1).max(90),
});
export const publicShareSchema = z.strictObject({
  id: idSchema,
  versionId: idSchema,
  versionNumber: z.number().int().positive(),
  createdAt: z.string(),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
});
export const publicSharesSchema = z.strictObject({
  shares: z.array(publicShareSchema).max(64),
});
export const publicShareCreatedSchema = z.strictObject({
  id: idSchema,
  token: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.string(),
});
export const publicProcessSchema = z.strictObject({
  name: z.string().max(120),
  description: z.string().max(4000),
  versionNumber: z.number().int().positive(),
  expiresAt: z.string(),
  snapshot: modelingSnapshotSchema.extend({ editable: z.literal(false) }),
});
