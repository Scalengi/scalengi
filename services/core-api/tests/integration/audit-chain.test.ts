import { afterAll, beforeAll, expect, it } from "vitest";
import pg from "pg";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
// Integrity of the audit log (ADR 0053): the operator command names an event changed or
// removed in the database. It checks every organization, so it needs a database of its own.
const adminUrl = process.env["TEST_ADMIN_DATABASE_URL"];
const appUrl = process.env["TEST_DATABASE_URL"];
if (!adminUrl || !appUrl)
  throw new Error(
    "Integration tests require an isolated PostgreSQL installation",
  );
const binary =
  process.env["SCALENGI_CORE_API_BINARY"] ??
  fileURLToPath(
    new URL("../../../../target/debug/scalengi-core-api", import.meta.url),
  );
const name = `audit_chain_${randomUUID().replaceAll("-", "")}`;
const at = (url: string) => {
  const target = new URL(url);
  target.pathname = `/${name}`;
  return target.toString();
};
const server = new pg.Client({ connectionString: adminUrl });
const command = (...args: string[]) => {
  const result = spawnSync(binary, args, {
    env: { ...process.env, MIGRATION_DATABASE_URL: at(adminUrl) },
    encoding: "utf8",
    timeout: 60000,
  });
  return {
    code: result.status,
    output: result.stdout + result.stderr,
  };
};
const verify = (...args: string[]) => command("verify-audit", ...args);
let admin: pg.Client;
let runtime: pg.Client;
const actor = randomUUID();
const organizations = [randomUUID(), randomUUID()] as [string, string];
const [first, second] = organizations;

/** One event as the application writes it, `days` old. */
const write = async (organization: string, action: string, days = 0) =>
  (
    await admin.query(
      "INSERT INTO audit_events(org_id,actor_id,action,actor_name,details,created_at) VALUES($1,$2,$3,'Ada',$4,now()-make_interval(days=>$5)) RETURNING id",
      [organization, actor, action, { before: null, after: "é" }, days],
    )
  ).rows[0].id as string;
const seal = async () =>
  Number(
    (await runtime.query("SELECT seal_audit_events() AS n")).rows[0]
      .n as string,
  );
/** Alters the database, checks what the command says, then puts everything back. */
const altered = async (...statements: [string, unknown[]][]) => {
  const tables = ["audit_events", "audit_seals", "audit_chains"];
  for (const table of tables)
    await admin.query(`CREATE TABLE kept_${table} AS TABLE ${table}`);
  try {
    for (const [sql, values] of statements) await admin.query(sql, values);
    return verify();
  } finally {
    for (const table of tables) {
      await admin.query(`DELETE FROM ${table}`);
      await admin.query(`INSERT INTO ${table} TABLE kept_${table}`);
      await admin.query(`DROP TABLE kept_${table}`);
    }
  }
};
const head = (output: string, organization: string) =>
  new RegExp(`head (${organization}:\\d+:[0-9a-f]{64})`).exec(output)![1]!;

beforeAll(async () => {
  await server.connect();
  await server.query(`CREATE DATABASE ${name}`);
  expect(command("migrate").code).toBe(0);
  admin = new pg.Client({ connectionString: at(adminUrl) });
  runtime = new pg.Client({ connectionString: at(appUrl) });
  await admin.connect();
  await runtime.connect();
  await admin.query("INSERT INTO accounts(id,email,name) VALUES($1,$2,'Ada')", [
    actor,
    "ada@scalengi.invalid",
  ]);
  for (const id of organizations)
    await admin.query(
      "INSERT INTO organizations(id,name,creator_id) VALUES($1,'Chain',$2)",
      [id, actor],
    );
}, 90000);
afterAll(async () => {
  await admin?.end();
  await runtime?.end();
  await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await server.end();
});

