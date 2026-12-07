import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../../services/core-api/tests/rust-app.ts";
import { createDatabase } from "../../services/core-api/tests/support/database.ts";
import { FixtureIdentityError } from "../../services/core-api/tests/support/identity.ts";
// An account whose password
// an administrator set chooses its own before anything else; an instance administrator
// names other instance administrators and the default role of single sign-on accounts;
// a member manager does not touch an administrator; a renamed system role keeps its
// name; passwords are hidden as they are typed.
// Run: python3 scripts/test-workspace.py --accounts-sso-browser
const database = createDatabase(process.env.TEST_DATABASE_URL);
const session = (displayName, extra = {}) => ({
  user: {
    id: randomUUID(),
    email: `accsso-${randomUUID()}@scalengi.invalid`,
    displayName,
    isActive: true,
    ...extra,
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
});
const owner = session("Claire Administratrice"),
  paul = session("Paul Nouveau"),
  lea = session("Léa Gestionnaire");
const people = [owner, paul, lea];
const roles = new Map(
  people.map((p) => [p.user.id, p === owner ? "admin" : "member"]),
);
const passwords = new Map(
  people.map((p) => [p.user.id, "Recu-par-courriel-1"]),
);
const oidc = {
  enabled: false,
  providerName: "Entreprise",
  issuerUrl: "",
  clientId: "",
  redirectUrl: "",
  allowedDomains: [],
  allowAnyDomain: false,
  jitProvisioning: true,
  localLoginEnabled: true,
  requireVerifiedEmail: true,
  bootstrapAdminEmail: null,
  endSessionUrl: null,
  clientSecretConfigured: false,
  source: "default",
};
const actorOf = (cookie) =>
  people.find((p) => cookie === `scalengi_session=${p.user.id}`);
const port = Number(process.env.SCALENGI_BROWSER_PORT ?? 8345);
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
        const found = actorOf(cookie);
        if (!found) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return found;
      },
      instanceAdmin: (value) => roles.get(value.user.id) === "admin",
      async admin({ method, path, cookie, csrf, body }) {
        const actor = actorOf(cookie);
        if (!actor) return { status: 401 };
        if (roles.get(actor.user.id) !== "admin")
          return { status: 403, body: { error: { code: "forbidden" } } };
        const account = (p) => ({
          id: p.user.id,
          email: p.user.email,
          displayName: p.user.displayName,
          role: roles.get(p.user.id),
          authProvider: p.user.authProvider ?? "local",
          isActive: true,
          lastLoginAt: null,
          createdAt: 1,
        });
        if (path === "/api/admin/settings/oidc")
          return { status: 200, body: oidc };
        if (method === "GET")
          return { status: 200, body: { users: people.map(account) } };
        if (csrf !== actor.csrfToken) return { status: 403 };
        const target = people.find((p) => p.user.id === path.split("/").at(-1));
        if (!target) return { status: 404 };
        if (body.role) roles.set(target.user.id, body.role);
        if (body.password) {
          passwords.set(target.user.id, body.password);
          target.user.mustChangePassword = true;
        }
        return { status: 200, body: account(target) };
      },
      async password({ cookie, csrf, body }) {
        const actor = actorOf(cookie);
        if (!actor) return { status: 401 };
        if (csrf !== actor.csrfToken) return { status: 403 };
        if (body.currentPassword !== passwords.get(actor.user.id))
          return {
            status: 400,
            body: { error: { code: "invalid_current_password" } },
          };
        if (body.newPassword === body.currentPassword)
          return {
            status: 400,
            body: { error: { code: "password_unchanged" } },
          };
        passwords.set(actor.user.id, body.newPassword);
        actor.user.mustChangePassword = false;
        return { status: 200, body: actor };
      },
    },
  },
);
let organization, browser;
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
const captures = resolve("reports/screenshots/accounts-sso");
const shot = (target, name) =>
  target.screenshot({
    path: resolve(captures, `${name}.png`),
    animations: "disabled",
    fullPage: true,
  });
