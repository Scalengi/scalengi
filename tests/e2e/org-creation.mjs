import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// The metamodel is optional. Three starting contents at organization creation,
// "Vide" by default, and an empty organization stays usable.
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const user = {
  user: {
    id: randomUUID(),
    email: `org94-${randomUUID()}@scalengi.invalid`,
    displayName: "Alice Fondatrice",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8294";
const app = await createApp(
  { WEB_ROOT: resolve("apps/web/dist") },
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        if (cookie !== `scalengi_session=${user.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
const captures = resolve("reports/screenshots/org-creation");
let browser;
async function request(path, method = "GET", payload, organization) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const organizationId = async (name) => {
  const found = (await request("/workspace")).organizations.find(
    (o) => o.name === name,
  );
  assert(found, name);
  return found.id;
};
try {
  await database.ready();
  await request("/workspace");
  await app.listen({ host: "127.0.0.1", port: 8294 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "fr-FR",
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: user.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Any failed API call is an error, except identity administration, served by the identity service absent here.
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      !response.url().includes("/api/auth/administration")
    )
      errors.push(`${response.status()} ${response.url()}`);
  });
  await mkdir(captures, { recursive: true });

  // First organization: the welcome page offers the three choices, "Vide" checked.
  await page.goto(origin + "/#home");
  const group = page.getByRole("group", {
    name: "Contenu de départ",
    exact: true,
  });
  await expect(group).toBeVisible();
  const empty = group.getByRole("radio", { name: /^Vide Créez/ });
  const enterprise = group.getByRole("radio", {
    name: /^Vide avec le métamodèle entreprise/,
  });
  const demo = group.getByRole("radio", {
    name: /^Avec données de démonstration/,
  });
  await expect(empty).toBeChecked();
  await expect(enterprise).not.toBeChecked();
  await expect(demo).not.toBeChecked();
  assert.deepEqual(
    await group
      .getByRole("radio")
      .evaluateAll((inputs) => inputs.map((i) => i.value)),
    ["empty", "enterprise", "demo"],
  );
  // Native radio group: arrows move the choice, one tab stop.
  await empty.focus();
  await page.keyboard.press("ArrowDown");
  await expect(enterprise).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(demo).toBeChecked();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(empty).toBeChecked();
  await page.screenshot({
    path: resolve(captures, "creation-light.png"),
    animations: "disabled",
  });
  await page
    .getByLabel("Nom de l’organisation", { exact: true })
    .fill("Atelier vide");
  await page
    .getByRole("button", { name: "Créer l’organisation", exact: true })
    .click();
  const sidebar = page.getByRole("complementary", {
    name: "Navigation Scalengi",
  });
  await expect(
    sidebar.getByRole("link", { name: "Inventaires", exact: true }),
  ).toBeVisible();
  const vide = await organizationId("Atelier vide");
  assert.deepEqual(
    (await request("/inventories", "GET", undefined, vide)).inventories,
    [],
  );

  // The empty organization: home, catalogs and settings open without error.
  await page.goto(origin + "/#home");
  await expect(
    page.getByRole("heading", { name: "Vos favoris" }),
  ).toBeVisible();
  await page.goto(origin + "/#catalogs");
  await expect(page.locator(".app-main, main").first()).toBeVisible();
  // Inventories invite to create a first list, which opens the type form.
  await page.goto(origin + "/#inventory");
  await expect(
    page.getByRole("heading", {
      name: "Votre référentiel est vide",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "inventaires-vide.png"),
    animations: "disabled",
  });
  await page
    .getByRole("link", { name: "Créer une première liste", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Nouveau type", exact: true }),
  ).toBeVisible();
  const settings = page.locator(".metamodel-settings");
  await expect(settings.getByRole("status")).toContainText("Modèle proposé");
  await expect(
    settings.getByText("Aucun type pour l’instant.", { exact: false }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", {
      name: "Ajouter le modèle initial",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "metamodele-vide.png"),
    animations: "disabled",
  });

  // Further organizations from the settings: the enterprise metamodel, then demo data.
  const create = async (name, choice) => {
    await page.goto(origin + "/#settings");
    const panel = page
      .locator("section, .panel")
      .filter({
        has: page.getByRole("heading", {
          name: "Créer une organisation",
          exact: true,
        }),
      })
      .last();
    await panel.getByLabel("Nom de l’organisation", { exact: true }).fill(name);
    await panel.getByRole("radio", { name: choice }).check();
    await panel
      .getByRole("button", { name: "Créer l’organisation", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await request("/workspace")).organizations.some(
            (o) => o.name === name,
          ),
        { timeout: 20000 },
      )
      .toBe(true);
    return organizationId(name);
  };
  const withModel = await create(
    "Atelier entreprise",
    /^Vide avec le métamodèle entreprise/,
  );
  assert.equal(
    (await request("/inventories", "GET", undefined, withModel)).inventories
      .length,
    12,
  );
  assert.equal(
    (await request("/catalogs", "GET", undefined, withModel)).catalogs.length,
    0,
  );
  const withDemo = await create(
    "Atelier démo",
    /^Avec données de démonstration/,
  );
  assert.equal(
    (await request("/inventories", "GET", undefined, withDemo)).inventories
      .length,
    12,
  );
  assert.equal(
    (await request("/catalogs", "GET", undefined, withDemo)).catalogs.length,
    4,
  );

  // Dark theme and phone width.
  await request("/preferences", "PUT", { theme: "dark" });
  await page.goto(origin + "/#settings");
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
    )
    .not.toBe("rgb(255, 255, 255)");
  const panel = page.getByRole("group", {
    name: "Contenu de départ",
    exact: true,
  });
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({
    path: resolve(captures, "creation-dark.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await panel.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await panel.screenshot({
    path: resolve(captures, "creation-mobile.png"),
    animations: "disabled",
  });
  assert.deepEqual(errors, []);
  console.log(
    "Organization creation browser passed: three starting contents (Vide by default, keyboard), empty organization home/catalogs/inventories/metamodel usable, enterprise metamodel and demo data on request, dark and mobile.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  const { rows } = await admin.query(
    "SELECT org_id FROM memberships WHERE user_id=$1",
    [user.user.id],
  );
  const organizations = rows.map((r) => r.org_id);
  for (const table of [
    "inventory_list_views",
    "saved_reports",
    "inventory_relations",
    "inventory_relation_types",
    "inventory_objects",
    "inventory_definitions",
    "modeling_responsibilities",
    "modeling_responsibility_heads",
    "modeling_process_links",
    "modeling_link_heads",
    "modeling_commits",
    "modeling_elements",
    "modeling_documents",
    "audit_events",
    "favorites",
    "process_public_shares",
    "process_review_decisions",
    "process_reviews",
    "process_version_events",
    "process_version_restores",
    "process_versions",
    "processes",
    "catalog_permissions",
    "categories",
    "catalogs",
    "role_members",
    "business_roles",
    "memberships",
    "organizations",
  ])
    await admin.query(
      `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=ANY($1::uuid[])`,
      [organizations],
    );
  await admin.query("DELETE FROM accounts WHERE id=$1", [user.user.id]);
  await admin.end();
}
