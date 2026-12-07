// catalog rows by category, sub-diagram bands with their custom title,
// category filter, the cards/list toggle kept in the account, and the parent field of
// the diagram record.
// APQC level preset, hierarchy numbers, creation of a sub-diagram from a band,
// header path (a tooltip), sub-processes of the record (reorder, create),
// list as a numbered tree.
// Captures in reports/screenshots/catalog-rows (light, dark, mobile).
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
    email: `catalog-rows-${randomUUID()}@scalengi.invalid`,
    displayName: "Camille Administratrice",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8218";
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
const captures = resolve("reports/screenshots/catalog-rows");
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
      name: "Direction commerciale",
      libraryKeys: [],
      levelLabels: ["Macro-processus", "Processus", "Sous-processus"],
      childrenTitle: "Étapes de {parent}",
    })
  ).id;
  const categories = {};
  for (const name of ["Vendre et livrer", "Produire", "Maintenance"])
    categories[name] = (
      await request(`/catalogs/${catalog}/categories`, "POST", { name })
    ).id;
  const ids = {};
  async function diagram(name, category, description = "", parent, title) {
    ids[name] = (
      await request(`/catalogs/${catalog}/processes`, "POST", {
        name,
        description,
        categoryId: category ? categories[category] : null,
        status: "active",
      })
    ).id;
    if (parent || title)
      await request(
        `/catalogs/${catalog}/processes/${ids[name]}/placement`,
        "PUT",
        { parentId: parent ? ids[parent] : null, childrenTitle: title ?? null },
      );
  }
  await diagram(
    "Vendre et livrer une chaudière",
    "Vendre et livrer",
    "De la demande client à la mise en service chez le client.",
  );
  await diagram(
    "Établir un devis",
    null,
    "Qualifier le besoin, chiffrer, valider la remise.",
    "Vendre et livrer une chaudière",
    "Les contrôles du devis",
  );
  await diagram(
    "Traiter la commande",
    null,
    "",
    "Vendre et livrer une chaudière",
  );
  await diagram(
    "Installer chez le client",
    null,
    "",
    "Vendre et livrer une chaudière",
  );
  await diagram("Vérifier le crédit client", null, "", "Établir un devis");
  await diagram(
    "Retour et réclamation",
    "Vendre et livrer",
    "Traitement d’un retour produit.",
  );
  await diagram(
    "Fournisseurs → client",
    "Vendre et livrer",
    "Vue d’ensemble SIPOC de la chaîne.",
  );
  await diagram("Contrat de maintenance", "Vendre et livrer");
  await diagram(
    "Fabriquer les brûleurs",
    "Produire",
    "Flux de l’atelier d’assemblage.",
  );
  await diagram(
    "Assembler le corps de chauffe",
    null,
    "",
    "Fabriquer les brûleurs",
  );
  await diagram(
    "Cycle du banc d’essai",
    null,
    "Séquence GRAFCET du banc.",
    "Fabriquer les brûleurs",
  );
  await diagram(
    "Applications de l’usine",
    "Produire",
    "Contexte C4 des applications.",
  );
  await diagram("Traiter une panne machine", "Maintenance");
  await diagram("Glossaire qualité", null);
  await app.listen({ host: "127.0.0.1", port: 8218 });
  browser = await chromium.launch({ headless: true });
  await mkdir(captures, { recursive: true });

  const page = await pageFor();
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  const rows = page.getByRole("region", { name: "Schémas par catégorie" });
  await rows.waitFor();
  // 1. One row per category, in their order, then the diagrams without category.
  await expect(rows.locator(".catalog-row > header h3")).toHaveText([
    "Vendre et livrer",
    "Produire",
    "Maintenance",
    "Sans catégorie",
  ]);
  // A row shows top diagrams only; its count includes the sub-diagrams.
  const sell = rows.locator(".catalog-row").first();
  await expect(
    sell.locator(".catalog-row-scroller > .process-card"),
  ).toHaveCount(4);
  await expect(sell.getByText("8 schémas", { exact: true })).toBeVisible();
  const macro = sell.getByRole("article", {
    name: "Vendre et livrer une chaudière",
  });
  // The level is the row's, never repeated on each card.
  await expect(macro.getByText("Macro-processus", { exact: true })).toHaveCount(
    0,
  );
  // Numbers stay hidden until the catalog asks for them.
  await expect(rows.locator(".process-number")).toHaveCount(0);

  // 2. The band of sub-diagrams uses the catalog title; a diagram's own title wins below.
  await macro
    .getByRole("button", {
      name: "Afficher les sous-schémas de Vendre et livrer une chaudière",
    })
    .click();
  const band = sell.getByRole("group", {
    name: "Étapes de Vendre et livrer une chaudière",
  });
  await expect(
    band.locator(":scope > .catalog-row-scroller > .process-card"),
  ).toHaveCount(3);
  const quote = band.getByRole("article", { name: "Établir un devis" });
  await expect(quote.getByText("Processus", { exact: true })).toBeVisible();
  await quote
    .getByRole("button", {
      name: "Afficher les sous-schémas de Établir un devis",
    })
    .click();
  const nested = band.getByRole("group", { name: "Les contrôles du devis" });
  await expect(
    nested.getByRole("article", { name: "Vérifier le crédit client" }),
  ).toBeVisible();
  await expect(
    nested.getByText("Sous-processus", { exact: true }),
  ).toBeVisible();

  // 3. A category filter shows that category only, every level flat with its parent.
  const categoryFilter = page.getByRole("combobox", { name: "Catégories" });
  await categoryFilter.selectOption({ label: "Produire (4)" });
  await expect(
    page.getByRole("region", { name: "Schémas par catégorie" }),
  ).toHaveCount(0);
  const flat = page.locator(".process-grid > .process-card");
  await expect(flat).toHaveCount(4);
  await expect(
    page
      .getByRole("article", { name: "Cycle du banc d’essai" })
      .getByText("dans Fabriquer les brûleurs", { exact: true }),
  ).toBeVisible();
  await categoryFilter.selectOption({ label: "Toutes les catégories" });
  await rows.waitFor();

  // 4. List mode, grouped by category with sub-diagrams indented; kept after a reload.
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/preferences") && r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  assert.equal(
    (await saved).status(),
    200,
    "the choice is saved in the account",
  );
  const table = page.getByRole("grid", {
    name: "Schémas du catalogue par catégorie",
  });
  await expect(
    table.getByRole("link", { name: "Vérifier le crédit client", exact: true }),
  ).toBeVisible();
  const indent = await table
    .getByRole("link", { name: "Vérifier le crédit client", exact: true })
    .evaluate((a) => getComputedStyle(a.parentElement).paddingInlineStart);
  assert.equal(indent, "44px", "a level-3 diagram is indented twice");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Liste", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Cartes", exact: true }).click();
  await rows.waitFor();

  // 5. Category order changes the order of the rows.
  await request(`/catalogs/${catalog}/category-order`, "PUT", {
    ids: [
      categories["Maintenance"],
      categories["Vendre et livrer"],
      categories["Produire"],
    ],
  });
  await page.reload();
  await expect(rows.locator(".catalog-row > header h3")).toHaveText([
    "Maintenance",
    "Vendre et livrer",
    "Produire",
    "Sans catégorie",
  ]);

  // 6. The record places a diagram under a parent; the row then shows it in the band.
  await page.goto(
    `${origin}/#modeling/${ids["Retour et réclamation"]}?mode=edit&organizationId=${organization}&returnTo=${encodeURIComponent(`#processes?catalogId=${catalog}`)}`,
  );
  const actions = page.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await actions
    .getByRole("button", { name: "Mode édition", exact: true })
    .click();
  await actions.getByRole("button", { name: "Fiche", exact: true }).click();
  const parent = page.getByRole("combobox", { name: /^Schéma parent/ });
  await parent.selectOption({ label: "Vendre et livrer une chaudière" });
  await expect(
    page.getByText("Niveau obtenu : Processus", { exact: false }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Enregistrer la place", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "Catégorie", exact: true }),
  ).toBeDisabled();
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await rows.waitFor();
  await expect(
    rows
      .getByRole("article", { name: "Vendre et livrer une chaudière" })
      .getByRole("button", { name: /^Afficher les sous-schémas/ }),
  ).toHaveText(/4 sous-schémas/);

  // 7. Catalog settings: names of the levels and title template of the bands.
  await page.goto(`${origin}/#settings/catalogs`);
  await page
    .getByRole("button", { name: /Direction commerciale/ })
    .first()
    .click();
  await page
    .getByRole("navigation", { name: "Réglages du catalogue" })
    .getByRole("button", { name: "Niveaux", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Nom du niveau 1", exact: true }),
  ).toHaveValue("Macro-processus");
  const template = page.getByRole("textbox", {
    name: /^Titre des sous-schémas/,
  });
  await expect(template).toHaveValue("Étapes de {parent}");
  await template.fill("Le détail de {parent}");
  // The macro preset is recognized; the APQC approach fills five levels and
  // turns the numbers on.
  await expect(
    page.getByRole("radio", { name: /^Macro \/ Processus \/ Sous-processus/ }),
  ).toBeChecked();
  const numbering = page.getByRole("checkbox", {
    name: /^Numéroter la hiérarchie/,
  });
  await expect(numbering).not.toBeChecked();
  await page
    .getByRole("radio", { name: /^Approche APQC \(5 niveaux\)/ })
    .check();
  await expect(
    page.getByRole("textbox", { name: "Nom du niveau 5", exact: true }),
  ).toHaveValue("Tâche");
  await expect(numbering).toBeChecked();
  await shot(page, "reglages-niveaux");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(async () => (await request(`/catalogs/${catalog}`)).catalog)
    .toMatchObject({
      childrenTitle: "Le détail de {parent}",
      levelLabels: [
        "Catégorie",
        "Groupe de processus",
        "Processus",
        "Activité",
        "Tâche",
      ],
      showNumbering: true,
    });
  // The settings stay on the Levels tab after the save.
  await expect(
    page.getByRole("radio", { name: /^Approche APQC \(5 niveaux\)/ }),
  ).toBeChecked();

  // 8. Numbers on the cards: top diagrams across the rows, then 2.1, 2.1.1...
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await rows.waitFor();
  const boiler = rows.getByRole("article", {
    name: "2.0 Vendre et livrer une chaudière",
  });
  await expect(boiler).toBeVisible();
  await expect(
    rows.getByRole("article", { name: "1.0 Traiter une panne machine" }),
  ).toBeVisible();
  // The level name stays on the row, not on the card.
  await expect(boiler.getByText("Catégorie", { exact: true })).toHaveCount(0);
  await shot(page, "rangees");
  await boiler
    .getByRole("button", { name: /^Afficher les sous-schémas/ })
    .click();
  const details = rows.getByRole("group", {
    name: "Le détail de Vendre et livrer une chaudière",
  });
  await expect(
    details.getByRole("article", { name: "2.1 Établir un devis" }),
  ).toBeVisible();
  await expect(
    details.getByRole("article", { name: "2.4 Retour et réclamation" }),
  ).toBeVisible();
  await details
    .getByRole("article", { name: "2.1 Établir un devis" })
    .getByRole("button", { name: /^Afficher les sous-schémas/ })
    .click();
  await expect(
    rows.getByRole("article", { name: "2.1.1 Vérifier le crédit client" }),
  ).toBeVisible();
  await shot(page, "bandes-depliees");

  // 9. Create a sub-diagram from the band: it opens under its parent, numbered.
  await details
    .getByRole("button", {
      name: "Créer un sous-schéma de Vendre et livrer une chaudière",
    })
    .first()
    .click();
  const creation = page.getByRole("region", { name: "Créer un sous-schéma" });
  await expect(
    creation.getByText(
      "Sous « Vendre et livrer une chaudière » · niveau obtenu : Groupe de processus",
    ),
  ).toBeVisible();
  await expect(
    creation.getByRole("combobox", { name: "Catégorie" }),
  ).toHaveCount(0);
  await creation
    .getByRole("textbox", { name: "Nom", exact: true })
    .fill("Planifier l’installation");
  await shot(page, "creer-sous-schema");
  await creation.getByRole("button", { name: /^Créer/ }).click();
  // The header shows the name alone; the full path is its tooltip.
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("2.5 Planifier l’installation");
  await expect(title).toHaveAttribute(
    "title",
    "Direction commerciale › 2.0 Vendre et livrer une chaudière › 2.5 Planifier l’installation",
  );
  ids["Planifier l’installation"] = page.url().match(/#modeling\/([^?]+)/)[1];
  await expect
    .poll(
      async () =>
        (await request(`/catalogs/${catalog}`)).processes.find(
          (p) => p.id === ids["Planifier l’installation"],
        )?.parentId,
    )
    .toBe(ids["Vendre et livrer une chaudière"]);

  // 10. The record of the parent lists the sub-processes and reorders them.
  await page.goto(
    `${origin}/#modeling/${ids["Vendre et livrer une chaudière"]}?mode=edit&organizationId=${organization}&returnTo=${encodeURIComponent(`#processes?catalogId=${catalog}`)}`,
  );
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "2.0 Vendre et livrer une chaudière",
  );
  await actions
    .getByRole("button", { name: "Mode édition", exact: true })
    .click();
  await actions.getByRole("button", { name: "Fiche", exact: true }).click();
  const children = page.getByRole("region", { name: "Sous-processus" });
  await expect(children.getByRole("listitem")).toHaveText([
    /^2\.1 Établir un devis/,
    /^2\.2 Traiter la commande/,
    /^2\.3 Installer chez le client/,
    /^2\.4 Retour et réclamation/,
    /^2\.5 Planifier l’installation/,
  ]);
  await children
    .getByRole("button", { name: "Monter Planifier l’installation" })
    .click();
  await expect(children.getByRole("listitem").nth(3)).toHaveText(
    /^2\.4 Planifier l’installation/,
  );
  await expect(
    children.getByRole("button", { name: "Créer un sous-schéma" }),
  ).toBeVisible();
  await shot(page, "fiche-sous-processus");
  await expect
    .poll(async () =>
      (await request(`/catalogs/${catalog}`)).processes
        .filter((p) => p.parentId === ids["Vendre et livrer une chaudière"])
        .sort((a, b) => a.position - b.position)
        .map((p) => p.name),
    )
    .toEqual([
      "Établir un devis",
      "Traiter la commande",
      "Installer chez le client",
      "Planifier l’installation",
      "Retour et réclamation",
    ]);

  // 11. The list is a numbered tree that folds and unfolds at once.
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  const tree = page.getByRole("grid", {
    name: "Schémas du catalogue par catégorie",
  });
  await expect(
    tree.getByRole("link", { name: "2.1.1 Vérifier le crédit client" }),
  ).toBeVisible();
  await expect(
    tree.getByRole("button", {
      name: "Créer un sous-schéma de Vérifier le crédit client",
    }),
  ).toHaveCount(1);
  // The page restores its last scroll offset until the person scrolls: scroll up.
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, -10000);
  await expect
    .poll(() => page.locator("main").evaluate((main) => main.scrollTop))
    .toBe(0);
  await tree.evaluate((grid) => grid.scrollIntoView({ block: "start" }));
  await page.mouse.move(0, 0);
  await shot(page, "liste");
  // "Open down to" replaces "Fold all / Unfold all" (APQC names since step 8).
  const openLevel = page.getByRole("group", { name: "Ouvrir jusqu’au" });
  await openLevel
    .getByRole("button", { name: "Catégorie", exact: true })
    .click();
  await expect(
    tree.getByRole("link", { name: /Vérifier le crédit client/ }),
  ).toHaveCount(0);
  await expect(
    tree.getByRole("link", { name: "2.0 Vendre et livrer une chaudière" }),
  ).toBeVisible();
  await openLevel.getByRole("button", { name: "Tout", exact: true }).click();
  await expect(
    tree.getByRole("link", {
      name: "2.1.1 Vérifier le crédit client",
      exact: true,
    }),
  ).toBeVisible();
  // A category filter keeps the numbers in the flat list.
  const produce = page.getByRole("combobox", { name: "Catégories" });
  await produce.selectOption(
    await produce
      .locator("option", { hasText: /^Produire/ })
      .getAttribute("value"),
  );
  await expect(
    page.getByRole("link", { name: "5.1 Assembler le corps de chauffe" }),
  ).toBeVisible();
  await shot(page, "filtre-categorie");
  await page.getByRole("button", { name: "Cartes", exact: true }).click();

  // 12. Dark theme and phone width.
  const dark = await pageFor({ colorScheme: "dark" });
  await request("/preferences", "PUT", { theme: "dark" });
  await dark.goto(`${origin}/#processes?catalogId=${catalog}`);
  await dark.getByRole("region", { name: "Schémas par catégorie" }).waitFor();
  await dark
    .getByRole("button", {
      name: "Afficher les sous-schémas de Vendre et livrer une chaudière",
    })
    .click();
  await dark
    .getByRole("heading", { name: "Vendre et livrer", exact: true })
    .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
  await shot(dark, "rangees-sombre");
  // The record of a parent in the dark theme: placement and sub-processes.
  await dark.goto(
    `${origin}/#modeling/${ids["Vendre et livrer une chaudière"]}?mode=edit&organizationId=${organization}&returnTo=${encodeURIComponent(`#processes?catalogId=${catalog}`)}`,
  );
  const darkActions = dark.getByRole("toolbar", {
    name: "Actions du schéma",
    exact: true,
  });
  await darkActions
    .getByRole("button", { name: "Mode édition", exact: true })
    .click();
  await darkActions.getByRole("button", { name: "Fiche", exact: true }).click();
  // A top diagram moves within its row from its own record: 2.0 becomes 3.0.
  await expect(
    dark.getByText("Rang 1 sur 3 parmi ses schémas frères", { exact: true }),
  ).toBeVisible();
  await dark
    .getByRole("button", {
      name: "Descendre Vendre et livrer une chaudière",
      exact: true,
    })
    .click();
  await expect(dark.getByRole("heading", { level: 1 })).toHaveText(
    "3.0 Vendre et livrer une chaudière",
  );
  await expect(
    dark
      .getByRole("region", { name: "Sous-processus" })
      .getByRole("listitem")
      .first(),
  ).toHaveText(/^3\.1 Établir un devis/);
  await dark
    .getByRole("region", { name: "Sous-processus" })
    .evaluate((region) => region.scrollIntoView({ block: "end" }));
  await shot(dark, "fiche-sombre");
  await request("/preferences", "PUT", { theme: "light" });
  const mobile = await pageFor({ viewport: { width: 390, height: 844 } });
  await mobile.goto(`${origin}/#processes?catalogId=${catalog}`);
  await mobile.getByRole("region", { name: "Schémas par catégorie" }).waitFor();
  const scrollWidth = await mobile.evaluate(
    () => document.documentElement.scrollWidth,
  );
  assert.ok(
    scrollWidth <= 390,
    `no page-wide horizontal scroll on a phone (${scrollWidth})`,
  );
  await mobile
    .getByRole("region", { name: "Schémas par catégorie" })
    .evaluate((region) => region.scrollIntoView({ block: "start" }));
  await shot(mobile, "rangees-mobile");
  // On a phone, the diagram header keeps the name on one line, at its usual height.
  await mobile.goto(
    `${origin}/#modeling/${ids["Vérifier le crédit client"]}?mode=edit&organizationId=${organization}&returnTo=${encodeURIComponent(`#processes?catalogId=${catalog}`)}`,
  );
  const mobileTitle = mobile.getByRole("heading", { level: 1 });
  await expect(mobileTitle).toHaveAttribute(
    "title",
    /› 3\.1 Établir un devis ›/,
  );
  const summary = await mobile
    .locator(".modeling-summary")
    .evaluate((bar) => bar.getBoundingClientRect().height);
  assert.ok(summary <= 48, `header on one line (${summary}px)`);
  await shot(mobile, "titre-mobile");
  console.log("and 92 recipe passed");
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
