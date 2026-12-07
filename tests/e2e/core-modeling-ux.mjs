import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";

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
const actor = {
  user: {
    id: randomUUID(),
    email: `ux-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette fluidité",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const reader = {
  user: {
    id: randomUUID(),
    email: `ux-reader-${randomUUID()}@scalengi.invalid`,
    displayName: "Lecteur fluidité",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8202";
const identity = {
  async ready() {},
  async session(cookie) {
    const session = [actor, reader].find(
      (item) => cookie === `scalengi_session=${item.user.id}`,
    );
    if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return session;
  },
  async relay() {
    throw new Error("Test-only identity");
  },
};
const app = await createApp(
  {
    WEB_ROOT: resolve(process.env.SCALENGI_BROWSER_WEB_ROOT ?? "apps/web/dist"),
  },
  { database, origin, identity },
);
const captures = resolve("reports/screenshots/core-modeling-ux");
let organization, browser;
async function request(path, method = "GET", payload, session = actor) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${session.user.id}`,
      origin,
      "x-csrf-token": session.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
try {
  await database.ready();
  await request("/workspace");
  await request("/workspace", "GET", undefined, reader);
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier de recette UI",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: reader.user.email,
    role: "member",
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Relation client",
      libraryKeys: ["diagram"],
    })
  ).id;
  await request("/catalogs", "POST", {
    name: "Organisation",
    libraryKeys: ["diagram"],
  });
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: reader.user.id,
    permission: "view",
  });
  const category = (
    await request(`/catalogs/${catalog}/categories`, "POST", {
      name: "Demandes clients",
    })
  ).id;
  const ids = [];
  for (let index = 1; index <= 30; index++)
    ids.push(
      (
        await request(`/catalogs/${catalog}/processes`, "POST", {
          name: `Traitement ${String(index).padStart(2, "0")}`,
          description: "Du premier contact à la réponse au client.",
          categoryId: category,
          status: "draft",
        })
      ).id,
    );
  await app.listen({ host: "127.0.0.1", port: 8202 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: actor.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(captures, { recursive: true });

  // A real editor round trip must retain every filter, the second server page and scroll.
  // Catalog cards are shorter: a lower window keeps the second page scrollable.
  await page.setViewportSize({ width: 1366, height: 420 });
  await page.goto(`${origin}/#processes?catalogId=${catalog}`);
  const search = page.getByRole("searchbox", {
    name: "Rechercher un schéma",
    exact: true,
  });
  await search.fill("Traitement");
  await expect
    .poll(() => new URL(page.url()).hash)
    .toContain("search=Traitement");
  await page
    .getByRole("combobox", { name: "Statut", exact: true })
    .selectOption("draft");
  await page
    .getByRole("combobox", { name: "Catégories", exact: true })
    .selectOption(category);
  await page.getByRole("button", { name: "Mes schémas", exact: true }).click();
  await expect(page.locator(".process-card")).toHaveCount(24);
  await page
    .getByRole("button", { name: "Page suivante", exact: true })
    .click();
  await expect(page.locator(".process-card")).toHaveCount(6);
  const link = page.getByRole("link", { name: /^Ouvrir le schéma / }).last();
  const hash = new URL(page.url()).hash;
  const processId = new URL(await link.getAttribute("href"), origin).hash.match(
    /^#modeling\/([^?]+)/,
  )[1];
  await link.scrollIntoViewIfNeeded();
  const scrollTop = await page
    .locator("main")
    .evaluate((element) => element.scrollTop);
  assert(scrollTop > 0, "Round trip must exercise a scrolled list");
  await page.screenshot({
    path: resolve(captures, "processus-desktop.png"),
    fullPage: true,
  });
  await link.click();
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByRole("link", { name: "Retour aux schémas", exact: true })
    .click();
  await expect(search).toHaveValue("Traitement");
  await expect(
    page.getByRole("combobox", { name: "Statut", exact: true }),
  ).toHaveValue("draft");
  await expect(
    page.getByRole("combobox", { name: "Catégories", exact: true }),
  ).toHaveValue(category);
  await expect(
    page.getByRole("button", { name: "Mes schémas", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".process-card")).toHaveCount(6);
  assert.equal(new URL(page.url()).hash, hash);
  await expect
    .poll(() => page.locator("main").evaluate((element) => element.scrollTop))
    .toBe(scrollTop);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page
    .getByRole("button", { name: "Effacer les filtres", exact: true })
    .click();
  await expect(search).toHaveValue("");
  await expect(
    page
      .getByRole("region", { name: "Demandes clients", exact: true })
      .locator(".process-card"),
  ).toHaveCount(30);
  assert.equal(new URL(page.url()).hash, `#processes?catalogId=${catalog}`);

  // Two connected native elements allow selecting a different target while a process draft exists.
  const initial = await request(`/processes/${processId}/document`);
  const registry = createRegistryFromLibraries(bundledLibraries);
  let document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 100, y: 100 },
    "Recevoir la demande",
  );
  document = addNode(document, registry, "core:event", { x: 430, y: 115 }, "");
  document = {
    ...document,
    edges: [
      {
        id: randomUUID(),
        sourceNodeId: document.nodes[0].id,
        targetNodeId: document.nodes[1].id,
        kind: "flow",
        label: "",
        properties: {},
      },
    ],
  };
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const sessionId = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${processId}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId,
    locks: live.locks
      .filter((lock) => lock.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${processId}/document/live/${sessionId}`, "DELETE");
  await page.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  const tools = page.getByRole("toolbar", {
    name: "Outils de l’éditeur",
    exact: true,
  });
  const fit = tools.getByRole("button", {
    name: "Ajuster le diagramme",
    exact: true,
  });
  await fit.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Ajuster le diagramme");
  await fit.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const fiche = page.getByRole("button", { name: "Fiche", exact: true });
  await fiche.click();
  const name = page.getByRole("textbox", {
    name: "Nom du schéma",
    exact: true,
  });
  const savedName = await name.inputValue();
  await name.fill("Brouillon à reprendre");
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Recevoir la demande" })
    .click();
  // No technical counters nor generic "Liens Scalengi" wrapper in the properties.
  await expect(
    page.getByRole("heading", { name: "Schémas liés" }),
  ).toBeVisible();
  await expect(
    page.getByText(/connexions? · \d+ éléments? contenus?/),
  ).toHaveCount(0);
  await expect(page.getByText("Liens Scalengi", { exact: true })).toHaveCount(
    0,
  );
  await fiche.click();
  await expect(name).toHaveValue("Brouillon à reprendre");
  await page.screenshot({
    path: resolve(captures, "modeling-brouillon.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page
    .getByRole("link", { name: "Retour aux schémas", exact: true })
    .click();
  await page
    .getByRole("link", { name: `Ouvrir le schéma ${savedName}`, exact: true })
    .click();
  // Opened from the catalog, the diagram is read first; its record is an editing action.
  await page
    .getByRole("button", { name: "Mode édition", exact: true })
    .first()
    .click();
  await fiche.click();
  await expect(name).toHaveValue("Brouillon à reprendre");
  assert.equal(
    (await request(`/processes/${processId}/context`)).process.name,
    savedName,
    "A local draft never writes server metadata",
  );
  const before = (await request(`/processes/${processId}/context`)).process;
  await request(`/catalogs/${catalog}/processes/${processId}`, "PUT", {
    version: before.version,
    name: savedName,
    description: "Modification concurrente",
    status: before.status,
    categoryId: before.categoryId,
  });
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("modifié");
  await expect(name).toHaveValue("Brouillon à reprendre");
  assert.equal(
    (await request(`/processes/${processId}/context`)).process.name,
    savedName,
  );
  await page.getByRole("button", { name: "Annuler", exact: true }).click();
  await fiche.click();
  await expect(name).toHaveValue(savedName);
  await page.getByRole("button", { name: "Annuler", exact: true }).click();
  await page.goto(
    `${origin}/#modeling/${ids.find((id) => id !== processId)}?mode=edit`,
  );
  await fiche.click();
  await expect(name).not.toHaveValue("Brouillon à reprendre");
  await page.getByRole("button", { name: "Annuler", exact: true }).click();

  await page.goto(`${origin}/#processes`);
  await page
    .getByRole("button", { name: "Créer un schéma", exact: true })
    .click();
  // The creation is shown in place of the list, never in a dialog.
  const choose = page.getByRole("region", {
    name: "Créer un schéma",
    exact: true,
  });
  await choose.getByLabel("Catalogue", { exact: true }).selectOption(catalog);
  await choose
    .getByLabel("Nom", { exact: true })
    .fill("Nouveau parcours client");
  await page
    .getByRole("button", { name: "Créer et ouvrir le schéma", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Nouveau parcours client", exact: true }),
  ).toBeVisible();
  await page.locator(".sd-workbench").waitFor();
  await page
    .getByRole("link", { name: "Retour aux schémas", exact: true })
    .click();
  await expect(
    page.getByRole("link", {
      name: "Ouvrir le schéma Nouveau parcours client",
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    path: resolve(captures, "processus-dark.png"),
    fullPage: true,
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page
        .locator(".sidebar")
        .evaluate((element) => element.getBoundingClientRect().width),
    )
    .toBe(56);
  await expect
    .poll(() =>
      page
        .locator("main")
        .evaluate((element) => element.getBoundingClientRect().width),
    )
    .toBe(334);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "processus-mobile.png"),
    fullPage: true,
  });
  await page
    .getByRole("link", {
      name: "Ouvrir le schéma Nouveau parcours client",
      exact: true,
    })
    .click();
  await page.locator(".sd-workbench").waitFor();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page
    .getByRole("button", { name: "Ajuster le diagramme", exact: true })
    .first()
    .hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  const bounds = await page.getByRole("tooltip").boundingBox();
  assert(
    bounds.x >= 0 && bounds.x + bounds.width <= 390,
    "Mobile tooltip stays inside the viewport",
  );
  await page.screenshot({
    path: resolve(captures, "modeling-mobile.png"),
    fullPage: true,
  });
  const readerContext = await browser.newContext();
  await readerContext.addCookies([
    {
      name: "scalengi_session",
      value: reader.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const readPage = await readerContext.newPage();
  await readPage.goto(`${origin}/#processes`);
  // A reader reaches the shared catalog but never sees drafts.
  await expect(
    readPage.getByRole("button", {
      name: "Catalogue Relation client",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    readPage.getByRole("button", { name: "Brouillons : 0", exact: true }),
  ).toBeVisible();
  await expect(readPage.locator(".process-card")).toHaveCount(0);
  await expect(
    readPage.getByRole("button", { name: "Créer un schéma", exact: true }),
  ).toHaveCount(0);
  await expect(
    readPage.getByRole("button", { name: "Importer", exact: true }),
  ).toHaveCount(0);
  await readerContext.close();
  assert.deepEqual(errors, [], "No browser JS errors");
  console.log(
    "Core/Modeling UX passed: search, filters/page/scroll, direct opening, global creation, reader restrictions, retained drafts, optimistic conflicts, readable relations, keyboard tooltips and light/dark/mobile captures.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "favorites",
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
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [organization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    [actor.user.id, reader.user.id],
  ]);
  await admin.end();
}
