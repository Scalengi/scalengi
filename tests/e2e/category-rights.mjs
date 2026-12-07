import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0041: rights on one category, given in the catalogue settings, and the
// catalogue as seen by a person who holds a category right only.
// Run: python3 scripts/test-workspace.py --category-rights-browser
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `category-rights-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Responsable des processus"),
  pilot = session("Pilote qualité");
const people = [owner, pilot];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8232);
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
let organization, browser, page;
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
const captures = resolve("reports/screenshots/category-rights");
const shot = (name) =>
  page.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  await request("/workspace");
  await request("/workspace", "GET", undefined, pilot);
  organization = (
    await request("/organizations", "POST", {
      name: "Droits par catégorie",
      metamodel: "empty",
    })
  ).id;
  await admin.query("INSERT INTO memberships VALUES($1,$2,'member')", [
    organization,
    pilot.user.id,
  ]);
  const role = (await request("/roles", "POST", { name: "Qualité" })).id;
  await admin.query(
    "INSERT INTO role_members(org_id,user_id,role_id) VALUES($1,$2,$3)",
    [organization, pilot.user.id, role],
  );
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const category = async (name) =>
    (
      await request(`/catalogs/${catalog}/categories`, "POST", {
        name,
        description: "",
      })
    ).id;
  const pilotage = await category("Pilotage");
  const support = await category("Support");
  for (const [name, categoryId] of [
    ["Piloter la qualité", pilotage],
    ["Auditer", pilotage],
    ["Acheter", support],
  ])
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name,
      description: "",
      categoryId,
    });

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const open = async (as) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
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
    return context.newPage();
  };
  page = await open(owner);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/#settings/catalogs/${catalog}`);
  const panel = page.getByRole("complementary", {
    name: "Processus",
    exact: true,
  });
  await panel
    .getByRole("navigation")
    .getByRole("button", { name: "Catégories", exact: true })
    .click();
  await panel
    .getByRole("button", { name: "Accès à Pilotage", exact: true })
    .click();
  const access = panel.getByRole("region", { name: "Accès à Pilotage" });
  await access.locator('select[name="target"]').selectOption({
    label: "Fonction · Qualité",
  });
  await access.locator('select[name="permission"]').selectOption("edit");
  await access
    .getByRole("button", { name: "Accorder l’accès", exact: true })
    .click();
  await expect(access.getByText("Qualité", { exact: true })).toBeVisible();
  await expect(access.locator("small")).toContainText("Modifier");
  await shot("acces-categorie");

  // The pilot sees the catalogue with Pilotage only, and creates there.
  page = await open(pilot);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await page
    .getByRole("article", { name: "Piloter la qualité", exact: true })
    .waitFor();
  await expect(
    page.getByRole("article", { name: "Acheter", exact: true }),
  ).toHaveCount(0);
  await shot("catalogue-pilote");
  const seen = await request(`/catalogs/${catalog}`, "GET", undefined, pilot);
  assert.deepEqual(seen.catalog.creatableCategoryIds, [pilotage]);
  assert.deepEqual(errors, []);
  console.log(
    "Category rights browser passed: access granted in the catalogue settings, catalogue limited to the granted category.",
  );
} catch (error) {
  await page?.screenshot({ path: resolve(captures, "echec.png") });
  throw error;
} finally {
  await browser?.close();
  await app.close();
  if (organization) {
    for (const table of [
      "audit_events",
      "favorites",
      "modeling_documents",
      "processes",
      "category_permissions",
      "catalog_permissions",
      "categories",
      "catalogs",
      "role_members",
      "business_roles",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  }
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    people.map((p) => p.user.id),
  ]);
  await admin.end();
  await database.close();
}
