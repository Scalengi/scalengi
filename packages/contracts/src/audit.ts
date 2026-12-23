import { z } from "zod";

/**
 * Audit trail of an organization: one event per change, written in the same
 * transaction as the change. Read by administrators only, newest first. `action` is a
 * dotted code (`catalog.deleted`); the interface words the codes it knows and shows the
 * others as they are. Actor and resource are named as they were when the event was
 * written, so a deleted resource keeps its name. An event also keeps where the request
 * came from and what changed (`details`); events written before these were recorded, or
 * outside a request, leave them empty.
 */
const cursor = z.string().regex(/^[1-9][0-9]{0,17}$/);
export const auditEventSchema = z.strictObject({
  id: cursor,
  action: z.string().min(1).max(200),
  actorId: z.uuid(),
  actorName: z.string().nullable(),
  actorEmail: z.string().nullable(),
  resourceId: z.uuid().nullable(),
  resourceName: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  /** Identifier of the HTTP request, the one error answers and server logs carry. */
  requestId: z.string().max(64).nullable(),
  /** Client address as the server saw it; an IPv6 address is cut to its /64 network. */
  clientAddress: z.string().max(64).nullable(),
  userAgent: z.string().max(300).nullable(),
  method: z.string().max(10).nullable(),
  /** Route pattern, identifiers not filled in: `/api/v1/catalogs/{id}`. */
  route: z.string().max(200).nullable(),
  /** What changed, as short named values: `before`, `after`, `name`, `subject`… */
  details: z.record(
    z.string().min(1).max(40),
    z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]),
  ),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;
export const auditEventListSchema = z.strictObject({
  events: z.array(auditEventSchema).max(100),
  /** `before` of the next page; null on the last one. */
  nextCursor: cursor.nullable(),
});
export type AuditEventList = z.infer<typeof auditEventListSchema>;
/** A UTC instant, `2026-12-14T08:30:00Z`. */
const instant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/);
/** Filters shared by the list and the export, all optional and combined. */
const filters = {
  /** Part of the name or e-mail address of the member who acted, or of the resource name. */
  search: z.string().max(120).optional(),
  /** Part of the action code before its first dot, `inventory` for example. */
  family: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,39}$/)
    .optional(),
  /** The member who acted. */
  actor: z.uuid().optional(),
  /** First instant included. */
  from: instant.optional(),
  /** First instant excluded. */
  to: instant.optional(),
};
/** Query string of `GET /api/v1/audit-events`; every filter is optional. */
export const auditEventsQueryInputSchema = z.strictObject({
  ...filters,
  /** `nextCursor` of the previous page. */
  before: cursor.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
/** Families of the Core's own actions: the part of the code before its first dot. */
export const auditFamilies = [
  "catalog",
  "category",
  "process",
  "document",
  "permission",
  "inventory",
  "feedback",
  "member",
  "role",
  "access-role",
  "organization",
  "module",
  "odata",
  "audit",
  // Instance administrators and SSO accounts, refusals.
  "instance",
  "sso",
  "access",
  // An administrator viewing as a role or a function (ADR 0054).
  "view-as",
] as const;
export type AuditFamily = (typeof auditFamilies)[number];
/**
 * How long the organization keeps its audit events, in days; 0 keeps them forever.
 * Lowering it removes older events for good, at once and then every hour.
 */
export const auditRetentionMaxDays = 3650;
export const auditRetentionDefaultDays = 365;
export const auditRetentionSchema = z.strictObject({
  days: z.number().int().min(0).max(auditRetentionMaxDays),
});
export type AuditRetention = z.infer<typeof auditRetentionSchema>;
/**
 * Export of the trail: the events matching the filters of the list, newest first, for a
 * file kept outside the application. Writing it is itself an event (`audit.exported`).
 * At most `auditExportMaxEvents` events; `truncated` says older ones were left out.
 */
export const auditExportMaxEvents = 10000;
export const auditExportInputSchema = z.strictObject(filters);
export const auditExportSchema = z.strictObject({
  events: z.array(auditEventSchema).max(auditExportMaxEvents),
  truncated: z.boolean(),
});
export type AuditExport = z.infer<typeof auditExportSchema>;
