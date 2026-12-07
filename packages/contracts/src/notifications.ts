import { z } from "zod";

/**
 * In-app notifications. A notification is shown to the members whose access
 * role grants its permission; the first kind announces a newer platform release to the
 * holders of `updates.read`. The interface words each kind from its `data`, `title` is
 * the fallback for a kind it does not know.
 */
const stamp = z.iso.datetime({ offset: true });
const link = z.url({ protocol: /^https?$/ }).max(2000);
export const notificationKinds = [
  "release.available",
  "review.requested",
  "review.rejected",
  "review.published",
] as const;
export const notificationSchema = z.strictObject({
  id: z.uuid(),
  kind: z.string().regex(/^[a-z][a-z0-9-]{0,39}\.[a-z][a-z0-9-]{0,39}$/),
  title: z.string().min(1).max(200),
  link: link.nullable(),
  data: z.record(z.string(), z.unknown()),
  createdAt: stamp,
  read: z.boolean(),
});
export type Notification = z.infer<typeof notificationSchema>;
export const notificationListSchema = z.strictObject({
  notifications: z.array(notificationSchema).max(50),
  unread: z.number().int().min(0).max(50),
});
export type NotificationList = z.infer<typeof notificationListSchema>;
/** Data of a `release.available` notification. */
export const releaseNotificationDataSchema = z.object({
  version: z.string().min(1).max(64),
  releaseUrl: link,
  guideUrl: link.nullable().optional(),
});
/** Data of a `review.*` notification, for one member. */
export const reviewNotificationDataSchema = z.object({
  processId: z.uuid(),
  versionId: z.uuid(),
  number: z.number().int().positive(),
  name: z.string().max(200),
  actorName: z.string().max(200).optional(),
  stage: z.number().int().positive().optional(),
  step: z.string().max(120).optional(),
  reason: z.string().max(2000).optional(),
});
/** Installed version and last known release, for the members holding `updates.read`. */
export const updateStatusSchema = z.strictObject({
  installed: z.string().min(1).max(64),
  checks: z.enum(["enabled", "disabled"]),
  repository: z.string().max(201).nullable(),
  checkedAt: stamp.nullable(),
  latest: z.string().max(64).nullable(),
  updateAvailable: z.boolean(),
  releaseUrl: link.nullable(),
  guideUrl: link.nullable(),
});
export type UpdateStatus = z.infer<typeof updateStatusSchema>;
