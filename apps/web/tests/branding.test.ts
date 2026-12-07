import { describe, expect, it } from "vitest";
import {
  BRANDING_ICON_MAX_BYTES,
  noBranding,
  organizationBrandingSchema,
} from "@scalengi/contracts";
import { DEFAULT_ICON, resolveBranding } from "../src/shared/branding.js";
const png = "data:image/png;base64,iVBORw0KGgo=";
describe("organization branding", () => {
  it("falls back to Scalengi's name, icon and logo", () => {
    const resolved = resolveBranding(noBranding);
    expect(resolved.name).toBe("Scalengi");
    expect(resolved.icon).toBe(DEFAULT_ICON);
    expect(resolved.logo).toMatch(/logo-scalengi/);
  });
  it("shows the organization's own values once saved or previewed", () => {
    expect(
      resolveBranding({ toolName: "Atlas", icon: png, logo: png }),
    ).toEqual({ name: "Atlas", icon: png, logo: png });
  });
  it("accepts only the documented formats and sizes", () => {
    const parse = (value: unknown) =>
      organizationBrandingSchema.safeParse({
        ...noBranding,
        ...(value as object),
      }).success;
    expect(parse({ icon: png, logo: png })).toBe(true);
    expect(parse({ icon: "data:image/x-icon;base64,AAABAA==" })).toBe(true);
    expect(parse({ logo: "data:image/webp;base64,UklGRg==" })).toBe(true);
    // JPEG is a logo format only; GIF and remote addresses are refused.
    expect(parse({ icon: "data:image/jpeg;base64,/9j/" })).toBe(false);
    expect(parse({ logo: "data:image/gif;base64,R0lGOA==" })).toBe(false);
    expect(parse({ logo: "https://example.org/logo.png" })).toBe(false);
    expect(parse({ toolName: "x".repeat(61) })).toBe(false);
    expect(parse({ toolName: "" })).toBe(false);
    const tooLarge = "A".repeat(
      Math.ceil(BRANDING_ICON_MAX_BYTES / 3) * 4 + 100,
    );
    expect(parse({ icon: `data:image/png;base64,${tooLarge}` })).toBe(false);
  });
});
