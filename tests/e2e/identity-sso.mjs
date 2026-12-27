// Real Rust identity + Core + PostgreSQL, with an isolated OIDC issuer and ephemeral keys.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import {
  chromium,
  request as playwrightRequest,
  expect,
} from "@playwright/test";

for (const [key, ports] of [
  ["TEST_DATABASE_URL", ["5458", "5548"]],
  ["SCALENGI_IDENTITY_TEST_APP_DATABASE_URL", ["5460"]],
]) {
  const url = new URL(process.env[key]);
  assert.equal(
    url.hostname,
    "127.0.0.1",
    "Only isolated loopback databases are allowed",
  );
  assert(
    ports.includes(url.port),
    "Only disposable test database ports are allowed",
  );
}
const origin = "http://127.0.0.1:8197";
const identityUrl = "http://127.0.0.1:8794";
const callback = `${origin}/api/auth/oidc/callback`;
const clientId = "fixture-client";
const clientSecret = randomUUID() + randomUUID();
const setupToken = randomUUID() + randomUUID();
const password = "Aa1!" + randomUUID();
const runId = randomUUID();
const adminEmail = `installation-admin-${runId}@scalengi.invalid`;
const memberEmail = `sso-member-${runId}@scalengi.invalid`;
const marker = `Confidentiel-${runId}`;
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "ephemeral",
  alg: "RS256",
  use: "sig",
};
const codes = new Map();
let issuer,
  tokenRequests = 0,
  badNonce = false,
  providerAccount = { email: memberEmail, subject: "sso-member" };
