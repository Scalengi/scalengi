import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// Relations of the metamodel, apart from the types: a text per reading direction, rules
// in plain words, links edited from both objects, and refusals that name the objects.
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
    email: `relations73-${randomUUID()}@scalengi.invalid`,
    displayName: "Alice Architecte",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8273";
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
const captures = resolve("reports/screenshots/metamodel-relations");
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
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier des relations",
      metamodel: "enterprise",
    })
  ).id;
  const types = (await request("/inventories")).inventories;
  await app.listen({ host: "127.0.0.1", port: 8273 });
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

  const capture = (name) =>
    page.screenshot({
      path: resolve(captures, `${name}.png`),
      animations: "disabled",
    });
  const settings = page.getByRole("region", {
    name: "Métamodèle",
    exact: true,
  });
  const tab = (name) => settings.getByRole("button", { name, exact: true });
  const panel = settings.getByRole("complementary");
  const save = () =>
    panel.getByRole("button", { name: "Enregistrer", exact: true }).click();

  // Relations tab: every relation of the starter model, as a sentence and its opposite.
  await page.goto(origin + "/#settings/metamodel");
  await tab("Relations").click();
  const list = settings.getByRole("grid", {
    name: "Relations du métamodèle",
    exact: true,
  });
  await expect(
    list
      .getByRole("row")
      .filter({ has: page.getByRole("gridcell") })
      .first(),
  ).toBeVisible();
  await capture("relations-light");

  // A new relation shows both sentences while it is typed.
  await tab("Créer une relation").click();
  await expect(panel).toHaveAccessibleName("Nouvelle relation");
  await panel
    .getByLabel("Type de départ")
    .selectOption({ label: "Applications" });
  await panel
    .getByLabel("Type d’arrivée")
    .selectOption({ label: "Composants IT" });
  await panel
    .getByLabel("Texte de Applications vers Composants IT")
    .fill("exploite");
  await panel
    .getByLabel("Texte de Composants IT vers Applications, dans l’autre sens")
    .fill("est exploité par");
  const preview = panel.getByRole("status");
  await expect(preview).toContainText("Applications exploite Composants IT");
  await expect(preview).toContainText(
    "Composants IT est exploité par Applications",
  );
  await capture("relation-nouvelle");
  await panel
    .getByRole("button", { name: "Créer une relation", exact: true })
    .click();
  await expect(panel).toHaveAccessibleName(
    "Applications exploite Composants IT",
  );
  const stored = async () =>
    (await request("/inventory/relations")).relations.find(
      (r) => r.forwardLabel === "exploite",
    );
  assert.equal((await stored()).reverseLabel, "est exploité par");

  // The type form no longer offers a relation; its panel reads them, and opens one.
  await tab("Types").click();
  await settings
    .getByRole("grid", { name: "Types du métamodèle", exact: true })
    .getByRole("row", { name: /Composants IT/ })
    .click();
  await panel.getByRole("button", { name: /^Relations/ }).click();
  await capture("type-relations");
  await panel
    .getByRole("button", {
      name: "Composants IT est exploité par Applications",
      exact: true,
    })
    .click();
  await expect(panel).toHaveAccessibleName(
    "Applications exploite Composants IT",
  );
  await panel.getByRole("button", { name: /^Fermer/ }).click();
  await expect(panel).toHaveAccessibleName("Type : Composants IT");
  await panel
    .getByRole("button", { name: "Modifier le type", exact: true })
    .click();
  assert.equal(
    await page.locator(".attribute-row option[value=relation]").count(),
    0,
  );

  // An object record: the same sentence from the component, saved with the record.
  const objects = {};
  for (const [type, title] of [
    ["Applications", "CRM"],
    ["Applications", "Paie"],
    ["Composants IT", "Serveur A"],
  ]) {
    const id = randomUUID();
    const inventory = types.find((t) => t.name === type);
    const titleKey = inventory.attributes[0].key;
    await request(`/inventories/${inventory.id}/objects/${id}`, "PUT", {
      values: { [titleKey]: title },
      expectedVersion: null,
    });
    objects[title] = { id, inventoryId: inventory.id };
  }
  const links = async (title) =>
    (
      await request(
        `/inventories/${objects[title].inventoryId}/objects/${objects[title].id}/links`,
      )
    ).groups.flatMap((g) => g.links.map((l) => `${g.label} ${l.name}`));
  const server = objects["Serveur A"];
  await page.goto(origin + `/#inventory/${server.inventoryId}/${server.id}`);
  await page.reload();
  const used = page.getByRole("combobox", {
    name: "est exploité par Applications",
  });
  for (const name of ["CRM", "Paie"]) {
    await used.fill(name);
    await page.getByRole("option", { name, exact: true }).click();
  }
  await used.scrollIntoViewIfNeeded();
  await capture("fiche-relations");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(() => links("Serveur A"))
    .toEqual(["est exploité par CRM", "est exploité par Paie"]);
  // The application reads the other text.
  assert.deepEqual(await links("CRM"), ["exploite Serveur A"]);

  // A stricter rule that existing links break is refused, and names the object.
  await page.goto(origin + "/#settings/metamodel");
  await page.reload();
  await tab("Relations").click();
  await list.getByRole("row", { name: /exploite/ }).click();
  await expect(panel.getByLabel("Type de départ")).toBeDisabled();
  await panel
    .getByLabel(
      "Un objet « Composants IT » est exploité par combien d’objets « Applications » ?",
    )
    .selectOption("single");
  await save();
  const refusal = panel.getByRole("alert").filter({ hasText: "Serveur A" });
  await expect(refusal).toBeVisible();
  await refusal.scrollIntoViewIfNeeded();
  await capture("relation-refus");
  await panel.getByRole("button", { name: "Annuler", exact: true }).click();
  assert.equal((await stored()).sourcesPerTarget, "multiple");

  // Once its links are removed, the relation is deleted after a confirmation in place.
  await page.goto(origin + `/#inventory/${server.inventoryId}/${server.id}`);
  for (const name of ["CRM", "Paie"])
    await page
      .getByRole("button", { name: new RegExp(`Retirer ${name}`) })
      .click();
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect.poll(() => links("Serveur A")).toEqual([]);
  await page.goto(origin + "/#settings/metamodel");
  await page.reload();
  await tab("Relations").click();
  await list.getByRole("row", { name: /exploite/ }).click();
  await panel
    .getByRole("button", { name: "Supprimer la relation", exact: true })
    .click();
  await panel
    .getByRole("button", { name: "Confirmer la suppression", exact: true })
    .click();
  await expect.poll(stored).toBeUndefined();

  // The map: a click on a line opens its relation in the panel.
  await tab("Vue d’ensemble").click();
  await tab("Afficher toutes les relations").click();
  const line = page.locator(".react-flow__edge").first();
  await expect(line).toHaveAttribute("aria-label", /\n/);
  await line.locator(".react-flow__edge-text").click({ force: true });
  await expect(panel.getByLabel("Type de départ")).toBeVisible();
  await capture("carte-relation");

  // Dark theme and phone width.
  await request("/preferences", "PUT", {
    theme: "dark",
    density: "comfortable",
  });
  await page.goto(origin + "/#settings/metamodel");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await tab("Relations").click();
  await list.getByRole("row", { name: /soutient/ }).click();
  await expect(panel.getByLabel("Type de départ")).toBeVisible();
  await capture("relations-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await capture("relations-mobile");
  assert.deepEqual(errors, []);
  console.log(
    "Metamodel relations browser passed: list, creation with both sentences, type panel, links from the other end, refused rule naming the object, deletion, map, dark theme and phone; captures in reports/screenshots/metamodel-relations.",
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
