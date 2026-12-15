import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// The category saved alone
// from the diagram record, the organization switcher without search nor
// creation and creation for instance administrators only, no versions for a
// reader, and the members' feed tokens revoked by an administrator.
// Run: python3 scripts/test-workspace.py --access-escalation-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName) => ({
  user: {
    id: randomUUID(),
    email: `escal-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  reader = session("Lucie Lectrice"),
  lonely = session("Paul Sans Organisation");
const people = [owner, reader, lonely];
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8341);
const origin = `http://127.0.0.1:${port}`;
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
        const found = people.find(
          (p) => cookie === `scalengi_session=${p.user.id}`,
        );
        if (!found) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return found;
      },
      // Only the owner administers the instance.
      instanceAdmin: (value) => value.user.id === owner.user.id,
    },
  },
);
let organization, browser, page;
async function request(path, method = "GET", payload, as = owner) {
  const response = await app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      cookie: `scalengi_session=${as.user.id}`,
      origin,
      "x-csrf-token": as.csrfToken,
      ...(organization ? { "x-organization-id": organization } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  assert.equal(response.statusCode, 200, `${path}: ${response.body}`);
  return response.json();
}
const captures = resolve("reports/screenshots/access-escalation");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
  });
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Access escalation",
      metamodel: "empty",
    })
  ).id;
  const viewer = (await request("/access-roles")).roles.find(
    (r) => r.systemKey === "viewer",
  ).id;
  await request("/members", "POST", {
    email: reader.user.email,
    role: "member",
    accessRoleId: viewer,
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  await request(`/catalogs/${catalog}/permissions`, "POST", {
    userId: reader.user.id,
    roleId: null,
    permission: "view",
  });
  const category = async (name) =>
    (
      await request(`/catalogs/${catalog}/categories`, "POST", {
        name,
        description: "",
      })
    ).id;
  const pilotage = await category("Pilotage");
  const support = await category("Support");
  const diagram = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Acheter",
      description: "",
      categoryId: pilotage,
      status: "active",
    })
  ).id;
  const token = await request(
    "/odata/tokens",
    "POST",
    { name: "Rapport Power BI", expiresInDays: 30 },
    reader,
  );

  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (as) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
    });
    await context.addCookies([
      {
        name: "scalengi_session",
        value: as.user.id,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const opened = await context.newPage();
    opened.on("pageerror", (error) => errors.push(error.message));
    opened.on("response", (response) => {
      if (response.status() >= 400)
        errors.push(`${response.status()} ${response.url()}`);
    });
    return opened;
  };
  const openDiagram = async (target) => {
    await target.goto(`${origin}/#processes?catalogId=${catalog}`);
    await target
      .getByRole("link", { name: "Ouvrir le schéma Acheter", exact: true })
      .click();
    const actions = target.getByRole("toolbar", {
      name: "Actions du schéma",
      exact: true,
    });
    await actions.waitFor();
    return actions;
  };

  // Only the category changes in the record, and it is saved.
  page = await open(owner);
  const actions = await openDiagram(page);
  // Versions sit in the reading bar.
  await expect(
    page.getByRole("button", { name: "Historique des versions", exact: true }),
  ).toBeVisible();
  await actions
    .getByRole("button", { name: "Mode édition", exact: true })
    .click();
  await actions.getByRole("button", { name: "Fiche", exact: true }).click();
  await page
    .getByRole("heading", { name: "Fiche du schéma", exact: true })
    .waitFor();
  await page
    .getByRole("combobox", { name: "Catégorie", exact: true })
    .selectOption({ label: "Support" });
  await shot(page, "fiche-categorie");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await request(`/processes/${diagram}/context`)).process.categoryId,
    )
    .toBe(support);

  // The switcher lists organizations only; the instance administrator
  // still creates one from Général.
  await page.goto(`${origin}/#home`);
  await page
    .getByRole("button", { name: "Changer d’organisation", exact: true })
    .click();
  const menu = page.getByRole("dialog", { name: "Organisations", exact: true });
  await expect(
    menu.getByRole("option", { name: /Access escalation/ }),
  ).toBeVisible();
  await expect(menu.getByRole("textbox")).toHaveCount(0);
  await expect(menu.getByRole("link")).toHaveCount(0);
  await shot(page, "selecteur-organisation");
  await page.keyboard.press("Escape");
  await page.goto(`${origin}/#settings/organization`);
  await expect(
    page.getByRole("heading", { name: "Créer une organisation", exact: true }),
  ).toBeVisible();

  // The administrator sees the reader's token, never its secret, and revokes it.
  await page.goto(`${origin}/#settings/odata`);
  const members = page.getByRole("region", {
    name: "Jetons des membres",
    exact: true,
  });
  await expect(
    members.getByText("Lucie Lectrice", { exact: true }),
  ).toBeVisible();
  assert(!(await page.content()).includes(token.token));
  await members.getByText("Rapport Power BI", { exact: true }).click();
  await shot(page, "jetons-membres");
  await members.getByRole("button", { name: "Révoquer", exact: true }).click();
  await expect(
    members.getByText("Aucun jeton actif dans l’organisation", { exact: true }),
  ).toBeVisible();
  const own = (await request("/odata/tokens", "GET", undefined, reader)).tokens;
  assert(own.find((t) => t.id === token.record.id).revokedAt);

  // The reader opens the diagram without the versions button; no creation card.
  const readerPage = await open(reader);
  const readerActions = await openDiagram(readerPage);
  await expect(
    readerActions.getByRole("button", { name: "Fiche", exact: true }),
  ).toHaveCount(0);
  await expect(
    readerPage.getByRole("button", {
      name: "Historique des versions",
      exact: true,
    }),
  ).toHaveCount(0);
  await shot(readerPage, "lecteur-sans-versions");
  await readerPage.goto(`${origin}/#settings/organization`);
  // The organization tab opens only for those who can change something in it.
  await expect(
    readerPage.getByText("Votre rôle d’accès n’ouvre pas cette rubrique.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    readerPage.getByRole("heading", {
      name: "Créer une organisation",
      exact: true,
    }),
  ).toHaveCount(0);

  // An account in no organization waits to be added.
  const lonelyPage = await open(lonely);
  await lonelyPage.goto(`${origin}/#home`);
  await expect(
    lonelyPage.getByText(/Votre compte n’est rattaché à aucune organisation/),
  ).toBeVisible();
  await expect(
    lonelyPage.getByRole("button", { name: "Créer l’organisation" }),
  ).toHaveCount(0);
  await shot(lonelyPage, "sans-organisation");

  assert.deepEqual(errors, []);
  console.log("Access escalation browser checks passed");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
