// a process map pasted from Excel imported as categories and diagrams,
// a BPMN file landing in its sub-process, a second import that reuses what exists, and
// "Open down to" a level in the card and list views. Captures in reports/screenshots/hierarchy-import.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const administrator = {
  user: {
    id: randomUUID(),
    email: `hierarchy-import-${randomUUID()}@scalengi.invalid`,
    displayName: "Camille Administratrice",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8219";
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
        if (cookie !== `scalengi_session=${administrator.user.id}`)
          throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return administrator;
      },
      async relay() {
        throw new Error("Test-only identity");
      },
    },
  },
);
const captures = resolve("reports/screenshots/hierarchy-import");
let organization, browser;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${administrator.user.id}`,
      origin,
      "x-csrf-token": administrator.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
async function pageFor(options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: "fr-FR",
    ...options,
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: administrator.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  return page;
}
const shot = (page, name) =>
  page.screenshot({ animations: "disabled", path: `${captures}/${name}.png` });
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      name: "Thermalis",
      metamodel: "empty",
    })
  ).id;
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Cartographie des processus",
      libraryKeys: [],
      levelLabels: ["Processus", "Sous-processus", "Activité"],
    })
  ).id;
  await app.listen({ host: "127.0.0.1", port: 8219 });
  browser = await chromium.launch({ headless: true });
  await mkdir(captures, { recursive: true });
  const page = await pageFor();
  // 1. The hierarchy import lives in the catalog's settings panel.
  const openImport = async () => {
    await page.goto(`${origin}/#settings/catalogs/${catalog}`);
    await page
      .getByRole("button", { name: "Importer une hiérarchie", exact: true })
      .click();
  };
  await openImport();
  const dialog = page.locator(".hierarchy-import");
  await expect(dialog.getByRole("table")).toBeVisible();
  await shot(page, "import-source");

  // 2. Cells pasted from Excel: merged cells come as empty cells below their value.
  const rows = [
    [
      "Macro-processus",
      "Processus",
      "Sous-processus",
      "Activité",
      "Fichier BPMN",
    ],
    ["Réaliser", "Vendre", "Traiter la commande", "", "commande.bpmn"],
    ["", "", "Établir un devis", "Vérifier le crédit", ""],
    ["", "", "", "Chiffrer", ""],
    ["", "Livrer", "Installer chez le client", "", ""],
    ["Supporter", "Recruter", "", "", ""],
    ["Piloter", "", "", "", ""],
  ];
  await dialog
    .getByLabel("Coller les cellules copiées depuis Excel")
    .fill(rows.map((r) => r.join("\t")).join("\n"));
  await dialog.getByRole("button", { name: "Continuer" }).click();
  // Column roles guessed from the headers.
  await expect(
    dialog.getByRole("combobox", {
      name: "Rôle de la colonne Macro-processus",
    }),
  ).toHaveValue("category");
  await expect(
    dialog.getByRole("combobox", { name: "Rôle de la colonne Activité" }),
  ).toHaveValue("level3");
  await expect(
    dialog.getByRole("combobox", { name: "Rôle de la colonne Fichier BPMN" }),
  ).toHaveValue("file");
  await dialog
    .getByLabel("Choisir les fichiers de schéma")
    .setInputFiles(resolve("tests/e2e/fixtures/commande.bpmn"));
  await expect(
    dialog.getByText("1 fichier rattaché à un schéma"),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      "3 catégories et 8 schémas à créer, dont 1 avec leur fichier · 0 déjà présents, conservés tels quels.",
    ),
  ).toBeVisible();
  await expect(
    dialog.locator(".hierarchy-preview").getByText("Fichier : commande.bpmn"),
  ).toBeVisible();
  await shot(page, "import-verification");
  await dialog.getByRole("button", { name: "Importer", exact: true }).click();
  await expect(
    page.getByText("Hiérarchie importée dans le catalogue."),
  ).toBeVisible();
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);

  // 3. Rows per category; the BPMN landed in its diagram.
  const region = page.getByRole("region", { name: "Schémas par catégorie" });
  await expect(region.locator(".catalog-row > header h3")).toHaveText([
    "Réaliser",
    "Supporter",
    "Piloter",
  ]);
  const detail = await request(`/catalogs/${catalog}`);
  const named = (name) => detail.processes.find((p) => p.name === name);
  assert.equal(named("Chiffrer").parentId, named("Établir un devis").id);
  assert.equal(named("Établir un devis").parentId, named("Vendre").id);
  const order = await request(
    `/processes/${named("Traiter la commande").id}/document`,
  );
  assert.equal(order.document.nodes.length, 3);

  // 4. Cards: open every band down to the activities at once.
  const openLevel = page.getByRole("group", { name: "Ouvrir jusqu’au" });
  await expect(openLevel.getByRole("button")).toHaveText([
    "Processus",
    "Sous-processus",
    "Tout",
  ]);
  await openLevel.getByRole("button", { name: "Tout", exact: true }).click();
  await expect(
    region.getByRole("article", { name: "Vérifier le crédit" }),
  ).toBeVisible();
  await expect(region.getByRole("group", { name: /Livrer/ })).toBeVisible();
  await shot(page, "cartes-tout-ouvert");
  await openLevel
    .getByRole("button", { name: "Sous-processus", exact: true })
    .click();
  await expect(
    region.getByRole("article", { name: "Établir un devis" }),
  ).toBeVisible();
  await expect(
    region.getByRole("article", { name: "Vérifier le crédit" }),
  ).toHaveCount(0);

  // 5. List: the same choice, remembered on its own.
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  const tree = page.getByRole("grid", {
    name: "Schémas du catalogue par catégorie",
  });
  // Imported rows without a file are entries without a diagram: a row, no link.
  const entry = (name) =>
    tree
      .getByRole("row")
      .filter({ has: page.getByText(name, { exact: true }) });
  await expect(entry("Chiffrer")).toBeVisible();
  await page
    .getByRole("group", { name: "Ouvrir jusqu’au" })
    .getByRole("button", { name: "Processus", exact: true })
    .click();
  await expect(entry("Vendre")).toBeVisible();
  await expect(entry("Traiter la commande")).toHaveCount(0);
  // A row still opens by hand.
  await tree.getByRole("button", { name: "Déplier Vendre" }).click();
  await expect(entry("Traiter la commande")).toBeVisible();
  await shot(page, "liste-niveau");
  await page.reload();
  await expect(
    page
      .getByRole("group", { name: "Ouvrir jusqu’au" })
      .getByRole("button", { name: "Processus", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  // 6. A second import reuses what exists and adds the new rows only.
  await openImport();
  await dialog
    .getByLabel("Coller les cellules copiées depuis Excel")
    .fill(
      [
        "Macro-processus\tProcessus\tSous-processus",
        "Réaliser\tVendre\tFacturer",
        "Réaliser\tVendre\tTraiter la commande",
      ].join("\n"),
    );
  await dialog.getByRole("button", { name: "Continuer" }).click();
  await expect(
    dialog.getByText(
      "0 catégories et 1 schémas à créer, dont 0 avec leur fichier · 2 déjà présents, conservés tels quels.",
    ),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Importer", exact: true }).click();
  await expect(
    page.getByText("Hiérarchie importée dans le catalogue."),
  ).toBeVisible();
  const after = await request(`/catalogs/${catalog}`);
  assert.equal(after.processes.length, 9);
  assert.equal(
    after.processes.find((p) => p.name === "Facturer").parentId,
    named("Vendre").id,
  );
  console.log("recipe passed");
} finally {
  await browser?.close();
  await app.close();
  if (organization) {
    await admin
      .query("UPDATE processes SET parent_id=NULL WHERE org_id=$1", [
        organization,
      ])
      .catch(() => {});
    for (const table of [
      "audit_events",
      "favorites",
      "processes",
      "categories",
      "catalog_permissions",
      "catalogs",
      "memberships",
    ])
      await admin
        .query(`DELETE FROM ${table} WHERE org_id=$1`, [organization])
        .catch(() => {});
    await admin
      .query("DELETE FROM organizations WHERE id=$1", [organization])
      .catch(() => {});
  }
  await admin
    .query("DELETE FROM accounts WHERE id=$1", [administrator.user.id])
    .catch(() => {});
  await admin.end();
  await database.close();
}
