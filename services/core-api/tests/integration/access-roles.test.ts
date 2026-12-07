import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { createApp } from "../rust-app.js";
import { createDatabase } from "../support/database.js";
import type { AccessRole, IdentitySession } from "@scalengi/contracts";
import { FixtureIdentityError } from "../support/identity.js";
// Access roles and permissions (ADR 0032): defaults, ceilings, custom roles and escalation.
const url = process.env["TEST_DATABASE_URL"];
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
if (!url || !adminUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const database = createDatabase(url);
const admin = new pg.Pool({ connectionString: adminUrl });
const users = ["owner", "member", "viewer", "delegate", "outsider"].map(
  (name) => ({
    user: {
      id: randomUUID(),
      email: `roles-${name}-${randomUUID()}@scalengi.invalid`,
      displayName: name,
      isActive: true,
    },
    csrfToken: randomUUID(),
    installationProfile: "standard",
  }),
) as IdentitySession[];
const [owner, member, viewer, delegate, outsider] = users as [
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
  IdentitySession,
];
const origin = "http://localhost";
const app = await createApp(
  {},
  {
    database,
    origin,
    identity: {
      async ready() {},
      async session(cookie) {
        const value = users.find(
          (u) => cookie === `scalengi_session=${u.user.id}`,
        );
        if (!value) throw new FixtureIdentityError(401, "UNAUTHORIZED");
        return value;
      },
      async relay() {
        throw new Error("No identity relay in this isolated API fixture");
      },
    },
  },
);
async function request(
  user: IdentitySession,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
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
let organization: string | undefined;
let foreign: string;
let roles: Record<"admin" | "member" | "viewer", AccessRole>;
let available: string[];
// Clients send only permissions this installation offers (the Core edition has no extension).
const offered = (keys: readonly string[]) =>
  keys.filter((key) => available.includes(key));
const accessOf = async (user: IdentitySession) =>
  (
    (await request(user, "/workspace", "GET", undefined, undefined)).json()
      .organizations as {
      id: string;
      accessRoleId: string;
      accessRole: { name: string; systemKey: string | null } | null;
      permissions: string[];
    }[]
  ).find((entry) => entry.id === organization)!;
beforeAll(async () => {
  await database.ready();
  for (const user of users)
    expect(
      (await request(user, "/workspace", "GET", undefined, undefined))
        .statusCode,
    ).toBe(200);
  organization = (
    await request(
      owner,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Rôles d’accès" },
      undefined,
    )
  ).json().id;
  foreign = (
    await request(
      outsider,
      "/organizations",
      "POST",
      { metamodel: "empty", name: "Rôles étrangers" },
      undefined,
    )
  ).json().id;
  const body = (await request(owner, "/access-roles")).json();
  available = body.available;
  const listed = body.roles as AccessRole[];
  roles = Object.fromEntries(
    listed.filter((r) => r.systemKey).map((r) => [r.systemKey, r]),
  ) as typeof roles;
  for (const [user, accessRoleId] of [
    [member, null],
    [viewer, roles.viewer.id],
    [delegate, null],
  ] as const)
    expect(
      (
        await request(user === delegate ? owner : owner, "/members", "POST", {
          email: user.user.email,
          role: "member",
          accessRoleId,
          roleIds: [],
        })
      ).statusCode,
    ).toBe(200);
}, 20000);
afterAll(async () => {
  await app.close();
  await database.close();
  for (const org of [organization, foreign])
    for (const table of [
      "audit_events",
      "favorites",
      "process_permissions",
      "processes",
      "catalog_permissions",
      "categories",
      "catalogs",
      "memberships",
      "organizations",
    ])
      await admin.query(
        `DELETE FROM ${table} WHERE ${table === "organizations" ? "id" : "org_id"}=$1`,
        [org],
      );
  await admin.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
    users.map((u) => u.user.id),
  ]);
  await admin.end();
});

it("creates the three system roles with reproducible defaults", async () => {
  const body = (await request(owner, "/access-roles")).json();
  expect(body.roles.map((r: AccessRole) => r.systemKey)).toEqual([
    "admin",
    "member",
    "viewer",
  ]);
  // D2: the administrator stores nothing and holds everything.
  expect(roles.admin.permissions).toEqual([]);
  expect(offered(roles.member.permissions)).toEqual(
    [...body.defaults.member].sort(),
  );
  expect(roles.member.permissions).toContain("process.edit");
  expect(roles.member.permissions).not.toContain("inventory.edit");
  expect(roles.viewer.permissions).toContain("process.read");
  expect(roles.viewer.permissions).not.toContain("process.edit");
  expect(body.available).toEqual(
    expect.arrayContaining(["process.read", "roles.manage"]),
  );
  expect(roles.admin.memberCount).toBe(1);
});

