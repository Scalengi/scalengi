// Leaving the diagram editor while it is still saving.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addNode,
  createDocument,
  createTransaction,
  DiagramSession,
} from "@scalengi/modeling/core";
import { registry } from "../src/features/modeling/registry.js";
import { unsavedDiagram } from "../src/features/modeling/use-session-checkpoint.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function editing() {
  const document = createDocument("Test");
  const session = new DiagramSession({ revision: 0, document }, registry);
  const transaction = createTransaction(
    document,
    addNode(document, registry, "core:activity", { x: 10, y: 10 }),
    { id: crypto.randomUUID(), baseRevision: 0 },
  )!;
  const onUnsaved = vi.fn();
  return {
    session,
    transaction,
    onUnsaved,
    changes: () => unsavedDiagram(session, "key", onUnsaved),
  };
}

it("has nothing to save before a change and after the server received it", () => {
  const { session, transaction, changes } = editing();
  expect(changes().dirty).toBe(false);
  session.submit(transaction);
  expect(changes().dirty).toBe(true);
  session.receive({ revision: 1, transaction });
  expect(changes().dirty).toBe(false);
});

it("waits for the save under way", async () => {
  const { session, transaction, changes } = editing();
  session.submit(transaction);
  const left = vi.fn();
  const settling = changes().settle!().then(left);
  await vi.advanceTimersByTimeAsync(1000);
  expect(left).not.toHaveBeenCalled();
  session.receive({ revision: 1, transaction });
  await settling;
  expect(left).toHaveBeenCalledWith(true);
});

it("stays on a change the server refused", async () => {
  const { session, transaction, changes } = editing();
  session.submit(transaction);
  const settling = changes().settle!();
  session.reject(transaction.id, "Refused");
  expect(await settling).toBe(false);
});

it("says so when the server does not answer, and keeps the change", async () => {
  const { session, transaction, onUnsaved, changes } = editing();
  session.submit(transaction);
  const settling = changes().settle!();
  await vi.advanceTimersByTimeAsync(3000);
  expect(await settling).toBe(true);
  expect(changes().dirty).toBe(true);
  const saving = changes().save();
  await vi.advanceTimersByTimeAsync(15000);
  expect(await saving).toBe(false);
  expect(onUnsaved).toHaveBeenCalledOnce();
  expect(session.getSnapshot().pending).toHaveLength(1);
});

it("forgets the copy kept in the tab only when the user chose to", () => {
  const removeItem = vi.fn();
  vi.stubGlobal("sessionStorage", { removeItem });
  editing().changes().discard();
  expect(removeItem).toHaveBeenCalledWith("key");
});