try {
  await database.ready();
  for (const person of people)
    await request("/workspace", "GET", undefined, person);
  organization = (
    await request("/organizations", "POST", {
      name: "Accounts and SSO",
      metamodel: "empty",
    })
  ).id;
  let access = (await request("/access-roles")).roles;
  const viewer = access.find((r) => r.systemKey === "viewer");
  // Léa manages the members (a custom role), Paul reads.
  const managers = await request("/access-roles", "POST", {
    name: "Gestion des membres",
    permissions: ["members.manage"],
  });
  await request("/members", "POST", {
    email: lea.user.email,
    role: "member",
    accessRoleId: managers.id,
  });
  await request("/members", "POST", {
    email: paul.user.email,
    role: "member",
    accessRoleId: viewer.id,
  });
  // The Lecteur role renamed by the administrator keeps its new name.
  await request(`/access-roles/${viewer.id}`, "PUT", {
    name: "Consultant",
    permissions: viewer.permissions,
  });
  access = (await request("/access-roles")).roles;
  assert.equal(access.find((r) => r.id === viewer.id).renamed, true);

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
    return opened;
  };

  // 1. Paul received a password from an administrator: he chooses his own first.
  paul.user.mustChangePassword = true;
  const forced = await open(paul);
  await forced.goto(`${origin}/#home`);
  await expect(
    forced.getByRole("heading", { name: "Choisissez votre mot de passe" }),
  ).toBeVisible();
  // The rest of the API refuses him until then.
  const refused = await forced.request.get(`${origin}/api/v1/catalogs`, {
    headers: { "x-organization-id": organization },
  });
  assert.equal(refused.status(), 403);
  assert.equal((await refused.json()).error, "PASSWORD_CHANGE_REQUIRED");
  await forced.locator("input[name=current]").fill("Recu-par-courriel-1");
  await forced.locator("input[name=new]").fill("Recu-par-courriel-1");
  await forced.locator("input[name=confirm]").fill("Recu-par-courriel-1");
  await forced
    .getByRole("button", { name: "Enregistrer et continuer" })
    .click();
  await expect(
    forced.getByText(
      "Le nouveau mot de passe doit être différent de l’actuel.",
    ),
  ).toBeVisible();
  await shot(forced, "01-changement-impose");
  await forced.locator("input[name=new]").fill("Mon-propre-secret-42");
  await forced.locator("input[name=confirm]").fill("Mon-propre-secret-42");
  await forced
    .getByRole("button", { name: "Enregistrer et continuer" })
    .click();
  await expect(forced.locator(".organization-switch")).toBeVisible();
  // His role shows under its new name.
  await expect(forced.locator(".organization-switch small")).toHaveText(
    "Consultant",
  );
  await shot(forced, "02-role-renomme");

  // 2. The instance administrator names Léa instance administrator and chooses the
  //    role of the accounts created by single sign-on.
  const admin = await open(owner);
  await admin.goto(`${origin}/#admin/authentication`);
  const admins = admin.locator("#instance-admins");
  await expect(admins).toBeVisible();
  await expect(admins.getByText("Vous")).toBeVisible();
  await admins
    .getByLabel("Membre")
    .selectOption({ label: `${lea.user.displayName} (${lea.user.email})` });
  await admins.getByRole("button", { name: "Nommer administrateur" }).click();
  await expect(admins.getByText(lea.user.displayName)).toBeVisible();
  assert.equal(roles.get(lea.user.id), "admin");
  const sso = admin.locator("#sso-provisioning");
  await expect(sso.getByLabel("Rôle d’accès par défaut")).toHaveValue(
    viewer.id,
  );
  await sso
    .getByLabel("Rôle d’accès par défaut")
    .selectOption({ label: "Membre" });
  // Saved with the page, like the sign-in settings.
  const save = admin
    .locator(".page-bar")
    .getByRole("button", { name: /Enregistrer/ });
  await save.click();
  await expect(save).toHaveCount(0);
  await expect
    .poll(async () => {
      const saved = await request("/instance/sso-provisioning");
      return [saved.organizationId, saved.accessRoleId];
    })
    .toEqual([organization, access.find((r) => r.systemKey === "member").id]);
  // The section is drawn again once the save lands: scroll the one that stays.
  await expect(() => sso.scrollIntoViewIfNeeded({ timeout: 1000 })).toPass();
  await shot(admin, "03-admins-instance-et-sso");
  await admins.getByRole("button", { name: "Retirer" }).click();
  await expect(
    admins.locator("li", { hasText: lea.user.displayName }),
  ).toHaveCount(0);
  assert.equal(roles.get(lea.user.id), "member");

  // 3. Léa manages the members but not the administrator.
  const delegate = await open(lea);
  await delegate.goto(`${origin}/#admin/members`);
  await delegate.getByText(owner.user.displayName).first().click();
  await expect(
    delegate.getByText(
      "Ce membre a des droits d’administration que vous ne détenez pas",
      { exact: false },
    ),
  ).toBeVisible();
  await shot(delegate, "04-membre-non-gerable");

  // 4. Passwords stay hidden as they are typed; shown on demand.
  await admin.goto(`${origin}/#admin/members`);
  await admin.getByRole("button", { name: "Ajouter un membre" }).click();
  const password = admin.locator("input[name=password]");
  await password.fill("Provisoire-secret-7");
  await expect(password).toHaveAttribute("type", "password");
  await admin.getByRole("button", { name: "Afficher le mot de passe" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await shot(admin, "05-champ-mot-de-passe");

  // 5. Access roles: the administrator renames a system role; a new role starts from
  //    no permission.
  const rolesPage = await open(owner);
  await rolesPage.goto(`${origin}/#admin/access-roles`);
  await rolesPage
    .getByText("Consultant", { exact: true })
    .locator("visible=true")
    .first()
    .click();
  await rolesPage.getByRole("button", { name: "Renommer Consultant" }).click();
  await expect(
    rolesPage.getByText("Renommer ce rôle remplace", { exact: false }),
  ).toBeVisible();
  await shot(rolesPage, "06-role-systeme-renommable");
  assert.deepEqual(errors, []);
  console.log("Accounts and SSO browser check passed.");
} finally {
  await browser?.close();
  await app.close();
  await database.close();
}
