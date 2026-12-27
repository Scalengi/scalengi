// Open sessions of an account (backlog #68): real Rust identity + Core + PostgreSQL and
// the web screens. Run by scripts/test-sso.py, on its throwaway databases.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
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
  assert.equal(url.hostname, "127.0.0.1");
  assert(
    ports.includes(url.port),
    "Only disposable test databases are allowed",
  );
}
const origin = "http://127.0.0.1:8199";
const identityUrl = "http://127.0.0.1:8797";
const captures = resolve("reports/screenshots/account-sessions");
const setupToken = randomUUID() + randomUUID();
const password = "Aa1!" + randomUUID();
const changed = "Bb2!" + randomUUID();
const run = randomUUID();
const adminEmail = `sessions-admin-${run}@scalengi.invalid`;
const memberEmail = `sessions-member-${run}@scalengi.invalid`;
const laptopAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const phoneAgent =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const desktopAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

const processes = [];
const contexts = [];
let browser;
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^(SCALENGI_AUTH_|SCALENGI_OIDC_|SCALENGI_INSTALLATION_|SCALENGI_DEMO_|DATABASE_URL$|IDENTITY_URL$|PUBLIC_ORIGIN$|WEB_ROOT$|SCALENGI_EXTENSIONS$)/.test(
        key,
      ),
  ),
);
let logs = "";
async function start(binary, env, health) {
  const child = spawn(resolve(binary), [], {
    env: { ...environment, ...env, RUST_LOG: "info" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(child);
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => (logs += chunk));
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Process exited: ${logs}`);
    try {
      if ((await fetch(health)).ok) return;
    } catch {
      /* Startup only. */
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("Fixture startup timed out");
}
async function client(userAgent) {
  const value = await playwrightRequest.newContext({
    baseURL: origin,
    userAgent,
  });
  contexts.push(value);
  return value;
}
const signIn = async (ctx, email, secret) => {
  const response = await ctx.post("/api/auth/login", {
    data: { email, password: secret },
    headers: { origin },
  });
  assert.equal(response.status(), 200, await response.text());
  return response.json();
};
const status = async (ctx) => (await ctx.get("/api/v1/workspace")).status();
const headers = (account) => ({ origin, "x-csrf-token": account.csrfToken });
try {
  await start(
    `${process.env.CARGO_TARGET_DIR ?? "target"}/debug/scalengi-identity-api`,
    {
      SCALENGI_AUTH_DATABASE_URL:
        process.env.SCALENGI_IDENTITY_TEST_APP_DATABASE_URL,
      SCALENGI_AUTH_BIND: "127.0.0.1:8797",
      SCALENGI_AUTH_ALLOWED_ORIGINS: origin,
      SCALENGI_AUTH_COOKIE_SECURE: "false",
      SCALENGI_AUTH_BOOTSTRAP_TOKEN: setupToken,
    },
    `${identityUrl}/health`,
  );
  await start(
    `${process.env.CARGO_TARGET_DIR ?? "target"}/debug/scalengi-core-api`,
    {
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      IDENTITY_URL: identityUrl,
      PUBLIC_ORIGIN: origin,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8199",
      WEB_ROOT: resolve("apps/web/dist"),
    },
    `${origin}/health/ready`,
  );
  const laptop = await client(laptopAgent);
  const registered = await laptop.post(`${identityUrl}/api/auth/register`, {
    headers: { origin },
    data: {
      email: adminEmail,
      displayName: "Camille Responsable",
      password,
      setupToken,
    },
  });
  assert.equal(registered.status(), 200, await registered.text());
  // A session registered directly at the identity service, then one through the Core.
  const owner = await signIn(laptop, adminEmail, password);
  const organization = await laptop.post("/api/v1/organizations", {
    data: { name: `Sessions ${run}`, metamodel: "empty", locale: "fr" },
    headers: headers(owner),
  });
  assert.equal(organization.status(), 200, await organization.text());
  const organizationId = (await organization.json()).id;
  const added = await laptop.post("/api/v1/members", {
    data: {
      email: memberEmail,
      role: "member",
      account: {
        displayName: "Lou Terrain",
        authProvider: "local",
        password,
      },
    },
    headers: { ...headers(owner), "x-organization-id": organizationId },
  });
  assert.equal(added.status(), 200, await added.text());
  const member = await client(desktopAgent);
  const memberSession = await signIn(member, memberEmail, password);
  const renewed = await member.post("/api/auth/password", {
    data: { currentPassword: password, newPassword: changed },
    headers: headers(memberSession),
  });
  assert.equal(renewed.status(), 200, await renewed.text());
  const memberAccount = await renewed.json();
  assert.equal(await status(member), 200);

  const phone = await client(phoneAgent);
  await signIn(phone, adminEmail, password);
  assert.equal(await status(phone), 200);
  assert.equal(await status(laptop), 200);

  // The list: this browser marked, the others named, never a cookie value.
  const list = async (ctx) => {
    const response = await ctx.get("/api/auth/sessions");
    assert.equal(response.status(), 200);
    return (await response.json()).sessions;
  };
  const sessions = await list(laptop);
  assert.equal(sessions.length, 2, JSON.stringify(sessions));
  const here = sessions.find((session) => session.current);
  const there = sessions.find((session) => !session.current);
  assert.equal(here.userAgent, laptopAgent);
  assert.equal(there.userAgent, phoneAgent);
  assert.equal(there.clientAddress, "127.0.0.1");
  const cookies = (await laptop.storageState()).cookies.map((c) => c.value);
  for (const session of sessions)
    assert(!cookies.some((value) => value.includes(session.id)));
  // Rights and the security token.
  assert.equal(
    (
      await laptop.delete(`/api/auth/sessions/${there.id}`, {
        headers: { origin },
      })
    ).status(),
    403,
    "without the security token",
  );
  assert.equal(
    (
      await laptop.delete(`/api/auth/sessions/${here.id}`, {
        headers: headers(owner),
      })
    ).status(),
    400,
    "the current session signs out instead",
  );
  assert.equal(
    (
      await laptop.delete("/api/auth/sessions/not-a-session", {
        headers: headers(owner),
      })
    ).status(),
    404,
  );
  assert.equal(
    (
      await member.delete(`/api/auth/sessions/${there.id}`, {
        headers: headers(memberAccount),
      })
    ).status(),
    404,
    "another account's session is not found",
  );
  assert.equal(await status(phone), 200);

  // Mon compte: close the phone from the laptop.
  await mkdir(captures, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (ctx, userAgent) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: await ctx.storageState(),
      locale: "fr-FR",
      userAgent,
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };
  const page = await open(laptop, laptopAgent);
  await page.goto(`${origin}/#processes`);
  await page.locator("summary[data-account-anchor]").click();
  await page.getByRole("button", { name: "Mon compte", exact: true }).click();
  const account = page.locator("dialog.account-settings-window");
  const card = account.locator("#account-sessions");
  await expect(
    card.getByRole("heading", { name: "Sessions ouvertes" }),
  ).toBeVisible();
  const items = card.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "Cette session" })).toContainText(
    "Safari sur macOS",
  );
  await expect(items.filter({ hasText: "Chrome sur Android" })).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: resolve(captures, "desktop.png"),
    animations: "disabled",
  });
  await card
    .getByRole("button", { name: "Fermer la session Chrome sur Android" })
    .click();
  await expect(card.getByText("Fermer cette session ?")).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "confirm.png"),
    animations: "disabled",
  });
  await card.getByRole("button", { name: "Fermer", exact: true }).click();
  await expect(card.getByRole("status")).toHaveText("1 session fermée.");
  await expect(items).toHaveCount(1);
  assert.equal(await status(phone), 401, "the phone is signed out");
  // The page and the API context share one session, which stays signed in.
  assert.equal(await status(laptop), 200);

  // Close all others: a new phone session and the laptop API context end, the page stays.
  const phoneAgain = await client(phoneAgent);
  await signIn(phoneAgain, adminEmail, password);
  assert.equal(await status(phoneAgain), 200);
  await page.reload();
  await page.locator("summary[data-account-anchor]").click();
  await page.getByRole("button", { name: "Mon compte", exact: true }).click();
  await card
    .getByRole("button", { name: "Fermer toutes les autres sessions" })
    .click();
  await card
    .getByRole("group")
    .getByRole("button", { name: "Fermer toutes les autres sessions" })
    .click();
  await expect(card.getByRole("status")).toHaveText(/session(s)? fermée/);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("Cette session");
  assert.equal(await status(phoneAgain), 401);
  assert.equal(
    await status(laptop),
    401,
    "the old cookie of this browser no longer works",
  );
  await page.reload();
  await expect(page.locator("summary[data-account-anchor]")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("summary[data-account-anchor]").click();
  await page.getByRole("button", { name: "Mon compte", exact: true }).click();
  await card.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "mobile.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 900 });

  // An instance administrator closes every session of a member, from Membres.
  const memberId = memberAccount.user.id;
  assert.equal(
    (
      await member.post(`/api/admin/users/${owner.user.id}/sessions/close`, {
        data: {},
        headers: headers(memberAccount),
      })
    ).status(),
    403,
    "a member closes no one's sessions",
  );
  await page.goto(`${origin}/#admin/members`);
  // Mon compte is a dialog: a new address does not close it.
  await page.reload();
  await page
    .getByText("Lou Terrain", { exact: true })
    .locator("visible=true")
    .first()
    .click();
  await page
    .getByRole("button", { name: "Fermer toutes ses sessions" })
    .click();
  await expect(
    page.getByText("Fermer toutes les sessions de Lou Terrain ?"),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "member.png"),
    animations: "disabled",
  });
  await page
    .getByRole("group")
    .getByRole("button", { name: "Fermer toutes ses sessions" })
    .click();
  await expect(page.getByText("1 session fermée.")).toBeVisible();
  assert.equal(await status(member), 401, "the member is signed out");
  assert.notEqual(memberId, owner.user.id);
  // The member signs in again.
  const memberAgain = await client(desktopAgent);
  await signIn(memberAgain, memberEmail, changed);
  assert.equal(await status(memberAgain), 200);

  // Every close is in the security journal.
  const journal = await page.evaluate(async () =>
    (await fetch("/api/admin/security-events?family=session&limit=20")).json(),
  );
  const actions = journal.events.map((event) => event.action);
  for (const action of [
    "session.revoked",
    "session.others_revoked",
    "session.revoked_by_admin",
  ])
    assert(actions.includes(action), `${action} in ${actions}`);
  const revoked = journal.events.find((e) => e.action === "session.revoked");
  assert.equal(revoked.details.browser, phoneAgent);
  assert.deepEqual(errors, []);
  for (const secret of [password, changed, setupToken])
    assert(!logs.includes(secret), "secret in the log");
  console.log(
    "Account sessions passed: list with this browser marked, close one, close the others, an administrator closes a member's sessions, security token and rights, journal, phone width.",
  );
} finally {
  await browser?.close();
  for (const ctx of contexts) await ctx.dispose();
  for (const child of processes.reverse()) {
    child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
  }
}
