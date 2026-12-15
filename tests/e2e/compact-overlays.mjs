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
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL);
const admin = new pg.Pool({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
const users = ["Alice V1", "Bob V1"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `ux50-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8250";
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
        const session = users.find(
          (item) => cookie === `scalengi_session=${item.user.id}`,
        );
        if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return session;
      },
    },
  },
);
const captures = resolve(
  process.env.SCALENGI_OVERLAY_CAPTURES ??
    "reports/screenshots/compact-overlays",
);
let organization, secondaryOrganization, browser;
async function request(path, method = "GET", payload, user = users[0]) {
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
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Atelier V1",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Parcours V1",
      libraryKeys: ["diagram"],
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: users[1].user.id,
    permission: "view",
  });
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une demande",
    })
  ).id;
  const initial = await request(`/processes/${process}/document`);
  const registry = createRegistryFromLibraries(bundledLibraries);
  const document = addNode(
    initial.document,
    registry,
    "core:activity",
    { x: 180, y: 160 },
    "Recevoir la demande",
  );
  const transaction = createTransaction(initial.document, document, {
    id: randomUUID(),
    baseRevision: 0,
  });
  const sessionId = (
    await request(`/processes/${process}/document/live/sessions`, "POST", {})
  ).sessionId;
  const live = await request(
    `/processes/${process}/document/live/${sessionId}`,
    "POST",
    {
      sequence: 1,
      presence: { selectedElementIds: [] },
      lockIds: transactionElementIds(transaction),
    },
  );
  await request(`/processes/${process}/document/transactions`, "POST", {
    transaction,
    sessionId,
    locks: live.locks
      .filter((lock) => lock.token)
      .map(({ elementId, token }) => ({ elementId, token })),
  });
  await request(`/processes/${process}/document/live/${sessionId}`, "DELETE");
  await app.listen({ host: "127.0.0.1", port: 8250 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    reducedMotion: "reduce",
  });
  await context.addCookies([
    {
      name: "scalengi_session",
      value: users[0].user.id,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(captures, { recursive: true });
  secondaryOrganization = (
    await request("/organizations", "POST", {
      name: "Deuxième espace",
      metamodel: "empty",
    })
  ).id;
  await page.goto(origin + "/#home");
  await page
    .getByRole("button", { name: "Changer d’organisation", exact: true })
    .click();
  const orgMenu = page.getByRole("dialog", {
    name: "Organisations",
    exact: true,
  });
  await expect(orgMenu).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "organisation-menu.png"),
    animations: "disabled",
  });
  assert.equal(await orgMenu.evaluate((el) => el.matches(":modal")), false);
  // No search field; the list takes the arrows.
  await expect(orgMenu.getByRole("textbox")).toHaveCount(0);
  await orgMenu.getByRole("option", { name: /Atelier V1/ }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(orgMenu).toHaveCount(0);
  await page
    .getByRole("button", { name: "Changer d’organisation", exact: true })
    .click();
  await orgMenu.getByRole("option", { name: /Deuxième espace/ }).click();
  await expect(
    page.getByRole("button", { name: "Changer d’organisation", exact: true }),
  ).toContainText("Deuxième espace");
  await page
    .getByRole("button", { name: "Changer d’organisation", exact: true })
    .click();
  await orgMenu.getByRole("option", { name: /Atelier V1/ }).click();
  await expect(
    page.getByRole("button", { name: "Changer d’organisation", exact: true }),
  ).toContainText("Atelier V1");
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await expect(
    page.getByRole("button", { name: "Mode visualisation", exact: true }),
  ).toBeEnabled();
  const viewport = () =>
    page.locator(".react-flow__viewport").getAttribute("style");
  const camera = await viewport();
  // The workspace settles (navigation peek) before the canvas box is measured.
  const canvasBox = () => page.locator(".react-flow").boundingBox();
  let bounds = await canvasBox();
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(150);
    const next = await canvasBox();
    if (JSON.stringify(next) === JSON.stringify(bounds)) break;
    bounds = next;
  }
  const share = page.getByRole("button", { name: "Partager", exact: true });
  await share.click();
  const sharing = page.getByRole("dialog", {
    name: "Partager le schéma",
    exact: true,
  });
  await expect(sharing).toBeVisible();
  assert.equal(await sharing.evaluate((el) => el.matches(":modal")), false);
  assert((await sharing.boundingBox()).width <= 400);
  assert.equal(await viewport(), camera);
  assert.deepEqual(await page.locator(".react-flow").boundingBox(), bounds);
  await expect(
    sharing.getByRole("tab", { name: "Accès", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await sharing.getByRole("tab", { name: "Lien public", exact: true }).click();
  await expect(
    sharing.getByRole("region", { name: "Partage public", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "partage-ancre.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(sharing).toHaveCount(0);
  await expect(share).toBeFocused();
  const exportButton = page.getByRole("button", {
    name: "Exporter",
    exact: true,
  });
  await exportButton.click();
  const exporting = page.getByRole("dialog", {
    name: "Exporter le schéma",
    exact: true,
  });
  await expect(exporting).toBeVisible();
  assert((await exporting.boundingBox()).width <= 320);
  const download = page.waitForEvent("download");
  await exporting
    .getByRole("button", { name: "Image PNG", exact: true })
    .click();
  assert((await download).suggestedFilename().endsWith(".png"));
  await page.screenshot({
    path: resolve(captures, "export-compact.png"),
    animations: "disabled",
  });
  await page.mouse.click(700, 120);
  await expect(exporting).toHaveCount(0);
  assert.equal(await viewport(), camera);
  assert.deepEqual(errors, []);
  console.log(
    "Compact overlays passed: organization search/keyboard, anchored non-modal share/export, no canvas shift, Escape/focus/outside, PNG download.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "favorites",
      "modeling_sessions",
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
  if (secondaryOrganization)
    for (const table of ["audit_events", "memberships", "organizations"])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [secondaryOrganization],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}
