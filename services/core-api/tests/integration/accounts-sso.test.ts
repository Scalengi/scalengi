// Accounts and single sign-on. Role assignment by a manager of the
// members, forced password change, administrators of the instance, where single sign-on
// accounts land, feed tokens that follow the password, and the order of the checks.
import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import type { AccessRole, IdentitySession } from "@scalengi/contracts";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import { FixtureIdentityError } from "../support/identity.js";
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const names = [
  "owner",
  "accounts",
  "paul",
  "lea",
  "boss",
  "extra",
  "sso",
  "forced",
] as const;
type Session = IdentitySession & {
  user: IdentitySession["user"] & {
    mustChangePassword?: boolean;
    authProvider?: "local" | "oidc" | "both";
  };
};
const users = names.map((name) => ({
  user: {
    id: randomUUID(),
    email: `accsso-${name}-${randomUUID()}@scalengi.invalid`,
    displayName: `C3 ${name}`,
    isActive: true,
    ...(name === "sso" ? { authProvider: "oidc" } : {}),
  },
  csrfToken: randomUUID(),
  installationProfile: "standard",
})) as Session[];
const [owner, accounts, paul, lea, boss, extra, sso, forced] = users as [
  Session,
  Session,
  Session,
  Session,
  Session,
  Session,
  Session,
  Session,
];
// The identity service of these tests: roles of the instance, passwords and the calls.
const roles = new Map<string, "admin" | "member">(
  users.map((u) => [u.user.id, u === owner ? "admin" : "member"]),
);
const passwords = new Map<string, string>(
  users.map((u) => [u.user.id, "Initial-password-1"]),
);
const identityCalls: string[] = [];
const actorOf = (cookie: string) =>
  users.find((u) => cookie === `scalengi_session=${u.user.id}`);
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = actorOf(cookie);
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      instanceAdmin: (session) => roles.get(session.user.id) === "admin",
      async admin({ method, path, cookie, csrf, body }) {
        const actor = actorOf(cookie);
        identityCalls.push(`${method} ${path}`);
        if (!actor) return { status: 401 };
        if (roles.get(actor.user.id) !== "admin")
          return { status: 403, body: { error: { code: "forbidden" } } };
        if (method === "GET")
          return {
            status: 200,
            body: {
              users: users.map((u) => ({
                id: u.user.id,
                email: u.user.email,
                displayName: u.user.displayName,
                role: roles.get(u.user.id),
                authProvider: u.user.authProvider ?? "local",
                isActive: true,
                lastLoginAt: null,
                createdAt: 1,
                mustChangePassword: u.user.mustChangePassword ?? false,
              })),
            },
          };
        if (csrf !== actor.csrfToken) return { status: 403 };
        const id = path.split("/").at(-1)!;
        const target = users.find((u) => u.user.id === id);
        if (!target) return { status: 404 };
        const input = body as {
          role?: "admin" | "member";
          password?: string;
          authProvider?: "local" | "oidc" | "both";
        };
        if (input.role) {
          if (id === actor.user.id && input.role !== "admin")
            return { status: 403, body: { error: { code: "forbidden" } } };
          const remaining = [...roles.entries()].filter(
            ([user, role]) => role === "admin" && user !== id,
          );
          if (input.role === "member" && remaining.length === 0)
            return { status: 409, body: { error: { code: "last_admin" } } };
          roles.set(id, input.role);
        }
        if (input.authProvider) target.user.authProvider = input.authProvider;
        if (input.password) {
          passwords.set(id, input.password);
          target.user.mustChangePassword = true;
        }
        return {
          status: 200,
          body: {
            id,
            email: target.user.email,
            displayName: target.user.displayName,
            role: roles.get(id),
            authProvider: target.user.authProvider ?? "local",
            isActive: true,
            lastLoginAt: null,
            createdAt: 1,
          },
        };
      },
      async password({ cookie, csrf, body }) {
        const actor = actorOf(cookie);
        if (!actor) return { status: 401 };
        if (csrf !== actor.csrfToken) return { status: 403 };
        const input = body as { currentPassword: string; newPassword: string };
        if (input.currentPassword !== passwords.get(actor.user.id))
          return {
            status: 400,
            body: { error: { code: "invalid_current_password" } },
          };
        if (input.newPassword === input.currentPassword)
          return {
            status: 400,
            body: { error: { code: "password_unchanged" } },
          };
        passwords.set(actor.user.id, input.newPassword);
        actor.user.mustChangePassword = false;
        return { status: 200, body: actor };
      },
    },
  },
);
let organization = "";
let other = "";
let access: AccessRole[] = [];
let accountsRole = "";
let bossRole = "";
const systemRole = (key: string) =>
  access.find((role) => role.systemKey === key)!.id;
