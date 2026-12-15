import { z } from "zod";
import { idSchema } from "./workspace.js";
import {
  occurrenceIdSchema,
  modelingTransactionInputSchema,
  modelingCommitSchema,
} from "./modeling.js";
const ids = z
  .array(occurrenceIdSchema)
  .max(1000)
  .refine((v) => new Set(v).size === v.length);
const point = z.strictObject({
  x: z.number().finite().min(-1e7).max(1e7),
  y: z.number().finite().min(-1e7).max(1e7),
});
export const localPresenceSchema = z.strictObject({
  cursor: point.optional(),
  selectedElementIds: ids,
  /** In edit mode. Others show a participant only while they edit. */
  editing: z.boolean().optional(),
});
export const interactionSchema = z.strictObject({
  protocolVersion: z.literal(1),
  documentId: idSchema,
  gestureId: z.string().min(1).max(120),
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  phase: z.enum(["update", "commit", "cancel"]),
  kind: z.enum(["move", "resize"]),
  nodes: z
    .array(
      z.strictObject({
        id: occurrenceIdSchema,
        position: point,
        size: z.strictObject({
          width: z.number().positive().max(100000),
          height: z.number().positive().max(100000),
        }),
      }),
    )
    .max(1000),
});
export const collaborationUpdateSchema = z.strictObject({
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  presence: localPresenceSchema,
  interaction: interactionSchema.optional(),
  lockIds: ids.optional(),
});
export const collaborationJoinInputSchema = z.strictObject({});
export const collaborationJoinSchema = z.strictObject({
  sessionId: idSchema,
  editable: z.boolean(),
});
const participant = z.strictObject({
  sessionId: idSchema,
  name: z.string().max(120),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  presence: localPresenceSchema,
  interaction: interactionSchema.nullable(),
});
const lock = z.strictObject({
  elementId: occurrenceIdSchema,
  ownerSessionId: idSchema,
  ownerName: z.string().max(120),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  token: idSchema.optional(),
});
export const collaborationStateSchema = z.strictObject({
  sessionId: idSchema,
  editable: z.boolean(),
  participants: z.array(participant).max(100),
  locks: z.array(lock).max(100000),
  blocked: ids,
});
export const collaborationFrameSchema = collaborationStateSchema.extend({
  commits: z.array(modelingCommitSchema).max(100),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export const collaborationCommitInputSchema = z.strictObject({
  sessionId: idSchema,
  locks: z
    .array(z.strictObject({ elementId: occurrenceIdSchema, token: idSchema }))
    .max(100000),
  transaction: modelingTransactionInputSchema,
});
export type CollaborationUpdate = z.infer<typeof collaborationUpdateSchema>;
export type CollaborationState = z.infer<typeof collaborationStateSchema>;
export type CollaborationFrame = z.infer<typeof collaborationFrameSchema>;
export type CollaborationCommitInput = z.infer<
  typeof collaborationCommitInputSchema
>;
