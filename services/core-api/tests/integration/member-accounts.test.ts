import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { AccessRole, IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
// An instance administrator creates the sign-in account of a new member from
// the Users page (password chosen or generated, or single sign-on), and changes how
// another member signs in, never their own mode.
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const session = (name: string) =>
  ({
    user: {
      id: randomUUID(),
      email: `accounts-${name}-${randomUUID()}@scalengi.invalid`,
      displayName: `Accounts ${name}`,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }) as IdentitySession;
// owner, coadmin and operator are instance administrators; lead owns an organization but
// is not. operator is a plain member whose access role grants users management.
const [owner, coadmin, member, lead, outsider, operator] = [
  "owner",
  "coadmin",
  "member",
  "lead",
  "outsider",
  "operator",
].map(session) as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const sessions = [owner, coadmin, member, lead, outsider, operator];
const instanceAdmins = new Set([
  owner.user.id,
  coadmin.user.id,
  operator.user.id,
]);
type Stored = {
  id: string;
  email: string;
  displayName: string;
  role: string;
  authProvider: string;
  isActive: boolean;
  password: string | null;
};
// The identity service of these tests: its account administration only.
const accounts = new Map<string, Stored>(
  sessions.map((s) => [
    s.user.id,
    {
      id: s.user.id,
      email: s.user.email,
      displayName: s.user.displayName,
      role: instanceAdmins.has(s.user.id) ? "admin" : "member",
      authProvider: "local",
      isActive: true,
      password: "Initial-password-1",
    },
  ]),
);
let ssoEnabled = false;
const writes: { method: string; path: string; body: unknown }[] = [];
const publicUser = (a: Stored) => ({
  id: a.id,
  email: a.email,
  displayName: a.displayName,
  role: a.role,
  authProvider: a.authProvider,
  isActive: a.isActive,
  lastLoginAt: null,
  createdAt: 1,
});
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = sessions.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      async admin({ method, path, cookie, csrf, body }) {
        const actor = sessions.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!actor) return { status: 401 };
        if (!instanceAdmins.has(actor.user.id))
          return { status: 403, body: { error: { code: "forbidden" } } };
        if (method === "GET")
          return {
            status: 200,
            body: { users: [...accounts.values()].map(publicUser) },
          };
        if (csrf !== actor.csrfToken) return { status: 403 };
        writes.push({ method, path, body });
        const input = body as Record<string, string | undefined>;
        const provider = input["authProvider"];
        if (provider && provider !== "local" && !ssoEnabled)
          return { status: 400, body: { error: { code: "oidc_disabled" } } };
        if (input["password"] && input["password"].length < 12)
          return { status: 400, body: { error: { code: "weak_password" } } };
        if (method === "POST") {
          const email = String(input["email"]);
          if ([...accounts.values()].some((a) => a.email === email))
            return { status: 409, body: { error: { code: "email_exists" } } };
          const created: Stored = {
            id: randomUUID(),
            email,
            displayName: String(input["displayName"]),
            role: String(input["role"]),
            authProvider: String(provider),
            isActive: true,
            password: input["password"] ?? null,
          };
          accounts.set(created.id, created);
          return { status: 201, body: publicUser(created) };
        }
        const id = path.split("/").at(-1)!;
        const target = accounts.get(id);
        if (!target) return { status: 404 };
        if (id === actor.user.id && provider !== target.authProvider)
          return { status: 403, body: { error: { code: "forbidden" } } };
        if (provider) target.authProvider = provider;
        if (provider === "oidc") target.password = null;
        if (input["password"]) target.password = input["password"];
        return { status: 200, body: publicUser(target) };
      },
    },
  },
);
let organization: string;
let other: string;
let memberRole: AccessRole;
let otherMemberRole: AccessRole;
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: unknown,
  org: string | undefined = organization,
) {
  return app.inject({
    url: "/api/v1" + path,
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: `scalengi_session=${user.user.id}`,
      origin,
      "x-csrf-token": user.csrfToken,
      ...(org ? { "x-organization-id": org } : {}),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
  });
}
const add = (
  email: string,
  account?: Record<string, string>,
  user = owner,
  org = organization,
  role = memberRole,
) =>
  request(
    user,
    "/members",
    "POST",
    {
      email,
      role: "member",
      accessRoleId: role.id,
      roleIds: [],
      ...(account ? { account } : {}),
    },
    org,
  );
const newcomer = () => `newcomer-${randomUUID()}@scalengi.invalid`;
const memberIds = async () =>
  (
    (await request(owner, "/members")).json() as {
      members: { id: string; name: string; email: string }[];
    }
  ).members;