it("exposes each account's role and effective permissions", async () => {
  const ownAccess = await accessOf(owner);
  expect(ownAccess.accessRoleId).toBe(roles.admin.id);
  expect(ownAccess.accessRole).toEqual({
    name: roles.admin.name,
    systemKey: "admin",
    renamed: false,
  });
  expect((await accessOf(viewer)).accessRole?.systemKey).toBe("viewer");
  expect(ownAccess.permissions).toEqual(
    (await request(owner, "/access-roles")).json().available,
  );
  expect((await accessOf(member)).accessRoleId).toBe(roles.member.id);
  const viewerAccess = await accessOf(viewer);
  expect(viewerAccess.accessRoleId).toBe(roles.viewer.id);
  expect(viewerAccess.permissions).toEqual(roles.viewer.permissions);
  const listed = (await request(owner, "/members")).json().members as {
    id: string;
    accessRoleId: string;
  }[];
  expect(listed.find((m) => m.id === viewer.user.id)?.accessRoleId).toBe(
    roles.viewer.id,
  );
});

it("keeps role administration to its holders and inside the organization", async () => {
  expect((await request(member, "/access-roles")).statusCode).toBe(403);
  expect((await request(outsider, "/access-roles")).statusCode).toBe(403);
  expect(
    (
      await request(
        outsider,
        `/access-roles/${roles.member.id}`,
        "PUT",
        {
          name: "Membre",
          permissions: [],
        },
        foreign,
      )
    ).statusCode,
  ).toBe(404);
  // The administrator governance level never pairs with another role.
  expect(
    (
      await request(owner, `/members/${member.user.id}`, "PUT", {
        role: "admin",
        accessRoleId: roles.viewer.id,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(400);
});

it("caps resource grants with the viewer role (D4)", async () => {
  const catalog = (
    await request(owner, "/catalogs", "POST", { name: "Catalogue plafonné" })
  ).json().id;
  const process = (
    await request(owner, `/catalogs/${catalog}/processes`, "POST", {
      name: "Processus plafonné",
      status: "active",
    })
  ).json().id;
  for (const user of [viewer, member])
    expect(
      (
        await request(owner, `/catalogs/${catalog}/permissions`, "POST", {
          userId: user.user.id,
          permission: "manage",
        })
      ).statusCode,
    ).toBe(200);
  expect(
    (
      await request(owner, `/processes/${process}/permissions`, "POST", {
        userId: viewer.user.id,
        permission: "edit",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(viewer, `/catalogs/${catalog}`)).json().catalog.permission,
  ).toBe("view");
  expect(
    (await request(member, `/catalogs/${catalog}`)).json().catalog.permission,
  ).toBe("manage");
  const context = (
    await request(viewer, `/processes/${process}/context`)
  ).json();
  expect(context.editable).toBe(false);
  expect(context.manageable).toBe(false);
  expect(
    (await request(member, `/processes/${process}/context`)).json().editable,
  ).toBe(true);
  expect(
    (
      await request(viewer, `/catalogs/${catalog}/processes`, "POST", {
        name: "Refusé",
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(viewer, `/processes/${process}/versions`, "POST", {
        requestId: randomUUID(),
        processVersion: 1,
        documentRevision: 0,
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (await request(viewer, `/processes/${process}/permissions`)).statusCode,
  ).toBe(403);
  expect(
    (await request(viewer, "/catalogs", "POST", { name: "Non" })).statusCode,
  ).toBe(403);
  // Version flags follow `process.versions`, independently of editing and sharing.
  const versionFlags = async (user: IdentitySession) => {
    const body = (await request(user, `/processes/${process}/versions`)).json();
    return { editable: body.editable, manageable: body.manageable };
  };
  // A reader does not see the versions at all.
  expect(
    (await request(viewer, `/processes/${process}/versions`)).statusCode,
  ).toBe(403);
  expect(await versionFlags(member)).toEqual({
    editable: true,
    manageable: true,
  });
  const editor = (
    await request(owner, "/access-roles", "POST", {
      name: "Éditeur sans versions",
      permissions: ["process.read", "process.edit", "process.share"],
    })
  ).json().id as string;
  await request(owner, `/members/${member.user.id}`, "PUT", {
    role: "member",
    accessRoleId: editor,
    roleIds: [],
  });
  expect(
    (await request(member, `/processes/${process}/context`)).json().editable,
  ).toBe(true);
  expect(await versionFlags(member)).toEqual({
    editable: false,
    manageable: false,
  });
  await request(owner, `/members/${member.user.id}`, "PUT", {
    role: "member",
    accessRoleId: roles.member.id,
    roleIds: [],
  });
  expect(
    (await request(owner, `/access-roles/${editor}`, "DELETE")).statusCode,
  ).toBe(200);
});

it("manages custom roles without locking the organization (D2, D3)", async () => {
  const created = await request(owner, "/access-roles", "POST", {
    name: "Exporteur",
    permissions: ["process.read", "process.export", "process.read"],
  });
  expect(created.statusCode).toBe(200);
  const exporter = created.json().id as string;
  for (const [body, status] of [
    [{ name: "Inconnu", permissions: ["process.fly"] }, 400],
    [{ name: "exporteur", permissions: [] }, 409],
  ] as const)
    expect(
      (await request(owner, "/access-roles", "POST", body)).statusCode,
    ).toBe(status);
  expect(
    (
      await request(owner, `/access-roles/${roles.admin.id}`, "PUT", {
        name: "Administrateur",
        permissions: [],
      })
    ).statusCode,
  ).toBe(403);
  for (const system of [roles.admin, roles.member, roles.viewer])
    expect(
      (await request(owner, `/access-roles/${system.id}`, "DELETE")).statusCode,
    ).toBe(403);
  // Membre is renamed by an administrator, its key stays; the
  // default name brings the translated label back.
  expect(
    (
      await request(owner, `/access-roles/${roles.member.id}`, "PUT", {
        name: "Renommé",
        permissions: [...offered(roles.member.permissions), "inventory.edit"],
      })
    ).statusCode,
  ).toBe(200);
  const afterEdit = (await request(owner, "/access-roles")).json()
    .roles as AccessRole[];
  const editedMember = afterEdit.find((r) => r.id === roles.member.id)!;
  expect(editedMember).toMatchObject({
    name: "Renommé",
    systemKey: "member",
    renamed: true,
  });
  expect(editedMember.permissions).toContain("inventory.edit");
  expect((await accessOf(member)).permissions).toContain("inventory.edit");
  expect((await accessOf(member)).accessRole).toEqual({
    name: "Renommé",
    systemKey: "member",
    renamed: true,
  });
  await request(owner, `/access-roles/${roles.member.id}`, "PUT", {
    name: roles.member.name,
    permissions: offered(roles.member.permissions),
  });
  // A role in use cannot be deleted; once empty it can.
  await request(owner, `/members/${member.user.id}`, "PUT", {
    role: "member",
    accessRoleId: exporter,
    roleIds: [],
  });
  expect((await accessOf(member)).permissions).toEqual([
    "process.export",
    "process.read",
  ]);
  // The organization switcher shows the access role, not the governance level.
  expect((await accessOf(member)).accessRole).toEqual({
    name: "Exporteur",
    systemKey: null,
    renamed: false,
  });
  expect(
    (await request(owner, `/access-roles/${exporter}`, "DELETE")).statusCode,
  ).toBe(409);
  await request(owner, `/members/${member.user.id}`, "PUT", {
    role: "member",
    accessRoleId: null,
    roleIds: [],
  });
  expect((await accessOf(member)).accessRoleId).toBe(roles.member.id);
  expect(
    (await request(owner, `/access-roles/${exporter}`, "DELETE")).statusCode,
  ).toBe(200);
});

it("lets a delegate manage roles and members without escalating", async () => {
  const delegated = (
    await request(owner, "/access-roles", "POST", {
      name: "Responsable des accès",
      permissions: ["process.read", "members.manage", "roles.manage"],
    })
  ).json().id as string;
  await request(owner, `/members/${delegate.user.id}`, "PUT", {
    role: "member",
    accessRoleId: delegated,
    roleIds: [],
  });
  expect((await request(delegate, "/access-roles")).statusCode).toBe(200);
  // Within their own permissions: allowed.
  const narrow = await request(delegate, "/access-roles", "POST", {
    name: "Lecture seule",
    permissions: ["process.read"],
  });
  expect(narrow.statusCode).toBe(200);
  // Beyond them, for a role or for an assignment (including their own): refused.
  expect(
    (
      await request(delegate, "/access-roles", "POST", {
        name: "Trop large",
        permissions: ["process.read", "org.settings"],
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(delegate, `/access-roles/${delegated}`, "PUT", {
        name: "Responsable des accès",
        permissions: [
          "process.read",
          "members.manage",
          "roles.manage",
          "process.edit",
        ],
      })
    ).statusCode,
  ).toBe(403);
  // The system roles are an administrator's; on a custom role,
  // a delegate keeps what it does not hold and takes away only what it could hand out.
  const systemEdit = await request(
    delegate,
    `/access-roles/${roles.member.id}`,
    "PUT",
    { name: roles.member.name, permissions: offered(roles.member.permissions) },
  );
  expect(systemEdit.statusCode).toBe(403);
  expect(systemEdit.json().error).toBe("SYSTEM_ROLE_ADMIN_ONLY");
  const editors = (
    await request(owner, "/access-roles", "POST", {
      name: "Rédaction",
      permissions: ["process.read", "process.edit"],
    })
  ).json().id as string;
  const withoutEdit = await request(
    delegate,
    `/access-roles/${editors}`,
    "PUT",
    {
      name: "Rédaction",
      permissions: ["process.read"],
    },
  );
  expect(withoutEdit.statusCode).toBe(403);
  expect(withoutEdit.json().error).toBe("ROLE_RIGHTS_NOT_HELD");
  expect(
    (
      await request(delegate, `/access-roles/${editors}`, "PUT", {
        name: "Rédaction et lecture",
        permissions: ["process.read", "process.edit"],
      })
    ).statusCode,
  ).toBe(200);
  // A delegate keeps their own access role.
  const ownRole = await request(
    delegate,
    `/members/${delegate.user.id}`,
    "PUT",
    {
      role: "member",
      accessRoleId: null,
      roleIds: [],
    },
  );
  expect(ownRole.statusCode).toBe(409);
  expect(ownRole.json().error).toBe("SELF_ROLE_CHANGE");
  expect((await accessOf(delegate)).accessRoleId).toBe(delegated);
  expect(
    (
      await request(member, `/members/${viewer.user.id}`, "PUT", {
        role: "member",
        accessRoleId: roles.member.id,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(403);
  // Any role without an administration permission the delegate
  // lacks is assignable, business permissions included (Membre here).
  expect(
    (
      await request(delegate, `/members/${viewer.user.id}`, "PUT", {
        role: "member",
        accessRoleId: narrow.json().id,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(delegate, `/members/${viewer.user.id}`, "PUT", {
        role: "member",
        accessRoleId: roles.member.id,
        roleIds: [],
      })
    ).statusCode,
  ).toBe(200);
  const settings = (
    await request(owner, "/access-roles", "POST", {
      name: "Réglages",
      permissions: ["process.read", "org.settings"],
    })
  ).json().id as string;
  const wider = await request(delegate, `/members/${viewer.user.id}`, "PUT", {
    role: "member",
    accessRoleId: settings,
    roleIds: [],
  });
  expect(wider.statusCode).toBe(403);
  expect(wider.json().error).toBe("ROLE_NOT_ASSIGNABLE");
  expect(
    (await request(delegate, "/organization", "PUT", { name: "Pris" }))
      .statusCode,
  ).toBe(403);
  await request(owner, `/members/${viewer.user.id}`, "PUT", {
    role: "member",
    accessRoleId: roles.viewer.id,
    roleIds: [],
  });
});

it("deactivates a member without removing them, then reactivates them", async () => {
  // A member without members.manage cannot deactivate anyone.
  expect(
    (
      await request(member, `/members/${viewer.user.id}/active`, "PUT", {
        active: false,
      })
    ).statusCode,
  ).toBe(403);
  // Never oneself; an owner is always active, also in the database.
  const self = await request(owner, `/members/${owner.user.id}/active`, "PUT", {
    active: false,
  });
  expect(self.statusCode).toBe(409);
  expect(self.json().error).toBe("SELF_DEACTIVATION");
  await expect(
    admin.query(
      "UPDATE memberships SET deactivated_at=now() WHERE org_id=$1 AND user_id=$2",
      [organization, owner.user.id],
    ),
  ).rejects.toThrow(/membership_owner_active/);

  expect((await request(viewer, "/catalogs")).statusCode).toBe(200);
  expect(
    (
      await request(owner, `/members/${viewer.user.id}/active`, "PUT", {
        active: false,
      })
    ).statusCode,
  ).toBe(200);
  // The membership, its role and its functions stay, marked inactive.
  const listed = (await request(owner, "/members")).json().members as {
    id: string;
    active: boolean;
    accessRoleId: string;
  }[];
  expect(listed.find((m) => m.id === viewer.user.id)).toMatchObject({
    active: false,
    accessRoleId: roles.viewer.id,
  });
  // From the next request: refused everywhere in the organization, gone from the workspace.
  for (const path of ["/catalogs", "/members", "/access-roles", "/inventories"])
    expect((await request(viewer, path)).statusCode).toBe(403);
  expect(await accessOf(viewer)).toBeUndefined();
  const audit = await admin.query(
    "SELECT action FROM audit_events WHERE org_id=$1 AND resource_id=$2 ORDER BY created_at",
    [organization, viewer.user.id],
  );
  expect(audit.rows.map((r) => r.action)).toContain("member.deactivated");

  expect(
    (
      await request(owner, `/members/${viewer.user.id}/active`, "PUT", {
        active: true,
      })
    ).statusCode,
  ).toBe(200);
  expect((await request(viewer, "/catalogs")).statusCode).toBe(200);
  expect((await accessOf(viewer)).accessRole?.systemKey).toBe("viewer");
  // Another organization's member is unknown here.
  expect(
    (
      await request(owner, `/members/${outsider.user.id}/active`, "PUT", {
        active: false,
      })
    ).statusCode,
  ).toBe(404);
});
