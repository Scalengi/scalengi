import { z } from "zod";
import { idSchema } from "./workspace.js";
export const responsibilityTypeSchema = z.enum([
  "executor",
  "supervisor",
  "improver",
  "viewer",
]);
export const responsibilityAssignmentSchema = z.strictObject({
  type: responsibilityTypeSchema,
  subjectType: z.enum(["user", "role"]),
  subjectId: idSchema,
});
export const responsibilityItemSchema = responsibilityAssignmentSchema.extend({
  label: z.string().max(120),
  /** The function's first alias, shown in the RACI matrix in place of a long name. */
  alias: z.string().max(60).optional(),
  elementId: z.string().min(1).max(120),
  inheritedFrom: z.string().max(300).nullable(),
});
export const responsibilitySnapshotSchema = z
  .array(responsibilityItemSchema)
  .max(10000);
export const responsibilityMatrixSchema = z.strictObject({
  documentRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  assignments: responsibilitySnapshotSchema,
});
export const responsibilitiesSchema = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  editable: z.boolean(),
  direct: z.array(responsibilityItemSchema).max(32),
  inherited: z.array(responsibilityItemSchema).max(512),
  truncated: z.boolean(),
});
export const responsibilitiesInputSchema = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  assignments: z.array(responsibilityAssignmentSchema).max(32),
});
export type ResponsibilityAssignment = z.infer<
  typeof responsibilityAssignmentSchema
>;
export type ResponsibilityItem = z.infer<typeof responsibilityItemSchema>;
export type Responsibilities = z.infer<typeof responsibilitiesSchema>;