beforeAll(async () => {
  await database.ready();
  for (const user of sessions)
    expect(
      (await request(user, "/workspace", "GET", undefined, undefined))
        .statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Comptes" },
      undefined,
    )
  ).json().id;
  other = (
    await request(
      lead,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Comptes sans administration" },
      undefined,
    )
  ).json().id;
  memberRole = (
    (await request(owner, "/access-roles")).json().roles as AccessRole[]
  ).find((role) => role.systemKey === "member")!;
  otherMemberRole = (
    (await request(lead, "/access-roles", "GET", undefined, other)).json()
      .roles as AccessRole[]
  ).find((role) => role.systemKey === "member")!;
  for (const user of [coadmin, member])
    expect((await add(user.user.email)).statusCode).toBe(200);
  // The second instance administrator is an owner too: owners' modes need an owner.
  expect(
    (
      await request(owner, `/members/${coadmin.user.id}`, "PUT", {
        role: "owner",
        accessRoleId: null,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const org of [organization, other])
    for (const table of [
      "audit_events",
      "role_members",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [org],
      );
  await admin.query(
    "DELETE FROM access_roles WHERE org_id=$1 AND system_key IS NULL",
    [organization],
  );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    [...accounts.keys()],
  ]);
  await admin.end();
});

it("keeps refusing an unknown address when no account is asked for", async () => {
  const response = await add(newcomer());
  expect(response.statusCode).toBe(404);
  expect(response.json().error).toBe("ACCOUNT_NOT_REGISTERED");
});

it("creates a password account with a password chosen by the administrator", async () => {
  const email = newcomer();
  const before = writes.length;
  const response = await add(email, {
    displayName: "Compte technique",
    authProvider: "local",
    password: "Technique-2026!",
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    ok: true,
    accountCreated: true,
    temporaryPassword: null,
  });
  expect(writes.length).toBe(before + 1);
  const stored = [...accounts.values()].find((a) => a.email === email)!;
  expect(stored).toMatchObject({
    role: "member",
    authProvider: "local",
    password: "Technique-2026!",
  });
  const listed = (await memberIds()).find((m) => m.id === stored.id);
  expect(listed).toMatchObject({ email, name: "Compte technique" });
  const audit = await admin.query(
    "SELECT details FROM audit_events WHERE org_id=$1 AND action='member.added' AND resource_id=$2",
    [organization, stored.id],
  );
  expect(audit.rows[0].details).toMatchObject({
    accountCreated: true,
    authProvider: "local",
  });
  expect(JSON.stringify(audit.rows[0].details)).not.toContain("Technique");
});

it("generates a temporary password, shown once, when none is chosen", async () => {
  const email = newcomer();
  const response = await add(email, {
    displayName: "Nouvelle personne",
    authProvider: "local",
  });
  expect(response.statusCode).toBe(200);
  const { temporaryPassword } = response.json() as {
    temporaryPassword: string;
  };
  expect(temporaryPassword).toMatch(
    /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/,
  );
  expect([...accounts.values()].find((a) => a.email === email)!.password).toBe(
    temporaryPassword,
  );
});

it("offers single sign-on accounts only once single sign-on is configured", async () => {
  const email = newcomer();
  const refused = await add(email, {
    displayName: "Personne SSO",
    authProvider: "oidc",
  });
  expect(refused.statusCode).toBe(400);
  expect(refused.json().error).toBe("SSO_NOT_CONFIGURED");
  expect((await memberIds()).some((m) => m.email === email)).toBe(false);
  ssoEnabled = true;
  try {
    const created = await add(email, {
      displayName: "Personne SSO",
      authProvider: "oidc",
    });
    expect(created.json()).toEqual({
      ok: true,
      accountCreated: true,
      temporaryPassword: null,
    });
    expect([...accounts.values()].find((a) => a.email === email)).toMatchObject(
      { authProvider: "oidc", password: null },
    );
  } finally {
    ssoEnabled = false;
  }
});

it("adds an existing account that never opened Scalengi as it is", async () => {
  const existing: Stored = {
    id: randomUUID(),
    email: newcomer(),
    displayName: "Déjà là",
    role: "member",
    authProvider: "local",
    isActive: true,
    password: "Existing-pass-1",
  };
  accounts.set(existing.id, existing);
  const before = writes.length;
  const response = await add(existing.email, {
    displayName: "Ignoré",
    authProvider: "local",
  });
  expect(response.json()).toEqual({
    ok: true,
    accountCreated: false,
    temporaryPassword: null,
  });
  expect(writes.length).toBe(before);
  expect((await memberIds()).find((m) => m.id === existing.id)?.name).toBe(
    "Déjà là",
  );
});

it("never reaches the identity service without the organization rights or instance administration", async () => {
  const before = writes.length;
  const forbidden = await add(
    newcomer(),
    { displayName: "Refusé", authProvider: "local" },
    member,
  );
  expect(forbidden.statusCode).toBe(403);
  expect(forbidden.json().error).toBe("FORBIDDEN");
  const notInstanceAdmin = await add(
    newcomer(),
    { displayName: "Refusé", authProvider: "local" },
    lead,
    other,
    otherMemberRole,
  );
  expect(notInstanceAdmin.statusCode).toBe(403);
  expect(notInstanceAdmin.json().error).toBe("IDENTITY_ADMIN_REQUIRED");
  expect(writes.length).toBe(before);
});

it("lists the sign-in modes of this organization's members to instance administrators only", async () => {
  const listed = (await request(owner, "/members/authentication")).json() as {
    canManage: boolean;
    accounts: { id: string; authProvider: string }[];
  };
  expect(listed.canManage).toBe(true);
  const ids = listed.accounts.map((a) => a.id);
  expect(ids).toContain(member.user.id);
  expect(ids).not.toContain(outsider.user.id);
  expect(ids).not.toContain(lead.user.id);
  const hidden = (
    await request(lead, "/members/authentication", "GET", undefined, other)
  ).json();
  expect(hidden).toEqual({ canManage: false, accounts: [] });
  expect((await request(member, "/members/authentication")).statusCode).toBe(
    403,
  );
});

it("refuses to change one's own sign-in mode, before the identity service", async () => {
  const before = writes.length;
  const response = await request(
    owner,
    `/members/${owner.user.id}/authentication`,
    "PUT",
    { authProvider: "oidc" },
  );
  expect(response.statusCode).toBe(403);
  expect(response.json().error).toBe("SELF_AUTHENTICATION");
  expect(writes.length).toBe(before);
  expect(accounts.get(owner.user.id)!.authProvider).toBe("local");
});

it("lets another administrator change the mode, audited, with a password when leaving single sign-on", async () => {
  ssoEnabled = true;
  try {
    const toSso = await request(
      coadmin,
      `/members/${owner.user.id}/authentication`,
      "PUT",
      { authProvider: "oidc" },
    );
    expect(toSso.statusCode).toBe(200);
    expect(toSso.json()).toEqual({
      authProvider: "oidc",
      temporaryPassword: null,
    });
    expect(accounts.get(owner.user.id)!.authProvider).toBe("oidc");
    const audit = await admin.query(
      "SELECT actor_id,details FROM audit_events WHERE org_id=$1 AND action='member.authentication_changed' AND resource_id=$2",
      [organization, owner.user.id],
    );
    expect(audit.rows[0]).toMatchObject({
      actor_id: coadmin.user.id,
      details: { before: "local", after: "oidc" },
    });
    const back = await request(
      coadmin,
      `/members/${owner.user.id}/authentication`,
      "PUT",
      { authProvider: "local" },
    );
    const { temporaryPassword } = back.json() as { temporaryPassword: string };
    expect(temporaryPassword).toHaveLength(19);
    expect(accounts.get(owner.user.id)!.password).toBe(temporaryPassword);
  } finally {
    ssoEnabled = false;
  }
});

it("resets a member's password to one the administrator chose", async () => {
  const response = await request(
    owner,
    `/members/${member.user.id}/authentication`,
    "PUT",
    { authProvider: "local", password: "Nouveau-mot-2026" },
  );
  expect(response.json()).toEqual({
    authProvider: "local",
    temporaryPassword: null,
  });
  expect(accounts.get(member.user.id)!.password).toBe("Nouveau-mot-2026");
  const audit = await admin.query(
    "SELECT details FROM audit_events WHERE org_id=$1 AND action='member.password_set' AND resource_id=$2",
    [organization, member.user.id],
  );
  // The member had no feed token to revoke.
  expect(audit.rows[0].details).toEqual({
    authProvider: "local",
    odataTokensRevoked: 0,
  });
  expect(JSON.stringify(audit.rows[0].details)).not.toContain("Nouveau");
  const weak = await request(
    owner,
    `/members/${member.user.id}/authentication`,
    "PUT",
    { authProvider: "local", password: "short" },
  );
  expect(weak.statusCode).toBe(400);
});

it("refuses a target outside the organization", async () => {
  const response = await request(
    owner,
    `/members/${outsider.user.id}/authentication`,
    "PUT",
    { authProvider: "local" },
  );
  expect(response.statusCode).toBe(404);
  expect(accounts.get(outsider.user.id)!.authProvider).toBe("local");
});

it("changes sign-in modes only with auth.manage, even for an instance administrator", async () => {
  const users = (
    await request(owner, "/access-roles", "POST", {
      name: "Utilisateurs",
      permissions: ["process.read", "members.manage"],
    })
  ).json().id as string;
  expect((await add(operator.user.email)).statusCode).toBe(200);
  expect(
    (
      await request(owner, `/members/${operator.user.id}`, "PUT", {
        role: "member",
        accessRoleId: users,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  // The Users page still opens, without sign-in modes to change.
  expect((await request(operator, "/members/authentication")).json()).toEqual({
    canManage: false,
    accounts: [],
  });
  const before = writes.length;
  const refused = await request(
    operator,
    `/members/${member.user.id}/authentication`,
    "PUT",
    { authProvider: "local", password: "Operateur-2026-a" },
  );
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("FORBIDDEN");
  expect(writes.length).toBe(before);
  expect(
    (
      await request(owner, `/access-roles/${users}`, "PUT", {
        name: "Utilisateurs",
        permissions: ["process.read", "members.manage", "auth.manage"],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(operator, "/members/authentication")).json().canManage,
  ).toBe(true);
  const accepted = await request(
    operator,
    `/members/${member.user.id}/authentication`,
    "PUT",
    { authProvider: "local", password: "Operateur-2026-b" },
  );
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect(accounts.get(member.user.id)!.password).toBe("Operateur-2026-b");
});
