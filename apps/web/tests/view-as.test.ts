import { afterEach, expect, it, vi } from "vitest";
import { ApiClient, type ApiError } from "../src/shared/api.js";
import {
  keepView,
  readView,
  viewHeader,
} from "../src/features/view-as/view.js";
afterEach(() => vi.unstubAllGlobals());
const role = "11111111-1111-4111-8111-111111111111";
const quality = "22222222-2222-4222-8222-222222222222";
const organizationId = "33333333-3333-4333-8333-333333333333";
const view = {
  userId: "alice",
  organizationId,
  accessRoleId: role,
  functionId: "none",
  names: {
    accessRole: {
      id: role,
      name: "Viewer",
      systemKey: "viewer" as const,
      renamed: false,
    },
    functions: [],
  },
};
it("says only what is simulated", () => {
  expect(viewHeader({ accessRoleId: role, functionId: quality })).toBe(
    `role=${role};function=${quality}`,
  );
  expect(viewHeader({ accessRoleId: null, functionId: "none" })).toBe(
    "function=none",
  );
});
it("keeps the view for the same account only, and drops what it cannot read", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  keepView(view);
  expect(readView("alice")).toEqual(view);
  expect(readView("bob")).toBeNull();
  values.set("scalengi.view-as", JSON.stringify({ ...view, names: {} }));
  expect(readView("alice")).toBeNull();
  values.set("scalengi.view-as", "{");
  expect(readView("alice")).toBeNull();
  keepView(null);
  expect(values.size).toBe(0);
});
it("sends the view with every request, derived clients included, and tells when it ends", async () => {
  const headers: (string | null)[] = [];
  let status = 200;
  vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
    headers.push(new Headers(init.headers).get("x-scalengi-view-as"));
    return Promise.resolve(
      Response.json(status === 200 ? {} : { error: "VIEW_AS_INVALID" }, {
        status,
      }),
    );
  });
  const lost: ApiError[] = [];
  const api = new ApiClient("csrf", organizationId, "alice", undefined, false, {
    header: "function=none",
    onLost: (error) => lost.push(error),
  });
  const schema = { parse: (value: unknown) => value };
  for (const client of [
    api,
    api.readingPublished(),
    api.readingPublished().readingDraft(),
  ])
    await client.request("/api/v1/catalogs", schema);
  expect(headers).toEqual(["function=none", "function=none", "function=none"]);
  status = 409;
  await expect(api.request("/api/v1/catalogs", schema)).rejects.toThrow();
  expect(lost.map((error) => error.code)).toEqual(["VIEW_AS_INVALID"]);
});
