import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// The journal says what changed.
// A member's access role and functions, a field's former and new value under its own
// label, a published version with its number, a sensitive refusal; no raw code.
// Run: python3 scripts/test-workspace.py --audit-details-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `auditd-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  lea = session("Léa Gestionnaire"),
  paul = session("Paul Nouveau");
const people = [owner, lea, paul];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8345);
const origin = `http://127.0.0.1:${port}`;
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const found = people.find(
          (p) => cookie === `scalengi_session=${p.user.id}`,
        );
        if (!found) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return found;
      },
      instanceAdmin: (value) => value.user.id === owner.user.id,
    },
  },
);
let organization, browser;
async function call(path, method = "GET", payload, as = owner) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${as.user.id}`,
      origin,
      "x-csrf-token": as.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}
async function request(path, method = "GET", payload, as = owner) {
  const response = await call(path, method, payload, as);
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/audit-details");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Audit details",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  const viewer = roles.find((r) => r.systemKey === "viewer").id;
  const member = roles.find((r) => r.systemKey === "member").id;
  const managing = (
    await request("/access-roles", "POST", {
      name: "Gestion des membres",
      permissions: ["members.manage"],
    })
  ).id;
  const governing = (
    await request("/access-roles", "POST", {
      name: "Gestion des rôles",
      permissions: ["roles.manage"],
    })
  ).id;
  for (const [person, accessRoleId] of [
    [lea, managing],
    [paul, viewer],
  ])
    await request("/members", "POST", {
      email: person.user.email,
      role: "member",
      accessRoleId,
    });
  // Paul becomes Membre with two functions; Léa then tries to give him a role that
  // holds rights she does not have.
  const quality = (await request("/roles", "POST", { name: "Qualité" })).id;
  const buyer = (await request("/roles", "POST", { name: "Acheteur" })).id;
  await request(`/members/${paul.user.id}`, "PUT", {
    role: "member",
    accessRoleId: member,
    roleIds: [quality, buyer],
  });
  const refused = await call(
    `/members/${paul.user.id}`,
    "PUT",
    { role: "member", accessRoleId: governing, roleIds: [] },
    lea,
  );
  assert.equal(refused.statusCode, 403);
  // A catalogue whose description and numbering change.
  const catalog = (await request("/catalogs", "POST", { name: "Processus" }))
    .id;
  const current = (await request(`/catalogs/${catalog}`)).catalog;
  await request(`/catalogs/${catalog}`, "PUT", {
    name: "Processus",
    description: "Tous les processus de l’usine",
    icon: current.icon,
    libraryKeys: [],
    levelLabels: [],
    childrenTitle: null,
    showNumbering: true,
    version: current.version,
  });

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "fr-FR",
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: owner.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/#admin/audit`);
  const table = page.getByRole("grid");
  const rows = table.getByRole("row");
  await expect(rows.filter({ hasText: "Catalogue modifié" })).toHaveCount(1);
  // No raw code for any action, the refusal included.
  await expect(table.getByText(/^[a-z-]+\.[a-z_.-]+$/)).toHaveCount(0);
  await expect(rows.filter({ hasText: "Action refusée" })).toHaveCount(1);
  await shot(page, "01-journal");
  const detail = page.getByRole("complementary", {
    name: "Détail de l’événement",
  });
  const fact = (name) =>
    detail
      .locator("dt", { hasText: new RegExp(`^${name}$`) })
      .locator("xpath=following-sibling::dd[1]");
  const close = () =>
    detail
      .getByRole("button", { name: "Fermer Détail de l’événement" })
      .click();

  // The access role and the functions of the member.
  await rows.filter({ hasText: "Utilisateur modifié" }).first().click();
  await expect(fact("Rôle d’accès \\(avant\\)")).toHaveText("Lecteur");
  await expect(fact("Rôle d’accès \\(après\\)")).toHaveText("Membre");
  await expect(fact("Fonctions ajoutées")).toHaveText("Acheteur, Qualité");
  await shot(page, "02-membre-modifie");
  await close();

  // The refused escalation, with its code and the operation.
  await rows.filter({ hasText: "Action refusée" }).click();
  await expect(fact("Code de refus")).toHaveText(refused.json().error);
  await expect(fact("Opération demandée")).toHaveText("ChangeMember");
  await shot(page, "03-refus");
  await close();

  // Each changed field, former value just before the new one.
  await rows.filter({ hasText: "Catalogue modifié" }).first().click();
  await expect(fact("Description \\(avant\\)")).toHaveText("Aucune valeur");
  await expect(fact("Description \\(après\\)")).toHaveText(
    "Tous les processus de l’usine",
  );
  await expect(fact("Numérotation \\(après\\)")).toHaveText("Oui");
  const labels = await detail.locator("dt").allTextContents();
  assert.ok(
    labels.indexOf("Description (avant)") + 1 ===
      labels.indexOf("Description (après)"),
    `former value before the new one: ${labels.join(" | ")}`,
  );
  await shot(page, "04-catalogue-modifie");
  assert.deepEqual(errors, []);
  console.log("Audit details browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