it("seals what is written and names an altered event", async () => {
  expect(verify()).toMatchObject({ code: 0 });
  const events: string[] = [];
  for (let index = 0; index < 5; index += 1)
    events.push(await write(first, `chain.${index}`));
  await write(second, "chain.other");
  // Not sealed yet is not altered.
  expect(verify().output).toContain("not sealed yet, 5 events waiting");
  expect(await seal()).toBe(6);
  expect(await seal()).toBe(0);
  const clean = verify();
  expect(clean.code).toBe(0);
  expect(clean.output).toContain(`OK      ${first}  5 events checked`);
  expect(clean.output).toContain(`OK      ${second}  1 events checked`);

  const third = events[2]!;
  for (const [sql, values, message] of [
    [
      "UPDATE audit_events SET action='chain.x' WHERE id=$1",
      [third],
      `event ${third} (seal 3): the event was changed`,
    ],
    [
      'UPDATE audit_events SET details=\'{"after":"e"}\' WHERE id=$1',
      [third],
      `event ${third} (seal 3): the event was changed`,
    ],
    [
      "UPDATE audit_events SET org_id=$2 WHERE id=$1",
      [third, second],
      `event ${third} (seal 3): the event was removed`,
    ],
    [
      "DELETE FROM audit_events WHERE id=$1",
      [third],
      `event ${third} (seal 3): the event was removed`,
    ],
    [
      "DELETE FROM audit_seals WHERE event_id=$1",
      [third],
      `event ${events[3]} (seal 4): one or more seals before it were removed`,
    ],
    [
      "UPDATE audit_seals SET hash=sha256('x') WHERE event_id=$1",
      [third],
      `event ${third} (seal 3): its seal was changed`,
    ],
  ] as [string, unknown[], string][]) {
    const result = await altered([sql, values]);
    expect(result.code, sql).toBe(1);
    expect(result.output).toContain(`BROKEN  ${first}  ${message}`);
    // The other organization has its own chain.
    expect(result.output).toContain(`OK      ${second}`);
  }
  const last = events[4]!;
  const cut = await altered(
    ["DELETE FROM audit_events WHERE id=$1", [last]],
    ["DELETE FROM audit_seals WHERE event_id=$1", [last]],
  );
  expect(cut.code).toBe(1);
  expect(cut.output).toContain("the last events and their seals were removed");
  const forged = await altered([
    "INSERT INTO audit_events(org_id,actor_id,action,sealed) VALUES($1,$2,'chain.forged',true)",
    [first, actor],
  ]);
  expect(forged.output).toContain("its seal does not exist");
  expect(verify().code).toBe(0);
}, 60000);

it("catches a rebuilt chain with a copied head", async () => {
  const copy = head(verify().output, first);
  expect(verify("--anchor", copy).code).toBe(0);
  const rebuild: [string, unknown[]][] = [
    ["DELETE FROM audit_seals", []],
    ["DELETE FROM audit_chains", []],
    ["UPDATE audit_events SET sealed=false", []],
    ["UPDATE audit_events SET action='chain.x' WHERE action='chain.1'", []],
    ["SELECT seal_audit_events()", []],
  ];
  await admin.query("CREATE TABLE before_rebuild AS TABLE audit_events");
  const [seals, chains] = [
    (await admin.query("SELECT * FROM audit_seals")).rows,
    (await admin.query("SELECT * FROM audit_chains")).rows,
  ];
  for (const [sql, values] of rebuild) await admin.query(sql, values);
  // The chain alone is consistent again: only the copy tells.
  expect(verify().code).toBe(0);
  const caught = verify("--anchor", copy);
  expect(caught.code).toBe(1);
  expect(caught.output).toContain("the chain was rebuilt after it was taken");
  await admin.query("DELETE FROM audit_events");
  await admin.query("INSERT INTO audit_events TABLE before_rebuild");
  await admin.query("DELETE FROM audit_seals");
  await admin.query("DELETE FROM audit_chains");
  for (const [table, rows] of [
    ["audit_seals", seals],
    ["audit_chains", chains],
  ] as const)
    for (const row of rows)
      await admin.query(
        `INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.keys(
          row,
        )
          .map((_, index) => `$${index + 1}`)
          .join(",")})`,
        Object.values(row),
      );
  expect(verify("--anchor", copy).code).toBe(0);
  expect(verify("--anchor", "x").output).toContain("usage:");
}, 60000);

