import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// Rights as they apply.
// The access role cap shown when a right is given, a revocation said as such, an owner
// without access, the badge of a category right, a reader who browses, a role without
// process.read that sees no catalogue.
// Run: python3 scripts/test-workspace.py --rights-and-feeds-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `feeds-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  lea = session("Léa Lectrice"),
  hugo = session("Hugo Contributeur"),
  paul = session("Paul Gestionnaire"),
  marc = session("Marc Auteur"),
  nina = session("Nina Outils");
const people = [owner, lea, hugo, paul, marc, nina];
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
const captures = resolve("reports/screenshots/rights-and-feeds");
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
      name: "Rights and feeds",
      metamodel: "empty",
    })
  ).id;
  const { roles } = await request("/access-roles");
  const viewer = roles.find((r) => r.systemKey === "viewer").id;
  const member = roles.find((r) => r.systemKey === "member").id;
  const tools = (
    await request("/access-roles", "POST", {
      name: "Outils",
      permissions: ["members.manage"],
    })
  ).id;
  for (const [person, accessRoleId] of [
    [lea, viewer],
    [hugo, member],
    [paul, member],
    [marc, member],
    [nina, tools],
  ])
    await request("/members", "POST", {
      email: person.user.email,
      role: "member",
      accessRoleId,
    });
  const catalog = (
    await request("/catalogs", "POST", { name: "Processus métier" })
  ).id;
  const realiser = (
    await request(`/catalogs/${catalog}/categories`, "POST", {
      name: "Réaliser",
    })
  ).id;
  await request(`/catalogs/${catalog}/categories`, "POST", {
    name: "Supporter",
  });
  await request(`/catalogs/${catalog}/category-permissions`, "POST", {
    categoryId: realiser,
    userId: hugo.user.id,
    roleId: null,
    permission: "edit",
  });
  for (const [person, permission] of [
    [paul, "manage"],
    [marc, "create_process"],
  ])
    await request(`/catalogs/${catalog}/permissions`, "POST", {
      userId: person.user.id,
      roleId: null,
      permission,
    });
  // Marc creates an entry, then loses his catalogue right.
  const entry = (
    await request(
      `/catalogs/${catalog}/processes`,
      "POST",
      { name: "Contrôler la qualité", categoryId: realiser },
      marc,
    )
  ).id;
  const marcGrant = (await request(`/catalogs/${catalog}`)).permissions.find(
    (p) => p.userId === marc.user.id,
  ).id;
  await request(`/catalogs/${catalog}/permissions/${marcGrant}`, "DELETE");

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (person) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: person.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };

  // Giving Gérer to a reader says the role keeps her at Voir.
  const page = await open(owner);
  await page.goto(`${origin}/#settings/catalogs/${catalog}`);
  await page.getByRole("button", { name: "Permissions", exact: true }).click();
  const grant = page.locator("form", {
    has: page.getByLabel("Membre ou fonction"),
  });
  await grant
    .getByLabel("Membre ou fonction")
    .selectOption({ label: "Léa Lectrice" });
  await grant.getByLabel("Permission").selectOption({ label: "Gérer" });
  await expect(grant.getByRole("note")).toHaveText(
    "Le rôle d’accès de Léa Lectrice limite ce droit à « Voir ».",
  );
  await shot(page, "01-plafond-du-role");

  // Revoking a manager's access is a revocation, with its consequence.
  await page
    .locator("li.row", { hasText: "Paul Gestionnaire" })
    .getByRole("button", { name: "Révoquer" })
    .click();
  const confirm = page.getByRole("group", {
    name: "Révoquer · Accès de Paul Gestionnaire",
  });
  await expect(confirm).toContainText(
    "Cette personne ou cette fonction ne pourra plus gérer ce catalogue.",
  );
  await expect(confirm).not.toContainText("catégorie utilisée");
  await expect(
    confirm.getByRole("button", { name: "Confirmer la révocation" }),
  ).toBeVisible();
  await shot(page, "02-revocation");
  await confirm.getByRole("button", { name: "Annuler" }).click();
  await grant.getByRole("button", { name: "Annuler" }).click();

  // The sharing panel says the owner no longer reads the diagram.
  await page.goto(`${origin}/#modeling/${entry}?mode=edit`);
  await page.getByRole("button", { name: "Partager" }).first().click();
  await expect(
    page.getByText("Propriétaire : Marc Auteur, sans accès.", { exact: false }),
  ).toBeVisible();
  await shot(page, "03-proprietaire-sans-acces");

  // Hugo writes in one category; the badge says so.
  const contributor = await open(hugo);
  await contributor.goto(`${origin}/#catalogs`);
  await expect(
    contributor.getByText("Modifier · dans 1 catégorie").first(),
  ).toBeVisible();
  await shot(contributor, "04-badge-categorie");

  // A reader browses, and the tool settings open on the feed only.
  const reader = await open(lea);
  await reader.goto(`${origin}/#settings`);
  await expect(reader.locator(".sidebar-group-label")).toHaveText(
    "Consultation",
  );
  await expect(
    reader.getByRole("heading", { name: "Flux OData" }).first(),
  ).toBeVisible();
  await expect(reader.getByRole("button", { name: "Général" })).toHaveCount(0);
  await expect(
    reader.getByRole("button", { name: "Modélisation" }),
  ).toHaveCount(0);
  await shot(reader, "05-lecteur-parametres");

  // Without process.read, no Catalogues entry and no count.
  const outsider = await open(nina);
  await outsider.goto(`${origin}/#home`);
  await expect(outsider.getByRole("link", { name: "Catalogues" })).toHaveCount(
    0,
  );
  await shot(outsider, "06-sans-lecture");
  assert.deepEqual(errors, []);
  console.log("Rights and feeds browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