const provider = createServer(async (req, res) => {
  const url = new URL(req.url, issuer);
  const json = (value, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === "/.well-known/openid-configuration")
    return json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ["code"],
      id_token_signing_alg_values_supported: ["RS256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic"],
    });
  if (url.pathname === "/jwks") return json({ keys: [jwk] });
  if (url.pathname === "/authorize") {
    if (
      url.searchParams.get("redirect_uri") !== callback ||
      url.searchParams.get("code_challenge_method") !== "S256"
    )
      return json({ error: "invalid_request" }, 400);
    const code = randomUUID();
    codes.set(code, {
      nonce: url.searchParams.get("nonce"),
      challenge: url.searchParams.get("code_challenge"),
    });
    const target = new URL(callback);
    target.searchParams.set("code", code);
    target.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(303, { location: target.toString() });
    res.end();
    return;
  }
  if (url.pathname === "/token") {
    tokenRequests++;
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const pending = codes.get(form.get("code"));
    codes.delete(form.get("code"));
    const verifier = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      !pending ||
      pending.challenge !== verifier ||
      form.get("redirect_uri") !== callback ||
      req.headers.authorization !==
        `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`
    )
      return json({ error: "invalid_grant" }, 400);
    const access = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", kid: "ephemeral", typ: "JWT" }),
    ).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        iss: issuer,
        aud: clientId,
        sub: providerAccount.subject,
        iat: now,
        exp: now + 120,
        nonce: badNonce ? "wrong-nonce" : pending.nonce,
        at_hash: createHash("sha256")
          .update(access)
          .digest()
          .subarray(0, 16)
          .toString("base64url"),
        email: providerAccount.email,
        email_verified: true,
        name: "Membre SSO",
        role: "admin",
        groups: ["Administrators"],
      }),
    ).toString("base64url");
    const signature = sign(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      privateKey,
    ).toString("base64url");
    return json({
      access_token: access,
      token_type: "Bearer",
      id_token: `${header}.${payload}.${signature}`,
      expires_in: 120,
    });
  }
  json({ error: "not_found" }, 404);
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
issuer = `http://127.0.0.1:${provider.address().port}`;
const processes = [];
const contexts = [];
let browser;
const environment = { ...process.env };
for (const key of Object.keys(environment)) {
  if (
    /^(SCALENGI_AUTH_|SCALENGI_OIDC_|SCALENGI_INSTALLATION_|SCALENGI_DEMO_|DATABASE_URL$|IDENTITY_URL$|PUBLIC_ORIGIN$|WEB_ROOT$|SCALENGI_EXTENSIONS$)/.test(
      key,
    )
  )
    delete environment[key];
}
async function start(binary, env, health) {
  const child = spawn(resolve(binary), [], {
    env: { ...environment, ...env, RUST_LOG: "error" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(child);
  let diagnostics = "";
  child.stderr.on("data", (chunk) => {
    diagnostics += chunk;
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null)
      throw new Error(`Fixture process exited: ${diagnostics}`);
    try {
      if ((await fetch(health)).ok) return;
    } catch {
      /* Startup only. */
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("Fixture startup timed out");
}
async function context() {
  const value = await playwrightRequest.newContext({ baseURL: origin });
  contexts.push(value);
  return value;
}
async function session(ctx) {
  const response = await ctx.get("/api/v1/workspace");
  assert.equal(response.status(), 200);
  return response.json();
}
function headers(account, org) {
  return {
    origin,
    "x-csrf-token": account.csrfToken,
    ...(org ? { "x-organization-id": org } : {}),
  };
}
async function mutation(ctx, account, path, data, org) {
  const response = await ctx.post(path, {
    data,
    headers: headers(account, org),
  });
  assert.equal(response.status(), 200, path);
  return response.json();
}
try {
  await start(
    `${process.env.CARGO_TARGET_DIR ?? "target"}/debug/scalengi-identity-api`,
    {
      SCALENGI_AUTH_DATABASE_URL:
        process.env.SCALENGI_IDENTITY_TEST_APP_DATABASE_URL,
      SCALENGI_AUTH_BIND: "127.0.0.1:8794",
      SCALENGI_AUTH_ALLOWED_ORIGINS: origin,
      SCALENGI_AUTH_COOKIE_SECURE: "false",
      SCALENGI_AUTH_BOOTSTRAP_TOKEN: setupToken,
      SCALENGI_OIDC_CLIENT_SECRET: clientSecret,
    },
    `${identityUrl}/health`,
  );
  await start(
    `${process.env.CARGO_TARGET_DIR ?? "target"}/debug/scalengi-identity-api`,
    {
      SCALENGI_AUTH_DATABASE_URL:
        process.env.SCALENGI_IDENTITY_TEST_APP_DATABASE_URL,
      SCALENGI_AUTH_BIND: "127.0.0.1:8795",
      SCALENGI_AUTH_ALLOWED_ORIGINS: origin,
      SCALENGI_AUTH_COOKIE_SECURE: "false",
      SCALENGI_AUTH_BOOTSTRAP_TOKEN: setupToken,
      SCALENGI_OIDC_CLIENT_SECRET: clientSecret,
    },
    "http://127.0.0.1:8795/health",
  );
  await start(
    `${process.env.CARGO_TARGET_DIR ?? "target"}/debug/scalengi-core-api`,
    {
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      IDENTITY_URL: identityUrl,
      PUBLIC_ORIGIN: origin,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8197",
      WEB_ROOT: resolve("apps/web/dist"),
    },
    `${origin}/health/ready`,
  );
  const admin = await context(),
    anonymous = await context();
  const registered = await admin.post(`${identityUrl}/api/auth/register`, {
    headers: { origin },
    data: {
      email: adminEmail,
      displayName: "Administration de recette",
      password,
      setupToken,
    },
  });
  assert.equal(registered.status(), 200);
  const owner = await session(admin);
  const org = await mutation(admin, owner, "/api/v1/organizations", {
    name: marker,
    metamodel: "empty",
    locale: "fr",
  });
  // A first SSO account joins the organization chosen for it, as a viewer. The shared
  // test database may hold a choice from another check: this one lands accounts in a
  // second organization, so the cross-tenant checks below see no access to the first.
  const landing = await mutation(admin, owner, "/api/v1/organizations", {
    name: `${marker} bis`,
    metamodel: "empty",
    locale: "fr",
  });
  const landed = await admin.put("/api/v1/instance/sso-provisioning", {
    data: { accessRoleId: null },
    headers: headers(owner, landing.id),
  });
  assert.equal(landed.status(), 200, "SSO landing organization");
  const catalog = await mutation(
    admin,
    owner,
    "/api/v1/catalogs",
    { name: marker, description: "", icon: "folder", libraryKeys: [] },
    org.id,
  );
  const privateProcess = await mutation(
    admin,
    owner,
    `/api/v1/catalogs/${catalog.id}/processes`,
    { name: marker, description: "" },
    org.id,
  );
  const routes = JSON.parse(
    await readFile("services/core-api/protocol/routes.json", "utf8"),
  );
  let protectedReads = 0;
  for (const route of routes.filter(
    (entry) => entry.kind === "workspace" && entry.method === "get",
  )) {
    const path = route.path.replaceAll(/\{[^}]+\}/g, randomUUID());
    const response = await anonymous.get(path);
    assert.equal(response.status(), 401, `Anonymous read: ${route.path}`);
    protectedReads++;
  }
  assert.equal((await anonymous.get("/api/admin/settings/oidc")).status(), 401);
  assert.equal((await anonymous.get("/api/auth/administration")).status(), 401);
  const settingsResponse = await admin.get("/api/admin/settings/oidc");
  assert.equal(settingsResponse.status(), 200);
  const initial = await settingsResponse.json();
  assert.equal(initial.clientSecretConfigured, true);
  assert(!JSON.stringify(initial).includes(clientSecret));
  const settings = {
    enabled: true,
    providerName: "SSO de recette",
    issuerUrl: issuer,
    clientId,
    redirectUrl: callback,
    allowedDomains: ["scalengi.invalid"],
    allowAnyDomain: false,
    jitProvisioning: true,
    localLoginEnabled: true,
    requireVerifiedEmail: true,
    bootstrapAdminEmail: null,
    endSessionUrl: null,
  };
  const patch = (data, extra = {}) =>
    admin.patch("/api/admin/settings/oidc", {
      data,
      headers: { ...headers(owner), ...extra },
    });
  assert.equal(
    (
      await admin.patch("/api/admin/settings/oidc", { data: settings })
    ).status(),
    403,
  );
  assert.equal(
    (await patch(settings, { origin: "https://other.invalid" })).status(),
    403,
  );
  assert.equal(
    (
      await patch({ ...settings, clientSecret: "must-not-be-accepted" })
    ).status(),
    400,
  );
  assert.equal(
    (
      await patch({
        ...settings,
        redirectUrl: "https://other.invalid/callback",
      })
    ).status(),
    400,
  );

  browser = await chromium.launch({ headless: true });
  const adminBrowser = await browser.newContext({
    storageState: await admin.storageState(),
    locale: "fr-FR",
    viewport: { width: 1440, height: 1024 },
  });
  const page = await adminBrowser.newPage();
  await page.goto(`${origin}/#admin/authentication`);
  await expect(
    page.getByRole("heading", { name: "Authentification", exact: true }),
  ).toBeVisible();
  await page
    .locator('[name="tenantId"]')
    .fill("11111111-1111-4111-8111-111111111111");
  // Entra asks only for the tenant and the client: the issuer is derived, the name preset.
  await expect(page.locator("[data-derived-issuer]")).toContainText(
    "https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0",
  );
  await expect(page.locator('[name="issuerUrl"]')).toHaveCount(0);
  await expect(page.locator('[name="providerName"]')).toHaveCount(0);
  await expect(page.locator('[name="allowedDomains"]')).toBeHidden();
  await mkdir("reports/screenshots/identity-sso", { recursive: true });
  await page.screenshot({
    path: "reports/screenshots/identity-sso/entra-preset.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.locator('[name="providerKind"]').selectOption("generic");
  await page.locator('[name="providerName"]').fill(settings.providerName);
  await page.locator('[name="issuerUrl"]').fill(issuer);
  await page.locator('[name="clientId"]').fill(clientId);
  await page.getByText("Options avancées", { exact: true }).click();
  await page.locator('[name="allowedDomains"]').fill("scalengi.invalid");
  await page.locator('[name="ssoEnabled"]').check();
  await page.locator('[name="jitProvisioning"]').check();
  assert.equal(
    await page.locator('[name="redirectUrl"]').inputValue(),
    callback,
  );
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await admin.get("/api/auth/oidc/config")).json()).enabled,
    )
    .toBe(true);
  await expect(page.locator('[name="ssoEnabled"]')).toBeChecked();
  assert.equal(
    (await (await fetch("http://127.0.0.1:8795/api/auth/oidc/config")).json())
      .enabled,
    true,
    "a second process reads the updated SSO settings",
  );
  assert.equal(await page.locator('input[name*="secret" i]').count(), 0);
  const captures = "reports/screenshots/identity-sso";
  await mkdir(captures, { recursive: true });
  await page.screenshot({
    path: `${captures}/authentication-light.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.screenshot({
    path: `${captures}/authentication-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(
      async () =>
        (await page.locator('[name="issuerUrl"]').boundingBox())?.width ?? 0,
    )
    .toBeGreaterThan(200);
  await page.screenshot({
    path: `${captures}/authentication-mobile.png`,
    fullPage: true,
    animations: "disabled",
  });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.locator('[name="ssoCurrentPassword"]').scrollIntoViewIfNeeded();
  await expect(
    page.getByRole("button", {
      name: "Confirmer et ouvrir le SSO",
      exact: true,
    }),
  ).toBeInViewport();
  await page.screenshot({
    path: `${captures}/authentication-mobile-link.png`,
    fullPage: true,
    animations: "disabled",
  });
  // The new screen also runs in the pseudo-language; provider values remain user data.
  await page.addInitScript(() =>
    sessionStorage.setItem("scalengi.pseudoLocale", "1"),
  );
  await page.reload();
  await expect(page.locator('[name="issuerUrl"]')).toBeVisible();
  for (const label of await page
    .locator(".settings-content .field > span")
    .allTextContents())
    assert(label.startsWith("⟦"), `Untranslated label: ${label}`);

  const memberBrowser = await browser.newContext({ locale: "fr-FR" });
  const memberPage = await memberBrowser.newPage();
  let callbackUrl;
  memberPage.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/auth/oidc/callback")
      callbackUrl = req.url();
  });
  await memberPage.goto(origin);
  await expect(
    memberPage.getByRole("link", { name: "Se connecter avec SSO de recette" }),
  ).toBeVisible();
  await memberPage.screenshot({
    path: `${captures}/login-sso.png`,
    fullPage: true,
    animations: "disabled",
  });
  await memberPage
    .getByRole("link", { name: "Se connecter avec SSO de recette" })
    .click();
  await expect
    .poll(async () =>
      (await memberBrowser.request.get(`${origin}/api/v1/workspace`)).status(),
    )
    .toBe(200);
  const member = await (
    await memberBrowser.request.get(`${origin}/api/v1/workspace`)
  ).json();
  assert.equal(member.user.email, memberEmail);
  assert.deepEqual(
    member.organizations.map((organization) => organization.id),
    [landing.id],
    "SSO grants only the chosen organization",
  );
  assert.equal(
    (
      await (
        await memberBrowser.request.get(`${origin}/api/auth/administration`)
      ).json()
    ).canManageIdentity,
    false,
  );
  assert.equal(
    (
      await memberBrowser.request.get(`${origin}/api/admin/settings/oidc`)
    ).status(),
    403,
  );
  assert.equal(
    (
      await memberBrowser.request.patch(`${origin}/api/admin/settings/oidc`, {
        data: settings,
        headers: headers(member),
      })
    ).status(),
    403,
  );
  // Only instance administrators create organizations.
  assert.equal(
    (
      await memberBrowser.request.post(`${origin}/api/v1/organizations`, {
        data: { name: "Organisation du membre", metamodel: "empty" },
        headers: headers(member),
      })
    ).status(),
    403,
  );
  assert.equal(
    (
      await memberBrowser.request.get(`${origin}/api/admin/settings/oidc`, {
        headers: {
          "x-role": "admin",
          "x-user-id": owner.user.id,
          "x-organization-id": org.id,
        },
      })
    ).status(),
    403,
  );
  let crossTenant = 0;
  for (const route of routes.filter(
    (entry) =>
      entry.kind === "workspace" &&
      entry.method === "get" &&
      !["Workspace", "Preferences"].includes(entry.operation),
  )) {
    const path = route.path.replaceAll(/\{[^}]+\}/g, randomUUID());
    const response = await memberBrowser.request.get(origin + path, {
      headers: { "x-organization-id": org.id },
    });
    assert(
      [403, 404].includes(response.status()),
      `Foreign read: ${route.path}: ${response.status()}`,
    );
    assert(!(await response.text()).includes(marker));
    crossTenant++;
  }
  // Membership alone must not open a private catalog or its document by known ID.
  await mutation(
    admin,
    owner,
    "/api/v1/members",
    { email: memberEmail, role: "member" },
    org.id,
  );
  for (const path of [
    `/api/v1/catalogs/${catalog.id}`,
    `/api/v1/processes/${privateProcess.id}/document`,
  ]) {
    const response = await memberBrowser.request.get(origin + path, {
      headers: { "x-organization-id": org.id },
    });
    assert(
      [403, 404].includes(response.status()),
      `Private resource inside the organization: ${path}`,
    );
    assert(!(await response.text()).includes(marker));
  }
  const visible = await memberBrowser.request.get(`${origin}/api/v1/catalogs`, {
    headers: { "x-organization-id": org.id },
  });
  assert.equal(visible.status(), 200);
  assert(
    !(await visible.text()).includes(marker),
    "Catalog lists must filter private resource names",
  );
  const replay = await anonymous.get(callbackUrl, { maxRedirects: 0 });
  assert.equal(replay.status(), 303);
  assert(replay.headers().location.startsWith("/?ssoError="));
  const replayCount = tokenRequests;
  const sameBrowserReplay = await memberBrowser.request.get(callbackUrl, {
    maxRedirects: 0,
  });
  assert(sameBrowserReplay.headers().location.includes("oidc_flow_missing"));
  assert.equal(tokenRequests, replayCount);
  const cookie = (await memberBrowser.cookies()).find(
    (item) => item.name === "scalengi_session",
  );
  assert(cookie?.httpOnly && cookie.sameSite === "Lax" && cookie.path === "/");
  assert.equal(
    (await admin.get(`/api/v1/shared/${"0".repeat(64)}`)).status(),
    404,
  );
  // A pending flow is invalidated by a settings change before any code exchange.
  const pending = await context();
  const startResponse = await pending.get(
    "/api/auth/oidc/start?returnTo=https%3A%2F%2Fevil.invalid",
    { maxRedirects: 0 },
  );
  assert.equal(startResponse.status(), 303);
  const authorized = await pending.get(startResponse.headers().location, {
    maxRedirects: 0,
  });
  const countBefore = tokenRequests;
  assert.equal(
    (
      await patch({ ...settings, providerName: "Fournisseur modifié" })
    ).status(),
    200,
  );
  const changed = await pending.get(authorized.headers().location, {
    maxRedirects: 0,
  });
  assert.equal(changed.status(), 303);
  assert(changed.headers().location.includes("oidc_configuration_changed"));
  assert.equal(tokenRequests, countBefore);
  assert.equal((await patch(settings)).status(), 200);
  const wrongIssuer = await context();
  const issuerStart = await wrongIssuer.get("/api/auth/oidc/start", {
    maxRedirects: 0,
  });
  const issuerCode = await wrongIssuer.get(issuerStart.headers().location, {
    maxRedirects: 0,
  });
  const invalidCallback = new URL(issuerCode.headers().location);
  invalidCallback.searchParams.set("iss", "https://foreign.invalid");
  const beforeIssuerCheck = tokenRequests;
  const issuerRefused = await wrongIssuer.get(invalidCallback.toString(), {
    maxRedirects: 0,
  });
  assert(issuerRefused.headers().location.includes("oidc_issuer_invalid"));
  assert.equal(tokenRequests, beforeIssuerCheck);
  // Bad signed claims cannot create a session either.
  badNonce = true;
  const rejected = await context();
  await rejected.get("/api/auth/oidc/start");
  assert.equal((await rejected.get("/api/v1/workspace")).status(), 401);
  badNonce = false;
  assert.equal(
    (
      await patch({
        ...settings,
        localLoginEnabled: false,
        bootstrapAdminEmail: adminEmail,
      })
    ).status(),
    409,
  );
  assert.equal(
    (
      await memberBrowser.request.post(`${origin}/api/auth/logout`, {
        data: {},
        headers: headers(member),
      })
    ).status(),
    204,
  );
  assert.equal(
    (await memberBrowser.request.get(`${origin}/api/v1/workspace`)).status(),
    401,
  );
  await rejected.get("/api/auth/oidc/start");
  assert.equal((await rejected.get("/api/v1/workspace")).status(), 200);
  const revoked = await admin.patch(
    `${identityUrl}/api/admin/users/${member.user.id}`,
    { data: { isActive: false }, headers: headers(owner) },
  );
  assert.equal(revoked.status(), 200);
  assert.equal((await rejected.get("/api/v1/workspace")).status(), 401);
  // Link the original local administrator without replacing its UUID or rights.
  providerAccount = { email: adminEmail, subject: "linked-administrator" };
  assert.equal(
    (
      await admin.post("/api/auth/oidc/link", {
        data: { currentPassword: password },
      })
    ).status(),
    403,
  );
  assert.equal(
    (
      await admin.post("/api/auth/oidc/link", {
        data: { currentPassword: "wrong-password" },
        headers: headers(owner),
      })
    ).status(),
    403,
  );
  // An authenticated local account cannot adopt a different person's SSO identity.
  providerAccount = { email: memberEmail, subject: "sso-member" };
  const mismatchLink = await admin.post("/api/auth/oidc/link", {
    data: { currentPassword: password },
    headers: headers(owner),
  });
  assert.equal(mismatchLink.status(), 200);
  const mismatchResult = await admin.get(
    (await mismatchLink.json()).authorizationUrl,
  );
  assert(mismatchResult.url().includes("ssoError=oidc_link_account_mismatch"));
  providerAccount = { email: adminEmail, subject: "linked-administrator" };
  const accountBefore = await session(admin);
  const linkResult = await admin.post("/api/auth/oidc/link", {
    data: { currentPassword: password },
    headers: headers(owner),
  });
  assert.equal(linkResult.status(), 200);
  const { authorizationUrl } = await linkResult.json();
  await admin.get(authorizationUrl);
  const linked = await session(admin);
  assert.equal(linked.user.id, accountBefore.user.id);
  assert.deepEqual(
    linked.organizations.map((item) => item.id),
    accountBefore.organizations.map((item) => item.id),
  );
  assert.equal(
    (await (await admin.get("/api/auth/administration")).json())
      .canManageIdentity,
    true,
  );
  assert.equal(
    (await adminBrowser.request.get(`${origin}/api/v1/workspace`)).status(),
    401,
    "linking rotates the account session version",
  );
  const ssoOnly = await context();
  await ssoOnly.get("/api/auth/oidc/start");
  assert.equal((await session(ssoOnly)).user.id, linked.user.id);
  const unprovedClient = await admin.patch("/api/admin/settings/oidc", {
    data: {
      ...settings,
      clientId: "unproved-client",
      localLoginEnabled: false,
      bootstrapAdminEmail: adminEmail,
    },
    headers: headers(linked),
  });
  assert.equal(
    unprovedClient.status(),
    409,
    "a link under another client does not prove the new client works",
  );
  const disableLocal = await admin.patch("/api/admin/settings/oidc", {
    data: {
      ...settings,
      localLoginEnabled: false,
      bootstrapAdminEmail: adminEmail,
    },
    headers: headers(linked),
  });
  assert.equal(disableLocal.status(), 200);
  const secondProcessLogin = await anonymous.post(
    "http://127.0.0.1:8795/api/auth/login",
    { data: { email: adminEmail, password }, headers: { origin } },
  );
  assert.equal(
    secondProcessLogin.status(),
    401,
    "a stale process must not allow passwords after local login was disabled",
  );
  assert.equal(
    (await (await fetch("http://127.0.0.1:8795/api/auth/oidc/config")).json())
      .localLoginEnabled,
    false,
  );
  assert.equal(
    (
      await admin.patch("/api/admin/settings/oidc", {
        data: settings,
        headers: headers(linked),
      })
    ).status(),
    200,
  );
  console.log(
    `Identity/SSO passed: ${protectedReads} anonymous reads denied, ${crossTenant} foreign reads denied, private catalog/document/list isolation inside an organization, installation/organization roles isolated, CSRF, secret/body/redirect checks, real code/PKCE/nonce, callback replay and provider changes refused, no implicit organization, logout, account revocation and password-confirmed account linking and mismatch rejection, settings synchronized between processes, Entra preset, light/dark/mobile and pseudo-language.`,
  );
} finally {
  await browser?.close();
  for (const ctx of contexts) await ctx.dispose();
  for (const child of processes.reverse()) {
    child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
  }
  provider.close();
  await once(provider, "close");
}
