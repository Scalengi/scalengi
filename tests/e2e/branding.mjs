import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";

// An administrator gives the tool the organization's name, icon and logo,
// previews them, saves, then returns to Scalengi's own. The Modeling canvas keeps
// Scalengi's logo; the page served before sign-in carries the branding too.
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
const users = ["Alice Admin", "Bruno Membre"].map((displayName) => ({
  user: {
    id: randomUUID(),
    email: `brand100-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
}));
const port = 8300;
const origin = `http://127.0.0.1:${port}`;
const identity = {
  async ready() {},
  async session(cookie) {
    const session = users.find(
      (item) => cookie === `scalengi_session=${item.user.id}`,
    );
    if (!session) throw new FixtureIdentityError(401, "UNAUTHORIZED");
    return session;
  },
};
const start = (brandingOrganization) =>
  createApp(
    {
      WEB_ROOT: resolve("apps/web/dist"),
      ...(brandingOrganization
        ? { BRANDING_ORGANIZATION: brandingOrganization }
        : {}),
    },
    { database, origin, identity },
  );
let app = await start();
const captures = resolve("reports/screenshots/branding");
const files = await mkdtemp(join(tmpdir(), "scalengi-branding-e2e-"));
let organization, browser;
async function request(
  path,
  method = "GET",
  payload,
  user = users[0],
  expected = 200,
) {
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
  assert.equal(response.statusCode, expected, `${path}: ${response.body}`);
  return response.json();
}
const icon = join(files, "atlas-icon.svg");
await writeFile(
  icon,
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0f766e"/><path d="M8 24 16 7l8 17h-4l-4-9-4 9z" fill="#fff"/></svg>',
);
const scripted = join(files, "scripted.svg");
await writeFile(
  scripted,
  '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="8" height="8"/></svg>',
);
const logo = join(files, "atlas-logo.png");
try {
  await database.ready();
  for (const user of users) await request("/workspace", "GET", undefined, user);
  organization = (
    await request("/organizations", "POST", {
      name: "Atlas Industries",
      metamodel: "empty",
    })
  ).id;
  await request("/members", "POST", {
    email: users[1].user.email,
    role: "member",
  });
  const catalog = (
    await request("/catalogs", "POST", {
      name: "Processus",
      libraryKeys: ["bpmn"],
    })
  ).id;
  const process = (
    await request(`/catalogs/${catalog}/processes`, "POST", {
      name: "Traiter une commande",
    })
  ).id;
  // The test database holds other organizations: the operator designates this one.
  await app.close();
  app = await start(organization);
  await app.listen({ host: "127.0.0.1", port });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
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
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mkdir(captures, { recursive: true });
  // A real PNG logo, drawn by the browser itself.
  await page.setContent(
    '<div id="l" style="width:96px;height:96px;background:linear-gradient(135deg,#0f766e,#22d3ee);border-radius:20px"></div>',
  );
  await writeFile(
    logo,
    await page.locator("#l").screenshot({ omitBackground: true }),
  );

  // The page bar saves the changed cards; its button shows only then.
  const saveBar = page
    .getByRole("group", { name: "Modifications non enregistrées", exact: true })
    .getByRole("button", { name: "Enregistrer", exact: true });
  const favicon = () =>
    page.evaluate(() =>
      document.querySelector("link[rel~='icon']")?.getAttribute("href"),
    );
  const menuLogo = page.locator(".organization-switch > img");

  // Scalengi by default.
  await page.goto(origin + "/#settings/branding");
  const panel = page.locator("#settings-general-branding");
  await panel.getByRole("heading", { name: "Personnalisation" }).waitFor();
  await expect(page).toHaveTitle("Scalengi");
  assert.equal(await favicon(), "/favicon.png");
  await expect(menuLogo).toHaveAttribute("src", /logo-scalengi/);
  await expect(
    panel.getByRole("button", { name: "Revenir à l’icône Scalengi" }),
  ).toHaveCount(0);

  // Preview before saving: the page itself does not change yet.
  await panel.getByLabel("Nom de l’outil").fill("Atlas EA");
  await panel.locator('input[data-branding-file="icon"]').setInputFiles(icon);
  await panel.locator('input[data-branding-file="logo"]').setInputFiles(logo);
  const preview = panel.getByRole("group", { name: "Aperçu" });
  await expect(preview.locator(".branding-preview-tab")).toHaveText("Atlas EA");
  await expect(preview.locator(".branding-preview-tab img")).toHaveAttribute(
    "src",
    /^data:image\/svg\+xml;base64,/,
  );
  await expect(preview.locator(".branding-preview-menu img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await expect(preview.getByText(/Aperçu non enregistré/)).toBeVisible();
  await expect(page).toHaveTitle("Scalengi");
  await expect(menuLogo).toHaveAttribute("src", /logo-scalengi/);
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({
    path: resolve(captures, "apercu-avant-enregistrement.png"),
    animations: "disabled",
  });

  // Saved: tab title, icon and menu logo follow.
  await saveBar.click();
  await expect(page).toHaveTitle("Atlas EA");
  await expect.poll(favicon).toMatch(/^data:image\/svg\+xml;base64,/);
  await expect(menuLogo).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect(preview.getByText(/Aperçu non enregistré/)).toHaveCount(0);
  const saved = await request("/organization/branding");
  assert.equal(saved.toolName, "Atlas EA");
  await page.screenshot({
    path: resolve(captures, "personnalisation-enregistree.png"),
    animations: "disabled",
  });

  // The served page (no script runs in a link preview) carries the name and icon.
  let html = await (await fetch(origin + "/")).text();
  assert.match(html, /<title>Atlas EA<\/title>/);
  assert.match(html, /<meta property="og:title" content="Atlas EA" \/>/);
  assert.match(
    html,
    /<link rel="icon" href="\/api\/v1\/branding\/icon\?v=\d+"/,
  );
  assert.match(
    html,
    new RegExp(`og:image" content="${origin}/api/v1/branding/logo\\?v=`),
  );
  const served = await fetch(
    origin + html.match(/href="(\/api\/v1\/branding\/icon\?v=\d+)"/)[1],
  );
  assert.equal(served.headers.get("content-type"), "image/svg+xml");

  // Before sign-in, the login page shows the instance's name and logo.
  const visitor = await browser.newContext({
    viewport: { width: 1000, height: 700 },
  });
  const login = await visitor.newPage();
  await login.goto(origin + "/");
  await expect(login.locator(".brand span")).toHaveText("Atlas EA");
  await expect(login.locator(".brand img")).toHaveAttribute(
    "src",
    /^\/api\/v1\/branding\/logo\?v=/,
  );
  await expect(login).toHaveTitle("Atlas EA");
  await login.screenshot({
    path: resolve(captures, "connexion-personnalisee.png"),
    animations: "disabled",
  });
  await visitor.close();

  // A member sees the branding but cannot change it.
  const memberContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await memberContext.addCookies([
    { name: "scalengi_session", value: users[1].user.id, url: origin },
  ]);
  const member = await memberContext.newPage();
  await member.goto(origin + "/#settings/branding");
  await expect(member).toHaveTitle("Atlas EA");
  const memberPanel = member.locator("#settings-general-branding");
  await expect(memberPanel.getByLabel("Nom de l’outil")).toBeDisabled();
  await expect(
    memberPanel.getByText(
      "Un administrateur peut modifier la personnalisation.",
    ),
  ).toBeVisible();
  await memberContext.close();

  // The Modeling canvas keeps Scalengi's logo.
  await page.goto(origin + `/#modeling/${process}?mode=edit`);
  await page.locator(".sd-workbench").waitFor();
  await expect(page.locator(".modeling-home img")).toHaveAttribute(
    "src",
    /logo-scalengi/,
  );
  await expect(page).toHaveTitle("Atlas EA");

  // An SVG with a script is refused by the server, with a clear message.
  await page.goto(origin + "/#settings/branding");
  await panel.getByRole("heading", { name: "Personnalisation" }).waitFor();
  await panel
    .locator('input[data-branding-file="icon"]')
    .setInputFiles(scripted);
  await saveBar.click();
  await expect(panel.getByRole("alert")).toContainText("Image refusée");
  assert.equal((await request("/organization/branding")).icon, saved.icon);
  await panel.screenshot({
    path: resolve(captures, "svg-avec-script-refuse.png"),
    animations: "disabled",
  });

  // Back to Scalengi's own.
  await page.reload();
  await panel.getByRole("heading", { name: "Personnalisation" }).waitFor();
  await panel
    .getByRole("button", { name: "Revenir à l’icône Scalengi" })
    .click();
  await panel.getByRole("button", { name: "Revenir au logo Scalengi" }).click();
  await panel.getByLabel("Nom de l’outil").fill("");
  await expect(preview.locator(".branding-preview-tab")).toHaveText("Scalengi");
  await saveBar.click();
  await expect(page).toHaveTitle("Scalengi");
  await expect.poll(favicon).toBe("/favicon.png");
  await expect(menuLogo).toHaveAttribute("src", /logo-scalengi/);
  assert.deepEqual(await request("/organization/branding"), {
    toolName: null,
    icon: null,
    logo: null,
  });
  html = await (await fetch(origin + "/")).text();
  assert.match(html, /<title>Scalengi<\/title>/);
  assert.match(html, /href="\/favicon.png"/);
  await panel.screenshot({
    path: resolve(captures, "retour-scalengi.png"),
    animations: "disabled",
  });
  assert.deepEqual(errors, []);
  console.log(
    "Branding browser passed: preview before saving, tab title, icon and menu logo, served page and link preview metadata, login page, member read-only, Modeling logo unchanged, scripted SVG refused, reset to Scalengi.",
  );
} finally {
  await browser?.close();
  await app.close();
  await database.close();
  if (organization)
    for (const table of [
      "organization_branding",
      "audit_events",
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
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((user) => user.user.id),
  ]);
  await admin.end();
  await rm(files, { recursive: true, force: true });
}
