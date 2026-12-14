// Scalengi opened from another machine: the address notice before sign-in, and the
// browser features that plain HTTP takes away.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { capabilitiesSchema } from "@scalengi/contracts";
import { AddressNotice } from "../src/features/session/public.js";
import {
  completeInsecureContext,
  uuidV4,
} from "../src/shared/insecure-context.js";
import { I18nProvider } from "../src/shared/i18n/public.js";

const notice = (opened: string, configured: string | null) =>
  renderToStaticMarkup(
    <I18nProvider locale="fr">
      <AddressNotice opened={opened} configured={configured} />
    </I18nProvider>,
  );

describe("address notice", () => {
  it("names both addresses when they differ", () => {
    const html = notice("http://192.168.1.50:8080", "http://localhost:8080");
    expect(html).toContain("Vous avez ouvert http://192.168.1.50:8080");
    expect(html).toContain("configuré pour http://localhost:8080");
    expect(html).toContain('href="http://localhost:8080"');
  });

  it("stays silent at the configured address, or when none is known", () => {
    expect(notice("http://localhost:8080", "http://localhost:8080")).toBe("");
    expect(notice("http://localhost:8080", null)).toBe("");
  });

  it("accepts the capabilities of a server that does not announce its address", () => {
    expect(capabilitiesSchema.parse({ workspace: true }).publicOrigin).toBe(
      null,
    );
  });
});

describe("plain HTTP outside localhost", () => {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("creates version 4 identifiers from the random source", () => {
    expect(uuidV4((bytes) => bytes.fill(0xff))).toBe(
      "ffffffff-ffff-4fff-bfff-ffffffffffff",
    );
    expect(uuidV4((bytes) => bytes.fill(0))).toBe(
      "00000000-0000-4000-8000-000000000000",
    );
  });

  it("completes what is missing and keeps what the browser has", () => {
    const random = (bytes: Uint8Array<ArrayBuffer>) =>
      crypto.getRandomValues(bytes);
    const bare = {
      crypto: { getRandomValues: random } as unknown as Crypto,
      navigator: {} as Navigator,
    };
    completeInsecureContext(bare);
    expect(bare.crypto.randomUUID()).toMatch(uuid);
    expect(bare.crypto.randomUUID()).not.toBe(bare.crypto.randomUUID());
    expect(bare.navigator.clipboard.writeText).toBeTypeOf("function");

    const randomUUID = () => "native";
    const clipboard = {};
    const full = {
      crypto: { randomUUID } as unknown as Crypto,
      navigator: { clipboard } as unknown as Navigator,
    };
    completeInsecureContext(full);
    expect(full.crypto.randomUUID).toBe(randomUUID);
    expect(full.navigator.clipboard).toBe(clipboard);
  });
});
