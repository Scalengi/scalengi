import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
const requireService = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
);
const pg = requireService("pg");
import {
  addNode,
  createRegistryFromLibraries,
  createTransaction,
  transactionElementIds,
  bundledLibraries,
} from "../../services/core-api/tests/support/presentation.ts";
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
    email: `p1-${randomUUID()}@scalengi.invalid`,
    displayName: "Recette P1",
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
};
const origin = "http://127.0.0.1:8193";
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
      name: "Recette isolée P1",
    })
  ).id;
  const catalog = (await request("/catalogs", "POST", { name: "Parcours P1" }))
    .id;
  const processId = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Parcours de restauration",
    })
  ).id;
  const target = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Processus cible P1",
    })
  ).id;
  const initial = await request(`/processes/${processId}/document`);
  let document = initial.document;
  for (const [x, label] of [
    [0, "Début P1"],
    [1000, "Branche A"],
    [2000, "Branche B"],
  ])
    document = addNode(
      document,
      registry,
      "core:activity",
      { x, y: 100 },
      label,
    );
  const [a, b, c] = document.nodes.map((n) => n.id);
  document = {
    ...document,
    edges: [
      [a, b],
      [a, c],
    ].map(([sourceNodeId, targetNodeId], i) => ({
      id: `p1-edge-${i}`,
      sourceNodeId,
      targetNodeId,
      kind: "flow",
      label: "",
      properties: {},
    })),
  };
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const seedSession = (
    await request(`/processes/${processId}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${processId}/document/live/${seedSession}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${processId}/document/transactions`, "POST", {
    transaction,
    sessionId: seedSession,
    locks: live.locks
      .filter((l) => l.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(
    `/processes/${processId}/document/live/${seedSession}`,
    "DELETE",
  );
  await app.listen({ host: "127.0.0.1", port: 8193 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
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
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${origin}/#modeling/${processId}?mode=edit`);
  await page
    .getByLabel("Collaboration", { exact: true })
    .getByText("1 participant connecté", { exact: true })
    .waitFor();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Début P1" })
    .click();
  await page
    .getByRole("button", { name: "Lier un schéma", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Choisir un schéma", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Rechercher une cible", exact: true })
    .fill("Processus cible P1");
  await page
    .getByRole("option", { name: "Processus cible P1", exact: true })
    .click();
  await page
    .getByRole("link", { name: "Schéma Processus cible P1", exact: false })
    .waitFor();
  assert.equal(
    (await request(`/processes/${processId}/document/elements/${a}/links`))
      .links[0].targetId,
    target,
  );
  await mkdir("reports/screenshots", { recursive: true });
  await page.screenshot({
    path: "reports/screenshots/modeling-business-links.png",
    fullPage: true,
    animations: "disabled",
  });
  // Versions sit in the reading bar.
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Historique des versions", exact: true })
    .click();
  await page.getByRole("button", { name: "Publier", exact: true }).click();
  await page.getByRole("gridcell", { name: "n°1", exact: true }).waitFor();
  const version = (await request(`/processes/${processId}/history`))
    .versions[0];
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Mode édition", exact: true }).click();
  await page.locator(`.react-flow__node[data-id="${a}"]`).click();
  await page
    .getByRole("textbox", { name: "Libellé", exact: true })
    .fill("Modifié P1");
  await page
    .getByRole("heading", { name: "Parcours de restauration", exact: true })
    .click();
  await page.waitForFunction(() =>
    document
      .querySelector('[role="status"]')
      ?.textContent?.includes("Révision 2"),
  );
  await page
    .getByRole("button", { name: "Mode visualisation", exact: true })
    .click();
  await page.getByRole("button", { name: "Présentation", exact: true }).click();
  const controls = page.getByRole("region", {
    name: "Présentation guidée",
    exact: true,
  });
  await controls.getByText("Modifié P1", { exact: true }).waitFor();
  const camera = page.locator(".modeling-viewer .react-flow__viewport");
  const transform = await camera.getAttribute("style");
  await controls
    .getByRole("button", { name: "Branche B", exact: true })
    .click();
  await controls.getByText("Branche B", { exact: true }).waitFor();
  await page.waitForFunction(
    (before) =>
      document
        .querySelector(".modeling-viewer .react-flow__viewport")
        ?.getAttribute("style") !== before,
    transform,
  );
  // The record and the relations of the step sit on the sides, read-only.
  await page
    .getByRole("complementary", { name: "Fiche de Branche B", exact: true })
    .waitFor();
  await page
    .getByRole("complementary", { name: "Relations de Branche B", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Lier un schéma", exact: true })
      .count(),
    0,
  );
  const presentationSessions = (
    await admin.query(
      "SELECT id FROM modeling_sessions WHERE org_id=$1 AND document_id=$2 AND expires_at>clock_timestamp()",
      [organization, processId],
    )
  ).rows;
  assert.equal(presentationSessions.length, 1);
  // Leaving edit mode releases the locks on the next debounced live message.
  const activeLocks = async () =>
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM modeling_locks WHERE org_id=$1 AND document_id=$2 AND expires_at>clock_timestamp()",
        [organization, processId],
      )
    ).rows[0].n;
  for (let i = 0; i < 25 && (await activeLocks()) > 0; i++)
    await new Promise((r) => setTimeout(r, 200));
  assert.equal(await activeLocks(), 0);
  await controls
    .getByRole("button", { name: "Plein écran", exact: true })
    .click();
  await page.waitForFunction(() => document.fullscreenElement !== null);
  await controls
    .getByRole("button", { name: "Quitter le plein écran", exact: true })
    .click();
  await page.waitForFunction(() => document.fullscreenElement === null);
  await page.screenshot({
    path: "reports/screenshots/modeling-presentation-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    path: "reports/screenshots/modeling-presentation-dark.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .waitFor();
  await page.screenshot({
    path: "reports/screenshots/modeling-presentation-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await controls
    .getByRole("button", { name: "Vue d’ensemble", exact: true })
    .click();
  await controls.getByText("Vue d’ensemble", { exact: true }).waitFor();
  await page.keyboard.press("ArrowRight");
  await controls.getByText("Modifié P1", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await controls.waitFor({ state: "detached" });
  assert.equal(
    (await request(`/processes/${processId}/document`)).revision,
    2,
    "Presentation never modifies the document",
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: "Afficher la navigation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Historique des versions", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "n°1", exact: true }).click();
  await page
    .getByRole("button", { name: "Restaurer cette version", exact: true })
    .click();
  await page
    .getByRole("region", { name: "Aperçu de restauration", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Confirmer la restauration", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByLabel("Motif de la restauration", { exact: true })
    .fill("Revenir au parcours initial");
  await page.screenshot({
    path: "reports/screenshots/modeling-restore-preview.png",
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Confirmer la restauration", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    document
      .querySelector('[role="status"]')
      ?.textContent?.includes("Révision 4"),
  );
  const restored = await request(`/processes/${processId}/document`);
  assert.deepEqual(restored.document, document);
  // Restoring the version in force drops the draft: nothing new is published and the
  // backup stays internal.
  const versions = await request(`/processes/${processId}/history`);
  assert.equal(versions.total, 1);
  assert.equal((await request(`/processes/${processId}/draft`)).changed, false);
  const copy = await request(`/processes/${processId}/history/${version.id}`);
  assert.equal(copy.snapshot.document.nodes[0].label, "Début P1");
  const frozen = await request(
    `/processes/${processId}/history/${version.id}/elements/${a}/links`,
  );
  assert.equal(frozen.links[0].targetId, target);
  assert.equal(frozen.editable, false);
  assert.deepEqual(errors, [], "Browser JS/CSP errors");
  console.log(
    "P1 browser parity passed: business link selection/navigation, frozen links, native animated presentation with branches, read-only details, no leases or commits, fullscreen exit, keyboard overview/restart, light/dark/mobile, restoration preview/reason/confirmation, immutable original and automatic backup, convergence through two native revisions.",
  );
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
