import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";

const url = process.env["TEST_DATABASE_URL"];
if (!url) throw new Error("Disposable PostgreSQL required");
const origin = "http://localhost";
const correctPassword = "Correct-password-42!";
const database = createDatabase(url);
const session = (email: string) =>
  ({
    user: {
      id: randomUUID(),
      email,
      displayName: "Fixture",
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }) as IdentitySession;
const dependencies = {
  database,
  origin,
  identity: {
    async ready() {},
    async session(): Promise<IdentitySession> {
      throw new FixtureIdentityError(401, "UNAUTHORIZED");
    },
    login: (email: string, password: string) =>
      password === correctPassword ? session(email) : null,
  },
};
// The fixture peer is trusted, so each test chooses its client address.
const config = { TRUSTED_PROXY_IPS: "127.0.0.1" };
let first: Awaited<ReturnType<typeof createApp>>;
let second: Awaited<ReturnType<typeof createApp>>;

beforeAll(async () => {
  first = await createApp(config, dependencies);
  second = first;
});
afterAll(async () => {
  await first.close();
  if (second !== first) await second.close();
  await database.close();
});

async function login(
  instance: typeof first,
  client: string,
  email: string,
  password: string,
) {
  const response = await instance.inject({
    url: "/api/auth/login",
    method: "POST",
    headers: { origin, "x-forwarded-for": client },
    payload: { email, password },
  });
  return response.statusCode;
}
const account = () => `limit-${randomUUID()}@scalengi.invalid`;
// Sign-ins per address, wide enough for a company behind one
// address; each account keeps its own delay (and the identity service its lock).
const loginBudget = 60;
const wrong = "Wrong-password-42!";

it("delays the attacker's address without locking out the real user", async () => {
  const email = account();
  for (let attempt = 0; attempt < 5; attempt += 1)
    expect(await login(first, "198.51.100.7", email, wrong)).toBe(401);
  // The delay is shared by every instance, and even the right password waits.
  expect(await login(second, "198.51.100.7", email, correctPassword)).toBe(429);
  expect(await login(first, "198.51.100.8", email, correctPassword)).toBe(200);
});

it("treats a differently cased address as the same account", async () => {
  const email = account();
  for (let attempt = 0; attempt < 5; attempt += 1)
    expect(await login(first, "198.51.100.9", email, wrong)).toBe(401);
  expect(await login(first, "198.51.100.9", email.toUpperCase(), wrong)).toBe(
    429,
  );
});

it("forgets earlier failures after a successful login", async () => {
  const email = account();
  for (let attempt = 0; attempt < 4; attempt += 1)
    expect(await login(first, "198.51.100.10", email, wrong)).toBe(401);
  expect(await login(first, "198.51.100.10", email, correctPassword)).toBe(200);
  for (let attempt = 0; attempt < 4; attempt += 1)
    expect(await login(first, "198.51.100.10", email, wrong)).toBe(401);
});

it("shares the network budget across the requests of one API", async () => {
  for (let attempt = 0; attempt < loginBudget; attempt += 1)
    expect(
      await login(
        attempt % 2 ? first : second,
        "198.51.100.11",
        account(),
        correctPassword,
      ),
    ).toBe(200);
  expect(await login(first, "198.51.100.11", account(), correctPassword)).toBe(
    429,
  );
  expect(await login(second, "198.51.100.12", account(), correctPassword)).toBe(
    200,
  );
});

it("counts a whole IPv6 /64 as one client", async () => {
  for (let attempt = 0; attempt < loginBudget; attempt += 1)
    expect(
      await login(
        first,
        `2001:db8:0:1::${(attempt + 1).toString(16)}`,
        account(),
        correctPassword,
      ),
    ).toBe(200);
  expect(
    await login(first, "2001:db8:0:1::ff", account(), correctPassword),
  ).toBe(429);
  expect(
    await login(first, "2001:db8:0:2::1", account(), correctPassword),
  ).toBe(200);
});
