import { expect, it } from "vitest";
import { createApp } from "./rust-app.js";
it("exposes only the new stateless core, with no old business endpoints", async () => {
  const app = await createApp({});
  try {
    expect((await app.inject("/api/v1/platform")).json()).toEqual({
      name: "Scalengi",
      coreApiVersion: 1,
      modules: [],
    });
    expect((await app.inject("/api/v1/inventories")).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/platform",
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
  } finally {
    await app.close();
  }
});
