import { z } from "zod";
import { idSchema } from "./workspace.js";

/**
 * Feed tokens of the read-only OData feed. A token reads one organization with
 * its member's rights, only below `/odata/v1/`. The secret is returned once, at creation.
 */
export const odataTokenLifetimes = [30, 90, 365] as const;
export const odataTokenInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]),
});
export const odataTokenSchema = z.strictObject({
  id: idSchema,
  name: z.string().min(1).max(80),
  /** First characters of the secret, to recognise it. */
  prefix: z.string().length(8),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export const odataTokensSchema = z.strictObject({
  tokens: z.array(odataTokenSchema).max(100),
});
/**
 * Active feed tokens of the whole organization, for the people who manage members
 *: a leaked token is revoked without deactivating its member. The
 * secret is never stored, so it is never shown.
 */
export const organizationOdataTokensSchema = z.strictObject({
  tokens: z
    .array(
      odataTokenSchema.extend({
        member: z.strictObject({ id: idSchema, name: z.string() }),
      }),
    )
    .max(1000),
});
export type OrganizationOdataToken = z.infer<
  typeof organizationOdataTokensSchema
>["tokens"][number];
export const odataTokenCreatedSchema = z.strictObject({
  token: z.string().regex(/^sgo_[0-9a-f]{64}$/),
  record: odataTokenSchema,
});
export type OdataToken = z.infer<typeof odataTokenSchema>;
export type OdataTokenInput = z.infer<typeof odataTokenInputSchema>;
/** Root of the feed for every readable catalog, or for one catalog. */
export function odataFeedUrl(origin: string, catalogId?: string): string {
  let base = origin;
  while (base.endsWith("/")) base = base.slice(0, -1);
  const root = `${base}/odata/v1/`;
  return catalogId ? `${root}catalog/${catalogId}/` : root;
}
