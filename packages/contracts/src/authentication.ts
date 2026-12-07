import { z } from "zod";

export const identityAdministrationSchema = z.strictObject({
  canManageIdentity: z.boolean(),
  canLinkSso: z.boolean(),
});
export const authenticationConfigSchema = z.strictObject({
  enabled: z.boolean(),
  providerName: z.string().max(100).nullable(),
  localLoginEnabled: z.boolean(),
  jitProvisioning: z.boolean(),
  endSessionUrl: z.string().max(2048).nullable(),
});
// Disabled settings deliberately permit empty identifiers. The identity service
// validates discovery, credentials and the last-administrator access path on save.
export const oidcSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  providerName: z.string().trim().min(1).max(100),
  issuerUrl: z.string().max(2048),
  clientId: z.string().max(512),
  redirectUrl: z.string().max(2048),
  allowedDomains: z.array(z.string().max(253)).max(100),
  allowAnyDomain: z.boolean(),
  jitProvisioning: z.boolean(),
  localLoginEnabled: z.boolean(),
  requireVerifiedEmail: z.boolean(),
  bootstrapAdminEmail: z.string().max(254).nullable(),
  endSessionUrl: z.string().max(2048).nullable(),
});
export const adminOidcSettingsSchema = oidcSettingsSchema.extend({
  clientSecretConfigured: z.boolean(),
  source: z.enum(["default", "environment", "administration"]),
});
export type OidcSettings = z.infer<typeof oidcSettingsSchema>;
export const oidcLinkInputSchema = z.strictObject({
  currentPassword: z.string().min(1).max(1024),
});
export const authorizationRedirectSchema = z.strictObject({
  authorizationUrl: z.url().max(8192),
});
