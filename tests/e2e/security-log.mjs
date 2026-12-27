// Security log of the instance: real Rust identity + Core + PostgreSQL and the web screen.
// Run by scripts/test-sso.py, on its throwaway databases.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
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
const origin = "http://127.0.0.1:8198";
const identityUrl = "http://127.0.0.1:8796";
const captures = resolve("reports/screenshots/security-log");
const setupToken = randomUUID() + randomUUID();
const password = "Aa1!" + randomUUID();
const changed = "Bb2!" + randomUUID();
const wrong = "Wrong-" + randomUUID();
const run = randomUUID();
const adminEmail = `journal-admin-${run}@scalengi.invalid`;
const memberEmail = `journal-member-${run}@scalengi.invalid`;
const unknownEmail = `journal-nobody-${run}@scalengi.invalid`;
const journal = "/api/admin/security-events";
const retention = "/api/admin/settings/security-retention";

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
async function client() {
  const value = await playwrightRequest.newContext({
    baseURL: origin,
    userAgent: "Recette journal",
  });
  contexts.push(value);
  return value;
}
const signIn = (ctx, email, secret) =>
  ctx.post("/api/auth/login", {
    data: { email, password: secret },
    headers: { origin },
  });
async function session(ctx) {
  const response = await ctx.get("/api/v1/workspace");
  assert.equal(response.status(), 200);
  return response.json();
}
const headers = (account) => ({ origin, "x-csrf-token": account.csrfToken });
try {
  await start(
    `${process.env.CARGO_TARGET_DIR ?? "target"}/debug/scalengi-identity-api`,
    {
      SCALENGI_AUTH_DATABASE_URL:
        process.env.SCALENGI_IDENTITY_TEST_APP_DATABASE_URL,
      SCALENGI_AUTH_BIND: "127.0.0.1:8796",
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
      PORT: "8198",
      WEB_ROOT: resolve("apps/web/dist"),
    },
    `${origin}/health/ready`,
  );
  const admin = await client();
  const registered = await admin.post(`${identityUrl}/api/auth/register`, {
    headers: { origin },
    data: {
      email: adminEmail,
      displayName: "Camille Responsable",
      password,
      setupToken,
    },
  });
  assert.equal(registered.status(), 200, await registered.text());
  const owner = await session(admin);
  const created = await admin.post(`${identityUrl}/api/admin/users`, {
    headers: headers(owner),
    data: {
      email: memberEmail,
      displayName: "Lou Terrain",
      password,
      role: "member",
      authProvider: "local",
    },
  });
  assert.equal(created.status(), 201, await created.text());
  const organization = await admin.post("/api/v1/organizations", {
    data: { name: `Journal ${run}`, metamodel: "empty", locale: "fr" },
    headers: headers(owner),
  });
  assert.equal(organization.status(), 200);

  // The answer never says which of the two was wrong; the journal does.
  const stranger = await client();
  const answers = [];
  for (const [email, secret] of [
    [memberEmail, wrong],
    [unknownEmail, wrong],
  ]) {
    const refused = await signIn(stranger, email, secret);
    answers.push([refused.status(), (await refused.json()).code]);
  }
  assert.deepEqual(answers[0], answers[1]);
  const member = await client();
  const signedIn = await signIn(member, memberEmail, password);
  assert.equal(signedIn.status(), 200);
  const renewed = await member.post("/api/auth/password", {
    data: { currentPassword: password, newPassword: changed },
    headers: headers(await signedIn.json()),
  });
  assert.equal(renewed.status(), 200, await renewed.text());
  const memberSession = await session(member);

  // Rights: nobody, a member, then an organization owner who is not the administrator.
  assert.equal((await stranger.get(journal)).status(), 401);
  assert.equal((await member.get(journal)).status(), 403);
  assert.equal((await member.get(retention)).status(), 403);
  for (const [path, method, data] of [
    [`${journal}/export`, "post", {}],
    [retention, "patch", { days: 0 }],
  ]) {
    assert.equal(
      (
        await member[method](path, { data, headers: headers(memberSession) })
      ).status(),
      403,
      path,
    );
    assert.equal(
      (await admin[method](path, { data, headers: { origin } })).status(),
      403,
      `${path} without a CSRF token`,
    );
  }
  for (const query of [
    "limit=101",
    "before=abc",
    "outcome=maybe",
    "from=yesterday",
    "unknown=1",
    "limit=5&limit=6",
  ])
    assert.equal((await admin.get(`${journal}?${query}`)).status(), 400, query);

  const read = async (query) => {
    const response = await admin.get(
      `${journal}?${new URLSearchParams(query)}`,
    );
    assert.equal(response.status(), 200, JSON.stringify(query));
    return response.json();
  };
  const refusals = (
    await read({ search: run, family: "signin", outcome: "failure" })
  ).events;
  assert.deepEqual(
    refusals.map((event) => [event.subjectEmail, event.reason]),
    [
      [unknownEmail, "unknown_account"],
      [memberEmail, "wrong_password"],
    ],
  );
  // Origin as the Core saw it, not as a client could claim it.
  assert.equal(refusals[0].clientAddress, "127.0.0.1");
  assert.equal(refusals[0].userAgent, "Recette journal");
  assert.match(refusals[0].requestId, /^[0-9a-f-]{36}$/);
  const forged = await stranger.post("/api/auth/login", {
    data: { email: unknownEmail, password: wrong },
    headers: {
      origin,
      "x-scalengi-client-address": "203.0.113.9",
      "x-scalengi-user-agent": "forged",
    },
  });
  assert.notEqual(forged.status(), 200);
  const [latest] = (await read({ search: unknownEmail, limit: "1" })).events;
  assert.equal(latest.clientAddress, "127.0.0.1");
  assert.equal(latest.userAgent, "Recette journal");
  // Pages follow each other without a gap or a repeat.
  const first = await read({ limit: "2" });
  const second = await read({ limit: "2", before: first.nextCursor });
  const both = await read({ limit: "4" });
  assert.deepEqual([...first.events, ...second.events], both.events);
  assert.equal(
    (await read({ to: "2020-01-01T00:00:00Z" })).events.length,
    0,
    "period",
  );
  const bad = await admin.patch(retention, {
    data: { days: 12 },
    headers: headers(owner),
  });
  assert.equal(bad.status(), 400, "the last 30 days cannot be removed");

  // The screen, for the administrator of the instance.
  await mkdir(captures, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async (ctx) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: await ctx.storageState(),
      locale: "fr-FR",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };
  const page = await open(admin);
  await page.goto(`${origin}/#admin`);
  await page
    .getByRole("navigation", { name: "Administration", exact: true })
    .getByText("Journal de sécurité", { exact: true })
    .click();
  await expect(page).toHaveURL(/#admin\/security$/);
  const rows = page
    .getByRole("grid", { name: "Journal de sécurité", exact: true })
    .getByRole("row")
    .filter({ has: page.getByRole("gridcell") });
  await expect(rows.filter({ hasText: unknownEmail }).first()).toContainText(
    "Aucun compte à cette adresse",
  );
  await expect(
    rows.filter({ hasText: "Mot de passe incorrect" }).first(),
  ).toContainText("Lou Terrain");
  await page.screenshot({
    path: resolve(captures, "desktop.png"),
    animations: "disabled",
  });
  await rows.filter({ hasText: "Mot de passe incorrect" }).first().click();
  const detail = page.getByRole("complementary", {
    name: "Détail de l’événement",
  });
  await expect(detail.getByText(memberEmail)).toBeVisible();
  await expect(detail.getByText("Personne n’était connecté")).toBeVisible();
  await expect(detail.getByText("signin.failed")).toBeVisible();
  await page.screenshot({
    path: resolve(captures, "detail.png"),
    animations: "disabled",
  });
  await detail
    .getByRole("button", { name: "Fermer Détail de l’événement" })
    .click();
  await page.getByLabel("Résultat", { exact: true }).selectOption("failure");
  await expect(rows.filter({ hasText: "Connexion réussie" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "Connexion refusée" })).not.toHaveCount(
    0,
  );
  await page.getByLabel("Période", { exact: true }).selectOption("custom");
  await page.getByLabel("Au", { exact: true }).fill("2020-01-01");
  await expect(page.getByText("Aucun événement.")).toBeVisible();
  await page.getByLabel("Période", { exact: true }).selectOption("day");
  await expect(rows.filter({ hasText: unknownEmail })).not.toHaveCount(0);
  // Export: the filtered events only, then its own trace.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Exporter", exact: true }).click(),
  ]);
  assert.match(
    download.suggestedFilename(),
    /^journal-securite-\d{4}-\d{2}-\d{2}\.csv$/,
  );
  const csv = await readFile(await download.path(), "utf8");
  assert(
    csv.includes(unknownEmail) && csv.includes('"Mot de passe incorrect"'),
  );
  assert(!csv.includes('"signin.succeeded"'));
  await page.getByLabel("Résultat", { exact: true }).selectOption("");
  await expect(rows.first()).toContainText("Journal de sécurité exporté");
  // Retention: one to twenty-nine days never leaves the browser.
  await page
    .getByRole("button", { name: "Conservation du journal", exact: true })
    .click();
  const panel = page.getByRole("complementary", {
    name: "Conservation du journal",
    exact: true,
  });
  const days = panel.getByLabel("Durée de conservation (jours)");
  await days.fill("12");
  await panel.getByRole("button", { name: "Enregistrer" }).click();
  assert.equal(
    await days.evaluate((input) => input.validity.customError),
    true,
  );
  await days.fill("400");
  await panel.getByRole("button", { name: "Enregistrer" }).click();
  await expect(
    panel.getByText("Les événements sont conservés 400 jours."),
  ).toBeVisible();
  await expect(rows.first()).toContainText("Durée de conservation modifiée");
  await page.screenshot({
    path: resolve(captures, "retention.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: resolve(captures, "mobile.png"),
    animations: "disabled",
  });
  // A member without the role neither sees the tab nor opens it by its address.
  const other = await open(member);
  await other.goto(`${origin}/#admin/security`);
  await expect(
    other.getByText("Journal de sécurité", { exact: true }),
  ).toHaveCount(0);
  assert.deepEqual(errors, []);

  // No secret anywhere: neither in the journal nor in the container log.
  const everything = await admin.post(`${journal}/export`, {
    data: {},
    headers: headers(owner),
  });
  assert.equal(everything.status(), 200);
  const dump = await everything.text();
  for (const secret of [
    password,
    changed,
    wrong,
    setupToken,
    owner.csrfToken,
  ]) {
    assert(!dump.includes(secret), "secret in the journal");
    assert(!logs.includes(secret), "secret in the log");
  }
  assert(!logs.includes(unknownEmail), "address in the log");
  console.log(
    "Security log passed: instance administrators only, worded refusals with the real origin, identical public answers, filters, pages, export and its trace, bounded retention, no secret recorded, phone width.",
  );
} finally {
  await browser?.close();
  for (const ctx of contexts) await ctx.dispose();
  for (const child of processes.reverse()) {
    child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
  }
}
