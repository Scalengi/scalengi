import { afterEach, expect, it } from "vitest";
import { healthSchema, platformStatusSchema } from "@scalengi/contracts";
import { createApp } from "./rust-app.js";
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
it("returns validated health and platform contracts with secure headers", async () => {
  const app = await createApp({});
  apps.push(app);
  for (const url of ["/health/live", "/health/ready"]) {
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(healthSchema.parse(response.json())).toEqual({ status: "ok" });
  }
  const response = await app.inject({
    url: "/api/v1/platform",
    headers: { "x-request-id": "untrusted" },
  });
  expect(platformStatusSchema.parse(response.json()).modules).toEqual([]);
  expect(response.headers["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  expect(response.headers["x-content-type-options"]).toBe("nosniff");
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.headers["x-request-id"]).not.toBe("untrusted");
});
