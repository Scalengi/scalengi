import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// ADR 0033: organization languages, personal choice, fallbacks and canvas continuity.
const pg = createRequire(
  new URL("../../services/core-api/package.json", import.meta.url),
)("pg");
const database = createDatabase(process.env.TEST_DATABASE_URL),
  admin = new pg.Pool({
    connectionString: process.env.TEST_ADMIN_DATABASE_URL,
  });
const users = [
  "Administratrice des langues",
  "Membre des langues",
  "Créatrice hispanophone",
].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `languages-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const origin = "http://127.0.0.1:8202";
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
        const user = users.find(
          (user) => cookie === `scalengi_session=${user.user.id}`,
        );
        if (!user) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return user;
      },
    },
  },
);
let organization, created, browser;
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
const languagesOf = async (user) =>
  (await request("/workspace", "GET", undefined, user)).organizations.find(
    (o) => o.id === organization,
  ).languages;
const captures = resolve("reports/screenshots/languages");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Langues de recette",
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
      name: "Catalogue multilingue",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Processus multilingue",
    })
  ).id;
  await mkdir(captures, { recursive: true });
  await app.listen({ host: "127.0.0.1", port: 8202 });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (user, locale) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale,
    });
    if (user)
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
    page.on("pageerror", (error) => errors.push(error.message));
    return { context, page };
  };
  const lang = (page) => page.evaluate(() => document.documentElement.lang);

  // Before sign-in, the browser language decides (Spanish browser → Spanish login).
  const anonymous = await open(null, "es-ES");
  await anonymous.page.goto(origin + "/");
  await expect(
    anonymous.page.getByRole("heading", {
      name: "Inicio de sesión",
      exact: true,
    }),
  ).toBeVisible();
  assert.equal(await lang(anonymous.page), "es");
  await anonymous.page.screenshot({
    path: resolve(captures, "connexion-es.png"),
    animations: "disabled",
  });
  await anonymous.context.close();

  // Defaults: every shipped language offered, French by default, whatever the browser says.
  const owner = await open(users[0], "en-US");
  await owner.page.goto(origin + "/#settings/organization");
  const sidebar = owner.page.locator("#scalengi-navigation");
  await expect(
    sidebar.getByRole("link", { name: "Vue d’ensemble", exact: true }),
  ).toBeVisible();
  assert.equal(await lang(owner.page), "fr");
  const panel = owner.page.locator("#settings-general-languages");
  await expect(
    panel.getByRole("heading", { name: "Langues", exact: true }),
  ).toBeVisible();
  for (const name of ["Français", "English", "Español", "Deutsch"])
    await expect(
      panel.getByRole("checkbox", { name, exact: true }),
    ).toBeChecked();
  await owner.page.screenshot({
    path: resolve(captures, "general-langues-fr.png"),
    fullPage: true,
    animations: "disabled",
  });

  // The administrator offers French and English, English by default: the whole shell follows.
  await panel.getByRole("checkbox", { name: "Español", exact: true }).uncheck();
  await panel.getByRole("checkbox", { name: "Deutsch", exact: true }).uncheck();
  await panel
    .getByRole("combobox", { name: /^Langue par défaut/ })
    .selectOption("en");
  await owner.page
    .getByRole("group", { name: "Modifications non enregistrées", exact: true })
    .getByRole("button", { name: "Enregistrer", exact: true })
    .click();
  await expect
    .poll(() => languagesOf(users[0]))
    .toEqual({ available: ["fr", "en"], default: "en" });
  await expect(
    sidebar.getByRole("link", { name: "Overview", exact: true }),
  ).toBeVisible();
  await expect(
    owner.page
      .getByRole("navigation", { name: "Tool settings", exact: true })
      .getByRole("button", { name: "General", exact: true }),
  ).toBeVisible();
  assert.equal(await lang(owner.page), "en");
  await owner.page.screenshot({
    path: resolve(captures, "general-langues-en.png"),
    fullPage: true,
    animations: "disabled",
  });

  // A member follows the organization, never sees an unavailable language and keeps their own choice.
  const member = await open(users[1], "es-ES");
  await member.page.goto(origin + "/#home");
  const memberSidebar = member.page.locator("#scalengi-navigation");
  await expect(
    memberSidebar.getByRole("link", { name: "Overview", exact: true }),
  ).toBeVisible();
  // Home and catalogs follow the language too.
  await expect(
    member.page.getByRole("heading", {
      name: "Welcome to Scalengi, Membre des langues",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    member.page
      .getByRole("region", { name: "Key indicators", exact: true })
      .getByRole("button", { name: /^Published diagrams: / }),
  ).toBeVisible();
  for (const name of ["Inventories", "Field feedback"])
    await expect(
      memberSidebar.getByRole("link", { name, exact: true }),
    ).toBeVisible();
  await expect(
    memberSidebar.getByRole("link", { name: "Reports", exact: true }),
  ).toHaveCount(0);
  await member.page.screenshot({
    path: resolve(captures, "accueil-en.png"),
    fullPage: true,
    animations: "disabled",
  });
  await member.page.goto(origin + "/#inventory");
  await expect(
    member.page.getByRole("heading", { name: "Inventories", exact: true }),
  ).toBeVisible();
  await expect(
    member.page.getByRole("heading", {
      name: "Your repository is empty",
      exact: true,
    }),
  ).toBeVisible();
  await member.page.goto(origin + "/#feedback-analysis");
  await expect(
    member.page.getByRole("heading", {
      name: "Feedback analysis",
      exact: true,
    }),
  ).toBeVisible();
  await member.page.goto(origin + "/#admin/members");
  await expect(
    member.page.getByText(
      "This section is reserved for the organization's administrators.",
      { exact: true },
    ),
  ).toBeVisible();
  await memberSidebar
    .getByLabel("Account and settings", { exact: true })
    .click();
  await member.page
    .getByRole("button", { name: "My account", exact: true })
    .click();
  const account = member.page.getByRole("dialog", {
    name: "My account",
    exact: true,
  });
  const choice = account.getByRole("combobox", { name: /^Interface language/ });
  assert.deepEqual(
    await choice
      .locator("option")
      .evaluateAll((options) => options.map((option) => option.value)),
    ["organization", "fr", "en"],
  );
  await expect(choice.locator("option").first()).toHaveText(
    "Organization language (English)",
  );
  await choice.selectOption("fr");
  await account
    .locator("section.panel", {
      has: member.page.getByRole("heading", {
        name: "Appearance",
        exact: true,
      }),
    })
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(
    memberSidebar.getByRole("link", { name: "Vue d’ensemble", exact: true }),
  ).toBeVisible();
  assert.equal(
    (await request("/workspace", "GET", undefined, users[1])).preferences
      .locale,
    "fr",
  );
  await member.page.screenshot({
    path: resolve(captures, "compte-langue-fr.png"),
    animations: "disabled",
  });

  // Switching language on an open canvas swaps texts only: same editor element, no page reload.
  await owner.page.goto(origin + `/#modeling/${process}?mode=edit`);
  await owner.page.locator(".sd-workbench").waitFor();
  // The editor follows the interface language: English here, then French below.
  const editorActions = owner.page.getByRole("toolbar", {
    name: "Diagram actions",
    exact: true,
  });
  // Versions sit in the reading toolbar, not among the edit actions.
  for (const name of ["Export"])
    await expect(
      editorActions.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  await expect(
    owner.page.getByRole("toolbar", { name: "Editor tools", exact: true }),
  ).toBeVisible();
  await owner.page.screenshot({
    path: resolve(captures, "editeur-en.png"),
    animations: "disabled",
  });
  await owner.page
    .getByRole("button", { name: "Show navigation", exact: true })
    .click();
  await owner.page.evaluate(() => {
    window.__languageProbe = true;
    document.querySelector(".sd-workbench").dataset.languageProbe = "kept";
  });
  // The package's own tools follow too, not only the host's buttons around them.
  assert.equal(
    await owner.page.locator(".sd-workbench").getAttribute("lang"),
    "en",
  );
  const revision = (await request(`/processes/${process}/document`)).revision;
  const canvasSidebar = owner.page.locator("#scalengi-navigation");
  await canvasSidebar
    .getByLabel("Account and settings", { exact: true })
    .click();
  await canvasSidebar
    .getByRole("button", { name: "My account", exact: true })
    .click();
  const ownerAccount = owner.page.getByRole("dialog", {
    name: "My account",
    exact: true,
  });
  await ownerAccount
    .getByRole("combobox", { name: /^Interface language/ })
    .selectOption("fr");
  await ownerAccount
    .locator("section.panel", {
      has: owner.page.getByRole("heading", { name: "Appearance", exact: true }),
    })
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect.poll(() => lang(owner.page)).toBe("fr");
  await expect(owner.page.locator(".sd-workbench")).toHaveAttribute(
    "lang",
    "fr",
  );
  await expect(
    owner.page
      .getByRole("toolbar", { name: "Actions du schéma", exact: true })
      .getByRole("button", { name: "Exporter", exact: true }),
  ).toBeVisible();
  await expect(
    owner.page.locator('.sd-workbench[data-language-probe="kept"]'),
  ).toHaveCount(1);
  assert.equal(
    await owner.page.evaluate(() => window.__languageProbe),
    true,
    "The page must not reload",
  );
  assert.equal(
    (await request(`/processes/${process}/document`)).revision,
    revision,
    "A language change never writes the document",
  );

  // Removing a language falls back to the organization default for everyone who chose it.
  await request("/organization/languages", "PUT", {
    available: ["en"],
    default: "en",
  });
  await member.page.reload();
  await expect(
    memberSidebar.getByRole("link", { name: "Overview", exact: true }),
  ).toBeVisible();
  assert.equal(await lang(member.page), "en");

  // Spanish everywhere.
  await request("/organization/languages", "PUT", {
    available: ["fr", "en", "es"],
    default: "es",
  });
  await request("/preferences", "PUT", { locale: "organization" });
  await owner.page.goto(origin + "/#settings/organization");
  await owner.page.reload();
  await expect(
    owner.page.getByRole("heading", { name: "Idiomas", exact: true }),
  ).toBeVisible();
  await owner.page.screenshot({
    path: resolve(captures, "general-langues-es.png"),
    fullPage: true,
    animations: "disabled",
  });
  // German has the longest words: the same page, then mobile without horizontal overflow.
  await request("/organization/languages", "PUT", {
    available: ["fr", "en", "es", "de"],
    default: "de",
  });
  await owner.page.reload();
  await expect(
    owner.page.getByRole("heading", { name: "Sprachen", exact: true }),
  ).toBeVisible();
  assert.equal(await lang(owner.page), "de");
  await owner.page.screenshot({
    path: resolve(captures, "general-langues-de.png"),
    fullPage: true,
    animations: "disabled",
  });
  await owner.page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      owner.page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    .toBe(true);
  await owner.page.screenshot({
    path: resolve(captures, "general-langues-de-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });

  // A new organization starts in its creator's language, its initial model too.
  const creator = await open(users[2], "es-ES");
  await creator.page.goto(origin + "/");
  await expect(
    creator.page.getByRole("heading", {
      name: "Crear una organización",
      exact: true,
    }),
  ).toBeVisible();
  await creator.page
    .getByLabel("Nombre de la organización", { exact: true })
    .fill("Organización en español");
  // Starting from the enterprise metamodel, which follows the creator's language.
  await creator.page.locator('input[type="radio"][value="enterprise"]').check();
  await creator.page
    .getByRole("button", { name: "Crear la organización", exact: true })
    .click();
  await expect(
    creator.page
      .locator("#scalengi-navigation")
      .getByRole("link", { name: "Inventarios", exact: true }),
  ).toBeVisible();
  const own = (
    await request("/workspace", "GET", undefined, users[2])
  ).organizations.find((o) => o.name === "Organización en español");
  created = own.id;
  assert.deepEqual(own.languages, {
    available: ["fr", "en", "es", "de"],
    default: "es",
  });
  await creator.page.goto(origin + "/#inventory");
  await expect(
    creator.page.getByRole("button", {
      name: "Cambiar de inventario",
      exact: true,
    }),
  ).toBeVisible();
  await creator.page
    .getByRole("button", { name: "Cambiar de inventario", exact: true })
    .click();
  for (const name of ["Objetivos", "Capacidades de negocio", "Componentes TI"])
    await expect(
      creator.page
        .getByRole("option", { name: new RegExp(`^${name}`) })
        .first(),
    ).toBeVisible();
  await creator.page.screenshot({
    path: resolve(captures, "inventaires-crees-es.png"),
    animations: "disabled",
  });
  await creator.context.close();

  assert.deepEqual(errors, []);
  console.log(
    "Languages browser passed: new organization and its initial model in the creator's language, browser language before sign-in, organization offer and default, member fallback and personal choice, unavailable languages hidden, canvas kept without reload or revision, editor texts in English then French, home, module menu, Inventory and reports in English, Spanish, then German and mobile.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "audit_events",
      "modeling_sessions",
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
  if (created)
    for (const table of [
      "inventory_relations",
      "inventory_relation_types",
      "inventory_objects",
      "inventory_definitions",
      "audit_events",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [created],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
}