function request(
  user: Session,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  org: string | undefined = organization,
) {
  return app.inject({
    url: path.startsWith("/api/") ? path : "/api/v1" + path,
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
async function feed(token: string) {
  const response = await fetch(`${app.base}/odata/v1/$metadata`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
  });
  return response.status;
}
const auditOf = async (action: string, resource: string) =>
  (
    await admin.query(
      "SELECT details FROM audit_events WHERE org_id=$1 AND action=$2 AND resource_id=$3 ORDER BY id DESC",
      [organization, action, resource],
    )
  ).rows as { details: Record<string, unknown> }[];

beforeAll(async () => {
  await database.ready();
  for (const user of users.filter((u) => u !== sso))
    expect(
      (await request(user, "/workspace", "GET", undefined, undefined))
        .statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Comptes C3" },
      undefined,
    )
  ).json().id;
  other = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Autre C3" },
      undefined,
    )
  ).json().id;
  access = (await request(owner, "/access-roles")).json().roles;
  accountsRole = (
    await request(owner, "/access-roles", "POST", {
      name: "Gestion des comptes",
      permissions: ["members.manage", "auth.manage"],
    })
  ).json().id;
  bossRole = (
    await request(owner, "/access-roles", "POST", {
      name: "Réglages et comptes",
      permissions: ["members.manage", "org.settings", "process.read"],
    })
  ).json().id;
  for (const [user, role] of [
    [accounts, accountsRole],
    [paul, systemRole("member")],
    [lea, systemRole("viewer")],
    [boss, bossRole],
    [forced, systemRole("member")],
  ] as const)
    expect(
      (
        await request(owner, "/members", "POST", {
          email: user.user.email,
          role: "member",
          accessRoleId: role,
          roleIds: [],
        })
      ).statusCode,
    ).toBe(200);
}, 30000);
afterAll(async () => {
  await app.close();
  await database.close();
  await admin.query("DELETE FROM instance_sso_provisioning");
  const tables = (
    await admin.query(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='org_id'",
    )
  ).rows.map((r: { table_name: string }) => r.table_name);
  const orgs = [organization, other].filter(Boolean);
  for (let pass = 0; pass < 6; pass++)
    for (const table of tables)
      await admin
        .query(`DELETE FROM ${table} WHERE org_id = ANY($1::uuid[])`, [orgs])
        .catch(() => undefined);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [
    orgs,
  ]);
  await admin.end();
});

