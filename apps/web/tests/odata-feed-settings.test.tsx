// The OData feed tokens live in the tool settings, not in Mon compte, and
// the profile no longer edits the display name (managed in Settings › Users).
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Workspace } from "@scalengi/contracts";
import type { ApiClient } from "../src/shared/api.js";
import { AccessContext } from "../src/shared/access.js";
import { Settings } from "../src/features/settings/public.js";
import { ProfileSettings } from "../src/features/settings/ProfileSettings.js";
import { TokenPanel } from "../src/features/settings/OdataFeedSettings.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const api = { organizationId } as unknown as ApiClient;
const workspace = (
  role: "owner" | "member",
  permissions: string[],
): Workspace =>
  ({
    user: {
      id: "00000000-0000-4000-8000-000000000002",
      email: "camille@scalengi.invalid",
      displayName: "Camille Analyste",
    },
    organizations: [
      {
        id: organizationId,
        name: "Démo",
        role,
        permissions,
        modules: {},
        languages: { default: "fr", available: ["fr"] },
      },
    ],
    preferences: {
      theme: "system",
      themeColor: "zinc",
      motion: "system",
      locale: "organization",
      showMinimap: true,
      alignmentGuides: true,
    },
  }) as unknown as Workspace;

const settings = (
  role: "owner" | "member",
  permissions: string[],
  section: string,
) => {
  const value = workspace(role, permissions);
  return renderToStaticMarkup(
    <AccessContext.Provider
      value={{ administrator: role !== "member", permissions }}
    >
      <Settings
        api={api}
        workspace={value}
        onSaved={() => {}}
        initialSection={section}
      />
    </AccessContext.Provider>,
  );
};

describe("OData feed settings", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("leaves Mon compte without feed tokens nor display name field", () => {
    const html = renderToStaticMarkup(
      <ProfileSettings
        api={api}
        workspace={workspace("owner", [])}
        onSaved={() => {}}
      />,
    );
    expect(html).toContain("Camille Analyste");
    expect(html).toContain("Apparence");
    expect(html).not.toContain("Flux OData");
    expect(html).not.toContain("Nom affiché");
    expect(html).not.toContain('name="name"');
  });

  it("lists Flux OData in the tool settings for a member who reads processes", () => {
    vi.stubGlobal("location", { origin: "http://127.0.0.1:8219", hash: "" });
    const html = settings("member", ["process.read"], "odata");
    // The feed is the reader's only tab, shown without a tab bar.
    expect(html).toMatch(/<h[1-3][^>]*>Flux OData</);
    expect(html).not.toMatch(/<button[^>]*>(Général|Modélisation)</);
    expect(html).toContain("Vos jetons sont personnels");
    expect(html).toContain("http://127.0.0.1:8219/odata/v1/");
    expect(html).not.toContain("n’ouvre pas cette rubrique");
  });

  it("hides the section from a member without process.read", () => {
    const html = settings("member", [], "odata");
    expect(html).not.toMatch(/<button[^>]*>Flux OData</);
    expect(html).toContain("Votre rôle d’accès n’ouvre pas cette rubrique.");
  });
});

describe("Deleting an OData feed token", () => {
  const token = (revokedAt: string | null) => ({
    id: "00000000-0000-4000-8000-000000000010",
    name: "Power BI direction",
    prefix: "sgo_ab12",
    createdAt: "2026-12-01T10:00:00.000Z",
    expiresAt: "2099-12-01T10:00:00.000Z",
    lastUsedAt: null,
    revokedAt,
  });
  const panel = (revokedAt: string | null) =>
    renderToStaticMarkup(
      <TokenPanel
        api={api}
        token={token(revokedAt)}
        status="—"
        secret={null}
        onClose={() => {}}
        onRevoked={() => {}}
        onDeleted={() => {}}
      />,
    );

  it("offers revocation and deletion for an active token", () => {
    const html = panel(null);
    expect(html).toContain('aria-label="Révoquer le jeton Power BI direction"');
    expect(html).toContain(
      'aria-label="Supprimer le jeton Power BI direction"',
    );
  });

  it("offers only deletion for a revoked token", () => {
    const html = panel("2026-12-02T10:00:00.000Z");
    expect(html).not.toContain("Révoquer le jeton");
    expect(html).toContain(
      'aria-label="Supprimer le jeton Power BI direction"',
    );
  });
});
