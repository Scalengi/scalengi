// Recipe: external links of an element, typed in edit mode, then opened in a new tab from
// the canvas badge in reading mode and from the side card of the presentation.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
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
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
const registry = createRegistryFromLibraries(bundledLibraries);
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable PostgreSQL required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const actor = {
  user: {
    id: randomUUID(),
    email: `external-links-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette Liens",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8197";
const identity = {
  async ready() {},
  async session(cookie) {
    if (cookie !== `scalengi_session=${actor.user.id}`)
      throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return actor;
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
const shots = "reports/screenshots/external-links";
let organization, browser;
async function request(path, method = "GET", payload) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${actor.user.id}`,
      origin,
      "x-csrf-token": actor.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
/** Writes a document through a short-lived live session, like the editor does. */
async function seed(processId, build) {
  const initial = await request(`/processes/${processId}/document`);
  const document = build(initial.document);
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: initial.revision,
  });
  const session = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${processId}/document/live/${session}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId: session,
    locks: live.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${processId}/document/live/${session}`, "DELETE");
  return document;
}
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette liens externes",
    })
  ).id;
  const catalog = (await request("/catalogs", "POST", { name: "Parcours" })).id;
  const process_ = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traitement des commandes",
    })
  ).id;
  const document_ = await seed(process_, (document) => {
    for (const [x, label] of [
      [0, "Réception"],
      [420, "Préparation"],
    ])
      document = addNode(
        document,
        registry,
        "core:activity",
        { x, y: 120 },
        label,
      );
    return document;
  });
  const preparation = document_.nodes[1].id;
  await app.listen({ host: "127.0.0.1", port: 8197 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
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
  // The linked page is fictitious: answered here, never fetched.
  await context.route("https://docs.example.org/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Mode opératoire</h1>",
    }),
  );
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await mkdir(shots, { recursive: true });
  const shot = async (name) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await page.screenshot({
        path: `${shots}/${name}${theme === "dark" ? "-sombre" : ""}.png`,
        animations: "disabled",
      });
    }
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
    });
  };

  // 1. Typing a link: a refused address says so, a correct one is saved at once.
  await page.goto(`${origin}/#modeling/${process_}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Préparation" })
    .click();
  await page
    .getByRole("button", { name: "Ajouter un lien externe", exact: true })
    .click();
  const address = page.getByLabel("Adresse (URL)", { exact: true });
  const save = page.getByRole("button", { name: "Enregistrer", exact: true });
  await address.fill("javascript:alert(1)");
  await save.click();
  await page
    .getByRole("alert")
    .getByText(/Saisissez une adresse/)
    .waitFor();
  await shot("saisie");
  await address.fill("https://docs.example.org/mode-operatoire");
  await page
    .getByLabel("Texte affiché (facultatif)", { exact: true })
    .fill("Mode opératoire");
  await save.click();
  const named = (label) =>
    page.getByRole("link", {
      name: `Lien externe ${label}, dans un nouvel onglet`,
      exact: true,
    });
  await named("Mode opératoire").waitFor();
  // Correcting it keeps the link's place; a second one, without a text, takes the site's name.
  await named("Mode opératoire").hover();
  await page
    .getByRole("button", {
      name: "Modifier le lien Mode opératoire",
      exact: true,
    })
    .click();
  await page
    .getByLabel("Texte affiché (facultatif)", { exact: true })
    .fill("Mode opératoire de préparation");
  await save.click();
  await named("Mode opératoire de préparation").waitFor();
  await page
    .getByRole("button", { name: "Ajouter un lien externe", exact: true })
    .click();
  await address.fill("https://docs.example.org/formulaire");
  await save.click();
  await named("docs.example.org").waitFor();
  const { links } = await request(
    `/processes/${process_}/document/elements/${preparation}/links`,
  );
  assert.deepEqual(links.map(({ label, url }) => `${label} ${url}`).sort(), [
    "Mode opératoire de préparation https://docs.example.org/mode-operatoire",
    "docs.example.org https://docs.example.org/formulaire",
  ]);
  await shot("edition");

  // 2. Reading: the badge shows the list, a click opens the page in a new tab.
  await page.goto(`${origin}/#modeling/${process_}`);
  await page
    .getByRole("button", { name: "Afficher les badges métier", exact: true })
    .click();
  const badge = page.locator(".canvas-business-badge.badge-external");
  await badge.waitFor();
  assert.equal((await badge.innerText()).trim(), "2");
  await badge.click();
  const link = named("Mode opératoire de préparation");
  await link.waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Ajouter un lien externe", exact: true })
      .count(),
    0,
    "reading offers no change",
  );
  await shot("lecture");
  const [opened] = await Promise.all([
    context.waitForEvent("page"),
    link.click(),
  ]);
  await opened.waitForLoadState();
  assert.equal(opened.url(), "https://docs.example.org/mode-operatoire");
  assert.equal(
    await opened.evaluate(() => window.opener),
    null,
    "the opened page has no hold on Scalengi",
  );
  assert.equal(await opened.evaluate(() => document.referrer), "");
  await opened.close();
  assert(page.url().includes(process_), "the diagram stays open");

  // 3. Presentation: the same links in the relations card.
  await page
    .getByRole("button", { name: /^(Présenter|Présentation)/ })
    .first()
    .click();
  const aside = page.locator(".presentation-aside-relations");
  await aside.getByText("Mode opératoire de préparation").waitFor();
  const card = aside.locator(
    'a[href="https://docs.example.org/mode-operatoire"]',
  );
  assert.equal(await card.getAttribute("target"), "_blank");
  assert.equal(await card.getAttribute("rel"), "noopener noreferrer");
  await shot("presentation");
  assert.deepEqual(errors, []);
  console.log("External links recipe passed");
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "process_version_restores",
      "modeling_process_links",
      "modeling_link_heads",
      "modeling_responsibilities",
      "modeling_responsibility_heads",
      "process_version_events",
      "process_versions",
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
  await admin.query("DELETE FROM accounts WHERE id=$1", [actor.user.id]);
  await admin.end();
}
