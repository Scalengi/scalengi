import { z } from "zod";

/**
 * Active sessions of an account (backlog #68). `id` is a random handle of the session,
 * never the identifier its cookie carries. A session is described from its first request
 * after the upgrade: one opened before and not used since is not listed, but closing all
 * the others still ends it.
 */
const instant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  .nullable();
export const accountSessionSchema = z.strictObject({
  id: z.uuid(),
  signedInAt: instant,
  lastSeenAt: instant,
  /** The browser, as it names itself; at most 300 characters. */
  userAgent: z.string().max(300).nullable(),
  /** Client address as the server saw it; an IPv6 address is cut to its /64 network. */
  clientAddress: z.string().max(64).nullable(),
  /** The session of this request. */
  current: z.boolean(),
});
export type AccountSession = z.infer<typeof accountSessionSchema>;
export const accountSessionsSchema = z.strictObject({
  sessions: z.array(accountSessionSchema).max(100),
});
export const sessionsClosedSchema = z.strictObject({
  closed: z.number().int().min(0),
});
export const closeSessionsInputSchema = z.strictObject({});
