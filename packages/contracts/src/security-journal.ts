import { z } from "zod";

/**
 * Security journal of the instance (ADR 0046): sign-ins, refusals, locks, password,
 * account and sign-in setting changes, for every organization. Read by instance
 * administrators only, newest first; nothing edits an event. `action` is a dotted code
 * and `reason` the stable code of a refusal: the interface words the codes it knows and
 * shows the others as they are. The audit trail of an organization is a separate log.
 */
const cursor = z.string().regex(/^[1-9][0-9]{0,17}$/);
/** A UTC instant, `2026-12-14T08:30:00Z`. */
const instant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/);
export const securityEventSchema = z.strictObject({
  id: cursor,
  createdAt: z.iso.datetime({ offset: true }),
  action: z.string().min(1).max(80),
  outcome: z.enum(["success", "failure"]),
  reason: z.string().max(80).nullable(),
  /** Who acted; empty when nobody was signed in, or for a command of the operator. */
  actorId: z.string().max(64).nullable(),
  actorEmail: z.string().max(254).nullable(),
  actorName: z.string().max(200).nullable(),
  /** The account concerned; for a refused sign-in, the address that was typed. */
  subjectId: z.string().max(64).nullable(),
  subjectEmail: z.string().max(254).nullable(),
  subjectName: z.string().max(200).nullable(),
  requestId: z.string().max(64).nullable(),
  /** Client address as the server saw it; an IPv6 address is cut to its /64 network. */
  clientAddress: z.string().max(64).nullable(),
  userAgent: z.string().max(300).nullable(),
  details: z.record(
    z.string().min(1).max(60),
    z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
  ),
});
export type SecurityEvent = z.infer<typeof securityEventSchema>;
export const securityEventListSchema = z.strictObject({
  events: z.array(securityEventSchema).max(100),
  /** `before` of the next page; null on the last one. */
  nextCursor: cursor.nullable(),
});
const filters = {
  /** Part of a name, an e-mail address or a client address. */
  search: z.string().max(120).optional(),
  /** Part of the action code before its first dot, `signin` for example. */
  family: z
    .string()
    .regex(/^[a-z][a-z_]{0,39}$/)
    .optional(),
  outcome: z.enum(["success", "failure"]).optional(),
  /** First instant included. */
  from: instant.optional(),
  /** First instant excluded. */
  to: instant.optional(),
};
/** Query string of `GET /api/admin/security-events`; every filter is optional. */
export const securityEventsQueryInputSchema = z.strictObject({
  ...filters,
  /** `nextCursor` of the previous page. */
  before: cursor.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const securityFamilies = [
  "signin",
  "session",
  "password",
  "account",
  "second_factor",
  "settings",
  "journal",
] as const;
/** Export of the events matching the filters. Writing it is itself an event. */
export const securityExportMaxEvents = 10000;
export const securityExportInputSchema = z.strictObject(filters);
export const securityExportSchema = z.strictObject({
  events: z.array(securityEventSchema).max(securityExportMaxEvents),
  truncated: z.boolean(),
});
/** 0 keeps events forever; the last 30 days can never be removed. */
export const securityRetentionMinDays = 30;
export const securityRetentionMaxDays = 3650;
export const securityRetentionSchema = z.strictObject({
  days: z
    .number()
    .int()
    .min(0)
    .max(securityRetentionMaxDays)
    .refine((days) => days === 0 || days >= securityRetentionMinDays),
});
