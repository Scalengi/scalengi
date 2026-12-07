import { z } from "zod";
import { idSchema, nameSchema } from "./workspace.js";
const element = z.string().min(1).max(120);
const stamp = z.iso.datetime({ offset: true });
export const feedbackStatusSchema = z.enum(["new", "in_review", "resolved"]);
const content = z.string().trim().min(1).max(5000);
export const feedbackCreateInputSchema = z.strictObject({
  id: idSchema,
  processId: idSchema,
  elementId: element.nullable().default(null),
  content,
});
export const feedbackReplyInputSchema = z.strictObject({
  id: idSchema,
  parentId: idSchema,
  content,
});
export const feedbackVoteInputSchema = z.strictObject({
  vote: z.enum(["up", "down"]).nullable(),
});
export const feedbackTreatInputSchema = z.strictObject({
  expectedVersion: z.number().int().positive(),
  status: feedbackStatusSchema,
  highlighted: z.boolean(),
  archived: z.boolean(),
});
export const feedbackMessageSchema = z.strictObject({
  id: idSchema,
  threadId: idSchema,
  parentId: idSchema.nullable(),
  authorId: idSchema.nullable(),
  authorName: z.string().max(500),
  content: z.string().max(5000),
  createdAt: stamp,
  canDelete: z.boolean(),
});
export const feedbackThreadSchema = z.strictObject({
  id: idSchema,
  processId: idSchema,
  processName: z.string(),
  catalogId: idSchema,
  catalogName: z.string(),
  elementId: element.nullable(),
  elementLabel: z.string().nullable(),
  status: feedbackStatusSchema,
  highlighted: z.boolean(),
  archived: z.boolean(),
  version: z.number().int().positive(),
  createdAt: stamp,
  authorName: z.string(),
  content: z.string().max(5000),
  replyCount: z.number().int().nonnegative(),
  upvotes: z.number().int().nonnegative(),
  downvotes: z.number().int().nonnegative(),
  userVote: z.enum(["up", "down"]).nullable(),
});
export const feedbackFilterSchema = z.strictObject({
  processId: idSchema.optional(),
  catalogId: idSchema.optional(),
  elementId: element.optional(),
  globalOnly: z.enum(["true", "false"]).default("false"),
  status: z.enum(["all", "new", "in_review", "resolved"]).default("all"),
  featured: z.enum(["true", "false"]).default("false"),
  archived: z.enum(["true", "false"]).default("false"),
  search: z.string().trim().max(200).default(""),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const feedbackPageSchema = z.strictObject({
  items: z.array(feedbackThreadSchema).max(100),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
});
export const feedbackDetailSchema = z.strictObject({
  thread: feedbackThreadSchema,
  messages: z.array(feedbackMessageSchema).max(100),
  nextCursor: z.string().nullable(),
  canClassify: z.boolean(),
  canModerate: z.boolean(),
  targetAvailable: z.boolean(),
});
export const feedbackSummarySchema = z.strictObject({
  counts: z
    .array(
      z.strictObject({
        elementId: element.nullable(),
        count: z.number().int().nonnegative(),
      }),
    )
    .max(10001),
});
export const feedbackReportQuerySchema = feedbackFilterSchema
  .omit({ cursor: true, limit: true })
  .extend({
    includeReplies: z.boolean().default(false),
    from: stamp.optional(),
    to: stamp.optional(),
  });
export const feedbackVerbatimSchema = z.strictObject({
  id: idSchema,
  text: z.string().max(5000),
  category: z.string(),
  team: z.string(),
  /** Neutral code: field feedback carries no sentiment (shown translated by the views). */
  sentiment: z.literal("unknown"),
  weight: z.literal(1),
});
export const feedbackReportPreviewSchema = z.strictObject({
  verbatims: z.array(feedbackVerbatimSchema).max(500),
  total: z.number().int().nonnegative().max(500),
});
export const feedbackReportRecipeSchema = z.strictObject({
  schemaVersion: z.literal(2),
  source: z.literal("feedback"),
  viewType: z.literal("verbatim-cloud"),
  name: nameSchema,
  query: feedbackReportQuerySchema,
});
export const feedbackReportSaveInputSchema = z.strictObject({
  recipe: feedbackReportRecipeSchema,
  visibility: z.enum(["private", "organization"]),
  expectedVersion: z.number().int().positive().nullable(),
});
export const savedFeedbackReportSchema = z.strictObject({
  id: idSchema,
  ownerId: idSchema,
  recipe: feedbackReportRecipeSchema,
  visibility: z.enum(["private", "organization"]),
  version: z.number().int().positive(),
  updatedAt: stamp,
  canEdit: z.boolean(),
});
export const savedFeedbackReportsSchema = z.strictObject({
  reports: z.array(savedFeedbackReportSchema).max(250),
});
export type FeedbackThread = z.infer<typeof feedbackThreadSchema>;
export type FeedbackMessage = z.infer<typeof feedbackMessageSchema>;
export type FeedbackQuery = z.infer<typeof feedbackFilterSchema>;
export type FeedbackDetail = z.infer<typeof feedbackDetailSchema>;
export type FeedbackReportQuery = z.infer<typeof feedbackReportQuerySchema>;

export const feedbackCursorInputSchema = z.strictObject({
  at: stamp,
  id: idSchema,
  scope: z.string().regex(/^[a-f0-9]{64}$/),
});
export const feedbackMessagesInputSchema = z.strictObject({
  cursor: z.string().max(200).optional(),
});
