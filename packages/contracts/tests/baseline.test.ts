import { expect, it } from "vitest";
import { platformStatusSchema } from "../src/public.js";
it("keeps the initial core v1 wire format with no installed module", () => {
  const baseline = { name: "Scalengi", coreApiVersion: 1, modules: [] };
  expect(
    platformStatusSchema.parse(JSON.parse(JSON.stringify(baseline))),
  ).toEqual(baseline);
});