it("stays valid when the retention removes events", async () => {
  const copy = head(verify().output, first);
  await admin.query(
    "UPDATE organizations SET audit_retention_days=30 WHERE id=$1",
    [first],
  );
  // Expired events in the middle of the chain, then a recent one.
  await write(first, "chain.expired", 90);
  await write(first, "chain.expired", 60);
  await write(first, "chain.recent");
  const purge = async () =>
    Number(
      (await runtime.query("SELECT purge_audit_events() AS n")).rows[0]
        .n as string,
    );
  expect(await purge()).toBe(2);
  const middle = verify("--anchor", copy);
  expect(middle.output).toContain(`${first}  6 events checked after seal 0`);
  expect(middle.code).toBe(0);
  // What is left of a removed event names nobody.
  const { rows } = await admin.query(
    "SELECT * FROM audit_seals WHERE purged ORDER BY seq",
  );
  expect(rows).toHaveLength(2);
  expect(Object.keys(rows[0]).sort()).toEqual(
    ["event_hash", "event_id", "hash", "org_id", "purged", "seq"].sort(),
  );
  // A shorter history: the chain starts after the last event that expired.
  await admin.query(
    "UPDATE organizations SET audit_retention_days=30 WHERE id=$1",
    [second],
  );
  await write(second, "chain.expired", 40);
  await admin.query("UPDATE audit_events SET sealed=false WHERE org_id=$1", [
    second,
  ]);
  await admin.query("DELETE FROM audit_seals WHERE org_id=$1", [second]);
  await admin.query("DELETE FROM audit_chains WHERE org_id=$1", [second]);
  await admin.query(
    "UPDATE audit_events SET created_at=now()-interval '50 days' WHERE org_id=$1 AND action='chain.other'",
    [second],
  );
  await write(second, "chain.kept");
  expect(await purge()).toBe(2);
  expect(verify().output).toContain(
    `OK      ${second}  1 events checked after seal 2`,
  );
  expect(verify("--anchor", `${second}:1:${"ab".repeat(32)}`).output).toContain(
    "use a more recent copy",
  );
}, 60000);

it("never seals while a purge holds the chains", async () => {
  await write(first, "chain.waiting");
  await admin.query("BEGIN");
  try {
    await admin.query("SELECT purge_audit_events()");
    // A new event of another organization: sealing it now could wait for a chain the purge
    // holds while the purge waits for this one.
    await runtime.query("SET lock_timeout='300ms'");
    await expect(seal()).rejects.toThrow(/lock timeout/);
  } finally {
    await runtime.query("RESET lock_timeout");
    await admin.query("ROLLBACK");
  }
  expect(await seal()).toBe(1);
});

it("gives the application no right on the seals", async () => {
  for (const sql of [
    "SELECT * FROM audit_seals",
    "SELECT * FROM audit_chains",
    "UPDATE audit_events SET sealed=false",
    "DELETE FROM audit_seals",
  ])
    await expect(runtime.query(sql)).rejects.toThrow(/permission denied/);
  const heads = await runtime.query("SELECT * FROM audit_chain_heads()");
  expect(heads.rows.map((row) => row.org_id).sort()).toEqual(
    [...organizations].sort(),
  );
  // The check refuses the application role instead of finding nothing to say.
  const restricted = spawnSync(binary, ["verify-audit"], {
    env: { ...process.env, MIGRATION_DATABASE_URL: at(appUrl) },
    encoding: "utf8",
  });
  expect(restricted.status).toBe(1);
  expect(restricted.stderr).toContain("needs the migration role");
});
