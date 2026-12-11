import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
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
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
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
    email: `paths-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette parcours",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8194";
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
try {
  await database.ready();
  await request("/workspace");
  organization = (
    await request("/organizations", "POST", {
      metamodel: "empty",
      name: "Recette parcours processus",
    })
  ).id;
  const catalog = (await request("/catalogs", "POST", { name: "Fabrication" }))
    .id;
  const id = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une commande",
      description: "Version publiée de démonstration.",
    })
  ).id;
  const target = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Préparer la commande",
    })
  ).id;
  const initial = await request(`/processes/${id}/document`);
  let doc = initial.document;
  for (const [x, label] of [
    [0, "Recevoir"],
    [220, "Préparer"],
    [440, "Livrer"],
  ])
    doc = addNode(doc, registry, "core:activity", { x, y: 100 }, label);
  const seed = (
    await request(`/processes/${id}/document/live/sessions`, "POST", {})
  ).sessionId;
  const transaction = createTransaction(initial.document, doc, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const leases = await request(
    `/processes/${id}/document/live/${seed}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${id}/document/transactions`, "POST", {
    transaction,
    sessionId: seed,
    locks: leases.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${id}/document/live/${seed}`, "DELETE");
  await request(
    `/processes/${id}/document/elements/${doc.nodes[0].id}/responsibilities`,
    "PUT",
    {
      revision: 0,
      assignments: [
        { type: "executor", subjectType: "user", subjectId: actor.user.id },
      ],
    },
  );
  await request(
    `/processes/${id}/document/elements/${doc.nodes[1].id}/links`,
    "PUT",
    { revision: 0, links: [{ targetType: "process", targetId: target }] },
  );
  await app.listen({ host: "127.0.0.1", port: 8194 });
  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  await ctx.addCookies([
    {
      name: "scalengi_session",
      value: actor.user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await ctx.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sourceUrl = `${origin}/#modeling/${id}?mode=edit`;
  await page.goto(sourceUrl);
  // Business badges are folded by default.
  await page
    .getByRole("button", { name: "Afficher les badges métier", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", {
      name: "Sous-processus : Préparer la commande",
      exact: true,
    })
    .waitFor();
  await page
    .getByRole("button", {
      name: "Responsable : Recette parcours",
      exact: true,
    })
    .click();
  await page
    .getByRole("complementary", {
      name: "Responsabilités de Recevoir",
      exact: true,
    })
    .waitFor();
  assert.equal((await request(`/processes/${id}/document`)).revision, 1);
  await mkdir("reports/screenshots", { recursive: true });
  await page.screenshot({
    path: "reports/screenshots/process-paths-badges-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    path: "reports/screenshots/process-paths-badges-dark.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page
    .getByRole("button", {
      name: "Sous-processus : Préparer la commande",
      exact: true,
    })
    .click();
  await page
    .getByRole("heading", { name: "Préparer la commande", exact: true })
    .waitFor();
  // The circuit is the catalogue's, set in its settings.
  const circuit = await request(`/processes/${id}/context`);
  await request(`/catalogs/${circuit.process.catalogId}/validation`, "PUT", {
    revision: 0,
    defaultWorkflowId: "00000000-0000-4000-8000-0000000000a1",
    workflows: [
      {
        id: "00000000-0000-4000-8000-0000000000a1",
        name: "Circuit",
        steps: [
          {
            name: "Revue métier",
            validators: [{ subjectType: "user", subjectId: actor.user.id }],
          },
        ],
        authorCanValidate: true,
        multiStepValidator: true,
      },
    ],
    categories: [],
  });
  // Versions sit in the reading bar.
  await page.goto(`${origin}/#modeling/${id}?mode=view`);
  await page
    .getByRole("button", { name: "Validation du schéma", exact: true })
    .click();
  const chain = page.getByRole("list", {
    name: "Circuit de validation",
    exact: true,
  });
  await expect(chain.getByRole("listitem").first()).toContainText(
    "Revue métier",
  );
  await page
    .getByRole("button", { name: "Soumettre à validation", exact: true })
    .click();
  await expect(chain.locator("li[aria-current=step]")).toContainText(
    "Revue métier",
  );
  await page.screenshot({
    path: "reports/screenshots/process-paths-validation.png",
    fullPage: true,
    animations: "disabled",
  });
  const reviewButton = page.getByRole("button", {
    name: "Examiner la proposition",
    exact: true,
  });
  await reviewButton.click();
  await page
    .getByRole("complementary", { name: "Changements" })
    .getByRole("button", { name: "Valider la version", exact: true })
    .click();
  await expect(reviewButton).toHaveCount(0);
  await page.goto(sourceUrl);
  await page.getByRole("button", { name: "Partager", exact: true }).click();
  await page.getByRole("tab", { name: "Lien public", exact: true }).click();
  await page
    .getByRole("button", { name: "Créer un lien public", exact: true })
    .click();
  const link = await page
    .getByLabel("Nouveau lien public", { exact: true })
    .inputValue();
  assert(link.includes("#shared/"));
  await page.screenshot({
    path: "reports/screenshots/process-paths-sharing.png",
    fullPage: true,
    animations: "disabled",
  });
  const anonymous = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: "fr-FR",
    }),
    publicPage = await anonymous.newPage();
  const privateRequests = [];
  publicPage.on("request", (r) => {
    if (
      r.url().includes("/api/v1/workspace") ||
      r.url().includes("/responsibilities") ||
      r.url().includes("/links") ||
      r.url().includes("/telemetry") ||
      r.url().includes("/variables")
    )
      privateRequests.push(r.url());
  });
  await publicPage.goto(link);
  await publicPage
    .getByRole("heading", { name: "Traiter une commande", exact: true })
    .waitFor();
  await publicPage.locator(".react-flow__node").first().waitFor();
  assert.equal(await publicPage.locator(".canvas-business-badge").count(), 0);
  assert.equal(await publicPage.locator(".canvas-variable-value").count(), 0);
  assert.deepEqual(privateRequests, []);
  await publicPage.screenshot({
    path: "reports/screenshots/process-paths-public.png",
    fullPage: true,
    animations: "disabled",
  });
  await publicPage.setViewportSize({ width: 390, height: 844 });
  await publicPage.reload();
  await publicPage.locator(".react-flow__node").first().waitFor();
  await publicPage.screenshot({
    path: "reports/screenshots/process-paths-public-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  assert.equal(
    await publicPage.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page
    .getByRole("button", { name: "Révoquer le lien", exact: true })
    .click();
  // The open share checks its link once a minute, and when its tab comes back
  // into view: simulate the return instead of waiting.
  await publicPage.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await publicPage
    .getByText("Ce lien public est indisponible, expiré ou révoqué.", {
      exact: true,
    })
    .waitFor();
  assert.equal(await publicPage.locator(".react-flow__node").count(), 0);
  await anonymous.close();
  assert.deepEqual(errors, []);
  assert.equal((await request(`/processes/${id}/document`)).revision, 1);
  console.log(
    "Process paths browser passed: RACI badges, authorized sub-process navigation without commit, circuit configuration/review/publication, opaque public link, anonymous private-free readonly canvas, desktop/dark/mobile, revocation clearing document.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "process_public_shares",
      "process_review_decisions",
      "process_reviews",
      "category_validation",
      "catalog_validation",
      "validation_workflows",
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