it("a manager of the accounts adds, changes, deactivates and removes members, never someone above them", async () => {
  // Membre and Lecteur carry business permissions only: they are assignable.
  const added = await request(accounts, "/members", "POST", {
    email: extra.user.email,
    role: "member",
    accessRoleId: systemRole("member"),
    roleIds: [],
  });
  expect(added.statusCode, added.body).toBe(200);
  expect(
    (
      await request(accounts, `/members/${extra.user.id}`, "PUT", {
        role: "member",
        accessRoleId: systemRole("viewer"),
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  // A role with an administration permission the manager lacks is not.
  const wider = await request(accounts, `/members/${extra.user.id}`, "PUT", {
    role: "member",
    accessRoleId: bossRole,
    roleIds: [],
  });
  expect(wider.statusCode).toBe(403);
  expect(wider.json().error).toBe("ROLE_NOT_ASSIGNABLE");
  // Someone holding such a permission is neither changed, deactivated nor removed.
  for (const attempt of [
    request(accounts, `/members/${boss.user.id}`, "PUT", {
      role: "member",
      accessRoleId: systemRole("viewer"),
      roleIds: [],
    }),
    request(accounts, `/members/${boss.user.id}/active`, "PUT", {
      active: false,
    }),
    request(accounts, `/members/${boss.user.id}`, "DELETE"),
  ]) {
    const response = await attempt;
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe("MEMBER_NOT_MANAGEABLE");
  }
  // Within the rule, deactivation and removal belong to the manager too.
  expect(
    (
      await request(accounts, `/members/${extra.user.id}/active`, "PUT", {
        active: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(accounts, `/members/${extra.user.id}`, "DELETE")).statusCode,
  ).toBe(200);
  // Administrators stay an owner's.
  expect(
    (
      await request(accounts, "/members", "POST", {
        email: extra.user.email,
        role: "admin",
        accessRoleId: null,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(403);
});

it("the administrator role may be named explicitly; any other role with it is explained", async () => {
  const named = await request(owner, "/members", "POST", {
    email: extra.user.email,
    role: "admin",
    accessRoleId: systemRole("admin"),
    roleIds: [],
  });
  expect(named.statusCode, named.body).toBe(200);
  const mismatch = await request(owner, `/members/${extra.user.id}`, "PUT", {
    role: "admin",
    accessRoleId: systemRole("viewer"),
    roleIds: [],
  });
  expect(mismatch.statusCode).toBe(400);
  expect(mismatch.json().error).toBe("ADMIN_ROLE_REQUIRED");
  const governance = await request(owner, `/members/${extra.user.id}`, "PUT", {
    role: "member",
    accessRoleId: systemRole("admin"),
    roleIds: [],
  });
  expect(governance.statusCode).toBe(400);
  expect(governance.json().error).toBe("ADMIN_GOVERNANCE_REQUIRED");
  expect(
    (await request(owner, `/members/${extra.user.id}`, "DELETE")).statusCode,
  ).toBe(200);
});

it("a sign-in mode change is refused by the organization before the identity service is asked", async () => {
  const before = identityCalls.length;
  const refused = await request(
    paul,
    `/members/${lea.user.id}/authentication`,
    "PUT",
    { authProvider: "local", password: "Changement-2026-a" },
  );
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("FORBIDDEN");
  expect(identityCalls.length).toBe(before);
});

it("a password set by an administrator is changed first, and a new password revokes feed tokens", async () => {
  const created = await request(forced, "/odata/tokens", "POST", {
    name: "Tableur",
    expiresInDays: 30,
  });
  expect(created.statusCode, created.body).toBe(200);
  const first = created.json().token as string;
  expect(await feed(first)).toBe(200);
  // The owner sets a password: the account must change it; its tokens are revoked.
  const reset = await request(
    owner,
    `/members/${forced.user.id}/authentication`,
    "PUT",
    { authProvider: "local", password: "Administrateur-2026-a" },
  );
  expect(reset.statusCode, reset.body).toBe(200);
  expect(await feed(first)).toBe(401);
  const [setByAdmin] = await auditOf("member.password_set", forced.user.id);
  expect(setByAdmin?.details["odataTokensRevoked"]).toBe(1);
  expect(forced.user.mustChangePassword).toBe(true);
  // Until then, only the workspace answers; it says why.
  const workspace = await request(
    forced,
    "/workspace",
    "GET",
    undefined,
    undefined,
  );
  expect(workspace.statusCode).toBe(200);
  expect(workspace.json().user.mustChangePassword).toBe(true);
  for (const path of ["/catalogs", "/odata/tokens", "/members"]) {
    const refused = await request(forced, path);
    expect(refused.statusCode, path).toBe(403);
    expect(refused.json().error).toBe("PASSWORD_CHANGE_REQUIRED");
  }
  // The same password again is refused by its own code.
  const same = await request(forced, "/api/auth/password", "POST", {
    currentPassword: "Administrateur-2026-a",
    newPassword: "Administrateur-2026-a",
  });
  expect(same.statusCode).toBe(400);
  expect(same.json().error).toBe("PASSWORD_UNCHANGED");
  const wrong = await request(forced, "/api/auth/password", "POST", {
    currentPassword: "Pas-le-bon-2026-a",
    newPassword: "Personnel-2026-b",
  });
  expect(wrong.json().error).toBe("INVALID_CURRENT_PASSWORD");
  // The change opens the organization again.
  const changed = await request(forced, "/api/auth/password", "POST", {
    currentPassword: "Administrateur-2026-a",
    newPassword: "Personnel-2026-b",
  });
  expect(changed.statusCode, changed.body).toBe(200);
  expect(changed.json().user.mustChangePassword).toBe(false);
  expect((await request(forced, "/catalogs")).statusCode).toBe(200);
  // A token created afterwards is revoked by the account's next change of password.
  const second = (
    await request(forced, "/odata/tokens", "POST", {
      name: "Tableur 2",
      expiresInDays: 30,
    })
  ).json().token as string;
  expect(await feed(second)).toBe(200);
  expect(
    (
      await request(forced, "/api/auth/password", "POST", {
        currentPassword: "Personnel-2026-b",
        newPassword: "Personnel-2026-c",
      })
    ).statusCode,
  ).toBe(200);
  expect(await feed(second)).toBe(401);
});

it("an instance administrator names a second one, never demotes the last one nor themselves, and it is audited", async () => {
  const before = (await request(owner, "/instance/admins")).json();
  expect(before.canManage).toBe(true);
  expect(before.admins.map((a: { id: string }) => a.id)).toEqual([
    owner.user.id,
  ]);
  expect(
    before.candidates.some((c: { id: string }) => c.id === paul.user.id),
  ).toBe(true);
  // Anyone else learns nothing.
  expect((await request(accounts, "/instance/admins")).json()).toEqual({
    canManage: false,
    admins: [],
    candidates: [],
  });
  const refused = await request(
    accounts,
    `/instance/admins/${paul.user.id}`,
    "PUT",
    {
      admin: true,
    },
  );
  expect(refused.statusCode).toBe(403);
  expect(refused.json().error).toBe("IDENTITY_ADMIN_REQUIRED");
  // Never oneself; the last one stays.
  const self = await request(
    owner,
    `/instance/admins/${owner.user.id}`,
    "PUT",
    {
      admin: false,
    },
  );
  expect(self.statusCode).toBe(409);
  expect(self.json().error).toBe("SELF_INSTANCE_ADMIN");
  // Only a member of this organization is promoted from here.
  expect(
    (
      await request(owner, `/instance/admins/${sso.user.id}`, "PUT", {
        admin: true,
      })
    ).statusCode,
  ).toBe(404);
  const promoted = await request(
    owner,
    `/instance/admins/${paul.user.id}`,
    "PUT",
    {
      admin: true,
    },
  );
  expect(promoted.statusCode, promoted.body).toBe(200);
  expect(roles.get(paul.user.id)).toBe("admin");
  expect(await auditOf("instance.admin.granted", paul.user.id)).toHaveLength(1);
  // Paul now demotes the owner, who could no longer demote Paul: one remains.
  expect(
    (
      await request(paul, `/instance/admins/${owner.user.id}`, "PUT", {
        admin: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(roles.get(owner.user.id)).toBe("member");
  expect(await auditOf("instance.admin.revoked", owner.user.id)).toHaveLength(
    1,
  );
  expect(
    (
      await request(paul, `/instance/admins/${owner.user.id}`, "PUT", {
        admin: true,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(owner, `/instance/admins/${paul.user.id}`, "PUT", {
        admin: false,
      })
    ).statusCode,
  ).toBe(200);
  expect([...roles.values()].filter((r) => r === "admin")).toHaveLength(1);
});

it("a single sign-on account joins the chosen organization with the default role, once", async () => {
  // Managers of the members read the setting; only an instance administrator saves it.
  const read = await request(accounts, "/instance/sso-provisioning");
  expect(read.statusCode, read.body).toBe(200);
  expect(read.json().canManage).toBe(false);
  expect(
    (
      await request(accounts, "/instance/sso-provisioning", "PUT", {
        accessRoleId: null,
      })
    ).json().error,
  ).toBe("INSTANCE_ADMIN_REQUIRED");
  // Never the administrator role.
  expect(
    (
      await request(owner, "/instance/sso-provisioning", "PUT", {
        accessRoleId: systemRole("admin"),
      })
    ).statusCode,
  ).toBe(409);
  const saved = await request(owner, "/instance/sso-provisioning", "PUT", {
    accessRoleId: systemRole("member"),
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toMatchObject({
    canManage: true,
    organizationId: organization,
    accessRoleId: systemRole("member"),
    current: true,
  });
  // First sign-in: the account is in the organization, with Membre.
  const first = await request(sso, "/workspace", "GET", undefined, undefined);
  expect(first.statusCode, first.body).toBe(200);
  const joined = first
    .json()
    .organizations.find((o: { id: string }) => o.id === organization);
  expect(joined?.accessRoleId).toBe(systemRole("member"));
  const [event] = await auditOf("member.added", sso.user.id);
  expect(event?.details["via"]).toBe("sso");
  // Removed by an administrator, it does not come back by itself.
  expect(
    (await request(owner, `/members/${sso.user.id}`, "DELETE")).statusCode,
  ).toBe(200);
  const again = await request(sso, "/workspace", "GET", undefined, undefined);
  expect(again.json().organizations).toEqual([]);
  // A password account never joins by itself.
  const local = users.find((u) => u === extra)!;
  const plain = await request(local, "/workspace", "GET", undefined, undefined);
  expect(
    plain
      .json()
      .organizations.some((o: { id: string }) => o.id === organization),
  ).toBe(false);
});

it("never reads every account of the installation, only the ones it needs", () => {
  // Backlog #14: the identity service answers pages of at most 500 accounts. The Core
  // names the members, the address or the administrators it is looking for.
  const reads = identityCalls.filter((call) =>
    call.startsWith("GET /api/admin/users"),
  );
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads)
    expect(read).toMatch(
      /^GET \/api\/admin\/users\?(ids|email|role)=[^&]+&limit=\d+/,
    );
});
