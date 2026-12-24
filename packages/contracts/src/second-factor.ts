import { z } from "zod";

/**
 * Second factor of accounts with a password (ADR 0063): a time-based code of six digits
 * from an authenticator application, and single-use recovery codes. Single sign-on keeps
 * the second factor of its provider.
 */
export const secondFactorStatusSchema = z.strictObject({
  /** The server has the key that encrypts the secrets. */
  available: z.boolean(),
  /** The account signs in with a password. */
  applicable: z.boolean(),
  enabled: z.boolean(),
  enabledAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    .nullable(),
  recoveryCodesLeft: z.number().int().min(0),
  /** The instance requires it of this account: it cannot be turned off. */
  required: z.boolean(),
});
export type SecondFactorStatus = z.infer<typeof secondFactorStatusSchema>;
export const secondFactorConfirmationInputSchema = z.strictObject({
  currentPassword: z.string().min(1).max(1024),
  /** Asked for once the second factor is on: a current code or a recovery code. */
  code: z.string().min(1).max(64).optional(),
});
export const secondFactorCodeInputSchema = z.strictObject({
  code: z.string().min(1).max(64),
});
export const secondFactorEnrolmentSchema = z.strictObject({
  /** Base 32, in groups of four, to type by hand. */
  secret: z.string().max(64),
  uri: z.string().startsWith("otpauth://totp/").max(2048),
  qr: z.strictObject({
    /** Modules on a side, without the margin. */
    size: z.number().int().min(21).max(177),
    /** The dark modules as an SVG path, one unit per module. */
    path: z
      .string()
      .max(400_000)
      .regex(/^[Mhvz0-9 -]+$/),
  }),
});
export type SecondFactorEnrolment = z.infer<typeof secondFactorEnrolmentSchema>;
/** Shown once: only their fingerprints are kept. */
export const recoveryCodesSchema = z.strictObject({
  recoveryCodes: z.array(z.string().min(16).max(24)).length(10),
});
export const secondFactorResetInputSchema = z.strictObject({});
/** Who must have one: nobody, instance administrators, or every account with a password. */
export const secondFactorRequirements = ["off", "admins", "everyone"] as const;
export const secondFactorSettingInputSchema = z.strictObject({
  required: z.enum(secondFactorRequirements),
});
export const secondFactorSettingSchema = secondFactorSettingInputSchema.extend({
  available: z.boolean(),
});
export type SecondFactorSetting = z.infer<typeof secondFactorSettingSchema>;
