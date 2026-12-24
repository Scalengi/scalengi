/** Test-only HTTP fixture: the system under test is the native Rust executable.
 * TS supplies the identity fixture and published Modeling client operations only.
 */
import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { IdentitySessionInput as IdentitySession } from "@scalengi/contracts";
import type { Database } from "./support/database.js";
interface FixtureConfig {
  ARCHIVE?: {
    databaseUrl: string;
    url: string;
    user: string;
    password: string;
    database: string;
  };
  WEB_ROOT?: string;
  /** Organization whose branding the page served before sign-in takes. */
  BRANDING_ORGANIZATION?: string;
  TRUSTED_PROXY_IPS?: string;
  /** Extra variables of the Core process (OData sources). */
  ENV?: Record<string, string>;
  /** Release check against a simulated releases API; off otherwise. */
  RELEASES?: { api: string; repository: string };
}
interface FixtureDependencies {
  database: Database;
  origin: string;
  identity: {
    ready?(): Promise<void>;
    relay?(...args: unknown[]): Promise<unknown>;
    login?(email: string, password: string): IdentitySession | null;
    /** The account's own password change: /api/auth/password. */
    password?(request: {
      cookie: string;
      csrf: string;
      body: unknown;
    }): Promise<{ status: number; body?: unknown }>;
    session(cookie: string): Promise<IdentitySession>;
    /** Whether a session administers the instance (true when absent). */
    instanceAdmin?(session: IdentitySession): Promise<boolean> | boolean;
    /**
     * Account administration of the identity service: /api/admin/users, and
     * /api/admin/settings/oidc.
     */
    admin?(request: {
      method: string;
      path: string;
      cookie: string;
      csrf: string;
      body: unknown;
    }): Promise<{ status: number; body?: unknown }>;
  };
}
export async function createApp(
  config: FixtureConfig,
  deps?: FixtureDependencies,
) {
  const upstream = createServer(async (request, response) => {
    try {
      if (request.url === "/api/auth/bootstrap") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ hasAccounts: true }));
        return;
      }
      // Creating an organization and attaching an account of another
      // organization ask whether the caller administers the instance. Fixtures are
      // instance administrators unless they say otherwise.
      if (
        request.url === "/api/auth/administration" &&
        request.method === "GET" &&
        deps
      ) {
        const session = await deps.identity.session(
          request.headers.cookie ?? "",
        );
        const canManageIdentity = deps.identity.instanceAdmin
          ? await deps.identity.instanceAdmin(session)
          : true;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ canManageIdentity, canLinkSso: false }));
        return;
      }
      if (request.url === "/api/auth/me" && request.method === "GET" && deps) {
        const session = await deps.identity.session(
          request.headers.cookie ?? "",
        );
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(session));
        return;
      }
      // Open sessions of the account (ADR 0048): the fixture knows only the
      // session of the request, so it lists that one.
      if (
        request.url === "/api/auth/sessions" &&
        request.method === "GET" &&
        deps
      ) {
        await deps.identity.session(request.headers.cookie ?? "");
        const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            sessions: [
              {
                id: "00000000-0000-4000-8000-000000000001",
                signedInAt: now,
                lastSeenAt: now,
                userAgent: String(request.headers["user-agent"] ?? "") || null,
                clientAddress: "127.0.0.1",
                current: true,
              },
            ],
          }),
        );
        return;
      }
      // Account administration, and the sign-in settings.
      if (
        (request.url?.startsWith("/api/admin/users") ||
          request.url === "/api/admin/settings/oidc") &&
        deps?.identity.admin
      ) {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const text = Buffer.concat(chunks).toString();
        const result = await deps.identity.admin({
          method: request.method ?? "GET",
          path: request.url,
          cookie: request.headers.cookie ?? "",
          csrf: String(request.headers["x-csrf-token"] ?? ""),
          body: text ? (JSON.parse(text) as unknown) : null,
        });
        response.statusCode = result.status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(result.body ?? {}));
        return;
      }
      if (request.url === "/api/auth/password" && deps?.identity.password) {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const text = Buffer.concat(chunks).toString();
        const result = await deps.identity.password({
          cookie: request.headers.cookie ?? "",
          csrf: String(request.headers["x-csrf-token"] ?? ""),
          body: text ? (JSON.parse(text) as unknown) : null,
        });
        response.statusCode = result.status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(result.body ?? {}));
        return;
      }
      if (request.url === "/api/auth/login" && deps?.identity.login) {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const input = JSON.parse(Buffer.concat(chunks).toString()) as {
          email: string;
          password: string;
        };
        const session = deps.identity.login(input.email, input.password);
        response.setHeader("content-type", "application/json");
        if (!session) {
          response.statusCode = 401;
          response.end(JSON.stringify({ error: { code: "invalid" } }));
          return;
        }
        response.setHeader(
          "set-cookie",
          `scalengi_session=${session.user.id}; Path=/; HttpOnly; SameSite=Lax`,
        );
        response.end(JSON.stringify(session));
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      const status =
        typeof error === "object" && error !== null && "statusCode" in error
          ? Number(error.statusCode)
          : 503;
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "IDENTITY_UNAVAILABLE" }));
    }
  });
  if (deps) {
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
  }
  const address = upstream.address();
  let port = 0;
  // The core edition recipe points to a `--no-default-features` build (ADR 0030).
  const binary =
    process.env["SCALENGI_CORE_API_BINARY"] ??
    fileURLToPath(
      new URL("../../../target/debug/scalengi-core-api", import.meta.url),
    );
  // Built interface of the Telemetry extension: served by whichever process holds it.
  const telemetryWeb = fileURLToPath(
    new URL("../../extensions/telemetry/web/dist", import.meta.url),
  );
  const environment = { ...process.env };
  for (const key of [
    "DATABASE_URL",
    "TELEMETRY_ARCHIVE_DATABASE_URL",
    "TELEMETRY_CLICKHOUSE_URL",
    "TELEMETRY_CLICKHOUSE_USER",
    "TELEMETRY_CLICKHOUSE_PASSWORD",
    "TELEMETRY_CLICKHOUSE_DATABASE",
    "IDENTITY_URL",
    "PUBLIC_ORIGIN",
    "WEB_ROOT",
    "SCALENGI_EXTENSIONS",
    "SCALENGI_EXTENSION_SECRET",
    "SCALENGI_EXTENSION_TELEMETRY_SECRET",
    "TELEMETRY_WEB_ROOT",
    "SCALENGI_BRANDING_ORGANIZATION",
    "SCALENGI_UPDATE_CHECK",
    "SCALENGI_UPDATE_REPOSITORY",
    "SCALENGI_UPDATE_API_URL",
    "SCALENGI_UPDATE_CHECK_HOURS",
    "SCALENGI_UPDATE_GUIDE_URL",
  ])
    delete environment[key];
  const archive = config.ARCHIVE
    ? {
        TELEMETRY_ARCHIVE_DATABASE_URL: config.ARCHIVE.databaseUrl,
        TELEMETRY_CLICKHOUSE_URL: config.ARCHIVE.url,
        TELEMETRY_CLICKHOUSE_USER: config.ARCHIVE.user,
        TELEMETRY_CLICKHOUSE_PASSWORD: config.ARCHIVE.password,
        TELEMETRY_CLICKHOUSE_DATABASE: config.ARCHIVE.database,
      }
    : {};
  const started = async (name: string, child: ChildProcess) => {
    let output = "";
    child.stderr?.on("data", (chunk) => {
      output += String(chunk);
    });
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`${name} startup timeout: ${output}`));
      }, 10000);
      child.stdout?.on("data", (chunk) => {
        output += String(chunk);
        const match = /SCALENGI_READY (\d+)/.exec(String(chunk));
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`${name} exited ${code}: ${output}`));
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  };
  // Container recipe (ADR 0031): Telemetry runs as its own service behind the gateway
  // of a Core that does not contain it. The archive settings then belong to the service.
  const serviceBinary = process.env["SCALENGI_TELEMETRY_SERVICE_BINARY"];
  const remote = Boolean(serviceBinary && deps);
  const extensionSecret = randomUUID() + randomUUID();
  const startService = (port: string) =>
    spawn(serviceBinary!, [], {
      env: {
        ...environment,
        NODE_ENV: "test",
        HOST: "127.0.0.1",
        PORT: port,
        RUST_LOG: "error",
        // Its own SQL principal: the Core's would hide a missing grant.
        DATABASE_URL: process.env["TEST_TELEMETRY_DATABASE_URL"]!,
        SCALENGI_EXTENSION_SECRET: extensionSecret,
        TELEMETRY_WEB_ROOT: telemetryWeb,
        ...archive,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  let service = remote ? startService("0") : undefined;
  const servicePort = service ? await started("Telemetry service", service) : 0;
  const child = spawn(binary, [], {
    env: {
      ...environment,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: config.WEB_ROOT && deps ? new URL(deps.origin).port : "0",
      RUST_LOG: "error",
      TELEMETRY_WEB_ROOT: telemetryWeb,
      ...(remote
        ? {
            SCALENGI_EXTENSIONS: `telemetry=http://127.0.0.1:${servicePort}`,
            SCALENGI_EXTENSION_TELEMETRY_SECRET: extensionSecret,
          }
        : archive),
      ...(config.WEB_ROOT ? { WEB_ROOT: config.WEB_ROOT } : {}),
      ...(config.BRANDING_ORGANIZATION
        ? { SCALENGI_BRANDING_ORGANIZATION: config.BRANDING_ORGANIZATION }
        : {}),
      // The scenarios were written against French organizations; an installation
      // defaults to English, which the Core's own tests check.
      SCALENGI_DEFAULT_LANGUAGE: "fr",
      ...(config.ENV ?? {}),
      ...(config.RELEASES
        ? {
            SCALENGI_UPDATE_CHECK: "true",
            SCALENGI_UPDATE_API_URL: config.RELEASES.api,
            SCALENGI_UPDATE_REPOSITORY: config.RELEASES.repository,
          }
        : { SCALENGI_UPDATE_CHECK: "false" }),
      ...(config.TRUSTED_PROXY_IPS
        ? { TRUSTED_PROXY_IPS: config.TRUSTED_PROXY_IPS }
        : {}),
      ...(deps && address && typeof address !== "string"
        ? {
            DATABASE_URL: process.env["TEST_DATABASE_URL"]!,
            IDENTITY_URL: `http://127.0.0.1:${address.port}`,
            PUBLIC_ORIGIN: deps.origin,
          }
        : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    port = await started("Rust API", child);
  } catch (error) {
    service?.kill("SIGKILL");
    throw error;
  }
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    async inject(
      input:
        | string
        | {
            url: string;
            method?: string;
            headers?: Record<string, string>;
            payload?: unknown;
          },
    ) {
      const options = typeof input === "string" ? { url: input } : input;
      const headers = { ...("headers" in options ? options.headers : {}) };
      const payload = "payload" in options ? options.payload : undefined;
      if (payload !== undefined && !headers["content-type"])
        headers["content-type"] = "application/json";
      const response = await fetch(base + options.url, {
        method: "method" in options ? options.method : "GET",
        headers,
        ...(payload === undefined
          ? {}
          : {
              body:
                typeof payload === "string" ? payload : JSON.stringify(payload),
            }),
        // Longer on a machine that runs several recipes at once.
        signal: AbortSignal.timeout(
          Number(process.env["SCALENGI_TEST_REQUEST_TIMEOUT_MS"]) || 15000,
        ),
      });
      const body = await response.text();
      return {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        body,
        // Keep the existing test injector signature; contract assertions validate payloads.
        json: () => JSON.parse(body),
      };
    },
    async listen(options: { host: string; port: number }) {
      if (
        options.host !== "127.0.0.1" ||
        (options.port !== 0 && options.port !== port)
      )
        throw new Error("Rust fixture already bound to " + base);
      return base;
    },
    /** Container recipe only: private address and secret of the Telemetry service. */
    extension: service
      ? { base: `http://127.0.0.1:${servicePort}`, secret: extensionSecret }
      : undefined,
    async stopExtension() {
      if (service && service.exitCode === null && service.signalCode === null) {
        const done = once(service, "exit");
        service.kill("SIGKILL");
        await done;
      }
    },
    /** Same address and secret: the Core finds it again without being restarted. */
    async restartExtension() {
      if (!remote) throw new Error("No extension service in this recipe");
      await this.stopExtension();
      service = startService(String(servicePort));
      await started("Telemetry service", service);
    },
    async close() {
      for (const item of [child, service]) {
        if (item && item.exitCode === null && item.signalCode === null) {
          const done = once(item, "exit");
          item.kill("SIGINT");
          const timer = setTimeout(() => item.kill("SIGKILL"), 3000);
          await done;
          clearTimeout(timer);
        }
      }
      if (deps) {
        await new Promise<void>((resolve, reject) =>
          upstream.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  };
}
