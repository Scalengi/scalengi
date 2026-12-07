import { z } from "zod";
import { responsibilityMatrixSchema } from "./responsibilities.js";
import { processLinkSchema } from "./process-links.js";
export const canvasProjectionSchema = z.strictObject({
  documentRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  responsibilityRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  linkRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  assignments: responsibilityMatrixSchema.shape.assignments,
  links: z
    .array(processLinkSchema.extend({ elementId: z.string().min(1).max(120) }))
    .max(10000),
});
export type CanvasProjection = z.infer<typeof canvasProjectionSchema>;
