import { afterEach, describe, expect, it, vi } from "vitest";
import type { InventoryObject } from "@scalengi/contracts";
import { downloadCsv } from "../src/features/inventory/BulkBar.js";
import type { ListField } from "../src/features/inventory/list-fields.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fields: ListField[] = [
  { key: "name", label: "Name", kind: "text" },
  {
    key: "criticality",
    label: "Criticality",
    kind: "relation",
    type: "choice",
    options: [
      { id: "low", label: "Low" },
      { id: "high", label: "Critical" },
    ],
  },
  { key: "owner", label: "Owner", kind: "relation", type: "relation" },
];
const row = (values: Record<string, unknown>) =>
  ({ id: "object", values }) as unknown as InventoryObject;

async function exported(rows: InventoryObject[]) {
  let file: Blob | undefined;
  vi.stubGlobal("document", { createElement: () => ({ click: () => {} }) });
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    file = blob as Blob;
    return "blob:export";
  });
  downloadCsv("Applications.csv", fields, rows, { u1: "Logistics" }, null);
  return (await file!.text()).split("\n").slice(1);
}

describe("export of an inventory list", () => {
  it("writes the labels of a choice, as the list shows them", async () => {
    expect(
      await exported([
        row({ name: "ERP", criticality: "high", owner: ["u1"] }),
        row({ name: "MES", criticality: ["low", "high"] }),
      ]),
    ).toEqual(['"ERP";"Critical";"Logistics"', '"MES";"Low, Critical";""']);
  });

  it("never writes the identifier of a target or an option it cannot name", async () => {
    expect(
      await exported([
        row({ name: "ERP", criticality: "gone", owner: ["hidden"] }),
      ]),
    ).toEqual(['"ERP";"";""']);
  });
});
