import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// A catalogue narrows an inventory to a shared list view and lists it for its members,
// who have no access to the Inventories area.
// Run: python3 scripts/test-workspace.py --catalog-scopes-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `scopes-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  paul = session("Paul Lecteur");
const people = [owner, paul];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8346);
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
    },
  },
);
let organization, browser;
async function request(path, method = "GET", payload, as = owner) {
  const response = await app.inject({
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
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const attribute = (key, label, type, required = false) => ({
  id: randomUUID(),
  key,
  label,
  type,
  required,
});
const captures = resolve("reports/screenshots/catalog-scopes");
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
      name: "Catalog scopes",
      metamodel: "empty",
    })
  ).id;
  const reading = (
    await request("/access-roles", "POST", {
      name: "Lecture des processus",
      permissions: ["process.read", "inventory.read"],
    })
  ).id;
  await request("/members", "POST", {
    email: paul.user.email,
    role: "member",
    accessRoleId: reading,
  });
  const apps = randomUUID();
  await request(`/inventories/${apps}`, "PUT", {
    definition: {
      id: apps,
      name: "Applications",
      description: "",
      icon: "boxes",
      color: "#2563eb",
      attributes: [
        attribute("title", "Nom", "text", true),
        attribute("business", "Métier", "boolean"),
      ],
    },
    expectedVersion: null,
  });
  for (const [title, business] of [
    ["CRM", true],
    ["Facturation", true],
    ["Antivirus", false],
  ])
    await request(`/inventories/${apps}/objects/${randomUUID()}`, "PUT", {
      values: { title, business },
      expectedVersion: null,
    });
  await request(`/inventories/${apps}/list-views/${randomUUID()}`, "PUT", {
    name: "Applications métier",
    visibility: "organization",
    settings: {
      filters: [{ field: "business", op: "is", value: true }],
      match: "all",
      sort: [],
      columns: [],
    },
    expectedVersion: null,
  });
  const catalog = (await request("/catalogs", "POST", { name: "Processus" }))
    .id;
  await request(`/catalogs/${catalog}/processes`, "POST", {
    name: "Traiter une commande",
    status: "active",
  });
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: paul.user.id,
    roleId: null,
    permission: "view",
  });
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (as, colorScheme = "light") => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
      colorScheme,
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: as.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const opened = await context.newPage();
    opened.on("pageerror", (error) => errors.push(error.message));
    return opened;
  };

  // 1. Before any scope, the catalogue shows its diagrams only.
  const reader = await open(paul);
  const openCatalog = () =>
    reader.goto(`${origin}/#processes?catalogId=${catalog}`);
  await openCatalog();
  await expect(reader.getByText("Traiter une commande").first()).toBeVisible();
  await expect(
    reader.getByRole("group", { name: "Contenu du catalogue" }),
  ).toHaveCount(0);

  // 2. The manager narrows Applications to the shared view and opens it to the members.
  const page = await open(owner);
  await page.goto(`${origin}/#settings/catalogs/${catalog}`);
  await page
    .getByRole("button", { name: "Inventaires", exact: true })
    .last()
    .click();
  await page.getByRole("radio", { name: /Seulement certains/ }).check();
  await page
    .getByRole("checkbox", { name: "Applications", exact: true })
    .check();
  await page
    .getByRole("combobox", { name: "Objets proposés : Applications" })
    .selectOption({ label: "Applications métier" });
  await page
    .getByRole("checkbox", { name: "Consultable par les membres du catalogue" })
    .check();
  await shot(page, "01-reglages");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await request(`/catalogs/${catalog}`)).catalog.inventoryScopes,
    )
    .toMatchObject([{ inventoryId: apps, browsable: true }]);

  // 3. The reader finds the business applications in the catalogue, and their record.
  await reader.reload();
  await reader.getByRole("button", { name: "Objets", exact: true }).click();
  const objects = reader.getByRole("region", { name: "Objets", exact: true });
  await expect(objects.getByText("CRM", { exact: true })).toBeVisible();
  await expect(objects.getByText("Facturation", { exact: true })).toBeVisible();
  await expect(objects.getByText("Antivirus")).toHaveCount(0);
  await expect(objects.getByRole("status").first()).toHaveText("2 objets");
  await shot(reader, "02-objets");
  await objects.getByText("CRM", { exact: true }).click();
  const record = reader.locator(".inventory-object-properties");
  await expect(record).toContainText("Oui");
  await expect(
    record.getByRole("link", { name: "Ouvrir dans l’inventaire" }),
  ).toHaveCount(0);
  await shot(reader, "03-fiche");
  await record.getByRole("button", { name: /Objets/ }).click();
  await expect(record).toHaveCount(0);
  await reader.getByRole("button", { name: "Schémas", exact: true }).click();
  await expect(reader.getByText("Traiter une commande").first()).toBeVisible();
  assert.deepEqual(errors, []);
  console.log("Catalog scopes browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
