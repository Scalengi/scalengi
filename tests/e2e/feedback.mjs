import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
import {
  addNode,
  createRegistryFromLibraries,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
assert(
  process.env.TEST_DATABASE_URL && process.env.TEST_ADMIN_DATABASE_URL,
  "Disposable database required",
);
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = ["Gestionnaire feedbacks", "Lecteur terrain"].map(
  (displayName) => ({
    user: {
      id: randomUUID(),
      email: `feedback-${randomUUID()}@scalengi.invalid`,
      displayName,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
);
const origin = "http://127.0.0.1:8204";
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
        const actor = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!actor) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return actor;
      },
    },
  },
);
let organization, browser;
async function response(path, method = "GET", payload, user = users[0]) {
  return app.inject({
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
}
async function request(path, method = "GET", payload, user = users[0]) {
  const r = await response(path, method, payload, user);
  assert.equal(r.statusCode, 200, `${path}: ${r.body}`);
  return r.json();
}
try {
  await database.ready();
  for (const u of users) await request("/workspace", "GET", undefined, u);
  organization = (
    await request("/organizations", "POST", {
      name: "Recette feedbacks",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
    roleIds: [],
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Terrain",
      description: "",
      icon: "Folder",
      libraryKeys: ["diagram"],
    })
  ).id;
  let document = {
    schemaVersion: 1,
    id: randomUUID(),
    title: "Traitement des demandes",
    nodes: [],
    edges: [],
  };
  document = addNode(
    document,
    createRegistryFromLibraries(bundledLibraries),
    "core:activity",
    { x: 100, y: 100 },
    "Réception",
  );
  const node = document.nodes[0].id;
  const processId = (
    await request(`/catalogs/${catalog}/processes/import`, "POST", {
      requestId: randomUUID(),
      name: "Traitement des demandes",
      document,
    })
  ).id;
  await request(`/processes/${processId}/permissions`, "POST", {
    userId: users[1].user.id,
    roleId: null,
    permission: "view",
  });
  // Readers comment on the published diagram, never on the draft work.
  {
    const heads = await request(`/processes/${processId}/versions`),
      ctx = await request(`/processes/${processId}/context`),
      snapshot = await request(`/processes/${processId}/document`);
    const version = (
      await request(`/processes/${processId}/versions`, "POST", {
        requestId: randomUUID(),
        responsibilityRevision: heads.responsibilityRevision,
        linkRevision: heads.linkRevision,
        processVersion: ctx.process.version,
        documentRevision: snapshot.revision,
      })
    ).id;
    const detail = await request(`/processes/${processId}/versions/${version}`);
    await request(
      `/processes/${processId}/versions/${version}/transitions`,
      "POST",
      {
        action: "publish",
        stateVersion: detail.version.stateVersion,
        reason: "",
      },
    );
  }
  await app.listen({ host: "127.0.0.1", port: 8204 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: users[1].user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && /content security policy/i.test(m.text()))
      errors.push(m.text());
  });
  // One comment tool, then a bubble where the element was clicked.
  await page.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await page.getByRole("button", { name: "Commenter", exact: true }).click();
  await page.locator(".react-flow__node").first().click({ force: true });
  const bubble = page.getByRole("dialog", {
    name: "Commentaire sur Réception",
    exact: true,
  });
  await expect(bubble).toBeVisible();
  const composer = bubble.getByRole("textbox", {
    name: "Écrivez un commentaire…",
    exact: true,
  });
  await expect(composer).toBeFocused();
  await composer.fill(
    "Le traitement des demandes mérite un accès plus rapide.",
  );
  // A failed write keeps both the text and its idempotency identity available for retry.
  await page.route("**/api/v1/feedbacks", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "UNAVAILABLE" }),
        })
      : route.continue(),
  );
  await bubble
    .getByRole("button", { name: "Envoyer le feedback", exact: true })
    .click();
  await expect(bubble.getByRole("alert")).toBeVisible();
  await expect(composer).toHaveValue(
    "Le traitement des demandes mérite un accès plus rapide.",
  );
  await page.unroute("**/api/v1/feedbacks");
  await bubble
    .getByRole("button", { name: "Envoyer le feedback", exact: true })
    .click();
  await expect(
    bubble.getByText("Commentaire publié.", { exact: true }),
  ).toBeVisible();
  // Business badges, the feedback count among them, are folded by default.
  await page
    .getByRole("button", { name: "Afficher les badges métier", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "1 feedback", exact: true }),
  ).toBeVisible();
  await mkdir(resolve("reports/screenshots/feedback-1"), { recursive: true });
  await page.screenshot({
    path: resolve("reports/screenshots/feedback-1", "comment-bubble.png"),
    animations: "disabled",
  });
  await bubble
    .getByRole("button", { name: "Voir la discussion", exact: true })
    .click();
  const panel = page.getByRole("complementary", {
    name: "Feedbacks de l’élément",
  });
  await expect(
    panel.getByRole("heading", { name: "Réception", exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByText("Le traitement des demandes mérite un accès plus rapide.", {
      exact: true,
    }),
  ).toBeVisible();
  await panel
    .getByRole("textbox", { name: "Votre réponse…", exact: true })
    .fill("Je confirme ce besoin sur le terrain.");
  await panel
    .getByRole("button", { name: "Envoyer le feedback", exact: true })
    .click();
  await expect(
    panel.getByText("Je confirme ce besoin sur le terrain.", { exact: true }),
  ).toBeVisible();
  await panel
    .getByRole("button", { name: "Vote positif", exact: true })
    .click();
  await expect(
    panel.getByRole("button", { name: "Vote positif", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    panel.getByRole("combobox", { name: "Statut du feedback" }),
  ).toHaveCount(0);
  const records = await request(`/feedbacks?processId=${processId}`);
  const feedbackId = records.items[0].id;
  assert.equal(records.items[0].replyCount, 1);
  const captures = resolve("reports/screenshots/feedback-2");
  await mkdir(captures, { recursive: true });
  await page.screenshot({
    path: resolve(captures, "element-feedback-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.goto(`${origin}/#feedbacks`);
  await expect(
    page.getByRole("heading", { name: "Remontées terrain", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button")
    .filter({ hasText: "Le traitement des demandes mérite" })
    .click();
  await expect(
    page.getByRole("region", { name: "Discussion du feedback" }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "feedback-list-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("link", { name: "Analyser les verbatims", exact: true })
    .click();
  await expect(page.getByText("Non renseigné", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Ouvrir le feedback", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("region", { name: "Discussion du feedback" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Fermer la discussion", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Périmètre et sauvegarde", exact: true })
    .first()
    .click();
  await page
    .getByLabel("Nom de l’analyse", { exact: true })
    .fill("Retours du terrain");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(async () => {
      const r = await request("/feedback-reports", "GET", undefined, users[1]);
      return r.reports.length;
    })
    .toBe(1);
  await page
    .getByRole("button", { name: "Fermer les filtres", exact: true })
    .click();
  await page.screenshot({
    path: resolve(captures, "verbatims-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await request(
    "/preferences",
    "PUT",
    { theme: "dark", density: "comfortable" },
    users[1],
  );
  await page.reload();
  await expect(page.getByText("Non renseigné", { exact: true })).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "verbatims-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "verbatims-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  // Direct feedback deep link restores its target even in read-only mode.
  await page.goto(
    `${origin}/#modeling/${processId}?mode=edit&feedbackId=${feedbackId}&elementId=${node}`,
  );
  await expect(
    page.getByRole("region", { name: "Discussion du feedback" }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "element-feedback-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  // Revalidation drops visible sensitive text after a grant is revoked.
  const grants = await request(`/processes/${processId}/permissions`);
  const grant = grants.permissions.find((g) => g.userId === users[1].user.id);
  await request(`/processes/${processId}/permissions/${grant.id}`, "DELETE");
  await expect(
    page.getByText("Le traitement des demandes mérite un accès plus rapide.", {
      exact: true,
    }),
  ).toHaveCount(0, { timeout: 12000 });
  assert.deepEqual(errors, []);
  console.log(
    "Feedback browser passed: reader contribution, contextual composer, failed-send preservation/retry, nested response, votes, rights, table/detail, canonical citations, saved Feedback source, light/dark/mobile, deep link and revocation.",
  );
} finally {
  if (browser) await browser.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "saved_reports",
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
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
}
