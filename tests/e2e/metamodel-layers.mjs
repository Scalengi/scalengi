import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// An administrator manages the layers of the organization's metamodel in
// Paramètres › Métamodèle, as a list with the layer edited in the panel on the right:
// creates, renames, orders, deletes them and puts each type in one. It also covers
// the catalog administration: creation in the panel and deletion confirmed in place.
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
    email: `layers118-${randomUUID()}@scalengi.invalid`,
    displayName: "Alice Architecte",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8296";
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
const captures = resolve("reports/screenshots/metamodel-layers");
let organization, browser;
async function request(path, method = "GET", payload) {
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
const labels = async () =>
  (await request("/inventory/layers")).layers.map((l) => l.label);
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier des couches",
      metamodel: "enterprise",
    })
  ).id;
  const types = (await request("/inventories")).inventories;
  const application = types.find((t) => t.name === "Applications");
  assert(application);
  await app.listen({ host: "127.0.0.1", port: 8296 });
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
  await mkdir(captures, { recursive: true });

  // The map draws the four layers copied from the enterprise model.
  await page.goto(origin + "/#settings/metamodel");
  const settings = page.getByRole("region", {
    name: "Métamodèle",
    exact: true,
  });
  const canvas = page.locator(".settings-metamodel-canvas");
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    12,
  );
  for (const name of [
    "Stratégie et transformation",
    "Architecture métier",
    "Applications et données",
    "Architecture technique",
  ])
    await expect(canvas.getByText(name, { exact: true }).first()).toBeVisible();

  // Layers tab: the four layers in order, each with its three types, as a list.
  await settings.getByRole("button", { name: "Couches", exact: true }).click();
  const list = settings.getByRole("grid", {
    name: "Couches du métamodèle",
    exact: true,
  });
  await expect(
    list.getByRole("row").filter({ has: page.getByRole("gridcell") }),
  ).toHaveCount(4);
  await expect(
    list.getByRole("row", { name: /Applications et données/ }),
  ).toContainText("Applications, Interfaces, Objets de données");
  await page.screenshot({
    path: resolve(captures, "couches-light.png"),
    animations: "disabled",
  });

  // A layer opens in the panel; its name is saved with « Enregistrer ».
  await list.getByRole("row", { name: /Architecture technique/ }).click();
  let panel = settings.getByRole("complementary", {
    name: "Architecture technique",
    exact: true,
  });
  await expect(
    panel.getByRole("checkbox", { name: /Composants IT/ }),
  ).toBeChecked();
  await panel.getByLabel("Nom", { exact: true }).fill("Infrastructure");
  await panel.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(labels)
    .toEqual([
      "Stratégie et transformation",
      "Architecture métier",
      "Applications et données",
      "Infrastructure",
    ]);
  await expect(
    settings.getByRole("complementary", {
      name: "Infrastructure",
      exact: true,
    }),
  ).toBeVisible();

  // « Créer une couche » edits a new layer in the same panel: name, position and types.
  await settings
    .getByRole("button", { name: "Créer une couche", exact: true })
    .click();
  panel = settings.getByRole("complementary", {
    name: "Nouvelle couche",
    exact: true,
  });
  await expect(
    panel.getByRole("combobox", { name: "Position sur la carte", exact: true }),
  ).toHaveValue("4");
  await page.screenshot({
    path: resolve(captures, "couche-nouvelle.png"),
    animations: "disabled",
  });
  await panel.getByLabel("Nom", { exact: true }).fill("Données de référence");
  await panel
    .getByRole("combobox", { name: "Position sur la carte", exact: true })
    .selectOption({ label: "4 sur 5" });
  await panel.getByRole("checkbox", { name: /^Applications/ }).check();
  await panel
    .getByRole("button", { name: "Créer la couche", exact: true })
    .click();
  await expect
    .poll(labels)
    .toEqual([
      "Stratégie et transformation",
      "Architecture métier",
      "Applications et données",
      "Données de référence",
      "Infrastructure",
    ]);
  await expect
    .poll(
      async () =>
        (await request("/inventory/layers")).layers.find(
          (l) => l.label === "Données de référence",
        ).typeIds,
    )
    .toEqual([application.id]);
  await expect(
    settings.getByRole("complementary", {
      name: "Données de référence",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    list.getByRole("row").filter({ has: page.getByRole("gridcell") }),
  ).toHaveCount(5);

  // Deleting a layer is confirmed in its panel, without a dialog; its types stay.
  await list.getByRole("row", { name: /Infrastructure/ }).click();
  panel = settings.getByRole("complementary", {
    name: "Infrastructure",
    exact: true,
  });
  await panel
    .getByRole("button", {
      name: "Supprimer la couche Infrastructure",
      exact: true,
    })
    .click();
  const confirm = panel.getByRole("group", {
    name: "Supprimer la couche Infrastructure",
    exact: true,
  });
  await expect(
    confirm.getByText(
      "Ses types restent dans le métamodèle et passent dans « Autres types ».",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.screenshot({
    path: resolve(captures, "couche-suppression.png"),
    animations: "disabled",
  });
  await confirm
    .getByRole("button", { name: "Confirmer la suppression", exact: true })
    .click();
  await expect(panel).toHaveCount(0);
  await expect(
    list.getByRole("row").filter({ has: page.getByRole("gridcell") }),
  ).toHaveCount(4);
  assert.equal((await request("/inventories")).inventories.length, 12);
  await page.screenshot({
    path: resolve(captures, "couches-modifiees.png"),
    animations: "disabled",
  });

  // A label already used is refused with a readable message; Cancel keeps the list.
  await list.getByRole("row", { name: /Stratégie et transformation/ }).click();
  panel = settings.getByRole("complementary", {
    name: "Stratégie et transformation",
    exact: true,
  });
  await panel.getByLabel("Nom", { exact: true }).fill("architecture métier");
  await panel.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(
    panel.getByText("Une couche porte déjà ce nom.", { exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect
    .poll(labels)
    .toEqual([
      "Stratégie et transformation",
      "Architecture métier",
      "Applications et données",
      "Données de référence",
    ]);
  await settings
    .getByRole("button", { name: "Vue d’ensemble", exact: true })
    .click();
  await expect(canvas.locator(".react-flow__node-metamodelObject")).toHaveCount(
    12,
  );
  await expect(
    canvas.getByText("Autres types", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    canvas.getByText("Données de référence", { exact: true }).first(),
  ).toBeVisible();
  // Plain white layers on the page background, never tinted.
  assert.equal(
    await canvas
      .locator(".metamodel-layer")
      .first()
      .evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(255, 255, 255)",
  );
  assert.equal(
    await canvas
      .locator(".react-flow")
      .evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(255, 255, 255)",
  );
  await page.screenshot({
    path: resolve(captures, "carte-couches.png"),
    animations: "disabled",
  });

  // Types list: a type opens in the panel; its deletion is confirmed in place too.
  await settings
    .getByRole("button", { name: "Types et relations", exact: true })
    .click();
  await settings
    .getByRole("grid", { name: "Types du métamodèle", exact: true })
    .getByRole("row", { name: /Fournisseurs/ })
    .click();
  panel = settings.getByRole("complementary", {
    name: "Attributs et relations : Fournisseurs",
    exact: true,
  });
  await panel
    .getByRole("button", { name: "Supprimer ce type", exact: true })
    .click();
  await expect(
    panel.getByRole("group", { name: "Supprimer le type", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await panel.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(panel.getByRole("group")).toHaveCount(0);

  // The type form chooses the layer too.
  await page.goto(origin + `/#settings/metamodel?typeId=${application.id}`);
  await page
    .getByRole("button", { name: "Modifier le type", exact: true })
    .click();
  const layer = page.getByRole("combobox", { name: "Couche", exact: true });
  await expect(layer).toHaveValue(
    (await request("/inventory/layers")).layers.find(
      (l) => l.label === "Données de référence",
    ).id,
  );
  await page.screenshot({
    path: resolve(captures, "formulaire-type.png"),
    animations: "disabled",
  });
  await layer.selectOption({ label: "Applications et données" });
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await request("/inventory/layers")).layers.find(
          (l) => l.label === "Applications et données",
        ).typeIds,
    )
    .toContain(application.id);

  // Catalog administration: a catalog is created in the panel, then deleted
  // after a confirmation in the same panel.
  await page.goto(origin + "/#settings/catalogs");
  await page
    .getByRole("button", { name: "Créer un catalogue", exact: true })
    .click();
  panel = page.getByRole("complementary", {
    name: "Nouveau catalogue",
    exact: true,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await panel.getByLabel("Nom", { exact: true }).fill("Catalogue des couches");
  await page.screenshot({
    path: resolve(captures, "catalogue-nouveau.png"),
    animations: "disabled",
  });
  await panel.getByRole("button", { name: "Créer", exact: true }).click();
  panel = page.getByRole("complementary", {
    name: "Catalogue des couches",
    exact: true,
  });
  await expect(panel).toBeVisible();
  assert.match(page.url(), /#settings\/catalogs\/[0-9a-f-]+$/);
  await expect(
    page
      .getByRole("grid", { name: "Catalogues accessibles dans l’organisation" })
      .getByRole("row", { name: /Catalogue des couches/ }),
  ).toBeVisible();
  await panel
    .getByRole("button", {
      name: "Supprimer Catalogue des couches",
      exact: true,
    })
    .click();
  const catalogConfirm = panel.getByRole("group", {
    name: "Supprimer · Catalogue des couches",
    exact: true,
  });
  await expect(catalogConfirm).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "catalogue-suppression.png"),
    animations: "disabled",
  });
  await catalogConfirm
    .getByRole("button", { name: "Confirmer la suppression", exact: true })
    .click();
  await expect(panel).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: /Catalogue des couches/ }),
  ).toHaveCount(0);

  // Dark theme and phone width.
  await request("/preferences", "PUT", {
    theme: "dark",
    density: "comfortable",
  });
  await page.goto(origin + "/#settings/metamodel");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await settings.getByRole("button", { name: "Couches", exact: true }).click();
  await expect(
    list.getByRole("row").filter({ has: page.getByRole("gridcell") }),
  ).toHaveCount(4);
  await list.getByRole("row", { name: /Architecture métier/ }).click();
  await page.screenshot({
    path: resolve(captures, "couches-dark.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "couches-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await request("/preferences", "PUT", {
    theme: "light",
    density: "comfortable",
  });
  assert.deepEqual(errors, []);
  console.log(
    "Metamodel layers browser passed: layers list and panel (rename, create with position and types, inline deletion keeping types, refused duplicate), white canvas, inline type deletion, type form, catalog created in the panel and deleted in place, dark theme and phone; captures in reports/screenshots/metamodel-layers.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization) {
    for (const table of [
      "inventory_relations",
      "inventory_relation_types",
      "inventory_objects",
      "inventory_definitions",
      "inventory_layers",
      "audit_events",
      "favorites",
      "role_members",
      "business_roles",
      "memberships",
    ])
      await admin.query(`DELETE FROM ${table} WHERE org_id=$1`, [organization]);
    await admin.query("DELETE FROM organizations WHERE id=$1", [organization]);
  }
  await admin.query("DELETE FROM accounts WHERE id=$1", [user.user.id]);
  await admin.end();
}
