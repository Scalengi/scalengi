// Second factor of accounts with a password (ADR 0063): real Rust identity + Core +
// PostgreSQL and the web screens. Run by scripts/test-sso.py, on its throwaway databases.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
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
const captures = resolve("reports/screenshots/second-factor");
const setupToken = randomUUID() + randomUUID();
const password = "Aa1!" + randomUUID();
const changed = "Bb2!" + randomUUID();
const run = randomUUID();
const adminEmail = `factor-admin-${run}@scalengi.invalid`;
const memberEmail = `factor-member-${run}@scalengi.invalid`;
const encryptionKey = randomBytes(32).toString("hex");
/** What an authenticator application does (RFC 6238). */
function code(secret, step = Math.floor(Date.now() / 30_000)) {
  const bits = [...secret.replace(/\s/g, "")]
    .map((c) =>
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
        .indexOf(c)
        .toString(2)
        .padStart(5, "0"),
    )
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", key).update(counter).digest();
  const value = hash.readUInt32BE(hash[19] & 15) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}
/** A code works once: the next one is accepted up to 30 seconds early. */
const nextCode = (secret) => code(secret, Math.floor(Date.now() / 30_000) + 1);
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
      SCALENGI_AUTH_ENCRYPTION_KEY: encryptionKey,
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
  const setup = await client();
  const registered = await setup.post(`${identityUrl}/api/auth/register`, {
    headers: { origin },
    data: {
      email: adminEmail,
      displayName: "Camille Responsable",
      password,
      setupToken,
    },
  });
  assert.equal(registered.status(), 200, await registered.text());
  const owner = await signIn(setup, adminEmail, password);
  const organization = await setup.post("/api/v1/organizations", {
    data: { name: `Factor ${run}`, metamodel: "empty", locale: "fr" },
    headers: headers(owner),
  });
  assert.equal(organization.status(), 200, await organization.text());
  const organizationId = (await organization.json()).id;
  const added = await setup.post("/api/v1/members", {
    data: {
      email: memberEmail,
      role: "member",
      account: { displayName: "Lou Terrain", authProvider: "local", password },
    },
    headers: { ...headers(owner), "x-organization-id": organizationId },
  });
  assert.equal(added.status(), 200, await added.text());
  const member = await client();
  const memberSession = await signIn(member, memberEmail, password);
  const renewed = await member.post("/api/auth/password", {
    data: { currentPassword: password, newPassword: changed },
    headers: headers(memberSession),
  });
  assert.equal(renewed.status(), 200, await renewed.text());
  const memberAccount = await renewed.json();
  assert.equal(await status(member), 200);

  await mkdir(captures, { recursive: true });
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const open = async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "fr-FR",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    return page;
  };
  const capture = (page, name) =>
    page.screenshot({
      path: resolve(captures, `${name}.png`),
      animations: "disabled",
    });
  const button = (scope, name) =>
    scope.getByRole("button", { name, exact: true });
  const typePassword = async (page, email, secret) => {
    await page.getByLabel("Adresse e-mail").fill(email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(secret);
    await button(page, "Se connecter").click();
  };
  const secretOf = async (scope) => {
    await scope.getByText("Je ne peux pas scanner").click();
    return scope.locator(".second-factor-secret").innerText();
  };

  // Mon compte: the administrator turns the second factor on.
  const page = await open();
  await typePassword(page, adminEmail, password);
  const account = page.locator("dialog.account-settings-window");
  const card = account.locator("#account-second-factor");
  const openAccount = async () => {
    await page.locator("summary[data-account-anchor]").click();
    await button(page, "Mon compte").click();
    await card.scrollIntoViewIfNeeded();
  };
  await openAccount();
  await expect(card.getByRole("status")).toHaveText("Désactivé.");
  await capture(page, "account-off");
  await button(card, "Activer le second facteur").click();
  const dialog = page.getByRole("dialog", {
    name: "Activer le second facteur",
  });
  await dialog.getByLabel("Mot de passe actuel").fill(password);
  await button(dialog, "Continuer").click();
  await expect(dialog.getByRole("img")).toBeVisible();
  await capture(page, "enrolment");
  const secret = await secretOf(dialog);
  await dialog.locator("[name=firstCode]").fill("000000");
  await button(dialog, "Activer").click();
  await expect(
    dialog.getByText(/Code incorrect ou déjà utilisé/),
  ).toBeVisible();
  await dialog.locator("[name=firstCode]").fill(code(secret));
  await button(dialog, "Activer").click();
  await expect(dialog.locator(".recovery-codes li")).toHaveCount(10);
  const codes = await dialog.locator(".recovery-codes code").allInnerTexts();
  assert.equal(new Set(codes).size, 10);
  await capture(page, "recovery-codes");
  await button(dialog, "J’ai gardé mes codes").click();
  await expect(card.getByRole("status")).toContainText("Activé depuis le");
  await expect(card).toContainText("10 codes de récupération restants.");
  await capture(page, "account-on");

  // The sign-in: a right password is no longer enough, a wrong code signs nobody in.
  const login = (value) =>
    setup.post("/api/auth/login", {
      data: { email: adminEmail, password, ...(value ? { code: value } : {}) },
      headers: { origin },
    });
  for (const [value, expected] of [
    [undefined, "SECOND_FACTOR_REQUIRED"],
    ["000000", "SECOND_FACTOR_INVALID"],
  ]) {
    const response = await login(value);
    assert.equal(response.status(), 401);
    assert.equal((await response.json()).error, expected);
    assert.equal(response.headers()["set-cookie"], undefined);
  }
  const other = await open();
  await typePassword(other, adminEmail, password);
  const field = other.getByLabel("Code de vérification");
  await expect(field).toBeVisible();
  await expect(other.getByRole("alert")).toHaveCount(0);
  await capture(other, "sign-in-code");
  await field.fill("000000");
  await button(other, "Se connecter").click();
  await expect(other.getByRole("alert")).toContainText("Code incorrect");
  await field.fill(nextCode(secret));
  await button(other, "Se connecter").click();
  await expect(other.locator("summary[data-account-anchor]")).toBeVisible();
  // A recovery code replaces the device, once.
  assert.equal((await login(codes[0])).status(), 200);
  assert.equal((await login(codes[0])).status(), 401);

  // Required of everyone: the member already signed in enrols before anything else.
  await page.goto(`${origin}/#admin/authentication`);
  await page.reload();
  const requirement = page.locator("#second-factor-requirement");
  await requirement
    .getByLabel("Second facteur obligatoire")
    .selectOption("everyone");
  await requirement.scrollIntoViewIfNeeded();
  await capture(page, "requirement");
  await page
    .getByRole("button", { name: /^Enregistrer/ })
    .locator("visible=true")
    .first()
    .click();
  await expect(requirement.getByRole("status")).toHaveText(
    "Réglage enregistré.",
  );
  const refused = await member.get("/api/v1/members", {
    headers: { "x-organization-id": organizationId },
  });
  assert.equal(refused.status(), 403);
  assert.equal(
    (await refused.json()).error,
    "SECOND_FACTOR_ENROLMENT_REQUIRED",
  );
  const forced = await open();
  await typePassword(forced, memberEmail, changed);
  await expect(
    forced.getByRole("heading", { name: "Activez votre second facteur" }),
  ).toBeVisible();
  await capture(forced, "required");
  await forced.getByLabel("Mot de passe actuel").fill(changed);
  await button(forced, "Continuer").click();
  await forced.setViewportSize({ width: 390, height: 844 });
  const memberSecret = await secretOf(forced);
  await expect
    .poll(() =>
      forced.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await capture(forced, "required-mobile");
  await forced.locator("[name=firstCode]").fill(code(memberSecret));
  await button(forced, "Activer").click();
  await expect(forced.locator(".recovery-codes li")).toHaveCount(10);
  await button(forced, "J’ai gardé mes codes").click();
  await forced.setViewportSize({ width: 1440, height: 900 });
  await expect(forced.locator("summary[data-account-anchor]")).toBeVisible();
  // Required, it cannot be turned off.
  const forbidden = await forced.evaluate(
    async ([currentPassword, value]) => {
      const workspace = await (await fetch("/api/v1/workspace")).json();
      const response = await fetch("/api/auth/second-factor/disable", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": workspace.csrfToken,
        },
        body: JSON.stringify({ currentPassword, code: value }),
      });
      return (await response.json()).error;
    },
    [changed, nextCode(memberSecret)],
  );
  assert.equal(forbidden, "SECOND_FACTOR_MANDATORY");

  // A lost device: the administrator resets it, every session of the account ends.
  await page.goto(`${origin}/#admin/members`);
  await page.reload();
  await page
    .getByText("Lou Terrain", { exact: true })
    .locator("visible=true")
    .first()
    .click();
  await button(page, "Réinitialiser le second facteur").click();
  await expect(
    page.getByText("Réinitialiser le second facteur de Lou Terrain ?"),
  ).toBeVisible();
  await capture(page, "member-reset");
  await page
    .getByRole("group")
    .getByRole("button", { name: "Réinitialiser le second facteur" })
    .click();
  await expect(
    page.getByText("Second facteur réinitialisé, sessions fermées."),
  ).toBeVisible();
  assert.equal(await status(member), 401);
  const back = await signIn(member, memberEmail, changed);
  assert.equal(back.user.mustEnrolSecondFactor, true);
  assert.notEqual(memberAccount.csrfToken, back.csrfToken);

  // Everything is in the security log, without any code or secret.
  const journal = await page.evaluate(async () =>
    (
      await fetch("/api/admin/security-events?family=second_factor&limit=50")
    ).json(),
  );
  const actions = new Set(journal.events.map((event) => event.action));
  for (const action of ["enabled", "recovery_used", "reset"])
    assert(actions.has(`second_factor.${action}`), [...actions].join());
  const signins = await page.evaluate(async () =>
    (
      await fetch(
        "/api/admin/security-events?family=signin&outcome=failure&limit=50",
      )
    ).json(),
  );
  assert(signins.events.some((event) => event.reason === "wrong_code"));
  assert.deepEqual(errors, []);
  const written = logs + JSON.stringify([journal, signins]);
  for (const value of [
    password,
    changed,
    encryptionKey,
    secret,
    memberSecret,
    ...codes,
  ])
    assert(
      !written.includes(value) &&
        !written.includes(value.replace(/[\s-]/g, "")),
      "secret in the log",
    );
  console.log(
    "Second factor passed: enrolment, recovery codes, sign-in with a missing, wrong, right and recovery code, requirement on an open session, reset by an administrator, security log, phone width.",
  );
} finally {
  await browser?.close();
  for (const ctx of contexts) await ctx.dispose();
  for (const child of processes.reverse()) {
    child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
  }
}
