import { z } from "zod";

/**
 * Core contracts of the open source edition. Extension contracts live in
 * `@scalengi/contracts/extensions` (ADR 0030) and must never be re-exported
 * here: this entry is bundled by the core web edition.
 */
export const CORE_API_VERSION = 1 as const;
export const moduleManifestSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/)
    .max(100),
  title: z.string().trim().min(1).max(100),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
  coreApiVersion: z.literal(CORE_API_VERSION),
});
export type ModuleManifest = z.infer<typeof moduleManifestSchema>;
export const platformStatusSchema = z.strictObject({
  name: z.literal("Scalengi"),
  coreApiVersion: z.literal(CORE_API_VERSION),
  modules: z.array(moduleManifestSchema).max(100),
});
export type PlatformStatus = z.infer<typeof platformStatusSchema>;
/** Extensions installed on this platform, and where the shell loads their interface. */
export const installedExtensionSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  title: z.string().min(1).max(120),
  description: z.string().max(240),
  /** ES module on the application origin; `null` when no interface is available. */
  entry: z
    .string()
    .regex(/^\/extensions\/[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9._/-]{1,200}$/)
    .nullable(),
  style: z
    .string()
    .regex(/^\/extensions\/[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9._/-]{1,200}$/)
    .nullable(),
});
export const installedExtensionsSchema = z.strictObject({
  extensions: z.array(installedExtensionSchema).max(16),
});
export type InstalledExtension = z.infer<typeof installedExtensionSchema>;
export const healthSchema = z.strictObject({ status: z.literal("ok") });
/**
 * Body of every refused request: a stable, machine-readable code, never a message,
 * and the server-generated correlation id also sent as `X-Request-Id`.
 */
export const apiErrorSchema = z.strictObject({
  error: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/)
    .max(80),
  requestId: z.uuid(),
});
/** The OpenAPI 3.1 description this instance serves at `/api/v1/openapi.json`. */
export const openApiDocumentSchema = z.looseObject({
  openapi: z.string().regex(/^3\.1\.\d+$/),
  info: z.looseObject({ title: z.string(), version: z.string() }),
  paths: z.record(z.string(), z.unknown()),
});
export * from "./workspace.js";
export * from "./modeling.js";
export * from "./collaboration.js";
export * from "./versions.js";
export * from "./responsibilities.js";
export * from "./process-links.js";
export * from "./decorations.js";
export * from "./process-paths.js";
export * from "./odata.js";
// Inventory and Views belong to the core (ADR 0034).
export * from "./inventory.js";
export * from "./authentication.js";
export * from "./notifications.js";
export * from "./audit.js";
export * from "./security-journal.js";
export * from "./account-sessions.js";
export * from "./second-factor.js";
