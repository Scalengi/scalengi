import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// Catalogue entries without a diagram. Cards without "Ouvrir", a click that
// unfolds the children or opens the record, "Classement" in the creation, "Créer le
// schéma" in the record only, and a #modeling link that lands on the record.
// Run: python3 scripts/test-workspace.py --catalog-entries-browser
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const owner = {
  user: {
    id: randomUUID(),
    email: `catalog-entries-${randomUUID()}@scalengi.invalid`,
    displayName: "Responsable des processus",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8231);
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
        if (cookie !== `scalengi_session=${owner.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return owner;
      },
    },
  },
);
let organization, browser, page;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${owner.user.id}`,
      origin,
      "x-csrf-token": owner.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/catalog-entries");
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Processus sans schéma",
      metamodel: "empty",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
      levelLabels: ["Macro-processus", "Processus", "Sous-processus"],
    })
  ).id;
  const category = (
    await request(`/catalogs/${catalog}/categories`, "POST", {
      name: "Pilotage",
    })
  ).id;
  const entry = (name, extra) =>
    request(`/catalogs/${catalog}/processes`, "POST", { name, ...extra });
  const piloter = (
    await entry("Piloter l’entreprise", {
      categoryId: category,
      diagram: false,
      description: "Stratégie, budget et performance",
    })
  ).id;
  const planifier = (
    await entry("Planifier", { parentId: piloter, diagram: false })
  ).id;
  await entry("Établir le budget", { parentId: planifier });
  await entry("Mesurer la performance", { parentId: piloter });
  const qualite = (
    await entry("Gérer la qualité", { categoryId: category, diagram: false })
  ).id;

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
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
  page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  const card = (name) => page.getByRole("article", { name, exact: true });
  await card("Piloter l’entreprise").waitFor();
  // No "Ouvrir" on an entry without a diagram, a record link instead.
  await expect(
    page.getByRole("link", { name: "Ouvrir le schéma Piloter l’entreprise" }),
  ).toHaveCount(0);
  await expect(
    card("Gérer la qualité").getByRole("link", {
      name: "Fiche de Gérer la qualité",
    }),
  ).toBeVisible();
  // The card of an entry without a diagram is not clickable; its children unfold
  // with the children button, and a diagram among them opens.
  await card("Piloter l’entreprise").locator("h3").click();
  await expect(card("Mesurer la performance")).toHaveCount(0);
  await card("Piloter l’entreprise")
    .getByRole("button", { name: /Piloter l’entreprise/ })
    .click();
  await expect(card("Mesurer la performance")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Ouvrir le schéma Mesurer la performance" }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "cartes.png"),
    animations: "disabled",
  });

  // List view: no status badge for an entry without a diagram.
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  const row = (name) =>
    page.locator(".catalog-tree-row", { hasText: name }).first();
  await row("Établir le budget").waitFor();
  await expect(row("Planifier").locator(".badge")).toHaveCount(0);
  await expect(row("Établir le budget").locator(".badge")).toHaveCount(1);
  // Only a diagram's name is a link; every row reaches its record by "⋯".
  await expect(row("Planifier").locator(".catalog-tree-name a")).toHaveCount(0);
  await expect(
    row("Établir le budget").getByRole("link", {
      name: "Fiche de Établir le budget",
    }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "liste.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Cartes", exact: true }).click();

  // "Fiche" opens the record of an entry without a diagram, which creates its diagram.
  await card("Gérer la qualité")
    .getByRole("link", { name: "Fiche de Gérer la qualité" })
    .click();
  await expect(page).toHaveURL(new RegExp(`entry=${qualite}`));
  const record = page.locator(".catalog-entry");
  await record
    .getByRole("heading", { name: "Créer le schéma", exact: true })
    .waitFor();
  // The record fades in like the creation view: capture it once settled.
  await expect(record).toHaveCSS("opacity", "1");
  await page.screenshot({
    path: resolve(captures, "fiche.png"),
    animations: "disabled",
  });
  await record.getByRole("button", { name: "Nouveau", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#modeling/${qualite}`));
  await page.locator(".modeling-route").waitFor();
  const detail = await request(`/catalogs/${catalog}`);
  assert.equal(detail.processes.find((p) => p.id === qualite).hasDiagram, true);

  // A #modeling link to an entry without a diagram lands on its record.
  await page.goto(
    `${origin}/#modeling/${planifier}?mode=edit&returnTo=${encodeURIComponent(`#processes?catalogId=${catalog}`)}`,
  );
  await expect(page).toHaveURL(new RegExp(`entry=${planifier}`));
  await expect(
    page.locator(".catalog-entry-children").getByRole("link", {
      name: "Établir le budget",
    }),
  ).toBeVisible();

  // "Classement" in the creation stays on the catalogue.
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await card("Piloter l’entreprise").waitFor();
  await page.locator(".catalog-shortcuts .manage-shortcut").last().click();
  const creation = page.locator(".diagram-creation");
  await creation
    .getByRole("button", { name: "Classement", exact: false })
    .click();
  await creation.getByLabel("Nom", { exact: true }).fill("Gérer les risques");
  await page.screenshot({
    path: resolve(captures, "creation.png"),
    animations: "disabled",
  });
  await creation.getByRole("button", { name: "Créer", exact: true }).click();
  await card("Gérer les risques").waitFor();
  await expect(page).toHaveURL(new RegExp(`catalogId=${catalog}$`));
  const created = (await request(`/catalogs/${catalog}`)).processes.find(
    (p) => p.name === "Gérer les risques",
  );
  assert.equal(created.hasDiagram, false);

  // Home indicators count diagrams only: the child diagrams and the new one.
  const overview = await request("/overview");
  assert.equal(overview.processCount, 3);
  assert.deepEqual(errors, []);
  console.log(
    "Catalogue entries browser passed: cards without Ouvrir and not clickable, list ⋯ to the record, list without status, record with Créer le schéma, #modeling redirect, Classement creation, home counts.",
  );
} catch (error) {
  await page?.screenshot({ path: resolve(captures, "echec.png") });
  throw error;
} finally {
  await browser?.close();
  await app.close();
  if (organization) {
    await admin.query("UPDATE processes SET parent_id=NULL WHERE org_id=$1", [
      organization,
    ]);
    for (const table of [
      "audit_events",
      "favorites",
      "processes",
      "catalog_permissions",
      "categories",
      "catalogs",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  }
  await admin.query("DELETE FROM accounts WHERE id=$1", [owner.user.id]);
  await admin.end();
  await database.close();
}
